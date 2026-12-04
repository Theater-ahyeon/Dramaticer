import { readLoreCopy } from "../edits/index.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import {
	type StagedWorldAxiom,
	WORLD_CODEX_STAGED_AXIOMS_KV_KEY,
	readStagedWorldAxioms,
} from "../settings/story-plugins.js";
import {
	readWritingEntries,
	writeWritingEntries,
} from "../settings/writing-entries.js";
import { bumpLoreRevision, bumpWritingRevision } from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";
import type { ImportEntryKind } from "./import-audit.js";

export const LORE_MIGRATED_ENTRIES_KV_KEY = "lore.migrated_entries";

export type LoreMigrationDestination =
	| "entity"
	| "axiom-staging"
	| "writing"
	| "skipped";

export interface LoreMigratedEntryRecord {
	readonly migratedAt: string;
	readonly destination: LoreMigrationDestination;
	readonly targetId?: string;
}

export interface LoreMigrationStatus {
	readonly totalCount: number;
	readonly migratedCount: number;
	readonly pendingCount: number;
	readonly stagedAxiomCount: number;
}

export interface LoreMigrationResult {
	readonly storyId: string;
	readonly migratedNow: number;
	readonly alreadyMigrated: number;
	readonly entitiesUpserted: number;
	readonly axiomsStaged: number;
	readonly writingEntriesAdded: number;
	readonly skippedEntries: number;
	readonly status: LoreMigrationStatus;
}

export function readMigratedLoreEntries(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): Readonly<Record<string, LoreMigratedEntryRecord>> {
	const raw = store.getStoryValue(storyId, LORE_MIGRATED_ENTRIES_KV_KEY);
	if (!isJsonObject(raw)) return {};
	const map: Record<string, LoreMigratedEntryRecord> = {};
	for (const [id, entry] of Object.entries(raw)) {
		if (!isJsonObject(entry)) continue;
		const dest = entry.destination;
		if (
			dest !== "entity" &&
			dest !== "axiom-staging" &&
			dest !== "writing" &&
			dest !== "skipped"
		) {
			continue;
		}
		map[id] = {
			migratedAt: typeof entry.migratedAt === "string" ? entry.migratedAt : "",
			destination: dest,
			...(typeof entry.targetId === "string"
				? { targetId: entry.targetId }
				: {}),
		};
	}
	return map;
}

export function getLoreMigrationStatus(
	store: Pick<StoryStore, "listLoreEntries" | "getStoryValue" | "getStory">,
	storyId: string,
): LoreMigrationStatus {
	if (store.getStory(storyId) === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const entries = store.listLoreEntries(storyId);
	const migrated = readMigratedLoreEntries(store, storyId);
	const stagedAxioms = readStagedWorldAxioms(store, storyId);
	let migratedCount = 0;
	for (const entry of entries) {
		if (Object.hasOwn(migrated, entry.id)) migratedCount += 1;
	}
	return {
		totalCount: entries.length,
		migratedCount,
		pendingCount: entries.length - migratedCount,
		stagedAxiomCount: stagedAxioms.length,
	};
}

function classifyLoreEntryKind(
	constant: boolean,
	auditKind: ImportEntryKind | undefined,
): ImportEntryKind {
	if (auditKind !== undefined) return auditKind;
	return constant ? "common" : "unknown";
}

/**
 * 一键将既有 `lore_entries` 拆包迁入原生结构：
 * - 不消费 schema `v90`（`v90` 预留给工单 02），使用 `story_kv["lore.migrated_entries"]` 记录已迁移状态防双注入；
 * - `entity` 合并进 `entities`；`writing` 迁入 `writing.entries`；`plugin-residue`/`presentation`/`options` 标为 `skipped`；
 * - 其余设定条目暂存至 `story_kv["world_codex.staged_axioms"]` 供原生世界知识立即注入并在 `v90` 升表；
 * - 幂等：重复执行跳过已标 `migrated` 的条目。
 */
export function migrateLoreEntriesToNative(
	store: StoryStore,
	storyId: string,
	nowIso = new Date().toISOString(),
): LoreMigrationResult {
	if (store.getStory(storyId) === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	return store.uow.run((ports) => {
		const copyEntries = readLoreCopy(store, storyId, null);
		const auditBySource = new Map(
			store
				.listImportAuditEntries(storyId)
				.map((item) => [item.source, item] as const),
		);
		const migratedMap: Record<string, LoreMigratedEntryRecord> = {
			...readMigratedLoreEntries(ports.stories, storyId),
		};
		const stagedAxioms: StagedWorldAxiom[] = [
			...readStagedWorldAxioms(ports.stories, storyId),
		];
		const stagedSourceIds = new Set(
			stagedAxioms.map((item) => item.sourceEntryId),
		);
		const existingWriting = readWritingEntries(ports.stories, storyId);
		const nextWriting = [...existingWriting];
		const writingIds = new Set(existingWriting.map((entry) => entry.id));

		let migratedNow = 0;
		let alreadyMigrated = 0;
		let entitiesUpserted = 0;
		let axiomsStaged = 0;
		let writingEntriesAdded = 0;
		let skippedEntries = 0;

		for (const item of copyEntries) {
			const entry = item.entry;
			if (Object.hasOwn(migratedMap, entry.id)) {
				alreadyMigrated += 1;
				continue;
			}
			const kind = classifyLoreEntryKind(
				entry.constant,
				auditBySource.get(entry.source)?.kind,
			);
			migratedNow += 1;
			if (
				item.disabled ||
				kind === "plugin-residue" ||
				kind === "presentation" ||
				kind === "options" ||
				entry.content.trim().length === 0
			) {
				migratedMap[entry.id] = {
					migratedAt: nowIso,
					destination: "skipped",
				};
				skippedEntries += 1;
				continue;
			}
			if (kind === "writing") {
				const writingId = `migrated-lore-${entry.id}`;
				if (!writingIds.has(writingId)) {
					writingIds.add(writingId);
					nextWriting.push({
						id: writingId,
						name: entry.name,
						content: entry.content,
						role: "system",
						placement: "before-history",
						depth: 0,
						order: nextWriting.length,
						enabled: true,
						scope: "turn",
					});
					writingEntriesAdded += 1;
				}
				migratedMap[entry.id] = {
					migratedAt: nowIso,
					destination: "writing",
					targetId: writingId,
				};
				continue;
			}
			if (kind === "entity") {
				const upserted = ports.entities.upsertEntity({
					storyId,
					kind: "lore",
					name: entry.name,
					description: entry.content,
					aliases: entry.keywords,
					source: "lore-migration",
					createdAt: nowIso,
				});
				entitiesUpserted += 1;
				migratedMap[entry.id] = {
					migratedAt: nowIso,
					destination: "entity",
					targetId: upserted.id,
				};
				continue;
			}
			// common / rule / conditional / event / unknown -> 暂存为 world_codex.staged_axioms
			const axiomId = `staged-axiom-${entry.id}`;
			if (!stagedSourceIds.has(entry.id)) {
				stagedSourceIds.add(entry.id);
				stagedAxioms.push({
					id: axiomId,
					sourceEntryId: entry.id,
					title: entry.name,
					content: entry.content,
					kind,
					keywords: [...entry.keywords],
					migratedAt: nowIso,
				});
				axiomsStaged += 1;
			}
			migratedMap[entry.id] = {
				migratedAt: nowIso,
				destination: "axiom-staging",
				targetId: axiomId,
			};
		}

		if (migratedNow > 0) {
			const serializedMap: Record<string, JsonValue> = {};
			for (const [id, rec] of Object.entries(migratedMap)) {
				const item: JsonObject = {
					migratedAt: rec.migratedAt,
					destination: rec.destination,
					...(rec.targetId === undefined ? {} : { targetId: rec.targetId }),
				};
				serializedMap[id] = item;
			}
			const serializedAxioms: JsonValue[] = stagedAxioms.map((item) => ({
				id: item.id,
				sourceEntryId: item.sourceEntryId,
				title: item.title,
				content: item.content,
				kind: item.kind,
				keywords: [...item.keywords],
				migratedAt: item.migratedAt,
			}));
			ports.stories.setStoryValue(
				storyId,
				LORE_MIGRATED_ENTRIES_KV_KEY,
				serializedMap,
			);
			ports.stories.setStoryValue(
				storyId,
				WORLD_CODEX_STAGED_AXIOMS_KV_KEY,
				serializedAxioms,
			);
			if (writingEntriesAdded > 0) {
				writeWritingEntries(ports.stories, storyId, nextWriting);
			} else {
				bumpWritingRevision(ports.stories, storyId);
			}
			bumpLoreRevision(ports.stories, storyId);
		}

		return {
			storyId,
			migratedNow,
			alreadyMigrated,
			entitiesUpserted,
			axiomsStaged,
			writingEntriesAdded,
			skippedEntries,
			status: {
				totalCount: copyEntries.length,
				migratedCount: copyEntries.length,
				pendingCount: 0,
				stagedAxiomCount: stagedAxioms.length,
			},
		};
	});
}
