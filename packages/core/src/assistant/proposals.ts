import { parseDirectorPlan } from "../direction/plan.js";
import type { DirectorPlan } from "../domain/director-plan.js";
import { LEDGER_NAMESPACES } from "../domain/ledger-schema.js";
import { type JsonObject, rejectUnknownKeys } from "../json.js";
import {
	type LedgerChangeCardDiff,
	assertLedgerChangeCardDiff,
	ledgerChangeCardId,
	readBeforeEntry,
} from "../ledger/cards.js";
import type { StoryStore } from "../store/story-store.js";
import type { DeepToolDefinition } from "../tools/registry.js";
import type { AssistantPermission } from "./types.js";

/** 台账修订技能的提案工具：只生成待批准的变更卡。 */
export const PROPOSE_LEDGER_CHANGE_TOOL_NAME = "propose_ledger_change";
/** 参谋技能的提案工具：只生成待确认的导演计划动作。 */
export const PROPOSE_DIRECTOR_PLAN_TOOL_NAME = "propose_director_plan";

const LEDGER_NAMESPACE_LIST = LEDGER_NAMESPACES.join("、");

const LEDGER_PATH_GUIDE = [
	`path[0] 必须是以下 10 个合法命名空间之一：${LEDGER_NAMESPACE_LIST}。`,
	"常用合法路径与值示例：",
	'1) character：["character", "<角色名>", "identity"|"appearance"|"outfit"|"status"|"location"|"posture"|"mood"]（非空字符串）、["character", "<角色名>", "tier"]（"lead"|"minor"）、["character", "<角色名>", "injuries"]（字符串数组）或 ["character", "<角色名>", "injuries", "<伤势键>"]（非空字符串）；delete 可删 ["character", "<角色名>"]。',
	'2) relation：["relation", "<主语>", "<对象>", "type"|"stage"|"turningPoint"]（非空字符串）、"affectionInner"|"affectionOuter"（五档之一："敌对"|"冷淡"|"平常"|"亲近"|"倾心"）、"inertia"（0..1 数字）。',
	'3) item：["item", "<物品名>", "holder"|"location"|"origin"]（非空字符串）或 ["item", "<物品名>", "log", "<条目id>"]（{text,nodeId,at}）。',
	'4) scene：["scene", "current", "place"|"posture"|"atmosphere"]（非空字符串）|"participants"（字符串数组），或 ["scene", "places", "<地点id>", "name"|"description"|"parent"]。',
	'5) time：["time", "current"]（非空字符串）。',
	'6) clue：["clue", "<线索id>", "text"|"openedAt"|"updatedAt"] 或 ["clue", "<线索id>", "status"]（"open"|"progress"|"fulfilled"）。',
	'7) knowledge：["knowledge", "<知情者>", "<条目id>"]（{factId,text}）。',
	'8) userWill：["userWill", "<id>"]（{kind:"preference"|"boundary"|"correction",text,sourceNodeId,createdAt}）。',
	'9) mvu：["mvu", "<变量名>", ...]（任意自定义数值或 JSON 值）。',
	'10) rule：["rule", "<规则id>", "result"]（{roll:1..20,difficulty:1..20,success:boolean}）。',
].join("\n");
const LEDGER_CHANGE_ARGUMENTS = ["diffs", "explanation"] as const;
const DIRECTOR_PLAN_ARGUMENTS = ["plan", "summary"] as const;

export interface AssistantProposalToolOptions {
	readonly store: StoryStore;
	readonly storyId: string | null;
	readonly conversationId: string;
	readonly permission: AssistantPermission;
	readonly now?: () => string;
}

/**
 * 生成两个提案工具。工具本身只写待批准变更卡与待确认动作；批准与拒绝
 * 走台账卡片和助手动作的既有接口。只读级别不能生成任何提案。
 */
export function createAssistantProposalTools(
	options: AssistantProposalToolOptions,
): readonly DeepToolDefinition[] {
	return [
		{
			name: PROPOSE_LEDGER_CHANGE_TOOL_NAME,
			description: `提议修改台账。逐条给出路径与操作（set 带 value，delete 不带 value），用当前 head 快照校验后生成待批准的变更卡，玩家批准后才写入。先读台账再提议。\n${LEDGER_PATH_GUIDE}`,
			parameters: {
				type: "object",
				properties: {
					diffs: {
						type: "array",
						minItems: 1,
						description:
							"逐条台账变更列表，每项必须使用合法命名空间与字段路径。",
						items: {
							type: "object",
							properties: {
								path: {
									type: "array",
									items: { type: "string", minLength: 1 },
									minItems: 1,
									description: `台账路径段数组；首段 path[0] 必须是 ${LEDGER_NAMESPACE_LIST} 之一（例如 ["character","陈默","status"]、["relation","林雪","陈默","affectionInner"]、["scene","current","place"]、["time","current"]、["clue","c1","status"]、["mvu","hp"]）。`,
								},
								op: {
									type: "string",
									enum: ["set", "delete"],
									description:
										"操作类型：set 写入字段值，delete 删除已有路径。",
								},
								value: {
									description:
										"op 为 set 时的目标值（须符合对应路径的类型或枚举约束）；op 为 delete 时省略。",
								},
							},
							required: ["path", "op"],
							additionalProperties: false,
						},
					},
					explanation: {
						type: "string",
						minLength: 1,
						description: "修改原因与影响说明（展示在变更卡给玩家确认）。",
					},
				},
				required: ["diffs", "explanation"],
				additionalProperties: false,
			},
			permission: "propose",
			progressLabel: "拟台账变更……",
			execute: (args: JsonObject) => proposeLedgerChange(options, args),
		},
		{
			name: PROPOSE_DIRECTOR_PLAN_TOOL_NAME,
			description:
				"提议整份导演计划：弧线、序列与拍。用现有计划校验器检查后生成待确认动作，玩家批准后替换当前计划。先读导演计划与台账再提议。",
			parameters: {
				type: "object",
				properties: {
					plan: {
						type: "object",
						properties: {
							arcs: {
								type: "array",
								minItems: 1,
								items: {
									type: "object",
									properties: {
										id: { type: "string", minLength: 1 },
										title: { type: "string", minLength: 1 },
										throughLine: { type: "string", minLength: 1 },
										difficulty: { type: "number", minimum: 0, maximum: 1 },
										redLines: {
											type: "array",
											items: { type: "string", minLength: 1 },
										},
										sequences: { type: "array" },
									},
									required: [
										"id",
										"title",
										"throughLine",
										"difficulty",
										"redLines",
										"sequences",
									],
									additionalProperties: false,
								},
							},
						},
						required: ["arcs"],
						additionalProperties: false,
					},
					summary: { type: "string", minLength: 1 },
				},
				required: ["plan"],
				additionalProperties: false,
			},
			permission: "propose",
			progressLabel: "拟导演计划……",
			execute: (args: JsonObject) => proposeDirectorPlan(options, args),
		},
	];
}

function proposeLedgerChange(
	options: AssistantProposalToolOptions,
	args: JsonObject,
): string {
	if (options.permission === "read_only") {
		throw new Error(
			"permission_denied：会话权限是 read_only，不能生成待批准变更卡。",
		);
	}
	if (options.storyId === null) {
		throw new Error("这个技能需要关联故事；当前助手会话没有关联故事");
	}
	rejectUnknownKeys(args, LEDGER_CHANGE_ARGUMENTS, "参数");
	if (typeof args.explanation !== "string" || args.explanation.trim() === "") {
		throw new Error("参数.explanation 必须是非空字符串");
	}
	const explanation = args.explanation.trim();
	if (!Array.isArray(args.diffs) || args.diffs.length === 0) {
		throw new Error("参数.diffs 必须是非空数组");
	}
	const storyId = options.storyId;
	const head = options.store.getHead(storyId);
	if (head === null) {
		throw new Error(
			`故事 ${storyId} 还没有任何楼层（没有 head），无法锚定台账变更卡`,
		);
	}
	const diffs = args.diffs.map((item, index) => {
		try {
			return assertLedgerChangeCardDiff(item, `参数.diffs[${index}]`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`参数.diffs[${index}] 不合法：${message}`);
		}
	});
	const snapshot = options.store.getStateSnapshot(head.id).state;
	for (const [index, diff] of diffs.entries()) {
		if (diff.op !== "delete") continue;
		if (!readBeforeEntry(snapshot, diff.path).existed) {
			throw new Error(
				`参数.diffs[${index}].path 指向的台账路径不存在：${pathLabel(diff.path)}`,
			);
		}
	}
	const before = diffs.map((diff) => readBeforeEntry(snapshot, diff.path));
	const id = ledgerChangeCardId([
		PROPOSE_LEDGER_CHANGE_TOOL_NAME,
		options.conversationId,
		head.id,
		explanation,
		JSON.stringify(diffs),
	]);
	const existing = options.store.getLedgerChangeCard(id);
	if (existing !== null) {
		return renderCard(
			existing.id,
			existing.status,
			existing.diffs,
			existing.before,
			false,
		);
	}
	const card = options.store.insertLedgerChangeCard({
		id,
		storyId,
		source: "assistant",
		assistantConversationId: options.conversationId,
		sourceNodeId: head.id,
		text: explanation,
		diffs,
		before,
		status: "pending",
		createdAt: options.now?.() ?? new Date().toISOString(),
		decidedAt: null,
	});
	return renderCard(card.id, card.status, card.diffs, card.before, true);
}

function proposeDirectorPlan(
	options: AssistantProposalToolOptions,
	args: JsonObject,
): string {
	if (options.permission === "read_only") {
		throw new Error(
			"permission_denied：会话权限是 read_only，不能生成待确认动作。",
		);
	}
	if (options.storyId === null) {
		throw new Error("这个技能需要关联故事；当前助手会话没有关联故事");
	}
	rejectUnknownKeys(args, DIRECTOR_PLAN_ARGUMENTS, "参数");
	const plan = parseDirectorPlan(args.plan, "参数.plan");
	let summary: string;
	if (args.summary === undefined) {
		summary = `导演计划：${plan.arcs.map((arc) => arc.title).join("、")}`;
	} else if (typeof args.summary === "string" && args.summary.trim() !== "") {
		summary = args.summary.trim();
	} else {
		throw new Error("参数.summary 必须是非空字符串");
	}
	const action = options.store.createAssistantAction({
		conversationId: options.conversationId,
		kind: "director_plan",
		summary,
		payload: { plan: serializeDirectorPlan(plan) },
		...(options.now === undefined ? {} : { createdAt: options.now() }),
	});
	return [
		`已生成待确认动作 ${action.id}（${action.kind}，状态 ${action.status}）。`,
		summary,
		"玩家批准后替换当前导演计划；拒绝不改计划。",
	].join("\n");
}

function serializeDirectorPlan(plan: DirectorPlan): JsonObject {
	return {
		arcs: plan.arcs.map((arc) => ({
			id: arc.id,
			title: arc.title,
			throughLine: arc.throughLine,
			difficulty: arc.difficulty,
			redLines: [...arc.redLines],
			sequences: arc.sequences.map((sequence) => ({
				id: sequence.id,
				title: sequence.title,
				beats: sequence.beats.map((beat) => ({
					id: beat.id,
					goal: beat.goal,
					entrySigns: [...beat.entrySigns],
					fitPoints: [...beat.fitPoints],
				})),
			})),
		})),
	};
}

function renderCard(
	id: string,
	status: string,
	diffs: readonly LedgerChangeCardDiff[],
	before: readonly {
		readonly path: readonly string[];
		readonly existed: boolean;
	}[],
	created: boolean,
): string {
	const lines = [
		created
			? `已生成待批准的台账变更卡 ${id}（状态 ${status}）。`
			: `相同内容的台账变更卡已经存在：${id}（状态 ${status}），没有新建卡片。`,
	];
	for (const [index, diff] of diffs.entries()) {
		const beforeText =
			before[index]?.existed === true ? "原来有值" : "原来不存在";
		lines.push(
			`- ${pathLabel(diff.path)}：${diff.op === "delete" ? "删除" : "写入"}（${beforeText}）`,
		);
	}
	lines.push("玩家批准后才写入台账；拒绝不改任何事实。");
	return lines.join("\n");
}

function pathLabel(path: readonly string[]): string {
	return path.map((segment) => JSON.stringify(segment)).join(".");
}
