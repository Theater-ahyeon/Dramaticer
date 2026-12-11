import { randomUUID } from "node:crypto";
import {
	type CodexRoleInStory,
	type EntityProfile,
	type EntityRelation,
	type OpenThread,
	type OpenThreadStatus,
	type UpsertEntityProfileInput,
	type UpsertEntityRelationInput,
	type UpsertOpenThreadInput,
	type UpsertWorldAxiomInput,
	type WorldAxiom,
	type WorldCodexUowPort,
	assertCodexRoleInStory,
	assertCodexSecrets,
	assertOpenThreadStatus,
	parseCodexSecretsJson,
	parseStringListJson,
} from "../../domain/world-codex.js";
import { serializeJsonValue } from "../json-value.js";
import { CODEX_REVISION_KV_KEY, bumpStoryRevisionByDb } from "../revisions.js";
import { StoreRepo } from "./base.js";
import {
	assertNonEmptyString,
	optionalTrimmedString,
	readBooleanColumn,
} from "./shared.js";

interface WorldAxiomRow {
	readonly id: string;
	readonly story_id: string;
	readonly title: string;
	readonly content: string;
	readonly sort_order: number;
	readonly enabled: number;
	readonly updated_at: string;
}

interface EntityProfileRow {
	readonly entity_id: string;
	readonly story_id: string;
	readonly role_in_story: string;
	readonly summary: string;
	readonly public_profile: string;
	readonly deep_profile: string;
	readonly secrets_json: string;
	readonly habits_json: string;
	readonly updated_at: string;
}

interface EntityRelationRow {
	readonly id: string;
	readonly story_id: string;
	readonly source_entity_id: string;
	readonly relation_type: string;
	readonly target_entity_id: string;
	readonly note: string;
	readonly anchor_node_id: string | null;
	readonly superseded_at_node_id: string | null;
	readonly updated_at: string;
}

interface OpenThreadRow {
	readonly id: string;
	readonly story_id: string;
	readonly title: string;
	readonly status: string;
	readonly entity_ids_json: string;
	readonly location_entity_id: string | null;
	readonly source_node_id: string | null;
	readonly resolved_node_id: string | null;
	readonly updated_at: string;
}

function rowToWorldAxiom(row: WorldAxiomRow): WorldAxiom {
	return {
		id: row.id,
		storyId: row.story_id,
		title: row.title,
		content: row.content,
		sortOrder: row.sort_order,
		enabled: readBooleanColumn(row.enabled, `世界公理 ${row.id} 的 enabled`),
		updatedAt: row.updated_at,
	};
}

function rowToEntityProfile(row: EntityProfileRow): EntityProfile {
	return {
		entityId: row.entity_id,
		storyId: row.story_id,
		roleInStory: assertCodexRoleInStory(
			row.role_in_story,
			`实体档案 ${row.entity_id} 的 role_in_story`,
		),
		summary: row.summary,
		publicProfile: row.public_profile,
		deepProfile: row.deep_profile,
		secrets: parseCodexSecretsJson(
			row.secrets_json,
			`实体档案 ${row.entity_id} 的 secrets_json`,
		),
		habits: parseStringListJson(
			row.habits_json,
			`实体档案 ${row.entity_id} 的 habits_json`,
		),
		updatedAt: row.updated_at,
	};
}

function rowToEntityRelation(row: EntityRelationRow): EntityRelation {
	return {
		id: row.id,
		storyId: row.story_id,
		sourceEntityId: row.source_entity_id,
		relationType: row.relation_type,
		targetEntityId: row.target_entity_id,
		note: row.note,
		anchorNodeId: row.anchor_node_id,
		...(row.superseded_at_node_id === null
			? {}
			: { supersededAtNodeId: row.superseded_at_node_id }),
		updatedAt: row.updated_at,
	};
}

function rowToOpenThread(row: OpenThreadRow): OpenThread {
	return {
		id: row.id,
		storyId: row.story_id,
		title: row.title,
		status: assertOpenThreadStatus(row.status, `开放伏笔 ${row.id} 的 status`),
		entityIds: parseStringListJson(
			row.entity_ids_json,
			`开放伏笔 ${row.id} 的 entity_ids_json`,
		),
		locationEntityId: row.location_entity_id,
		sourceNodeId: row.source_node_id,
		resolvedNodeId: row.resolved_node_id,
		updatedAt: row.updated_at,
	};
}

function normalizeStringList(
	value: readonly string[] | undefined,
	label: string,
): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		assertNonEmptyString(item, `${label} 的成员`);
		const trimmed = item.trim();
		if (trimmed.length === 0) {
			throw new Error(`${label} 的成员不能为空白`);
		}
		if (!seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

/** 原生世界图谱仓储（L1：仅依赖 L0 与 L1 revisions/shared，严守 G2=0）。 */
export class WorldCodexRepo extends StoreRepo implements WorldCodexUowPort {
	listWorldAxioms(
		storyId: string,
		options: { readonly enabledOnly?: boolean } = {},
	): WorldAxiom[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const sql = options.enabledOnly
			? `SELECT id, story_id, title, content, sort_order, enabled, updated_at
			   FROM world_axioms WHERE story_id = ? AND enabled = 1
			   ORDER BY sort_order ASC, id ASC`
			: `SELECT id, story_id, title, content, sort_order, enabled, updated_at
			   FROM world_axioms WHERE story_id = ?
			   ORDER BY sort_order ASC, id ASC`;
		const rows = this.db.prepare(sql).all(storyId) as WorldAxiomRow[];
		return rows.map(rowToWorldAxiom);
	}

	upsertWorldAxiom(input: UpsertWorldAxiomInput): WorldAxiom {
		assertNonEmptyString(input.storyId, "故事 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		assertNonEmptyString(input.title, "世界公理标题");
		const title = input.title.trim();
		if (title.length === 0) throw new Error("世界公理标题不能为空白");
		assertNonEmptyString(input.content, "世界公理内容");
		const content = input.content.trim();
		if (content.length === 0) throw new Error("世界公理内容不能为空白");
		const sortOrder = input.sortOrder ?? 0;
		if (!Number.isInteger(sortOrder)) {
			throw new Error("世界公理 sortOrder 必须是整数");
		}
		const enabled = input.enabled ?? true;
		const id = input.id !== undefined ? input.id.trim() : randomUUID();
		assertNonEmptyString(id, "世界公理 id");
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "世界公理更新时间");

		this.db.transaction(() => {
			this.db
				.prepare(
					`INSERT INTO world_axioms (id, story_id, title, content, sort_order, enabled, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(id) DO UPDATE SET
						title = excluded.title,
						content = excluded.content,
						sort_order = excluded.sort_order,
						enabled = excluded.enabled,
						updated_at = excluded.updated_at
					WHERE world_axioms.story_id = excluded.story_id`,
				)
				.run(
					id,
					input.storyId,
					title,
					content,
					sortOrder,
					enabled ? 1 : 0,
					updatedAt,
				);
			const check = this.db
				.prepare("SELECT story_id FROM world_axioms WHERE id = ?")
				.get(id) as { readonly story_id: string } | undefined;
			if (check === undefined || check.story_id !== input.storyId) {
				throw new Error(`世界公理 ${id} 属于另一个故事，无法覆盖`);
			}
			bumpStoryRevisionByDb(
				this.db,
				input.storyId,
				CODEX_REVISION_KV_KEY,
				updatedAt,
			);
		})();

		const row = this.db
			.prepare(
				`SELECT id, story_id, title, content, sort_order, enabled, updated_at
				FROM world_axioms WHERE id = ?`,
			)
			.get(id) as WorldAxiomRow | undefined;
		if (!row) throw new Error(`世界公理写入后读取失败：${id}`);
		return rowToWorldAxiom(row);
	}

	deleteWorldAxiom(storyId: string, id: string): boolean {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(id, "世界公理 id");
		return this.db.transaction(() => {
			const res = this.db
				.prepare("DELETE FROM world_axioms WHERE id = ? AND story_id = ?")
				.run(id, storyId);
			if (res.changes > 0) {
				bumpStoryRevisionByDb(this.db, storyId, CODEX_REVISION_KV_KEY);
				return true;
			}
			return false;
		})();
	}

	getEntityProfile(entityId: string): EntityProfile | null {
		assertNonEmptyString(entityId, "实体 id");
		const row = this.db
			.prepare(
				`SELECT entity_id, story_id, role_in_story, summary, public_profile,
					deep_profile, secrets_json, habits_json, updated_at
				FROM entity_profiles WHERE entity_id = ?`,
			)
			.get(entityId) as EntityProfileRow | undefined;
		return row ? rowToEntityProfile(row) : null;
	}

	listEntityProfiles(
		storyId: string,
		options: { readonly roleInStory?: CodexRoleInStory } = {},
	): EntityProfile[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		if (options.roleInStory !== undefined) {
			assertCodexRoleInStory(options.roleInStory);
		}
		const rows = this.db
			.prepare(
				`SELECT entity_id, story_id, role_in_story, summary, public_profile,
					deep_profile, secrets_json, habits_json, updated_at
				FROM entity_profiles
				WHERE story_id = @storyId
					AND (@roleInStory IS NULL OR role_in_story = @roleInStory)
				ORDER BY updated_at DESC, entity_id ASC`,
			)
			.all({
				storyId,
				roleInStory: options.roleInStory ?? null,
			}) as EntityProfileRow[];
		return rows.map(rowToEntityProfile);
	}

	upsertEntityProfile(input: UpsertEntityProfileInput): EntityProfile {
		assertNonEmptyString(input.entityId, "实体 id");
		assertNonEmptyString(input.storyId, "故事 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		const roleInStory = assertCodexRoleInStory(input.roleInStory);
		const summary = input.summary ?? "";
		const publicProfile = input.publicProfile ?? "";
		const deepProfile = input.deepProfile ?? "";
		if (
			typeof summary !== "string" ||
			typeof publicProfile !== "string" ||
			typeof deepProfile !== "string"
		) {
			throw new Error("实体档案文本字段必须是字符串");
		}
		const secrets = assertCodexSecrets(input.secrets ?? [], "实体档案秘密");
		const habits = normalizeStringList(input.habits, "生活习惯");
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "实体档案更新时间");

		const secretsJson = serializeJsonValue(
			secrets.map((secret) => ({
				id: secret.id,
				fact: secret.fact,
				knownBy: [...secret.knownBy],
				mistakenBeliefs: { ...secret.mistakenBeliefs },
				...(secret.unlockWhen === undefined
					? {}
					: { unlockWhen: secret.unlockWhen }),
			})),
			"实体档案 secrets_json",
		);
		const habitsJson = serializeJsonValue(habits, "实体档案 habits_json");

		this.db.transaction(() => {
			this.db
				.prepare(
					`INSERT INTO entity_profiles (
						entity_id, story_id, role_in_story, summary, public_profile,
						deep_profile, secrets_json, habits_json, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(entity_id) DO UPDATE SET
						role_in_story = excluded.role_in_story,
						summary = excluded.summary,
						public_profile = excluded.public_profile,
						deep_profile = excluded.deep_profile,
						secrets_json = excluded.secrets_json,
						habits_json = excluded.habits_json,
						updated_at = excluded.updated_at`,
				)
				.run(
					input.entityId,
					input.storyId,
					roleInStory,
					summary.trim(),
					publicProfile.trim(),
					deepProfile.trim(),
					secretsJson,
					habitsJson,
					updatedAt,
				);
			bumpStoryRevisionByDb(
				this.db,
				input.storyId,
				CODEX_REVISION_KV_KEY,
				updatedAt,
			);
		})();

		const saved = this.getEntityProfile(input.entityId);
		if (!saved) throw new Error(`实体档案写入后读取失败：${input.entityId}`);
		return saved;
	}

	deleteEntityProfile(entityId: string): boolean {
		assertNonEmptyString(entityId, "实体 id");
		return this.db.transaction(() => {
			const existing = this.db
				.prepare("SELECT story_id FROM entity_profiles WHERE entity_id = ?")
				.get(entityId) as { readonly story_id: string } | undefined;
			if (!existing) return false;
			const res = this.db
				.prepare("DELETE FROM entity_profiles WHERE entity_id = ?")
				.run(entityId);
			if (res.changes > 0) {
				bumpStoryRevisionByDb(
					this.db,
					existing.story_id,
					CODEX_REVISION_KV_KEY,
				);
				return true;
			}
			return false;
		})();
	}

	listEntityRelations(
		storyId: string,
		options: {
			readonly entityId?: string;
			readonly anchorNodeId?: string | null;
		} = {},
	): EntityRelation[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const entityId =
			options.entityId === undefined
				? null
				: optionalTrimmedString(options.entityId, "实体 id");
		const anchorNodeId =
			options.anchorNodeId === undefined
				? null
				: optionalTrimmedString(options.anchorNodeId, "锚点楼层 id");
		const rows = this.db
			.prepare(
				`WITH RECURSIVE ancestors(id) AS (
					SELECT id FROM nodes WHERE id = @anchorNodeId AND story_id = @storyId
					UNION ALL
					SELECT n.parent_id
					FROM nodes AS n
					JOIN ancestors AS a ON n.id = a.id
					WHERE n.parent_id IS NOT NULL AND n.story_id = @storyId
				)
				SELECT id, story_id, source_entity_id, relation_type, target_entity_id,
					note, anchor_node_id, superseded_at_node_id, updated_at
				FROM entity_relations
				WHERE story_id = @storyId
					AND (@entityId IS NULL OR source_entity_id = @entityId OR target_entity_id = @entityId)
					AND (@anchorNodeId IS NULL OR anchor_node_id IS NULL OR anchor_node_id IN (SELECT id FROM ancestors))
				ORDER BY updated_at DESC, id ASC`,
			)
			.all({ storyId, entityId, anchorNodeId }) as EntityRelationRow[];
		return rows.map(rowToEntityRelation);
	}

	upsertEntityRelation(input: UpsertEntityRelationInput): EntityRelation {
		assertNonEmptyString(input.storyId, "故事 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		assertNonEmptyString(input.sourceEntityId, "源实体 id");
		assertNonEmptyString(input.targetEntityId, "目标实体 id");
		assertNonEmptyString(input.relationType, "关系类型");
		const relationType = input.relationType.trim();
		if (relationType.length === 0) throw new Error("关系类型不能为空白");
		const note = typeof input.note === "string" ? input.note.trim() : "";
		const anchorNodeId = optionalTrimmedString(
			input.anchorNodeId,
			"关系锚点楼层",
		);
		const supersededAtNodeId = optionalTrimmedString(
			input.supersededAtNodeId,
			"关系失效锚点楼层",
		);
		const id = input.id !== undefined ? input.id.trim() : randomUUID();
		assertNonEmptyString(id, "关系边 id");
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "关系边更新时间");

		this.db.transaction(() => {
			this.db
				.prepare(
					`INSERT INTO entity_relations (
						id, story_id, source_entity_id, relation_type, target_entity_id,
						note, anchor_node_id, superseded_at_node_id, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(id) DO UPDATE SET
						source_entity_id = excluded.source_entity_id,
						relation_type = excluded.relation_type,
						target_entity_id = excluded.target_entity_id,
						note = excluded.note,
						anchor_node_id = excluded.anchor_node_id,
						superseded_at_node_id = excluded.superseded_at_node_id,
						updated_at = excluded.updated_at`,
				)
				.run(
					id,
					input.storyId,
					input.sourceEntityId,
					relationType,
					input.targetEntityId,
					note,
					anchorNodeId,
					supersededAtNodeId,
					updatedAt,
				);
			bumpStoryRevisionByDb(
				this.db,
				input.storyId,
				CODEX_REVISION_KV_KEY,
				updatedAt,
			);
		})();

		const row = this.db
			.prepare(
				`SELECT id, story_id, source_entity_id, relation_type, target_entity_id,
					note, anchor_node_id, superseded_at_node_id, updated_at
				FROM entity_relations WHERE id = ?`,
			)
			.get(id) as EntityRelationRow | undefined;
		if (!row) throw new Error(`实体关系边写入后读取失败：${id}`);
		return rowToEntityRelation(row);
	}

	deleteEntityRelation(storyId: string, id: string): boolean {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(id, "关系边 id");
		return this.db.transaction(() => {
			const res = this.db
				.prepare("DELETE FROM entity_relations WHERE id = ? AND story_id = ?")
				.run(id, storyId);
			if (res.changes > 0) {
				bumpStoryRevisionByDb(this.db, storyId, CODEX_REVISION_KV_KEY);
				return true;
			}
			return false;
		})();
	}

	listOpenThreads(
		storyId: string,
		options: {
			readonly status?: OpenThreadStatus;
			readonly anchorNodeId?: string | null;
			readonly nodeId?: string | null;
		} = {},
	): OpenThread[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		if (options.status !== undefined) {
			assertOpenThreadStatus(options.status);
		}
		const branchNodeId = optionalTrimmedString(
			options.anchorNodeId ?? options.nodeId,
			"锚点楼层 id",
		);
		const rows = this.db
			.prepare(
				`WITH RECURSIVE ancestors(id) AS (
					SELECT id FROM nodes WHERE id = @branchNodeId AND story_id = @storyId
					UNION ALL
					SELECT n.parent_id
					FROM nodes AS n
					JOIN ancestors AS a ON n.id = a.id
					WHERE n.parent_id IS NOT NULL AND n.story_id = @storyId
				)
				SELECT id, story_id, title, status, entity_ids_json, location_entity_id,
					source_node_id, resolved_node_id, updated_at
				FROM open_threads
				WHERE story_id = @storyId
					AND (@status IS NULL OR status = @status)
					AND (
						@branchNodeId IS NULL
						OR (
							(source_node_id IS NULL OR source_node_id IN (SELECT id FROM ancestors))
							AND (resolved_node_id IS NULL OR resolved_node_id IN (SELECT id FROM ancestors))
						)
					)
				ORDER BY updated_at DESC, id ASC`,
			)
			.all({
				storyId,
				status: options.status ?? null,
				branchNodeId,
			}) as OpenThreadRow[];
		return rows.map(rowToOpenThread);
	}

	upsertOpenThread(input: UpsertOpenThreadInput): OpenThread {
		assertNonEmptyString(input.storyId, "故事 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		assertNonEmptyString(input.title, "开放伏笔标题");
		const title = input.title.trim();
		if (title.length === 0) throw new Error("开放伏笔标题不能为空白");
		const status = assertOpenThreadStatus(input.status ?? "open");
		const entityIds = normalizeStringList(input.entityIds, "关联实体 id");
		const locationEntityId = optionalTrimmedString(
			input.locationEntityId,
			"伏笔地点实体 id",
		);
		const sourceNodeId = optionalTrimmedString(
			input.sourceNodeId,
			"伏笔埋下楼层 id",
		);
		const resolvedNodeId = optionalTrimmedString(
			input.resolvedNodeId,
			"伏笔兑现楼层 id",
		);
		const id = input.id !== undefined ? input.id.trim() : randomUUID();
		assertNonEmptyString(id, "开放伏笔 id");
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		assertNonEmptyString(updatedAt, "开放伏笔更新时间");

		const entityIdsJson = serializeJsonValue(
			entityIds,
			"开放伏笔 entity_ids_json",
		);

		this.db.transaction(() => {
			this.db
				.prepare(
					`INSERT INTO open_threads (
						id, story_id, title, status, entity_ids_json, location_entity_id,
						source_node_id, resolved_node_id, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(id) DO UPDATE SET
						title = excluded.title,
						status = excluded.status,
						entity_ids_json = excluded.entity_ids_json,
						location_entity_id = excluded.location_entity_id,
						source_node_id = excluded.source_node_id,
						resolved_node_id = excluded.resolved_node_id,
						updated_at = excluded.updated_at
					WHERE open_threads.story_id = excluded.story_id`,
				)
				.run(
					id,
					input.storyId,
					title,
					status,
					entityIdsJson,
					locationEntityId,
					sourceNodeId,
					resolvedNodeId,
					updatedAt,
				);
			const check = this.db
				.prepare("SELECT story_id FROM open_threads WHERE id = ?")
				.get(id) as { readonly story_id: string } | undefined;
			if (check === undefined || check.story_id !== input.storyId) {
				throw new Error(`开放伏笔 ${id} 属于另一个故事，无法覆盖`);
			}
			bumpStoryRevisionByDb(
				this.db,
				input.storyId,
				CODEX_REVISION_KV_KEY,
				updatedAt,
			);
		})();

		const row = this.db
			.prepare(
				`SELECT id, story_id, title, status, entity_ids_json, location_entity_id,
					source_node_id, resolved_node_id, updated_at
				FROM open_threads WHERE id = ?`,
			)
			.get(id) as OpenThreadRow | undefined;
		if (!row) throw new Error(`开放伏笔写入后读取失败：${id}`);
		return rowToOpenThread(row);
	}

	deleteOpenThread(storyId: string, id: string): boolean {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(id, "开放伏笔 id");
		return this.db.transaction(() => {
			const res = this.db
				.prepare("DELETE FROM open_threads WHERE id = ? AND story_id = ?")
				.run(id, storyId);
			if (res.changes > 0) {
				bumpStoryRevisionByDb(this.db, storyId, CODEX_REVISION_KV_KEY);
				return true;
			}
			return false;
		})();
	}
}
