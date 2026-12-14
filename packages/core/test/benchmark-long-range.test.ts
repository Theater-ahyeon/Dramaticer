import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	CODEX_LOOKUP_TOOL_NAME,
	type LlmCacheBreakpoints,
	type LlmClient,
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	type PrefixRebuildReason,
	StoryPluginAssembler,
	StoryStore,
	type TokenEstimator,
	buildSelfCheckList,
	createDefaultContextTemplate,
	createEventStream,
	createPromptViewNodeTokenEstimator,
	createTokenEstimator,
	drainBackgroundJobs,
	executeReadTool,
	executeWorkspaceReadTool,
	prewarmRollingArchive,
	readBackgroundBudgetSnapshot,
	readMemorySecrets,
	readRollingArchives,
	rebuildEntitySummaryCache,
	recallCodexL2Fallback,
	reconcileRollingArchiveForNode,
	renderCodexConstantL0,
	renderCodexSceneL1,
	renderSituationCard,
	retrieveMemory,
	runChatTurn,
	runScenePrefilter,
	writeRollingArchiveConfig,
} from "../src/index.js";

function requireValue<T>(value: T | null | undefined, label: string): T {
	if (value === null || value === undefined) throw new Error(label);
	return value;
}

const FIVE_MIN_TTL_MS = 300_000;
const ONE_HOUR_TTL_MS = 3_600_000;

/** 释放事件循环，避免纯内存 SQLite + 同步假客户端长循环阻塞 Vitest worker RPC。 */
function yieldEventLoop(): Promise<void> {
	return new Promise<void>((resolve) => setImmediate(resolve));
}

const HUMAN_READ_GAPS_MS: readonly number[] = [
	180_000, 240_000, 330_000, 210_000, 420_000, 270_000, 480_000, 195_000,
	360_000, 300_000,
];

interface CacheEntry {
	readonly tokens: number;
	lastActiveAtMs: number;
}

interface CacheSimStep {
	readonly totalPromptTokens: number;
	readonly cacheReadInputTokens: number;
	readonly cacheCreationInputTokens: number;
	readonly uncachedInputTokens: number;
	readonly bp1Hit: boolean;
	readonly bp2Hit: boolean;
	readonly bp3Hit: boolean;
}

class PrefixCacheSimulator {
	readonly #ttlMs: number;
	readonly #estimator: TokenEstimator;
	readonly #entries = new Map<string, CacheEntry>();
	readonly #tokenMemo = new Map<string, number>();

	constructor(ttlMs: number, estimator: TokenEstimator) {
		this.#ttlMs = ttlMs;
		this.#estimator = estimator;
	}

	#tokensOf(serializedMsg: string): number {
		const cached = this.#tokenMemo.get(serializedMsg);
		if (cached !== undefined) return cached;
		const tokens = this.#estimator(serializedMsg) + 4;
		if (this.#tokenMemo.size > 4096) this.#tokenMemo.clear();
		this.#tokenMemo.set(serializedMsg, tokens);
		return tokens;
	}

	evaluate(request: LlmRequest, nowMs: number): CacheSimStep {
		const serialized = request.messages.map(
			(message) => `${message.role}\u0000${message.content}`,
		);
		const msgTokens = serialized.map((text) => this.#tokensOf(text));
		const totalPromptTokens = msgTokens.reduce((sum, n) => sum + n, 0) + 64;

		const bp = request.cacheBreakpoints;
		const normalize = (index: number | null | undefined) =>
			index === null ||
			index === undefined ||
			index < 0 ||
			index >= serialized.length
				? null
				: index;
		const bp1 = normalize(bp?.bp1MessageIndex);
		const bp2 = normalize(bp?.bp2MessageIndex);
		const bp3 = normalize(bp?.bp3MessageIndex);
		let maxBp: number | null = null;
		for (const val of [bp1, bp2, bp3]) {
			if (val !== null && (maxBp === null || val > maxBp)) maxBp = val;
		}
		if (maxBp === null) {
			return {
				totalPromptTokens,
				cacheReadInputTokens: 0,
				cacheCreationInputTokens: 0,
				uncachedInputTokens: totalPromptTokens,
				bp1Hit: false,
				bp2Hit: false,
				bp3Hit: false,
			};
		}

		const cumKeys: string[] = [];
		const cumTokens: number[] = [];
		let keyAcc = "";
		let tokenAcc = 0;
		for (let idx = 0; idx <= maxBp; idx += 1) {
			const msgHash = createHash("sha256")
				.update(serialized[idx])
				.digest("hex");
			keyAcc =
				idx === 0
					? msgHash
					: createHash("sha256").update(`${keyAcc}:${msgHash}`).digest("hex");
			tokenAcc += msgTokens[idx];
			cumKeys.push(keyAcc);
			cumTokens.push(tokenAcc);
		}

		const isActive = (idx: number | null): boolean => {
			if (idx === null) return false;
			const found = this.#entries.get(cumKeys[idx]);
			return found !== undefined && nowMs - found.lastActiveAtMs <= this.#ttlMs;
		};
		const bp1Hit = isActive(bp1);
		const bp2Hit = isActive(bp2);
		const bp3Hit = isActive(bp3);

		let matchedIdx = -1;
		for (let idx = maxBp; idx >= 0; idx -= 1) {
			const entry = this.#entries.get(cumKeys[idx]);
			if (entry !== undefined && nowMs - entry.lastActiveAtMs <= this.#ttlMs) {
				matchedIdx = idx;
				break;
			}
		}

		const cacheReadInputTokens = matchedIdx >= 0 ? cumTokens[matchedIdx] : 0;
		const targetCacheTokens = cumTokens[maxBp];
		const cacheCreationInputTokens = Math.max(
			0,
			targetCacheTokens - cacheReadInputTokens,
		);
		const uncachedInputTokens = Math.max(
			0,
			totalPromptTokens - targetCacheTokens,
		);

		for (const bpIdx of [bp1, bp2, bp3]) {
			if (bpIdx !== null) {
				this.#entries.set(cumKeys[bpIdx], {
					tokens: cumTokens[bpIdx],
					lastActiveAtMs: nowMs,
				});
			}
		}

		return {
			totalPromptTokens,
			cacheReadInputTokens,
			cacheCreationInputTokens,
			uncachedInputTokens,
			bp1Hit,
			bp2Hit,
			bp3Hit,
		};
	}
}

const NEEDLE_TOKENS_10 = [
	"铜锁",
	"旧信",
	"雾笛",
	"暗门",
	"钟摆",
	"石碑",
	"铁盒",
	"船票",
	"药瓶",
	"灯油",
] as const;

const NEEDLE_TOKENS_20 = [
	...NEEDLE_TOKENS_10,
	"铜铃",
	"风向",
	"潮表",
	"松木",
	"礁石",
	"灰石",
	"铁梯",
	"银扣",
	"茶壶",
	"油纸",
] as const;

const LOCATIONS = [
	"钟楼走廊",
	"潮汐大厅",
	"档案库房",
	"南侧防波堤",
	"值班电报室",
	"北码头仓库",
] as const;

function buildBaseCharacterPrompt(): string {
	return [
		"舞台位于北纬四十度外海的星港观测站与钟楼群，终年受海风、寒流与浓雾影响。",
		"主角林雪担任观测站夜间水文记录员，随身带着防水测绘本与铜壳怀表；沈青负责灯塔光学透镜维护；周明负责码头仓库盘点。",
		"叙事要求克制写实，注重声响、仪表刻度与潮位细节，保持时间线前后一致。",
	]
		.join("\n")
		.repeat(2);
}

function seedWorldCodexStory(store: StoryStore, storyId: string): void {
	store.createStory({ id: storyId, title: "星港长程基准" });
	store.updateStorySettings(storyId, {
		featureTier: "standard",
		sceneLogEnabled: true,
		gapPlanSeconds: 200,
		budgetTokens: 28_000,
	});
	writeRollingArchiveConfig(store, storyId, {
		enabled: true,
		hMaxTokens: 10_000,
		prewarmRatio: 0.72,
		swapRatio: 0.85,
		hardCapRatio: 0.95,
		archiveSliceRatio: 0.35,
	});
	store.appendNode({
		id: "a0",
		storyId,
		parentId: null,
		role: "assistant",
		raw: "海雾漫过防波堤，钟楼上的铸铁钟刚敲过八点。",
	});

	store.upsertWorldAxiom({
		storyId,
		title: "星港观测站规程",
		content:
			"观测站四班轮值，每日整点核对潮位与风速；北侧钟楼二层铁门平时加双锁。",
		sortOrder: 0,
		enabled: true,
	});

	const cast: readonly {
		name: string;
		role: "protagonist" | "main" | "supporting" | "background";
		summary: string;
	}[] = [
		{ name: "林雪", role: "protagonist", summary: "水文记录员，持有测绘本" },
		{ name: "沈青", role: "main", summary: "灯塔技师，守值钟楼透镜" },
		{ name: "周明", role: "main", summary: "码头调度员，管理补给仓" },
		{ name: "陆航", role: "supporting", summary: "电报员，整理海图抄本" },
		{ name: "陈伯", role: "supporting", summary: "老水手，熟悉外海暗礁" },
		{ name: "许宁", role: "supporting", summary: "气象学徒，负责气压记录" },
		{ name: "苏岚", role: "supporting", summary: "医务室值班员" },
		{ name: "赵工", role: "supporting", summary: "配电室技工" },
		{ name: "韩队长", role: "supporting", summary: "港务巡逻队值守" },
		{ name: "吴姐", role: "background", summary: "食堂主厨" },
		{ name: "唐生", role: "background", summary: "航标修理工" },
		{ name: "郑叔", role: "background", summary: "码头摆渡人" },
		{ name: "白露", role: "background", summary: "档案抄录员" },
		{ name: "石磊", role: "background", summary: "仓库搬运工" },
		{ name: "余冬", role: "background", summary: "灯油补给员" },
	];

	const entitiesByName = new Map<string, string>();
	for (const actor of cast) {
		const ent = store.upsertEntity({
			storyId,
			kind: "character",
			name: actor.name,
			description: actor.summary,
			source: "manual",
		});
		entitiesByName.set(actor.name, ent.id);
		store.upsertEntityProfile({
			entityId: ent.id,
			storyId,
			roleInStory: actor.role,
			summary: actor.summary,
			publicProfile: `${actor.name}：${actor.summary}。`,
			deepProfile: `${actor.name}在星港任职多年，日常活动稳定。`,
		});
	}

	const linId = entitiesByName.get("林雪") as string;
	const shenId = entitiesByName.get("沈青") as string;
	const zhouId = entitiesByName.get("周明") as string;
	store.upsertEntityRelation({
		storyId,
		sourceEntityId: linId,
		relationType: "同班值守",
		targetEntityId: shenId,
		note: "每晚交接潮位簿",
	});
	store.upsertEntityRelation({
		storyId,
		sourceEntityId: shenId,
		relationType: "仓库核对",
		targetEntityId: zhouId,
		note: "共同保管钟楼备件",
	});
	store.upsertOpenThread({
		id: "thread-bell-lock",
		storyId,
		title: "钟楼铜锁来历",
		status: "open",
		entityIds: [linId, shenId],
		sourceNodeId: "a0",
	});
}

function isLowSignalTurn(floor: number): boolean {
	return floor % 10 === 3 || floor % 10 === 6 || floor % 10 === 9;
}

function buildBenchUserText(floor: number): string {
	if (isLowSignalTurn(floor)) {
		return `第${floor}轮，点点头继续听着。`;
	}
	const loc = LOCATIONS[floor % LOCATIONS.length];
	return `第${floor}轮，我步入${loc}翻阅值班日志，核对此刻气压与风向，并询问沈青刚才的记录细节。`;
}

function buildBenchAssistantText(
	floor: number,
	needleByFloor: ReadonlyMap<number, string>,
): string {
	if (isLowSignalTurn(floor)) {
		return `窗外海雾平缓流动，木桌上的玻璃杯映出微弱灯光，第${floor}轮交谈静静延续片刻。`;
	}
	const loc = LOCATIONS[floor % LOCATIONS.length];
	const needle = needleByFloor.get(floor);
	const needleSentence =
		needle === undefined
			? ""
			: `桌角木盘上还压着一件标记为「${needle}」的旧物件，林雪随手把编号记进了测绘本第${floor}页。`;
	return [
		`海风穿过${loc}的百叶窗，墙上气压表指针向右微偏，石阶边传来规律水滴声。`,
		`沈青把值班簿摊在长桌上，指着第${floor}行刻度说：“潮位表记录准确，水井浮标刚校准过。”`,
		needleSentence,
		"远处港口航标灯在雾里稳定闪烁。",
	]
		.filter((line) => line.length > 0)
		.join("\n");
}

function extractLastAssistantRaw(userPrompt: string): string {
	const matches = [
		...userPrompt.matchAll(
			/<楼层 id="[^"]+" 角色="assistant">\n([\s\S]*?)\n<\/楼层>/g,
		),
	];
	return matches.at(-1)?.[1] ?? "";
}

function isSceneAnchorPrefixIntact(
	prevMessages: readonly LlmMessage[],
	currMessages: readonly LlmMessage[],
	prevBp3: number,
): boolean {
	if (currMessages.length <= prevBp3) return false;
	for (let i = 0; i <= prevBp3; i += 1) {
		const prev = prevMessages[i];
		const curr = currMessages[i];
		if (!prev || !curr) return false;
		if (prev.role !== curr.role || prev.content !== curr.content) {
			return false;
		}
	}
	return true;
}

describe("P1-b/08 离线长程 500/1000 楼合成基准与开放伏笔/正向认知 A/B 对比", () => {
	it("Block 1：500 助手轮（1000 已确认楼层）全原生 Cordis 闭环：缓存稳定 >= 95%、跨场 0 字节破坏、hotSuffix <= 800t、双速 <= 1.2N、实体缓存抑噪与 2 字词 100% 召回", async () => {
		const store = StoryStore.open(":memory:");
		const storyId = "bench-500-native";
		seedWorldCodexStory(store, storyId);
		store.updateStorySettings(storyId, {
			featureSwitches: { choices: false },
		});

		const assembler = new StoryPluginAssembler();
		const assembled = await assembler.assemble({
			store,
			storyId,
			characterPrompt: buildBaseCharacterPrompt(),
			persona: "林雪：沉稳细致的水文记录员。",
		});
		expect(assembled.activePluginIds.has("native.world-codex")).toBe(true);
		expect(assembled.activePluginIds.has("native.memory-scene")).toBe(true);
		expect(assembled.activePluginIds.has("compat.st-worldbook")).toBe(false);

		const needleByFloor = new Map<number, string>();
		NEEDLE_TOKENS_10.forEach((token, idx) => {
			needleByFloor.set(15 + idx * 50, token);
		});

		let clockMs = Date.UTC(2026, 1, 1, 8, 0, 0);
		const now = () => clockMs;
		const estimator = createTokenEstimator();
		const nodeTokenEstimator = createPromptViewNodeTokenEstimator(
			store,
			storyId,
		);
		const sim5m = new PrefixCacheSimulator(FIVE_MIN_TTL_MS, estimator);
		const sim1h = new PrefixCacheSimulator(ONE_HOUR_TTL_MS, estimator);

		let currentFloor = 0;
		let pendingSim5m!: CacheSimStep | null;
		let pendingSim1h!: CacheSimStep | null;
		let pendingBreakpoints!: LlmCacheBreakpoints | null;
		let pendingMessages: readonly LlmMessage[] = [];

		const writerClient: LlmStreamingClient = {
			async complete() {
				throw new Error("writer complete unused");
			},
			stream(request) {
				pendingMessages = request.messages;
				pendingSim5m = sim5m.evaluate(request, now());
				pendingSim1h = sim1h.evaluate(request, now());
				pendingBreakpoints = request.cacheBreakpoints ?? {
					bp1MessageIndex: null,
					bp2MessageIndex: null,
					bp3MessageIndex: null,
				};
				const text = buildBenchAssistantText(currentFloor, needleByFloor);
				const completionTokens = estimator(text);
				const result: LlmResult = {
					text,
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "synthetic-writer",
					channel: "synthetic-local",
					usage: {
						promptTokens: pendingSim5m.totalPromptTokens,
						completionTokens,
						totalTokens: pendingSim5m.totalPromptTokens + completionTokens,
						reasoningTokens: 0,
						cachedTokens: pendingSim5m.cacheReadInputTokens,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: { text, reasoning: "" },
				};
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: text });
					return result;
				});
			},
		};

		let fastLlmCalls = 0;
		let deepLlmCalls = 0;
		let rollingLlmCalls = 0;
		let sceneArchiveSeq = 0;

		const bgClient: LlmClient = {
			async complete(request) {
				const sys = request.messages[0]?.content ?? "";
				const usr = request.messages[1]?.content ?? "";
				if (!sys.includes("你是故事的场记") && sys.includes("scene_review")) {
					deepLlmCalls += 1;
					sceneArchiveSeq += 1;
					const threadUpdates =
						sceneArchiveSeq === 10
							? [
									{
										id: "thread-bell-lock",
										title: "钟楼铜锁来历",
										status: "advancing",
										entityNames: ["林雪", "沈青"],
									},
								]
							: sceneArchiveSeq === 40
								? [
										{
											id: "thread-bell-lock",
											title: "钟楼铜锁来历",
											status: "resolved",
											entityNames: ["林雪", "沈青"],
										},
									]
								: [];
					const payload = {
						summary: `第${sceneArchiveSeq}场：林雪与沈青持续核对观测站潮位记录，排查防波堤水井读数波动。`,
						present: ["林雪", "沈青", "陈伯"],
						profiles: [
							{
								who: "陈伯",
								want: `第${sceneArchiveSeq}场核对海图与浮标状态`,
								hide: null,
								speech: null,
								unresolved: `记录批注#${sceneArchiveSeq}`,
							},
						],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
						notebook: [
							{
								who: "陈伯",
								now: `第${sceneArchiveSeq}场仍在核对海图与浮标状态。`,
								past: `参与第${sceneArchiveSeq}场防波堤观测复核`,
								base: null,
							},
						],
						emotionArcs: [],
						motivations: [
							{
								who: "沈青",
								surfaceAttitude: "沉稳认真",
								trueDesire: "确认潮汐钟齿轮误差",
								hiding: "旧灯塔钥匙记录",
							},
						],
						openThreads: threadUpdates,
						entityStates: [
							{
								who: "陈伯",
								selfReality: `第${sceneArchiveSeq}场反复清点缆绳并记录冗余观察细节_${"甲乙丙丁".repeat(8)}`,
								publicReputation: `第${sceneArchiveSeq}场港口值守老水手`,
								baseProfileDirty: false,
							},
						],
					};
					return {
						text: JSON.stringify(payload),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "synthetic-deep",
						channel: "synthetic-local",
						usage: {
							promptTokens: 300,
							completionTokens: 120,
							totalTokens: 420,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: null,
					};
				}
				if (sys.includes("你是故事章摘要器")) {
					rollingLlmCalls += 1;
					return {
						text: `第${rollingLlmCalls}卷摘要：林雪与沈青按观测站规程轮值核验潮位与电报记录。`,
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "synthetic-bg",
						channel: "synthetic-local",
						usage: {
							promptTokens: 200,
							completionTokens: 40,
							totalTokens: 240,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: null,
					};
				}
				// Track B-Fast (scene_log)
				fastLlmCalls += 1;
				const rawFloor = extractLastAssistantRaw(usr);
				const numMatch = /第(\d+)行/.exec(rawFloor);
				const floorNum = numMatch ? Number(numMatch[1]) : currentFloor;
				const sceneEnds = floorNum > 0 && floorNum % 10 === 0;
				const loc =
					LOCATIONS.find((place) => rawFloor.includes(place)) ?? "钟楼走廊";
				const payload = {
					beat: "值守核对",
					states: [
						{
							path: ["scene", "current", "place"],
							op: "set",
							value: loc,
							sourceQuote: "潮位表记录准确",
						},
					],
					present: ["林雪", "沈青"],
					sceneEnds,
					...(sys.includes("- sceneCard：")
						? {
								sceneCard: {
									present: [{ who: "沈青", want: "核对潮位与值班记录" }],
									change: "巡检线索进一步明确",
								},
							}
						: {}),
					...(sys.includes("- options：")
						? {
								options: ["继续核对潮位表", "前往电报室复听报文"],
							}
						: {}),
					...(sys.includes("- events：") && floorNum % 2 === 0
						? {
								events: [
									{
										text: `第${floorNum}轮在${loc}完成记录`,
										participants: ["林雪", "沈青"],
										knowers: ["*"],
										importance: 0.4,
										storyTime: "十月",
										location: loc,
									},
								],
							}
						: {}),
					...(sys.includes("- will：") ? { will: [] } : {}),
				};
				return {
					text: JSON.stringify(payload),
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "synthetic-fast",
					channel: "synthetic-local",
					usage: {
						promptTokens: 240,
						completionTokens: 80,
						totalTokens: 320,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			},
		};

		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		const stabilityRates: number[] = [];
		const hotSuffixTokens: number[] = [];
		const rebuildCounts: Record<string, number> = {};
		const sim5mStats = { total: 0, read: 0 };
		const sim1hStats = { total: 0, read: 0 };
		let sceneAnchorBreaks = 0;
		let sceneAnchorTransitionsChecked = 0;
		let prevMessages: readonly LlmMessage[] = [];
		let prevBp3: number | null = null;
		let prevSceneEnded = false;
		let prevAssistantNodeId: string | null = null;

		try {
			for (let floor = 1; floor <= 500; floor += 1) {
				currentFloor = floor;
				const turn = await runChatTurn({
					store,
					client: writerClient,
					storyId,
					userText: buildBenchUserText(floor),
					template,
					providers: assembled.providers,
					budgetTokens: 28_000,
					structuredOutput: "text-tags",
					model: "synthetic-writer",
					now,
				});

				const cache = requireValue(turn.trace.cache, "回合 Trace 缺少缓存统计");
				expect(cache.degraded).toBe(false);
				expect(cache.breakFloor ?? null).toBeNull();
				const hotTokens = cache.zoneTokens?.hotSuffix ?? 0;
				hotSuffixTokens.push(hotTokens);
				expect(hotTokens).toBeLessThanOrEqual(800);

				if (floor > 1) {
					const rate = cache.prefixStabilityRate ?? 0;
					stabilityRates.push(rate);
					const reason = cache.prefixRebuildReason ?? "none";
					rebuildCounts[reason] = (rebuildCounts[reason] ?? 0) + 1;
				}

				if (
					prevSceneEnded &&
					prevBp3 !== null &&
					cache.prefixRebuildReason === null
				) {
					sceneAnchorTransitionsChecked += 1;
					const hasAnchor = pendingMessages.some(
						(msg) =>
							msg.role === "system" &&
							/【第 \d+ 场开始 · 上场/.test(msg.content),
					);
					expect(hasAnchor).toBe(true);
					if (
						!isSceneAnchorPrefixIntact(prevMessages, pendingMessages, prevBp3)
					) {
						sceneAnchorBreaks += 1;
					}
				}

				prevMessages = pendingMessages;
				prevBp3 = pendingBreakpoints?.bp3MessageIndex ?? null;
				if (pendingSim5m && pendingSim1h) {
					sim5mStats.total += pendingSim5m.totalPromptTokens;
					sim5mStats.read += pendingSim5m.cacheReadInputTokens;
					sim1hStats.total += pendingSim1h.totalPromptTokens;
					sim1hStats.read += pendingSim1h.cacheReadInputTokens;
				}

				const headAfterTurn = store.getHead(storyId);
				if (headAfterTurn) {
					reconcileRollingArchiveForNode(store, storyId, headAfterTurn.id, {
						estimateNodeTokens: nodeTokenEstimator,
					});
				}

				const gapMs =
					HUMAN_READ_GAPS_MS[(floor - 1) % HUMAN_READ_GAPS_MS.length];
				await drainBackgroundJobs({
					store,
					registry: assembled.backgroundRegistry,
					client: bgClient,
					storyId,
					kinds: ["scene_log", "scene_archive", "rolling_archive"],
					gapSeconds: Math.round(gapMs / 1000),
					limit: 20,
					now,
				});
				if (floor % 10 === 0) {
					await yieldEventLoop();
				}
				const sceneLogAfter =
					prevAssistantNodeId === null
						? null
						: store.getSceneLog(prevAssistantNodeId);
				prevSceneEnded = sceneLogAfter?.sceneEnds === true;
				prevAssistantNodeId = turn.node.id;
				clockMs += gapMs;
			}

			const head = store.getHead(storyId);
			expect(head).not.toBeNull();
			const path = store.getPathToHead(storyId);
			// a0 + 500 user + 500 assistant = 1001 nodes (1000 confirmed floors before head)
			expect(path).toHaveLength(1001);

			const meanPrefixStabilityRate =
				stabilityRates.reduce((sum, v) => sum + v, 0) / stabilityRates.length;
			expect(meanPrefixStabilityRate).toBeGreaterThanOrEqual(0.95);
			expect(sceneAnchorTransitionsChecked).toBeGreaterThanOrEqual(30);
			expect(sceneAnchorBreaks).toBe(0);

			const maxHotSuffix = Math.max(...hotSuffixTokens);
			expect(maxHotSuffix).toBeLessThanOrEqual(800);

			const hit5m = sim5mStats.read / sim5mStats.total;
			const hit1h = sim1hStats.read / sim1hStats.total;
			expect(hit1h).toBeGreaterThan(hit5m);

			const budget = readBackgroundBudgetSnapshot(store, storyId);
			expect(budget.regularUsed).toBeLessThanOrEqual(budget.regularLimit);
			// 500 轮下常规双速后台调用 <= 1.2 * 500 = 600（且远低于 2N = 2000）
			const totalDualSpeedCalls = fastLlmCalls + deepLlmCalls;
			expect(totalDualSpeedCalls).toBeLessThanOrEqual(1.2 * 500);
			expect(budget.regularUsed).toBeLessThanOrEqual(2 * budget.budgetFloors);
			expect(fastLlmCalls).toBeLessThan(500); // 0-LLM prefilter 短路了低信号回合
			expect(deepLlmCalls).toBeGreaterThanOrEqual(45);

			const archives = readRollingArchives(store, storyId);
			expect(archives.length).toBeGreaterThan(0);

			// 热路径不再写入 entity_summary_cache，由 rebuildEntitySummaryCache 按需确定性重算且严格 <= 365 字（抑噪）
			const chen = store.findEntityByName(storyId, "陈伯");
			expect(chen).not.toBeNull();
			expect(store.listEntitySummaryCache(storyId)).toEqual([]);

			const rebuilt = rebuildEntitySummaryCache(
				store,
				storyId,
				(head as { id: string }).id,
			);
			const chenSummary = rebuilt.find((e) => e.entityId === chen?.id);
			expect(chenSummary).toBeDefined();
			expect((chenSummary?.mergedSummary ?? "").length).toBeLessThanOrEqual(
				365,
			);
			expect(chenSummary?.sourceArchiveCount).toBe(deepLlmCalls);

			// 幂等重算校验
			const rebuiltAgain = rebuildEntitySummaryCache(
				store,
				storyId,
				(head as { id: string }).id,
			);
			expect(
				rebuiltAgain.find((e) => e.entityId === chen?.id)?.mergedSummary,
			).toBe(chenSummary?.mergedSummary);

			// 10 个 2 字中文关键词跨 500 轮 FTS5 召回 = 100%
			let needleHits = 0;
			for (const token of NEEDLE_TOKENS_10) {
				const matches = store.searchChunks(token, {
					storyId,
					beforeNodeId: (head as { id: string }).id,
					limit: 20,
				});
				if (matches.some((m) => m.parentText?.includes(token) === true)) {
					needleHits += 1;
				}
			}
			expect(needleHits).toBe(NEEDLE_TOKENS_10.length);

			console.info(
				"[bench-500]",
				JSON.stringify({
					turns: 500,
					confirmedNodes: path.length - 1,
					meanPrefixStabilityRate: Number(meanPrefixStabilityRate.toFixed(6)),
					maxHotSuffixTokens: maxHotSuffix,
					meanHotSuffixTokens: Number(
						(
							hotSuffixTokens.reduce((a, b) => a + b, 0) /
							hotSuffixTokens.length
						).toFixed(2),
					),
					sceneAnchorTransitionsChecked,
					sceneAnchorBreaks,
					hit5m: Number(hit5m.toFixed(6)),
					hit1h: Number(hit1h.toFixed(6)),
					fastLlmCalls,
					deepLlmCalls,
					rollingLlmCalls,
					totalDualSpeedCalls,
					budgetRegularUsed: budget.regularUsed,
					budgetRegularLimit: budget.regularLimit,
					rollingArchivesCount: archives.length,
					chenMergedChars: chenSummary?.mergedSummary.length ?? 0,
					needleHits,
					needleTotal: NEEDLE_TOKENS_10.length,
					rebuildCounts,
				}),
			);
		} finally {
			await assembled.dispose();
			store.close();
		}
	});

	it("Block 2：1000 助手楼（2000 已确认楼层）尺度扩展：85 场实体合并缓存抑噪压缩（>4000 -> <=365 字）、20 个二字词召回 >= 95%、951..1000 实时跨场 0 字节破坏", async () => {
		const store = StoryStore.open(":memory:");
		const storyId = "bench-1000-scale";
		seedWorldCodexStory(store, storyId);
		store.updateStorySettings(storyId, {
			featureSwitches: { choices: false },
		});

		const needleByFloor = new Map<number, string>();
		NEEDLE_TOKENS_20.forEach((token, idx) => {
			needleByFloor.set(8 + idx * 50, token);
		});

		const chen = store.findEntityByName(storyId, "陈伯");
		expect(chen).not.toBeNull();
		const nodeTokenEstimator = createPromptViewNodeTokenEstimator(
			store,
			storyId,
		);

		let parentId = "a0";
		let sceneStartId = "a0";
		let rawArchiveNoiseChars = 0;

		// 批量构造 1..950 助手楼（1,900 个节点）与 80 个历史场次归档（含大量重复噪声）
		store.uow.run(() => {
			for (let floor = 1; floor <= 950; floor += 1) {
				const uId = `u${floor}`;
				const aId = `a${floor}`;
				store.appendNode({
					id: uId,
					storyId,
					parentId,
					role: "user",
					raw: buildBenchUserText(floor),
				});
				const aRaw = buildBenchAssistantText(floor, needleByFloor);
				store.appendNode({
					id: aId,
					storyId,
					parentId: uId,
					role: "assistant",
					raw: aRaw,
				});
				if (floor === 1 || (floor - 1) % 12 === 0) {
					sceneStartId = aId;
				}
				const sceneEnds = floor % 12 === 0 || floor === 950;
				store.saveSceneLog({
					nodeId: aId,
					storyId,
					beat: "值守",
					present: ["林雪", "沈青"],
					sceneEnds,
					sceneCard: null,
					bits: [],
					conditions: [],
					states: [],
					quotes: { submitted: 0, verified: 0 },
					repairs: [],
				});
				if (sceneEnds) {
					const sceneIndex = Math.ceil(floor / 12);
					const wantText = `第${sceneIndex}场重复确认旧仓库封条与缆绳长度保持原状_${"冗长记录".repeat(6)}`;
					const unresolvedText = `第${sceneIndex}场待核对港务账本细节_${"附注说明".repeat(4)}`;
					rawArchiveNoiseChars += wantText.length + unresolvedText.length;
					store.saveSceneArchive({
						endNodeId: aId,
						storyId,
						startNodeId: sceneStartId,
						floorCount: floor % 12 === 0 ? 12 : floor % 12,
						boundary: "scene-ends",
						summary: `第${sceneIndex}场完成常规巡检。`,
						present: ["林雪", "沈青", "陈伯"],
						profiles: [
							{
								who: "陈伯",
								want: wantText,
								hide: null,
								speech: null,
								unresolved: unresolvedText,
							},
						],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
					});
				}
				parentId = aId;
			}
		});

		expect(rawArchiveNoiseChars).toBeGreaterThan(4_000);
		await yieldEventLoop();
		// 将 1..949 已入库的场记历史行标为 done，使 951..1000 实时排空仅处理新产生的楼层
		store.uow.run(() => {
			const seededJobs = store.enqueueMissingBackgroundJobs({
				storyId,
				kinds: ["scene_log"],
				conditions: { scene_log: "confirmed" },
			});
			for (const job of seededJobs) {
				store.startBackgroundJob(job.id);
				store.finishBackgroundJob(job.id);
			}
		});
		await yieldEventLoop();
		// 在 950 轮深度上推进并切换滚动章节归档，使近端窗口稳定保持在 hMaxTokens 以内
		const bgDummyClient: LlmClient = {
			async complete() {
				return {
					text: "历史章节前情摘要。",
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "synthetic-bg",
					channel: "synthetic-local",
					usage: {
						promptTokens: 100,
						completionTokens: 12,
						totalTokens: 112,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			},
		};
		for (let round = 0; round < 12; round += 1) {
			const prewarmed = await prewarmRollingArchive({
				store,
				client: bgDummyClient,
				storyId,
				anchorNodeId: "a950",
				windowOptions: { estimateNodeTokens: nodeTokenEstimator },
			});
			if (prewarmed.status !== "prewarmed") break;
			const swapped = reconcileRollingArchiveForNode(store, storyId, "a950", {
				estimateNodeTokens: nodeTokenEstimator,
			});
			await yieldEventLoop();
			if (swapped.action !== "swapped") break;
		}

		const assembler = new StoryPluginAssembler();
		const assembled = await assembler.assemble({
			store,
			storyId,
			characterPrompt: buildBaseCharacterPrompt(),
			persona: "林雪：沉稳细致的水文记录员。",
		});

		let clockMs = Date.UTC(2026, 2, 1, 8, 0, 0);
		const now = () => clockMs;
		const estimator = createTokenEstimator();

		let currentFloor = 950;
		let pendingMessages: readonly LlmMessage[] = [];
		let pendingBp3: number | null = null;
		const writerClient: LlmStreamingClient = {
			async complete() {
				throw new Error("unused");
			},
			stream(request) {
				pendingMessages = request.messages;
				pendingBp3 = request.cacheBreakpoints?.bp3MessageIndex ?? null;
				const text = buildBenchAssistantText(currentFloor, needleByFloor);
				const completionTokens = estimator(text);
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: text });
					return {
						text,
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "synthetic-writer",
						channel: "synthetic-local",
						usage: {
							promptTokens: 8_000,
							completionTokens,
							totalTokens: 8_000 + completionTokens,
							reasoningTokens: 0,
							cachedTokens: 7_200,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: { text, reasoning: "" },
					};
				});
			},
		};

		const bgClient: LlmClient = {
			async complete(request) {
				const sys = request.messages[0]?.content ?? "";
				if (!sys.includes("你是故事的场记") && sys.includes("scene_review")) {
					return {
						text: JSON.stringify({
							summary: "深海观测段完成交接。",
							present: ["林雪", "沈青", "陈伯"],
							profiles: [
								{
									who: "陈伯",
									want: "收工清点缆绳",
									hide: null,
									speech: null,
									unresolved: "备用灯油待补",
								},
							],
							informed: [],
							stateChanges: [],
							cluesOpened: [],
							cluesClosed: [],
							notebook: [],
						}),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "synthetic-deep",
						channel: "synthetic-local",
						usage: {
							promptTokens: 200,
							completionTokens: 60,
							totalTokens: 260,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: null,
					};
				}
				if (sys.includes("你是故事章摘要器")) {
					return {
						text: "长程章归档：观测站各项交接平稳延续。",
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "synthetic-bg",
						channel: "synthetic-local",
						usage: {
							promptTokens: 160,
							completionTokens: 24,
							totalTokens: 184,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: null,
					};
				}
				const usr = request.messages[1]?.content ?? "";
				const rawFloor = extractLastAssistantRaw(usr);
				const numMatch = /第(\d+)行/.exec(rawFloor);
				const floorNum = numMatch ? Number(numMatch[1]) : currentFloor;
				const sceneEnds = floorNum > 0 && floorNum % 10 === 0;
				return {
					text: JSON.stringify({
						beat: "深程巡检",
						states: [],
						present: ["林雪", "沈青", "陈伯"],
						sceneEnds,
						...(sys.includes("- sceneCard：")
							? {
									sceneCard: {
										present: [{ who: "沈青", want: "收拢本场巡检结果" }],
										change: "观测站线索逐渐明晰",
									},
								}
							: {}),
						...(sys.includes("- options：")
							? {
									options: ["继续核对观测记录", "查看防波堤外海雾"],
								}
							: {}),
						...(sys.includes("- events：") ? { events: [] } : {}),
						...(sys.includes("- will：") ? { will: [] } : {}),
					}),
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "synthetic-fast",
					channel: "synthetic-local",
					usage: {
						promptTokens: 180,
						completionTokens: 40,
						totalTokens: 220,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			},
		};

		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		let anchorChecked = 0;
		let anchorBreaks = 0;
		let maxHotSuffix = 0;
		let prevMessages: readonly LlmMessage[] = [];
		let prevBp3: number | null = null;
		let prevSceneEnded = true; // a950 ended its scene
		let prevAssistantNodeId: string | null = "a950";

		try {
			for (let floor = 951; floor <= 1000; floor += 1) {
				currentFloor = floor;
				const turn = await runChatTurn({
					store,
					client: writerClient,
					storyId,
					userText: buildBenchUserText(floor),
					template,
					providers: assembled.providers,
					budgetTokens: 28_000,
					structuredOutput: "text-tags",
					model: "synthetic-writer",
					now,
				});
				const cache = requireValue(turn.trace.cache, "回合 Trace 缺少缓存统计");
				const hotTokens = cache.zoneTokens?.hotSuffix ?? 0;
				if (hotTokens > maxHotSuffix) maxHotSuffix = hotTokens;
				expect(hotTokens).toBeLessThanOrEqual(800);

				if (
					floor > 951 &&
					prevSceneEnded &&
					prevBp3 !== null &&
					cache.prefixRebuildReason === null
				) {
					anchorChecked += 1;
					if (
						!isSceneAnchorPrefixIntact(prevMessages, pendingMessages, prevBp3)
					) {
						anchorBreaks += 1;
					}
				}
				prevMessages = pendingMessages;
				prevBp3 = pendingBp3;

				const head = store.getHead(storyId);
				if (head) {
					reconcileRollingArchiveForNode(store, storyId, head.id, {
						estimateNodeTokens: nodeTokenEstimator,
					});
				}
				await drainBackgroundJobs({
					store,
					registry: assembled.backgroundRegistry,
					client: bgClient,
					storyId,
					kinds: ["scene_log", "scene_archive", "rolling_archive"],
					gapSeconds: 240,
					limit: 20,
					now,
				});
				if (floor % 5 === 0) {
					await yieldEventLoop();
				}
				prevSceneEnded =
					prevAssistantNodeId !== null &&
					store.getSceneLog(prevAssistantNodeId)?.sceneEnds === true;
				prevAssistantNodeId = turn.node.id;
				clockMs += 240_000;
			}

			const head = store.getHead(storyId);
			expect(head).not.toBeNull();
			const headId = (head as { id: string }).id;
			const path = store.getPathToHead(storyId);
			// a0 + 1000 user + 1000 assistant = 2001 nodes (2000 confirmed floors)
			expect(path).toHaveLength(2001);
			expect(anchorChecked).toBeGreaterThanOrEqual(4);
			expect(anchorBreaks).toBe(0);

			// 85 场实体合并缓存抑噪压缩：>4,000 字原始轨迹 -> <= 365 字
			const caches = rebuildEntitySummaryCache(store, storyId, headId);
			const chenCache = caches.find((entry) => entry.entityId === chen?.id);
			expect(chenCache).toBeDefined();
			expect(chenCache?.sourceArchiveCount).toBeGreaterThanOrEqual(84);
			expect((chenCache?.mergedSummary ?? "").length).toBeLessThanOrEqual(365);

			// 20 个 2 字中文关键词跨 1000 助手楼（2000 节点）FTS5 bigram 召回 >= 95%
			let hits = 0;
			for (const token of NEEDLE_TOKENS_20) {
				const matches = store.searchChunks(token, {
					storyId,
					beforeNodeId: headId,
					limit: 20,
				});
				if (matches.some((m) => m.parentText?.includes(token) === true)) {
					hits += 1;
				}
			}
			const recallRate = hits / NEEDLE_TOKENS_20.length;
			expect(recallRate).toBeGreaterThanOrEqual(0.95);

			// 跨 1000 楼实体语义混合检索同样可用
			const retrieved = await retrieveMemory({
				store,
				storyId,
				query: "钟楼铜锁",
				entityNames: ["林雪"],
				beforeNodeId: headId,
			});
			expect(retrieved.hits.length).toBeGreaterThan(0);

			console.info(
				"[bench-1000]",
				JSON.stringify({
					confirmedNodes: path.length - 1,
					rawArchiveNoiseChars,
					mergedSummaryChars: chenCache?.mergedSummary.length ?? 0,
					compressionRatio: Number(
						(
							(chenCache?.mergedSummary.length ?? 0) / rawArchiveNoiseChars
						).toFixed(4),
					),
					sourceArchiveCount: chenCache?.sourceArchiveCount ?? 0,
					needleHits: hits,
					needleTotal: NEEDLE_TOKENS_20.length,
					recallRate,
					anchorChecked,
					anchorBreaks,
					maxHotSuffix,
				}),
			);
		} finally {
			await assembled.dispose();
			store.close();
		}
	});

	it("Block 3：open_threads + 正向认知隔离 vs. 负向「X不知道」A/B 合成对比（零粉红大象、零跨视角泄密）", async () => {
		const NEGATIVE_PHRASES = [
			"不知道",
			"不知情",
			"unaware",
			"uninformed",
		] as const;
		const countNegativePhrases = (text: string): number => {
			let total = 0;
			const lower = text.toLowerCase();
			for (const phrase of NEGATIVE_PHRASES) {
				let idx = lower.indexOf(phrase);
				while (idx !== -1) {
					total += 1;
					idx = lower.indexOf(phrase, idx + phrase.length);
				}
			}
			return total;
		};

		// ── Group A（对照）：负向「X不知道」提示 + 无 open_threads ──
		const controlStore = StoryStore.open(":memory:");
		controlStore.createStory({ id: "ab-control", title: "对照组" });
		const cu1 = controlStore.appendNode({
			id: "cu1",
			storyId: "ab-control",
			parentId: null,
			role: "user",
			raw: "我向沈青询问仓库钥匙的下落。",
		});
		const ca1 = controlStore.appendNode({
			id: "ca1",
			storyId: "ab-control",
			parentId: cu1.id,
			role: "assistant",
			raw: "沈青随口提起银怀表夹层里藏着密室钥匙。",
		});
		const controlPrompt =
			"设定提示：沈青不知道银怀表夹层里藏着密室钥匙，请勿让沈青表现得像知情。";
		const groupANegativePhrases = countNegativePhrases(controlPrompt);
		const groupAPinkElephantTerms = controlPrompt.includes("银怀表夹层")
			? 1
			: 0;
		expect(groupANegativePhrases).toBeGreaterThan(0);
		expect(groupAPinkElephantTerms).toBeGreaterThan(0);

		const linControl = controlStore.upsertEntity({
			storyId: "ab-control",
			kind: "character",
			name: "林雪",
			source: "manual",
		});
		controlStore.upsertEntity({
			storyId: "ab-control",
			kind: "character",
			name: "沈青",
			source: "manual",
		});
		controlStore.upsertEntityProfile({
			entityId: linControl.id,
			storyId: "ab-control",
			roleInStory: "main",
			publicProfile: "保管物品",
			secrets: [
				{
					id: "sec-control",
					fact: "银怀表夹层藏着密室钥匙",
					knownBy: ["林雪"],
					mistakenBeliefs: { 沈青: "以为钥匙早就遗失在旧港区" },
				},
			],
		});
		const controlPrefilter = runScenePrefilter({
			store: controlStore,
			storyId: "ab-control",
			nodeId: ca1.id,
			raw: ca1.raw,
			sceneStarts: true,
			lastPlayerRaw: cu1.raw,
			parts: {
				options: false,
				events: false,
				will: false,
			},
		});
		expect(
			controlPrefilter.hints.some((h) => h.kind === "suspectedInfoLeak"),
		).toBe(true);
		// 对照组无 open_threads
		const groupAThreadRecall =
			controlStore.listOpenThreads("ab-control").length;
		expect(groupAThreadRecall).toBe(0);
		controlStore.close();

		// ── Group B（实验）：world-codex secrets_json + mistakenBeliefs + open_threads + viewpoint 隔离 ──
		const treatStore = StoryStore.open(":memory:");
		treatStore.createStory({ id: "ab-treatment", title: "实验组" });
		const tu1 = treatStore.appendNode({
			id: "tu1",
			storyId: "ab-treatment",
			parentId: null,
			role: "user",
			raw: "我走近长桌，询问沈青下一步打算。",
		});
		const ta1 = treatStore.appendNode({
			id: "ta1",
			storyId: "ab-treatment",
			parentId: tu1.id,
			role: "assistant",
			raw: "沈青收起海图，提议先去码头核对昨晚的封条。",
		});
		const tu2 = treatStore.appendNode({
			id: "tu2",
			storyId: "ab-treatment",
			parentId: ta1.id,
			role: "user",
			raw: "林雪打开怀表夹层，把密室钥匙亮给沈青看。",
		});
		const ta2 = treatStore.appendNode({
			id: "ta2",
			storyId: "ab-treatment",
			parentId: tu2.id,
			role: "assistant",
			raw: "沈青看清银怀表夹层里的密室钥匙后愣了一瞬，终于明白钥匙一直没丢。",
		});

		const lin = treatStore.upsertEntity({
			storyId: "ab-treatment",
			kind: "character",
			name: "林雪",
			source: "manual",
		});
		const shen = treatStore.upsertEntity({
			storyId: "ab-treatment",
			kind: "character",
			name: "沈青",
			source: "manual",
		});
		treatStore.upsertEntityProfile({
			entityId: lin.id,
			storyId: "ab-treatment",
			roleInStory: "protagonist",
			summary: "水文记录员",
			publicProfile: "随身带着一只旧铜怀表。",
			secrets: [
				{
					id: "sec-watch",
					fact: "银怀表夹层里藏着密室钥匙",
					knownBy: [lin.id],
					mistakenBeliefs: {
						[shen.id]: "以为钥匙早已丢失在旧港区",
					},
					unlockWhen: "林雪当面打开银怀表夹层",
				},
			],
		});
		treatStore.upsertEntityProfile({
			entityId: shen.id,
			storyId: "ab-treatment",
			roleInStory: "main",
			summary: "灯塔技师",
			publicProfile: "专心校对灯塔透镜。",
		});
		treatStore.saveSceneLog({
			nodeId: ta1.id,
			storyId: "ab-treatment",
			beat: "试探",
			present: ["林雪", "沈青"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		treatStore.insertMemoryEvents([
			{
				id: "ev-secret",
				storyId: "ab-treatment",
				sourceNodeId: ta1.id,
				ordinal: 1,
				storyTime: "十月初一",
				location: "灯室",
				participants: ["林雪"],
				importance: 0.9,
				knowers: ["林雪"],
				text: "林雪独自检查了银怀表夹层里的密室钥匙。",
				source: "scene_log",
			},
		]);

		// open_threads 生命周期：open -> advancing -> resolved（同表原位更新）
		const opened = treatStore.upsertOpenThread({
			id: "thread-watch-key",
			storyId: "ab-treatment",
			title: "银怀表密室钥匙归属",
			status: "open",
			entityIds: [lin.id, shen.id],
			sourceNodeId: ta1.id,
		});
		expect(opened.status).toBe("open");

		const l0Before =
			renderCodexConstantL0(treatStore, "ab-treatment", ta1.id)?.text ?? "";
		const l1Before =
			renderCodexSceneL1(treatStore, "ab-treatment", ta1.id)?.text ?? "";
		const l2Before =
			recallCodexL2Fallback(treatStore, "ab-treatment", ta1.id, "钥匙")?.text ??
			"";
		const cardBefore =
			renderSituationCard(treatStore, "ab-treatment", ta1.id)?.text ?? "";
		const selfCheckBefore = buildSelfCheckList(
			treatStore,
			"ab-treatment",
			ta1.id,
		).join("\n");
		const wsSecretBefore = executeWorkspaceReadTool(
			"file_read",
			{ path: "故事/秘密.md" },
			{
				store: treatStore,
				storyId: "ab-treatment",
				anchorNodeId: ta1.id,
				draft: null,
				notes: null,
			},
		).content;
		const codexAsShen = await executeReadTool(
			CODEX_LOOKUP_TOOL_NAME,
			{ query: "林雪" },
			{
				store: treatStore,
				storyId: "ab-treatment",
				beforeNodeId: ta1.id,
				viewpoint: "沈青",
			},
		);
		const memAsShen = await retrieveMemory({
			store: treatStore,
			storyId: "ab-treatment",
			query: "银怀表夹层",
			beforeNodeId: ta1.id,
			viewpoint: "沈青",
		});

		const combinedTreatmentOutputs = [
			l0Before,
			l1Before,
			l2Before,
			cardBefore,
			selfCheckBefore,
			wsSecretBefore,
			codexAsShen,
		].join("\n");
		const groupBNegativePhrases = countNegativePhrases(
			combinedTreatmentOutputs,
		);
		expect(groupBNegativePhrases).toBe(0);
		expect(l1Before).toContain("沈青 当前认为：「以为钥匙早已丢失在旧港区」");
		expect(l0Before).toContain("银怀表密室钥匙归属");

		// 视角隔离：沈青视角下零秘密泄露（既看不到私密事实也看不到仅林雪可见事件）
		const groupBCrossViewpointLeaks =
			(codexAsShen.includes("银怀表夹层") ? 1 : 0) +
			memAsShen.hits.filter((hit) => hit.parentText?.includes("银怀表夹层"))
				.length +
			memAsShen.routes
				.filter((route) => route.route === "bm25")
				.reduce((sum, route) => sum + route.items.length, 0);
		expect(groupBCrossViewpointLeaks).toBe(0);

		// 推进 open_thread -> advancing -> resolved，并模拟 knowledge 揭示秘密
		treatStore.upsertOpenThread({
			id: "thread-watch-key",
			storyId: "ab-treatment",
			title: "银怀表密室钥匙归属",
			status: "advancing",
			entityIds: [lin.id, shen.id],
			sourceNodeId: ta1.id,
		});
		expect(treatStore.listOpenThreads("ab-treatment")).toHaveLength(1);
		expect(treatStore.listOpenThreads("ab-treatment")[0]?.status).toBe(
			"advancing",
		);

		treatStore.appendStateDiff({
			storyId: "ab-treatment",
			nodeId: ta2.id,
			source: "model",
			path: ["knowledge", "沈青", "k-watch"],
			op: "set",
			value: { factId: "sec-watch", text: "林雪当面展示了银怀表夹层钥匙" },
		});
		const secretsAfter = readMemorySecrets(treatStore, "ab-treatment", ta2.id);
		expect(secretsAfter[0]?.knowers).toEqual(["林雪", "沈青"]);
		expect(secretsAfter[0]?.mistakenBeliefs).toEqual({});

		treatStore.upsertOpenThread({
			id: "thread-watch-key",
			storyId: "ab-treatment",
			title: "银怀表密室钥匙归属",
			status: "resolved",
			entityIds: [lin.id, shen.id],
			sourceNodeId: ta1.id,
			resolvedNodeId: ta2.id,
		});
		const threadsAll = treatStore.listOpenThreads("ab-treatment");
		expect(threadsAll).toHaveLength(1);
		expect(threadsAll[0]?.status).toBe("resolved");
		expect(threadsAll[0]?.resolvedNodeId).toBe(ta2.id);

		const l0AfterResolve =
			renderCodexConstantL0(treatStore, "ab-treatment", ta2.id)?.text ?? "";
		expect(l0AfterResolve).not.toContain("银怀表密室钥匙归属");

		console.info(
			"[bench-ab]",
			JSON.stringify({
				groupA: {
					negativeEpistemicPhrases: groupANegativePhrases,
					pinkElephantTerms: groupAPinkElephantTerms,
					suspectedInfoLeakFlagged: true,
					openThreadCount: groupAThreadRecall,
				},
				groupB: {
					negativeEpistemicPhrases: groupBNegativePhrases,
					crossViewpointLeaks: groupBCrossViewpointLeaks,
					positiveBeliefClearedAfterReveal:
						Object.keys(secretsAfter[0]?.mistakenBeliefs ?? {}).length === 0,
					openThreadLifecycleRows: threadsAll.length,
					resolvedRemovedFromActiveIndex:
						!l0AfterResolve.includes("银怀表密室钥匙归属"),
				},
			}),
		);

		treatStore.close();
	});
});
