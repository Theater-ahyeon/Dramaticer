import { randomUUID } from "node:crypto";
import { isJsonObject } from "../json.js";
import { ALL_STORY_REVISION_KEYS } from "../store/revisions.js";
import type {
	RawSqlRow,
	StoryPackDbSnapshot,
} from "../store/story-pack-snapshot.js";
import type { StoryStore } from "../store/story-store.js";
import type { Story } from "../timeline.js";

/** 同世界开新局在 `story_kv` 中记录来源世界回链的键名（零 DDL 迁移，随故事包备份导出）。 */
export const STORY_WORLD_ORIGIN_KV_KEY = "story.world_origin";

/** 新故事记录的来源世界回链信息。 */
export interface StoryWorldOrigin {
	readonly storyId: string;
	readonly storyTitle: string;
	readonly clonedAt: string;
	readonly includeLore: boolean;
}

export interface CloneStoryWorldInput {
	readonly sourceStoryId: string;
	/** 可选自定义新故事标题；省略或空白时默认 `<原故事标题>（新局）`。 */
	readonly title?: string;
	/** 是否一并带入世界设定（`lore_entries` 及导入审计）；默认 `true`。 */
	readonly includeLore?: boolean;
	/** 可选时间戳（便于确定性测试）；缺省取当前 UTC ISO 时间。 */
	readonly clonedAt?: string;
}

export interface CloneStoryWorldSummary {
	readonly axioms: number;
	readonly entities: number;
	readonly profiles: number;
	readonly relations: number;
	readonly loreEntries: number;
	readonly mediaFiles: number;
	readonly openingCandidates: number;
	readonly rules: number;
}

export interface CloneStoryWorldResult {
	readonly story: Story & {
		readonly headNodeId: string | null;
		readonly headRevision: number;
	};
	readonly origin: StoryWorldOrigin;
	readonly summary: CloneStoryWorldSummary;
	readonly remappedEntityIds: Readonly<Record<string, string>>;
}

const DROPPED_EXACT_KV_KEYS: ReadonlySet<string> = new Set([
	...ALL_STORY_REVISION_KEYS,
	"story.fork_origin",
	STORY_WORLD_ORIGIN_KV_KEY,
	"story.checkpoints",
	"story.library_meta",
	"background.auto_retries",
	"background.budget_events",
	"context.reinject_once",
	"memory.rolling_archives",
	"memory.pending_chapter_archive",
	"pinnedLines",
	"sandbox.hiddenNodes",
	"sandbox.promptInjections",
]);

const DROPPED_KV_PREFIXES: readonly string[] = [
	"prepared:",
	"planReview:",
	"memory.base_profile_dirty:",
	"memory.scene_motivations:",
];

const LORE_ONLY_KV_KEYS: ReadonlySet<string> = new Set([
	"lore.migrated_entries",
	"import.audit_warnings",
]);

function filterWorldTemplateStoryKv(
	rows: readonly RawSqlRow[],
	includeLore: boolean,
): RawSqlRow[] {
	const out: RawSqlRow[] = [];
	for (const row of rows) {
		const key = typeof row.key === "string" ? row.key : "";
		if (key.length === 0 || DROPPED_EXACT_KV_KEYS.has(key)) continue;
		if (DROPPED_KV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
		if (!includeLore && LORE_ONLY_KV_KEYS.has(key)) continue;
		out.push(row);
	}
	return out;
}

function buildWorldTemplateSnapshot(
	snapshot: StoryPackDbSnapshot,
	options: {
		readonly includeLore: boolean;
		readonly clonedAt: string;
	},
): StoryPackDbSnapshot {
	const { includeLore, clonedAt } = options;

	// 保留世界级关系图谱，清空指向旧楼层的 anchor_node_id 以满足外键约束。
	const entityRelations = snapshot.entityRelations.map((row) => ({
		...row,
		anchor_node_id: null,
	}));

	// 仅保留世界观初始未锚定楼层的开放伏笔，丢弃旧故事推进产生的伏笔。
	const openThreads = snapshot.openThreads
		.filter((row) => row.source_node_id === null && row.status === "open")
		.map((row) => ({
			...row,
			source_node_id: null,
			resolved_node_id: null,
		}));

	// 保留角色初始议程但重置旧局推进锚点与时钟。
	const npcAgendas = snapshot.npcAgendas.map((row) => ({
		...row,
		last_advanced_node_id: null,
		...(Object.hasOwn(row, "last_tick_node_id")
			? { last_tick_node_id: null }
			: {}),
		...(Object.hasOwn(row, "clock_ticks") ? { clock_ticks: 0 } : {}),
	}));

	// 保留开场包并置空旧楼层引用；开场候选全部重置为待选状态。
	const openingPacks = snapshot.openingPacks.map((row) => ({
		...row,
		source_node_id: null,
	}));
	const openingCandidates = snapshot.openingCandidates.map((row) => ({
		...row,
		status: "pending",
	}));

	// 若携带世界书，仅保留无楼层锚定的世界书编辑覆盖（target 在写库时随 loreIdMap 重映射）。
	const playerEdits = includeLore
		? snapshot.playerEdits.filter(
				(row) =>
					row.kind === "lore" &&
					(row.node_id === null || row.node_id === undefined),
			)
		: [];

	return {
		...snapshot,
		story: {
			...snapshot.story,
			createdAt: clonedAt,
			headNodeId: null,
			headRevision: 0,
			archivedAt: null,
		},
		storyKv: filterWorldTemplateStoryKv(snapshot.storyKv, includeLore),
		worldAxioms: snapshot.worldAxioms,
		entities: snapshot.entities,
		entityAliases: snapshot.entityAliases,
		entityProfiles: snapshot.entityProfiles,
		entityRelations,
		openThreads,
		npcAgendas,
		pendingWorldBeats: [],
		storyRules: snapshot.storyRules,
		loreEntries: includeLore ? snapshot.loreEntries : [],
		importAuditEntries: includeLore ? snapshot.importAuditEntries : [],
		blueprintBaselines: [],
		sandboxRejections: [],
		directorMutedLines: [],
		storyMedia: snapshot.storyMedia,
		playerEdits,
		memoryRejections: [],
		openingPacks,
		openingCandidates,
		nodes: [],
		nodeMetadata: [],
		stateDiffs: [],
		ledgerSettlements: [],
		ledgerChangeCards: [],
		traces: [],
		directorDecisions: [],
		directorLines: [],
		directorNotes: [],
		plotNotes: [],
		storyBlueprints: [],
		blueprintSuggestions: [],
		memoryEvents: [],
		memoryEventQuotes: [],
		summaries: [],
		chapterCompressions: [],
		sceneLogs: [],
		sceneArchives: [],
		sceneControls: [],
		preferenceEvents: [],
		notebookVersions: [],
		sandboxStorage: [],
		storyArcs: [],
		storySequences: [],
		storyBeats: [],
		directorBeatStates: [],
		storyDirectorBits: snapshot.storyDirectorBits,
		storyDirectorBitJudgments: [],
		worldWikiRevisions: [],
		directorChapterReviews: [],
		pluginInstallations: snapshot.pluginInstallations,
		boundWritingPreset: snapshot.boundWritingPreset,
	};
}

/** 读取故事的同世界来源回链；非同世界开新局或记录损坏时返回 null。 */
export function readStoryWorldOrigin(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StoryWorldOrigin | null {
	const raw = store.getStoryValue(storyId, STORY_WORLD_ORIGIN_KV_KEY);
	if (!isJsonObject(raw)) return null;
	if (
		typeof raw.storyId !== "string" ||
		raw.storyId.length === 0 ||
		typeof raw.storyTitle !== "string" ||
		typeof raw.clonedAt !== "string" ||
		raw.clonedAt.length === 0 ||
		typeof raw.includeLore !== "boolean"
	) {
		return null;
	}
	return {
		storyId: raw.storyId,
		storyTitle: raw.storyTitle,
		clonedAt: raw.clonedAt,
		includeLore: raw.includeLore,
	};
}

/**
 * 跨故事共享世界图谱复用（「同世界开新局」）：
 * 在单个 SQLite 事务内复用 `readStoryPackSnapshot` → `entityIdMap` 重映射 → `importStoryPackSnapshot`，
 * 清空全部 `nodes` 及 `node_id` 锚定表，完整保留世界公理、人物名册、档案、关系图谱、
 * 封面与立绘、开场包及可选世界设定，并在新故事 `story_kv["story.world_origin"]` 记录来源回链。
 */
export function cloneStoryWorldTemplate(
	store: StoryStore,
	input: CloneStoryWorldInput,
): CloneStoryWorldResult {
	const sourceStoryId = input.sourceStoryId.trim();
	if (sourceStoryId.length === 0) {
		throw new Error("来源故事 id 不能为空");
	}
	const includeLore = input.includeLore ?? true;
	const clonedAt = input.clonedAt ?? new Date().toISOString();

	return store.uow.run(() => {
		const sourceStory = store.getStory(sourceStoryId);
		if (sourceStory === null) {
			throw new Error(`故事不存在：${sourceStoryId}`);
		}

		const snapshot = store.readStoryPackSnapshot(sourceStoryId);
		const entityIdMap = new Map<string, string>();
		for (const row of snapshot.entities) {
			entityIdMap.set(String(row.id), randomUUID());
		}
		const nodeIdMap = new Map<string, string>();

		const worldSnapshot = buildWorldTemplateSnapshot(snapshot, {
			includeLore,
			clonedAt,
		});

		const customTitle = input.title?.trim() ?? "";
		const nextTitle =
			customTitle.length > 0 ? customTitle : `${sourceStory.title}（新局）`;

		const origin: StoryWorldOrigin = {
			storyId: sourceStory.id,
			storyTitle: sourceStory.title,
			clonedAt,
			includeLore,
		};

		const imported = store.importStoryPackSnapshot(worldSnapshot, {
			titleOverride: nextTitle,
			nodeIdMap,
			entityIdMap,
			onImported: (ports, newStoryId) => {
				ports.stories.setStoryValue(newStoryId, STORY_WORLD_ORIGIN_KV_KEY, {
					storyId: origin.storyId,
					storyTitle: origin.storyTitle,
					clonedAt: origin.clonedAt,
					includeLore: origin.includeLore,
				});
			},
		});

		const remappedEntityIds: Record<string, string> = {};
		for (const [oldId, newId] of entityIdMap) {
			remappedEntityIds[oldId] = newId;
		}

		return {
			story: {
				id: imported.storyId,
				title: imported.title,
				createdAt: imported.createdAt,
				headNodeId: imported.headNodeId,
				headRevision: imported.headRevision,
			},
			origin,
			summary: {
				axioms: worldSnapshot.worldAxioms.length,
				entities: worldSnapshot.entities.length,
				profiles: worldSnapshot.entityProfiles.length,
				relations: worldSnapshot.entityRelations.length,
				loreEntries: worldSnapshot.loreEntries.length,
				mediaFiles: worldSnapshot.storyMedia.length,
				openingCandidates: worldSnapshot.openingCandidates.length,
				rules: worldSnapshot.storyRules.length,
			},
			remappedEntityIds,
		};
	});
}
