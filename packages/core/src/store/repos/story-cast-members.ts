import {
	type StoryCastMemberRecord,
	type UpsertStoryCastMemberInput,
	assertAssetInteger,
	assertAssetStringList,
	assertAssetUnitInterval,
} from "../../domain/assets.js";
import {
	AssetRepo,
	optionalId,
	parseStringArray,
	serializeAssetJson,
} from "./assets-shared.js";
import { assertNonEmptyString } from "./shared.js";

interface StoryCastMemberRow {
	story_id: string;
	profile_id: string;
	entity_id: string | null;
	talkativeness: number;
	muted: number;
	sort_order: number;
	trigger_keywords_json: string;
	updated_at: string;
}

function rowToCastMember(row: StoryCastMemberRow): StoryCastMemberRecord {
	return {
		storyId: row.story_id,
		profileId: row.profile_id,
		entityId: row.entity_id,
		talkativeness: row.talkativeness,
		muted: row.muted === 1,
		sortOrder: row.sort_order,
		triggerKeywords: parseStringArray(row.trigger_keywords_json, "触发词"),
		updatedAt: row.updated_at,
	};
}

export class StoryCastMembersRepo extends AssetRepo {
	listStoryCastMembers(storyId: string): StoryCastMemberRecord[] {
		this.requireStory(storyId);
		return (
			this.db
				.prepare(
					`SELECT story_id, profile_id, entity_id, talkativeness, muted, sort_order, trigger_keywords_json, updated_at
					FROM story_cast_members
					WHERE story_id = ? AND deleted_at IS NULL
					ORDER BY sort_order ASC, profile_id ASC`,
				)
				.all(storyId) as StoryCastMemberRow[]
		).map(rowToCastMember);
	}

	getStoryCastMember(
		storyId: string,
		profileId: string,
	): StoryCastMemberRecord | null {
		this.requireStory(storyId);
		assertNonEmptyString(profileId, "角色档案 id");
		const row = this.db
			.prepare(
				`SELECT story_id, profile_id, entity_id, talkativeness, muted, sort_order, trigger_keywords_json, updated_at
				FROM story_cast_members
				WHERE story_id = ? AND profile_id = ? AND deleted_at IS NULL`,
			)
			.get(storyId, profileId) as StoryCastMemberRow | undefined;
		return row ? rowToCastMember(row) : null;
	}

	upsertStoryCastMember(
		input: UpsertStoryCastMemberInput,
	): StoryCastMemberRecord {
		this.requireStory(input.storyId);
		assertNonEmptyString(input.profileId, "角色档案 id");
		const profileExists = this.db
			.prepare(
				"SELECT 1 FROM character_profiles WHERE id = ? AND deleted_at IS NULL",
			)
			.get(input.profileId);
		if (!profileExists) {
			throw new Error(`角色档案不存在：${input.profileId}`);
		}
		const entityId = optionalId(input.entityId, "实体 id");
		const talkativeness = assertAssetUnitInterval(
			input.talkativeness ?? 0.5,
			"发言倾向",
		);
		if (input.muted !== undefined && typeof input.muted !== "boolean") {
			throw new Error("静音状态必须是布尔值");
		}
		const muted = input.muted ?? false;
		const sortOrder =
			input.sortOrder === undefined
				? 0
				: assertAssetInteger(input.sortOrder, "排序", Number.MIN_SAFE_INTEGER);
		const triggerKeywords = assertAssetStringList(
			input.triggerKeywords ?? [],
			"触发词",
		);
		const updatedAt = input.updatedAt ?? new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO story_cast_members
				(story_id, profile_id, entity_id, talkativeness, muted, sort_order, trigger_keywords_json, updated_at, deleted_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
				ON CONFLICT(story_id, profile_id) DO UPDATE SET
					entity_id = excluded.entity_id,
					talkativeness = excluded.talkativeness,
					muted = excluded.muted,
					sort_order = excluded.sort_order,
					trigger_keywords_json = excluded.trigger_keywords_json,
					updated_at = excluded.updated_at,
					deleted_at = NULL`,
			)
			.run(
				input.storyId,
				input.profileId,
				entityId,
				talkativeness,
				muted ? 1 : 0,
				sortOrder,
				serializeAssetJson(triggerKeywords),
				updatedAt,
			);
		const saved = this.getStoryCastMember(input.storyId, input.profileId);
		if (!saved) {
			throw new Error(`故事演职员写入后读取失败：${input.profileId}`);
		}
		return saved;
	}

	removeStoryCastMember(storyId: string, profileId: string): boolean {
		this.requireStory(storyId);
		assertNonEmptyString(profileId, "角色档案 id");
		return (
			this.db
				.prepare(
					"UPDATE story_cast_members SET deleted_at = ? WHERE story_id = ? AND profile_id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), storyId, profileId).changes > 0
		);
	}
}
