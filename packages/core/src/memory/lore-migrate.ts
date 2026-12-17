import type { CodexSecret } from "../domain/world-codex.js";
import { readLoreCopy } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import {
	WORLD_CODEX_STAGED_AXIOMS_KV_KEY,
	readStagedWorldAxioms,
} from "../settings/story-plugins.js";
import {
	readWritingEntries,
	writeWritingEntries,
} from "../settings/writing-entries.js";
import { bumpLoreRevision, bumpWritingRevision } from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";
import { createTokenEstimator } from "../tokens.js";
import type { ImportAuditEntry } from "./import-audit.js";

const WORLD_AXIOM_SOFT_TOKEN_CAP = 1_200;

export const LORE_MIGRATED_ENTRIES_KV_KEY = "lore.migrated_entries";

export type LoreMigrationDestination =
	| "entity"
	| "axiom-staging"
	| "writing"
	| "skipped";

export type LoreMigratedEntryRecord = {
	readonly migratedAt: string;
	readonly destination: LoreMigrationDestination;
	readonly targetId?: string;
};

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

export function summarizeLoreContent(text: string, maxLen = 60): string {
	const trimmed = text.trim().replace(/\s+/g, " ");
	const end = trimmed.search(/[。！？!?\n]/);
	const sentence = end < 0 ? trimmed : trimmed.slice(0, end);
	return sentence.length > maxLen ? `${sentence.slice(0, maxLen)}…` : sentence;
}

function extractLoreSecrets(
	entryId: string,
	entityName: string,
	content: string,
): CodexSecret[] {
	const secrets: CodexSecret[] = [];
	const seenFacts = new Set<string>();
	const pushFact = (rawFact: string): void => {
		const fact = rawFact.trim();
		if (fact.length === 0 || seenFacts.has(fact)) return;
		seenFacts.add(fact);
		secrets.push({
			id: `migrated-${entryId}-secret-${secrets.length + 1}`,
			fact,
			knownBy: entityName.trim().length > 0 ? [entityName.trim()] : [],
			mistakenBeliefs: {},
		});
	};
	for (const match of content.matchAll(/<secret>([\s\S]*?)<\/secret>/gi)) {
		pushFact(match[1] ?? "");
	}
	for (const match of content.matchAll(
		/(?:^|\n)\s*(?:【秘密】|秘密\s*[：:]|隐瞒\s*[：:]|不为人知\s*[：:])\s*([^\n]+)/g,
	)) {
		pushFact(match[1] ?? "");
	}
	return secrets;
}

function extractLoreRelationCandidates(
	content: string,
): { targetName: string; relationType: string; note: string }[] {
	const out: { targetName: string; relationType: string; note: string }[] = [];
	const seen = new Set<string>();
	const add = (
		targetName: string,
		relationType: string,
		note: string,
	): void => {
		const cleanTarget = targetName.trim();
		const cleanType = relationType.trim();
		if (cleanTarget.length === 0 || cleanType.length === 0) return;
		const key = `${cleanTarget}::${cleanType}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push({
			targetName: cleanTarget,
			relationType: cleanType,
			note: note.trim(),
		});
	};

	for (const match of content.matchAll(
		/与\s*([^\s，,。：:；;]{1,20}?)\s*(?:的)?关系\s*[：:]\s*([^\n。；;]+)/g,
	)) {
		const target = match[1] ?? "";
		const detail = (match[2] ?? "").trim();
		const typeMatch = detail.match(/^([^\s，,（(]{1,12})/);
		add(target, typeMatch?.[1] ?? detail, detail);
	}
	for (const match of content.matchAll(
		/(?:^|\n)\s*[-*•]?\s*([^\s：:\n]{1,20})\s*[：:]\s*((?:师父|师兄|师姐|师弟|师妹|父|母|兄|弟|姐|妹|盟友|宿敌|敌对|恋人|夫妻|主仆|挚友|同伴|上下级|仇敌)[^\n。；;]*)/g,
	)) {
		const target = match[1] ?? "";
		const detail = (match[2] ?? "").trim();
		const typeMatch = detail.match(/^([^\s，,（(]{1,12})/);
		add(target, typeMatch?.[1] ?? detail, detail);
	}
	return out;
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
	store: Pick<
		StoryStore,
		"listLoreEntries" | "getStoryValue" | "getStory" | "listWorldAxioms"
	>,
	storyId: string,
): LoreMigrationStatus {
	if (store.getStory(storyId) === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const entries = store.listLoreEntries(storyId);
	const migrated = readMigratedLoreEntries(store, storyId);
	const persistedAxioms = store.listWorldAxioms(storyId);
	const stagedAxioms = readStagedWorldAxioms(store, storyId);
	let migratedCount = 0;
	for (const entry of entries) {
		if (Object.hasOwn(migrated, entry.id)) migratedCount += 1;
	}
	return {
		totalCount: entries.length,
		migratedCount,
		pendingCount: entries.length - migratedCount,
		stagedAxiomCount: persistedAxioms.length + stagedAxioms.length,
	};
}

type ConditionalLoreRule = (record: ImportAuditEntry) => boolean;
const conditionalRules = new Set<ConditionalLoreRule>();

export function registerConditionalLoreRule(rule: ConditionalLoreRule) {
	conditionalRules.add(rule);
	return () => conditionalRules.delete(rule);
}

/** 旧档把条件线索当作实体迁移过。仅在读取时分流，保留原始迁移记录供幂等检查。 */
export function readLoreRouting(store: StoryStore, storyId: string) {
	const migrated = readMigratedLoreEntries(store, storyId);
	const conditional = new Set<string>();
	const copies = new Map<string, Set<string>>();
	const entries = store.listLoreEntries(storyId);
	const candidates = entries.filter(
		({ id, constant, keywords }) =>
			migrated[id]?.destination === "entity" &&
			!constant &&
			keywords.some((key) => key.trim() !== ""),
	);
	if (candidates.length && conditionalRules.size) {
		const rules = [...conditionalRules];
		const audit = new Map(
			store.listImportAuditEntries(storyId).map((item) => [item.source, item]),
		);
		for (const entry of candidates) {
			const record = audit.get(entry.source);
			if (!record || record.kindSource !== "rule" || record.constant) continue;
			if (!rules.some((rule) => rule(record))) continue;
			conditional.add(entry.id);
			const target = migrated[entry.id].targetId ?? entry.entityId;
			if (!target) continue;
			const texts = copies.get(target) ?? new Set<string>();
			texts.add(record.content.trim());
			texts.add(entry.content.trim());
			copies.set(target, texts);
		}
	}
	return { entries, migrated, conditional, copies };
}

/**
 * 一键将既有 `lore_entries` 拆包迁入原生世界图谱（schema v90）：
 * - 使用 `story_kv["lore.migrated_entries"]` 记录已迁移状态防双注入；
 * - `entity` 合并进 `entities` 并初始化默认 `entity_profiles`；
 * - `writing` 迁入 `writing.entries`；`plugin-residue`/`presentation`/`options` 标为 `skipped`；
 * - 其余有效设定条目直接写入 `world_axioms`（并清理旧版 `world_codex.staged_axioms`）；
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
			store.listImportAuditEntries(storyId).map((item) => [item.source, item]),
		);
		const entityNameMap = new Map<string, string>();
		for (const existing of store.listEntities(storyId)) {
			entityNameMap.set(normalizeEntityName(existing.name), existing.id);
			for (const alias of existing.aliases) {
				if (alias.trim().length > 0) {
					entityNameMap.set(normalizeEntityName(alias), existing.id);
				}
			}
		}
		const migratedEntityEntries: {
			entryId: string;
			entityId: string;
			content: string;
		}[] = [];
		const migratedMap: Record<string, LoreMigratedEntryRecord> = {
			...readMigratedLoreEntries(ports.stories, storyId),
		};

		// 若历史遗留了未升表的 staged_axioms，一并转入 world_axioms 后清除暂存键。
		const leftoverStaged = readStagedWorldAxioms(ports.stories, storyId);
		const existingAxioms = ports.worldCodex.listWorldAxioms(storyId);
		const existingAxiomIds = new Set(existingAxioms.map((item) => item.id));
		let nextSortOrder =
			existingAxioms.reduce((max, item) => Math.max(max, item.sortOrder), -1) +
			1;
		for (const staged of leftoverStaged) {
			if (!existingAxiomIds.has(staged.id)) {
				existingAxiomIds.add(staged.id);
				ports.worldCodex.upsertWorldAxiom({
					id: staged.id,
					storyId,
					title: staged.title,
					content: staged.content,
					sortOrder: nextSortOrder++,
					enabled: true,
					updatedAt: staged.migratedAt || nowIso,
				});
			}
		}
		if (leftoverStaged.length > 0) {
			ports.stories.setStoryValue(
				storyId,
				WORLD_CODEX_STAGED_AXIOMS_KV_KEY,
				null,
			);
		}

		const existingWriting = readWritingEntries(ports.stories, storyId);
		const nextWriting = [...existingWriting];
		const writingIds = new Set(existingWriting.map((entry) => entry.id));

		let migratedNow = 0;
		let alreadyMigrated = 0;
		let entitiesUpserted = 0;
		let axiomsStaged = 0;
		let writingEntriesAdded = 0;
		let skippedEntries = 0;
		const axiomEstimator = createTokenEstimator();
		let axiomTokensUsed = ports.worldCodex
			.listWorldAxioms(storyId)
			.reduce((sum, axiom) => sum + axiomEstimator(axiom.content), 0);

		for (const item of copyEntries) {
			const entry = item.entry;
			if (Object.hasOwn(migratedMap, entry.id)) {
				alreadyMigrated += 1;
				continue;
			}
			const kind =
				auditBySource.get(entry.source)?.kind ??
				(entry.constant ? "common" : "unknown");
			const isTemplateScript =
				/^\s*@@preprocessing\b/m.test(entry.content) ||
				/<%[-_=]?[\s\S]*?%>/.test(entry.content);
			if (
				item.disabled ||
				isTemplateScript ||
				kind === "plugin-residue" ||
				kind === "presentation" ||
				kind === "options" ||
				kind === "state" ||
				entry.content.trim().length === 0
			) {
				migratedMap[entry.id] = {
					migratedAt: nowIso,
					destination: "skipped",
				};
				migratedNow += 1;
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
				migratedNow += 1;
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
				entityNameMap.set(normalizeEntityName(upserted.name), upserted.id);
				for (const alias of upserted.aliases) {
					if (alias.trim().length > 0) {
						entityNameMap.set(normalizeEntityName(alias), upserted.id);
					}
				}
				const extractedSecrets = extractLoreSecrets(
					entry.id,
					upserted.name,
					entry.content,
				);
				const existingProfile = ports.worldCodex.getEntityProfile(upserted.id);
				if (existingProfile === null) {
					ports.worldCodex.upsertEntityProfile({
						entityId: upserted.id,
						storyId,
						roleInStory: "supporting",
						summary: summarizeLoreContent(entry.content),
						publicProfile: entry.content,
						deepProfile: "",
						secrets: extractedSecrets,
						habits: [],
						updatedAt: nowIso,
					});
				} else if (
					existingProfile.secrets.length === 0 &&
					extractedSecrets.length > 0
				) {
					ports.worldCodex.upsertEntityProfile({
						...existingProfile,
						secrets: extractedSecrets,
						updatedAt: nowIso,
					});
				}
				migratedEntityEntries.push({
					entryId: entry.id,
					entityId: upserted.id,
					content: entry.content,
				});
				entitiesUpserted += 1;
				migratedMap[entry.id] = {
					migratedAt: nowIso,
					destination: "entity",
					targetId: upserted.id,
				};
				migratedNow += 1;
				continue;
			}
			// 仅将常驻条目（entry.constant === true）且在软上限内升级为 world_axioms；
			// 关键词触发或超出软上限的条目保留在 lore_entries 走 L1/L2 按需召回，防止大图谱卡片污染 BP1 冷前缀。
			if (entry.constant !== true) {
				continue;
			}
			const axiomTokens = axiomEstimator(entry.content);
			if (
				axiomTokensUsed + axiomTokens > WORLD_AXIOM_SOFT_TOKEN_CAP &&
				axiomsStaged > 0
			) {
				continue;
			}
			const axiomId = `codex-axiom-${entry.id}`;
			if (!existingAxiomIds.has(axiomId)) {
				existingAxiomIds.add(axiomId);
				ports.worldCodex.upsertWorldAxiom({
					id: axiomId,
					storyId,
					title: entry.name,
					content: entry.content,
					sortOrder: nextSortOrder++,
					enabled: true,
					updatedAt: nowIso,
				});
				axiomsStaged += 1;
				axiomTokensUsed += axiomTokens;
			}
			migratedMap[entry.id] = {
				migratedAt: nowIso,
				destination: "axiom-staging",
				targetId: axiomId,
			};
			migratedNow += 1;
		}

		if (migratedEntityEntries.length > 0) {
			const existingRelKeys = new Set(
				ports.worldCodex
					.listEntityRelations(storyId)
					.map(
						(rel) =>
							`${rel.sourceEntityId}::${rel.targetEntityId}::${rel.relationType}`,
					),
			);
			for (const item of migratedEntityEntries) {
				const candidates = extractLoreRelationCandidates(item.content);
				for (const rel of candidates) {
					const targetEntityId = entityNameMap.get(
						normalizeEntityName(rel.targetName),
					);
					if (
						targetEntityId === undefined ||
						targetEntityId === item.entityId
					) {
						continue;
					}
					const key = `${item.entityId}::${targetEntityId}::${rel.relationType}`;
					if (existingRelKeys.has(key)) continue;
					existingRelKeys.add(key);
					ports.worldCodex.upsertEntityRelation({
						id: `migrated-rel-${item.entryId}-${targetEntityId}-${existingRelKeys.size}`,
						storyId,
						sourceEntityId: item.entityId,
						relationType: rel.relationType,
						targetEntityId,
						note: rel.note,
						updatedAt: nowIso,
					});
				}
			}
		}

		if (migratedNow > 0) {
			ports.stories.setStoryValue(
				storyId,
				LORE_MIGRATED_ENTRIES_KV_KEY,
				migratedMap,
			);
			if (writingEntriesAdded > 0) {
				writeWritingEntries(ports.stories, storyId, nextWriting);
			} else {
				bumpWritingRevision(ports.stories, storyId);
			}
			bumpLoreRevision(ports.stories, storyId);
		}

		const totalAxioms = ports.worldCodex.listWorldAxioms(storyId).length;
		const migratedCount = alreadyMigrated + migratedNow;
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
				migratedCount,
				pendingCount: copyEntries.length - migratedCount,
				stagedAxiomCount: totalAxioms,
			},
		};
	});
}
