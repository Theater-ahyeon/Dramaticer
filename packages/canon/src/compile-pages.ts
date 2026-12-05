import { isJsonObject } from "@dramaticer/core";
import { type CanonDbSource, canonStore } from "./canon-store.js";
import {
	type CanonCompileCallOptions,
	callCompileModel,
	ensureNotAborted,
	readCompileText,
	requireCompilation,
} from "./compile-merge.js";
import {
	buildCanonEntityPagePrompt,
	renderCanonBaseText,
	sortCanonBaseEntries,
} from "./compile-prompt.js";
import type { CanonCompiledEntityInput } from "./repo-mappers.js";
import type {
	CanonBaseEntry,
	CanonCompiledEntityRecord,
	CanonEntityRecord,
	CanonStartingPage,
	CanonWorldIndex,
	CanonWorldIndexLine,
} from "./types.js";

/** 一次实体页调用最多带几个实体。 */
export const CANON_PAGES_PER_CALL = 4;

/** 世界索引的字数上限，与故事的 world index 一致。 */
export const CANON_WORLD_INDEX_MAX_CHARS = 240;

const LEAD_MAX_CHARS = 60;
const ENTRY_MAX_CHARS = 200;

interface EntityPageDraft {
	readonly name: string;
	readonly lead: string;
	readonly entries: readonly CanonBaseEntry[];
}

/** 分批生成实体页（一行简介与带章节锚点的底色），全部生成后一次写回。 */
export async function compileCanonEntityPages(
	options: CanonCompileCallOptions,
): Promise<readonly CanonCompiledEntityInput[]> {
	const db = canonStore(options.store);
	const entities = db.listCanonEntities(options.bookId);
	const facts = db.listCanonFacts(options.bookId);
	const events = db.listCanonEvents(options.bookId);
	const voices = db.listCanonVoices(options.bookId);
	const bookTitle = db.getCanonBook(options.bookId)?.title ?? "原著";
	const materials = entities.map((entity) => {
		const entityFacts = facts.filter((fact) => fact.entityName === entity.name);
		const entityEvents = events.filter((event) =>
			event.participants.includes(entity.name),
		);
		const entityVoices = voices.filter(
			(voice) => voice.character === entity.name,
		);
		let first = entity.firstChapterOrdinal;
		let last = entity.lastChapterOrdinal;
		for (const ordinal of [
			...entityFacts.map((fact) => fact.chapterOrdinal),
			...entityEvents.map((event) => event.chapterOrdinal),
			...entityVoices.map((voice) => voice.chapterOrdinal),
		]) {
			first = Math.min(first, ordinal);
			last = Math.max(last, ordinal);
		}
		return {
			entity: {
				...entity,
				firstChapterOrdinal: first,
				lastChapterOrdinal: last,
			},
			facts: entityFacts,
			events: entityEvents,
			voices: entityVoices,
		};
	});
	const pages: CanonCompiledEntityInput[] = [];
	for (let index = 0; index < materials.length; index += CANON_PAGES_PER_CALL) {
		ensureNotAborted(options.signal);
		const batch = materials.slice(index, index + CANON_PAGES_PER_CALL);
		const prompt = buildCanonEntityPagePrompt({ bookTitle, materials: batch });
		const value = await callCompileModel(options, prompt);
		pages.push(...readEntityPages(value, batch));
		options.onProgress?.(requireCompilation(db, options.bookId));
	}
	db.replaceCanonCompiledEntities(options.bookId, pages);
	return pages;
}

function readEntityPages(
	value: unknown,
	materials: readonly {
		readonly entity: CanonEntityRecord;
	}[],
): readonly CanonCompiledEntityInput[] {
	if (!isJsonObject(value)) throw new Error("实体页回复不是 JSON 对象");
	const raw = value.entities;
	if (!Array.isArray(raw))
		throw new Error("实体页回复里的 entities 必须是数组");
	const byName = new Map(
		materials.map((item) => [item.entity.name, item.entity]),
	);
	const drafts = new Map<string, EntityPageDraft>();
	for (const item of raw) {
		if (!isJsonObject(item)) throw new Error("实体页必须是对象");
		const name = readCompileText(item.name, "实体页的名字");
		const entity = byName.get(name);
		if (entity === undefined) {
			throw new Error(`实体页「${name}」不在这一批实体里`);
		}
		if (drafts.has(name)) throw new Error(`实体页「${name}」重复出现`);
		const lead = readCompileText(item.lead, `实体「${name}」的一行简介`);
		if (lead.length > LEAD_MAX_CHARS) {
			throw new Error(`实体「${name}」的一行简介超过 ${LEAD_MAX_CHARS} 字`);
		}
		const entriesRaw = item.entries;
		if (entriesRaw !== undefined && !Array.isArray(entriesRaw)) {
			throw new Error(`实体「${name}」的底色条目必须是数组`);
		}
		const entries: CanonBaseEntry[] = [];
		for (const entry of entriesRaw ?? []) {
			if (!isJsonObject(entry))
				throw new Error(`实体「${name}」的底色条目必须是对象`);
			const chapter = entry.chapter;
			if (typeof chapter !== "number" || !Number.isInteger(chapter)) {
				throw new Error(`实体「${name}」的底色条目章节号必须是整数`);
			}
			if (
				chapter < entity.firstChapterOrdinal ||
				chapter > entity.lastChapterOrdinal
			) {
				throw new Error(
					`实体「${name}」的底色条目章节号 ${chapter} 超出首末章 ${entity.firstChapterOrdinal}–${entity.lastChapterOrdinal}`,
				);
			}
			const text = readCompileText(entry.text, `实体「${name}」的底色条目`);
			if (text.length > ENTRY_MAX_CHARS) {
				throw new Error(`实体「${name}」的底色条目超过 ${ENTRY_MAX_CHARS} 字`);
			}
			if (
				entries.some(
					(existing) =>
						existing.chapterOrdinal === chapter && existing.text === text,
				)
			) {
				continue;
			}
			entries.push({ chapterOrdinal: chapter, text });
		}
		drafts.set(name, { name, lead, entries });
	}
	const pages: CanonCompiledEntityInput[] = [];
	for (const { entity } of materials) {
		const draft = drafts.get(entity.name);
		if (draft === undefined) {
			throw new Error(`模型没有给实体「${entity.name}」生成页面`);
		}
		const entries = sortCanonBaseEntries(draft.entries);
		pages.push({
			name: entity.name,
			aliases: entity.aliases,
			kind: entity.kind,
			lead: draft.lead,
			base: renderCanonBaseText(entries),
			baseEntries: entries,
			firstChapterOrdinal: entity.firstChapterOrdinal,
			lastChapterOrdinal: entity.lastChapterOrdinal,
		});
	}
	return pages;
}

export function sliceCanonEntityPage(
	entity: CanonCompiledEntityRecord,
	upToChapter: number,
): CanonStartingPage | null {
	if (!Number.isInteger(upToChapter) || upToChapter < 1) {
		throw new Error("截止章节必须是正整数");
	}
	if (entity.firstChapterOrdinal > upToChapter) return null;
	const entries = entity.baseEntries.filter(
		(entry) => entry.chapterOrdinal <= upToChapter,
	);
	return {
		name: entity.name,
		kind: entity.kind,
		aliases: entity.aliases,
		lead: entity.lead,
		base: renderCanonBaseText(entries),
		entries,
		now: "",
		past: [],
	};
}

/** 给定一本原著与截止章节，导出每个已出场实体的初版记事页。 */
export function buildCanonStartingPages(
	store: CanonDbSource,
	bookId: string,
	upToChapter: number,
): readonly CanonStartingPage[] {
	return canonStore(store)
		.listCanonCompiledEntities(bookId)
		.map((entity) => sliceCanonEntityPage(entity, upToChapter))
		.filter((page): page is CanonStartingPage => page !== null);
}

/** 世界索引只列已出场的实体，一行一个 lead。 */
export function renderCanonWorldIndex(
	entities: readonly CanonCompiledEntityRecord[],
	upToChapter: number,
	options: { readonly maxChars?: number } = {},
): CanonWorldIndex | null {
	if (!Number.isInteger(upToChapter) || upToChapter < 1) {
		throw new Error("截止章节必须是正整数");
	}
	const maxChars = options.maxChars ?? CANON_WORLD_INDEX_MAX_CHARS;
	const seen = entities
		.filter((entity) => entity.firstChapterOrdinal <= upToChapter)
		.sort(
			(left, right) =>
				left.firstChapterOrdinal - right.firstChapterOrdinal ||
				left.name.localeCompare(right.name, "zh-Hans-CN"),
		);
	const lines: CanonWorldIndexLine[] = [];
	let used = 0;
	for (const entity of seen) {
		const text =
			entity.lead.length === 0 ? entity.name : `${entity.name}——${entity.lead}`;
		if (lines.length > 0 && used + text.length > maxChars) break;
		lines.push({ text, entityName: entity.name });
		used += text.length;
	}
	if (lines.length === 0) return null;
	return {
		text: ["世界索引：", ...lines.map((line) => `- ${line.text}`)].join("\n"),
		lines,
	};
}

export function buildCanonWorldIndex(
	store: CanonDbSource,
	bookId: string,
	upToChapter: number,
	options: { readonly maxChars?: number } = {},
): CanonWorldIndex | null {
	return renderCanonWorldIndex(
		canonStore(store).listCanonCompiledEntities(bookId),
		upToChapter,
		options,
	);
}
