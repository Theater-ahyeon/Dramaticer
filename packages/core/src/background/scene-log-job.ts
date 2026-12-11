import {
	type CanonicalProseViewOptions,
	deriveCanonicalProseView,
} from "../blocks/prose-view.js";
import {
	type DomainBackgroundJobHandler,
	requireJobNodeId,
} from "../domain/background.js";
import type { DirectorBit } from "../domain/director-plan.js";
import type {
	SceneObservationContribution,
	SceneObservationSchemaField,
	StoryReplayStagingBuffer,
	StoryTurnCommitHook,
} from "../domain/host-extensions.js";
import {
	type LlmMessage,
	NO_CONTINUATION,
	buildPromptCacheKey,
} from "../domain/llm.js";
import {
	NO_SITUATION_PARTS,
	SCENE_LOG_WINDOW_FLOORS,
	SECRET_LEAK_REASON,
	type SituationParts,
} from "../domain/scene-log.js";
import {
	type GuardBackgroundStore,
	guardBackgroundWrite,
} from "../edits/index.js";
import type { JsonObject } from "../json.js";
import { type ScenePathSource, readSceneSegments } from "../ledger/scenes.js";
import {
	FLOOR_FACTS_LEDGER_PATH_GUIDE,
	type SettleNodesPromptStore,
	listLedgerPathGuideSnippets,
} from "../ledger/settle-prompt.js";
import {
	type FloorProposals,
	type SettleStore,
	applySettlementProposals,
	prepareSettlementForNodes,
} from "../ledger/settle.js";
import {
	type UserWillWriteStore,
	applyCapturedUserWills,
	readExistingWills,
} from "../ledger/user-will.js";
import {
	type EventExtractStore,
	recordExtractedEvents,
} from "../memory/extract.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";
import {
	appendBackgroundBudgetEvents,
	readBackgroundBudgetSnapshot,
} from "./budget.js";
import {
	SCENE_LOG_OPTION_MAX,
	SCENE_LOG_OPTION_MIN,
	parseSceneLogResponse,
} from "./scene-log-parse.js";
import { runScenePrefilter } from "./scene-prefilter.js";

/** 调度说明的定界符：提示词里的占位说明。 */
const BEAT_EXAMPLES = "安抚、试探、冲突升级、揭示";

/** 确定性步进历史窗口步长：累积满 minKeep + stride 楼再整体前滚 stride 楼，保证连续多轮共享完全相同的前序前缀。 */
export const SCENE_LOG_WINDOW_STRIDE = 16;

/**
 * 确定性步进历史窗口切片：至少保留 `minKeep` 条，累积至 `minKeep + stride` 条后再前滚裁掉前 `stride` 条，
 * 避免每轮滑动窗口踢掉最早楼层击穿提示词前缀缓存。
 */
export function selectStridedFloorWindow<T>(
	floors: readonly T[],
	minKeep: number,
	stride: number = SCENE_LOG_WINDOW_STRIDE,
): readonly T[] {
	const len = floors.length;
	if (len <= minKeep) return floors;
	const start = Math.floor((len - minKeep) / stride) * stride;
	return floors.slice(start);
}

/** 彻底静态化的场记系统提示词：绝不随 sceneStarts / bits / conditions / parts 变动，锁定 BP1 字节前缀。 */
const STATIC_SCENE_LOG_SYSTEM_PROMPT = [
	"你是故事的场记（模式：floor_facts）。回复落定后，只提取目标楼层的硬事实变化并写一条极简记录（目标总输出 150–250 token）。只输出一个 JSON 对象，不要解释、前后缀或代码块标记。",
	'{"beat":"试探","states":[{"path":["scene","current","place"],"op":"set","value":"教室","confidence":0.9,"sourceQuote":"原文里的原句"}],"present":["凛"],"sceneEnds":false,"sceneCard":{"present":[{"who":"凛","want":"拿回那封信"}],"change":"凛离开教室，把信交出去"},"options":["我先把信收好","问她刚才去了哪里"],"events":[{"text":"凛把信交给了老师","participants":["凛","老师"],"knowers":["凛","老师"],"importance":0.6,"quote":"原文里的原句"}],"will":[{"kind":"preference","text":"剧情保持轻松","sourceQuote":"玩家原话"}]}',
	"- 严格按末尾「本轮要求」列出的字段输出；未列出的可选字段（sceneCard、options、events、will）本轮不要输出。",
	`- beat：目标楼层的节拍标签，一个短语，例如 ${BEAT_EXAMPLES}。`,
	"- states：只写目标楼层确立的硬状态变化（位置、衣着、伤势、姿态、情绪、状态、持有物、故事时间、线索与卡定义变量）。禁止写入关系情绪弧（affectionInner/affectionOuter/inertia/turningPoint）或软知识（留给场末深线 scene_review）。",
	"- 易变角色字段（location、outfit、injuries、status、posture、mood）变化时，必须输出该字段的完整新值（禁止在旧值上拼接碎片）；injuries 输出当前全部伤势的字符串数组（痊愈给 []）或按 injuries.<伤势键> 逐条写/删。",
	"- 每条 states 带 sourceQuote，摘自目标楼层正文里支撑它的原句，尽量照抄。knowledge（谁得知了什么）必须是正文里确实写了得知的经过。",
	"- op 只能是 set 或 delete；delete 不能带 value；confidence 是 0 到 1 的数字。",
	"- present：目标楼层结束时在场的人物名称，用卡里的写法。",
	"- sceneEnds：目标楼层是否结束了一个场次。",
	"- sceneCard（仅「本轮要求」列出时输出）：目标楼层开了一个新的场次，写下这一场的场面卡。present 是此刻在场者各自想要什么；change 是这一场结束时应该改变什么。两项都只写局面与人物意图。",
	`- options（仅「本轮要求」列出时输出）：玩家下一步可以直接发送的 ${SCENE_LOG_OPTION_MIN} 到 ${SCENE_LOG_OPTION_MAX} 条行动或台词，第一人称，具体到人和物，互不重复，不复述已经发生的事。`,
	"- events（仅「本轮要求」列出时输出）：目标楼层里之后仍可能被提起的事实性事件，没有就给空数组。knowers 为空数组表示公开；quote 摘自目标楼层正文里的原句。用克制、中性的表述概括。",
	"- will（仅「本轮要求」列出时输出）：只看最近一条玩家消息里玩家明确说出的、跨楼层仍然有效的偏好（preference）、底线（boundary）或纠正（correction）；角色台词与这一轮的具体行动不算；已经记录过的不要重复；sourceQuote 逐字摘自玩家原话。没有就给空数组。",
	"命名空间与路径：",
	...FLOOR_FACTS_LEDGER_PATH_GUIDE,
].join("\n");

import type { StoryFeatureStore } from "../settings/features.js";

import type { ScenePrefilterStore } from "./scene-prefilter.js";

export type SceneLogStore = ScenePathSource &
	SettleNodesPromptStore &
	SettleStore &
	EventExtractStore &
	GuardBackgroundStore &
	UserWillWriteStore &
	StoryFeatureStore &
	ScenePrefilterStore &
	Pick<
		StoryStore,
		| "extensionDb"
		| "getLedgerSettlement"
		| "saveSceneLog"
		| "replaceDirectorCandidateActions"
		| "getPathToHead"
		| "listBackgroundJobs"
		| "getStoryValue"
		| "setStoryValue"
	> &
	Partial<Pick<StoryStore, "uow">>;

export interface SceneLogHandlerOptions {
	/** 场记读取的最近楼层数；默认 6。 */
	readonly windowFloors?: number;
	/** 覆盖客户端默认模型；不设置时使用客户端的默认模型（settler 角色）。 */
	readonly model?: string;
	/** 按故事决定这一楼顺带哪些部分；不设置时只写场记本身。 */
	readonly parts?: (store: SceneLogStore, storyId: string) => SituationParts;
	/** 扩展注册的楼层提交/场景观察钩子。 */
	readonly turnCommitHooks?: readonly StoryTurnCommitHook<StoryStore>[];
	/** 重放阶段提供的扩展暂存区；不传时直接落盘。 */
	readonly staging?: StoryReplayStagingBuffer;
}

function sortExtraFields(
	extraFields: readonly SceneObservationSchemaField[],
): readonly SceneObservationSchemaField[] {
	if (extraFields.length <= 1) return extraFields;
	return extraFields
		.map((field, index) => ({ field, index }))
		.sort(
			(left, right) =>
				left.field.key.localeCompare(right.field.key) ||
				left.index - right.index,
		)
		.map(({ field }) => field);
}

/** 场记读取的楼层正文视图：直接复用核心唯一正文视图（D9 / I8）。 */
export function readSceneLogFloorProse(
	raw: string,
	options?: CanonicalProseViewOptions,
): string {
	return deriveCanonicalProseView(raw, options);
}

/** 构造纯静态系统提示词：标准条款永不变动，插件命名空间说明与 extraFields 稳定排序后拼在尾部。 */
function buildSystemPrompt(
	extraFields: readonly SceneObservationSchemaField[] = [],
): string {
	const pluginPathLines = listLedgerPathGuideSnippets().flatMap(
		(snippet) => snippet.lines,
	);
	if (extraFields.length === 0 && pluginPathLines.length === 0) {
		return STATIC_SCENE_LOG_SYSTEM_PROMPT;
	}
	const parts: string[] = [STATIC_SCENE_LOG_SYSTEM_PROMPT];
	if (pluginPathLines.length > 0) {
		parts.push(...pluginPathLines);
	}
	if (extraFields.length > 0) {
		const sorted = sortExtraFields(extraFields);
		parts.push(
			"扩展字段（按本轮要求一并输出）：",
			...sorted.map((field) => `- 示例：${field.exampleJson}`),
			...sorted.map((field) => field.promptRule),
		);
	}
	return parts.join("\n");
}

function formatFloorBlock(node: TimelineNode): string {
	return `<楼层 id="${node.id}" 角色="${node.role}">\n${readSceneLogFloorProse(node.raw)}\n</楼层>`;
}

interface DynamicSceneLogTailInput {
	readonly targetNode: TimelineNode;
	readonly includeTargetInTail: boolean;
	readonly snapshot: JsonObject;
	readonly sceneStarts: boolean;
	readonly parts: SituationParts;
	readonly bits: readonly DirectorBit[];
	readonly conditions: readonly {
		readonly id: string;
		readonly text: string;
	}[];
	readonly knownWills: readonly string[];
	readonly extraSections: readonly string[];
	readonly extraFields: readonly SceneObservationSchemaField[];
}

function buildDynamicUserTail(input: DynamicSceneLogTailInput): string {
	const lines: string[] = [];
	if (input.includeTargetInTail) {
		lines.push("最近楼层的原文：", formatFloorBlock(input.targetNode), "");
	}
	lines.push(
		`本楼待提取目标：楼层 id="${input.targetNode.id}"（只提取该楼层正文新增的硬事实变化、引文与本轮要求的字段；更早楼层仅作上下文参考）`,
		"",
		"当前台账快照（截至这一楼）：",
		JSON.stringify(input.snapshot),
	);
	for (const section of input.extraSections) {
		if (section.trim().length > 0) {
			lines.push("", section);
		}
	}
	if (input.bits.length > 0) {
		lines.push("", "剧情小品：");
		for (const bit of input.bits) {
			lines.push(`- ${bit.id}：${bit.instruction}`);
		}
	}
	if (input.conditions.length > 0) {
		lines.push("", "待判断的文本条件：");
		lines.push(JSON.stringify(input.conditions));
	}
	if (input.knownWills.length > 0) {
		lines.push("", "已经记录过的玩家要求：");
		for (const text of input.knownWills) lines.push(`- ${text}`);
	}

	const requiredFields: string[] = ["beat", "states", "present", "sceneEnds"];
	const omittedFields: string[] = [];
	if (input.sceneStarts) requiredFields.push("sceneCard");
	else omittedFields.push("sceneCard");
	if (input.bits.length > 0) requiredFields.push("bits");
	else omittedFields.push("bits");
	if (input.conditions.length > 0) requiredFields.push("conditions");
	else omittedFields.push("conditions");
	if (input.parts.options) requiredFields.push("options");
	else omittedFields.push("options");
	if (input.parts.events) requiredFields.push("events");
	else omittedFields.push("events");
	if (input.parts.will) requiredFields.push("will");
	else omittedFields.push("will");
	for (const field of sortExtraFields(input.extraFields)) {
		requiredFields.push(field.key);
	}
	lines.push(
		"",
		"本轮要求：",
		`- 输出字段：${requiredFields.join("、")}`,
		...(omittedFields.length > 0
			? [`- 本轮不要输出：${omittedFields.join("、")}`]
			: []),
	);
	return lines.join("\n");
}

/**
 * 场记的后台任务：处理一个已落定的助手楼层。一次调用产出节拍、硬状态、
 * 在场者与场次边界；有剧情小品时顺带给出适用的小品与文本条件判断。
 * 状态写入走结算器，引文已经在解析时逐条核对。
 */
export function createSceneLogHandler(
	options: SceneLogHandlerOptions = {},
): DomainBackgroundJobHandler<SceneLogStore> {
	const windowFloors = positiveInteger(
		options.windowFloors ?? SCENE_LOG_WINDOW_FLOORS,
		"场记的最近楼层窗口",
	);
	return async ({ store, client, job, isStale, signal }) => {
		const runAtomic = <T>(fn: () => T): T =>
			store.uow !== undefined ? store.uow.run(() => fn()) : fn();
		const nodeId = requireJobNodeId(job);
		const node = store.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (node.role !== "assistant") {
			throw new Error(`场记只处理助手楼层：${nodeId}`);
		}
		const nonEmptyPath = store
			.getPathToNode(nodeId)
			.filter((item) => item.raw.trim().length > 0);
		const floors = selectStridedFloorWindow(nonEmptyPath, windowFloors);
		const bits: readonly DirectorBit[] = [];
		const conditions: readonly {
			readonly id: string;
			readonly text: string;
		}[] = [];
		const segment = readSceneSegments(store, nodeId).find((item) =>
			item.floorIds.includes(nodeId),
		);
		const sceneStarts = segment !== undefined && segment.startNodeId === nodeId;
		const parts = options.parts?.(store, job.storyId) ?? NO_SITUATION_PARTS;
		// 用户意志只看紧挨这一楼的那条玩家消息；更早的消息已经被前面的楼层看过。
		const lastPlayer = [...floors]
			.reverse()
			.find((item) => item.role === "user" && item.raw.trim().length > 0);
		const players = lastPlayer === undefined ? [] : [lastPlayer];
		const effective: SituationParts = {
			...parts,
			will: parts.will && players.length > 0,
		};
		const contributions: SceneObservationContribution[] = [];
		for (const hook of options.turnCommitHooks ?? []) {
			const contribution = hook.prepareSceneObservation?.({
				store,
				storyId: job.storyId,
				nodeId,
				staging: options.staging,
			});
			if (contribution !== undefined && contribution !== null) {
				contributions.push(contribution);
			}
		}
		const suppressZeroLlmSkip = contributions.some(
			(item) => item.suppressZeroLlmSkip === true,
		);
		const extraFields = contributions.flatMap((item) => item.fields ?? []);
		const extraSections = contributions.flatMap(
			(item) => item.promptSections ?? [],
		);
		const prefilter = runScenePrefilter({
			store,
			storyId: job.storyId,
			nodeId,
			raw: node.raw,
			sceneStarts,
			suppressZeroLlmSkip,
			lastPlayerRaw: lastPlayer?.raw ?? null,
			parts: effective,
		});
		if (prefilter.shouldSkipLlm) {
			runAtomic(() => {
				if (isStale?.() === true) return;
				store.saveSceneLog({
					nodeId,
					storyId: job.storyId,
					beat: "过渡",
					present: prefilter.carriedPresent,
					sceneEnds: false,
					sceneCard: null,
					bits: [],
					conditions: [],
					states: [],
					quotes: { submitted: 0, verified: 0 },
					repairs: [],
					hints: prefilter.hints,
				});
				const snapshot = readBackgroundBudgetSnapshot(store, job.storyId);
				appendBackgroundBudgetEvents(store, job.storyId, [
					{
						kind: job.kind,
						nodeId,
						category: "regular",
						code: "prefilter_skipped",
						reason:
							prefilter.skipReason ??
							"0-LLM 预筛跳过低信号短回合（沿用上楼在场与状态）",
						regularUsed: snapshot.regularUsed,
						regularLimit: snapshot.regularLimit,
						at: new Date().toISOString(),
					},
				]);
			});
			return;
		}
		// 消息按「冷 → 热」排布：纯静态 system (BP1) → 合并后的不可变楼层历史块 (BP3) → 尾部动态快照与本轮要求。
		const messages: LlmMessage[] = [
			{
				role: "system",
				content: buildSystemPrompt(extraFields),
			},
		];
		if (floors.length > 0) {
			const mergedHistory = floors.map(formatFloorBlock).join("\n\n");
			messages.push({
				role: "user",
				content: `最近楼层的原文：\n${mergedHistory}`,
			});
		}
		const bp3MessageIndex = floors.length > 0 ? 1 : null;
		const targetInPrefix = floors.some((floor) => floor.id === node.id);
		messages.push({
			role: "user",
			content: buildDynamicUserTail({
				targetNode: node,
				includeTargetInTail: !targetInPrefix,
				snapshot: store.getStateSnapshot(nodeId).state,
				sceneStarts,
				parts: effective,
				bits,
				conditions,
				knownWills: effective.will
					? readExistingWills(store, nodeId).texts
					: [],
				extraSections,
				extraFields,
			}),
		});
		const result = await client.complete(
			{
				messages,
				model: options.model,
				maxTokens: 2048,
				temperature: 0,
				responseFormat: "json_object",
				cacheBreakpoints: {
					bp1MessageIndex: 0,
					bp2MessageIndex: null,
					bp3MessageIndex,
				},
				promptCacheKey: buildPromptCacheKey(job.storyId, "settler"),
				signal,
			},
			NO_CONTINUATION,
		);
		const parsed = parseSceneLogResponse(result.text, {
			nodeId,
			floorRaw: node.raw,
			sceneStarts,
			bits,
			conditions,
			parts: effective,
			players,
			extraFields,
		});
		const window = prepareSettlementForNodes(store, job.storyId, [nodeId]);
		if (window === null) {
			throw new Error(`场记无法为楼层 ${nodeId} 构建结算窗口`);
		}
		const proposals: FloorProposals = {
			diffs: parsed.states.map((state) =>
				state.op === "delete"
					? {
							path: state.path,
							op: state.op,
							storyTime: state.storyTime,
							confidence: state.confidence,
							reason: state.reason,
							sourceQuote: state.sourceQuote,
						}
					: state,
			),
			conflicts: [],
			beatCompleted: null,
			beatCompletedError: null,
		};
		if (isStale?.() === true) return;
		runAtomic(() => {
			if (isStale?.() === true) return;
			// 重跑同一个楼层时结算记录已经存在，状态也已经写过；只更新场记行。
			const existingSettlement = store.getLedgerSettlement(nodeId);
			if (existingSettlement === null) {
				applySettlementProposals(
					store,
					window,
					new Map([[nodeId, proposals]]),
					{
						writer: "scene_log",
						priority: "background_settler",
					},
				);
			}
			const settlement =
				existingSettlement ?? store.getLedgerSettlement(nodeId);
			const settlementRepairs = settlement?.repairs.filter(
				(repair) => repair.action !== "fill",
			);
			// 玩家锁定的本场目标，场记只能把这次写下的内容留作建议。
			const sceneCard =
				parsed.sceneCard === null ||
				guardBackgroundWrite(
					store,
					job.storyId,
					nodeId,
					"scene",
					segment?.startNodeId ?? nodeId,
					JSON.parse(JSON.stringify(parsed.sceneCard)),
					"场记",
				)
					? parsed.sceneCard
					: null;
			store.saveSceneLog({
				nodeId,
				storyId: job.storyId,
				beat: parsed.beat,
				present: parsed.present,
				sceneEnds: parsed.sceneEnds,
				sceneCard,
				bits: parsed.bits,
				conditions: parsed.conditions,
				states: parsed.states,
				quotes: parsed.quotes,
				repairs: [...parsed.repairs, ...(settlementRepairs ?? [])],
				hints: prefilter.hints,
			});
			for (const contribution of contributions) {
				contribution.onCommit({
					store,
					storyId: job.storyId,
					nodeId,
					parsedExtra: parsed.extraFields,
					staging: options.staging,
				});
			}
			// 被拦下的泄密写入进检视器的拒收列表。
			for (const repair of parsed.repairs) {
				if (!repair.reason.startsWith(SECRET_LEAK_REASON)) continue;
				store.recordMemoryRejection({
					storyId: job.storyId,
					nodeId,
					kind: "state",
					text: repair.path.join("."),
					reason: SECRET_LEAK_REASON,
				});
			}
			// 顺带的部分都挂在这一楼上：楼层被重写后它们随旧楼一起离开当前路径。
			if (effective.options && parsed.options.length > 0) {
				store.replaceDirectorCandidateActions({
					storyId: job.storyId,
					nodeId,
					actions: parsed.options.map((text) => ({
						kind: "action" as const,
						text,
					})),
				});
			}
			if (effective.events) {
				recordExtractedEvents(
					store,
					job.storyId,
					{ floors: [node], span: [node], before: null, after: null },
					[{ nodeId, events: parsed.events }],
				);
			}
			if (effective.will && parsed.will.length > 0) {
				applyCapturedUserWills(store, job.storyId, nodeId, parsed.will);
			}
		});
	};
}

function positiveInteger(value: number, label: string): number {
	if (!Number.isInteger(value) || value < 1) {
		throw new Error(`${label}必须是正整数`);
	}
	return value;
}
