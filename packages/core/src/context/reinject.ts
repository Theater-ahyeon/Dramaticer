import { randomUUID } from "node:crypto";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import type { StoryKvRevisionStore } from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";

/** `story_kv` 键名：一次性上下文再注入队列（下一回合成功提交后原子清空）。 */
export const CONTEXT_REINJECT_KV_KEY = "context.reinject_once";

export interface ContextReinjectEntry {
	readonly id: string;
	readonly label: string;
	readonly segmentId?: string;
	readonly content?: string;
	readonly source?: string;
	readonly zone: "hotSuffix";
	readonly createdAt: string;
}

export interface EnqueueContextReinjectInput {
	readonly id?: string;
	readonly label?: string;
	readonly segmentId?: string;
	readonly content?: string;
	readonly source?: string;
	readonly createdAt?: string;
}

function toJsonValue(entries: readonly ContextReinjectEntry[]): JsonValue {
	return entries.map(
		(entry): JsonObject => ({
			id: entry.id,
			label: entry.label,
			...(entry.segmentId === undefined ? {} : { segmentId: entry.segmentId }),
			...(entry.content === undefined ? {} : { content: entry.content }),
			...(entry.source === undefined ? {} : { source: entry.source }),
			zone: entry.zone,
			createdAt: entry.createdAt,
		}),
	);
}

function parseEntry(raw: unknown): ContextReinjectEntry | null {
	if (!isJsonObject(raw)) return null;
	if (typeof raw.id !== "string" || raw.id.trim().length === 0) return null;
	if (typeof raw.label !== "string" || raw.label.trim().length === 0)
		return null;
	const segmentId =
		typeof raw.segmentId === "string" && raw.segmentId.trim().length > 0
			? raw.segmentId.trim()
			: undefined;
	const content =
		typeof raw.content === "string" && raw.content.trim().length > 0
			? raw.content
			: undefined;
	const source =
		typeof raw.source === "string" && raw.source.trim().length > 0
			? raw.source.trim()
			: undefined;
	if (segmentId === undefined && content === undefined) return null;
	return {
		id: raw.id.trim(),
		label: raw.label.trim(),
		...(segmentId === undefined ? {} : { segmentId }),
		...(content === undefined ? {} : { content }),
		...(source === undefined ? {} : { source }),
		zone: "hotSuffix",
		createdAt:
			typeof raw.createdAt === "string" && raw.createdAt.length > 0
				? raw.createdAt
				: new Date(0).toISOString(),
	};
}

/** 读取故事下等待下一回合带入的一次性再注入队列。 */
export function readQueuedContextReinjects(
	store: StoryStore,
	storyId: string,
): ContextReinjectEntry[] {
	const stored = store.getStoryValue(storyId, CONTEXT_REINJECT_KV_KEY);
	if (!Array.isArray(stored)) return [];
	const out: ContextReinjectEntry[] = [];
	for (const item of stored) {
		const parsed = parseEntry(item);
		if (parsed !== null) out.push(parsed);
	}
	return out;
}

/** 写入或更新一条一次性再注入条目；目标只允许进入热后缀或提升分段优先级。 */
export function enqueueContextReinject(
	store: StoryStore,
	storyId: string,
	input: EnqueueContextReinjectInput,
): ContextReinjectEntry[] {
	const segmentId =
		typeof input.segmentId === "string" && input.segmentId.trim().length > 0
			? input.segmentId.trim()
			: undefined;
	const content =
		typeof input.content === "string" && input.content.trim().length > 0
			? input.content.trim()
			: undefined;
	if (segmentId === undefined && content === undefined) {
		throw new Error("再注入条目至少需要指定分段 id 或文本内容");
	}
	const rawLabel = typeof input.label === "string" ? input.label.trim() : "";
	const label = rawLabel.length > 0 ? rawLabel : (segmentId ?? "补充上下文");
	const source =
		typeof input.source === "string" && input.source.trim().length > 0
			? input.source.trim()
			: undefined;
	const id =
		typeof input.id === "string" && input.id.trim().length > 0
			? input.id.trim()
			: segmentId !== undefined
				? `seg:${segmentId}`
				: `reinject:${randomUUID()}`;
	const entry: ContextReinjectEntry = {
		id,
		label,
		...(segmentId === undefined ? {} : { segmentId }),
		...(content === undefined ? {} : { content }),
		...(source === undefined ? {} : { source }),
		zone: "hotSuffix",
		createdAt: input.createdAt ?? new Date().toISOString(),
	};
	const existing = readQueuedContextReinjects(store, storyId).filter(
		(item) =>
			item.id !== entry.id &&
			!(segmentId !== undefined && item.segmentId === segmentId),
	);
	const next = [...existing, entry];
	store.setStoryValue(storyId, CONTEXT_REINJECT_KV_KEY, toJsonValue(next));
	return next;
}

/** 按条目 id 删除单条，或省略 id 清空整条一次性再注入队列。 */
export function removeContextReinject(
	store: StoryStore,
	storyId: string,
	id?: string,
): ContextReinjectEntry[] {
	if (id === undefined || id.trim().length === 0) {
		store.setStoryValue(storyId, CONTEXT_REINJECT_KV_KEY, null);
		return [];
	}
	const target = id.trim();
	const next = readQueuedContextReinjects(store, storyId).filter(
		(item) => item.id !== target,
	);
	store.setStoryValue(
		storyId,
		CONTEXT_REINJECT_KV_KEY,
		next.length === 0 ? null : toJsonValue(next),
	);
	return next;
}

/** 在回合提交事务内原子清空一次性再注入队列。 */
export function clearQueuedContextReinjects(
	store: Pick<StoryKvRevisionStore, "setStoryValue">,
	storyId: string,
): void {
	store.setStoryValue(storyId, CONTEXT_REINJECT_KV_KEY, null);
}
