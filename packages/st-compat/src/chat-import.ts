import {
	type ImportAuditWarning,
	type JsonObject,
	type NewStateDiff,
	type NodeTurnKind,
	type Story,
	type StoryStore,
	type TimelineRole,
	type WritingEntry,
	isJsonObject,
	mergeImportAuditWarnings,
	mvuLedgerPath,
	readWritingEntries,
	writeWritingEntries,
} from "@dramaticer/core";
import type {
	StChatDocument,
	StChatEntry,
	StChatHeader,
	StChatMessage,
} from "./chat-jsonl.js";
import { parseChatJsonlFile } from "./chat-jsonl.js";
import { currentSwipeIndex, messageNodeId, swipeNodeId } from "./node-id.js";
import { readStAuthorNote } from "./st-content/author-note.js";
import type { SnapshotDiff } from "./state-diff.js";
import { diffSnapshots, readSnapshot } from "./state-diff.js";

/** `story_kv` 中由 `st-compat` 拥有的聊天头元数据键，绝不进入 `core`。 */
export const ST_CHAT_HEADER_KV_KEY = "compat.st.chat_header";

/** 导入聊天记录的 `note_prompt` 映射成通用写作条目时使用的固定 id。 */
export const ST_AUTHOR_NOTE_ENTRY_ID = "st:author-note";

/** 在 ST 消息 `extra` 字段中记录可逆 Dramaticer OOC 元信息的键名。 */
export const ST_DRAMATICER_EXTRA_KEY = "dramaticer";

export function restoredSelectionWarning(count: number): ImportAuditWarning {
	return {
		code: "st-chat-selection-restored",
		severity: "info",
		title: "已按正文恢复候选位置",
		message: `${count} 条消息的候选编号越界。已根据唯一匹配的正文恢复选中位置，保留各候选原有的变量。`,
	};
}

export interface ImportChatOptions {
	readonly storyId: string;
	/** 缺省时使用头部的 character_name，再缺省时使用 storyId。 */
	readonly title?: string;
	/** 楼层 id 的前缀，默认等于 storyId。 */
	readonly idPrefix?: string;
	/** 写入 StateDiff.source 的值，默认 `"import"`。 */
	readonly source?: string;
}

export interface ChatImportResult {
	readonly story: Story;
	/** 主路径（当前 swipe）上的楼层 id，顺序从根楼层开始。 */
	readonly mainPathNodeIds: readonly string[];
	/** 写入的楼层节点总数，包含其他 swipe 形成的兄弟节点。 */
	readonly nodeCount: number;
	readonly stateDiffCount: number;
	readonly authorNoteImported: boolean;
	/**
	 * 导入的原始记录，包含 store 不保存的头部元数据、未知字段、swipe_info 与原始
	 * send_date；导出时传回去可以原样补回这些字段。
	 */
	readonly document: StChatDocument;
}

/**
 * 把 ST 聊天记录写入 StoryStore。
 *
 * 当前 swipe 依次连成主路径；同一条消息的其他 swipe 作为父节点相同的兄弟节点，
 * 插入顺序与 swipe 下标一致。每条楼层都携带相对父楼层的 MVU 变量快照 diff：
 * null 快照表示这一层没有更新，数组整体替换，对象逐键递归。
 */
export async function importChatToStore(
	store: StoryStore,
	entries: AsyncIterable<StChatEntry> | Iterable<StChatEntry>,
	options: ImportChatOptions,
): Promise<ChatImportResult> {
	const storyId = requireNonEmpty(options.storyId, "故事 id");
	const source = requireNonEmpty(options.source ?? "import", "diff 来源");
	const idPrefix = requireNonEmpty(options.idPrefix ?? storyId, "楼层 id 前缀");
	if (options.title !== undefined) {
		requireNonEmpty(options.title, "故事标题");
	}

	const bufferedEntries: StChatEntry[] = [];
	for await (const entry of entries) {
		bufferedEntries.push(entry);
	}

	return store.uow.run(({ stories, nodes, ledgerDiffs }): ChatImportResult => {
		let story: Story | null = null;
		let header: StChatHeader | null = null;
		const sourceMessages: StChatMessage[] = [];
		let parentId: string | null = null;
		let currentVariables: JsonObject | null = null;
		const mainPathNodeIds: string[] = [];
		let nodeCount = 0;
		let restoredCount = 0;
		let stateDiffCount = 0;
		let authorNoteImported = false;

		for (const entry of bufferedEntries) {
			if (entry.kind === "header") {
				if (story) {
					throw new Error("聊天记录里出现了第二个头部");
				}
				header = entry.header;
				story = stories.createStory({
					id: storyId,
					title: options.title ?? entry.header.characterName ?? storyId,
				});
				const note = readStAuthorNote(entry.header.chatMetadata);
				if (note !== null) {
					const noteEntry: WritingEntry = {
						id: ST_AUTHOR_NOTE_ENTRY_ID,
						name: "作者注释",
						content: note.text,
						role: note.role,
						placement:
							note.placement === "in-chat"
								? note.depth === 0
									? "after-history"
									: "in-history"
								: "before-history",
						depth: note.placement === "in-chat" ? note.depth : 0,
						order: 0,
						enabled: true,
						scope: "turn",
					};
					const existing = readWritingEntries(stories, storyId).filter(
						(item) => item.id !== ST_AUTHOR_NOTE_ENTRY_ID,
					);
					writeWritingEntries(stories, storyId, [noteEntry, ...existing]);
					authorNoteImported = true;
				}
				stories.setStoryValue(storyId, ST_CHAT_HEADER_KV_KEY, {
					characterName: header.characterName,
					userName: header.userName,
					chatMetadata: header.chatMetadata,
					raw: header.raw,
					authorNoteImported,
				});
				continue;
			}
			if (!story) {
				throw new Error("聊天记录缺少头部");
			}
			const message = entry.message;
			if (message.restoredSelection) restoredCount += 1;
			sourceMessages.push(message);
			const oocMeta = readDramaticerOocMeta(message.raw);
			const role =
				oocMeta?.turnKind === "director_cue" ? "user" : roleOf(message);
			const createdAt = createdAtFromSendDate(message.sendDate);
			const mainNodeId = messageNodeId(idPrefix, message);
			const currentSwipe = currentSwipeIndex(message);
			const diffs: NewStateDiff[] = [];
			let mainVariables: JsonObject | null = null;

			// 故事包换库会重新分配节点 ID，但保留兄弟的插入次序。
			// 按候选顺序落楼，选中的正文可能已被编辑，仍以 mes 为准。
			const count = Math.max(1, message.swipes.length);
			for (let index = 0; index < count; index += 1) {
				const selected = index === currentSwipe;
				const candidate = selected ? message : message.swipes[index];
				const nodeId = swipeNodeId(idPrefix, message.index, index);
				nodes.appendNode({
					id: nodeId,
					storyId,
					parentId,
					role,
					raw: candidate.text,
					createdAt,
				});
				if (selected && oocMeta !== null) {
					nodes.saveNodeMetadata({
						nodeId,
						storyId,
						turnKind: oocMeta.turnKind,
						...(oocMeta.oocDirective === null
							? {}
							: { oocDirective: oocMeta.oocDirective }),
						...(createdAt === undefined ? {} : { createdAt }),
					});
				}
				nodeCount += 1;
				const variables = readSnapshot(
					candidate.variables,
					selected
						? `第 ${message.index} 条消息`
						: `第 ${message.index} 条消息的第 ${index} 个 swipe`,
				);
				if (selected) mainVariables = variables;
				diffs.push(
					...toStateDiffs(
						diffSnapshots(currentVariables, variables),
						storyId,
						nodeId,
						source,
					),
				);
			}

			stateDiffCount += ledgerDiffs.appendStateDiffs(diffs).length;
			mainPathNodeIds.push(mainNodeId);
			parentId = mainNodeId;
			if (mainVariables !== null) {
				currentVariables = mainVariables;
			}
		}

		if (!story || !header) {
			throw new Error("聊天记录为空：缺少头部");
		}
		if (restoredCount > 0) {
			mergeImportAuditWarnings(stories, storyId, [
				restoredSelectionWarning(restoredCount),
			]);
		}
		// 最后写入的候选未必被选中，head 要回到主路径末端。
		const lastMainNodeId = mainPathNodeIds[mainPathNodeIds.length - 1];
		if (lastMainNodeId !== undefined) {
			nodes.setHead(story.id, lastMainNodeId);
		}
		return {
			story,
			mainPathNodeIds,
			nodeCount,
			stateDiffCount,
			authorNoteImported,
			document: { header, messages: sourceMessages },
		};
	});
}

/** 从文件逐行流式解析 JSONL 条目，并在进入同步 UoW 事务前先收集条目，避免事务跨异步 I/O 持有写锁。 */
export async function importChatFileToStore(
	store: StoryStore,
	path: string,
	options: ImportChatOptions,
): Promise<ChatImportResult> {
	return importChatToStore(
		store,
		parseChatJsonlFile(path, { restoreSelection: true }),
		options,
	);
}

function requireNonEmpty(value: string, label: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value;
}

function roleOf(message: StChatMessage): TimelineRole {
	if (message.isSystem) return "system";
	if (message.isUser) return "user";
	return "assistant";
}

function readDramaticerOocMeta(raw: JsonObject): {
	readonly turnKind: NodeTurnKind;
	readonly oocDirective: string | null;
} | null {
	const extra = raw.extra;
	if (!isJsonObject(extra)) return null;
	const marker = extra[ST_DRAMATICER_EXTRA_KEY];
	if (!isJsonObject(marker)) return null;
	const turnKind: NodeTurnKind =
		marker.turnKind === "director_cue" ? "director_cue" : "normal";
	const rawDirective = marker.oocDirective;
	const oocDirective =
		typeof rawDirective === "string" && rawDirective.trim().length > 0
			? rawDirective
			: null;
	if (turnKind === "normal" && oocDirective === null) return null;
	return { turnKind, oocDirective };
}

function createdAtFromSendDate(
	sendDate: string | number | null,
): string | undefined {
	if (sendDate === null) return undefined;
	if (typeof sendDate === "number") {
		const date = new Date(sendDate * 1000);
		return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
	}
	const parsed = Date.parse(sendDate);
	return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function toStateDiffs(
	diffs: readonly SnapshotDiff[],
	storyId: string,
	nodeId: string,
	source: string,
): NewStateDiff[] {
	return diffs.map((diff) =>
		diff.op === "set"
			? {
					storyId,
					nodeId,
					path: mvuLedgerPath(diff.path),
					op: "set",
					value: diff.value,
					source,
				}
			: {
					storyId,
					nodeId,
					path: mvuLedgerPath(diff.path),
					op: "delete",
					source,
				},
	);
}
