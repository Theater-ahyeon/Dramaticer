import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { NewMediaBlobInput } from "../domain/assets.js";

export type RawSqlRow = Record<string, string | number | null>;

export interface StoryPackAssetsInput {
	readonly story: { readonly cardId?: string };
	readonly characterProfiles?: readonly RawSqlRow[];
	readonly loreLibraries?: readonly RawSqlRow[];
	readonly loreLibraryLinks?: readonly RawSqlRow[];
	readonly textTransforms?: readonly RawSqlRow[];
	readonly storyCastMembers?: readonly RawSqlRow[];
	readonly mediaBlobs?: readonly RawSqlRow[];
	readonly mediaBlobContents?: ReadonlyMap<string, Uint8Array>;
}

const CHARACTER_PROFILE_CONTENT_KEYS = [
	"name",
	"avatar_media_id",
	"source_blob_id",
	"format",
	"payload_json",
	"ext_json",
	"tags_json",
	"folder",
	"favorite",
	"creator_notes",
] as const;

const TEXT_TRANSFORM_CONTENT_KEYS = [
	"name",
	"find_regex",
	"replace_string",
	"trim_strings_json",
	"placement_json",
	"disabled",
	"display_only",
	"prompt_only",
	"min_depth",
	"max_depth",
	"macro_mode",
	"sort_order",
	"ext_json",
] as const;

const LORE_LIBRARY_CONTENT_KEYS = [
	"name",
	"description",
	"entries_json",
	"ext_json",
] as const;

function tableExistsLocal(db: Database.Database, tableName: string): boolean {
	const row = db
		.prepare(
			"SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
		)
		.get(tableName) as { readonly present: number } | undefined;
	return row !== undefined;
}

function tableHasColumn(
	db: Database.Database,
	table: string,
	column: string,
): boolean {
	return (
		db.pragma(`table_info(${table})`) as { readonly name: string }[]
	).some((row) => row.name === column);
}

function insertAssetRow(
	db: Database.Database,
	table: string,
	row: RawSqlRow,
): void {
	const cols = Object.keys(row);
	if (cols.length === 0) return;
	const placeholders = cols.map(() => "?").join(", ");
	db.prepare(
		`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`,
	).run(...cols.map((col) => row[col] ?? null));
}

function hasSameContent(
	row: RawSqlRow,
	existing: RawSqlRow,
	keys: readonly string[],
): boolean {
	return keys.every((key) => (row[key] ?? null) === (existing[key] ?? null));
}

function reuseOrCopyAsset(
	db: Database.Database,
	table: string,
	row: RawSqlRow,
	contentKeys: readonly string[],
	reuseByContent: boolean,
): string {
	const id = String(row.id);
	const deletedFilter = tableHasColumn(db, table, "deleted_at")
		? " AND deleted_at IS NULL"
		: "";
	const existing = db
		.prepare(`SELECT * FROM ${table} WHERE id = ?${deletedFilter}`)
		.get(id) as RawSqlRow | undefined;
	if (existing !== undefined && hasSameContent(row, existing, contentKeys)) {
		return id;
	}
	if (
		existing !== undefined ||
		db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)
	) {
		const newId = randomUUID();
		insertAssetRow(db, table, {
			...row,
			id: newId,
			...(tableHasColumn(db, table, "deleted_at") ? { deleted_at: null } : {}),
		});
		return newId;
	}
	if (reuseByContent) {
		const sameContent = db
			.prepare(
				`SELECT id FROM ${table} WHERE ${contentKeys.map((key) => `${key} IS ?`).join(" AND ")}${deletedFilter} ORDER BY updated_at DESC, id ASC LIMIT 1`,
			)
			.get(...contentKeys.map((key) => row[key] ?? null)) as
			| { readonly id: string }
			| undefined;
		if (sameContent !== undefined) return sameContent.id;
	}
	insertAssetRow(db, table, {
		...row,
		...(tableHasColumn(db, table, "deleted_at") ? { deleted_at: null } : {}),
	});
	return id;
}

function addMediaReference(
	ids: Set<string>,
	value: string | number | null | undefined,
): void {
	if (typeof value !== "string" || value.length === 0) return;
	const reference = value.trim();
	if (reference.length === 0) return;
	const match = /(?:^|\/)blobs\/(?:[^/]+\/)?([^/?#]+)(?:[?#].*)?$/.exec(
		reference,
	);
	if (match?.[1]) ids.add(match[1]);
	else if (!reference.includes("/")) ids.add(reference);
}

export interface StoryPackAssetsReadResult {
	readonly characterProfiles: RawSqlRow[];
	readonly loreLibraries: RawSqlRow[];
	readonly loreLibraryLinks: RawSqlRow[];
	readonly textTransforms: RawSqlRow[];
	readonly storyCastMembers: RawSqlRow[];
	readonly mediaBlobs: RawSqlRow[];
	readonly mediaBlobIds: string[];
}

export function readStoryPackAssets(
	db: Database.Database,
	storyId: string,
	primaryProfileId: string | null,
	storyMedia: readonly RawSqlRow[],
): StoryPackAssetsReadResult {
	const storyCastMembers = tableExistsLocal(db, "story_cast_members")
		? (db
				.prepare(
					"SELECT * FROM story_cast_members WHERE story_id = ? AND deleted_at IS NULL ORDER BY sort_order ASC, profile_id ASC",
				)
				.all(storyId) as RawSqlRow[])
		: [];
	const profileIds = new Set<string>();
	if (primaryProfileId !== null) profileIds.add(primaryProfileId);
	for (const member of storyCastMembers) {
		if (typeof member.profile_id === "string" && member.profile_id.length > 0) {
			profileIds.add(member.profile_id);
		}
	}
	const profileIdList = [...profileIds];
	const characterProfiles =
		profileIdList.length === 0 || !tableExistsLocal(db, "character_profiles")
			? []
			: (db
					.prepare(
						`SELECT * FROM character_profiles WHERE id IN (${profileIdList.map(() => "?").join(", ")}) AND deleted_at IS NULL ORDER BY name ASC, id ASC`,
					)
					.all(...profileIdList) as RawSqlRow[]);
	const loreLibraryLinks = tableExistsLocal(db, "lore_library_links")
		? (db
				.prepare(
					"SELECT * FROM lore_library_links WHERE story_id = ? AND deleted_at IS NULL ORDER BY priority DESC, library_id ASC",
				)
				.all(storyId) as RawSqlRow[])
		: [];
	const loreLibraries =
		loreLibraryLinks.length === 0 || !tableExistsLocal(db, "lore_libraries")
			? []
			: (db
					.prepare(
						`SELECT * FROM lore_libraries WHERE id IN (${loreLibraryLinks.map(() => "?").join(", ")}) AND deleted_at IS NULL ORDER BY name ASC`,
					)
					.all(
						...loreLibraryLinks.map((row) => String(row.library_id)),
					) as RawSqlRow[]);
	const textTransforms = tableExistsLocal(db, "text_transforms")
		? (db
				.prepare(
					"SELECT * FROM text_transforms WHERE deleted_at IS NULL ORDER BY sort_order ASC, updated_at DESC, id ASC",
				)
				.all() as RawSqlRow[])
		: [];

	const mediaIds = new Set<string>();
	for (const profile of characterProfiles) {
		addMediaReference(mediaIds, profile.avatar_media_id);
		addMediaReference(mediaIds, profile.source_blob_id);
	}
	for (const row of storyMedia) addMediaReference(mediaIds, row.file_name);
	if (tableExistsLocal(db, "background_assets")) {
		const rows = db
			.prepare("SELECT media_path FROM background_assets WHERE story_id = ?")
			.all(storyId) as RawSqlRow[];
		for (const row of rows) addMediaReference(mediaIds, row.media_path);
	}
	if (tableExistsLocal(db, "node_attachments")) {
		const rows = db
			.prepare("SELECT media_id FROM node_attachments WHERE story_id = ?")
			.all(storyId) as RawSqlRow[];
		for (const row of rows) addMediaReference(mediaIds, row.media_id);
	}
	const mediaRefs = [...mediaIds];
	const mediaBlobs =
		mediaRefs.length === 0 || !tableExistsLocal(db, "media_blobs")
			? []
			: (db
					.prepare(
						`SELECT * FROM media_blobs WHERE id IN (${mediaRefs.map(() => "?").join(", ")}) OR sha256 IN (${mediaRefs.map(() => "?").join(", ")}) ORDER BY created_at ASC, id ASC`,
					)
					.all(...mediaRefs, ...mediaRefs) as RawSqlRow[]);

	return {
		characterProfiles,
		loreLibraries,
		loreLibraryLinks,
		textTransforms,
		storyCastMembers,
		mediaBlobs,
		mediaBlobIds: mediaBlobs.map((row) => String(row.id)),
	};
}

export function writeStoryPackPreStoryAssets(
	db: Database.Database,
	snapshot: StoryPackAssetsInput,
	options: {
		readonly mediaBlobContents?: ReadonlyMap<string, Uint8Array>;
		readonly mediaBlobWriter?: (input: NewMediaBlobInput) => {
			readonly created: boolean;
			readonly absolutePath: string;
		};
	},
): {
	readonly mediaIdMap: Map<string, string>;
	readonly profileIdMap: Map<string, string>;
	readonly cardId: string | null;
} {
	const mediaIdMap = new Map<string, string>();
	const mediaBlobContents =
		options.mediaBlobContents ?? snapshot.mediaBlobContents;
	for (const blob of snapshot.mediaBlobs ?? []) {
		const blobId = String(blob.id);
		const blobSha = String(blob.sha256);
		const content =
			mediaBlobContents?.get(blobId) ?? mediaBlobContents?.get(blobSha);
		if (content === undefined) {
			const existing = db
				.prepare(
					"SELECT id FROM media_blobs WHERE id = ? OR sha256 = ? LIMIT 1",
				)
				.get(blobId, blobSha) as { readonly id: string } | undefined;
			if (existing !== undefined) {
				mediaIdMap.set(blobId, existing.id);
				mediaIdMap.set(blobSha, existing.id);
				continue;
			}
			throw new Error(`故事包缺少媒体内容：${blobId}`);
		}
		if (options.mediaBlobWriter === undefined) {
			throw new Error("导入故事包媒体内容时必须提供 mediaBlobWriter");
		}
		const sha256 = createHash("sha256").update(content).digest("hex");
		if (sha256 !== blobSha) {
			throw new Error(`故事包媒体内容校验失败：${blobId}`);
		}
		options.mediaBlobWriter({
			id: blobId,
			content,
			mimeType: String(blob.mime_type),
			kind: blob.kind as NewMediaBlobInput["kind"],
			filename:
				typeof blob.filename === "string" && blob.filename.length > 0
					? blob.filename
					: undefined,
		});
		const saved = db
			.prepare("SELECT id FROM media_blobs WHERE sha256 = ?")
			.get(sha256) as { readonly id: string } | undefined;
		if (saved === undefined) {
			throw new Error(`媒体写入后读取失败：${blobId}`);
		}
		mediaIdMap.set(blobId, saved.id);
		mediaIdMap.set(sha256, saved.id);
	}

	const profileIdMap = new Map<string, string>();
	for (const profile of snapshot.characterProfiles ?? []) {
		const remappedAvatar =
			typeof profile.avatar_media_id === "string"
				? (mediaIdMap.get(profile.avatar_media_id) ?? profile.avatar_media_id)
				: (profile.avatar_media_id ?? null);
		const remappedSource =
			typeof profile.source_blob_id === "string"
				? (mediaIdMap.get(profile.source_blob_id) ?? profile.source_blob_id)
				: (profile.source_blob_id ?? null);
		const savedId = reuseOrCopyAsset(
			db,
			"character_profiles",
			{
				...profile,
				avatar_media_id: remappedAvatar,
				source_blob_id: remappedSource,
				ext_json: profile.ext_json ?? "{}",
			},
			CHARACTER_PROFILE_CONTENT_KEYS,
			false,
		);
		profileIdMap.set(String(profile.id), savedId);
	}

	const rawCardId = snapshot.story.cardId ?? null;
	const cardId =
		rawCardId === null ? null : (profileIdMap.get(rawCardId) ?? rawCardId);
	return { mediaIdMap, profileIdMap, cardId };
}

export function writeStoryPackPostStoryAssets(
	db: Database.Database,
	snapshot: StoryPackAssetsInput,
	newStoryId: string,
): void {
	for (const row of snapshot.textTransforms ?? []) {
		reuseOrCopyAsset(
			db,
			"text_transforms",
			{ ...row, ext_json: row.ext_json ?? "{}" },
			TEXT_TRANSFORM_CONTENT_KEYS,
			false,
		);
	}

	const libraryIdMap = new Map<string, string>();
	for (const row of snapshot.loreLibraries ?? []) {
		const reusedId = reuseOrCopyAsset(
			db,
			"lore_libraries",
			row,
			LORE_LIBRARY_CONTENT_KEYS,
			true,
		);
		libraryIdMap.set(String(row.id), reusedId);
	}
	for (const link of snapshot.loreLibraryLinks ?? []) {
		const libraryId = libraryIdMap.get(String(link.library_id));
		if (libraryId === undefined) {
			throw new Error(`故事包缺少绑定设定库：${String(link.library_id)}`);
		}
		insertAssetRow(db, "lore_library_links", {
			...link,
			story_id: newStoryId,
			library_id: libraryId,
			deleted_at: null,
		});
	}
}

export function writeStoryPackCastMembers(
	db: Database.Database,
	snapshot: StoryPackAssetsInput,
	newStoryId: string,
	profileIdMap: ReadonlyMap<string, string>,
	entityIdMap: ReadonlyMap<string, string>,
): void {
	for (const member of snapshot.storyCastMembers ?? []) {
		const rawProfileId = String(member.profile_id);
		const profileId = profileIdMap.get(rawProfileId);
		if (profileId === undefined) {
			throw new Error(`故事包缺少演职员角色档案：${rawProfileId}`);
		}
		const entityId =
			typeof member.entity_id === "string" && member.entity_id.length > 0
				? (entityIdMap.get(member.entity_id) ?? member.entity_id)
				: null;
		insertAssetRow(db, "story_cast_members", {
			...member,
			story_id: newStoryId,
			profile_id: profileId,
			entity_id: entityId,
			deleted_at: null,
		});
	}
}
