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
import { parseSkillMarkdownDocument } from "../domain/declarative-parsers.js";
import { normalizeEntityName } from "../domain/entity.js";
import type {
	StoryPackContentCodec,
	StoryPackExportOutput,
	StoryPackImportOutcome,
	StoryPackManifest,
	StoryPackSectionCodec,
} from "../domain/host-extensions.js";
import type { SandboxStorageScope } from "../domain/sandbox.js";
import { isStorySandboxGrant } from "../sandbox/story-sandbox.js";
import {
	STORY_SKILLS_KV_KEY,
	type StoredStorySkill,
	buildStoredStorySkill,
	readStorySkills,
	serializeStoredStorySkill,
} from "../settings/skills.js";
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
	const storyMediaManifest: StoryPackManifest["media"][number][] = [];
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

	const mediaBlobRows = new Map(
		(snap.mediaBlobs ?? []).map((row) => [String(row.id), row]),
	);
	const supplementalMediaIds = (snap.mediaBlobIds ?? []).filter(
		(id) => !mediaBlobRows.has(id),
	);
	for (const blob of store.listMediaBlobsByIds(supplementalMediaIds)) {
		mediaBlobRows.set(blob.id, {
			id: blob.id,
			sha256: blob.sha256,
			mime_type: blob.mimeType,
			byte_size: blob.byteSize,
			kind: blob.kind,
			filename: blob.filename,
			created_at: blob.createdAt,
		});
	}
	const mediaBlobManifest: StoryPackManifest["media"][number][] = [];
	for (const row of mediaBlobRows.values()) {
		const id = String(row.id);
		const sha256 = String(row.sha256);
		const content = store.readMediaBlobContent(id);
		const archivePath = `media/blobs/${sha256.slice(0, 2)}/${sha256}`;
		assertSafeArchiveEntryPath(archivePath);
		entries[archivePath] = content;
		mediaBlobManifest.push({
			kind: "media-blob",
			archivePath,
			blobId: id,
			sha256,
			mediaType: String(row.mime_type),
			byteSize: Number(row.byte_size),
			createdAt: String(row.created_at),
		});
	}

	for (const row of snap.storyMedia) {
		const relFile = String(row.file_name);
		const slot = String(row.slot);
		const name = String(row.name);
		const mediaType = String(row.media_type);
		const ext = extFromMediaType(mediaType);
		const archivePath = `media/story-media/${safeSlug(slot, "media")}-${safeSlug(name, "item")}.${ext}`;
		if (addMediaFile(relFile, archivePath)) {
			storyMediaManifest.push({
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

	const writingKv: RawSqlRow[] = [];
	const nonWritingKv: RawSqlRow[] = [];
	for (const kv of snap.storyKv) {
		const key = String(kv.key);
		if (key === STORY_SKILLS_KV_KEY || isStorySandboxGrant(key)) continue;
		if (key.startsWith("writing.")) writingKv.push(kv);
		else nonWritingKv.push(kv);
	}

	const worldData: Record<string, unknown> = {
		worldAxioms: snap.worldAxioms,
		storyKv: nonWritingKv,
		storySettings: snap.storySettings,
		contextTemplate: snap.contextTemplate,
		openingPacks: snap.openingPacks,
		openingCandidates: snap.openingCandidates,
		pluginInstallations: snap.pluginInstallations ?? [],
		boundWritingPreset: snap.boundWritingPreset ?? null,
		loreLibraryLinks: snap.loreLibraryLinks ?? [],
		loreLibraries: snap.loreLibraries ?? [],
		characterProfiles: snap.characterProfiles ?? [],
		textTransforms: snap.textTransforms ?? [],
		storyCastMembers: snap.storyCastMembers ?? [],
		directorCandidateActions: snap.directorCandidateActions ?? [],
		mediaBlobs: [...mediaBlobRows.values()],
	};
	const extraMediaManifest: StoryPackManifest["media"][number][] = [];
	const entityFrontmatterByCharacter: Record<
		string,
		Record<string, unknown>
	> = {};
	const timelineExtrasByNodeId: Record<string, Record<string, unknown>> = {};
	for (const section of options.sections ?? []) {
		const exportedSection = section.exportSection({
			db: store.extensionDb,
			storyId,
			imagesMediaDir: options.imagesMediaDir,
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
		if (exportedSection.mediaEntries !== undefined) {
			extraMediaManifest.push(...exportedSection.mediaEntries);
		}
		if (exportedSection.entityFrontmatterByCharacter !== undefined) {
			for (const [charName, extras] of Object.entries(
				exportedSection.entityFrontmatterByCharacter,
			)) {
				entityFrontmatterByCharacter[charName] = {
					...(entityFrontmatterByCharacter[charName] ?? {}),
					...extras,
				};
			}
		}
		if (exportedSection.timelineEntriesByNodeId !== undefined) {
			for (const [nid, extras] of Object.entries(
				exportedSection.timelineEntriesByNodeId,
			)) {
				timelineExtrasByNodeId[nid] = {
					...(timelineExtrasByNodeId[nid] ?? {}),
					...extras,
				};
			}
		}
	}
	const mediaManifest = [
		...mediaBlobManifest,
		...storyMediaManifest,
		...extraMediaManifest,
	];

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
			...(snap.story.cardId === undefined ? {} : { cardId: snap.story.cardId }),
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
	for (const entity of snap.entities) {
		const eid = String(entity.id);
		const shortId = eid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "ent";
		const slug = safeSlug(String(entity.name), "entity");
		const entryPath = `entities/${slug}-${shortId}.md`;
		assertSafeArchiveEntryPath(entryPath);
		const frontmatterExtras = entityFrontmatterByCharacter[String(entity.name)];
		entries[entryPath] = utf8Encode(
			serializeEntityMarkdown({
				entity,
				aliases: aliasesByEntity.get(eid) ?? [],
				profile: profileByEntity.get(eid) ?? null,
				...(frontmatterExtras === undefined ? {} : { frontmatterExtras }),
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

	const storySkills = readStorySkills(store, storyId);
	const usedSkillPaths = new Set<string>();
	for (const skill of storySkills) {
		const baseSlug = safeSlug(skill.id, "skill");
		let entryPath = `skills/${baseSlug}.md`;
		let suffix = 2;
		while (usedSkillPaths.has(entryPath)) {
			entryPath = `skills/${baseSlug}-${suffix}.md`;
			suffix += 1;
		}
		usedSkillPaths.add(entryPath);
		assertSafeArchiveEntryPath(entryPath);
		const skillFrontmatter: Record<string, unknown> = {
			id: skill.id,
			version: skill.version,
			name: skill.name,
			description: skill.description,
			audience: skill.audience,
			...(skill.bannedWords.length > 0
				? { bannedWords: [...skill.bannedWords] }
				: {}),
			enabled: skill.enabled,
			source: skill.source,
		};
		entries[entryPath] = utf8Encode(
			formatFrontmatter(skillFrontmatter, skill.content),
		);
	}

	entries["player-edits.yaml"] = utf8Encode(
		stringifyYaml({
			playerEdits: snap.playerEdits,
			memoryRejections: snap.memoryRejections,
		}),
	);

	entries["direction-plan.yaml"] = utf8Encode(
		stringifyYaml({
			storyArcs: snap.storyArcs ?? [],
			storySequences: snap.storySequences ?? [],
			storyBeats: snap.storyBeats ?? [],
			directorBeatStates: snap.directorBeatStates ?? [],
			storyDirectorBits: snap.storyDirectorBits ?? [],
			storyDirectorBitJudgments: snap.storyDirectorBitJudgments ?? [],
			directorChapterReviews: snap.directorChapterReviews ?? [],
		}),
	);

	const metaByNode = oneByKey(snap.nodeMetadata, "node_id");
	const flagsByNode = oneByKey(snap.nodeFlags ?? [], "node_id");
	const attachmentsByNode = groupByKey(snap.nodeAttachments ?? [], "node_id");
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
	const wikiRevByNode = groupByKey(snap.worldWikiRevisions ?? [], "node_id");

	const timelineLines = snap.nodes.map((node) => {
		const nid = String(node.id);
		const events = eventsByNode.get(nid) ?? [];
		const quotes = events
			.map((ev) => quoteByEvent.get(String(ev.id)))
			.filter((q): q is RawSqlRow => q !== undefined);
		const sectionExtras = timelineExtrasByNodeId[nid] ?? {};
		const wikiRevs = wikiRevByNode.get(nid) ?? [];
		const nodeFlags = flagsByNode.get(nid) ?? null;
		const nodeAttachments = attachmentsByNode.get(nid) ?? [];
		return JSON.stringify({
			node,
			metadata: metaByNode.get(nid) ?? null,
			...(nodeFlags === null ? {} : { nodeFlags }),
			...(nodeAttachments.length > 0 ? { nodeAttachments } : {}),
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
			...(wikiRevs.length > 0 ? { worldWikiRevisions: wikiRevs } : {}),
			...sectionExtras,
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
	const directionPlanRaw = entries["direction-plan.yaml"];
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
	const directionPlan = (
		directionPlanRaw ? parseYaml(utf8Decode(directionPlanRaw)) : {}
	) as Record<string, unknown>;
	const styleData = styleRaw ? splitFrontmatter(utf8Decode(styleRaw)).data : {};
	const writingKv = asArray(styleData.writingKv);

	const importedSkills: StoredStorySkill[] = [];
	const skillPaths = Object.keys(entries)
		.filter((name) => name.startsWith("skills/") && name.endsWith(".md"))
		.sort();
	for (const p of skillPaths) {
		const doc = parseSkillMarkdownDocument(
			utf8Decode(entries[p] as Uint8Array),
		);
		const nowIso = new Date().toISOString();
		importedSkills.push(
			buildStoredStorySkill({
				plugin: doc.plugin,
				source: doc.source ?? "pack",
				enabled: doc.enabled ?? true,
				installedAt: nowIso,
				updatedAt: nowIso,
			}),
		);
	}
	const storyKv = asArray(world.storyKv)
		.filter(
			(kv) => skillPaths.length === 0 || String(kv.key) !== STORY_SKILLS_KV_KEY,
		)
		.concat(writingKv);
	if (importedSkills.length > 0) {
		storyKv.push({
			story_id: "",
			key: STORY_SKILLS_KV_KEY,
			value: JSON.stringify(importedSkills.map(serializeStoredStorySkill)),
			updated_at: new Date().toISOString(),
		});
	}

	const entities: RawSqlRow[] = [];
	const entityAliases: RawSqlRow[] = [];
	const entityProfiles: RawSqlRow[] = [];
	const entityVisualProfiles: RawSqlRow[] = [];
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
			entityVisualProfiles.push(parsed.visualProfile);
		}
	}

	const nodes: RawSqlRow[] = [];
	const nodeMetadata: RawSqlRow[] = [];
	const nodeFlags: RawSqlRow[] = [];
	const nodeAttachments: RawSqlRow[] = [];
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
	const worldWikiRevisions: RawSqlRow[] = [
		...asArray(world.worldWikiRevisions),
	];
	const timelineRecords: Record<string, unknown>[] = [];

	const timelineText = utf8Decode(timelineRaw).trim();
	if (timelineText.length > 0) {
		for (const line of timelineText.split("\n")) {
			if (line.trim().length === 0) continue;
			const rec = JSON.parse(line) as Record<string, unknown>;
			timelineRecords.push(rec);
			if (rec.node !== null && typeof rec.node === "object") {
				nodes.push(rec.node as RawSqlRow);
			}
			if (rec.metadata && typeof rec.metadata === "object") {
				nodeMetadata.push(rec.metadata as RawSqlRow);
			}
			if (rec.nodeFlags && typeof rec.nodeFlags === "object") {
				nodeFlags.push(rec.nodeFlags as RawSqlRow);
			}
			nodeAttachments.push(...asArray(rec.nodeAttachments));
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
			worldWikiRevisions.push(...asArray(rec.worldWikiRevisions));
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
	const mediaBlobContents = new Map<string, Uint8Array>();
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
	try {
		for (const item of manifest.media ?? []) {
			if (item.kind === "media-blob") {
				assertSafeArchiveEntryPath(item.archivePath);
				const bytes = entries[item.archivePath];
				if (bytes === undefined) {
					throw new Error(`故事包缺少媒体文件：${item.archivePath}`);
				}
				if (
					typeof item.blobId !== "string" ||
					typeof item.sha256 !== "string" ||
					createHash("sha256").update(bytes).digest("hex") !== item.sha256
				) {
					throw new Error(`故事包媒体校验失败：${item.archivePath}`);
				}
				mediaBlobContents.set(item.blobId, bytes);
				mediaBlobContents.set(item.sha256, bytes);
			} else if (item.kind === "story-media") {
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

		const snapshot: StoryPackDbSnapshot = {
			schemaVersion: manifest.schemaVersion,
			story: {
				id: manifest.story.originalId,
				title: manifest.story.title,
				createdAt: manifest.story.createdAt,
				headNodeId: manifest.story.headNodeId,
				headRevision: manifest.story.headRevision,
				archivedAt: manifest.story.archivedAt,
				...(manifest.story.cardId === undefined
					? {}
					: { cardId: manifest.story.cardId }),
			},
			loreLibraryLinks: asArray(world.loreLibraryLinks),
			loreLibraries: asArray(world.loreLibraries),
			characterProfiles: asArray(world.characterProfiles),
			textTransforms: asArray(world.textTransforms),
			storyCastMembers: asArray(world.storyCastMembers),
			mediaBlobs: asArray(world.mediaBlobs),
			mediaBlobContents,
			storySettings: (world.storySettings as RawSqlRow | null) ?? null,
			contextTemplate: (world.contextTemplate as RawSqlRow | null) ?? null,
			storyKv: storyKv.filter((kv) => !isStorySandboxGrant(String(kv.key))),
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
			storyMedia: storyMediaRows,
			playerEdits: asArray(edits.playerEdits),
			memoryRejections: asArray(edits.memoryRejections),
			openingPacks: asArray(world.openingPacks),
			openingCandidates: asArray(world.openingCandidates),
			nodes,
			nodeMetadata,
			nodeFlags,
			nodeAttachments,
			stateDiffs,
			ledgerSettlements,
			ledgerChangeCards,
			traces,
			directorDecisions,
			directorCandidateActions: asArray(world.directorCandidateActions),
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
			sandboxStorage: (manifest.sandboxStorage?.entries ?? []).map((item) => ({
				...item,
				scopeKind: (item.scopeKind ?? item.scope) as SandboxStorageScope,
				nodeId: typeof item.nodeId === "string" ? item.nodeId : null,
				scriptId: typeof item.scriptId === "string" ? item.scriptId : null,
			})),
			storyArcs: asArray(directionPlan.storyArcs),
			storySequences: asArray(directionPlan.storySequences),
			storyBeats: asArray(directionPlan.storyBeats),
			directorBeatStates: asArray(directionPlan.directorBeatStates),
			storyDirectorBits: asArray(directionPlan.storyDirectorBits),
			storyDirectorBitJudgments: asArray(
				directionPlan.storyDirectorBitJudgments,
			),
			worldWikiRevisions,
			directorChapterReviews: asArray(directionPlan.directorChapterReviews),
			pluginInstallations: asArray(world.pluginInstallations),
			boundWritingPreset:
				world.boundWritingPreset !== null &&
				typeof world.boundWritingPreset === "object" &&
				!Array.isArray(world.boundWritingPreset)
					? (world.boundWritingPreset as RawSqlRow)
					: null,
		};

		const sections = options.sections ?? [];
		let sectionImportedMedia = 0;
		const imported = store.importStoryPackSnapshot(snapshot, {
			...(options.titleOverride === undefined
				? {}
				: { titleOverride: options.titleOverride }),
			nodeIdMap,
			entityIdMap,
			mediaBlobContents,
			...(sections.length === 0
				? {}
				: {
						onImported: (ports, importedStoryId) => {
							for (const section of sections) {
								const outcome = section.importSection({
									db: ports.sqlite,
									storyId: importedStoryId,
									worldData: world,
									files: entries,
									nodeIdMap,
									entityIdMap,
									imagesMediaDir: options.imagesMediaDir,
									packMediaTag,
									trackCreatedFile: (diskPath) => {
										createdDiskFiles.push(diskPath);
									},
									entityVisualProfiles,
									timelineRecords,
									manifestMedia: manifest.media,
								});
								sectionImportedMedia += outcome?.importedMediaFiles ?? 0;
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
				mediaFiles:
					(snapshot.mediaBlobs?.length ?? 0) +
					storyMediaRows.length +
					sectionImportedMedia,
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
