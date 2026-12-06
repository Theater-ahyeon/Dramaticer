/** 按故事持久化楼层书签，以及派生正文清洗（不改原文，遵循 I4/I8）。 */

export interface FloorBookmark {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly excerpt: string;
	readonly note: string;
	readonly createdAt: number;
}

const BOOKMARK_PREFIX = "dramaticer.bookmarks.";
const MAX_BOOKMARKS_PER_STORY = 100;

const META_BLOCK_RE =
	/<(UpdateVariable|JSONPatch|analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|options|选择|[\w-]*planning[\w~-]*)[^>]*>[\s\S]*?<\/\1>|<StatusPlaceHolderImpl\s*\/?>/gi;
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
	return cleaned.length > 0 ? cleaned : raw.trim();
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
	} catch {
		// 隐私模式静默忽略。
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

/** 解析跳楼输入：支持 `#12`、`12`、`第12楼`、`第 12 楼`。 */
export function parseFloorJumpQuery(query: string): number | null {
	const trimmed = query.trim();
	const match = /^(?:#\s*(\d+)|第\s*(\d+)\s*楼?|(\d+))$/.exec(trimmed);
	if (match === null) return null;
	const num = Number(match[1] ?? match[2] ?? match[3]);
	return Number.isInteger(num) && num > 0 ? num : null;
}
