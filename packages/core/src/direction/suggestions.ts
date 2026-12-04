import type { DomainBackgroundJobHandler } from "../domain/background.js";
import {
	type AcceptBlueprintSuggestionInput,
	BLUEPRINT_SUGGESTION_JOB_KIND,
	BLUEPRINT_SUGGESTION_OPERATIONS,
	BLUEPRINT_SUGGESTION_OPERATION_LABELS,
	BLUEPRINT_SUGGESTION_REQUEST_STATUSES,
	BLUEPRINT_SUGGESTION_STATUSES,
	BLUEPRINT_SUGGESTION_STATUS_LABELS,
	BLUEPRINT_SUGGESTION_WINDOW_FLOORS,
	type BlueprintSuggestion,
	type BlueprintSuggestionAcceptance,
	type BlueprintSuggestionOperation,
	type BlueprintSuggestionRequest,
	type BlueprintSuggestionRequestStatus,
	type BlueprintSuggestionStatus,
	MAX_BLUEPRINT_SUGGESTIONS,
	MAX_BLUEPRINT_SUGGESTION_NOTE_CHARS,
	MAX_BLUEPRINT_SUGGESTION_REASON_CHARS,
	MAX_BLUEPRINT_SUGGESTION_TITLE_CHARS,
	type NewBlueprintSuggestionInput,
	type NewBlueprintSuggestionRequestInput,
	type RejectBlueprintSuggestionInput,
	assertBlueprintSuggestionDraft,
	assertBlueprintSuggestionOperation,
	assertBlueprintSuggestionRequestStatus,
	assertBlueprintSuggestionStatus,
	assertStoredBlueprintSuggestion,
	filterLockedBlueprintDiffs,
	isBlueprintSuggestionOperation,
	isBlueprintSuggestionRequestStatus,
	isBlueprintSuggestionStatus,
	readBlueprintSuggestionNote,
} from "../domain/blueprint-suggestions.js";
import type { BlueprintEntry } from "../domain/blueprint.js";
import { parseJsonOutputObject } from "../domain/json-output.js";
import { assertPlainObject, rejectUnknownKeys } from "../json.js";
import type { LlmClient, LlmMessage } from "../llm/types.js";
import { NO_CONTINUATION } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";

export {
	type AcceptBlueprintSuggestionInput,
	BLUEPRINT_SUGGESTION_JOB_KIND,
	BLUEPRINT_SUGGESTION_OPERATIONS,
	BLUEPRINT_SUGGESTION_OPERATION_LABELS,
	BLUEPRINT_SUGGESTION_REQUEST_STATUSES,
	BLUEPRINT_SUGGESTION_STATUSES,
	BLUEPRINT_SUGGESTION_STATUS_LABELS,
	BLUEPRINT_SUGGESTION_WINDOW_FLOORS,
	type BlueprintSuggestion,
	type BlueprintSuggestionAcceptance,
	type BlueprintSuggestionOperation,
	type BlueprintSuggestionRequest,
	type BlueprintSuggestionRequestStatus,
	type BlueprintSuggestionStatus,
	MAX_BLUEPRINT_SUGGESTIONS,
	MAX_BLUEPRINT_SUGGESTION_NOTE_CHARS,
	MAX_BLUEPRINT_SUGGESTION_REASON_CHARS,
	MAX_BLUEPRINT_SUGGESTION_TITLE_CHARS,
	type NewBlueprintSuggestionInput,
	type NewBlueprintSuggestionRequestInput,
	type RejectBlueprintSuggestionInput,
	assertBlueprintSuggestionDraft,
	assertBlueprintSuggestionOperation,
	assertBlueprintSuggestionRequestStatus,
	assertBlueprintSuggestionStatus,
	assertStoredBlueprintSuggestion,
	filterLockedBlueprintDiffs,
	isBlueprintSuggestionOperation,
	isBlueprintSuggestionRequestStatus,
	isBlueprintSuggestionStatus,
	readBlueprintSuggestionNote,
};

const OPERATION_INSTRUCTIONS: Record<BlueprintSuggestionOperation, string> = {
	complete:
		"补全空白或缺失的部分：没有总纲时给出总纲，卷与里程碑不完整时补齐结构与文本。保留玩家已经写下的内容，除非它是明显的错误。",
	"find-flaws":
		"对照当前蓝图、最近剧情与已知设定找矛盾：前后不一致、前提条件无法满足、里程碑指向的卷不存在、红线与走向冲突。每条建议只处理一个矛盾。",
	"three-directions":
		"给出三种明显不同的走向，每种走向一条建议；三条建议之间不能只是措辞不同。",
	"expand-volume":
		"把当前卷展开成里程碑：优先使用玩家补充里点名的卷，没有点名时用蓝图里最后一卷。里程碑要有前提条件、先后约束与硬性程度。",
	"recent-update":
		"按最近剧情更新蓝图：把已经发生的事写进卷的起止状态或里程碑，调整明显不再可达的里程碑，不要删除玩家锁定的内容。",
};

const RESPONSE_KEYS = ["suggestions"] as const;

const SYSTEM_PROMPT = [
	"你是故事蓝图顾问。玩家维护总纲、卷与里程碑三层蓝图；你只提出建议，不直接改蓝图。",
	"只输出一个 JSON 对象，不要解释、前后缀或代码块标记。",
	'{"suggestions":[{"title":"…","reason":"…","diffs":[{"action":"set","entry":{…}}]}]}',
	"- suggestions 是 1 到 5 条建议；title 不超过 80 字，reason 不超过 500 字。",
	"- diffs 是这一条建议对当前蓝图的一组修改：set 必须带完整条目，delete 只带 id。",
	"- premise 条目字段：id、kind、source、locked、coreQuestion、tone、endings、redLines、tension。",
	"- volume 条目字段：id、kind、source、locked、title、coreQuestion、startState、endState。",
	"- milestone 条目字段：id、kind、source、locked、volumeId、want、prerequisites、after、hardness。",
	"- source 固定写 ai，locked 固定写 false；不要修改当前蓝图里 locked 为 true 的条目。",
	"- hardness 只能是 hard 或 soft；after 引用其他里程碑的 id，不能成环。",
	"- tension 只能是 loose（松）、medium（中）、tight（紧）；没有写时按 loose。",
	"- 文本可以为空，但列表项不能是空串；单个文本不超过 500 字，每个列表最多 12 条。",
	"- 只写局面与人物意图，不要写写作指令。",
].join("\n");

export interface BlueprintSuggestionInput {
	readonly request: BlueprintSuggestionRequest;
	/** 接受建议时写入的楼层；故事还没有楼层时为空。 */
	readonly nodeId: string | null;
	readonly entries: readonly BlueprintEntry[];
	readonly floors: readonly TimelineNode[];
}

/** 有待处理的请求时才补建后台任务。 */
export function blueprintSuggestionNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	return store.findPendingBlueprintSuggestionRequest(storyId) !== null;
}

/** 当前蓝图的写入楼层是 head；最近剧情取 head 路径上的最后十二个楼层。 */
export function collectBlueprintSuggestionInput(
	store: StoryStore,
	storyId: string,
	request: BlueprintSuggestionRequest,
): BlueprintSuggestionInput {
	const head = store.getHead(storyId);
	if (head === null) {
		return { request, nodeId: null, entries: [], floors: [] };
	}
	const path = store.getPathToNode(head.id);
	return {
		request,
		nodeId: head.id,
		entries: store.readBlueprintEntries(head.id),
		floors: path.slice(-BLUEPRINT_SUGGESTION_WINDOW_FLOORS),
	};
}

/** 把当前蓝图、操作与最近剧情拼成建议请求的用户消息。 */
export function buildBlueprintSuggestionUserContent(
	input: BlueprintSuggestionInput,
): string {
	const operation =
		BLUEPRINT_SUGGESTION_OPERATION_LABELS[input.request.operation];
	const lines: string[] = [
		`操作：${operation}`,
		`操作要求：${OPERATION_INSTRUCTIONS[input.request.operation]}`,
		`玩家补充：${input.request.note.length === 0 ? "（没有）" : input.request.note}`,
		"",
		"当前蓝图：",
		input.entries.length === 0
			? "（空）"
			: JSON.stringify(input.entries, null, 2),
		"",
		`最近剧情（最后 ${input.floors.length} 个楼层）：`,
	];
	if (input.floors.length === 0) {
		lines.push("（还没有楼层）");
	} else {
		for (const node of input.floors) {
			lines.push(
				`<楼层 id=${JSON.stringify(node.id)} 角色=${node.role}>`,
				node.raw,
				"</楼层>",
			);
		}
	}
	return lines.join("\n");
}

/** 模型输出的唯一校验入口；被锁定的修改被跳过，整条没有修改时丢弃。 */
export function parseBlueprintSuggestionResponse(
	text: string,
	entries: readonly BlueprintEntry[],
	label = "蓝图建议",
): NewBlueprintSuggestionInput[] {
	const record = assertPlainObject(parseJsonOutputObject(text, label), label);
	rejectUnknownKeys(record, RESPONSE_KEYS, label);
	const raw = record.suggestions;
	if (!Array.isArray(raw)) {
		throw new Error(`${label}.suggestions 必须是数组`);
	}
	if (raw.length === 0 || raw.length > MAX_BLUEPRINT_SUGGESTIONS) {
		throw new Error(
			`${label}.suggestions 必须是 1 到 ${MAX_BLUEPRINT_SUGGESTIONS} 条`,
		);
	}
	const suggestions: NewBlueprintSuggestionInput[] = [];
	raw.forEach((item, index) => {
		const draft = assertBlueprintSuggestionDraft(
			item,
			entries,
			`${label}.suggestions[${index}]`,
		);
		if (draft !== null) suggestions.push(draft);
	});
	if (suggestions.length === 0) {
		throw new Error(`${label} 的修改都命中了锁定条目`);
	}
	return suggestions;
}

export interface BlueprintSuggestionHandlerOptions {
	/** 覆盖任务上下文里的后台客户端；生产用 `planner` 角色的客户端。 */
	readonly client?: LlmClient;
}

/** 建议请求的后台处理器：一次调用生成一批建议，不写蓝图。 */
export function createBlueprintSuggestionHandler(
	options: BlueprintSuggestionHandlerOptions = {},
): DomainBackgroundJobHandler<StoryStore> {
	return async ({ store, client, job, signal }) => {
		const request = store.findPendingBlueprintSuggestionRequest(job.storyId);
		if (request === null) return;
		const input = collectBlueprintSuggestionInput(store, job.storyId, request);
		const messages: LlmMessage[] = [
			{ role: "system", content: SYSTEM_PROMPT },
			{ role: "user", content: buildBlueprintSuggestionUserContent(input) },
		];
		const result = await (options.client ?? client).complete(
			{
				messages,
				temperature: 0,
				signal,
			},
			NO_CONTINUATION,
		);
		const suggestions = parseBlueprintSuggestionResponse(
			result.text,
			input.entries,
		);
		store.saveBlueprintSuggestions({
			requestId: request.id,
			suggestions,
		});
	};
}
