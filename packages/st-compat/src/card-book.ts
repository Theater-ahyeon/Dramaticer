import {
	type EntityProfile,
	type JsonObject,
	type LoreCopyEntry,
	type StoryStore,
	isJsonObject,
	readLoreCopy,
	readMigratedLoreEntries,
} from "@dramaticer/core";
import type { StCharacterCard } from "./character-card.js";
import { usableAliases, worldEntryName } from "./entity-import.js";
import {
	type StWorldInfoEntry,
	worldInfoFromCharacterBook,
} from "./world-info.js";

// 与供运行时使用的归一化世界书分开。外接书可以同名，不能用书名或排列位置猜测来源。
const EMBEDDED_BOOK_KEY = "compat.st.embeddedBook";

export function archiveEmbeddedBook(
	store: Pick<StoryStore, "setStoryValue">,
	storyId: string,
	card: Pick<StCharacterCard, "name" | "characterBook">,
): void {
	store.setStoryValue(
		storyId,
		EMBEDDED_BOOK_KEY,
		card.characterBook === null
			? null
			: {
					characterName: card.name,
					book: card.characterBook,
				},
	);
}

function applyLoreChanges(
	raw: JsonObject,
	parsed: StWorldInfoEntry,
	copy: LoreCopyEntry,
): JsonObject {
	// 与导入器的规范化结果比较。未改动时保留首尾空白、缺省字段、重复关键词与未知扩展。
	const { entry, disabled } = copy;
	const result = { ...raw };
	if (disabled !== parsed.disabled) result.enabled = !disabled;
	if (entry.constant !== parsed.constant) result.constant = entry.constant;
	if (entry.content !== parsed.content.trim()) result.content = entry.content;
	if (entry.name !== worldEntryName(parsed)) {
		if (Object.hasOwn(raw, "comment") || !Object.hasOwn(raw, "name"))
			result.comment = entry.name;
		if (
			Object.hasOwn(raw, "name") &&
			(!raw.comment || raw.name === raw.comment)
		)
			result.name = entry.name;
	}
	const keys = usableAliases(parsed.keys);
	if (
		entry.keywords.length !== keys.length ||
		entry.keywords.some((key, i) => key !== keys[i])
	) {
		result.keys = [...entry.keywords];
		// 导入时合并这两个兼容字段，编辑后的旧别名不可再被读回。
		Reflect.deleteProperty(result, "key");
	}
	return result;
}

/** 保留内嵌书原序，只把未写回原位的来源交给原生导出器。 */
export function readCharacterBookSources(
	store: StoryStore,
	storyId: string,
	profilesByEntity: ReadonlyMap<string, EntityProfile>,
) {
	const lore = readLoreCopy(store, storyId);
	const bySource = new Map(lore.map((item) => [item.original.source, item]));
	// 导入时部分设定还会生成公理或人物档案。按迁移目标排除副本，避免玩家编辑后又附上旧正文。
	const migrations = readMigratedLoreEntries(store, storyId);
	const migratedAxioms = new Map<string, LoreCopyEntry["original"]>();
	const migratedEntities = new Set<string>();
	for (const { original } of lore) {
		const migration = migrations[original.id];
		if (migration?.targetId === undefined) continue;
		if (migration.destination === "axiom-staging")
			migratedAxioms.set(migration.targetId, original);
		if (migration.destination === "entity") {
			// 同名实体可能已有原生档案，迁移器只在档案缺失时用原文初始化。
			const profile = profilesByEntity.get(migration.targetId);
			if (
				profile?.publicProfile === original.content &&
				profile.updatedAt === migration.migratedAt
			)
				migratedEntities.add(migration.targetId);
		}
	}
	const embedded = exportEmbeddedBook(store, storyId, bySource);
	return {
		embedded,
		additionalLore: [...bySource.values()],
		migratedAxioms,
		migratedEntities,
	};
}

function exportEmbeddedBook(
	store: StoryStore,
	storyId: string,
	remaining: Map<string, LoreCopyEntry>,
) {
	const source = store.getStoryValue(storyId, EMBEDDED_BOOK_KEY);
	if (
		!isJsonObject(source) ||
		typeof source.characterName !== "string" ||
		!isJsonObject(source.book) ||
		!Array.isArray(source.book.entries)
	)
		return undefined;
	const book = source.book;
	const parsed = worldInfoFromCharacterBook(book, source.characterName);
	const byKey = new Map(
		parsed.entries.map((entry) => [entry.sourceKey, entry]),
	);
	// 数字键经过对象枚举会被重新排序，缺 ID 条目以原始下标定位。重复键仅最后一条参与导入。
	const entries = [...source.book.entries];
	for (let index = entries.length - 1; index >= 0; index--) {
		const raw = entries[index];
		if (!isJsonObject(raw)) continue;
		const key =
			typeof raw.id === "number" || typeof raw.id === "string"
				? String(raw.id)
				: String(index);
		const sourceKey = `character-book:${source.characterName}:${key}`;
		const copy = remaining.get(sourceKey);
		const original = byKey.get(key);
		if (!copy || !original) continue;
		entries[index] = applyLoreChanges(raw, original, copy);
		remaining.delete(sourceKey);
	}
	return { book, entries, usedIds: new Set(byKey.keys()) };
}
