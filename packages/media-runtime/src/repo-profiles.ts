import type { SqliteExtensionPort } from "@dramaticer/core";
import {
	type CharacterVisualProfileRecord,
	type SaveCharacterVisualProfilesInput,
	isVisualProfileSource,
} from "@dramaticer/protocol";
import {
	assertCharacterVisualProfile,
	assertUniqueVisualProfiles,
	mergeVisualProfileRespectingLocks,
} from "@dramaticer/visual-stage";
import {
	assertNonEmptyText,
	requireStoryExists,
	serializeJson,
} from "./repo-shared.js";

interface CharacterVisualProfileRow {
	readonly story_id: string;
	readonly character: string;
	readonly profile: string;
	readonly source: string;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToCharacterVisualProfile(
	row: CharacterVisualProfileRow,
): CharacterVisualProfileRecord {
	if (!isVisualProfileSource(row.source)) {
		throw new Error(
			`故事 ${row.story_id} 的视觉档案 ${row.character} 来源不合法：${row.source}`,
		);
	}
	const profile = assertCharacterVisualProfile(
		JSON.parse(row.profile) as unknown,
		`故事 ${row.story_id} 的视觉档案 ${row.character}`,
	);
	if (profile.character !== row.character) {
		throw new Error(
			`故事 ${row.story_id} 的视觉档案人物 ${row.character} 与内容 ${profile.character} 不一致`,
		);
	}
	return {
		storyId: row.story_id,
		character: row.character,
		profile,
		source: row.source,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/** 列出故事的视觉档案，按写入顺序。 */
export function listCharacterVisualProfiles(
	db: SqliteExtensionPort,
	storyId: string,
): CharacterVisualProfileRecord[] {
	requireStoryExists(db, storyId, "视觉档案");
	const rows = db
		.prepare(
			"SELECT * FROM character_visual_profiles WHERE story_id = ? ORDER BY rowid ASC",
		)
		.all(storyId) as CharacterVisualProfileRow[];
	return rows.map(rowToCharacterVisualProfile);
}

/** 读取一个故事里某个人的视觉档案；没有时返回 null。 */
export function getCharacterVisualProfile(
	db: SqliteExtensionPort,
	storyId: string,
	character: string,
): CharacterVisualProfileRecord | null {
	requireStoryExists(db, storyId, "视觉档案");
	assertNonEmptyText(character, "视觉档案的人物名");
	const row = db
		.prepare(
			"SELECT * FROM character_visual_profiles WHERE story_id = ? AND character = ?",
		)
		.get(storyId, character.trim()) as CharacterVisualProfileRow | undefined;
	return row === undefined ? null : rowToCharacterVisualProfile(row);
}

/**
 * 保存一批视觉档案；同一个故事里的同一人物覆盖原行，不新增。
 * - 当 `input.source !== "player"` 时，保留已锁定人物或已锁定字段的原有值（0 漂移）。
 * - 当 `input.source === "player"` 时，完整写入玩家编辑与锁定开关。
 */
export function saveCharacterVisualProfiles(
	db: SqliteExtensionPort,
	input: SaveCharacterVisualProfilesInput,
): CharacterVisualProfileRecord[] {
	requireStoryExists(db, input.storyId, "视觉档案");
	if (!isVisualProfileSource(input.source)) {
		throw new Error(`视觉档案的来源不合法：${String(input.source)}`);
	}
	if (!Array.isArray(input.profiles) || input.profiles.length === 0) {
		throw new Error("视觉档案至少需要一条");
	}
	const profiles = input.profiles.map((profile, index) =>
		assertCharacterVisualProfile(profile, `视觉档案[${index}]`),
	);
	assertUniqueVisualProfiles(profiles);
	const createdAt = input.createdAt ?? new Date().toISOString();
	const updatedAt = input.updatedAt ?? createdAt;
	assertNonEmptyText(createdAt, "视觉档案的创建时间");
	assertNonEmptyText(updatedAt, "视觉档案的更新时间");

	const upsert = db.prepare(
		`INSERT INTO character_visual_profiles
			(story_id, character, profile, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (story_id, character) DO UPDATE SET
			profile = excluded.profile,
			source = excluded.source,
			updated_at = excluded.updated_at`,
	);

	db.transaction(() => {
		for (const incoming of profiles) {
			if (input.source !== "player") {
				const existing = getCharacterVisualProfile(
					db,
					input.storyId,
					incoming.character,
				);
				if (existing !== null) {
					if (existing.profile.locked) {
						continue;
					}
					const merged = mergeVisualProfileRespectingLocks(
						existing.profile,
						incoming,
					);
					upsert.run(
						input.storyId,
						merged.character,
						serializeJson(merged, `视觉档案 ${merged.character}`),
						existing.source === "player" ? "player" : input.source,
						createdAt,
						updatedAt,
					);
					continue;
				}
			}
			upsert.run(
				input.storyId,
				incoming.character,
				serializeJson(incoming, `视觉档案 ${incoming.character}`),
				input.source,
				createdAt,
				updatedAt,
			);
		}
	})();

	return profiles.map((profile) => {
		const saved = getCharacterVisualProfile(
			db,
			input.storyId,
			profile.character,
		);
		if (saved === null) {
			throw new Error(`视觉档案写入后读取失败：${profile.character}`);
		}
		return saved;
	});
}
