import {
	type ResolvedCanonCursor,
	advanceCanonCursor,
	holdCanonCursor,
	resolveCanonCursor,
} from "../canon/cursor.js";
import { readEffectiveCanonEvent } from "../canon/edits.js";
import {
	type DomainBackgroundJobHandler,
	requireJobNodeId,
} from "../domain/background.js";
import type { DirectorBit } from "../domain/director-plan.js";
import { type LlmMessage, NO_CONTINUATION } from "../domain/llm.js";
import {
	NO_SITUATION_PARTS,
	SCENE_LOG_WINDOW_FLOORS,
	SECRET_LEAK_REASON,
	type SituationParts,
} from "../domain/scene-log.js";
import { guardBackgroundWrite } from "../edits/index.js";
import type { JsonObject } from "../json.js";
import { readSceneSegments } from "../ledger/scenes.js";
import { FLOOR_FACTS_LEDGER_PATH_GUIDE } from "../ledger/settle-prompt.js";
import {
	type FloorProposals,
	applySettlementProposals,
	prepareSettlementForNodes,
} from "../ledger/settle.js";
import {
	applyCapturedUserWills,
	readExistingWills,
} from "../ledger/user-will.js";
import { recordExtractedEvents } from "../memory/extract.js";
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

import type { CanonCursorWriteStore } from "../canon/cursor.js";
import type { CanonEditsReadStore } from "../canon/edits.js";
import type { GuardBackgroundStore } from "../edits/index.js";
import type { ScenePathSource } from "../ledger/scenes.js";
import type { SettleNodesPromptStore } from "../ledger/settle-prompt.js";
import type { SettleStore } from "../ledger/settle.js";
import type { UserWillWriteStore } from "../ledger/user-will.js";
import type { EventExtractStore } from "../memory/extract.js";
import type { StoryFeatureStore } from "../settings/features.js";

import type { ScenePrefilterStore } from "./scene-prefilter.js";

export type SceneLogStore = ScenePathSource &
	SettleNodesPromptStore &
	SettleStore &
	EventExtractStore &
	GuardBackgroundStore &
	UserWillWriteStore &
	StoryFeatureStore &
	CanonCursorWriteStore &
	CanonEditsReadStore &
	ScenePrefilterStore &
	Pick<
		StoryStore,
		| "getLedgerSettlement"
		| "saveSceneLog"
		| "replaceDirectorCandidateActions"
		| "getPathToHead"
		| "listBackgroundJobs"
		| "setStoryValue"
	>;

export interface SceneLogHandlerOptions {
	/** 场记读取的最近楼层数；默认 6。 */
	readonly windowFloors?: number;
	/** 覆盖客户端默认模型；不设置时使用客户端的默认模型（settler 角色）。 */
	readonly model?: string;
	/** 按故事决定这一楼顺带哪些部分；不设置时只写场记本身。 */
	readonly parts?: (store: SceneLogStore, storyId: string) => SituationParts;
}

/** 只放在有剧情小品时出现的说明。 */
function buildSystemPrompt(
	hasBits: boolean,
	hasConditions: boolean,
	sceneStarts: boolean,
	parts: SituationParts = NO_SITUATION_PARTS,
	hasCanon = false,
): string {
	const shape = [
		'"beat":"试探"',
		'"states":[{"path":["scene","current","place"],"op":"set","value":"教室","confidence":0.9,"sourceQuote":"原文里的原句"}]',
		'"present":["凛"]',
		'"sceneEnds":false',
		...(sceneStarts
			? [
					'"sceneCard":{"present":[{"who":"凛","want":"拿回那封信"}],"change":"凛离开教室，把信交出去"}',
				]
			: []),
		...(hasBits ? ['"bits":[]'] : []),
		...(hasConditions
			? ['"conditions":[{"id":"…","matched":true,"reason":"…"}]']
			: []),
		...(parts.options ? ['"options":["我先把信收好","问她刚才去了哪里"]'] : []),
		...(parts.events
			? [
					'"events":[{"text":"凛把信交给了老师","participants":["凛","老师"],"knowers":["凛","老师"],"importance":0.6,"quote":"原文里的原句"}]',
				]
			: []),
		...(parts.will
			? [
					'"will":[{"kind":"preference","text":"剧情保持轻松","sourceQuote":"玩家原话"}]',
				]
			: []),
		...(hasCanon ? ['"canonCompleted":false'] : []),
	];
	return [
		"你是故事的场记（模式：floor_facts）。回复落定后，只提取这一楼的硬事实变化并写一条极简记录（目标总输出 150–250 token）。只输出一个 JSON 对象，不要解释、前后缀或代码块标记。",
		`{${shape.join(",")}}`,
		`- beat：这一楼的节拍标签，一个短语，例如 ${BEAT_EXAMPLES}。`,
		"- states：只写本楼确立的硬状态变化（位置、衣着、伤势、姿态、情绪、状态、持有物、故事时间、线索与卡定义变量）。禁止写入关系情绪弧（affectionInner/affectionOuter/inertia/turningPoint）或软知识（留给场末深线 scene_review）。",
		"- 易变角色字段（location、outfit、injuries、status、posture、mood）变化时，必须输出该字段的完整新值（禁止在旧值上拼接碎片）；injuries 输出当前全部伤势的字符串数组（痊愈给 []）或按 injuries.<伤势键> 逐条写/删。",
		"- 每条 states 带 sourceQuote，摘自这一楼正文里支撑它的原句，尽量照抄。knowledge（谁得知了什么）必须是正文里确实写了得知的经过。",
		"- op 只能是 set 或 delete；delete 不能带 value；confidence 是 0 到 1 的数字。",
		"- present：这一楼结束时在场的人物名称，用卡里的写法。",
		"- sceneEnds：这一楼是否结束了一个场次。",
		...(sceneStarts
			? [
					"- sceneCard：这一楼开了一个新的场次，写下这一场的场面卡。present 是此刻在场者各自想要什么；change 是这一场结束时应该改变什么。两项都只写局面与人物意图。",
				]
			: []),
		...(hasBits
			? [
					"- bits：这一楼适合触发的剧情小品 id，只能从给定的列表里选，可以为空数组。",
				]
			: []),
		...(hasConditions
			? [
					"- conditions：对给定文本条件的判断，必须为每一条给出恰好一条记录，id 与输入完全一致。",
				]
			: []),
		...(parts.options
			? [
					`- options：玩家下一步可以直接发送的 ${SCENE_LOG_OPTION_MIN} 到 ${SCENE_LOG_OPTION_MAX} 条行动或台词，第一人称，具体到人和物，互不重复，不复述已经发生的事。`,
				]
			: []),
		...(parts.events
			? [
					"- events：这一楼里之后仍可能被提起的事实性事件，没有就给空数组。knowers 为空数组表示公开；quote 摘自这一楼正文里的原句。用克制、中性的表述概括。",
				]
			: []),
		...(parts.will
			? [
					"- will：只看最近一条玩家消息里玩家明确说出的、跨楼层仍然有效的偏好（preference）、底线（boundary）或纠正（correction）；角色台词与这一轮的具体行动不算；已经记录过的不要重复；sourceQuote 逐字摘自玩家原话。没有就给空数组。",
				]
			: []),
		...(hasCanon
			? [
					"- canonCompleted：当前原著事件是否已经在这一楼演完，只判断是或否；不要写任何时刻格式，也不要为了对上原著而硬推剧情。",
				]
			: []),
		"命名空间与路径：",
		...FLOOR_FACTS_LEDGER_PATH_GUIDE,
	].join("\n");
}

function buildUserContent(
	snapshot: JsonObject,
	floors: readonly TimelineNode[],
	bits: readonly DirectorBit[],
	conditions: readonly {
		readonly id: string;
		readonly text: string;
	}[],
	knownWills: readonly string[] = [],
	canon: ResolvedCanonCursor | null = null,
): string {
	const lines: string[] = [
		"当前台账快照（截至这一楼）：",
		JSON.stringify(snapshot),
		"",
	];
	if (canon !== null) {
		lines.push(
			"当前原著事件（只判断这一楼是否演完，不写时刻）：",
			`- 「${canon.event.title}」（第 ${canon.chapterOrdinal} 章）`,
			`- 概要：${canon.event.summary}`,
			canon.event.digest.trim().length === 0
				? ""
				: `- 缩写：${canon.event.digest}`,
			"",
		);
	}
	lines.push("最近楼层的原文：");
	for (const node of floors) {
		lines.push(`<楼层 id="${node.id}" 角色="${node.role}">`);
		lines.push(node.raw);
		lines.push("</楼层>");
	}
	if (bits.length > 0) {
		lines.push("", "剧情小品：");
		for (const bit of bits) {
			lines.push(`- ${bit.id}：${bit.instruction}`);
		}
	}
	if (conditions.length > 0) {
		lines.push("", "待判断的文本条件：");
		lines.push(JSON.stringify(conditions));
	}
	if (knownWills.length > 0) {
		lines.push("", "已经记录过的玩家要求：");
		for (const text of knownWills) lines.push(`- ${text}`);
	}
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
	return async ({ store, client, job, signal }) => {
		const nodeId = requireJobNodeId(job);
		const node = store.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (node.role !== "assistant") {
			throw new Error(`场记只处理助手楼层：${nodeId}`);
		}
		const floors = store
			.getPathToNode(nodeId)
			.filter((item) => item.raw.trim().length > 0)
			.slice(-windowFloors);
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
		const resolvedCanon = resolveCanonCursor(store, job.storyId, nodeId);
		// 场记提示词里引用的标题与概要也要用玩家改过的版本。
		const canon =
			resolvedCanon === null
				? null
				: {
						...resolvedCanon,
						event: readEffectiveCanonEvent(
							store,
							job.storyId,
							nodeId,
							resolvedCanon.event,
						).event,
					};
		const prefilter = runScenePrefilter({
			store,
			storyId: job.storyId,
			nodeId,
			raw: node.raw,
			sceneStarts,
			hasCanon: canon !== null,
			lastPlayerRaw: lastPlayer?.raw ?? null,
			parts: effective,
		});
		if (prefilter.shouldSkipLlm) {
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
			return;
		}
		const messages: LlmMessage[] = [
			{
				role: "system",
				content: buildSystemPrompt(
					bits.length > 0,
					conditions.length > 0,
					sceneStarts,
					effective,
					canon !== null,
				),
			},
			{
				role: "user",
				content: buildUserContent(
					store.getStateSnapshot(nodeId).state,
					floors,
					bits,
					conditions,
					effective.will ? readExistingWills(store, nodeId).texts : [],
					canon,
				),
			},
		];
		const narrowFloorFacts =
			!effective.options && !effective.events && !effective.will;
		const result = await client.complete(
			{
				messages,
				model: options.model,
				maxTokens: narrowFloorFacts ? 320 : 480,
				temperature: 0,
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
		// 重跑同一个楼层时结算记录已经存在，状态也已经写过；只更新场记行。
		const existingSettlement = store.getLedgerSettlement(nodeId);
		if (existingSettlement === null) {
			applySettlementProposals(store, window, new Map([[nodeId, proposals]]), {
				writer: "scene_log",
				priority: "background_settler",
			});
		}
		const settlement = existingSettlement ?? store.getLedgerSettlement(nodeId);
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
		// 原著游标：只有模型明确说这一楼演完了当前事件才前进；玩家偏离或
		// 没演完时原地写回。「从这里开始」的待演出游标先消费一格，不自动前进。
		if (canon !== null) {
			const anchored = canon.cursor?.fromHere === true;
			const advanced =
				parsed.canonCompleted === true && !anchored
					? advanceCanonCursor(store, job.storyId, nodeId)
					: null;
			if (advanced === null) {
				holdCanonCursor(
					store,
					job.storyId,
					nodeId,
					canon,
					anchored && parsed.canonCompleted !== true,
				);
			}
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
	};
}

function positiveInteger(value: number, label: string): number {
	if (!Number.isInteger(value) || value < 1) {
		throw new Error(`${label}必须是正整数`);
	}
	return value;
}
