import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "@dramaticer/core";
import type {
	BackgroundAssetRecord,
	BackgroundAssetUpsertInput,
} from "@dramaticer/protocol";
import { requireStoryExists } from "./repo-shared.js";

interface BackgroundAssetRow {
	readonly id: string;
	readonly story_id: string;
	readonly scene_key: string;
	readonly location: string;
	readonly mood_tag: string;
	readonly prompt_summary: string;
	readonly media_path: string | null;
	readonly source_node_id: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

export function normalizeSceneKey(
	location?: string | null,
	moodTag?: string | null,
	explicitKey?: string | null,
): string {
	const raw =
		explicitKey !== undefined &&
		explicitKey !== null &&
		explicitKey.trim().length > 0
			? explicitKey.trim()
			: [location, moodTag]
					.filter(
						(item): item is string =>
							typeof item === "string" && item.trim().length > 0,
					)
					.map((item) => item.trim())
					.join("-");
	const cleaned = raw
		.toLowerCase()
		.replace(/[\\/:*?"<>|\s]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 80);
	return cleaned.length > 0 ? cleaned : "default";
}

export function toBackgroundAssetMediaUrl(
	storyId: string,
	id: string,
	updatedAt: string,
	mediaPath: string | null,
): string | null {
	if (mediaPath === null || mediaPath.trim().length === 0) return null;
	return `/api/stories/${encodeURIComponent(storyId)}/stage/background/${encodeURIComponent(id)}/file?v=${encodeURIComponent(updatedAt)}`;
}

function rowToBackgroundAsset(row: BackgroundAssetRow): BackgroundAssetRecord {
	return {
		id: row.id,
		storyId: row.story_id,
		sceneKey: row.scene_key,
		location: row.location,
		moodTag: row.mood_tag,
		promptSummary: row.prompt_summary,
		mediaPath: row.media_path,
		mediaUrl: toBackgroundAssetMediaUrl(
			row.story_id,
			row.id,
			row.updated_at,
			row.media_path,
		),
		sourceNodeId: row.source_node_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function listBackgroundAssets(
	db: SqliteExtensionPort,
	storyId: string,
): BackgroundAssetRecord[] {
	requireStoryExists(db, storyId);
	const rows = db
		.prepare(
			"SELECT * FROM background_assets WHERE story_id = ? ORDER BY updated_at DESC, id ASC",
		)
		.all(storyId) as BackgroundAssetRow[];
	return rows.map(rowToBackgroundAsset);
}

export function getBackgroundAsset(
	db: SqliteExtensionPort,
	id: string,
): BackgroundAssetRecord | null {
	if (id.trim().length === 0) return null;
	const row = db
		.prepare("SELECT * FROM background_assets WHERE id = ?")
		.get(id) as BackgroundAssetRow | undefined;
	return row === undefined ? null : rowToBackgroundAsset(row);
}

export function getBackgroundAssetBySceneKey(
	db: SqliteExtensionPort,
	storyId: string,
	sceneKey: string,
): BackgroundAssetRecord | null {
	requireStoryExists(db, storyId);
	const normalized = normalizeSceneKey(null, null, sceneKey);
	const row = db
		.prepare(
			"SELECT * FROM background_assets WHERE story_id = ? AND scene_key = ?",
		)
		.get(storyId, normalized) as BackgroundAssetRow | undefined;
	return row === undefined ? null : rowToBackgroundAsset(row);
}

export function upsertBackgroundAsset(
	db: SqliteExtensionPort,
	storyId: string,
	input: BackgroundAssetUpsertInput,
): BackgroundAssetRecord {
	requireStoryExists(db, storyId);
	const sourceNodeId =
		input.sourceNodeId === undefined ? null : input.sourceNodeId;
	if (sourceNodeId !== null) {
		const nodeRow = db
			.prepare("SELECT story_id FROM nodes WHERE id = ?")
			.get(sourceNodeId) as { readonly story_id: string } | undefined;
		if (nodeRow === undefined || nodeRow.story_id !== storyId) {
			throw new Error(`舞台背景资产引用的楼层不属于该故事：${sourceNodeId}`);
		}
	}
	const sceneKey = normalizeSceneKey(
		input.location,
		input.moodTag,
		input.sceneKey,
	);
	const existing = getBackgroundAssetBySceneKey(db, storyId, sceneKey);
	const now = new Date().toISOString();
	const location = (input.location ?? existing?.location ?? "").trim();
	const moodTag = (input.moodTag ?? existing?.moodTag ?? "").trim();
	const promptSummary = (
		input.promptSummary ??
		existing?.promptSummary ??
		""
	).trim();
	const mediaPath =
		input.mediaPath !== undefined
			? input.mediaPath
			: (existing?.mediaPath ?? null);
	const effectiveNodeId = sourceNodeId ?? existing?.sourceNodeId ?? null;
	const id = existing?.id ?? randomUUID();

	db.prepare(
		`INSERT INTO background_assets (
			id, story_id, scene_key, location, mood_tag, prompt_summary, media_path, source_node_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (story_id, scene_key) DO UPDATE SET
			location = excluded.location,
			mood_tag = excluded.mood_tag,
			prompt_summary = excluded.prompt_summary,
			media_path = excluded.media_path,
			source_node_id = excluded.source_node_id,
			updated_at = excluded.updated_at`,
	).run(
		id,
		storyId,
		sceneKey,
		location,
		moodTag,
		promptSummary,
		mediaPath,
		effectiveNodeId,
		existing?.createdAt ?? now,
		now,
	);
	const saved = getBackgroundAssetBySceneKey(db, storyId, sceneKey);
	if (saved === null) {
		throw new Error(`舞台背景资产保存失败：${sceneKey}`);
	}
	return saved;
}

export function updateBackgroundAssetMedia(
	db: SqliteExtensionPort,
	id: string,
	mediaPath: string | null,
	updatedAt = new Date().toISOString(),
): BackgroundAssetRecord {
	const existing = getBackgroundAsset(db, id);
	if (existing === null) {
		throw new Error(`舞台背景资产不存在：${id}`);
	}
	db.prepare(
		"UPDATE background_assets SET media_path = ?, updated_at = ? WHERE id = ?",
	).run(mediaPath, updatedAt, id);
	const updated = getBackgroundAsset(db, id);
	if (updated === null) {
		throw new Error(`舞台背景资产更新失败：${id}`);
	}
	return updated;
}

export function deleteBackgroundAsset(
	db: SqliteExtensionPort,
	id: string,
): boolean {
	if (id.trim().length === 0) return false;
	const result = db
		.prepare("DELETE FROM background_assets WHERE id = ?")
		.run(id);
	return result.changes > 0;
}
