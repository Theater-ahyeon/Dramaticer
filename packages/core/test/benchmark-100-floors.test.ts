import { describe, expect, it } from "vitest";
import {
	type LlmCacheBreakpoints,
	type LlmClient,
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	type PrefixRebuildReason,
	type RerollReason,
	type StoryStore,
	type TokenEstimator,
	assembleContext,
	compileChatTurn,
	createDefaultBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	createPromptViewNodeTokenEstimator,
	createStandardChatSlots,
	createTokenEstimator,
	drainBackgroundJobs,
	readBackgroundBudgetSnapshot,
	readPendingChapterArchive,
	readRerollRates,
	readRollingArchives,
	readRollingRevision,
	reconcileRollingArchiveForNode,
	regenerateAssistantTurn,
	runChatTurn,
	writeRollingArchiveConfig,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const STORY_ID = "bench-100-floors";

function requireValue<T>(value: T | null | undefined, label: string): T {
	if (value === null || value === undefined) throw new Error(label);
	return value;
}

const FIVE_MIN_TTL_MS = 300_000;
const ONE_HOUR_TTL_MS = 3_600_000;

/** 模拟人类 3–8 分钟阅读间隔（毫秒）：混合 <= 300s 命中与 > 300s 过期场景。 */
const HUMAN_READ_GAPS_MS: readonly number[] = [
	180_000, 240_000, 330_000, 210_000, 420_000, 270_000, 480_000, 195_000,
	360_000, 300_000,
];

interface RerollSpec {
	readonly floor: number;
	readonly reason: RerollReason;
}

const REROLL_SCHEDULE: readonly RerollSpec[] = [
	{ floor: 6, reason: "too-short" },
	{ floor: 24, reason: "not-progressed" },
	{ floor: 48, reason: "off-character" },
	{ floor: 72, reason: "avoid-line" },
	{ floor: 90, reason: "too-short" },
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

/** 真实按序列化前缀串与三级断点（BP1/BP2/BP3）及 TTL 模拟服务端前缀缓存命中。 */
class PrefixCacheSimulator {
	readonly #ttlMs: number;
	readonly #estimator: TokenEstimator;
	readonly #entries = new Map<string, CacheEntry>();

	constructor(ttlMs: number, estimator: TokenEstimator) {
		this.#ttlMs = ttlMs;
		this.#estimator = estimator;
	}

	evaluate(request: LlmRequest, nowMs: number): CacheSimStep {
		const serialized = request.messages.map((message) =>
			serializeLlmMessage(message),
		);
		const msgTokens = serialized.map((text) => this.#estimator(text) + 4);
		const totalPromptTokens = msgTokens.reduce((sum, n) => sum + n, 0) + 64;

		const bp = request.cacheBreakpoints;
		const bp1 = normalizeBpIndex(
			bp?.bp1MessageIndex ?? null,
			serialized.length,
		);
		const bp2 = normalizeBpIndex(
			bp?.bp2MessageIndex ?? null,
			serialized.length,
		);
		const bp3 = normalizeBpIndex(
			bp?.bp3MessageIndex ?? null,
			serialized.length,
		);
		const maxBp = maxNonNullIndex(bp1, bp2, bp3);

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
			keyAcc =
				idx === 0 ? serialized[idx] : `${keyAcc}\u0001${serialized[idx]}`;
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

function serializeLlmMessage(message: LlmMessage): string {
	return `${message.role}\u0000${message.content}`;
}

function normalizeBpIndex(index: number | null, length: number): number | null {
	if (index === null || index < 0 || index >= length) return null;
	return index;
}

function maxNonNullIndex(
	a: number | null,
	b: number | null,
	c: number | null,
): number | null {
	let best: number | null = null;
	for (const val of [a, b, c]) {
		if (val !== null && (best === null || val > best)) {
			best = val;
		}
	}
	return best;
}

function buildColdCharacterPrompt(): string {
	const blocks = [
		"故事舞台位于北纬四十度外海的星港观测站与旧灯塔群，常年受寒流、潮汐暗流与季节性浓雾影响。",
		"三位主要驻站人物各有明确分工：沈微负责灯塔光学透镜维护与夜间航道值守，性格沉稳寡言，习惯在值班簿里用铅笔标注风向与雾线高度；陆航负责无线电台与气象潮汐记录，心思缜密且保留着二十年前的海图测绘草稿；周明负责码头补给船调度与旧仓库盘点，熟悉岛上每一条石阶捷径与暗礁分布。",
		"观测站的主楼由青灰花岗岩砌成，底层是配电室与电报房，二层是值班大厅与档案柜，三层连通螺旋铁梯直达灯室。每逢大潮之夜，防波堤外侧的铸铁潮汐钟会随着海水涨落自动鸣响，钟声在浓雾中能传出两海里。",
		"叙事基调保持克制写实的海岛悬疑氛围：注重环境声响、仪表读数、潮位变化与人物动作细节，不夸大奇幻要素，人物对白简洁贴合身份，推动线索逐步显影。",
		"人物关系约束：沈微与陆航长期在电报与值班记录上互相校对，彼此信任但对旧灯塔封存原因各有顾虑；周明对陌生船只格外警觉，任何涉及仓储清单的变动都会先核对封条日期。",
		"描写准则：每次场景推进都要交代时间、能见度、潮位或风声变化中的至少两项，让读者能通过感官细节判断局势走向；对话段落与行动描写交替展开，避免空泛总结。",
	];
	return blocks.join("\n").repeat(3);
}

function buildPersonaPrompt(): string {
	return [
		"你扮演新调任至星港观测站的见习水文记录员林远，随身携带防水测绘本、铜壳怀表与旧港口通行牌。",
		"林远习惯先观察环境细节再发问，重视实测数据与手写档案，在面对沈微、陆航与周明时保持礼貌而有分寸的距离感。",
		"遇到异常记录时，林远倾向于先核对潮汐钟刻度与值班日志，再决定是否向驻站前辈当面求证。",
	].join("\n");
}

function seedSyntheticStory(store: StoryStore): void {
	store.createStory({ id: STORY_ID, title: "星港灯塔档案" });
	store.updateStorySettings(STORY_ID, {
		featureTier: "standard",
		sceneLogEnabled: true,
		gapPlanSeconds: 212,
		budgetTokens: 28_000,
	});
	writeRollingArchiveConfig(store, STORY_ID, {
		enabled: true,
		hMaxTokens: 10_000,
		prewarmRatio: 0.72,
		swapRatio: 0.85,
		hardCapRatio: 0.95,
		archiveSliceRatio: 0.35,
	});
	store.appendNode({
		id: "a0",
		storyId: STORY_ID,
		parentId: null,
		role: "assistant",
		raw: "十月的海雾漫过星港防波堤，观测站底层的铸铁潮汐钟刚好敲响八点，值班灯台的橙光在雨帘里缓缓亮起。",
	});
	store.insertLoreEntries([
		{
			id: "lore-const-1",
			storyId: STORY_ID,
			name: "星港值班规程",
			content:
				"观测站实行四班轮值，每日整点记录气压、风速、能见度与灯台焦距；若海雾能见度低于三百米，须加开雾笛信号并由两名值班员共同签字核验。",
			constant: true,
			source: "bench:const-1",
		},
		{
			id: "lore-const-2",
			storyId: STORY_ID,
			name: "铸铁潮汐钟结构",
			content:
				"潮汐钟与防波堤水井浮标相连，通过黄铜齿轮组把潮位高度换算为刻度盘上的指针偏角，每隔两小时在整点位置触发一次沉闷钟鸣。",
			constant: true,
			source: "bench:const-2",
		},
		{
			id: "lore-const-3",
			storyId: STORY_ID,
			name: "旧灯塔封存记录",
			content:
				"北侧旧灯塔于十八年前停用，底门加装了双锁铜栓，钥匙分别由灯台组与补给组保管；档案室保留着当年的航标迁移清单与海床测深表。",
			constant: true,
			source: "bench:const-3",
		},
		{
			id: "lore-dyn-1",
			storyId: STORY_ID,
			name: "潮汐钟刻痕",
			content:
				"潮汐钟内侧铜壁上刻有一行浅浅的日期数字，只有在退潮至警戒线以下时才会露出完整字样。",
			constant: false,
			keywords: ["潮汐钟"],
			source: "bench:dyn-1",
		},
		{
			id: "lore-dyn-2",
			storyId: STORY_ID,
			name: "雾灯塔旧窗",
			content:
				"雾灯塔二层朝北的百叶窗卡扣曾被海盐锈蚀，如今只留了一根细麻绳从内侧系住。",
			constant: false,
			keywords: ["雾灯塔"],
			source: "bench:dyn-2",
		},
		{
			id: "lore-dyn-3",
			storyId: STORY_ID,
			name: "暗礁志编号",
			content:
				"暗礁志中标为丙字七号的礁盘在秋分大潮时露出水面，礁石背阴处有一座早年留下的铁环系泊桩。",
			constant: false,
			keywords: ["暗礁志"],
			source: "bench:dyn-3",
		},
		{
			id: "lore-dyn-4",
			storyId: STORY_ID,
			name: "电报室频率表",
			content:
				"电报室墙上的频率表用红笔圈出了凌晨两点的气象播报波段，旁边注着一段短暂的呼号。",
			constant: false,
			keywords: ["电报室"],
			source: "bench:dyn-4",
		},
	]);
}

const LOCATIONS = [
	"值班大厅",
	"电报室",
	"防波堤石阶",
	"雾灯塔廊道",
	"档案库",
	"码头补给仓",
] as const;

const DYNAMIC_TOPICS = [
	"检查潮汐钟刻度与浮标拉索",
	"沿雾灯塔外侧巡视灯台透镜",
	"对照暗礁志核对今日涨落潮时间",
	"前往电报室抄录凌晨风向报文",
	"整理观测站二楼档案柜的编号卡",
] as const;

function buildSyntheticUserText(floor: number): string {
	const loc = LOCATIONS[floor % LOCATIONS.length];
	const topic = DYNAMIC_TOPICS[floor % DYNAMIC_TOPICS.length];
	const hour = (8 + Math.floor(floor / 4)) % 24;
	const minute = (floor * 15) % 60;
	const timeLabel = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
	return `第${floor}轮，${timeLabel}。我合上防水测绘本走进${loc}，先记录此刻气压与风向变化，随后顺着既定路线${topic}，并向在场的沈微和陆航询问上一班记录里的细微偏差，确认封条和钟声时刻是否对得上号。`;
}

function buildSyntheticAssistantText(floor: number, isReroll: boolean): string {
	const loc = LOCATIONS[floor % LOCATIONS.length];
	const actor = floor % 2 === 0 ? "沈微" : "陆航";
	const helper = floor % 3 === 0 ? "周明" : "沈微";
	const versionTag = isReroll ? "修订记录" : "当班观测";
	const quote = `${actor}翻开值班簿指出第${floor}轮潮位误差在正常范围之内`;
	return [
		`海风推开${loc}半掩的百叶窗，屋檐滴下的水珠在石阶上敲出清脆节拍，墙角气压计指针微微向左偏了半格。`,
		`${actor}站在长桌旁把油灯芯拨高一寸，借着暖黄光线核对表盘刻度与铅笔批注，顺手把一份${versionTag}递到你的手边。`,
		`“${quote}，但北侧水井的浮标绳比昨晚松了两寸，”${actor}抬起视线看向窗外泛白的雾线，“等${helper}清点完货箱回来，我们再去堤岸复测一遍。”`,
		"窗外远处传来沉缓的钟鸣，防波堤上的航标灯随浪影明灭了一次。",
	].join("\n");
}

function extractLastAssistantFloorRaw(userPrompt: string): string {
	const matches = [
		...userPrompt.matchAll(
			/<楼层 id="[^"]+" 角色="assistant">\n([\s\S]*?)\n<\/楼层>/g,
		),
	];
	const last = matches.at(-1)?.[1] ?? "";
	return last;
}

interface CapturedTurnTelemetry {
	readonly floor: number;
	readonly isReroll: boolean;
	readonly nodeId: string;
	readonly breakpoints: LlmCacheBreakpoints;
	readonly prefixStabilityRate: number | null;
	readonly prefixRebuildReason: PrefixRebuildReason | null;
	readonly degraded: boolean;
	readonly breakFloor: number | null;
	readonly sim5m: CacheSimStep;
	readonly sim1h: CacheSimStep;
}

describe("p1a-decouple/07：离线确定性 100 楼合成基线与缓存断点/TTL 验证", () => {
	it("连续运行 100 楼（含滚动归档、场记、5 次带原因重 roll 与 3–8 分钟人类阅读间隔）：冷前缀稳定率 >= 95%、BP1/BP2/BP3 单调不退化、1h TTL 命中率高于 5m", async () => {
		const { store } = openTempStore();
		seedSyntheticStory(store);

		let clockMs = Date.UTC(2026, 0, 1, 8, 0, 0);
		const now = () => clockMs;

		const estimator = createTokenEstimator();
		const nodeTokenEstimator = createPromptViewNodeTokenEstimator(
			store,
			STORY_ID,
		);
		const sim5m = new PrefixCacheSimulator(FIVE_MIN_TTL_MS, estimator);
		const sim1h = new PrefixCacheSimulator(ONE_HOUR_TTL_MS, estimator);

		const telemetry: CapturedTurnTelemetry[] = [];
		let currentFloor = 0;
		let currentIsReroll = false;
		let pendingLastSim5m!: CacheSimStep | null;
		let pendingLastSim1h!: CacheSimStep | null;
		let pendingLastBreakpoints!: LlmCacheBreakpoints | null;

		const writerClient: LlmStreamingClient = {
			async complete() {
				throw new Error("benchmark writer complete unused");
			},
			stream(request) {
				const step5m = sim5m.evaluate(request, now());
				const step1h = sim1h.evaluate(request, now());
				pendingLastSim5m = step5m;
				pendingLastSim1h = step1h;
				pendingLastBreakpoints = request.cacheBreakpoints ?? {
					bp1MessageIndex: null,
					bp2MessageIndex: null,
					bp3MessageIndex: null,
				};

				const text = buildSyntheticAssistantText(currentFloor, currentIsReroll);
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
						promptTokens: step5m.totalPromptTokens,
						completionTokens,
						totalTokens: step5m.totalPromptTokens + completionTokens,
						reasoningTokens: 0,
						cachedTokens: step5m.cacheReadInputTokens,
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

		let rollingCallSeq = 0;
		const bgClient: LlmClient = {
			async complete(request) {
				const sys = request.messages[0]?.content ?? "";
				const usr = request.messages[1]?.content ?? "";
				if (sys.includes("你是故事章摘要器")) {
					rollingCallSeq += 1;
					const text = `第${rollingCallSeq}章前情摘要：林远与沈微、陆航在星港观测站围绕潮汐钟、雾灯塔及旧航标档案展开持续核验，逐步排查防波堤水井浮标与值班记录误差。`;
					return {
						text,
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "synthetic-bg",
						channel: "synthetic-local",
						usage: {
							promptTokens: 320,
							completionTokens: 56,
							totalTokens: 376,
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
				if (sys.includes("你是故事的场记")) {
					const rawFloor = extractLastAssistantFloorRaw(usr);
					const quoteLine =
						rawFloor
							.split("\n")
							.map((line) => line.trim())
							.find((line) => line.length >= 12) ?? rawFloor.slice(0, 24);
					const actor = rawFloor.includes("沈微") ? "沈微" : "陆航";
					const loc =
						LOCATIONS.find((place) => rawFloor.includes(place)) ?? "值班大厅";
					const payload = {
						beat: "勘测核验",
						states: [
							{
								path: ["scene", "current", "place"],
								op: "set",
								value: loc,
								sourceQuote: quoteLine,
							},
						],
						present: ["林远", actor],
						sceneEnds: false,
						...(sys.includes("- sceneCard：")
							? {
									sceneCard: {
										present: [{ who: actor, want: "核验潮位与值班记录" }],
										change: "防波堤风雾持续，观测数据逐步汇齐",
									},
								}
							: {}),
						...(sys.includes("- options：")
							? {
									options: ["继续核对潮位表", "前往电报室复听报文"],
								}
							: {}),
						...(sys.includes("- events：")
							? {
									events: [
										{
											text: `在${loc}完成本轮潮汐与气象记录核对`,
											participants: ["林远", actor],
											knowers: ["*"],
											importance: 0.5,
											storyTime: "十月雾夜",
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
						model: "synthetic-bg",
						channel: "synthetic-local",
						usage: {
							promptTokens: 420,
							completionTokens: 110,
							totalTokens: 530,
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
				return {
					text: "[]",
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "synthetic-bg",
					channel: "synthetic-local",
					usage: {
						promptTokens: 64,
						completionTokens: 4,
						totalTokens: 68,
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

		const slots = await createStandardChatSlots({
			store,
			characterPrompt: buildColdCharacterPrompt(),
			persona: buildPersonaPrompt(),
		});
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const registry = createDefaultBackgroundJobRegistry();
		const providers = slots.providers;

		const rerollMap = new Map(REROLL_SCHEDULE.map((r) => [r.floor, r.reason]));
		const acceptedTurns: CapturedTurnTelemetry[] = [];
		const rerollTurns: CapturedTurnTelemetry[] = [];
		let prewarmCount = 0;

		try {
			for (let floor = 1; floor <= 100; floor += 1) {
				currentFloor = floor;
				currentIsReroll = false;
				const userText = buildSyntheticUserText(floor);
				const turn = await runChatTurn({
					store,
					client: writerClient,
					storyId: STORY_ID,
					userText,
					template,
					providers,
					budgetTokens: 28_000,
					structuredOutput: "text-tags",
					model: "synthetic-writer",
					now,
				});

				expect(pendingLastSim5m).not.toBeNull();
				expect(pendingLastSim1h).not.toBeNull();
				expect(pendingLastBreakpoints).not.toBeNull();
				const cache = requireValue(turn.trace.cache, "回合 Trace 缺少缓存统计");
				const breakpoints = requireValue(
					pendingLastBreakpoints,
					"缺少缓存断点",
				);
				const sim5m = requireValue(pendingLastSim5m, "缺少五分钟缓存模拟");
				const sim1h = requireValue(pendingLastSim1h, "缺少一小时缓存模拟");

				const initialStep: CapturedTurnTelemetry = {
					floor,
					isReroll: false,
					nodeId: turn.node.id,
					breakpoints,
					prefixStabilityRate: cache.prefixStabilityRate ?? null,
					prefixRebuildReason: cache.prefixRebuildReason ?? null,
					degraded: cache.degraded ?? false,
					breakFloor: cache.breakFloor ?? null,
					sim5m,
					sim1h,
				};
				telemetry.push(initialStep);

				// 验证 compileChatTurn 与 reconcileRollingArchiveForNode 幂等一致
				if (floor === 50 || floor === 100) {
					const userParentId = turn.node.parentId as string;
					const assembled = await assembleContext({
						storyId: STORY_ID,
						nodeId: userParentId,
						template,
						budgetTokens: 28_000,
						providers,
					});
					const directCompiled = compileChatTurn({
						store,
						storyId: STORY_ID,
						userNodeId: userParentId,
						assembled,
						budgetTokens: 28_000,
						writesLedger: true,
						includeDirectorNotes: false,
						planPreparationText: null,
						deepChecklistText: null,
						deepWorkspaceGuideText: null,
						rerollReason: null,
					});
					expect(directCompiled.cache.breakpoints).toEqual(
						initialStep.breakpoints,
					);
				}

				const rerollReason = rerollMap.get(floor);
				if (rerollReason !== undefined) {
					// 模拟玩家阅读 15 秒后点击重生成
					clockMs += 15_000;
					currentIsReroll = true;
					const rerolled = await regenerateAssistantTurn({
						store,
						client: writerClient,
						storyId: STORY_ID,
						assistantNodeId: turn.node.id,
						template,
						providers,
						budgetTokens: 28_000,
						structuredOutput: "text-tags",
						rerollReason,
						model: "synthetic-writer",
						now,
					});
					const rerolledCache = requireValue(
						rerolled.trace.cache,
						"重生成 Trace 缺少缓存统计",
					);
					const rerolledBreakpoints = requireValue(
						pendingLastBreakpoints,
						"重生成缺少缓存断点",
					);
					const rerolledSim5m = requireValue(
						pendingLastSim5m,
						"重生成缺少五分钟缓存模拟",
					);
					const rerolledSim1h = requireValue(
						pendingLastSim1h,
						"重生成缺少一小时缓存模拟",
					);
					expect(rerolledCache.prefixStabilityRate).toBe(1);
					expect(rerolledCache.prefixRebuildReason).toBeNull();
					expect(rerolledCache.degraded).toBe(false);

					const rerollStep: CapturedTurnTelemetry = {
						floor,
						isReroll: true,
						nodeId: rerolled.node.id,
						breakpoints: rerolledBreakpoints,
						prefixStabilityRate: rerolledCache.prefixStabilityRate ?? null,
						prefixRebuildReason: rerolledCache.prefixRebuildReason ?? null,
						degraded: rerolledCache.degraded ?? false,
						breakFloor: rerolledCache.breakFloor ?? null,
						sim5m: rerolledSim5m,
						sim1h: rerolledSim1h,
					};
					telemetry.push(rerollStep);
					rerollTurns.push(rerollStep);
					acceptedTurns.push(rerollStep);
				} else {
					acceptedTurns.push(initialStep);
				}

				const headAfterTurn = store.getHead(STORY_ID);
				expect(headAfterTurn).not.toBeNull();
				const reconciledAfterTurn = reconcileRollingArchiveForNode(
					store,
					STORY_ID,
					(headAfterTurn as { id: string }).id,
					{ estimateNodeTokens: nodeTokenEstimator },
				);
				expect(["noop", "swapped"]).toContain(reconciledAfterTurn.action);
				const reconciledIdempotent = reconcileRollingArchiveForNode(
					store,
					STORY_ID,
					(headAfterTurn as { id: string }).id,
					{ estimateNodeTokens: nodeTokenEstimator },
				);
				expect(reconciledIdempotent.action).toBe("noop");

				const gapMs =
					HUMAN_READ_GAPS_MS[(floor - 1) % HUMAN_READ_GAPS_MS.length];
				const pendingBefore = readPendingChapterArchive(store, STORY_ID);
				const drain = await drainBackgroundJobs({
					store,
					registry,
					client: bgClient,
					storyId: STORY_ID,
					kinds: ["scene_log", "rolling_archive"],
					gapSeconds: Math.round(gapMs / 1000),
					limit: 20,
					now,
				});
				const pendingAfter = readPendingChapterArchive(store, STORY_ID);
				if (pendingBefore === null && pendingAfter !== null) {
					prewarmCount += 1;
				}
				for (const run of drain.runs) {
					expect(run.status).toBe("done");
				}

				if (floor % 10 === 0) {
					await new Promise<void>((resolve) => setImmediate(resolve));
				}

				clockMs += gapMs;
			}

			// 1. 路径节点数、存档与持久化 Trace 校验
			const headPath = store.getPathToHead(STORY_ID);
			const assistantNodesOnPath = headPath.filter(
				(node) => node.role === "assistant",
			);
			expect(assistantNodesOnPath).toHaveLength(101); // a0 + 100 轮

			for (const step of acceptedTurns) {
				const persisted = store.getTurnTrace(step.nodeId);
				expect(persisted).not.toBeNull();
				const persistedCache = requireValue(
					requireValue(persisted, "缺少持久化 Trace").cache,
					"持久化 Trace 缺少缓存统计",
				);
				expect(persistedCache.prefixStabilityRate).toBe(
					step.prefixStabilityRate,
				);
				expect(persistedCache.prefixRebuildReason).toBe(
					step.prefixRebuildReason,
				);
				expect(persistedCache.cachedTokensRate).toBeCloseTo(
					step.sim5m.cacheReadInputTokens / step.sim5m.totalPromptTokens,
					6,
				);
			}

			// 2. 第 2..100 楼（99 次推进 + 5 次重 roll）冷前缀稳定率 >= 95% 与零意外重建校验
			const afterFirst = acceptedTurns.slice(1);
			expect(afterFirst).toHaveLength(99);
			for (const step of telemetry) {
				expect(step.degraded).toBe(false);
				expect(step.breakFloor).toBeNull();
			}

			const reasonCounts: Record<string, number> = {};
			for (const step of afterFirst) {
				const key = step.prefixRebuildReason ?? "none";
				reasonCounts[key] = (reasonCounts[key] ?? 0) + 1;
				expect(
					step.prefixRebuildReason === null ||
						step.prefixRebuildReason === "chapter_archive_roll",
				).toBe(true);
			}

			const rates = afterFirst.map((s) => s.prefixStabilityRate as number);
			const meanPrefixStabilityRate =
				rates.reduce((sum, val) => sum + val, 0) / rates.length;
			expect(meanPrefixStabilityRate).toBeGreaterThanOrEqual(0.95);

			const rollCount = reasonCounts.chapter_archive_roll ?? 0;
			expect(rollCount).toBeGreaterThanOrEqual(3);

			const archives = readRollingArchives(store, STORY_ID);
			expect(archives.length).toBe(rollCount);
			expect(archives.every((a) => a.kind === "archive")).toBe(true);
			expect(readRollingRevision(store, STORY_ID)).toBe(archives.length);
			expect(prewarmCount).toBeGreaterThanOrEqual(rollCount);

			// 3. BP1 / BP2 / BP3 断点单调性校验（允许仅在 chapter_archive_roll 时 BP3 受控下调）
			let bp2Activated = false;
			for (let i = 0; i < acceptedTurns.length; i += 1) {
				const curr = acceptedTurns[i];
				const {
					bp1MessageIndex: b1,
					bp2MessageIndex: b2,
					bp3MessageIndex: b3,
				} = curr.breakpoints;
				expect(b1).not.toBeNull();
				expect(b3).not.toBeNull();
				expect(b3 as number).toBeGreaterThan((b2 ?? b1) as number);

				if (b2 !== null) {
					bp2Activated = true;
				} else {
					expect(bp2Activated).toBe(false);
				}

				if (i > 0) {
					const prev = acceptedTurns[i - 1];
					expect(b1 as number).toBeGreaterThanOrEqual(
						prev.breakpoints.bp1MessageIndex as number,
					);
					if (prev.breakpoints.bp2MessageIndex !== null) {
						expect(b2).not.toBeNull();
						expect(b2 as number).toBeGreaterThanOrEqual(
							prev.breakpoints.bp2MessageIndex,
						);
					}
					if (curr.prefixRebuildReason === null) {
						expect(b3 as number).toBeGreaterThanOrEqual(
							prev.breakpoints.bp3MessageIndex as number,
						);
					}
				}
			}
			expect(bp2Activated).toBe(true);

			// 4. 5m vs 1h TTL cached_tokens 命中率对比（floors 2..100 + 全部 105 次调用）
			const sumMetrics = (steps: readonly CacheSimStep[]) => {
				let prompt = 0;
				let read = 0;
				let create = 0;
				let uncached = 0;
				let bp1Hits = 0;
				let zeroReadTurns = 0;
				for (const s of steps) {
					prompt += s.totalPromptTokens;
					read += s.cacheReadInputTokens;
					create += s.cacheCreationInputTokens;
					uncached += s.uncachedInputTokens;
					if (s.bp1Hit) bp1Hits += 1;
					if (s.cacheReadInputTokens === 0) zeroReadTurns += 1;
				}
				return {
					prompt,
					read,
					create,
					uncached,
					rate: read / prompt,
					bp1Hits,
					zeroReadTurns,
				};
			};

			const all5m = sumMetrics(telemetry.map((t) => t.sim5m));
			const all1h = sumMetrics(telemetry.map((t) => t.sim1h));
			const warm5m = sumMetrics(telemetry.slice(1).map((t) => t.sim5m));
			const warm1h = sumMetrics(telemetry.slice(1).map((t) => t.sim1h));

			expect(all1h.rate).toBeGreaterThan(all5m.rate);
			expect(warm1h.rate).toBeGreaterThan(warm5m.rate);
			expect(warm1h.rate).toBeGreaterThan(0.8);
			expect(warm5m.zeroReadTurns).toBeGreaterThan(0);
			expect(warm1h.zeroReadTurns).toBe(0);

			// 5. 重写率与 I11 后台预算校验
			const rerollReport = readRerollRates(store, STORY_ID);
			expect(rerollReport.total.rerolls).toBe(REROLL_SCHEDULE.length);
			expect(rerollReport.early.rerolls).toBe(1);
			expect(rerollReport.late.rerolls).toBe(REROLL_SCHEDULE.length - 1);
			expect(rerollTurns.every((t) => t.prefixStabilityRate === 1)).toBe(true);

			const budget = readBackgroundBudgetSnapshot(store, STORY_ID, registry);
			expect(budget.regularUsed).toBeLessThanOrEqual(budget.regularLimit);
			expect(budget.exemptUsed.total).toBe(0);

			// 输出脱敏统计摘要供验证与基线报告核对
			const sortedRates = [...rates].sort((a, b) => a - b);
			const minRate = requireValue(sortedRates[0], "缺少缓存稳定率");
			const p50Rate = sortedRates[Math.floor(sortedRates.length * 0.5)];
			const coldZoneHashes = new Set(
				acceptedTurns.map(
					(t) =>
						store.getTurnTrace(t.nodeId)?.cache?.prefixZones?.coldHash ?? "",
				),
			);
			expect(coldZoneHashes.size).toBe(1);
			const summary = {
				floors: 100,
				totalWriterCalls: telemetry.length,
				coldZoneHashDistinctCount: coldZoneHashes.size,
				meanPrefixStabilityRate: Number(meanPrefixStabilityRate.toFixed(6)),
				minPrefixStabilityRate: Number(minRate.toFixed(6)),
				p50PrefixStabilityRate: Number(p50Rate.toFixed(6)),
				reasonCounts,
				rollCount,
				prewarmCount,
				archivesCount: archives.length,
				bp1Range: [
					acceptedTurns[0].breakpoints.bp1MessageIndex,
					acceptedTurns.at(-1)?.breakpoints.bp1MessageIndex,
				],
				bp2Range: [
					acceptedTurns.find((t) => t.breakpoints.bp2MessageIndex !== null)
						?.floor ?? null,
					acceptedTurns.find((t) => t.breakpoints.bp2MessageIndex !== null)
						?.breakpoints.bp2MessageIndex ?? null,
					acceptedTurns.at(-1)?.breakpoints.bp2MessageIndex ?? null,
				],
				bp3Range: [
					acceptedTurns[0].breakpoints.bp3MessageIndex,
					Math.max(
						...acceptedTurns.map(
							(t) => t.breakpoints.bp3MessageIndex as number,
						),
					),
					acceptedTurns.at(-1)?.breakpoints.bp3MessageIndex,
				],
				ttl5mAll: {
					...all5m,
					rate: Number(all5m.rate.toFixed(6)),
				},
				ttl1hAll: {
					...all1h,
					rate: Number(all1h.rate.toFixed(6)),
				},
				ttl5mWarm: {
					...warm5m,
					rate: Number(warm5m.rate.toFixed(6)),
				},
				ttl1hWarm: {
					...warm1h,
					rate: Number(warm1h.rate.toFixed(6)),
				},
				reroll: {
					early: rerollReport.early,
					late: rerollReport.late,
					total: rerollReport.total,
					reasons: rerollReport.reasons.filter((r) => r.early + r.late > 0),
				},
				backgroundBudget: {
					confirmedFloors: budget.confirmedFloors,
					budgetFloors: budget.budgetFloors,
					regularUsed: budget.regularUsed,
					regularLimit: budget.regularLimit,
					remainingRegular: budget.remainingRegular,
					rollingCalls: rollingCallSeq,
				},
			};
			console.info("[p1a-100-floor-baseline]", JSON.stringify(summary));
		} finally {
			await slots.kernel.dispose();
		}
	});
});
