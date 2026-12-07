// 零私有数据、0-LLM「一键体验示例故事」单事务构建器（严守 I1 / I2 / I4 / I12 / I15）。
import { randomUUID } from "node:crypto";
import {
	type StagePanelPayload,
	assertStagePanelPayload,
} from "../domain/stage-panel.js";
import type { PrefixRebuildReason } from "../domain/trace.js";
import type { TurnTrace } from "../domain/turn-trace.js";
import { editState } from "../edits/index.js";
import type { JsonValue } from "../json.js";
import {
	type GuardedLedgerProposal,
	commitGuardedLedgerWrites,
} from "../ledger/gateway.js";
import type { StoryStore } from "../store/story-store.js";
import type { Story } from "../timeline.js";
import {
	DEMO_CANDIDATE_ACTIONS,
	DEMO_CHARACTERS,
	DEMO_CHARACTER_PROMPT,
	DEMO_DEFAULT_TITLE,
	DEMO_DIRECTOR_LINES,
	DEMO_FLOORS,
	DEMO_LEDGER_PROPOSALS,
	DEMO_PERSONA,
	DEMO_STAGE_PANEL_PAYLOAD,
	DEMO_WORLD_AXIOMS,
} from "./demo-story-script.js";

/** 故事级声明式舞台面板定义在 `story_kv` 中的键名（纯只读 Tier 1 投影，无 JS / iframe）。 */
export const STAGE_PANEL_DEFINITIONS_KV_KEY = "stage_panel.definitions";

/** 示例故事专用只读示范 Trace 渠道标识，用于与真实全局用量统计口径隔离。 */
export const DEMO_SHOWCASE_CHANNEL = "demo-showcase";

export interface CreateDemoStoryOptions {
	readonly id?: string;
	readonly title?: string;
	readonly now?: () => number;
}

export interface CreateDemoStoryCounts {
	readonly floors: number;
	readonly candidates: number;
	readonly entities: number;
	readonly relations: number;
	readonly axioms: number;
	readonly openThreads: number;
	readonly directorLines: number;
	readonly traces: number;
}

export interface CreateDemoStoryResult {
	readonly story: Story;
	readonly headNodeId: string;
	readonly alternateNodeId: string;
	readonly lockedStatePath: readonly string[];
	readonly counts: CreateDemoStoryCounts;
}

/** 从 `story_kv` 读取并校验故事级声明式舞台面板定义；缺省或非法时返回 null。 */
export function readStoryStagePanelDefinitions(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): readonly StagePanelPayload[] | null {
	const raw = store.getStoryValue(storyId, STAGE_PANEL_DEFINITIONS_KV_KEY);
	if (!Array.isArray(raw) || raw.length === 0) return null;
	const parsed: StagePanelPayload[] = [];
	for (let i = 0; i < raw.length; i += 1) {
		try {
			parsed.push(assertStagePanelPayload(raw[i], `stagePanel[${i}]`));
		} catch {
			return null;
		}
	}
	return parsed;
}

function makeDemoTrace(input: {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly createdAt: string;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	readonly prefixStabilityRate: number | null;
	readonly prefixRebuildReason: PrefixRebuildReason | null;
	readonly coldTokens: number;
	readonly historyTokens: number;
	readonly hotTokens: number;
}): TurnTrace {
	const cachedTokensRate =
		input.promptTokens > 0
			? Math.min(1, Math.max(0, input.cachedTokens / input.promptTokens))
			: null;
	const prefixBytes = (input.coldTokens + input.historyTokens) * 3;
	const prevBytes =
		input.prefixStabilityRate === null
			? null
			: Math.round((input.coldTokens + input.historyTokens) * 2.8);
	return {
		storyId: input.storyId,
		nodeId: input.nodeId,
		parentNodeId: input.parentNodeId,
		templateId: "default",
		turnMode: "fast",
		profile: "native",
		createdAt: input.createdAt,
		layout: "volatility",
		segmentOrder: [
			"lore_constant",
			"character",
			"history",
			"state",
			"director",
		],
		context: {
			budgetTokens: 16000,
			totalTokens: input.promptTokens,
			entries: [
				{
					segmentId: "lore_constant",
					kind: "slot",
					slot: "lore_constant",
					source: "codex:世界法则 3 条与核心人物底色",
					priority: 10,
					tokens: input.coldTokens,
					status: "included",
					zone: "coldPrefix",
				},
				{
					segmentId: "history",
					kind: "slot",
					slot: "history",
					source: "history:当前分支正文楼层",
					priority: 30,
					tokens: input.historyTokens,
					status: "included",
				},
				{
					segmentId: "state",
					kind: "slot",
					slot: "state",
					source: "state:当前场景、物品与锁定字段",
					priority: 40,
					tokens: Math.max(120, Math.round(input.hotTokens * 0.65)),
					status: "included",
					zone: "hotSuffix",
				},
				{
					segmentId: "director",
					kind: "slot",
					slot: "director",
					source: "director:三条活跃剧情线与推进建议",
					priority: 50,
					tokens: Math.max(80, Math.round(input.hotTokens * 0.35)),
					status: "included",
					zone: "hotSuffix",
				},
			],
		},
		llm: {
			role: "writer",
			model: "demo-showcase",
			channel: DEMO_SHOWCASE_CHANNEL,
			stopReason: "stop",
			finishReason: "stop",
			truncations: [],
			usage: {
				promptTokens: input.promptTokens,
				completionTokens: input.completionTokens,
				totalTokens: input.promptTokens + input.completionTokens,
				reasoningTokens: null,
				cachedTokens: input.cachedTokens,
			},
			attempts: 1,
			rounds: 1,
			cached: input.cachedTokens > 0,
		},
		cache: {
			hitTokens: input.cachedTokens,
			promptTokens: input.promptTokens,
			source: "channel",
			degraded: false,
			degradationReason: null,
			breakFloor: null,
			coldPrefixHash: "demo-fogbell-v1",
			prefixBytes,
			previousPrefixBytes: prevBytes,
			stablePrefixBytes:
				prevBytes === null || input.prefixStabilityRate === null
					? 0
					: Math.round(prevBytes * input.prefixStabilityRate),
			prefixStabilityRate: input.prefixStabilityRate,
			prefixRebuildReason: input.prefixRebuildReason,
			prefixStable: input.prefixRebuildReason === null,
			cachedTokensRate,
			zoneTokens: {
				coldPrefix: input.coldTokens,
				chapterArchives: 0,
				historyBlocks: input.historyTokens,
				hotSuffix: input.hotTokens,
				contract: 140,
			},
		},
		tools: {
			transport: "native",
			rounds: 0,
			maxRounds: 3,
			capped: false,
			calls: [],
			rejected: [],
		},
		structured: {
			mode: "text-tags",
			acceptedStateUpdates: 0,
			acceptedNotes: 0,
			issues: [],
		},
		timing: { firstTokenMs: 420, durationMs: 1860 },
		deep: null,
		run: null,
	};
}

/**
 * 一次性在单个事务内创建 100% 原创合成的 6 楼中文轻悬疑示例故事（0-LLM，严守 I2）。
 * 每次调用生成独立故事副本，包含世界法则、3 个活实体与关系边、含玩家锁的台账、
 * 开放伏笔、导演剧情线、同楼双候选回复、声明式安全舞台面板与只读示范 Trace。
 */
export function createDemoStory(
	store: StoryStore,
	options: CreateDemoStoryOptions = {},
): CreateDemoStoryResult {
	const baseMs = options.now?.() ?? Date.now();
	const ts = (offsetSec: number): string =>
		new Date(baseMs - offsetSec * 1000).toISOString();
	const storyId = options.id?.trim() || randomUUID();
	const title = options.title?.trim() || DEMO_DEFAULT_TITLE;
	const lockedStatePath = ["item", "零三号铜钥匙", "holder"] as const;

	return store.uow.run(() => {
		const story = store.createStory({ id: storyId, title });
		store.updateStorySettings(storyId, {
			characterPrompt: DEMO_CHARACTER_PROMPT,
			persona: DEMO_PERSONA,
		});
		store.setStoryValue(storyId, "story.library_meta", {
			pinned: false,
			tags: ["示例", "轻悬疑"],
		});
		const panelDefs = JSON.parse(
			JSON.stringify([DEMO_STAGE_PANEL_PAYLOAD]),
		) as JsonValue;
		store.setStoryValue(storyId, STAGE_PANEL_DEFINITIONS_KV_KEY, panelDefs);

		// 1. 世界法则（world_axioms）
		const axioms = DEMO_WORLD_AXIOMS.map((item, sortOrder) =>
			store.upsertWorldAxiom({
				storyId,
				title: item.title,
				content: item.content,
				sortOrder,
				updatedAt: ts(360),
			}),
		);

		// 2. 6 楼正文路径 + 第 6 楼第二候选版本（开箱即体验切换版本与字级对比）
		const n1 = store.appendNode({
			storyId,
			parentId: null,
			role: "user",
			raw: DEMO_FLOORS.f1,
			createdAt: ts(300),
		});
		const n2 = store.appendNode({
			storyId,
			parentId: n1.id,
			role: "assistant",
			raw: DEMO_FLOORS.f2,
			createdAt: ts(270),
		});
		const n3 = store.appendNode({
			storyId,
			parentId: n2.id,
			role: "user",
			raw: DEMO_FLOORS.f3,
			createdAt: ts(210),
		});
		const n4 = store.appendNode({
			storyId,
			parentId: n3.id,
			role: "assistant",
			raw: DEMO_FLOORS.f4,
			createdAt: ts(180),
		});
		const n5 = store.appendNode({
			storyId,
			parentId: n4.id,
			role: "user",
			raw: DEMO_FLOORS.f5,
			createdAt: ts(120),
		});
		const n6a = store.appendNode({
			storyId,
			parentId: n5.id,
			role: "assistant",
			raw: DEMO_FLOORS.f6a,
			createdAt: ts(90),
		});
		const n6b = store.appendNode({
			storyId,
			parentId: n5.id,
			role: "assistant",
			raw: DEMO_FLOORS.f6b,
			createdAt: ts(85),
		});
		store.setHead(storyId, n6a.id);

		// 3. 3 个活实体 + 档案 + 3 条关系边（记忆关系图谱开箱即成三角连线）
		const entityByKey = new Map<string, string>();
		for (const item of DEMO_CHARACTERS) {
			const entity = store.upsertEntity({
				storyId,
				kind: "character",
				name: item.name,
				aliases: item.aliases,
				description: item.description,
				source: "demo",
				createdAt: ts(350),
			});
			entityByKey.set(item.key, entity.id);
			store.upsertEntityProfile({
				storyId,
				entityId: entity.id,
				roleInStory: item.roleInStory,
				summary: item.summary,
				publicProfile: item.publicProfile,
				deepProfile: item.deepProfile,
				secrets: item.secrets,
				habits: item.habits,
				updatedAt: ts(90),
			});
		}
		const shenId = entityByKey.get("shen") ?? "";
		const zhouId = entityByKey.get("zhou") ?? "";
		const guId = entityByKey.get("gu") ?? "";

		const relations = [
			store.upsertEntityRelation({
				storyId,
				sourceEntityId: shenId,
				relationType: "搭档",
				targetEntityId: zhouId,
				note: "共事五年，彼此照应，但在老机关去留问题上暗存分歧。",
				anchorNodeId: n2.id,
				updatedAt: ts(90),
			}),
			store.upsertEntityRelation({
				storyId,
				sourceEntityId: shenId,
				relationType: "试探",
				targetEntityId: guId,
				note: "礼貌合作的同时暗自核查她的来历与动线。",
				anchorNodeId: n4.id,
				updatedAt: ts(90),
			}),
			store.upsertEntityRelation({
				storyId,
				sourceEntityId: zhouId,
				relationType: "戒备",
				targetEntityId: guId,
				note: "怀疑她在熄灯试台时潜入二层走廊打探机关图纸。",
				anchorNodeId: n6a.id,
				updatedAt: ts(90),
			}),
		];

		// 4. 开放伏笔（open_threads）
		const threads = [
			store.upsertOpenThread({
				storyId,
				title: "零三号铜钥匙究竟被谁取走",
				status: "open",
				entityIds: [shenId, zhouId, guId],
				sourceNodeId: n2.id,
				updatedAt: ts(90),
			}),
			store.upsertOpenThread({
				storyId,
				title: "值班簿页角的松香粉来自哪一处机关",
				status: "advancing",
				entityIds: [zhouId, guId],
				sourceNodeId: n4.id,
				updatedAt: ts(90),
			}),
			store.upsertOpenThread({
				storyId,
				title: "炭笔残页上的朱红批注指向地下暗室",
				status: "open",
				entityIds: [shenId, guId],
				sourceNodeId: n6a.id,
				updatedAt: ts(90),
			}),
		];

		// 5. 结构化台账（统一走 commitGuardedLedgerDiffs 校验，守 I12）+ 1 个玩家锁定字段
		const batches: readonly (readonly [
			string,
			readonly GuardedLedgerProposal[],
		])[] = [
			[n2.id, DEMO_LEDGER_PROPOSALS.f2],
			[n4.id, DEMO_LEDGER_PROPOSALS.f4],
			[n6a.id, DEMO_LEDGER_PROPOSALS.f6a],
		];
		for (const [nodeId, proposals] of batches) {
			const commit = commitGuardedLedgerWrites(store, {
				storyId,
				nodeId,
				priority: "background_settler",
				source: "settler",
				writer: "demo-story",
				proposals,
			});
			if (commit.rejected.length > 0) {
				throw new Error(
					`示例故事台账写入校验失败：${commit.rejected[0]?.reason ?? "未知错误"}`,
				);
			}
		}

		// 演示玩家锁保护：锁定「零三号铜钥匙」的当前归属，防止后台整理在查清前误改。
		editState(store, storyId, n6a.id, lockedStatePath, "下落不明");

		// 6. 场记、导演剧情线与候选推进方向
		const presentAll = ["沈砚", "周明灯", "顾清岚"];
		const emptyLog = {
			sceneEnds: false,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		} as const;
		store.saveSceneLog({
			...emptyLog,
			storyId,
			nodeId: n2.id,
			beat: "开场钟初响，沈砚告知总控室零三号铜钥匙失踪，三人齐聚后台。",
			present: presentAll,
			sceneCard: {
				present: [
					{ who: "沈砚", want: "赶在开演前找回铜钥匙，避免复排中止" },
					{ who: "周明灯", want: "守住老机关秘密，试探外客动向" },
					{ who: "顾清岚", want: "确认灯台检修口线索，同时不暴露全盘来意" },
				],
				change: "三方彼此亮出第一层疑点，迫使钥匙去向浮出水面。",
			},
			createdAt: ts(265),
		});
		store.saveSceneLog({
			...emptyLog,
			storyId,
			nodeId: n4.id,
			beat: "值班簿发现松香粉，周明灯点出熄灯试台时的二层提灯人影。",
			present: presentAll,
			sceneCard: null,
			createdAt: ts(175),
		});
		store.saveSceneLog({
			...emptyLog,
			storyId,
			nodeId: n6a.id,
			beat: "第二声开场钟敲响，顾清岚亮出炭笔残页反指滑轮松香，周明灯脸色骤变。",
			present: presentAll,
			sceneCard: null,
			createdAt: ts(80),
		});

		store.saveDirectorLines({
			storyId,
			nodeId: n6a.id,
			diffs: DEMO_DIRECTOR_LINES,
			createdAt: ts(80),
		});
		store.replaceDirectorCandidateActions({
			storyId,
			nodeId: n6a.id,
			actions: DEMO_CANDIDATE_ACTIONS,
			createdAt: ts(80),
		});

		// 7. 只读示范 Trace（让检视器五区缓存、上下文分布与故事缓存轨迹立即可看）
		const traces: readonly TurnTrace[] = [
			makeDemoTrace({
				storyId,
				nodeId: n2.id,
				parentNodeId: n1.id,
				createdAt: ts(270),
				promptTokens: 2420,
				completionTokens: 210,
				cachedTokens: 0,
				prefixStabilityRate: null,
				prefixRebuildReason: "initial",
				coldTokens: 1480,
				historyTokens: 460,
				hotTokens: 340,
			}),
			makeDemoTrace({
				storyId,
				nodeId: n4.id,
				parentNodeId: n3.id,
				createdAt: ts(180),
				promptTokens: 2980,
				completionTokens: 235,
				cachedTokens: 2384,
				prefixStabilityRate: 0.96,
				prefixRebuildReason: null,
				coldTokens: 1480,
				historyTokens: 960,
				hotTokens: 400,
			}),
			makeDemoTrace({
				storyId,
				nodeId: n6a.id,
				parentNodeId: n5.id,
				createdAt: ts(90),
				promptTokens: 3560,
				completionTokens: 268,
				cachedTokens: 3133,
				prefixStabilityRate: 0.98,
				prefixRebuildReason: null,
				coldTokens: 1480,
				historyTokens: 1520,
				hotTokens: 420,
			}),
			makeDemoTrace({
				storyId,
				nodeId: n6b.id,
				parentNodeId: n5.id,
				createdAt: ts(85),
				promptTokens: 3560,
				completionTokens: 242,
				cachedTokens: 3133,
				prefixStabilityRate: 0.98,
				prefixRebuildReason: null,
				coldTokens: 1480,
				historyTokens: 1520,
				hotTokens: 420,
			}),
		];
		for (const trace of traces) {
			store.saveTurnTrace(trace);
		}

		return {
			story,
			headNodeId: n6a.id,
			alternateNodeId: n6b.id,
			lockedStatePath,
			counts: {
				floors: 6,
				candidates: 2,
				entities: DEMO_CHARACTERS.length,
				relations: relations.length,
				axioms: axioms.length,
				openThreads: threads.length,
				directorLines: DEMO_DIRECTOR_LINES.length,
				traces: traces.length,
			},
		};
	});
}
