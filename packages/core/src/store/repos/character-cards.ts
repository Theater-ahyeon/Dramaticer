import { randomUUID } from "node:crypto";
import {
	type CharacterCardFormat,
	type CharacterCardRecord,
	type NewCharacterCardInput,
	type UpdateCharacterCardInput,
	assertAssetName,
	assertCardPayloadJson,
	assertCharacterCardFormat,
} from "../../domain/assets.js";
import {
	AssetRepo,
	optionalId,
	parseStringArray,
	serializeAssetJson,
} from "./assets-shared.js";
import { assertNonEmptyString } from "./shared.js";

interface CardRow {
	id: string;
	name: string;
	avatar_media_id: string | null;
	format: CharacterCardFormat;
	payload_json: string;
	tags_json: string;
	folder: string | null;
	favorite: number;
	creator_notes: string;
	created_at: string;
	updated_at: string;
}

function rowToCard(row: CardRow): CharacterCardRecord {
	return {
		id: row.id,
		name: row.name,
		avatarMediaId: row.avatar_media_id,
		format: row.format,
		payloadJson: row.payload_json,
		tags: parseStringArray(row.tags_json, "标签"),
		folder: row.folder,
		favorite: row.favorite === 1,
		creatorNotes: row.creator_notes,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class CharacterCardsRepo extends AssetRepo {
	listCharacterCards(): CharacterCardRecord[] {
		return (
			this.db
				.prepare(
					"SELECT * FROM character_cards WHERE deleted_at IS NULL ORDER BY updated_at DESC, name ASC",
				)
				.all() as CardRow[]
		).map(rowToCard);
	}

	getCharacterCard(id: string): CharacterCardRecord | null {
		assertNonEmptyString(id, "角色卡 id");
		const row = this.db
			.prepare(
				"SELECT * FROM character_cards WHERE id = ? AND deleted_at IS NULL",
			)
			.get(id) as CardRow | undefined;
		return row ? rowToCard(row) : null;
	}

	createCharacterCard(input: NewCharacterCardInput): CharacterCardRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "角色卡 id");
		const row = this.validate(input);
		const createdAt = input.createdAt ?? new Date().toISOString();
		this.requireUniqueId(this.db, "character_cards", id);
		this.db
			.prepare(`INSERT INTO character_cards (id, name, avatar_media_id, format, payload_json, tags_json,
			folder, favorite, creator_notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
			.run(
				id,
				row.name,
				row.avatarMediaId,
				row.format,
				row.payloadJson,
				serializeAssetJson(row.tags),
				row.folder,
				row.favorite ? 1 : 0,
				row.creatorNotes,
				createdAt,
				createdAt,
			);
		const saved = this.getCharacterCard(id);
		if (!saved) throw new Error(`角色卡写入后读取失败：${id}`);
		return saved;
	}

	updateCharacterCard(
		id: string,
		patch: UpdateCharacterCardInput,
	): CharacterCardRecord {
		const existing = this.getCharacterCard(id);
		if (!existing) throw new Error(`角色卡不存在：${id}`);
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
			format: patch.format === undefined ? existing.format : patch.format,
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
			.prepare(`UPDATE character_cards SET name = ?, avatar_media_id = ?, format = ?, payload_json = ?,
			tags_json = ?, folder = ?, favorite = ?, creator_notes = ?, updated_at = ? WHERE id = ?`)
			.run(
				row.name,
				row.avatarMediaId,
				row.format,
				row.payloadJson,
				serializeAssetJson(row.tags),
				row.folder,
				row.favorite ? 1 : 0,
				row.creatorNotes,
				new Date().toISOString(),
				id,
			);
		const saved = this.getCharacterCard(id);
		if (!saved) throw new Error(`角色卡更新后读取失败：${id}`);
		return saved;
	}

	deleteCharacterCard(id: string): boolean {
		assertNonEmptyString(id, "角色卡 id");
		return (
			this.db
				.prepare(
					"UPDATE character_cards SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
				)
				.run(new Date().toISOString(), id).changes > 0
		);
	}

	private validate(input: NewCharacterCardInput | UpdateCharacterCardInput): {
		name: string;
		avatarMediaId: string | null;
		format: CharacterCardFormat;
		payloadJson: string;
		tags: readonly string[];
		folder: string | null;
		favorite: boolean;
		creatorNotes: string;
	} {
		if (input.name === undefined || input.payloadJson === undefined)
			throw new Error("角色卡名称与内容不能为空");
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
			name: assertAssetName(input.name, "角色卡名称"),
			avatarMediaId: optionalId(input.avatarMediaId, "头像媒体 id"),
			format: assertCharacterCardFormat(input.format ?? "dramaticer"),
			payloadJson: assertCardPayloadJson(input.payloadJson),
			tags: [...tags],
			folder: optionalId(input.folder, "目录"),
			favorite: input.favorite ?? false,
			creatorNotes: input.creatorNotes ?? "",
		};
	}
}
