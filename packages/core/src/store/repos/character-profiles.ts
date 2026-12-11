import { randomUUID } from "node:crypto";
import {
	type CharacterProfileFormat,
	type CharacterProfileRecord,
	type NewCharacterProfileInput,
	type UpdateCharacterProfileInput,
	assertAssetExt,
	assertAssetName,
	assertCharacterProfileFormat,
	assertProfilePayloadJson,
} from "../../domain/assets.js";
import {
	AssetRepo,
	optionalId,
	parseJsonObject,
	parseStringArray,
	serializeAssetJson,
} from "./assets-shared.js";
import { assertNonEmptyString } from "./shared.js";

interface ProfileRow {
	id: string;
	name: string;
	avatar_media_id: string | null;
	source_blob_id: string | null;
	format: CharacterProfileFormat;
	payload_json: string;
	ext_json: string;
	tags_json: string;
	folder: string | null;
	favorite: number;
	creator_notes: string;
	created_at: string;
	updated_at: string;
}

function rowToProfile(row: ProfileRow): CharacterProfileRecord {
	return {
		id: row.id,
		name: row.name,
		avatarMediaId: row.avatar_media_id,
		sourceBlobId: row.source_blob_id,
		format: row.format,
		payloadJson: row.payload_json,
		ext: parseJsonObject(row.ext_json, "角色档案扩展"),
		tags: parseStringArray(row.tags_json, "标签"),
		folder: row.folder,
		favorite: row.favorite === 1,
		creatorNotes: row.creator_notes,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class CharacterProfilesRepo extends AssetRepo {
	listCharacterProfiles(): CharacterProfileRecord[] {
		return (
			this.db
				.prepare(
					"SELECT * FROM character_profiles WHERE deleted_at IS NULL ORDER BY updated_at DESC, name ASC",
				)
				.all() as ProfileRow[]
		).map(rowToProfile);
	}

	getCharacterProfile(id: string): CharacterProfileRecord | null {
		assertNonEmptyString(id, "角色档案 id");
		const row = this.db
			.prepare(
				"SELECT * FROM character_profiles WHERE id = ? AND deleted_at IS NULL",
			)
			.get(id) as ProfileRow | undefined;
		return row ? rowToProfile(row) : null;
	}

	createCharacterProfile(
		input: NewCharacterProfileInput,
	): CharacterProfileRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "角色档案 id");
		const row = this.validate(input);
		const createdAt = input.createdAt ?? new Date().toISOString();
		this.requireUniqueId(this.db, "character_profiles", id);
		this.db
			.prepare(`INSERT INTO character_profiles (id, name, avatar_media_id, source_blob_id, format,
			payload_json, ext_json, tags_json, folder, favorite, creator_notes, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
			.run(
				id,
				row.name,
				row.avatarMediaId,
				row.sourceBlobId,
				row.format,
				row.payloadJson,
				serializeAssetJson(row.ext),
				serializeAssetJson(row.tags),
				row.folder,
				row.favorite ? 1 : 0,
				row.creatorNotes,
				createdAt,
				createdAt,
			);
		const saved = this.getCharacterProfile(id);
		if (!saved) throw new Error(`角色档案写入后读取失败：${id}`);
		return saved;
	}

	updateCharacterProfile(
		id: string,
		patch: UpdateCharacterProfileInput,
	): CharacterProfileRecord {
		const existing = this.getCharacterProfile(id);
		if (!existing) throw new Error(`角色档案不存在：${id}`);
		const row = this.validate({
			name: patch.name === undefined ? existing.name : patch.name,
			payloadJson:
				patch.payloadJson === undefined
					? existing.payloadJson
					: patch.payloadJson,
			avatarMediaId:
				patch.avatarMediaId === undefined
					? existing.avatarMediaId
					: patch.avatarMediaId,
			sourceBlobId:
				patch.sourceBlobId === undefined
					? existing.sourceBlobId
					: patch.sourceBlobId,
			format: patch.format === undefined ? existing.format : patch.format,
			ext: patch.ext === undefined ? existing.ext : patch.ext,
			tags: patch.tags === undefined ? existing.tags : patch.tags,
			folder: patch.folder === undefined ? existing.folder : patch.folder,
			favorite:
				patch.favorite === undefined ? existing.favorite : patch.favorite,
			creatorNotes:
				patch.creatorNotes === undefined
					? existing.creatorNotes
					: patch.creatorNotes,
		});
		this.db
			.prepare(`UPDATE character_profiles SET name = ?, avatar_media_id = ?, source_blob_id = ?,
			format = ?, payload_json = ?, ext_json = ?, tags_json = ?, folder = ?, favorite = ?,
			creator_notes = ?, updated_at = ? WHERE id = ?`)
			.run(
				row.name,
				row.avatarMediaId,
				row.sourceBlobId,
				row.format,
				row.payloadJson,
				serializeAssetJson(row.ext),
				serializeAssetJson(row.tags),
				row.folder,
				row.favorite ? 1 : 0,
				row.creatorNotes,
				new Date().toISOString(),
				id,
			);
		const saved = this.getCharacterProfile(id);
		if (!saved) throw new Error(`角色档案更新后读取失败：${id}`);
		return saved;
	}

	deleteCharacterProfile(id: string): boolean {
		assertNonEmptyString(id, "角色档案 id");
		return (
			this.db
				.prepare(
					"UPDATE character_profiles SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), id).changes > 0
		);
	}

	private validate(
		input: NewCharacterProfileInput | UpdateCharacterProfileInput,
	): {
		name: string;
		avatarMediaId: string | null;
		sourceBlobId: string | null;
		format: CharacterProfileFormat;
		payloadJson: string;
		ext: Readonly<Record<string, unknown>>;
		tags: readonly string[];
		folder: string | null;
		favorite: boolean;
		creatorNotes: string;
	} {
		if (input.name === undefined || input.payloadJson === undefined)
			throw new Error("角色档案名称与内容不能为空");
		const tags = input.tags ?? [];
		if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string"))
			throw new Error("标签必须是字符串数组");
		if (input.favorite !== undefined && typeof input.favorite !== "boolean")
			throw new Error("收藏状态必须是布尔值");
		if (
			input.creatorNotes !== undefined &&
			typeof input.creatorNotes !== "string"
		)
			throw new Error("创作者备注必须是字符串");
		return {
			name: assertAssetName(input.name, "角色档案名称"),
			avatarMediaId: optionalId(input.avatarMediaId, "头像媒体 id"),
			sourceBlobId: optionalId(input.sourceBlobId, "源媒体 id"),
			format: assertCharacterProfileFormat(input.format ?? "dramaticer"),
			payloadJson: assertProfilePayloadJson(input.payloadJson),
			ext: assertAssetExt(input.ext ?? {}),
			tags: [...tags],
			folder: optionalId(input.folder, "目录"),
			favorite: input.favorite ?? false,
			creatorNotes: input.creatorNotes ?? "",
		};
	}
}
