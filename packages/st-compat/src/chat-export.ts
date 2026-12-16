import { isDeepStrictEqual } from "node:util";
import {
	type JsonObject,
	type JsonValue,
	type NodeReasoningMetadata,
	type StoryStore,
	type TimelineNode,
	type WritingEntry,
	isJsonObject,
	readWritingEntries,
} from "@dramaticer/core";
import {
	ST_AUTHOR_NOTE_ENTRY_ID,
	ST_CHAT_HEADER_KV_KEY,
	ST_DRAMATICER_EXTRA_KEY,
} from "./chat-import.js";
import {
	type StChatDocument,
	type StChatMessage,
	createChatDocument,
	serializeChatJsonl,
	writeChatJsonlFile,
} from "./chat-jsonl.js";
import { currentSwipeIndex } from "./node-id.js";
import { readStAuthorNote } from "./st-content/author-note.js";

export interface ExportChatHeader {
	readonly userName?: string;
	readonly characterName?: string;
	readonly chatMetadata?: JsonValue;
}

export interface ExportChatOptions {
	readonly storyId: string;
	/**
	 * 导入时返回的文档。store 只保存正文、角色与变量 diff，头部元数据、未知字段、
	 * swipe_info 与原始 send_date 由这里补回；不传时按 store 里的信息尽力生成。
	 */
	readonly source?: StChatDocument;
	/** 没有 source 时覆盖头部字段；source 里已有的字段优先保留。 */
	readonly header?: ExportChatHeader;
	/** 为 true 时跳过纯 OOC 导演提示楼层（`turnKind === "director_cue"`）；默认 false，在 `extra.dramaticer` 中保留可逆标记。 */
	readonly excludeDirectorCues?: boolean;
}

/**
 * 把当前 head 路径导出成 ST 聊天记录。主路径上的每个楼层是一条消息，同一父楼层下
 * 的其他兄弟楼层作为它的 swipe；其他分支不进导出。variables 由沿路径的状态快照
 * 还原，所以只包含 `mvu` 命名空间。
 */
export function exportChatDocument(
	store: StoryStore,
	options: ExportChatOptions,
): StChatDocument {
	const story = store.getStory(options.storyId);
	if (!story) {
		throw new Error(`故事不存在：${options.storyId}`);
	}
	const path = store.getPathToHead(options.storyId);
	if (path.length === 0) {
		throw new Error(`故事还没有楼层，无法导出：${options.storyId}`);
	}
	const settings = store.getStorySettings(options.storyId);
	const source = options.source;
	const storedHeader =
		source === undefined ? readStoredChatHeader(store, options.storyId) : null;
	const headerRaw: JsonObject = {
		...(source?.header.raw ?? storedHeader?.raw ?? {}),
	};
	const characterName =
		options.header?.characterName ??
		source?.header.characterName ??
		storedHeader?.characterName ??
		settings.cardName ??
		story.title;
	const userName =
		options.header?.userName ??
		source?.header.userName ??
		storedHeader?.userName ??
		"User";
	headerRaw.character_name = characterName;
	headerRaw.user_name = userName;
	if (options.header?.chatMetadata !== undefined) {
		headerRaw.chat_metadata = options.header.chatMetadata;
	} else {
		const hasBaseChatMetadata =
			Object.hasOwn(headerRaw, "chat_metadata") ||
			(storedHeader !== null &&
				storedHeader.chatMetadata !== undefined &&
				storedHeader.chatMetadata !== null);
		const baseChatMetadata = Object.hasOwn(headerRaw, "chat_metadata")
			? headerRaw.chat_metadata
			: storedHeader?.chatMetadata;
		const nextChatMetadata = mergeAuthorNoteIntoMetadata(
			store,
			options.storyId,
			hasBaseChatMetadata ? (baseChatMetadata ?? {}) : undefined,
			storedHeader?.authorNoteImported === true,
		);
		if (nextChatMetadata !== undefined) {
			headerRaw.chat_metadata = nextChatMetadata;
		}
	}

	const siblingsByParent = groupByParent(store.listStoryNodes(options.storyId));
	const metadataByNode = store.listNodeMetadataForNodes(
		path.map((node) => node.id),
	);
	const excludeDirectorCues = options.excludeDirectorCues === true;
	const messages: JsonObject[] = [];
	for (let index = 0; index < path.length; index += 1) {
		const node = path[index] as TimelineNode;
		const metadata = metadataByNode.get(node.id) ?? null;
		if (excludeDirectorCues && metadata?.turnKind === "director_cue") {
			continue;
		}
		messages.push(
			buildMessage(store, {
				node,
				metadata,
				siblings: sortSiblings(siblingsByParent.get(node.parentId) ?? [node]),
				header: { userName, characterName },
				source: source?.messages[index],
			}),
		);
	}
	return createChatDocument(headerRaw, messages);
}

export function exportChatJsonl(
	store: StoryStore,
	options: ExportChatOptions,
): string {
	return serializeChatJsonl(exportChatDocument(store, options));
}

export async function exportChatFile(
	store: StoryStore,
	path: string,
	options: ExportChatOptions,
): Promise<void> {
	await writeChatJsonlFile(path, exportChatDocument(store, options));
}

interface BuildMessageInput {
	readonly node: TimelineNode;
	readonly metadata: NodeReasoningMetadata | null;
	readonly siblings: readonly TimelineNode[];
	readonly header: {
		readonly userName: string;
		readonly characterName: string;
	};
	readonly source: StChatMessage | undefined;
}

function buildMessage(store: StoryStore, input: BuildMessageInput): JsonObject {
	const { node, metadata, siblings, source } = input;
	const swipeId = siblings.findIndex((sibling) => sibling.id === node.id);
	if (swipeId < 0) {
		throw new Error(`楼层 ${node.id} 不在同一父楼层的兄弟列表中`);
	}
	const isDirectorCue = metadata?.turnKind === "director_cue";
	const oocDirective =
		typeof metadata?.oocDirective === "string" &&
		metadata.oocDirective.trim().length > 0
			? metadata.oocDirective
			: null;
	const raw: JsonObject = { ...(source?.raw ?? {}) };
	if (!Object.hasOwn(raw, "name")) {
		raw.name = isDirectorCue
			? "OOC"
			: defaultName(
					node.role,
					input.header.userName,
					input.header.characterName,
				);
	}
	if (isDirectorCue) {
		raw.is_user = false;
		raw.is_system = true;
	} else {
		if (node.role === "user" || Object.hasOwn(raw, "is_user")) {
			raw.is_user = node.role === "user";
		}
		if (node.role === "system" || Object.hasOwn(raw, "is_system")) {
			raw.is_system = node.role === "system";
		}
	}
	if (!Object.hasOwn(raw, "send_date") && source === undefined) {
		raw.send_date = node.createdAt;
	}
	raw.mes = node.raw;
	if (isDirectorCue || oocDirective !== null) {
		const existingExtra = isJsonObject(raw.extra) ? raw.extra : {};
		raw.extra = {
			...existingExtra,
			[ST_DRAMATICER_EXTRA_KEY]: {
				turnKind: isDirectorCue ? "director_cue" : "normal",
				...(oocDirective === null ? {} : { oocDirective }),
			},
		};
	}

	const parentState = readMvuSnapshotAt(store, node.parentId);
	const states = siblings.map((sibling) =>
		readMvuSnapshotAt(store, sibling.id),
	);
	if (
		siblings.length > 1 ||
		Object.hasOwn(raw, "swipes") ||
		Object.hasOwn(raw, "swipe_id")
	) {
		// 只有原来选中的节点能恢复编辑前的候选正文。重试可能恰好与 mes 同文。
		const originalText = source?.swipes[swipeId]?.text;
		const restoreSelected =
			source !== undefined &&
			swipeId === currentSwipeIndex(source) &&
			node.raw === source.text &&
			originalText !== undefined;
		raw.swipes = siblings.map((sibling) =>
			restoreSelected && sibling.id === node.id ? originalText : sibling.raw,
		);
		raw.swipe_id = swipeId;
	}
	const sourceVariables = Array.isArray(source?.raw.variables)
		? source.raw.variables
		: null;
	if (
		sourceVariables !== null ||
		siblings.length > 1 ||
		states.some((state) => !isDeepStrictEqual(state, parentState))
	) {
		raw.variables = states.map((state, index) =>
			keepNoUpdateMarker(sourceVariables?.[index], state, parentState),
		);
	}
	return raw;
}

/**
 * ST 用空对象表示这一层没有更新。导出时如果源记录是空标记、store 里这一层也确实
 * 没有变化，就写回原标记；否则写 store 里算出的完整快照。
 */
function keepNoUpdateMarker(
	value: JsonValue | undefined,
	state: JsonObject,
	parentState: JsonObject,
): JsonValue {
	if (!isDeepStrictEqual(state, parentState)) return state;
	if (value === null) return null;
	if (isJsonObject(value) && Object.keys(value).length === 0) return value;
	return state;
}

function defaultName(
	role: TimelineNode["role"],
	userName: string,
	characterName: string,
): string {
	if (role === "user") return userName;
	if (role === "assistant") return characterName;
	return "System";
}

function readMvuSnapshotAt(
	store: StoryStore,
	nodeId: string | null,
): JsonObject {
	if (nodeId === null) return {};
	const state = store.getStateSnapshot(nodeId).state;
	const mvu = state.mvu;
	return isJsonObject(mvu) ? mvu : {};
}

function groupByParent(
	nodes: readonly TimelineNode[],
): Map<string | null, TimelineNode[]> {
	const groups = new Map<string | null, TimelineNode[]>();
	for (const node of nodes) {
		const group = groups.get(node.parentId);
		if (group === undefined) {
			groups.set(node.parentId, [node]);
		} else {
			group.push(node);
		}
	}
	return groups;
}

const SWIPE_NODE_ID = /:m\d+:s(\d+)$/;

/** 旧库先写选中项。按同一条导入消息的原下标还原，之后的原生回复保持相对顺序。 */
function sortSiblings(
	siblings: readonly TimelineNode[],
): readonly TimelineNode[] {
	if (siblings.length < 2) return siblings;
	const imported = new Map<number, TimelineNode>();
	const native: TimelineNode[] = [];
	let group: string | undefined;
	for (const sibling of siblings) {
		const match = SWIPE_NODE_ID.exec(sibling.id);
		if (!match) {
			native.push(sibling);
			continue;
		}
		const key = sibling.id.slice(0, -match[1].length);
		const index = Number(match[1]);
		group ??= key;
		// 来源不唯一时无法比较不同消息的下标，保留原有次序。
		if (key !== group || !Number.isSafeInteger(index) || imported.has(index))
			return siblings;
		imported.set(index, sibling);
	}
	if (imported.size === 0) return siblings;
	const ordered = [...imported.entries()].sort(
		([left], [right]) => left - right,
	);
	return [...ordered.map(([, sibling]) => sibling), ...native];
}

interface StoredChatHeader {
	readonly characterName: string | null;
	readonly userName: string | null;
	readonly chatMetadata: JsonValue | undefined;
	readonly raw: JsonObject | null;
	readonly authorNoteImported: boolean;
}

function readStoredChatHeader(
	store: StoryStore,
	storyId: string,
): StoredChatHeader | null {
	const value = store.getStoryValue(storyId, ST_CHAT_HEADER_KV_KEY);
	if (!isJsonObject(value)) return null;
	return {
		characterName:
			typeof value.characterName === "string" ? value.characterName : null,
		userName: typeof value.userName === "string" ? value.userName : null,
		chatMetadata: value.chatMetadata,
		raw: isJsonObject(value.raw) ? value.raw : null,
		authorNoteImported: value.authorNoteImported === true,
	};
}

function authorNoteMatchesBase(
	base: JsonValue | undefined,
	entry: WritingEntry,
): boolean {
	if (!entry.enabled || !isJsonObject(base)) return false;
	let existing: ReturnType<typeof readStAuthorNote>;
	try {
		existing = readStAuthorNote(base);
	} catch {
		return false;
	}
	if (existing === null) return false;
	const placementMatches =
		entry.placement === "before-history"
			? existing.placement !== "in-chat"
			: existing.placement === "in-chat";
	if (!placementMatches) return false;
	const expectedDepth =
		entry.placement === "after-history"
			? 0
			: entry.placement === "in-history"
				? entry.depth
				: existing.depth;
	return (
		existing.text === entry.content &&
		existing.role === entry.role &&
		existing.depth === expectedDepth
	);
}

function mergeAuthorNoteIntoMetadata(
	store: StoryStore,
	storyId: string,
	base: JsonValue | undefined,
	authorNoteImported: boolean,
): JsonValue | undefined {
	const entry = readWritingEntries(store, storyId).find(
		(item) => item.id === ST_AUTHOR_NOTE_ENTRY_ID,
	);
	if (entry === undefined) {
		if (authorNoteImported && isJsonObject(base)) {
			return { ...base, note_prompt: "" };
		}
		return base;
	}
	const baseObj: JsonObject = isJsonObject(base) ? base : {};
	if (!entry.enabled) {
		return { ...baseObj, note_prompt: "" };
	}
	if (authorNoteMatchesBase(base, entry)) {
		return base;
	}
	const position = entry.placement === "before-history" ? 2 : 1;
	const depth =
		entry.placement === "after-history"
			? 0
			: entry.placement === "in-history"
				? entry.depth
				: typeof baseObj.note_depth === "number"
					? baseObj.note_depth
					: 4;
	const role = entry.role === "user" ? 1 : entry.role === "assistant" ? 2 : 0;
	return {
		...baseObj,
		note_prompt: entry.content,
		note_position: position,
		note_depth: depth,
		note_role: role,
	};
}
