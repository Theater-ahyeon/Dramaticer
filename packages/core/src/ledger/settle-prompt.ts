import {
	type CanonicalProseViewOptions,
	deriveCanonicalProseView,
} from "../blocks/prose-view.js";
import {
	type ResolvedDirectorBeat,
	resolveCurrentBeat,
} from "../domain/director-plan-resolve.js";
import { parseJsonOutputArray } from "../domain/json-output.js";
import {
	type JsonObject,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import type { LlmMessage } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import type { StateDiffOp, StoryTime, TimelineNode } from "../timeline.js";
import { readLedgerPathArray } from "./gateway.js";
import {
	type LedgerSource,
	isLedgerNamespace,
	validateLedgerDiff,
} from "./schema.js";

export const SETTLE_JOB_KIND = "settle";
export const SETTLE_WINDOW_FLOORS = 4;
export const SETTLE_CONFLICT_WINDOW_FLOORS = 6;

export interface PrepareSettlementOptions {
	/** 一次结算请求最多覆盖的楼层数；默认 4。 */
	readonly windowSize?: number;
	/** 与结算事实对比的最近原文楼层数；默认 6。 */
	readonly conflictWindowFloors?: number;
}

export interface SettleHandlerOptions extends PrepareSettlementOptions {
	/** 覆盖客户端默认模型；不设置时使用客户端的默认模型。 */
	readonly model?: string;
}

/** 每楼快线（floor_facts / settle）禁止写入的关系情绪弧字段；仅场末深线（scene_review）写入。 */
export const PER_FLOOR_FORBIDDEN_RELATION_FIELDS: ReadonlySet<string> = new Set(
	["affectionInner", "affectionOuter", "inertia", "turningPoint"],
);

export function isForbiddenPerFloorRelationPath(
	path: readonly string[],
): boolean {
	if (path[0] !== "relation") return false;
	const field = path[3];
	return (
		typeof field === "string" && PER_FLOOR_FORBIDDEN_RELATION_FIELDS.has(field)
	);
}

/**
 * 台账命名空间与路径的说明；单独导出给合并调用复用，避免两处各写一份。
 * 每楼快线仅提取硬事实，情绪弧字段在场末复盘（scene_review）写入。
 * 外部兼容命名空间的说明片段由插件经 `registerLedgerPathGuideSnippet` 注册（D10）。
 */
export const FLOOR_FACTS_LEDGER_PATH_GUIDE: readonly string[] = [
	"- character.<人物 id>.<tier|identity|appearance|outfit|status|location|posture|mood|injuries>，tier 取 lead 或 minor；injuries 为当前全部伤势的字符串数组（痊愈给 []），或用 character.<人物 id>.injuries.<伤势键> 逐条记录",
	"- relation.<from>.<to>.<type|stage>（每楼快线只记录显性关系类别或阶段；affectionInner/affectionOuter/inertia/turningPoint 禁止在此写入，由场末深线复盘）",
	"- item.<物品 id>.<holder|location|origin>；item.<物品 id>.log.<条目 id> 的值是 {text,nodeId,at}",
	"- scene.places.<地点 id>.<name|description|parent>；scene.current.<place|posture|atmosphere|participants>",
	"- time.current 的值是故事内时间",
	"- clue.<线索 id>.<text|status|openedAt|updatedAt>，status 取 open、progress、fulfilled",
	"- knowledge.<知情者>.<条目 id> 的值是 {factId,text}；factId 指向事件或线索的 id，同一个人对同一 factId 只写一次",
	"- userWill.<id> 的值是 {kind,text,sourceNodeId,createdAt}",
	"- 人物、地点、物品的 id 直接写名称，程序会按实体表规范化。",
];

export const LEDGER_PATH_GUIDE: readonly string[] =
	FLOOR_FACTS_LEDGER_PATH_GUIDE;

/** 外部插件向台账路径指南注册的扩展命名空间说明片段（D10）。 */
export interface ExternalLedgerPathGuideSnippet {
	readonly id: string;
	readonly lines: readonly string[];
}

const externalLedgerPathGuideSnippets = new Map<
	string,
	ExternalLedgerPathGuideSnippet
>();

/** 注册外部台账命名空间路径说明片段；按 id 幂等覆盖并返回注销函数。 */
export function registerLedgerPathGuideSnippet(
	snippet: ExternalLedgerPathGuideSnippet,
): () => void {
	const id = snippet.id.trim();
	if (id.length === 0) {
		throw new Error("台账路径说明片段的 id 必须是非空字符串");
	}
	const lines = snippet.lines
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	externalLedgerPathGuideSnippets.set(id, {
		id,
		lines: Object.freeze(lines),
	});
	return () => {
		unregisterLedgerPathGuideSnippet(id);
	};
}

/** 注销指定 id 的外部台账路径说明片段。 */
export function unregisterLedgerPathGuideSnippet(id: string): boolean {
	return externalLedgerPathGuideSnippets.delete(id.trim());
}

/** 按 id 字典序稳定列出已注册的外部台账路径说明片段。 */
export function listLedgerPathGuideSnippets(): readonly ExternalLedgerPathGuideSnippet[] {
	return [...externalLedgerPathGuideSnippets.values()].sort((left, right) =>
		left.id.localeCompare(right.id),
	);
}

/** 清空全部已注册外部台账路径说明片段（仅用于测试隔离）。 */
export function resetLedgerPathGuideSnippets(): void {
	externalLedgerPathGuideSnippets.clear();
}

/** 组合核心路径指南与已注册插件片段（固定插入在末行实体规范化提示之前，保持 BP1 顺序确定）。 */
export function resolveFloorFactsLedgerPathGuide(
	extraLines: readonly string[] = [],
): readonly string[] {
	const pluginLines = listLedgerPathGuideSnippets().flatMap(
		(snippet) => snippet.lines,
	);
	const mergedExtra = [
		...pluginLines,
		...extraLines.map((line) => line.trim()).filter((line) => line.length > 0),
	];
	if (mergedExtra.length === 0) return FLOOR_FACTS_LEDGER_PATH_GUIDE;
	const head = FLOOR_FACTS_LEDGER_PATH_GUIDE.slice(0, -1);
	const tail = FLOOR_FACTS_LEDGER_PATH_GUIDE.slice(-1);
	return [...head, ...mergedExtra, ...tail];
}

/** 结算器读取的楼层正文视图：直接复用核心唯一正文视图（D9 / I8）。 */
export function readSettlementFloorProse(
	raw: string,
	options?: CanonicalProseViewOptions,
): string {
	return deriveCanonicalProseView(raw, options);
}

const BASE_SYSTEM_PROMPT = [
	"你是故事台账的结算器。阅读结算窗口里的楼层正文、最近楼层的原文与当前台账快照，为每个楼层补齐正文已经确立、但楼层自己没有写入的台账事实。",
	"只输出一个 JSON 数组，不要输出解释、前后缀或代码块标记。每一项形如：",
	'{"nodeId":"楼层 id","diffs":[{"path":["clue","c1","status"],"op":"set","value":"open","confidence":0.8,"reason":"一句话依据"}],"conflicts":[{"path":["character","凛","location"],"reason":"最近一楼明确写她还在教室"}]}',
	"- nodeId 必须是窗口里出现过的楼层 id，每个楼层最多出现一次。",
	"- path 至少两段：第一段是命名空间，后续路径段按命名空间的结构书写。",
	"- op 只能是 set 或 delete；delete 不能带 value。",
	"- confidence 是 0 到 1 的数字，表示这条事实有多确定。",
	"- reason 可选，写一句话说明正文里的依据。",
	"- 楼层里已经写入的路径不要重复输出。",
	"- 易变角色字段（location、outfit、injuries、status、posture、mood）变化时，必须输出该字段的完整新值，禁止拼接旧碎片；injuries 输出当前全部伤势数组（痊愈给 []）或逐条写/删 injuries.<伤势键>。",
	"- 不要写正文里没有依据的事实；没有需要补的楼层仍然输出一项，diffs 为空数组。",
	"- 要写的事实如果与“冲突检查窗口”的原文明确矛盾，不要写进 diffs，写进同一楼层的 conflicts；conflicts 只写 path 与 reason，不写值。已有事实与最近原文一致时保留已有值。",
];

/** 卡定义的状态表：只把标题与正文送进结算提示词，正文过长时截断。 */
export interface SettlementStateDefinition {
	readonly title: string;
	readonly content: string;
}

export const STATE_DEFINITION_ENTRY_CHAR_LIMIT = 800;
export const STATE_DEFINITION_TOTAL_CHAR_LIMIT = 4_000;

/** 拼出状态定义段；条目为空时返回空数组，调用方决定是否加这段。 */
export function formatStateDefinitions(
	definitions: readonly SettlementStateDefinition[],
): string[] {
	const lines: string[] = [];
	let used = 0;
	let omitted = false;
	for (const definition of definitions) {
		if (used >= STATE_DEFINITION_TOTAL_CHAR_LIMIT) {
			omitted = true;
			break;
		}
		const title = definition.title.trim() || "未命名条目";
		const remaining = STATE_DEFINITION_TOTAL_CHAR_LIMIT - used;
		const limit = Math.min(STATE_DEFINITION_ENTRY_CHAR_LIMIT, remaining);
		const content = definition.content.trim();
		const clipped = content.length > limit;
		const text = clipped ? `${content.slice(0, limit)}…` : content;
		lines.push(`【${title}】${text}`);
		used += text.length;
		if (clipped) omitted = true;
	}
	if (omitted) lines.push("（其余状态定义已省略）");
	return lines;
}

/** 存在当前拍时才出现的说明：完成判断是可选的，不要求模型每层都回答。 */
export const SETTLEMENT_BEAT_PROMPT =
	"- 楼层里给出“当前拍”时，如果你确信这一层的正文让该拍完成，可以把这一项的 beatCompleted 设为 true；没有完成、判断不了或者与这一层无关，就省略这个字段，不要为了填满字段而猜测。";

function buildSettlementSystemPrompt(
	hasBeats: boolean,
	stateDefinitions: readonly SettlementStateDefinition[],
): string {
	const stateLines = formatStateDefinitions(stateDefinitions);
	return [
		...BASE_SYSTEM_PROMPT,
		...(hasBeats ? [SETTLEMENT_BEAT_PROMPT] : []),
		"命名空间与路径：",
		...resolveFloorFactsLedgerPathGuide(),
		...(stateLines.length === 0
			? []
			: [
					"卡定义的状态定义（变量与更新规则；变量写入走 mvu.<变量路径>）：",
					...stateLines,
				]),
	].join("\n");
}

export interface SettlerProposal {
	readonly diff: {
		readonly path: readonly string[];
		readonly op: "set" | "delete";
		readonly value: unknown;
		readonly storyTime: StoryTime | null;
		readonly confidence: number;
		/** 正文里支撑这条事实的原句；模型没给时为 null，只用来定位，宽松匹配。 */
		readonly sourceQuote: string | null;
	};
	readonly reason: string | null;
}

export interface SettlerConflict {
	readonly path: readonly string[];
	readonly reason: string;
}

export interface FloorProposals {
	readonly diffs: readonly unknown[];
	readonly conflicts: readonly SettlerConflict[];
	/** 模型判断这一层是否让当前拍完成；缺少该字段时为 false，null 表示不写拍状态。 */
	readonly beatCompleted: boolean | null;
	/** beatCompleted 类型非法时的原因；非空时该楼层整条拒绝。 */
	readonly beatCompletedError: string | null;
}

export interface InvalidExistingDiff {
	readonly id: number;
	readonly path: readonly string[];
	readonly reason: string;
}

export interface CoveredPath {
	readonly path: readonly string[];
	readonly op: StateDiffOp;
}

export interface WindowFloor {
	readonly nodeId: string;
	readonly parentId: string | null;
	readonly raw: string;
	/** 已通过校验的台账路径：本楼层已有写入，结算器跳过。 */
	readonly covered: readonly CoveredPath[];
	readonly invalid: readonly InvalidExistingDiff[];
}

/** 某个楼层在结算时对应的当前拍；没有计划或拍已耗尽时整份为 null。 */
export interface WindowBeat {
	readonly nodeId: string;
	readonly arcId: string;
	readonly sequenceId: string;
	readonly beatId: string;
	readonly goal: string;
}

/** 一次结算要处理的全部输入：窗口楼层、台账快照与冲突检查窗口。 */
export interface SettlementWindow {
	readonly storyId: string;
	readonly nodeIds: readonly string[];
	readonly floors: readonly WindowFloor[];
	readonly snapshot: JsonObject;
	readonly conflictWindow: readonly TimelineNode[];
	/** 每个楼层对应的当前拍；没有计划或拍已耗尽时为 null。 */
	readonly beats: readonly WindowBeat[] | null;
	/** 卡定义的状态定义条目；结算器据此维护硬状态。 */
	readonly stateDefinitions: readonly SettlementStateDefinition[];
}

export type SettleNodesPromptStore = Pick<
	StoryStore,
	| "getNode"
	| "getStateDiffs"
	| "getStateSnapshot"
	| "getPathToHead"
	| "getPathToNode"
	| "listDirectorPlanEntries"
	| "listDirectorBeatStatesAlongPath"
	| "listImportAuditEntries"
>;

export type SettlePromptStore = SettleNodesPromptStore &
	Pick<StoryStore, "listUnsettledSettledAssistantNodes">;

/**
 * 读取当前路径上待结算的窗口。没有待结算楼层时返回 null。
 */
export function prepareSettlement(
	store: SettlePromptStore,
	storyId: string,
	options: PrepareSettlementOptions = {},
): SettlementWindow | null {
	const { windowSize } = resolveSettlementOptions(options);
	const nodeIds = store.listUnsettledSettledAssistantNodes(storyId, windowSize);
	if (nodeIds.length === 0) return null;
	return prepareSettlementForNodes(store, storyId, nodeIds, options);
}

/**
 * 按显式楼层构建结算窗口，用于评测预热这类需要指定窗口的调用；楼层顺序
 * 按路径从旧到新，调用方保证它们都在当前 head 路径上。
 */
export function prepareSettlementForNodes(
	store: SettleNodesPromptStore,
	storyId: string,
	nodeIds: readonly string[],
	options: PrepareSettlementOptions = {},
): SettlementWindow | null {
	if (nodeIds.length === 0) return null;
	const { windowSize, conflictWindowFloors } =
		resolveSettlementOptions(options);
	if (nodeIds.length > windowSize) {
		throw new Error(
			`结算窗口最多 ${windowSize} 个楼层，收到 ${nodeIds.length} 个`,
		);
	}
	const floors = nodeIds.map((nodeId) => readWindowFloor(store, nodeId));
	const snapshotNodeId = nodeIds[nodeIds.length - 1] as string;
	const snapshot = store.getStateSnapshot(snapshotNodeId).state;
	const conflictWindow = readConflictWindow(
		store,
		storyId,
		snapshotNodeId,
		conflictWindowFloors,
	);
	const beats = readWindowBeats(store, storyId, floors);
	const stateDefinitions = store
		.listImportAuditEntries(storyId)
		.filter((entry) => entry.kind === "state")
		.map((entry) => ({ title: entry.title, content: entry.content }));
	return {
		storyId,
		nodeIds,
		floors,
		snapshot,
		conflictWindow,
		beats,
		stateDefinitions,
	};
}

/** 结算请求的消息；合并调用自己组装提示词，但复用同一份窗口数据。 */
export function buildSettlementMessages(
	window: SettlementWindow,
): LlmMessage[] {
	const hasBeats = window.beats !== null;
	return [
		{
			role: "system",
			content: buildSettlementSystemPrompt(hasBeats, window.stateDefinitions),
		},
		{
			role: "user",
			content: buildUserContent(
				window.floors,
				window.snapshot,
				window.conflictWindow,
				window.beats,
			),
		},
	];
}

export function resolveSettlementOptions(
	options: PrepareSettlementOptions,
): Required<PrepareSettlementOptions> {
	const windowSize = options.windowSize ?? SETTLE_WINDOW_FLOORS;
	if (!Number.isInteger(windowSize) || windowSize < 1) {
		throw new Error("结算窗口的楼层数必须是正整数");
	}
	const conflictWindowFloors =
		options.conflictWindowFloors ?? SETTLE_CONFLICT_WINDOW_FLOORS;
	if (!Number.isInteger(conflictWindowFloors) || conflictWindowFloors < 1) {
		throw new Error("冲突检查窗口的楼层数必须是正整数");
	}
	return { windowSize, conflictWindowFloors };
}

function readWindowFloor(
	store: Pick<StoryStore, "getNode" | "getStateDiffs">,
	nodeId: string,
): WindowFloor {
	const node = store.getNode(nodeId);
	if (!node) {
		throw new Error(`结算窗口里的楼层不存在：${nodeId}`);
	}
	const covered: CoveredPath[] = [];
	const invalid: InvalidExistingDiff[] = [];
	for (const diff of store.getStateDiffs(nodeId)) {
		const namespace = diff.path[0];
		if (typeof namespace !== "string" || !isLedgerNamespace(namespace)) {
			continue;
		}
		try {
			validateLedgerDiff({
				path: diff.path,
				op: diff.op,
				value: diff.value,
				storyTime: diff.storyTime,
				source: diff.source as LedgerSource,
				confidence: diff.confidence,
			});
			covered.push({ path: [...diff.path], op: diff.op });
		} catch (error) {
			invalid.push({
				id: diff.id,
				path: diff.path,
				reason: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return { nodeId, parentId: node.parentId, raw: node.raw, covered, invalid };
}

function buildUserContent(
	floors: readonly WindowFloor[],
	snapshot: JsonObject,
	conflictWindow: readonly TimelineNode[],
	beats: readonly WindowBeat[] | null,
): string {
	const beatByNode = new Map((beats ?? []).map((beat) => [beat.nodeId, beat]));
	const lines = [
		"当前台账快照（截至窗口最后一楼）：",
		JSON.stringify(snapshot),
		"",
		"冲突检查窗口（最近楼层的原文，只用来核对冲突，不是可写入的楼层）：",
	];
	for (const node of conflictWindow) {
		lines.push(`<最近楼层 角色="${node.role}">`);
		lines.push(readSettlementFloorProse(node.raw));
		lines.push("</最近楼层>");
	}
	lines.push("", "结算窗口：");
	for (const floor of floors) {
		lines.push(`<楼层 id="${floor.nodeId}">`);
		const beat = beatByNode.get(floor.nodeId);
		if (beat !== undefined) {
			lines.push(`当前拍：${beat.beatId}（目标：${beat.goal}）`);
		}
		lines.push("正文：");
		lines.push(readSettlementFloorProse(floor.raw));
		if (floor.covered.length === 0) {
			lines.push("本楼层没有通过校验的结构化写入。");
		} else {
			lines.push("本楼层已经写入的路径（不要重复输出）：");
			for (const covered of floor.covered) {
				lines.push(JSON.stringify(covered.path));
			}
		}
		lines.push("</楼层>");
	}
	return lines.join("\n");
}

/** 每个楼层在它父节点处的当前拍；没有计划、拍已耗尽或根楼层时不写。 */
function readWindowBeats(
	store: Pick<
		StoryStore,
		"listDirectorPlanEntries" | "getNode" | "listDirectorBeatStatesAlongPath"
	>,
	storyId: string,
	floors: readonly WindowFloor[],
): WindowBeat[] | null {
	const beats: WindowBeat[] = [];
	for (const floor of floors) {
		if (floor.parentId === null) continue;
		const resolved = resolveCurrentBeat(store, storyId, floor.parentId);
		if (resolved === null) continue;
		beats.push(beatOf(floor.nodeId, resolved));
	}
	return beats.length === 0 ? null : beats;
}

function beatOf(nodeId: string, resolved: ResolvedDirectorBeat): WindowBeat {
	return {
		nodeId,
		arcId: resolved.arc.id,
		sequenceId: resolved.sequence.id,
		beatId: resolved.beat.id,
		goal: resolved.beat.goal,
	};
}

/** 解析整次请求：未知或重复的楼层 id 直接失败，窗口整体重试。 */
export function parseSettleResponse(
	text: string,
	windowIds: readonly string[],
): Map<string, FloorProposals> {
	const parsed = parseJsonOutputArray(text, "结算结果");
	const byNode = new Map<string, FloorProposals>();
	for (const [index, item] of parsed.entries()) {
		const label = `结算结果[${index}]`;
		const record = assertPlainObject(item, label);
		rejectUnknownKeys(
			record,
			["nodeId", "diffs", "conflicts", "beatCompleted"],
			label,
		);
		const nodeId = record.nodeId;
		if (typeof nodeId !== "string" || !windowIds.includes(nodeId)) {
			throw new Error(`${label} 的 nodeId 不在结算窗口里：${String(nodeId)}`);
		}
		if (byNode.has(nodeId)) {
			throw new Error(`${label} 的 nodeId 重复：${nodeId}`);
		}
		if (!Array.isArray(record.diffs)) {
			throw new Error(`${label} 的 diffs 必须是数组`);
		}
		const conflicts = record.conflicts ?? [];
		if (!Array.isArray(conflicts)) {
			throw new Error(`${label} 的 conflicts 必须是数组`);
		}
		let beatCompleted = false;
		let beatCompletedError: string | null = null;
		if (Object.hasOwn(record, "beatCompleted")) {
			if (typeof record.beatCompleted === "boolean") {
				beatCompleted = record.beatCompleted;
			} else {
				beatCompletedError = `${label}.beatCompleted 必须是布尔值，收到 ${JSON.stringify(record.beatCompleted)}`;
			}
		}
		byNode.set(nodeId, {
			diffs: record.diffs,
			conflicts: conflicts.map((conflict, conflictIndex) =>
				readConflict(conflict, `${label}.conflicts[${conflictIndex}]`),
			),
			beatCompleted,
			beatCompletedError,
		});
	}
	return byNode;
}

function readConflict(value: unknown, label: string): SettlerConflict {
	const record = assertPlainObject(value, label);
	rejectUnknownKeys(record, ["path", "reason"], label);
	return {
		path: readLedgerPathArray(record.path, `${label}.path`),
		reason: readRequiredText(record.reason, `${label}.reason`),
	};
}

function readRequiredText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value;
}

/** 结算窗口与冲突检查使用的最近楼层原文；以当前 head 为终点。 */
function readConflictWindow(
	store: Pick<StoryStore, "getPathToHead" | "getPathToNode">,
	storyId: string,
	fallbackNodeId: string,
	floors: number,
): TimelineNode[] {
	const headPath = store.getPathToHead(storyId);
	const path =
		headPath.length > 0 ? headPath : store.getPathToNode(fallbackNodeId);
	return path.slice(-floors);
}
