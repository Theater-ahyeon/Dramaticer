import {
	type Story,
	type StoryStore,
	countOpenPromises,
	isJsonObject,
	readStoryFloorRenderers,
	readStoryForkOrigin,
	readStorySandboxDomains,
} from "@dramaticer/core";
import type {
	StoryMetaView,
	StorySourceKind,
	StoryView,
} from "@dramaticer/protocol";
import { fieldError } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** 书架置顶与自定义标签在 `story_kv` 中的键名（零破坏性迁移，随故事包备份导出）。 */
export const STORY_LIBRARY_META_KV_KEY = "story.library_meta";

export const MAX_STORY_TAGS = 20;
export const MAX_STORY_TAG_LENGTH = 32;

const NON_PROSE_BLOCK_TAG =
	/^(?:style|script|thinking|think|reasoning|thought|analysis|scratchpad|reflection|progress|tucao|advice|status|options|state_update|plot_note|background|updatevariable|jsonpatch|状态栏|选项|选择|变量更新|思考|分析|[\w-]*planning[\w~-]*)$/i;

function plainExcerpt(raw: string, max: number): string {
	let text = raw.replace(/```[\s\S]*?```/g, "");
	for (let pass = 0; pass < 6; pass += 1) {
		const next = text.replace(
			/<([^\s/>]+)[^>]*>[\s\S]*?<\/\1>/g,
			(whole, tag: string) => (NON_PROSE_BLOCK_TAG.test(tag) ? "" : whole),
		);
		if (next === text) break;
		text = next;
	}
	text = text
		.replace(/<[^>]+>/g, " ")
		.replace(/[*_`#>~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function sanitizeStoryTags(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim().slice(0, MAX_STORY_TAG_LENGTH);
		if (trimmed.length === 0) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		tags.push(trimmed);
		if (tags.length >= MAX_STORY_TAGS) break;
	}
	return tags;
}

export function validateStoryTagsInput(raw: unknown): string[] {
	if (!Array.isArray(raw)) {
		throw fieldError("tags", "tags 必须是字符串数组");
	}
	const seen = new Set<string>();
	const tags: string[] = [];
	for (let index = 0; index < raw.length; index += 1) {
		const item: unknown = raw[index];
		if (typeof item !== "string") {
			throw fieldError(`tags[${index}]`, "标签必须是字符串");
		}
		const trimmed = item.trim();
		if (trimmed.length === 0) continue;
		if (trimmed.length > MAX_STORY_TAG_LENGTH) {
			throw fieldError(
				`tags[${index}]`,
				`单个标签不能超过 ${MAX_STORY_TAG_LENGTH} 个字符`,
			);
		}
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		tags.push(trimmed);
		if (tags.length > MAX_STORY_TAGS) {
			throw fieldError("tags", `每个故事最多设置 ${MAX_STORY_TAGS} 个标签`);
		}
	}
	return tags;
}

export interface StoredStoryLibraryMeta {
	readonly pinned: boolean;
	readonly tags: readonly string[];
	readonly hasStoredTags: boolean;
}

export function readStoryLibraryMeta(
	store: StoryStore,
	storyId: string,
): StoredStoryLibraryMeta {
	const raw = store.getStoryValue(storyId, STORY_LIBRARY_META_KV_KEY);
	if (!isJsonObject(raw)) {
		return { pinned: false, tags: [], hasStoredTags: false };
	}
	return {
		pinned: raw.pinned === true,
		tags: sanitizeStoryTags(raw.tags),
		hasStoredTags: Array.isArray(raw.tags),
	};
}

export function writeStoryLibraryMeta(
	store: StoryStore,
	storyId: string,
	patch: {
		readonly pinned?: boolean;
		readonly tags?: readonly string[];
	},
): StoryMetaView {
	const current = readStoryLibraryMeta(store, storyId);
	const pinned = patch.pinned !== undefined ? patch.pinned : current.pinned;
	const tags = patch.tags !== undefined ? [...patch.tags] : [...current.tags];
	store.setStoryValue(storyId, STORY_LIBRARY_META_KV_KEY, {
		pinned,
		tags,
	});
	return { storyId, pinned, tags };
}

/** 角色卡首次导入时将其自带 `tags` 写入书架标签（用户已自定义标签时不覆盖）。 */
export function seedStoryTagsFromCard(
	store: StoryStore,
	storyId: string,
	rawCard: unknown,
): void {
	if (!isJsonObject(rawCard)) return;
	const dataNode = isJsonObject(rawCard.data) ? rawCard.data : rawCard;
	const cardTags = sanitizeStoryTags(dataNode.tags);
	if (cardTags.length === 0) return;
	const existing = readStoryLibraryMeta(store, storyId);
	if (existing.hasStoredTags) return;
	writeStoryLibraryMeta(store, storyId, { tags: cardTags });
}

function tablePresent(store: StoryStore, name: string): boolean {
	const row = store.extensionDb
		.prepare(
			"SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
		)
		.get(name) as { readonly present: number } | undefined;
	return row !== undefined;
}

function collectIdSet(store: StoryStore, sql: string): Set<string> {
	const rows = store.extensionDb.prepare(sql).all() as {
		readonly id: string | null;
	}[];
	const set = new Set<string>();
	for (const row of rows) {
		if (typeof row.id === "string" && row.id.length > 0) {
			set.add(row.id);
		}
	}
	return set;
}

function resolveSourceSets(store: StoryStore): {
	readonly canonIds: ReadonlySet<string>;
	readonly worldsmithIds: ReadonlySet<string>;
	readonly cardIds: ReadonlySet<string>;
} {
	const canonIds = tablePresent(store, "story_canon")
		? collectIdSet(store, "SELECT DISTINCT story_id AS id FROM story_canon")
		: new Set<string>();
	const worldsmithIds = tablePresent(store, "worldsmith_sessions")
		? collectIdSet(
				store,
				"SELECT DISTINCT finalized_story_id AS id FROM worldsmith_sessions WHERE finalized_story_id IS NOT NULL",
			)
		: new Set<string>();
	const cardIds = new Set<string>();
	for (const id of collectIdSet(
		store,
		"SELECT DISTINCT story_id AS id FROM story_settings WHERE card_name IS NOT NULL AND length(trim(card_name)) > 0",
	)) {
		cardIds.add(id);
	}
	for (const id of collectIdSet(
		store,
		"SELECT DISTINCT story_id AS id FROM story_kv WHERE key = 'card'",
	)) {
		cardIds.add(id);
	}
	for (const id of collectIdSet(
		store,
		"SELECT DISTINCT story_id AS id FROM story_media WHERE slot = 'cover'",
	)) {
		cardIds.add(id);
	}
	return { canonIds, worldsmithIds, cardIds };
}

function resolveSourceKind(
	storyId: string,
	sets: ReturnType<typeof resolveSourceSets>,
): StorySourceKind {
	if (sets.canonIds.has(storyId)) return "canon";
	if (sets.worldsmithIds.has(storyId)) return "worldsmith";
	if (sets.cardIds.has(storyId)) return "card";
	return "blank";
}

function hasSqlRow(store: StoryStore, sql: string, storyId: string): boolean {
	return store.extensionDb.prepare(sql).get(storyId) !== undefined;
}

/** 解析单个故事的来源类型（与批量 `buildStoryListViews` 口径一致）。 */
export function resolveStorySourceKind(
	store: StoryStore,
	storyId: string,
): StorySourceKind {
	if (
		tablePresent(store, "story_canon") &&
		hasSqlRow(
			store,
			"SELECT 1 FROM story_canon WHERE story_id = ? LIMIT 1",
			storyId,
		)
	) {
		return "canon";
	}
	if (
		tablePresent(store, "worldsmith_sessions") &&
		hasSqlRow(
			store,
			"SELECT 1 FROM worldsmith_sessions WHERE finalized_story_id = ? LIMIT 1",
			storyId,
		)
	) {
		return "worldsmith";
	}
	const isCard =
		hasSqlRow(
			store,
			"SELECT 1 FROM story_settings WHERE story_id = ? AND card_name IS NOT NULL AND length(trim(card_name)) > 0 LIMIT 1",
			storyId,
		) ||
		hasSqlRow(
			store,
			"SELECT 1 FROM story_kv WHERE story_id = ? AND key = 'card' LIMIT 1",
			storyId,
		) ||
		hasSqlRow(
			store,
			"SELECT 1 FROM story_media WHERE story_id = ? AND slot = 'cover' LIMIT 1",
			storyId,
		);
	return isCard ? "card" : "blank";
}

/** 判断单个故事是否带有角色卡楼层前端 / 沙箱域扩展。 */
export function resolveStoryHasCardFrontend(
	options: Pick<ApiRouteOptions, "store" | "extensions">,
	storyId: string,
): boolean {
	const store = options.store;
	return (
		readStoryFloorRenderers(store, storyId).length > 0 ||
		options.extensions.floorRenderers.providers.some(
			(provider) => provider.listSummaries(store, storyId).length > 0,
		) ||
		readStorySandboxDomains(store, storyId).detected.length > 0
	);
}

/**
 * 单次批量构造书架列表视图：直接附带进度、剧情线、最新摘要、置顶、标签、来源、
 * 卡面前端标记与分叉父故事名，彻底消除书架 N+1 `/overview` 并发风暴。
 */
export function buildStoryListViews(
	options: ApiRouteOptions,
	stories: readonly Story[],
): StoryView[] {
	const store = options.store;
	const sourceSets = resolveSourceSets(store);
	return stories.map((story): StoryView => {
		const headState = store.getHeadState(story.id);
		const headNodeId = headState.headNodeId;
		let floors = 0;
		let chapter = 1;
		let lines = 0;
		let openPromises = 0;
		let recap = "";
		let updatedAt: string | null = null;
		if (headNodeId !== null) {
			const pathMeta = store.getPathMetaToNode(headNodeId);
			floors = pathMeta.length;
			chapter =
				store.listDirectorChapterReviewsAlongPath(headNodeId).length + 1;
			const states = store.readDirectorLineStates(headNodeId);
			openPromises = countOpenPromises(states);
			lines = states.length - openPromises;
			let lastAssistantId: string | null = null;
			for (let i = pathMeta.length - 1; i >= 0; i -= 1) {
				if (pathMeta[i]?.role === "assistant") {
					lastAssistantId = pathMeta[i]?.id ?? null;
					break;
				}
			}
			const recapNodeId = lastAssistantId ?? pathMeta.at(-1)?.id ?? null;
			const lastNode = recapNodeId === null ? null : store.getNode(recapNodeId);
			recap = lastNode === null ? "" : plainExcerpt(lastNode.raw, 160);
			updatedAt = pathMeta.at(-1)?.createdAt ?? null;
		}
		const meta = readStoryLibraryMeta(store, story.id);
		const hasCardFrontend = resolveStoryHasCardFrontend(options, story.id);
		const forkedFromTitle =
			readStoryForkOrigin(store, story.id)?.storyTitle ?? null;
		return {
			id: story.id,
			title: story.title,
			createdAt: story.createdAt,
			headNodeId,
			headRevision: headState.headRevision,
			...(story.archivedAt !== undefined
				? { archivedAt: story.archivedAt }
				: {}),
			floors,
			chapter,
			lines,
			openPromises,
			recap,
			updatedAt,
			tags: meta.tags,
			pinned: meta.pinned,
			sourceKind: resolveSourceKind(story.id, sourceSets),
			hasCardFrontend,
			forkedFromTitle,
		};
	});
}
