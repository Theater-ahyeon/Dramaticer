import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { normalizeEntityName } from "../domain/entity.js";
import type {
	StoryPackContentCodec,
	StoryPackExportOutput,
	StoryPackImportOutcome,
	StoryPackManifest,
	StoryPackSectionCodec,
} from "../domain/host-extensions.js";
import {
	assertSafeArchiveEntryPath,
	createBackupArchive,
	readBackupArchive,
} from "../store/backup.js";
import type { RawSqlRow, StoryPackDbSnapshot } from "../store/story-pack-io.js";
import type { StoryStore } from "../store/story-store.js";
import {
	STORY_PACK_FORMAT,
	STORY_PACK_VERSION,
	deserializeEntityMarkdown,
	extFromMediaType,
	formatFrontmatter,
	groupByKey,
	isInsideDir,
	oneByKey,
	safeSlug,
	serializeEntityMarkdown,
	splitFrontmatter,
	utf8Decode,
	utf8Encode,
} from "./story-pack-markdown.js";

export { STORY_PACK_FORMAT, STORY_PACK_VERSION };

/** 导出故事为开放可读的 `.dramaticer.zip` 原生无损故事包（零新 npm 依赖 I3）。 */
export function exportStoryPack(
	store: StoryStore,
	storyId: string,
	options: {
		readonly imagesMediaDir: string;
		readonly sections?: readonly StoryPackSectionCodec[];
	},
): StoryPackExportOutput {
	const snap = store.readStoryPackSnapshot(storyId);
	const entries: Record<string, Uint8Array> = {};
	const mediaManifest: StoryPackManifest["media"][number][] = [];
	const archivePathsUsed = new Set<string>();

	const addMediaFile = (relDiskPath: string, archivePath: string): boolean => {
		const diskTarget = resolve(options.imagesMediaDir, relDiskPath);
		if (!isInsideDir(options.imagesMediaDir, diskTarget)) return false;
		if (!existsSync(diskTarget)) return false;
		assertSafeArchiveEntryPath(archivePath);
		let uniquePath = archivePath;
		if (archivePathsUsed.has(uniquePath)) {
			const dot = uniquePath.lastIndexOf(".");
			const hash = createHash("sha256")
				.update(relDiskPath)
				.digest("hex")
				.slice(0, 6);
			uniquePath =
				dot > 0
					? `${uniquePath.slice(0, dot)}-${hash}${uniquePath.slice(dot)}`
					: `${uniquePath}-${hash}`;
		}
		archivePathsUsed.add(uniquePath);
		entries[uniquePath] = new Uint8Array(readFileSync(diskTarget));
		return true;
	};

	for (const row of snap.storyMedia) {
		const relFile = String(row.file_name);
		const slot = String(row.slot);
		const name = String(row.name);
		const mediaType = String(row.media_type);
		const ext = extFromMediaType(mediaType);
		const archivePath = `media/story-media/${safeSlug(slot, "media")}-${safeSlug(name, "item")}.${ext}`;
		if (addMediaFile(relFile, archivePath)) {
			mediaManifest.push({
				kind: "story-media",
				archivePath,
				slot,
				name,
				mediaType,
				byteSize: Number(row.byte_size),
				createdAt: String(row.created_at),
			});
		}
	}

	const nodeImageArchiveById = new Map<string, string>();
	for (const row of snap.nodeImages) {
		const fileName = row.file_name;
		if (typeof fileName !== "string" || fileName.length === 0) continue;
		const mediaType =
			typeof row.media_type === "string" && row.media_type.length > 0
				? row.media_type
				: "image/png";
		const ext = extFromMediaType(mediaType);
		const archivePath = `media/nodes/${safeSlug(String(row.node_id), "node")}-${Number(row.ordinal ?? 0)}.${ext}`;
		if (addMediaFile(fileName, archivePath)) {
			nodeImageArchiveById.set(String(row.id), archivePath);
			mediaManifest.push({
				kind: "node-image",
				archivePath,
				nodeId: String(row.node_id),
				ordinal: Number(row.ordinal ?? 0),
				mediaType,
				width: typeof row.width === "number" ? row.width : null,
				height: typeof row.height === "number" ? row.height : null,
				prompt: typeof row.prompt === "string" ? row.prompt : undefined,
				status: String(row.status),
				createdAt: String(row.created_at),
			});
		}
	}

	const writingKv: RawSqlRow[] = [];
	const nonWritingKv: RawSqlRow[] = [];
	for (const kv of snap.storyKv) {
		if (String(kv.key).startsWith("writing.")) writingKv.push(kv);
		else nonWritingKv.push(kv);
	}

	const manifest: StoryPackManifest = {
		format: STORY_PACK_FORMAT,
		version: STORY_PACK_VERSION,
		exportedAt: new Date().toISOString(),
		schemaVersion: snap.schemaVersion,
		story: {
			originalId: snap.story.id,
			title: snap.story.title,
			createdAt: snap.story.createdAt,
			headNodeId: snap.story.headNodeId,
			headRevision: snap.story.headRevision,
			archivedAt: snap.story.archivedAt,
		},
		counts: {
			nodes: snap.nodes.length,
			entities: snap.entities.length,
			axioms: snap.worldAxioms.length,
			relations: snap.entityRelations.length,
			openThreads: snap.openThreads.length,
			rules: snap.storyRules.length,
			loreEntries: snap.loreEntries.length,
			playerEdits: snap.playerEdits.length,
			mediaFiles: mediaManifest.length,
		},
		sandboxStorage: {
			schemaReserved: true,
			protocolVersion: "m5",
			entries: snap.sandboxStorage,
		},
		media: mediaManifest,
	};
	entries["manifest.yaml"] = utf8Encode(stringifyYaml(manifest));

	const worldData: Record<string, unknown> = {
		worldAxioms: snap.worldAxioms,
		storyKv: nonWritingKv,
		storySettings: snap.storySettings,
		contextTemplate: snap.contextTemplate,
		imageWorkflows: snap.imageWorkflows,
		characterOutfits: snap.characterOutfits,
		tagLibraryEntries: snap.tagLibraryEntries,
		openingPacks: snap.openingPacks,
		openingCandidates: snap.openingCandidates,
	};
	for (const section of options.sections ?? []) {
		const exportedSection = section.exportSection({
			db: store.extensionDb,
			storyId,
		});
		if (exportedSection === null) continue;
		if (exportedSection.worldEntries !== undefined) {
			Object.assign(worldData, exportedSection.worldEntries);
		}
		if (exportedSection.files !== undefined) {
			for (const [entryPath, bytes] of Object.entries(exportedSection.files)) {
				assertSafeArchiveEntryPath(entryPath);
				entries[entryPath] = bytes;
			}
		}
	}
	entries["world.yaml"] = utf8Encode(stringifyYaml(worldData));

	const aliasesByEntity = new Map<string, string[]>();
	for (const row of snap.entityAliases) {
		const eid = String(row.entity_id);
		const list = aliasesByEntity.get(eid);
		const alias = String(row.alias);
		if (list === undefined) aliasesByEntity.set(eid, [alias]);
		else list.push(alias);
	}
	const profileByEntity = oneByKey(snap.entityProfiles, "entity_id");
	const visualByChar = oneByKey(snap.characterVisualProfiles, "character");
	for (const entity of snap.entities) {
		const eid = String(entity.id);
		const shortId = eid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "ent";
		const slug = safeSlug(String(entity.name), "entity");
		const entryPath = `entities/${slug}-${shortId}.md`;
		assertSafeArchiveEntryPath(entryPath);
		entries[entryPath] = utf8Encode(
			serializeEntityMarkdown({
				entity,
				aliases: aliasesByEntity.get(eid) ?? [],
				profile: profileByEntity.get(eid) ?? null,
				visualProfile: visualByChar.get(String(entity.name)) ?? null,
			}),
		);
	}

	entries["relations.yaml"] = utf8Encode(
		stringifyYaml({
			relations: snap.entityRelations,
			openThreads: snap.openThreads,
			npcAgendas: snap.npcAgendas,
			pendingWorldBeats: snap.pendingWorldBeats,
		}),
	);

	entries["rules.yaml"] = utf8Encode(
		stringifyYaml({
			storyRules: snap.storyRules,
			loreEntries: snap.loreEntries,
			importAuditEntries: snap.importAuditEntries,
			blueprintBaselines: snap.blueprintBaselines,
			sandboxRejections: snap.sandboxRejections,
			directorMutedLines: snap.directorMutedLines,
		}),
	);

	const exemplarsEntry = writingKv.find(
		(row) => row.key === "writing.exemplars",
	);
	const characterPrompt =
		typeof snap.storySettings?.character_prompt === "string"
			? snap.storySettings.character_prompt
			: "";
	const personaText =
		typeof snap.storySettings?.persona === "string"
			? snap.storySettings.persona
			: "";
	const styleBody = [
		"## 角色设定原文",
		characterPrompt,
		"## 玩家人设",
		personaText,
		"## 文风示范片段",
		exemplarsEntry ? String(exemplarsEntry.value) : "[]",
	].join("\n\n");
	entries["style.md"] = utf8Encode(formatFrontmatter({ writingKv }, styleBody));

	entries["player-edits.yaml"] = utf8Encode(
		stringifyYaml({
			playerEdits: snap.playerEdits,
			memoryRejections: snap.memoryRejections,
		}),
	);

	const metaByNode = oneByKey(snap.nodeMetadata, "node_id");
	const diffsByNode = groupByKey(snap.stateDiffs, "node_id");
	const settleByNode = oneByKey(snap.ledgerSettlements, "node_id");
	const cardsByNode = groupByKey(snap.ledgerChangeCards, "source_node_id");
	const traceByNode = oneByKey(snap.traces, "node_id");
	const decByNode = oneByKey(snap.directorDecisions, "node_id");
	const linesByNode = oneByKey(snap.directorLines, "node_id");
	const notesByNode = oneByKey(snap.directorNotes, "node_id");
	const plotNotesByNode = groupByKey(snap.plotNotes, "source_node_id");
	const bpByNode = groupByKey(snap.storyBlueprints, "node_id");
	const sugByNode = groupByKey(snap.blueprintSuggestions, "node_id");
	const eventsByNode = groupByKey(snap.memoryEvents, "source_node_id");
	const quoteByEvent = oneByKey(snap.memoryEventQuotes, "event_id");
	const sumByEnd = groupByKey(snap.summaries, "end_node_id");
	const compByEnd = groupByKey(snap.chapterCompressions, "end_node_id");
	const logByNode = oneByKey(snap.sceneLogs, "node_id");
	const archByEnd = oneByKey(snap.sceneArchives, "end_node_id");
	const ctlByNode = oneByKey(snap.sceneControls, "node_id");
	const prefByNode = groupByKey(snap.preferenceEvents, "node_id");
	const nbByNode = groupByKey(snap.notebookVersions, "node_id");
	const imgByNode = groupByKey(snap.nodeImages, "node_id");

	const timelineLines = snap.nodes.map((node) => {
		const nid = String(node.id);
		const events = eventsByNode.get(nid) ?? [];
		const quotes = events
			.map((ev) => quoteByEvent.get(String(ev.id)))
			.filter((q): q is RawSqlRow => q !== undefined);
		const nodeImgs = (imgByNode.get(nid) ?? []).map((img) => ({
			...img,
			archivePath: nodeImageArchiveById.get(String(img.id)) ?? null,
		}));
		return JSON.stringify({
			node,
			metadata: metaByNode.get(nid) ?? null,
			stateDiffs: diffsByNode.get(nid) ?? [],
			ledgerSettlement: settleByNode.get(nid) ?? null,
			ledgerChangeCards: cardsByNode.get(nid) ?? [],
			trace: traceByNode.get(nid) ?? null,
			directorDecision: decByNode.get(nid) ?? null,
			directorLines: linesByNode.get(nid) ?? null,
			directorNotes: notesByNode.get(nid) ?? null,
			plotNotes: plotNotesByNode.get(nid) ?? [],
			storyBlueprints: bpByNode.get(nid) ?? [],
			blueprintSuggestions: sugByNode.get(nid) ?? [],
			memoryEvents: events,
			memoryEventQuotes: quotes,
			summaries: sumByEnd.get(nid) ?? [],
			chapterCompressions: compByEnd.get(nid) ?? [],
			sceneLog: logByNode.get(nid) ?? null,
			sceneArchive: archByEnd.get(nid) ?? null,
			sceneControl: ctlByNode.get(nid) ?? null,
			preferenceEvents: prefByNode.get(nid) ?? [],
			notebookVersions: nbByNode.get(nid) ?? [],
			nodeImages: nodeImgs,
		});
	});
	// 补齐无 node_id 的蓝图/记事记录（若有）。
	const extraBp = snap.storyBlueprints.filter((r) => r.node_id === null);
	const extraSug = snap.blueprintSuggestions.filter((r) => r.node_id === null);
	const extraNb = snap.notebookVersions.filter((r) => r.node_id === null);
	if (extraBp.length > 0 || extraSug.length > 0 || extraNb.length > 0) {
		timelineLines.push(
			JSON.stringify({
				node: null,
				storyBlueprints: extraBp,
				blueprintSuggestions: extraSug,
				notebookVersions: extraNb,
			}),
		);
	}
	entries["timeline.jsonl"] = utf8Encode(timelineLines.join("\n"));

	const zipBytes = createBackupArchive(entries);
	const fileName = `${safeSlug(snap.story.title, "story")}.dramaticer.zip`;
	return { fileName, zipBytes, manifest };
}

function asArray(value: unknown): RawSqlRow[] {
	return Array.isArray(value) ? (value as RawSqlRow[]) : [];
}

/** 导入 `.dramaticer.zip` 故事包：全新重映射 story/node/entity ID，单事务原子提交并支持媒体回滚。 */
export function importStoryPack(
	store: StoryStore,
	zipBytes: Uint8Array,
	options: {
		readonly imagesMediaDir: string;
		readonly titleOverride?: string;
		readonly sections?: readonly StoryPackSectionCodec[];
	},
): StoryPackImportOutcome {
	const entries = readBackupArchive(zipBytes);
	const manifestRaw = entries["manifest.yaml"];
	if (manifestRaw === undefined) {
		throw new Error("故事包缺少 manifest.yaml");
	}
	const manifest = parseYaml(utf8Decode(manifestRaw)) as StoryPackManifest;
	if (
		manifest === null ||
		typeof manifest !== "object" ||
		manifest.format !== STORY_PACK_FORMAT ||
		manifest.version !== STORY_PACK_VERSION
	) {
		throw new Error("故事包 manifest.yaml 格式或版本不被支持");
	}
	const worldRaw = entries["world.yaml"];
	const relationsRaw = entries["relations.yaml"];
	const rulesRaw = entries["rules.yaml"];
	const styleRaw = entries["style.md"];
	const timelineRaw = entries["timeline.jsonl"];
	const editsRaw = entries["player-edits.yaml"];
	if (worldRaw === undefined || timelineRaw === undefined) {
		throw new Error("故事包缺少核心文件（world.yaml 或 timeline.jsonl）");
	}

	const world = (parseYaml(utf8Decode(worldRaw)) ?? {}) as Record<
		string,
		unknown
	>;
	const relations = (
		relationsRaw ? parseYaml(utf8Decode(relationsRaw)) : {}
	) as Record<string, unknown>;
	const rules = (rulesRaw ? parseYaml(utf8Decode(rulesRaw)) : {}) as Record<
		string,
		unknown
	>;
	const edits = (editsRaw ? parseYaml(utf8Decode(editsRaw)) : {}) as Record<
		string,
		unknown
	>;
	const styleData = styleRaw ? splitFrontmatter(utf8Decode(styleRaw)).data : {};
	const writingKv = asArray(styleData.writingKv);

	const entities: RawSqlRow[] = [];
	const entityAliases: RawSqlRow[] = [];
	const entityProfiles: RawSqlRow[] = [];
	const characterVisualProfiles: RawSqlRow[] = [];
	const entityPaths = Object.keys(entries)
		.filter((name) => name.startsWith("entities/") && name.endsWith(".md"))
		.sort();
	for (const p of entityPaths) {
		const parsed = deserializeEntityMarkdown(
			utf8Decode(entries[p] as Uint8Array),
		);
		entities.push(parsed.entity);
		for (const alias of parsed.aliases) {
			entityAliases.push({
				entity_id: parsed.entity.id,
				alias,
				normalized_alias: normalizeEntityName(alias),
			});
		}
		if (parsed.profile !== null) entityProfiles.push(parsed.profile);
		if (parsed.visualProfile !== null) {
			characterVisualProfiles.push(parsed.visualProfile);
		}
	}

	const nodes: RawSqlRow[] = [];
	const nodeMetadata: RawSqlRow[] = [];
	const stateDiffs: RawSqlRow[] = [];
	const ledgerSettlements: RawSqlRow[] = [];
	const ledgerChangeCards: RawSqlRow[] = [];
	const traces: RawSqlRow[] = [];
	const directorDecisions: RawSqlRow[] = [];
	const directorLines: RawSqlRow[] = [];
	const directorNotes: RawSqlRow[] = [];
	const plotNotes: RawSqlRow[] = [];
	const storyBlueprints: RawSqlRow[] = [];
	const blueprintSuggestions: RawSqlRow[] = [];
	const memoryEvents: RawSqlRow[] = [];
	const memoryEventQuotes: RawSqlRow[] = [];
	const summaries: RawSqlRow[] = [];
	const chapterCompressions: RawSqlRow[] = [];
	const sceneLogs: RawSqlRow[] = [];
	const sceneArchives: RawSqlRow[] = [];
	const sceneControls: RawSqlRow[] = [];
	const preferenceEvents: RawSqlRow[] = [];
	const notebookVersions: RawSqlRow[] = [];
	const rawNodeImages: (RawSqlRow & { archivePath?: string | null })[] = [];

	const timelineText = utf8Decode(timelineRaw).trim();
	if (timelineText.length > 0) {
		for (const line of timelineText.split("\n")) {
			if (line.trim().length === 0) continue;
			const rec = JSON.parse(line) as Record<string, unknown>;
			if (rec.node !== null && typeof rec.node === "object") {
				nodes.push(rec.node as RawSqlRow);
			}
			if (rec.metadata && typeof rec.metadata === "object") {
				nodeMetadata.push(rec.metadata as RawSqlRow);
			}
			stateDiffs.push(...asArray(rec.stateDiffs));
			if (rec.ledgerSettlement && typeof rec.ledgerSettlement === "object") {
				ledgerSettlements.push(rec.ledgerSettlement as RawSqlRow);
			}
			ledgerChangeCards.push(...asArray(rec.ledgerChangeCards));
			if (rec.trace && typeof rec.trace === "object") {
				traces.push(rec.trace as RawSqlRow);
			}
			if (rec.directorDecision && typeof rec.directorDecision === "object") {
				directorDecisions.push(rec.directorDecision as RawSqlRow);
			}
			if (rec.directorLines && typeof rec.directorLines === "object") {
				directorLines.push(rec.directorLines as RawSqlRow);
			}
			if (rec.directorNotes && typeof rec.directorNotes === "object") {
				directorNotes.push(rec.directorNotes as RawSqlRow);
			}
			plotNotes.push(...asArray(rec.plotNotes));
			storyBlueprints.push(...asArray(rec.storyBlueprints));
			blueprintSuggestions.push(...asArray(rec.blueprintSuggestions));
			memoryEvents.push(...asArray(rec.memoryEvents));
			memoryEventQuotes.push(...asArray(rec.memoryEventQuotes));
			summaries.push(...asArray(rec.summaries));
			chapterCompressions.push(...asArray(rec.chapterCompressions));
			if (rec.sceneLog && typeof rec.sceneLog === "object") {
				sceneLogs.push(rec.sceneLog as RawSqlRow);
			}
			if (rec.sceneArchive && typeof rec.sceneArchive === "object") {
				sceneArchives.push(rec.sceneArchive as RawSqlRow);
			}
			if (rec.sceneControl && typeof rec.sceneControl === "object") {
				sceneControls.push(rec.sceneControl as RawSqlRow);
			}
			preferenceEvents.push(...asArray(rec.preferenceEvents));
			notebookVersions.push(...asArray(rec.notebookVersions));
			rawNodeImages.push(
				...asArray(rec.nodeImages).map(
					(img) => img as RawSqlRow & { archivePath?: string | null },
				),
			);
		}
	}

	const nodeIdMap = new Map<string, string>();
	for (const node of nodes) {
		nodeIdMap.set(String(node.id), randomUUID());
	}
	const entityIdMap = new Map<string, string>();
	for (const entity of entities) {
		entityIdMap.set(String(entity.id), randomUUID());
	}

	// 将故事包内媒体文件写入媒体目录；事务失败时统一清理。
	const createdDiskFiles: string[] = [];
	const packMediaTag = randomUUID().slice(0, 12);
	const writePackMedia = (archivePath: string, relDest: string): string => {
		assertSafeArchiveEntryPath(archivePath);
		const bytes = entries[archivePath];
		if (bytes === undefined) {
			throw new Error(`故事包缺少媒体文件：${archivePath}`);
		}
		const target = resolve(options.imagesMediaDir, relDest);
		if (!isInsideDir(options.imagesMediaDir, target)) {
			throw new Error(`媒体目标路径越界：${relDest}`);
		}
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, bytes);
		createdDiskFiles.push(target);
		return relDest;
	};

	const storyMediaRows: RawSqlRow[] = [];
	const nodeImageRows: RawSqlRow[] = [];
	const archiveToNodeImgFile = new Map<string, string>();
	try {
		for (const item of manifest.media ?? []) {
			if (item.kind === "story-media") {
				const ext = extFromMediaType(item.mediaType);
				const destRel = `story-media/pack-${packMediaTag}/${safeSlug(item.slot ?? "media", "media")}-${safeSlug(item.name ?? "item", "item")}.${ext}`;
				writePackMedia(item.archivePath, destRel);
				storyMediaRows.push({
					story_id: "",
					slot: item.slot ?? "cover",
					name: item.name ?? "cover",
					file_name: destRel,
					media_type: item.mediaType,
					byte_size:
						item.byteSize ?? entries[item.archivePath]?.byteLength ?? 1,
					created_at: item.createdAt,
				});
			}
		}
		for (const rawImg of rawNodeImages) {
			const { archivePath, ...rest } = rawImg;
			let fileName = rest.file_name;
			if (typeof archivePath === "string" && archivePath.length > 0) {
				let mapped = archiveToNodeImgFile.get(archivePath);
				if (mapped === undefined) {
					const base = archivePath.split("/").pop() ?? "img.png";
					mapped = `pack-${packMediaTag}/${base}`;
					writePackMedia(archivePath, mapped);
					archiveToNodeImgFile.set(archivePath, mapped);
				}
				fileName = mapped;
			}
			nodeImageRows.push({ ...rest, file_name: fileName ?? null });
		}

		const snapshot: StoryPackDbSnapshot = {
			schemaVersion: manifest.schemaVersion,
			story: {
				id: manifest.story.originalId,
				title: manifest.story.title,
				createdAt: manifest.story.createdAt,
				headNodeId: manifest.story.headNodeId,
				headRevision: manifest.story.headRevision,
				archivedAt: manifest.story.archivedAt,
			},
			storySettings: (world.storySettings as RawSqlRow | null) ?? null,
			contextTemplate: (world.contextTemplate as RawSqlRow | null) ?? null,
			imageWorkflows: asArray(world.imageWorkflows),
			storyKv: [...asArray(world.storyKv), ...writingKv],
			worldAxioms: asArray(world.worldAxioms),
			entities,
			entityAliases,
			entityProfiles,
			entityRelations: asArray(relations.relations),
			openThreads: asArray(relations.openThreads),
			npcAgendas: asArray(relations.npcAgendas),
			pendingWorldBeats: asArray(relations.pendingWorldBeats),
			storyRules: asArray(rules.storyRules),
			loreEntries: asArray(rules.loreEntries),
			importAuditEntries: asArray(rules.importAuditEntries),
			blueprintBaselines: asArray(rules.blueprintBaselines),
			sandboxRejections: asArray(rules.sandboxRejections),
			directorMutedLines: asArray(rules.directorMutedLines),
			characterVisualProfiles,
			characterOutfits: asArray(world.characterOutfits),
			tagLibraryEntries: asArray(world.tagLibraryEntries),
			storyMedia: storyMediaRows,
			playerEdits: asArray(edits.playerEdits),
			memoryRejections: asArray(edits.memoryRejections),
			openingPacks: asArray(world.openingPacks),
			openingCandidates: asArray(world.openingCandidates),
			nodes,
			nodeMetadata,
			stateDiffs,
			ledgerSettlements,
			ledgerChangeCards,
			traces,
			directorDecisions,
			directorLines,
			directorNotes,
			plotNotes,
			storyBlueprints,
			blueprintSuggestions,
			memoryEvents,
			memoryEventQuotes,
			summaries,
			chapterCompressions,
			sceneLogs,
			sceneArchives,
			sceneControls,
			preferenceEvents,
			notebookVersions,
			nodeImages: nodeImageRows,
			sandboxStorage: manifest.sandboxStorage?.entries ?? [],
		};

		const sections = options.sections ?? [];
		const imported = store.importStoryPackSnapshot(snapshot, {
			...(options.titleOverride === undefined
				? {}
				: { titleOverride: options.titleOverride }),
			nodeIdMap,
			entityIdMap,
			...(sections.length === 0
				? {}
				: {
						onImported: (ports, importedStoryId) => {
							for (const section of sections) {
								section.importSection({
									db: ports.sqlite,
									storyId: importedStoryId,
									worldData: world,
									files: entries,
									nodeIdMap,
									entityIdMap,
								});
							}
						},
					}),
		});
		return {
			...imported,
			counts: {
				nodes: nodes.length,
				entities: entities.length,
				axioms: snapshot.worldAxioms.length,
				rules: snapshot.storyRules.length,
				playerEdits: snapshot.playerEdits.length,
				mediaFiles: storyMediaRows.length + archiveToNodeImgFile.size,
			},
		};
	} catch (error) {
		for (const file of createdDiskFiles) {
			if (existsSync(file)) {
				try {
					rmSync(file, { force: true });
				} catch {
					// 忽略回滚清理错误。
				}
			}
		}
		throw error;
	}
}

export const DEFAULT_CORE_STORY_PACK_CODEC: StoryPackContentCodec<StoryStore> =
	{
		exportPack(store, storyId, options) {
			return exportStoryPack(store, storyId, options);
		},
		importPack(store, zipBytes, options) {
			return importStoryPack(store, zipBytes, options);
		},
	};
