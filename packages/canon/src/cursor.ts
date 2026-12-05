import type {
	SceneObservationStore,
	SqliteExtensionPort,
	StoryReplayStagingBuffer,
	TimelineNode,
} from "@dramaticer/core";
import { canonStore } from "./canon-store.js";
import type { SaveCanonCursorInput } from "./repo-mappers.js";
import { sortCanonTimelineEvents } from "./start.js";
import type {
	CanonCursorRecord,
	CanonEventRecord,
	CanonStoryBindingRecord,
	CanonWindowMode,
} from "./types.js";

export const CANON_REPLAY_CURSOR_NAMESPACE = "canon:cursors";

export interface ResolvedCanonCursor {
	readonly binding: CanonStoryBindingRecord;
	readonly timeline: readonly CanonEventRecord[];
	/** 楼层上的真实游标；从开局事件回退时为 null。 */
	readonly cursor: CanonCursorRecord | null;
	readonly event: CanonEventRecord;
	readonly index: number;
	/** 1-based 事件序号。 */
	readonly eventOrdinal: number;
	readonly chapterOrdinal: number;
}

export interface CanonCursorReadStore {
	readonly extensionDb: SqliteExtensionPort;
	getHead(storyId: string): TimelineNode | null;
	getPathToNode(nodeId: string): readonly TimelineNode[];
}

export type CanonCursorWriteStore = CanonCursorReadStore &
	SceneObservationStore;

/** 主时间线；插叙不进游标。 */
export function readCanonTimeline(
	store: { readonly extensionDb: SqliteExtensionPort },
	bookId: string,
): readonly CanonEventRecord[] {
	return sortCanonTimelineEvents(canonStore(store).listCanonEvents(bookId));
}

function readCursorForNode(
	store: { readonly extensionDb: SqliteExtensionPort },
	storyId: string,
	nodeId: string,
	staging?: StoryReplayStagingBuffer,
): CanonCursorRecord | null {
	const staged = staging?.get<SaveCanonCursorInput>(
		CANON_REPLAY_CURSOR_NAMESPACE,
		nodeId,
	);
	if (staged !== undefined && staged.storyId === storyId) {
		return {
			storyId: staged.storyId,
			nodeId: staged.nodeId,
			eventId: staged.eventId,
			eventOrdinal: staged.eventOrdinal,
			chapterOrdinal: staged.chapterOrdinal,
			fromHere: staged.fromHere === true,
			createdAt: staged.createdAt ?? new Date().toISOString(),
		};
	}
	return canonStore(store).getCanonCursor(storyId, nodeId);
}

function writeCursorRecord(
	store: { readonly extensionDb: SqliteExtensionPort },
	input: SaveCanonCursorInput,
	staging?: StoryReplayStagingBuffer,
): CanonCursorRecord {
	if (staging !== undefined) {
		const record: SaveCanonCursorInput = {
			...input,
			createdAt: input.createdAt ?? new Date().toISOString(),
		};
		staging.set(CANON_REPLAY_CURSOR_NAMESPACE, input.nodeId, record);
		return {
			storyId: record.storyId,
			nodeId: record.nodeId,
			eventId: record.eventId,
			eventOrdinal: record.eventOrdinal,
			chapterOrdinal: record.chapterOrdinal,
			fromHere: record.fromHere === true,
			createdAt: record.createdAt ?? new Date().toISOString(),
		};
	}
	return canonStore(store).saveCanonCursor(input);
}

/** 沿当前节点到根的路径取最近一条游标；找不到时回退到开局事件。 */
export function resolveCanonCursor(
	store: CanonCursorReadStore,
	storyId: string,
	nodeId: string | null,
	staging?: StoryReplayStagingBuffer,
): ResolvedCanonCursor | null {
	const db = canonStore(store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) return null;
	const timeline = readCanonTimeline(store, binding.bookId);
	const head = nodeId ?? store.getHead(storyId)?.id ?? null;
	const path = head === null ? [] : store.getPathToNode(head);
	let cursor: CanonCursorRecord | null = null;
	for (let index = path.length - 1; index >= 0; index -= 1) {
		const node = path[index];
		if (node === undefined) continue;
		const found = readCursorForNode(store, storyId, node.id, staging);
		if (found !== null) {
			cursor = found;
			break;
		}
	}
	const fallbackIndex = timeline.findIndex(
		(event) => event.id === binding.startEventId,
	);
	if (cursor === null) {
		const event = timeline[fallbackIndex];
		if (event === undefined) return null;
		return {
			binding,
			timeline,
			cursor: null,
			event,
			index: fallbackIndex,
			eventOrdinal: fallbackIndex + 1,
			chapterOrdinal: event.chapterOrdinal,
		};
	}
	let index = cursor.eventOrdinal - 1;
	if (timeline[index]?.id !== cursor.eventId) {
		index = timeline.findIndex((event) => event.id === cursor.eventId);
	}
	if (index < 0) index = Math.min(cursor.eventOrdinal - 1, timeline.length - 1);
	const event = timeline[index];
	if (event === undefined) return null;
	return {
		binding,
		timeline,
		cursor,
		event,
		index,
		eventOrdinal: index + 1,
		chapterOrdinal: event.chapterOrdinal,
	};
}

/** 当前事件加上后续 `count` 件；窗口永远只从主时间线的当前位置往后取。 */
export function readCanonWindowEvents(
	resolved: ResolvedCanonCursor,
	count: number,
): readonly CanonEventRecord[] {
	if (!Number.isInteger(count) || count < 0) {
		throw new Error("原著窗口的件数必须是非负整数");
	}
	return resolved.timeline.slice(resolved.index, resolved.index + count);
}

function eventAt(timeline: readonly CanonEventRecord[], eventId: number) {
	const index = timeline.findIndex((event) => event.id === eventId);
	const event = timeline[index];
	if (index < 0 || event === undefined) {
		throw new Error(`原著事件不在主时间线上：${eventId}`);
	}
	return { index, event };
}

/** 在某楼层写入指向指定事件的游标；`fromHere` 表示这一件还没演过。 */
export function writeCanonCursorAtEvent(
	store: CanonCursorReadStore,
	storyId: string,
	nodeId: string,
	eventId: number,
	fromHere = false,
	staging?: StoryReplayStagingBuffer,
): CanonCursorRecord {
	const binding = canonStore(store).getStoryCanonBinding(storyId);
	if (binding === null) {
		throw new Error(`故事 ${storyId} 还没有绑定原著`);
	}
	const { index, event } = eventAt(
		readCanonTimeline(store, binding.bookId),
		eventId,
	);
	return writeCursorRecord(
		store,
		{
			storyId,
			nodeId,
			eventId: event.id,
			eventOrdinal: index + 1,
			chapterOrdinal: event.chapterOrdinal,
			fromHere,
		},
		staging,
	);
}

/** 「从这里开始」：把当前 head 的游标拖到任意主时间线事件，随分支隔离。 */
export function startCanonFromHere(
	store: CanonCursorReadStore,
	storyId: string,
	eventId: number,
	nodeId?: string,
): CanonCursorRecord {
	const db = canonStore(store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) {
		throw new Error(`故事 ${storyId} 还没有绑定原著`);
	}
	const target = nodeId ?? store.getHead(storyId)?.id;
	if (target === undefined || target === null) {
		throw new Error("故事还没有楼层，不能从这里开始");
	}
	const cursor = writeCanonCursorAtEvent(store, storyId, target, eventId, true);
	db.updateStoryCanonSettings(storyId, { pendingAdvance: 0 });
	return cursor;
}

/**
 * 局面更新判断这一楼演完了当前事件后推进到下一件；已经到末尾时停在最后一件。
 * 返回新游标；没有下一件时返回 null。
 */
export function advanceCanonCursor(
	store: CanonCursorReadStore,
	storyId: string,
	nodeId: string,
	count = 1,
	staging?: StoryReplayStagingBuffer,
): CanonCursorRecord | null {
	if (!Number.isInteger(count) || count < 1) {
		throw new Error("推进的原著件数必须是正整数");
	}
	const resolved = resolveCanonCursor(store, storyId, nodeId, staging);
	if (resolved === null) return null;
	const next = resolved.timeline[resolved.index + count];
	if (next === undefined) return null;
	return writeCanonCursorAtEvent(
		store,
		storyId,
		nodeId,
		next.id,
		false,
		staging,
	);
}

/** 原地写回当前事件：玩家偏离或没演完时游标不动。 */
export function holdCanonCursor(
	store: { readonly extensionDb: SqliteExtensionPort },
	storyId: string,
	nodeId: string,
	resolved: ResolvedCanonCursor,
	fromHere: boolean,
	staging?: StoryReplayStagingBuffer,
): CanonCursorRecord {
	return writeCursorRecord(
		store,
		{
			storyId,
			nodeId,
			eventId: resolved.event.id,
			eventOrdinal: resolved.eventOrdinal,
			chapterOrdinal: resolved.event.chapterOrdinal,
			fromHere,
		},
		staging,
	);
}

export function setCanonPendingAdvance(
	store: { readonly extensionDb: SqliteExtensionPort },
	storyId: string,
	count: number,
): CanonStoryBindingRecord {
	return canonStore(store).updateStoryCanonSettings(storyId, {
		pendingAdvance: count,
	});
}

export function setCanonWindowMode(
	store: { readonly extensionDb: SqliteExtensionPort },
	storyId: string,
	mode: CanonWindowMode,
): CanonStoryBindingRecord {
	return canonStore(store).updateStoryCanonSettings(storyId, {
		windowMode: mode,
	});
}

export function setCanonAllowFullBookSpoilers(
	store: { readonly extensionDb: SqliteExtensionPort },
	storyId: string,
	allow: boolean,
): CanonStoryBindingRecord {
	return canonStore(store).updateStoryCanonSettings(storyId, {
		allowFullBookSpoilers: allow,
	});
}
