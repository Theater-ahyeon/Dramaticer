import { strToU8, zipSync } from "fflate";
import {
	type LedgerClue,
	type LedgerRelation,
	listLedgerEntities,
} from "../ledger/read.js";
import { readMemorySecrets } from "../memory/epistemic.js";
import { readNotebookPages } from "../memory/notebook.js";
import { indexPath } from "../memory/view-shared.js";
import { compileWikiPages } from "../memory/view-wiki.js";
import { assertSafeArchiveEntryPath } from "../store/backup.js";
import type { StoryStore } from "../store/story-store.js";
import {
	ENTITY_KIND_FOLDERS,
	ENTITY_KIND_ORDER,
	type ObsidianWikiExportInput,
	type ResolvedEntityNote,
	buildLinkTargets,
	renderCluesMarkdown,
	renderEntityNoteMarkdown,
	renderEventsMarkdown,
	renderIndexMarkdown,
	renderRelationsMarkdown,
	renderSecretsMarkdown,
	unifyRelations,
} from "./wiki-obsidian-render.js";

export type { ObsidianWikiExportInput };

export interface ObsidianWikiExportOutput {
	readonly fileName: string;
	readonly mediaType: "application/zip";
	readonly entryCount: number;
	readonly bytes: Uint8Array;
}

const DEFAULT_EXPORTED_ISO = "2026-01-01T00:00:00Z";
const FILE_NAME_ILLEGAL_RE = /[\\/:*?"<>|[\]#^]/g;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function sanitizeSegment(raw: string, fallback: string): string {
	let out = "";
	for (let i = 0; i < raw.length; i += 1) {
		const code = raw.charCodeAt(i);
		out += code < 0x20 || code === 0x7f ? " " : (raw[i] ?? "");
	}
	const cleaned = out
		.replace(FILE_NAME_ILLEGAL_RE, "_")
		.replace(/\s+/g, " ")
		.replace(/^\.+|\.+$/g, "")
		.trim()
		.slice(0, 80);
	if (cleaned.length === 0 || WINDOWS_RESERVED_RE.test(cleaned)) {
		return fallback;
	}
	return cleaned;
}

/** 生成跨平台安全的 Obsidian 百科 ZIP 下载文件名。 */
export function buildObsidianWikiFileName(
	storyTitle: string,
	storyId: string,
): string {
	const fromTitle = sanitizeSegment(storyTitle, "");
	const fromId = sanitizeSegment(storyId, "");
	const stem =
		fromTitle.length > 0 ? fromTitle : fromId.length > 0 ? fromId : "story";
	return `${stem}-wiki-obsidian.zip`;
}

function formatIso(iso: string | undefined): string {
	if (!iso) return DEFAULT_EXPORTED_ISO;
	const parsed = Date.parse(iso);
	if (!Number.isFinite(parsed)) return DEFAULT_EXPORTED_ISO;
	return `${new Date(parsed).toISOString().slice(0, 19)}Z`;
}

function buildResolvedEntityNotes(
	input: ObsidianWikiExportInput,
): ResolvedEntityNote[] {
	const profileById = new Map(
		input.entityProfiles.map((p) => [p.entityId, p] as const),
	);
	const wikiById = new Map(input.wikiPages.map((p) => [p.id, p] as const));
	const notebookById = new Map(
		input.notebookPages.map((p) => [p.entityId, p] as const),
	);
	const usedStems = new Set<string>([
		"INDEX",
		"关系总览",
		"线索与伏笔",
		"事件时间线",
		"秘密与认知",
	]);
	const sortedEntities = [...input.entities].sort((a, b) => {
		const ka = ENTITY_KIND_ORDER.indexOf(a.kind);
		const kb = ENTITY_KIND_ORDER.indexOf(b.kind);
		if (ka !== kb) return ka - kb;
		return a.name.localeCompare(b.name, "zh-CN");
	});
	const notes: ResolvedEntityNote[] = [];
	for (const entity of sortedEntities) {
		const folder = ENTITY_KIND_FOLDERS[entity.kind] ?? "设定";
		const baseStem = sanitizeSegment(entity.name, `entity-${entity.id}`);
		let noteStem = baseStem;
		if (usedStems.has(noteStem.toLowerCase())) {
			const withFolder = `${baseStem}（${folder}）`;
			if (!usedStems.has(withFolder.toLowerCase())) {
				noteStem = withFolder;
			} else {
				let seq = 2;
				while (usedStems.has(`${baseStem} (${seq})`.toLowerCase())) {
					seq += 1;
				}
				noteStem = `${baseStem} (${seq})`;
			}
		}
		usedStems.add(noteStem.toLowerCase());
		notes.push({
			entity,
			folder,
			noteStem,
			archivePath: assertSafeArchiveEntryPath(`${folder}/${noteStem}.md`),
			profile: profileById.get(entity.id),
			wiki: wikiById.get(entity.id),
			notebook: notebookById.get(entity.id),
		});
	}
	return notes;
}

/**
 * 纯领域 Obsidian 友好 Markdown 百科 ZIP 构造器（零 I/O、零新增依赖、严守 I2）。
 */
export function buildObsidianWikiZip(
	input: ObsidianWikiExportInput,
): ObsidianWikiExportOutput {
	const exportedIso = formatIso(input.exportedAt);
	const notes = buildResolvedEntityNotes(input);
	const noteById = new Map(notes.map((n) => [n.entity.id, n] as const));
	const noteByName = new Map<string, ResolvedEntityNote>();
	for (const note of notes) {
		noteByName.set(note.entity.name.trim().toLowerCase(), note);
		for (const alias of note.entity.aliases) {
			const key = alias.trim().toLowerCase();
			if (key.length > 0 && !noteByName.has(key)) {
				noteByName.set(key, note);
			}
		}
	}
	const targets = buildLinkTargets(notes);
	const relations = unifyRelations(input, noteById, noteByName);
	const clueCount =
		input.openClues.length + input.openThreads.length + input.plotNotes.length;

	const entries: Record<string, Uint8Array> = {};
	entries[assertSafeArchiveEntryPath("INDEX.md")] = strToU8(
		renderIndexMarkdown(input, exportedIso, notes, relations.length, clueCount),
	);
	for (const note of notes) {
		entries[note.archivePath] = strToU8(
			renderEntityNoteMarkdown(
				note,
				relations,
				targets,
				input.storyId,
				exportedIso,
			),
		);
	}
	entries[assertSafeArchiveEntryPath("关系/关系总览.md")] = strToU8(
		renderRelationsMarkdown(
			input.storyTitle,
			input.storyId,
			exportedIso,
			relations,
			targets,
		),
	);
	entries[assertSafeArchiveEntryPath("线索/线索与伏笔.md")] = strToU8(
		renderCluesMarkdown(input, exportedIso, noteById, noteByName, targets),
	);
	entries[assertSafeArchiveEntryPath("事件/事件时间线.md")] = strToU8(
		renderEventsMarkdown(input, exportedIso, noteById, noteByName, targets),
	);
	if (input.secrets.length > 0) {
		entries[assertSafeArchiveEntryPath("线索/秘密与认知.md")] = strToU8(
			renderSecretsMarkdown(input, exportedIso, noteById, noteByName, targets),
		);
	}
	return {
		fileName: buildObsidianWikiFileName(input.storyTitle, input.storyId),
		mediaType: "application/zip",
		entryCount: Object.keys(entries).length,
		bytes: zipSync(entries, { level: 6 }),
	};
}

/** 从 `StoryStore` 读取故事记忆百科并打包为 Obsidian Markdown 目录 ZIP。 */
export function exportStoryWikiObsidianZip(
	store: StoryStore,
	storyId: string,
	options: { readonly nodeId?: string; readonly exportedAt?: string } = {},
): ObsidianWikiExportOutput {
	const story = store.getStory(storyId);
	if (story === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const anchor = options.nodeId ?? store.getHead(storyId)?.id ?? null;
	if (anchor !== null) {
		const node = store.getNode(anchor);
		if (node === null || node.storyId !== storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${anchor}`);
		}
	}
	const floorOfNode =
		anchor === null
			? new Map<string, number>()
			: indexPath(store, anchor).floorOf;
	const entities = store.listEntities(storyId);
	const entityProfiles = store.listEntityProfiles(storyId);
	const wikiPages =
		anchor === null ? [] : compileWikiPages(store, storyId, anchor);
	const notebookPages = readNotebookPages(store, storyId, anchor);
	const codexRelations = store.listEntityRelations(storyId);
	let ledgerRelations: readonly LedgerRelation[] = [];
	let openClues: readonly LedgerClue[] = [];
	if (anchor !== null) {
		try {
			const ledger = listLedgerEntities(store, anchor);
			ledgerRelations = ledger.relations;
			openClues = ledger.openClues;
		} catch {
			// 台账存在自定义非标准形状时容错跳过，不阻断百科导出。
		}
	}
	const events =
		anchor === null ? [] : store.getEventsForPath(anchor, { limit: 1000 });
	const eventQuotes = store.getMemoryEventQuotes(storyId);
	const openThreads = store.listOpenThreads(storyId);
	const plotNotes = store.getOpenPlotNotes(storyId);
	const secrets = readMemorySecrets(store, storyId, anchor);

	return buildObsidianWikiZip({
		storyId: story.id,
		storyTitle: story.title,
		exportedAt: options.exportedAt ?? new Date().toISOString(),
		entities,
		entityProfiles,
		wikiPages,
		notebookPages,
		codexRelations,
		ledgerRelations,
		events,
		eventQuotes,
		floorOfNode,
		openClues,
		openThreads,
		plotNotes,
		secrets,
	});
}
