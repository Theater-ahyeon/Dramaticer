import {
	type ContextItemSource,
	type ContextSlotContent,
	type ContextTraceItem,
	type StoryStore,
	WORLD_INDEX_MAX_CHARS,
	createTokenEstimator,
	readNotebookPages,
	readPlayerIntent,
	readStoryFeatureState,
	renderWorldIndex,
	selectReunionMentions,
} from "@dramaticer/core";
import { canonStore } from "./canon-store.js";
import { buildCanonWorldIndex, sliceCanonEntityPage } from "./compile.js";
import { resolveCanonCursor } from "./cursor.js";
import { normalizeCanonLookupKey } from "./search.js";
import { buildCanonWindow, renderCanonPlayerPersona } from "./window.js";

export const CANON_PLUGIN_ID = "native.canon";

const PAGE_PAST_LIMIT = 6;

function contextItem(
	label: string,
	tokens: number,
	source: ContextItemSource,
): ContextTraceItem {
	return { label, tokens, source };
}

function canonSourceMeta(
	bookId: string,
	eventId: number,
	chapterOrdinal: number,
	refType: string,
	refId: string,
): ContextItemSource {
	return {
		kind: "extension",
		pluginId: CANON_PLUGIN_ID,
		refType,
		refId,
		meta: { bookId, eventId, chapterOrdinal },
	};
}

export function provideCanonDirectorSlot(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	directorPush: Parameters<typeof readPlayerIntent>[1],
): ContextSlotContent | null {
	if (nodeId === null) return null;
	const binding = canonStore(store).getStoryCanonBinding(storyId);
	if (binding === null) return null;
	const node = store.getNode(nodeId);
	const playerMessage = node !== null && node.role === "user" ? node.raw : null;
	const intent = readPlayerIntent(playerMessage, directorPush ?? null);
	const upcoming =
		binding.pendingAdvance > 0
			? binding.pendingAdvance
			: intent.kind === "push"
				? 3
				: 0;
	const window = buildCanonWindow(store, storyId, nodeId, { upcoming });
	if (window === null) return null;
	return {
		messages: [{ role: "system", content: window.text }],
		source: window.source,
		items: window.items,
	};
}

export function provideCanonPersonaSlot(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
): ContextSlotContent | null {
	const canon = renderCanonPlayerPersona(store, storyId, nodeId);
	if (canon === null) return null;
	const estimator = createTokenEstimator();
	return {
		messages: [{ role: "system", content: canon.text }],
		source: `persona:${canon.text.length} 字符`,
		items: [contextItem("玩家人设", estimator(canon.text), canon.source)],
	};
}

export function provideCanonPagesSlot(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	skipPresent: boolean,
	featureOverrides: Parameters<typeof readStoryFeatureState>[2],
): ContextSlotContent | null {
	if (nodeId === null) return null;
	const features = readStoryFeatureState(
		store,
		storyId,
		featureOverrides,
	).values;
	if (features.notebook === false) return null;
	const db = canonStore(store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) return null;
	const canon = resolveCanonCursor(store, storyId, nodeId);
	const pages = readNotebookPages(store, storyId, nodeId);
	const presentList = store.getLatestSceneLogOnPath(nodeId)?.present ?? [];
	const presentSet = new Set(presentList);
	const names: string[] = [...presentList];
	if (canon !== null) {
		for (const participant of canon.event.participants) {
			names.push(participant);
		}
	}
	const canonEntities = db.listCanonCompiledEntities(binding.bookId);
	const canonByKey = new Map<string, (typeof canonEntities)[number]>();
	for (const entity of canonEntities) {
		const key = normalizeCanonLookupKey(entity.name);
		if (key.length > 0) canonByKey.set(key, entity);
		for (const alias of entity.aliases) {
			const aliasKey = normalizeCanonLookupKey(alias);
			if (aliasKey.length > 0 && !canonByKey.has(aliasKey)) {
				canonByKey.set(aliasKey, entity);
			}
		}
	}
	const path = store.getPathToNode(nodeId);
	const lastUser = [...path].reverse().find((node) => node.role === "user");
	if (features.reunion === true && lastUser !== undefined) {
		for (const mention of selectReunionMentions({
			store,
			storyId,
			nodeId,
			triggerText: lastUser.raw,
		})) {
			names.push(mention.candidate.name);
		}
	}
	// 玩家输入命中汇编实体的标准名或别名时，自动召回该实体（严格遵守防剧透章节上限）。
	if (lastUser !== undefined) {
		const triggerNorm = normalizeCanonLookupKey(lastUser.raw);
		if (triggerNorm.length > 0) {
			for (const entity of canonEntities) {
				if (
					!binding.allowFullBookSpoilers &&
					canon !== null &&
					entity.firstChapterOrdinal > canon.chapterOrdinal
				) {
					continue;
				}
				const hit = [entity.name, ...entity.aliases].some((term) => {
					const norm = normalizeCanonLookupKey(term);
					return norm.length >= 2 && triggerNorm.includes(norm);
				});
				if (hit) names.push(entity.name);
			}
		}
	}
	if (pages.length === 0 && canon === null) return null;
	const estimator = createTokenEstimator();
	const wanted = new Set<string>();
	for (const rawName of names) {
		wanted.add(rawName);
		const resolved = canonByKey.get(normalizeCanonLookupKey(rawName));
		if (resolved !== undefined) wanted.add(resolved.name);
	}
	const notebookByName = new Map(pages.map((page) => [page.name, page]));
	const blocks: string[] = [];
	const items: ContextTraceItem[] = [];
	const renderPage = (
		name: string,
		base: string,
		now: string,
		past: readonly string[],
		source: ContextItemSource,
	): void => {
		const omitNowBase = skipPresent && presentSet.has(name);
		const lines = [
			!omitNowBase && now.trim().length > 0 ? `现在：${now.trim()}` : null,
			!omitNowBase && base.trim().length > 0 ? `底色：${base.trim()}` : null,
			past.length > 0
				? `经历：\n${past.map((line) => `- ${line}`).join("\n")}`
				: null,
		].filter((line): line is string => line !== null);
		if (lines.length === 0) return;
		const block = `${name}：\n${lines.join("\n")}`;
		blocks.push(block);
		items.push(contextItem(name, estimator(block), source));
	};
	for (const page of pages) {
		if (!wanted.has(page.name)) continue;
		if (page.name === binding.playerEntityName) continue;
		const past = page.past
			.slice(-PAGE_PAST_LIMIT)
			.map(
				(entry) =>
					`${entry.fromFloor === null ? "" : `[F${entry.fromFloor}${entry.toFloor !== null && entry.toFloor !== entry.fromFloor ? `–F${entry.toFloor}` : ""}] `}${entry.text}`,
			);
		const compiled = canonByKey.get(normalizeCanonLookupKey(page.name));
		if (compiled === undefined) {
			renderPage(page.name, page.base, page.now, past, {
				kind: "wiki",
				id: page.entityId,
				name: page.name,
			});
			continue;
		}
		const slice =
			binding.allowFullBookSpoilers || canon === null
				? compiled
				: sliceCanonEntityPage(compiled, canon.chapterOrdinal);
		if (slice === null) continue;
		const chapterOrdinal =
			("entries" in slice
				? slice.entries.at(-1)?.chapterOrdinal
				: slice.baseEntries.at(-1)?.chapterOrdinal) ??
			canon?.chapterOrdinal ??
			binding.startChapterOrdinal;
		renderPage(
			page.name,
			slice.base,
			page.now,
			past,
			canonSourceMeta(
				binding.bookId,
				canon?.event.id ?? binding.startEventId,
				chapterOrdinal,
				"page",
				page.name,
			),
		);
	}
	const renderedCanonNames = new Set<string>();
	for (const name of wanted) {
		if (canon === null) break;
		if (name === binding.playerEntityName) continue;
		const compiled = canonByKey.get(normalizeCanonLookupKey(name));
		if (compiled === undefined || compiled.name === binding.playerEntityName) {
			continue;
		}
		if (
			notebookByName.has(compiled.name) ||
			renderedCanonNames.has(compiled.name)
		) {
			continue;
		}
		renderedCanonNames.add(compiled.name);
		const slice = binding.allowFullBookSpoilers
			? compiled
			: sliceCanonEntityPage(compiled, canon.chapterOrdinal);
		if (slice === null) continue;
		const chapterOrdinal =
			("entries" in slice
				? slice.entries.at(-1)?.chapterOrdinal
				: slice.baseEntries.at(-1)?.chapterOrdinal) ?? canon.chapterOrdinal;
		renderPage(
			compiled.name,
			slice.base,
			"",
			[],
			canonSourceMeta(
				binding.bookId,
				canon.event.id,
				chapterOrdinal,
				"page",
				compiled.name,
			),
		);
	}
	if (blocks.length === 0) return null;
	return {
		messages: [
			{ role: "system", content: `相关页面：\n${blocks.join("\n\n")}` },
		],
		source: `pages:${blocks.length} 页`,
		items,
	};
}

export function provideCanonWorldIndexSlot(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	featureOverrides: Parameters<typeof readStoryFeatureState>[2],
): ContextSlotContent | null {
	if (nodeId === null) return null;
	const on =
		readStoryFeatureState(store, storyId, featureOverrides).values.notebook !==
		false;
	if (!on) return null;
	const db = canonStore(store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) return null;
	const canon = resolveCanonCursor(store, storyId, nodeId);
	if (canon === null) return null;
	const estimator = createTokenEstimator();
	const index = renderWorldIndex(store, storyId, nodeId);
	const book = db.getCanonBook(binding.bookId);
	const canonNames = new Set(
		db.listCanonCompiledEntities(binding.bookId).map((entity) => entity.name),
	);
	const canonIndex = buildCanonWorldIndex(
		store,
		binding.bookId,
		binding.allowFullBookSpoilers
			? (book?.chapterCount ?? canon.chapterOrdinal)
			: canon.chapterOrdinal,
		{ maxChars: WORLD_INDEX_MAX_CHARS },
	);
	const lines: {
		readonly text: string;
		readonly source: ContextItemSource;
	}[] = [];
	for (const line of canonIndex?.lines ?? []) {
		if (line.entityName === binding.playerEntityName) continue;
		lines.push({
			text: line.text,
			source: canonSourceMeta(
				binding.bookId,
				canon.event.id,
				canon.chapterOrdinal,
				"world_index",
				line.entityName,
			),
		});
	}
	for (const line of index?.lines ?? []) {
		const name = line.text.split("——")[0] ?? "";
		if (canonNames.has(name) || name === binding.playerEntityName) continue;
		lines.push({ text: line.text, source: line.source });
	}
	if (lines.length === 0) return null;
	const kept: typeof lines = [];
	let used = 0;
	for (const line of lines) {
		if (kept.length > 0 && used + line.text.length > WORLD_INDEX_MAX_CHARS) {
			break;
		}
		kept.push(line);
		used += line.text.length;
	}
	const text = ["世界索引：", ...kept.map((line) => `- ${line.text}`)].join(
		"\n",
	);
	return {
		messages: [{ role: "system", content: text }],
		source: `world_index:${kept.length} 行`,
		items: kept.map((line) =>
			contextItem(
				line.text.split("——")[0] ?? "",
				estimator(line.text),
				line.source,
			),
		),
	};
}
