import { parseBlocks } from "../blocks/parser.js";
import { renderContextView } from "../blocks/view.js";
import {
	type TurnNoteController,
	applyDirectorNoteDiffs,
	formatDirectorNotes,
} from "../domain/director-notes.js";
import type { TurnDraftController } from "../domain/draft.js";
import {
	type DeepToolDefinition,
	NOTE_READ_TOOL_NAME,
} from "../domain/tools.js";
import { normalizeEntityName } from "../entity.js";
import { readLedgerFacts } from "../ledger/read.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import { loreEntryMatchScore } from "../memory/lore.js";
import { lookupCodexEntries } from "../memory/world-codex-retrieval.js";
import { retrieveMemory } from "../retrieval/hybrid.js";
import { readStateValue } from "../state.js";
import type { StoryStore } from "../store/story-store.js";

/** 快回合与深回合共用的只读工具。 */
export const READ_TOOL_NAMES = [
	"memory_search",
	"codex_lookup",
	"lore_lookup",
	"state_get",
	"ledger_read",
] as const;

export { NOTE_READ_TOOL_NAME };

/** 只有深回合开放的只读工具。 */
export const DEEP_ONLY_READ_TOOL_NAMES = [
	"history_read",
	NOTE_READ_TOOL_NAME,
] as const;

const ALL_READ_TOOL_NAMES = [
	...READ_TOOL_NAMES,
	...DEEP_ONLY_READ_TOOL_NAMES,
] as const;

export type ReadToolName = (typeof ALL_READ_TOOL_NAMES)[number];

const READ_TOOL_NAME_SET: ReadonlySet<string> = new Set(ALL_READ_TOOL_NAMES);

export const MAX_READ_TOOL_LIMIT = 20;
const MAX_MEMORY_SEARCH_LIMIT = 12;
const MAX_SNIPPET_CHARS = 500;
const MAX_RESULT_CHARS = 6_000;
const MAX_HISTORY_NODE_CHARS = 1_500;
const MAX_HISTORY_RESULT_CHARS = 12_000;
const MAX_LEDGER_RESULT_CHARS = 12_000;

const MEMORY_SEARCH_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		query: {
			type: "string",
			minLength: 1,
			description: "要检索的关键词或一句话，例如人物名、地点或事件",
		},
		limit: {
			type: "integer",
			minimum: 1,
			maximum: MAX_MEMORY_SEARCH_LIMIT,
			description: `最多返回多少条，默认 8，上限 ${MAX_MEMORY_SEARCH_LIMIT}`,
		},
	},
	required: ["query"],
	additionalProperties: false,
};

const CODEX_LOOKUP_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		query: {
			type: "string",
			minLength: 1,
			description: "要检索的关键词、人物名、世界公理或伏笔",
		},
		entityId: {
			type: "string",
			minLength: 1,
			description: "可选：精确指定实体 id 查看完整深层档案",
		},
		includeRelations: {
			type: "boolean",
			description: "是否附带一跳关联边，默认 true",
		},
		includeThreads: {
			type: "boolean",
			description: "是否附带关联开放伏笔，默认 true",
		},
		limit: {
			type: "integer",
			minimum: 1,
			maximum: MAX_READ_TOOL_LIMIT,
			description: `最多返回多少条，默认 5，上限 ${MAX_READ_TOOL_LIMIT}`,
		},
	},
	required: ["query"],
	additionalProperties: false,
};

const LORE_LOOKUP_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		query: {
			type: "string",
			minLength: 1,
			description: "要查的世界书关键词、实体名或一句话",
		},
		limit: {
			type: "integer",
			minimum: 1,
			maximum: MAX_READ_TOOL_LIMIT,
			description: `最多返回多少条，默认 5，上限 ${MAX_READ_TOOL_LIMIT}`,
		},
	},
	required: ["query"],
	additionalProperties: false,
};

const STATE_GET_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		path: {
			type: "array",
			items: { type: "string", minLength: 1 },
			minItems: 1,
			description:
				'状态路径，从宽到窄；省略时返回完整状态，例如 ["角色","卫宫","好感度"]',
		},
	},
	additionalProperties: false,
};

const LEDGER_READ_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		prefix: {
			type: "array",
			items: { type: "string", minLength: 1 },
			minItems: 1,
			description:
				'台账路径前缀，例如 ["character","卫宫"]；省略时返回全部台账事实',
		},
	},
	additionalProperties: false,
};

const HISTORY_READ_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		nodeId: {
			type: "string",
			minLength: 1,
			description: "要读取的楼层 id；必须在当前路径上",
		},
		count: {
			type: "integer",
			minimum: 1,
			maximum: MAX_READ_TOOL_LIMIT,
			description: `不指定 nodeId 时读取最近多少楼，默认 5，上限 ${MAX_READ_TOOL_LIMIT}`,
		},
	},
	additionalProperties: false,
};

const NOTE_READ_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {},
	additionalProperties: false,
};

/** 快回合与深回合共用的只读工具。 */
export const READ_TOOLS: readonly DeepToolDefinition[] = [
	{
		name: "memory_search",
		description:
			"检索过去的原文与事件记忆。返回按相关度排序的楼层片段；调用不会修改任何数据。",
		parameters: MEMORY_SEARCH_SCHEMA,
		permission: "read",
		progressLabel: "回忆中……",
	},
	{
		name: "codex_lookup",
		description:
			"按需翻阅世界图谱中的深层档案、世界公理、人物关系与开放伏笔；调用不会修改任何数据。",
		parameters: CODEX_LOOKUP_SCHEMA,
		permission: "read",
		progressLabel: "翻阅世界图谱……",
	},
	{
		name: "lore_lookup",
		description:
			"按关键词、实体名或别名查询世界书条目与实体档案；调用不会修改任何数据。",
		parameters: LORE_LOOKUP_SCHEMA,
		permission: "read",
		progressLabel: "查阅设定……",
	},
	{
		name: "state_get",
		description:
			"读取当前累计状态；给出 path 时只返回该路径的值。调用不会修改任何数据。",
		parameters: STATE_GET_SCHEMA,
		permission: "read",
		progressLabel: "读取状态……",
	},
	{
		name: "ledger_read",
		description:
			"按路径前缀读取台账事实及其来源、故事时间与写入楼层；调用不会修改任何数据。",
		parameters: LEDGER_READ_SCHEMA,
		permission: "read",
		progressLabel: "读取台账……",
	},
];

/** 只有深回合开放的只读工具。 */
export const DEEP_ONLY_READ_TOOLS: readonly DeepToolDefinition[] = [
	{
		name: "history_read",
		description:
			"沿当前路径读取指定楼层或最近若干楼的原文与块视图；不能读取其他分支的楼层。",
		parameters: HISTORY_READ_SCHEMA,
		permission: "read",
		progressLabel: "翻阅历史……",
	},
	{
		name: NOTE_READ_TOOL_NAME,
		description:
			"读取沿当前路径累加后的导演手记：模型自己记录的伏笔安排、人物动机与后续打算。事实以台账为准。",
		parameters: NOTE_READ_SCHEMA,
		permission: "read",
		progressLabel: "翻看手记……",
	},
];

export function isReadToolName(name: string): name is ReadToolName {
	return READ_TOOL_NAME_SET.has(name);
}

/** 快回合按需挂载只读工具：无对应底表数据时不暴露无效工具，节省工具定义 token 并避免空调用。 */
export function filterFastTurnToolsForAvailableData(
	store: StoryStore,
	storyId: string,
	beforeNodeId: string,
	tools: readonly DeepToolDefinition[] | undefined,
): readonly DeepToolDefinition[] | undefined {
	if (tools === undefined || tools.length === 0) return tools;
	let hasMemory: boolean | undefined;
	let hasCodex: boolean | undefined;
	let hasLedger: boolean | undefined;
	const checkMemory = (): boolean => {
		if (hasMemory !== undefined) return hasMemory;
		if (store.getEventsForPath(beforeNodeId, { limit: 1 }).length > 0) {
			hasMemory = true;
			return true;
		}
		if (store.listSceneArchivesAlongPath(beforeNodeId).length > 0) {
			hasMemory = true;
			return true;
		}
		const pathBefore = store.getPathToNode(beforeNodeId).slice(0, -1);
		hasMemory = pathBefore.some((node) => store.countChunksForNode(node.id) > 0);
		return hasMemory;
	};
	const checkCodex = (): boolean => {
		if (hasCodex !== undefined) return hasCodex;
		hasCodex =
			store.listEntities(storyId).length > 0 ||
			store.listEntityProfiles(storyId).length > 0 ||
			store.listWorldAxioms(storyId).length > 0 ||
			store.listOpenThreads(storyId).length > 0 ||
			store.listEntityRelations(storyId).length > 0;
		return hasCodex;
	};
	const checkLedger = (): boolean => {
		if (hasLedger !== undefined) return hasLedger;
		hasLedger = readLedgerFacts(store, beforeNodeId).length > 0;
		return hasLedger;
	};
	const filtered = tools.filter((tool) => {
		if (tool.name === "memory_search") return checkMemory();
		if (tool.name === "codex_lookup") return checkCodex();
		if (tool.name === "ledger_read") return checkLedger();
		return true;
	});
	return filtered.length === 0 ? undefined : filtered;
}

export interface ReadToolContext {
	readonly store: StoryStore;
	readonly storyId: string;
	/** 当前用户楼层；检索范围是它的祖先 */
	readonly beforeNodeId: string;
	readonly embedder?: EmbeddingClient | null;
	readonly reranker?: RerankClient | null;
	readonly viewpoint?: string | null;
	/** 当前运行的待提交手记修改；深回合的 note_read 用它显示未提交内容。 */
	readonly notes?: TurnNoteController | null;
	/** 当前运行的草稿；深回合的文件工具读它、改它。 */
	readonly draft?: TurnDraftController | null;
}

/**
 * 校验模型给出的工具参数。模型输出不可信，先在这里拒绝非法形状，
 * 由调用方把错误写回工具结果，模型可以在下一轮修正。
 */
export function validateReadToolArguments(
	name: ReadToolName,
	value: unknown,
): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${name} 的参数必须是 JSON 对象`);
	}
	const args = value as Record<string, unknown>;
	if (name === "state_get") {
		rejectUnknownKeys(name, args, ["path"]);
		if (args.path === undefined) return {};
		const path = readStringArray(args.path, `${name}.path`);
		return { path };
	}
	if (name === "ledger_read") {
		rejectUnknownKeys(name, args, ["prefix"]);
		if (args.prefix === undefined) return {};
		const prefix = readStringArray(args.prefix, `${name}.prefix`);
		return { prefix };
	}
	if (name === "history_read") {
		rejectUnknownKeys(name, args, ["nodeId", "count"]);
		const result: Record<string, unknown> = {};
		if (args.nodeId !== undefined) {
			if (typeof args.nodeId !== "string" || args.nodeId.trim().length === 0) {
				throw new Error(`${name}.nodeId 必须是非空字符串`);
			}
			result.nodeId = args.nodeId.trim();
		}
		const count = readLimit(
			args.count,
			`${name}.count`,
			MAX_READ_TOOL_LIMIT,
		);
		if (count !== null) result.count = count;
		return result;
	}
	if (name === "note_read") {
		rejectUnknownKeys(name, args, []);
		return {};
	}
	if (name === "codex_lookup") {
		rejectUnknownKeys(name, args, [
			"query",
			"entityId",
			"includeRelations",
			"includeThreads",
			"limit",
		]);
		const query = args.query;
		if (typeof query !== "string" || query.trim().length === 0) {
			throw new Error(`${name}.query 必须是非空字符串`);
		}
		const result: Record<string, unknown> = { query: query.trim() };
		if (args.entityId !== undefined) {
			if (
				typeof args.entityId !== "string" ||
				args.entityId.trim().length === 0
			) {
				throw new Error(`${name}.entityId 必须是非空字符串`);
			}
			result.entityId = args.entityId.trim();
		}
		if (args.includeRelations !== undefined) {
			if (typeof args.includeRelations !== "boolean") {
				throw new Error(`${name}.includeRelations 必须是布尔值`);
			}
			result.includeRelations = args.includeRelations;
		}
		if (args.includeThreads !== undefined) {
			if (typeof args.includeThreads !== "boolean") {
				throw new Error(`${name}.includeThreads 必须是布尔值`);
			}
			result.includeThreads = args.includeThreads;
		}
		const limit = readLimit(args.limit, `${name}.limit`, MAX_READ_TOOL_LIMIT);
		if (limit !== null) result.limit = limit;
		return result;
	}
	rejectUnknownKeys(name, args, ["query", "limit"]);
	const query = args.query;
	if (typeof query !== "string" || query.trim().length === 0) {
		throw new Error(`${name}.query 必须是非空字符串`);
	}
	const max = name === "memory_search" ? MAX_MEMORY_SEARCH_LIMIT : MAX_READ_TOOL_LIMIT;
	const limit = readLimit(args.limit, `${name}.limit`, max);
	return limit === null ? { query } : { query, limit };
}

/** 执行一个只读工具，返回可直接写进工具结果的文本。 */
export async function executeReadTool(
	name: ReadToolName,
	args: Record<string, unknown>,
	context: ReadToolContext,
): Promise<string> {
	if (!context.store.getStory(context.storyId)) {
		throw new Error(`故事不存在：${context.storyId}`);
	}
	switch (name) {
		case "memory_search":
			return await runMemorySearch(args, context);
		case "codex_lookup":
			return fitResult(
				lookupCodexEntries(context.store, context.storyId, context.beforeNodeId, {
					query: args.query as string,
					entityId: args.entityId as string | undefined,
					includeRelations: args.includeRelations as boolean | undefined,
					includeThreads: args.includeThreads as boolean | undefined,
					limit: args.limit as number | undefined,
					viewpoint:
						context.viewpoint !== undefined
							? context.viewpoint
							: context.store.getStorySettings(context.storyId).viewpoint,
				}),
			);
		case "lore_lookup":
			return runLoreLookup(args, context);
		case "state_get":
			return runStateGet(args, context);
		case "ledger_read":
			return runLedgerRead(args, context);
		case "history_read":
			return runHistoryRead(args, context);
		case "note_read":
			return runNoteRead(context);
	}
}

async function runMemorySearch(
	args: Record<string, unknown>,
	context: ReadToolContext,
): Promise<string> {
	const query = args.query as string;
	const limit = (args.limit as number | undefined) ?? 8;
	const result = await retrieveMemory({
		store: context.store,
		embedder: context.embedder ?? null,
		reranker: context.reranker ?? null,
		storyId: context.storyId,
		query,
		beforeNodeId: context.beforeNodeId,
		viewpoint: context.viewpoint ?? null,
		limit,
		externalTimeoutMs: 400,
	});
	if (result.hits.length === 0) {
		return `记忆检索没有命中（查询：${query}）。`;
	}
	const before = context.store.getPathToNode(context.beforeNodeId);
	const positions = new Map(
		before.map((node, index) => [node.id, index] as const),
	);
	const lines: string[] = [];
	for (const hit of result.hits) {
		const node = context.store.getNode(hit.nodeId);
		if (!node) {
			throw new Error(`检索结果引用了不存在的楼层：${hit.nodeId}`);
		}
		let text: string;
		if (hit.kind === "event") {
			const events = context.store.getEventsForNode(hit.nodeId);
			if (events.length === 0) {
				throw new Error(`楼层 ${hit.nodeId} 被标为事件，但没有事件正文`);
			}
			text = events.map((event) => event.text).join("；");
		} else if (hit.parentText !== null) {
			text = hit.parentText;
		} else {
			const position = positions.get(hit.nodeId);
			if (position === undefined) {
				throw new Error(`检索结果里的楼层 ${hit.nodeId} 不在当前路径上`);
			}
			text = renderContextView(parseBlocks(node.raw), {
				depth: before.length - 1 - position,
			});
		}
		const kind = hit.kind === "event" ? "事件" : "原文";
		lines.push(`- 楼层 ${hit.nodeId}（${kind}）：${truncate(text)}`);
	}
	return fitResult(`记忆检索结果（查询：${query}）：\n${lines.join("\n")}`);
}

function runLoreLookup(
	args: Record<string, unknown>,
	context: ReadToolContext,
): string {
	const query = args.query as string;
	const limit = (args.limit as number | undefined) ?? 5;
	const normalizedQuery = normalizeEntityName(query);

	const entityMatches: { name: string; matched: number; line: string }[] = [];
	for (const entity of context.store.listEntities(context.storyId)) {
		let matched = 0;
		for (const alias of entity.aliases) {
			const normalized = normalizeEntityName(alias);
			if (
				normalized.length > 0 &&
				normalizedQuery.includes(normalized) &&
				normalized.length > matched
			) {
				matched = normalized.length;
			}
		}
		if (matched === 0) continue;
		const description =
			entity.description.trim().length > 0 ? `：${entity.description}` : "";
		const aliases =
			entity.aliases.length > 1 ? `（别名：${entity.aliases.join("、")}）` : "";
		entityMatches.push({
			name: entity.name,
			matched,
			line: `- ${entity.name}（${entity.kind}）${aliases}${description}`,
		});
	}
	entityMatches.sort(
		(left, right) =>
			right.matched - left.matched || left.name.localeCompare(right.name),
	);

	const entryMatches: { score: number; line: string }[] = [];
	for (const entry of context.store.listLoreEntries(context.storyId)) {
		let entityAliases: readonly string[] = [];
		if (entry.entityId !== null) {
			const entity = context.store.getEntity(entry.entityId);
			if (!entity) {
				throw new Error(`世界书条目 ${entry.id} 关联的实体不存在`);
			}
			entityAliases = entity.aliases;
		}
		let score = loreEntryMatchScore(entry, normalizedQuery, entityAliases);
		const entryName = normalizeEntityName(entry.name);
		if (entryName.length > 0 && normalizedQuery.includes(entryName)) {
			score += 3;
		}
		if (score === 0) continue;
		entryMatches.push({
			score,
			line: `- ${entry.constant ? "【常驻】" : ""}${entry.name}：${truncate(entry.content)}`,
		});
	}
	entryMatches.sort((left, right) => right.score - left.score);

	const sections: string[] = [];
	const entries = entryMatches.slice(0, limit).map((match) => match.line);
	if (entries.length > 0) {
		sections.push(`世界书条目：\n${entries.join("\n")}`);
	}
	const entities = entityMatches.slice(0, limit).map((match) => match.line);
	if (entities.length > 0) {
		sections.push(`实体：\n${entities.join("\n")}`);
	}
	if (sections.length === 0) {
		return `没有匹配的世界书条目或实体（查询：${query}）。`;
	}
	return fitResult(`查询：${query}\n${sections.join("\n")}`);
}

function runStateGet(
	args: Record<string, unknown>,
	context: ReadToolContext,
): string {
	const snapshot = context.store.getStateSnapshot(context.beforeNodeId);
	const path = args.path as readonly string[] | undefined;
	if (path === undefined) {
		return fitResult(`当前状态：\n${JSON.stringify(snapshot.state, null, 2)}`);
	}
	const found = readStateValue(snapshot.state, path);
	if (found === undefined) {
		return `路径 ${formatPath(path)} 不存在。`;
	}
	return fitResult(
		`路径 ${formatPath(path)} 的值：\n${JSON.stringify(found, null, 2)}`,
	);
}

function runLedgerRead(
	args: Record<string, unknown>,
	context: ReadToolContext,
): string {
	const prefix = args.prefix as readonly string[] | undefined;
	const facts = readLedgerFacts(context.store, context.beforeNodeId, prefix);
	const scope = prefix === undefined ? "全部" : `前缀 ${formatPath(prefix)}`;
	if (facts.length === 0) {
		return `台账${scope}没有事实。`;
	}
	const sorted = [...facts].sort((left, right) =>
		left.path.join("\u0000").localeCompare(right.path.join("\u0000")),
	);
	const lines = sorted.map((fact) => {
		const storyTime =
			fact.storyTime === null
				? "未指定"
				: `${fact.storyTime.start ?? "…"} 至 ${fact.storyTime.end ?? "…"}`;
		return `- ${formatPath(fact.path)} = ${JSON.stringify(fact.value)}（来源：${fact.source}；故事时间：${storyTime}；楼层：${fact.nodeId}）`;
	});
	return fitResult(
		`台账事实（${scope}，${facts.length} 条）：\n${lines.join("\n")}`,
		MAX_LEDGER_RESULT_CHARS,
	);
}

function runHistoryRead(
	args: Record<string, unknown>,
	context: ReadToolContext,
): string {
	const path = context.store.getPathToNode(context.beforeNodeId);
	const nodeId = args.nodeId as string | undefined;
	const count = (args.count as number | undefined) ?? 5;
	let selected: { readonly node: (typeof path)[number]; readonly position: number }[];
	if (nodeId !== undefined) {
		const position = path.findIndex((node) => node.id === nodeId);
		if (position === -1) {
			throw new Error(
				`楼层 ${nodeId} 不在当前路径上，不能读取其他分支的楼层`,
			);
		}
		const node = path[position] as (typeof path)[number];
		selected = [{ node, position }];
	} else {
		const start = Math.max(0, path.length - count);
		selected = path
			.slice(start)
			.map((node, index) => ({ node, position: start + index }));
	}
	const lines = selected.map(({ node, position }) => {
		const depth = path.length - 1 - position;
		const view = renderContextView(parseBlocks(node.raw), { depth });
		const label = node.role === "user" ? "玩家" : "助手";
		const original = truncateText(node.raw, MAX_HISTORY_NODE_CHARS);
		const promptView =
			view === node.raw
				? ""
				: `\n  块视图：${truncateText(view, MAX_HISTORY_NODE_CHARS)}`;
		return `- 楼层 ${node.id}（${label}，第 ${position + 1} 层，深度 ${depth}）：${original}${promptView}`;
	});
	return fitResult(
		`当前路径最近 ${selected.length} 楼：\n${lines.join("\n")}`,
		MAX_HISTORY_RESULT_CHARS,
	);
}

function runNoteRead(context: ReadToolContext): string {
	const accumulated = context.store.readDirectorNoteEntries(
		context.beforeNodeId,
	);
	const entries = applyDirectorNoteDiffs(
		accumulated,
		context.notes?.pending ?? [],
	);
	if (entries.length === 0) {
		return "当前没有导演手记。";
	}
	return fitResult(
		`${formatDirectorNotes(entries)}\n共 ${entries.length} 条。`,
	);
}

function formatPath(path: readonly string[]): string {
	return path.map((segment) => `「${segment}」`).join("");
}

function readStringArray(value: unknown, label: string): string[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label} 必须是非空的字符串数组`);
	}
	return value.map((segment) => {
		if (typeof segment !== "string" || segment.trim().length === 0) {
			throw new Error(`${label} 的每一段都必须是非空字符串`);
		}
		return segment.trim();
	});
}

function readLimit(
	value: unknown,
	label: string,
	max: number,
): number | null {
	if (value === undefined) return null;
	if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > max) {
		throw new Error(`${label} 必须是 1 到 ${max} 之间的整数`);
	}
	return value as number;
}

function rejectUnknownKeys(
	name: string,
	args: Record<string, unknown>,
	allowed: readonly string[],
): void {
	for (const key of Object.keys(args)) {
		if (!allowed.includes(key)) {
			throw new Error(`${name} 不接受参数 ${key}`);
		}
	}
}

function truncate(text: string): string {
	const trimmed = text.trim().replace(/\s+/g, " ");
	return trimmed.length > MAX_SNIPPET_CHARS
		? `${trimmed.slice(0, MAX_SNIPPET_CHARS)}……（已截断）`
		: trimmed;
}

function truncateText(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}……（已截断）` : text;
}

function fitResult(text: string, max = MAX_RESULT_CHARS): string {
	return text.length > max
		? `${text.slice(0, max)}\n……（结果已截断）`
		: text;
}
