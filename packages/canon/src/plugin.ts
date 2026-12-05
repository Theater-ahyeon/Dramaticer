import {
	type HostExtensions,
	MAX_PUSH_DIRECTIONS,
	type StoryExtensionPluginFactory,
	type StoryPackSectionCodec,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type { CanonDirectionView } from "@dramaticer/protocol";
import { canonStore } from "./canon-store.js";
import {
	CANON_REPLAY_CURSOR_NAMESPACE,
	advanceCanonCursor,
	holdCanonCursor,
	resolveCanonCursor,
} from "./cursor.js";
import {
	listEffectiveCanonTimeline,
	readEffectiveCanonEvent,
} from "./edits.js";
import type { SaveCanonCursorInput } from "./repo-mappers.js";
import { clearPendingAdvanceInTx, saveCanonCursor } from "./repo-story.js";
import {
	CANON_PLUGIN_ID,
	provideCanonDirectorSlot,
	provideCanonPagesSlot,
	provideCanonPersonaSlot,
	provideCanonWorldIndexSlot,
} from "./slots.js";

export { CANON_PLUGIN_ID };

/** 创建原著功能在 L0 插件总线上的故事级扩展工厂（`native.canon`）。 */
export function createCanonStoryPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: CANON_PLUGIN_ID,
		apply(ctx) {
			const { store } = ctx;
			const codexActive =
				ctx.activePluginIds.has("native.world-codex") &&
				!ctx.activePluginIds.has("compat.st-worldbook");
			ctx.registerSlot(
				"director",
				{
					packKey: "canon_window",
					plugin: CANON_PLUGIN_ID,
					provide: (request) =>
						provideCanonDirectorSlot(
							store,
							request.storyId,
							request.nodeId,
							request.directorPush ?? null,
						),
				},
				{ priority: 10 },
			);
			ctx.registerSlot(
				"persona",
				{
					packKey: "persona",
					plugin: CANON_PLUGIN_ID,
					provide: (request) =>
						provideCanonPersonaSlot(store, request.storyId, request.nodeId),
				},
				{ priority: 10 },
			);
			ctx.registerSlot(
				"pages",
				{
					packKey: codexActive ? "pages:codex" : "pages",
					plugin: CANON_PLUGIN_ID,
					provide: (request) =>
						provideCanonPagesSlot(
							store,
							request.storyId,
							request.nodeId,
							codexActive,
							request.featureOverrides,
						),
				},
				{ priority: 10 },
			);
			ctx.registerSlot(
				"world_index",
				{
					packKey: "world_index",
					plugin: CANON_PLUGIN_ID,
					provide: (request) =>
						provideCanonWorldIndexSlot(
							store,
							request.storyId,
							request.nodeId,
							request.featureOverrides,
						),
				},
				{ priority: 10 },
			);
			ctx.registerBackgroundJob("canon_extract", {
				enqueue: "story",
				budgetCategory: "exempt_import",
				needsRun: () => false,
				handler: async () => undefined,
			});
			ctx.registerBackgroundJob("canon_compile", {
				enqueue: "story",
				budgetCategory: "exempt_import",
				needsRun: () => false,
				handler: async () => undefined,
			});
			ctx.registerDirectionContributor({
				id: CANON_PLUGIN_ID,
				contribute({ storyId, headNodeId }) {
					if (headNodeId === null) return null;
					const resolved = resolveCanonCursor(store, storyId, headNodeId);
					if (resolved === null) return null;
					const db = canonStore(store);
					const book = db.getCanonBook(resolved.binding.bookId);
					const canonTimeline = listEffectiveCanonTimeline(
						store,
						storyId,
						headNodeId,
					);
					const canonCurrent = canonTimeline[resolved.index];
					if (canonCurrent === undefined) return null;
					const canon: CanonDirectionView = {
						bookId: resolved.binding.bookId,
						bookTitle: book?.title ?? "",
						eventId: canonCurrent.event.id,
						eventOrdinal: resolved.eventOrdinal,
						chapterOrdinal: resolved.chapterOrdinal,
						title: canonCurrent.event.title,
						summary: canonCurrent.event.summary,
						upcoming: canonTimeline
							.slice(resolved.index + 1, resolved.index + 4)
							.map((entry) => ({
								id: entry.event.id,
								title: entry.event.title,
								summary: entry.event.summary,
							})),
						pendingAdvance: resolved.binding.pendingAdvance,
						windowMode: resolved.binding.windowMode,
						allowFullBookSpoilers: resolved.binding.allowFullBookSpoilers,
					};
					return {
						picks: canonTimeline
							.slice(resolved.index, resolved.index + MAX_PUSH_DIRECTIONS)
							.map((entry) => ({
								id: `canon:${entry.event.id}`,
								text: entry.event.title,
								detail: entry.event.summary,
								from: "canon",
								priority: 10,
							})),
						extensions: { canon },
					};
				},
			});
			ctx.registerTurnCommitHook({
				pluginId: CANON_PLUGIN_ID,
				onFloorCommit({ storyId, ports }) {
					clearPendingAdvanceInTx(ports.sqlite, storyId);
				},
				prepareSceneObservation({ store: obsStore, storyId, nodeId, staging }) {
					const resolvedCanon = resolveCanonCursor(
						obsStore,
						storyId,
						nodeId,
						staging,
					);
					if (resolvedCanon === null) return null;
					const canon = {
						...resolvedCanon,
						event: readEffectiveCanonEvent(
							obsStore,
							storyId,
							nodeId,
							resolvedCanon.event,
						).event,
					};
					const sectionLines = [
						"当前原著事件（只判断这一楼是否演完，不写时刻）：",
						`- 「${canon.event.title}」（第 ${canon.chapterOrdinal} 章）`,
						`- 概要：${canon.event.summary}`,
						...(canon.event.digest.trim().length === 0
							? []
							: [`- 缩写：${canon.event.digest}`]),
					];
					return {
						suppressZeroLlmSkip: true,
						fields: [
							{
								key: "canonCompleted",
								exampleJson: '"canonCompleted":false',
								promptRule:
									"- canonCompleted：当前原著事件是否已经在这一楼演完，只判断是或否；不要写任何时刻格式，也不要为了对上原著而硬推剧情。",
								validate: (value) => {
									if (value !== undefined && typeof value !== "boolean") {
										throw new Error("场记记录.canonCompleted 必须是布尔值");
									}
								},
							},
						],
						promptSections: [sectionLines.join("\n")],
						onCommit({
							store: commitStore,
							storyId: targetStoryId,
							nodeId: targetNodeId,
							parsedExtra,
							staging: commitStaging,
						}) {
							const completed = parsedExtra.canonCompleted === true;
							const anchored = canon.cursor?.fromHere === true;
							const advanced =
								completed && !anchored
									? advanceCanonCursor(
											commitStore,
											targetStoryId,
											targetNodeId,
											1,
											commitStaging,
										)
									: null;
							if (advanced === null) {
								holdCanonCursor(
									commitStore,
									targetStoryId,
									targetNodeId,
									canon,
									anchored && !completed,
									commitStaging,
								);
							}
						},
					};
				},
				flushReplayStage({ ports, staging }) {
					for (const [, cursor] of staging.entries<SaveCanonCursorInput>(
						CANON_REPLAY_CURSOR_NAMESPACE,
					)) {
						saveCanonCursor(ports.sqlite, cursor);
					}
				},
			});
		},
	};
}

const ALLOWED_CANON_TABLE_COLUMNS: Record<
	"story_canon" | "canon_cursors",
	ReadonlySet<string>
> = {
	story_canon: new Set([
		"story_id",
		"book_id",
		"start_event_id",
		"start_chapter_ordinal",
		"identity_kind",
		"player_entity_name",
		"player_page",
		"allow_full_book_spoilers",
		"window_mode",
		"pending_advance",
		"created_at",
	]),
	canon_cursors: new Set([
		"story_id",
		"node_id",
		"event_id",
		"event_ordinal",
		"chapter_ordinal",
		"from_here",
		"created_at",
	]),
};

/** 故事包导入/导出的原著片段编解码器（`storyCanon` + `canonCursors`）。 */
export function createCanonStoryPackSectionCodec(): StoryPackSectionCodec {
	return {
		sectionId: "canon",
		exportSection({ db, storyId }) {
			const storyCanon =
				(db
					.prepare("SELECT * FROM story_canon WHERE story_id = ?")
					.get(storyId) as Record<string, unknown> | undefined) ?? null;
			const canonCursors = db
				.prepare(
					"SELECT * FROM canon_cursors WHERE story_id = ? ORDER BY created_at ASC",
				)
				.all(storyId) as Record<string, unknown>[];
			if (storyCanon === null && canonCursors.length === 0) return null;
			return {
				worldEntries: {
					...(storyCanon === null ? {} : { storyCanon }),
					...(canonCursors.length === 0 ? {} : { canonCursors }),
				},
			};
		},
		importSection({ db, storyId, worldData, nodeIdMap }) {
			const rawCanon = worldData.storyCanon;
			const hasStoryCanonPayload = rawCanon !== undefined && rawCanon !== null;
			let importedBookId: string | null = null;
			if (
				isJsonObject(rawCanon) &&
				typeof rawCanon.book_id === "string" &&
				typeof rawCanon.start_event_id === "number" &&
				Number.isInteger(rawCanon.start_event_id)
			) {
				const bookExists = db
					.prepare("SELECT 1 FROM canon_books WHERE id = ?")
					.get(rawCanon.book_id);
				const startEventExists =
					bookExists !== undefined &&
					db
						.prepare("SELECT 1 FROM canon_events WHERE id = ? AND book_id = ?")
						.get(rawCanon.start_event_id, rawCanon.book_id) !== undefined;
				if (bookExists !== undefined && startEventExists) {
					insertRowCompat(db, "story_canon", {
						...rawCanon,
						story_id: storyId,
					});
					importedBookId = rawCanon.book_id;
				}
			}
			const canImportCursors = importedBookId !== null || !hasStoryCanonPayload;
			const rawCursors = worldData.canonCursors;
			if (canImportCursors && Array.isArray(rawCursors)) {
				for (const item of rawCursors) {
					if (
						!isJsonObject(item) ||
						typeof item.node_id !== "string" ||
						typeof item.event_id !== "number" ||
						!Number.isInteger(item.event_id)
					) {
						continue;
					}
					const mappedNodeId = nodeIdMap.get(item.node_id);
					if (mappedNodeId === undefined) continue;
					const eventExists =
						importedBookId !== null
							? db
									.prepare(
										"SELECT 1 FROM canon_events WHERE id = ? AND book_id = ?",
									)
									.get(item.event_id, importedBookId) !== undefined
							: db
									.prepare("SELECT 1 FROM canon_events WHERE id = ?")
									.get(item.event_id) !== undefined;
					if (!eventExists) continue;
					insertRowCompat(db, "canon_cursors", {
						...item,
						story_id: storyId,
						node_id: mappedNodeId,
					});
				}
			}
		},
	};
}

function insertRowCompat(
	db: Parameters<StoryPackSectionCodec["importSection"]>[0]["db"],
	table: "story_canon" | "canon_cursors",
	row: Record<string, unknown>,
): void {
	const allowed = ALLOWED_CANON_TABLE_COLUMNS[table];
	const cols = Object.keys(row).filter((col) => allowed.has(col));
	if (cols.length === 0) return;
	const placeholders = cols.map(() => "?").join(", ");
	db.prepare(
		`INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`,
	).run(...cols.map((col) => row[col] ?? null));
}

/** 将原著故事插件与故事包片段编解码器叠加到现有 `HostExtensions`（幂等去重）。 */
export function withCanonHostExtensions<TStore = StoryStore>(
	base: HostExtensions<TStore>,
): HostExtensions<TStore> {
	const storyPlugins = base.storyPlugins ?? [];
	const hasCanonPlugin = storyPlugins.some(
		(plugin) => plugin.pluginId === CANON_PLUGIN_ID,
	);
	const sectionCodec = createCanonStoryPackSectionCodec();
	const sections = base.storyPackSections ?? [];
	const hasCanonSection = sections.some(
		(section) => section.sectionId === sectionCodec.sectionId,
	);
	return {
		...base,
		storyPlugins: hasCanonPlugin
			? storyPlugins
			: [
					...storyPlugins,
					createCanonStoryPluginFactory() as unknown as StoryExtensionPluginFactory<TStore>,
				],
		storyPackSections: hasCanonSection ? sections : [...sections, sectionCodec],
	};
}
