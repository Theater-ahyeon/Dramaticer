// StoryStore 的领域仓储：实体、实体候选与角色外观（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import { randomUUID } from "node:crypto";
import {
	type Entity,
	type EntityKind,
	type NewEntityInput,
	isEntityKind,
	normalizeEntityName,
} from "../../domain/entity.js";
import { CODEX_REVISION_KV_KEY, bumpStoryRevisionByDb } from "../revisions.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface EntityRow {
	readonly id: string;
	readonly story_id: string;
	readonly kind: string;
	readonly name: string;
	readonly description: string;
	readonly source: string;
	readonly created_at: string;
}

interface EntityAliasRow {
	readonly alias: string;
}

export interface ListEntitiesOptions {
	readonly kind?: EntityKind;
}

export interface ResolveEntitiesOptions {
	readonly storyId?: string;
}

interface NormalisedAlias {
	readonly alias: string;
	readonly normalized: string;
}

/** 故事实体的纯身份索引：本名优先于别名，共享歧义与空缺分开记录。 */
export class EntityReferenceIndex {
	readonly byId: ReadonlyMap<string, Entity>;
	readonly #canonical: ReadonlyMap<string, string | null>;
	readonly #alias: ReadonlyMap<string, string | null>;

	constructor(entities: readonly Entity[]) {
		const byId = new Map<string, Entity>();
		const canonical = new Map<string, Set<string>>();
		const alias = new Map<string, Set<string>>();
		const add = (
			map: Map<string, Set<string>>,
			key: string,
			entityId: string,
		) => {
			const ids = map.get(key);
			if (ids === undefined) map.set(key, new Set([entityId]));
			else ids.add(entityId);
		};
		for (const entity of entities) {
			byId.set(entity.id, entity);
			const canonicalKey = normalizeEntityName(entity.name);
			if (canonicalKey.length > 0) add(canonical, canonicalKey, entity.id);
			for (const value of [entity.name, ...entity.aliases]) {
				const aliasKey = normalizeEntityName(value);
				if (aliasKey.length > 0) add(alias, aliasKey, entity.id);
			}
		}
		const seal = (
			map: ReadonlyMap<string, Set<string>>,
		): ReadonlyMap<string, string | null> =>
			new Map(
				[...map].map(([key, ids]) => {
					const only = ids.size === 1 ? [...ids][0] : undefined;
					return [key, only ?? null] as const;
				}),
			);
		this.byId = byId;
		this.#canonical = seal(canonical);
		this.#alias = seal(alias);
	}

	#resolveId(ref: string): string | null | undefined {
		const trimmed = ref.trim();
		if (trimmed.length === 0) return undefined;
		if (this.byId.has(trimmed)) return trimmed;
		const normalized = normalizeEntityName(trimmed);
		if (normalized.length === 0) return undefined;
		const canonical = this.#canonical.get(normalized);
		if (canonical !== undefined) return canonical;
		return this.#alias.get(normalized);
	}

	/** 显式 ID 优先，其次唯一本名，再其次唯一别名；空缺与共享歧义均返回 null。 */
	resolve(ref: string): Entity | null {
		const id = this.#resolveId(ref);
		return id == null ? null : (this.byId.get(id) ?? null);
	}

	isAmbiguous(ref: string): boolean {
		const trimmed = ref.trim();
		if (trimmed.length === 0 || this.byId.has(trimmed)) return false;
		const normalized = normalizeEntityName(trimmed);
		if (normalized.length === 0) return false;
		const canonical = this.#canonical.get(normalized);
		if (canonical !== undefined) return canonical === null;
		return this.#alias.get(normalized) === null;
	}

	/** 未知但非歧义文本保留规范化键与原文，供人物视图区分非实体角色。 */
	resolveIdentity(
		ref: string,
	): { readonly key: string; readonly name: string } | null {
		const trimmed = ref.trim();
		if (trimmed.length === 0) return null;
		const entity = this.resolve(trimmed);
		if (entity !== null) {
			return { key: `entity:${entity.id}`, name: entity.name };
		}
		if (this.isAmbiguous(trimmed)) return null;
		const normalized = normalizeEntityName(trimmed);
		if (normalized.length === 0) return null;
		return { key: `name:${normalized}`, name: trimmed };
	}

	/** 实体身份比较：未知但非歧义文本按规范化文本比较。 */
	refersToSame(left: string, right: string): boolean {
		const resolvedLeft = this.resolve(left);
		const resolvedRight = this.resolve(right);
		if (resolvedLeft !== null || resolvedRight !== null) {
			return (
				resolvedLeft !== null &&
				resolvedRight !== null &&
				resolvedLeft.id === resolvedRight.id
			);
		}
		if (this.isAmbiguous(left) || this.isAmbiguous(right)) return false;
		return normalizeEntityName(left) === normalizeEntityName(right);
	}

	/** 知情者不再保留对应的局部误解；共享别名不匹配任何实体。 */
	pruneKnownBeliefs(
		beliefs: Readonly<Record<string, string>>,
		knowers: readonly string[],
	): Record<string, string> {
		return Object.fromEntries(
			Object.entries(beliefs).filter(
				([actor]) =>
					!knowers.some((knower) => this.refersToSame(knower, actor)),
			),
		);
	}
}

function normaliseAliases(aliases: readonly string[]): NormalisedAlias[] {
	if (!Array.isArray(aliases)) {
		throw new Error("实体别名必须是数组");
	}
	const seen = new Set<string>();
	const result: NormalisedAlias[] = [];
	for (const alias of aliases) {
		assertNonEmptyString(alias, "实体别名");
		const normalized = normalizeEntityName(alias);
		if (normalized.length === 0) {
			throw new Error(`实体别名去掉标点与空白后为空：${alias}`);
		}
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		result.push({ alias, normalized });
	}
	return result;
}

export class EntitiesRepo extends StoreRepo {
	/**
	 * 按规范化名称合并：同一故事里的同名实体只有一行，重复导入只补别名。
	 * 名称本身总是登记为别名，因此 resolveEntities 也能按名称命中。
	 */
	upsertEntity(input: NewEntityInput): Entity {
		assertNonEmptyString(input.storyId, "故事 id");
		if (!isEntityKind(input.kind)) {
			throw new Error(`实体类型不合法：${String(input.kind)}`);
		}
		assertNonEmptyString(input.name, "实体名称");
		assertNonEmptyString(input.source, "实体来源");
		const description = input.description ?? "";
		if (typeof description !== "string") {
			throw new Error("实体描述必须是字符串");
		}
		const normalizedName = normalizeEntityName(input.name);
		if (normalizedName.length === 0) {
			throw new Error(`实体名称去掉标点与空白后为空：${input.name}`);
		}
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		if (input.id !== undefined) {
			assertNonEmptyString(input.id, "实体 id");
		}
		const aliases = normaliseAliases(input.aliases ?? []);
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "实体的创建时间");
		const existing = this.db
			.prepare(
				`SELECT id, story_id, kind, name, description, source, created_at
				FROM entities WHERE story_id = ? AND normalized_name = ?`,
			)
			.get(input.storyId, normalizedName) as EntityRow | undefined;
		const insertAlias = this.db.prepare(
			`INSERT INTO entity_aliases (entity_id, story_id, alias, normalized_alias)
			VALUES (?, ?, ?, ?)
			ON CONFLICT (entity_id, normalized_alias) DO NOTHING`,
		);
		return this.db.transaction((): Entity => {
			if (existing) {
				for (const alias of aliases) {
					insertAlias.run(
						existing.id,
						input.storyId,
						alias.alias,
						alias.normalized,
					);
				}
				bumpStoryRevisionByDb(
					this.db,
					input.storyId,
					CODEX_REVISION_KV_KEY,
					createdAt,
				);
				const merged = this.getEntity(existing.id);
				if (!merged) {
					throw new Error(`实体读取失败：${existing.id}`);
				}
				return merged;
			}
			const id = input.id ?? randomUUID();
			if (this.getEntity(id)) {
				throw new Error(`实体已存在：${id}`);
			}
			this.db
				.prepare(
					`INSERT INTO entities
						(id, story_id, kind, name, normalized_name, description, source, created_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					id,
					input.storyId,
					input.kind,
					input.name,
					normalizedName,
					description,
					input.source,
					createdAt,
				);
			insertAlias.run(id, input.storyId, input.name, normalizedName);
			for (const alias of aliases) {
				insertAlias.run(id, input.storyId, alias.alias, alias.normalized);
			}
			bumpStoryRevisionByDb(
				this.db,
				input.storyId,
				CODEX_REVISION_KV_KEY,
				createdAt,
			);
			const entity = this.getEntity(id);
			if (!entity) {
				throw new Error(`实体写入后读取失败：${id}`);
			}
			return entity;
		})();
	}

	getEntity(id: string): Entity | null {
		const row = this.db
			.prepare(
				`SELECT id, story_id, kind, name, description, source, created_at
				FROM entities WHERE id = ?`,
			)
			.get(id) as EntityRow | undefined;
		return row ? this.#rowToEntity(row) : null;
	}

	findEntityByName(storyId: string, name: string): Entity | null {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(name, "实体名称");
		const normalized = normalizeEntityName(name);
		if (normalized.length === 0) return null;
		const row = this.db
			.prepare(
				`SELECT id, story_id, kind, name, description, source, created_at
				FROM entities WHERE story_id = ? AND normalized_name = ?`,
			)
			.get(storyId, normalized) as EntityRow | undefined;
		return row ? this.#rowToEntity(row) : null;
	}

	readEntityReferenceIndex(storyId: string): EntityReferenceIndex {
		return new EntityReferenceIndex(this.listEntities(storyId));
	}

	listEntities(storyId: string, options: ListEntitiesOptions = {}): Entity[] {
		assertNonEmptyString(storyId, "故事 id");
		if (options.kind !== undefined && !isEntityKind(options.kind)) {
			throw new Error(`实体类型不合法：${String(options.kind)}`);
		}
		const rows = this.db
			.prepare(
				`SELECT id, story_id, kind, name, description, source, created_at
				FROM entities
				WHERE story_id = @storyId AND (@kind IS NULL OR kind = @kind)
				ORDER BY row_id ASC`,
			)
			.all({ storyId, kind: options.kind ?? null }) as EntityRow[];
		return rows.map((row) => this.#rowToEntity(row));
	}

	/**
	 * 按规范化后的别名返回全部命中的实体。不同实体可以共用同一个别名
	 * （例如角色名同时作为某个世界书词条的主关键词），调用方拿到全部候选。
	 */
	resolveEntities(
		alias: string,
		options: ResolveEntitiesOptions = {},
	): Entity[] {
		assertNonEmptyString(alias, "实体别名");
		const normalized = normalizeEntityName(alias);
		if (normalized.length === 0) {
			throw new Error(`实体别名去掉标点与空白后为空：${alias}`);
		}
		if (options.storyId !== undefined) {
			assertNonEmptyString(options.storyId, "故事 id");
			if (!this.storyExists(options.storyId)) {
				throw new Error(`故事不存在：${options.storyId}`);
			}
		}
		const rows = this.db
			.prepare(
				`SELECT e.id, e.story_id, e.kind, e.name, e.description, e.source, e.created_at
				FROM entities AS e
				JOIN entity_aliases AS a ON a.entity_id = e.id
				WHERE a.normalized_alias = @normalized
					AND (@storyId IS NULL OR e.story_id = @storyId)
				ORDER BY e.row_id ASC`,
			)
			.all({
				normalized,
				storyId: options.storyId ?? null,
			}) as EntityRow[];
		return rows.map((row) => this.#rowToEntity(row));
	}

	addEntityAlias(entityId: string, alias: string): Entity {
		assertNonEmptyString(entityId, "实体 id");
		const entity = this.getEntity(entityId);
		if (!entity) {
			throw new Error(`实体不存在：${entityId}`);
		}
		assertNonEmptyString(alias, "实体别名");
		const normalized = normalizeEntityName(alias);
		if (normalized.length === 0) {
			throw new Error(`实体别名去掉标点与空白后为空：${alias}`);
		}
		this.db.transaction(() => {
			this.db
				.prepare(
					`INSERT INTO entity_aliases (entity_id, story_id, alias, normalized_alias)
					VALUES (?, ?, ?, ?)
					ON CONFLICT (entity_id, normalized_alias) DO NOTHING`,
				)
				.run(entity.id, entity.storyId, alias, normalized);
			bumpStoryRevisionByDb(this.db, entity.storyId, CODEX_REVISION_KV_KEY);
		})();
		const updated = this.getEntity(entity.id);
		if (!updated) {
			throw new Error(`实体读取失败：${entity.id}`);
		}
		return updated;
	}

	/** 更改实体显示名，同时将旧名保留为别名，确保按 entity_id 与历史别名均可稳定寻址。 */
	renameEntity(entityId: string, newName: string): Entity {
		assertNonEmptyString(entityId, "实体 id");
		const entity = this.getEntity(entityId);
		if (!entity) {
			throw new Error(`实体不存在：${entityId}`);
		}
		assertNonEmptyString(newName, "新实体名称");
		const trimmed = newName.trim();
		const normalized = normalizeEntityName(trimmed);
		if (normalized.length === 0) {
			throw new Error(`新实体名称去掉标点与空白后为空：${newName}`);
		}
		this.db.transaction(() => {
			this.db
				.prepare(
					"UPDATE entities SET name = ?, normalized_name = ? WHERE id = ?",
				)
				.run(trimmed, normalized, entity.id);
			this.db
				.prepare(
					`INSERT INTO entity_aliases (entity_id, story_id, alias, normalized_alias)
					VALUES (?, ?, ?, ?)
					ON CONFLICT (entity_id, normalized_alias) DO NOTHING`,
				)
				.run(entity.id, entity.storyId, trimmed, normalized);
			const oldNorm = normalizeEntityName(entity.name);
			if (oldNorm.length > 0) {
				this.db
					.prepare(
						`INSERT INTO entity_aliases (entity_id, story_id, alias, normalized_alias)
						VALUES (?, ?, ?, ?)
						ON CONFLICT (entity_id, normalized_alias) DO NOTHING`,
					)
					.run(entity.id, entity.storyId, entity.name, oldNorm);
			}
			bumpStoryRevisionByDb(this.db, entity.storyId, CODEX_REVISION_KV_KEY);
		})();
		const updated = this.getEntity(entity.id);
		if (!updated) {
			throw new Error(`实体读取失败：${entity.id}`);
		}
		return updated;
	}

	#rowToEntity(row: EntityRow): Entity {
		if (!isEntityKind(row.kind)) {
			throw new Error(`实体 ${row.id} 的类型不合法：${row.kind}`);
		}
		const aliases = this.db
			.prepare(
				"SELECT alias FROM entity_aliases WHERE entity_id = ? ORDER BY rowid ASC",
			)
			.all(row.id) as EntityAliasRow[];
		return {
			id: row.id,
			storyId: row.story_id,
			kind: row.kind,
			name: row.name,
			description: row.description,
			source: row.source,
			createdAt: row.created_at,
			aliases: aliases.map((alias) => alias.alias),
		};
	}
}
