import type { StoryCheckpointView } from "@dramaticer/protocol";
import { reportRuntimeDiagnostic } from "./runtime-diagnostics";

/** 按故事持久化楼层书签、统一节点标记，以及派生正文清洗（不改原文，遵循 I4/I8）。 */

export interface FloorBookmark {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly excerpt: string;
	readonly note: string;
	readonly createdAt: number;
}

const BOOKMARK_PREFIX = "dramaticer.bookmarks.";
const MAX_BOOKMARKS_PER_STORY = 100;

export const META_BLOCK_RE =
	/<(UpdateVariable|JSONPatch)\s*>[\s\S]*?(?:<\/\1\s*>|$)|<(analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|options|选择|[\w-]*planning[\w~-]*)[^>]*>[\s\S]*?<\/\2>|<StatusPlaceHolderImpl\s*\/?>/gi;
const LONE_META_TAG_RE =
	/^\s*<\/?(?:UpdateVariable|JSONPatch|analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|StatusPlaceHolderImpl|options|选择|[\w-]*planning[\w~-]*)\s*\/?>\s*$/gim;

/** 从楼层原文派生纯净可读正文，用于复制纯正文、楼层检索与书签摘录。 */
export function extractCleanProse(raw: string): string {
	const cleaned = raw
		.replace(META_BLOCK_RE, "")
		.replace(LONE_META_TAG_RE, "")
		.replace(/\r\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return cleaned;
}

export function buildBookmarkExcerpt(raw: string, maxLen = 72): string {
	const singleLine = extractCleanProse(raw).replace(/\s+/g, " ").trim();
	if (singleLine.length <= maxLen) return singleLine;
	return `${singleLine.slice(0, maxLen).trimEnd()}…`;
}

export function loadBookmarks(storyId: string): FloorBookmark[] {
	if (!storyId) return [];
	try {
		const raw = localStorage.getItem(`${BOOKMARK_PREFIX}${storyId}`);
		if (!raw) return [];
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return [];
		return list
			.filter(
				(item): item is FloorBookmark =>
					typeof item === "object" &&
					item !== null &&
					typeof (item as FloorBookmark).nodeId === "string" &&
					typeof (item as FloorBookmark).excerpt === "string",
			)
			.map((item) => ({
				nodeId: item.nodeId,
				floorNo: typeof item.floorNo === "number" ? item.floorNo : null,
				excerpt: item.excerpt,
				note: typeof item.note === "string" ? item.note : "",
				createdAt:
					typeof item.createdAt === "number" ? item.createdAt : Date.now(),
			}));
	} catch {
		return [];
	}
}

function persistBookmarks(
	storyId: string,
	list: readonly FloorBookmark[],
): FloorBookmark[] {
	const trimmed = list.slice(0, MAX_BOOKMARKS_PER_STORY);
	try {
		if (trimmed.length === 0) {
			localStorage.removeItem(`${BOOKMARK_PREFIX}${storyId}`);
		} else {
			localStorage.setItem(
				`${BOOKMARK_PREFIX}${storyId}`,
				JSON.stringify(trimmed),
			);
		}
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "bookmarks.trim.write",
			fallback: "仅返回裁剪后的内存书签",
			error,
		});
	}
	return [...trimmed];
}

export function toggleBookmark(
	storyId: string,
	input: {
		readonly nodeId: string;
		readonly floorNo: number | null;
		readonly raw: string;
	},
): { readonly added: boolean; readonly bookmarks: FloorBookmark[] } {
	const current = loadBookmarks(storyId);
	const exists = current.some((item) => item.nodeId === input.nodeId);
	if (exists) {
		const next = current.filter((item) => item.nodeId !== input.nodeId);
		return { added: false, bookmarks: persistBookmarks(storyId, next) };
	}
	const entry: FloorBookmark = {
		nodeId: input.nodeId,
		floorNo: input.floorNo,
		excerpt: buildBookmarkExcerpt(input.raw),
		note: "",
		createdAt: Date.now(),
	};
	return {
		added: true,
		bookmarks: persistBookmarks(storyId, [entry, ...current]),
	};
}

export function updateBookmarkNote(
	storyId: string,
	nodeId: string,
	note: string,
): FloorBookmark[] {
	const current = loadBookmarks(storyId);
	const next = current.map((item) =>
		item.nodeId === nodeId ? { ...item, note: note.trim().slice(0, 80) } : item,
	);
	return persistBookmarks(storyId, next);
}

export function removeBookmark(
	storyId: string,
	nodeId: string,
): FloorBookmark[] {
	const current = loadBookmarks(storyId);
	return persistBookmarks(
		storyId,
		current.filter((item) => item.nodeId !== nodeId),
	);
}

/** 统一节点标记视图（合并服务端命名存档点与存量本地书签）。 */
export interface NodeMarker {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly label: string;
	readonly excerpt: string;
	readonly createdAt: number;
	readonly source: "checkpoint" | "bookmark";
}

const BOOKMARK_MIGRATED_PREFIX = "dramaticer.bookmarks.migrated.";

/** 将服务端命名存档点与存量本地书签合并去重为单一「节点标记」清单。 */
export function mergeNodeMarkers(input: {
	readonly bookmarks?: readonly FloorBookmark[];
	readonly checkpoints?: Readonly<Record<string, StoryCheckpointView>>;
	readonly nodes?: readonly { readonly id: string; readonly raw: string }[];
	readonly metaById?: ReadonlyMap<string, { readonly no: number }>;
}): NodeMarker[] {
	const byId = new Map<string, NodeMarker>();
	const nodeById = new Map((input.nodes ?? []).map((n) => [n.id, n] as const));
	const bmById = new Map(
		(input.bookmarks ?? []).map((b) => [b.nodeId, b] as const),
	);

	for (const [nodeId, cp] of Object.entries(input.checkpoints ?? {})) {
		const bm = bmById.get(nodeId);
		const node = nodeById.get(nodeId);
		const floorNo = input.metaById?.get(nodeId)?.no ?? bm?.floorNo ?? null;
		const excerpt =
			bm?.excerpt || (node !== undefined ? buildBookmarkExcerpt(node.raw) : "");
		const parsedTime = Date.parse(cp.createdAt);
		byId.set(nodeId, {
			nodeId,
			floorNo,
			label:
				cp.label.trim() || (floorNo !== null ? `第 ${floorNo} 楼` : "已标记"),
			excerpt,
			createdAt: Number.isFinite(parsedTime)
				? parsedTime
				: (bm?.createdAt ?? 0),
			source: "checkpoint",
		});
	}

	for (const bm of input.bookmarks ?? []) {
		if (byId.has(bm.nodeId)) continue;
		const floorNo = input.metaById?.get(bm.nodeId)?.no ?? bm.floorNo;
		byId.set(bm.nodeId, {
			nodeId: bm.nodeId,
			floorNo,
			label: bm.note.trim(),
			excerpt: bm.excerpt,
			createdAt: bm.createdAt,
			source: "bookmark",
		});
	}

	return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** 一次性无损将存量本地书签迁移为服务端节点标记（幂等；失败项留在本地等待重试）。 */
export async function migrateLegacyBookmarksToCheckpoints(
	storyId: string,
	checkpoints: Readonly<Record<string, StoryCheckpointView>>,
	upsertCheckpoint: (nodeId: string, label: string) => Promise<boolean>,
): Promise<{ readonly migrated: number; readonly remaining: FloorBookmark[] }> {
	if (!storyId) return { migrated: 0, remaining: [] };
	const legacy = loadBookmarks(storyId);
	if (legacy.length === 0) return { migrated: 0, remaining: [] };
	try {
		if (localStorage.getItem(`${BOOKMARK_MIGRATED_PREFIX}${storyId}`) === "1") {
			return { migrated: 0, remaining: legacy };
		}
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "bookmarks.legacy.read",
			fallback: "保留旧版书签等待后续迁移",
			error,
		});
	}
	let migrated = 0;
	const failed: FloorBookmark[] = [];
	for (const item of legacy) {
		if (checkpoints[item.nodeId] !== undefined) {
			migrated += 1;
			continue;
		}
		const fallback =
			item.floorNo !== null
				? `第 ${item.floorNo} 楼`
				: item.excerpt.slice(0, 16) || "已标记";
		const label = (item.note.trim() || fallback).slice(0, 60);
		try {
			const ok = await upsertCheckpoint(item.nodeId, label);
			if (ok) migrated += 1;
			else failed.push(item);
		} catch {
			failed.push(item);
		}
	}
	const remaining = persistBookmarks(storyId, failed);
	if (failed.length === 0) {
		try {
			localStorage.setItem(`${BOOKMARK_MIGRATED_PREFIX}${storyId}`, "1");
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "bookmarks.migration-marker.write",
				fallback: "下次继续迁移旧版书签",
				error,
			});
		}
	}
	return { migrated, remaining };
}

/** 生成关键词搜索命中片段摘录。 */
export function makeSearchSnippet(text: string, needle: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	const at = flat.toLowerCase().indexOf(needle.toLowerCase());
	if (at < 0) return flat.slice(0, 68);
	const start = Math.max(0, at - 20);
	const end = Math.min(flat.length, at + needle.length + 38);
	return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** 解析跳楼输入：支持 `#12`、`12`、`第12楼`、`第 12 楼`。 */
export function parseFloorJumpQuery(query: string): number | null {
	const trimmed = query.trim();
	const match = /^(?:#\s*(\d+)|第\s*(\d+)\s*楼?|(\d+))$/.exec(trimmed);
	if (match === null) return null;
	const num = Number(match[1] ?? match[2] ?? match[3]);
	return Number.isInteger(num) && num > 0 ? num : null;
}
