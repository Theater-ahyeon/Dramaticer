import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import {
	type SqliteExtensionPort,
	type StoryPackManifest,
	type StoryPackSectionCodec,
	assertSafeArchiveEntryPath,
} from "@dramaticer/core";
import { isInsideDirectory } from "./routes-common.js";
import {
	VISUAL_STAGE_TTS_KV_KEY,
	sanitizeTtsSettingsForImport,
} from "./tts-settings.js";

export const VISUAL_STAGE_PACK_SECTION_ID = "visual-stage";

type SqlRow = Record<string, string | number | null>;

function safeSlug(input: string, fallback: string): string {
	const cleaned = input
		.trim()
		.replace(/[\\/:*?"<>|\s]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 48);
	return cleaned.length > 0 ? cleaned : fallback;
}

function extFromMediaType(mediaType: string): string {
	const lower = mediaType.toLowerCase();
	if (lower === "image/jpeg" || lower === "image/jpg") return "jpg";
	if (lower === "image/webp") return "webp";
	return "png";
}

function mediaTypeFromFilePath(filePath: string): string {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
	if (ext === ".webp") return "image/webp";
	return "image/png";
}

function selectByStory(
	db: SqliteExtensionPort,
	table: string,
	storyId: string,
	orderBy?: string,
): SqlRow[] {
	const suffix = orderBy ? ` ORDER BY ${orderBy}` : "";
	return db
		.prepare(`SELECT * FROM ${table} WHERE story_id = ?${suffix}`)
		.all(storyId) as SqlRow[];
}

function insertRow(
	db: SqliteExtensionPort,
	table: string,
	row: SqlRow,
	orIgnore = false,
): void {
	const cols = Object.keys(row);
	if (cols.length === 0) return;
	const placeholders = cols.map(() => "?").join(", ");
	const prefix = orIgnore ? "INSERT OR IGNORE INTO" : "INSERT INTO";
	db.prepare(
		`${prefix} ${table} (${cols.join(", ")}) VALUES (${placeholders})`,
	).run(...cols.map((col) => row[col] ?? null));
}

function asArray(value: unknown): SqlRow[] {
	return Array.isArray(value) ? (value as SqlRow[]) : [];
}

function deduplicateArchivePath(
	candidate: string,
	saltSource: string,
	used: Set<string>,
): string {
	let out = candidate;
	if (used.has(out)) {
		const dot = out.lastIndexOf(".");
		const hash = createHash("sha256")
			.update(saltSource)
			.digest("hex")
			.slice(0, 6);
		out =
			dot > 0
				? `${out.slice(0, dot)}-${hash}${out.slice(dot)}`
				: `${out}-${hash}`;
	}
	used.add(out);
	return out;
}

/** 构造 `.dramaticer.zip` 的 `visual-stage` 编解码段（含 `background_assets` 与 TTS 安全清洗）。 */
export function createVisualStageStoryPackSectionCodec(): StoryPackSectionCodec {
	return {
		sectionId: VISUAL_STAGE_PACK_SECTION_ID,
		exportSection({ db, storyId, imagesMediaDir }) {
			const nodeImages = selectByStory(
				db,
				"node_images",
				storyId,
				"created_at ASC, ordinal ASC",
			);
			const workflowIds = [
				...new Set(
					nodeImages
						.map((row) => row.workflow_id)
						.filter(
							(id): id is string => typeof id === "string" && id.length > 0,
						),
				),
			];
			const imageWorkflows =
				workflowIds.length === 0
					? []
					: (db
							.prepare(
								`SELECT * FROM image_workflows WHERE id IN (${workflowIds.map(() => "?").join(", ")})`,
							)
							.all(...workflowIds) as SqlRow[]);
			const characterVisualProfiles = selectByStory(
				db,
				"character_visual_profiles",
				storyId,
				"character ASC",
			);
			const characterOutfits = selectByStory(
				db,
				"character_outfits",
				storyId,
				"character ASC, name ASC",
			);
			const tagLibraryEntries = selectByStory(
				db,
				"tag_library_entries",
				storyId,
				"category ASC, priority ASC, name ASC",
			);
			const backgroundAssets = selectByStory(
				db,
				"background_assets",
				storyId,
				"updated_at ASC, id ASC",
			);
			if (
				nodeImages.length === 0 &&
				imageWorkflows.length === 0 &&
				characterVisualProfiles.length === 0 &&
				characterOutfits.length === 0 &&
				tagLibraryEntries.length === 0 &&
				backgroundAssets.length === 0
			) {
				return null;
			}

			const files: Record<string, Uint8Array> = {};
			const mediaEntries: StoryPackManifest["media"][number][] = [];
			const archivePathsUsed = new Set<string>();
			const nodeImageArchiveById = new Map<string, string>();
			const bgArchiveById = new Map<string, string>();

			if (imagesMediaDir) {
				for (const row of nodeImages) {
					const fileName = row.file_name;
					if (typeof fileName !== "string" || fileName.length === 0) continue;
					const diskTarget = resolve(imagesMediaDir, fileName);
					if (!isInsideDirectory(imagesMediaDir, diskTarget)) continue;
					if (!existsSync(diskTarget)) continue;
					const mediaType =
						typeof row.media_type === "string" && row.media_type.length > 0
							? row.media_type
							: "image/png";
					const ext = extFromMediaType(mediaType);
					const rawPath = `media/nodes/${safeSlug(String(row.node_id), "node")}-${Number(row.ordinal ?? 0)}.${ext}`;
					assertSafeArchiveEntryPath(rawPath);
					const archivePath = deduplicateArchivePath(
						rawPath,
						fileName,
						archivePathsUsed,
					);
					files[archivePath] = new Uint8Array(readFileSync(diskTarget));
					nodeImageArchiveById.set(String(row.id), archivePath);
					mediaEntries.push({
						kind: "node-image",
						archivePath,
						nodeId: String(row.node_id),
						ordinal: Number(row.ordinal ?? 0),
						mediaType,
						width: typeof row.width === "number" ? row.width : null,
						height: typeof row.height === "number" ? row.height : null,
						prompt: typeof row.prompt === "string" ? row.prompt : undefined,
						status: String(row.status),
						createdAt: String(row.created_at),
					});
				}

				for (const bg of backgroundAssets) {
					const mediaPath = bg.media_path;
					if (typeof mediaPath !== "string" || mediaPath.length === 0) continue;
					const diskTarget = resolve(imagesMediaDir, mediaPath);
					if (!isInsideDirectory(imagesMediaDir, diskTarget)) continue;
					if (!existsSync(diskTarget)) continue;
					const mediaType = mediaTypeFromFilePath(diskTarget);
					const ext = extFromMediaType(mediaType);
					const shortId = safeSlug(String(bg.id).slice(0, 8), "bg");
					const rawPath = `media/backgrounds/${safeSlug(String(bg.scene_key), "scene")}-${shortId}.${ext}`;
					assertSafeArchiveEntryPath(rawPath);
					const archivePath = deduplicateArchivePath(
						rawPath,
						mediaPath,
						archivePathsUsed,
					);
					files[archivePath] = new Uint8Array(readFileSync(diskTarget));
					bgArchiveById.set(String(bg.id), archivePath);
					mediaEntries.push({
						kind: "background-asset",
						archivePath,
						sceneKey: String(bg.scene_key),
						location: String(bg.location ?? ""),
						moodTag: String(bg.mood_tag ?? ""),
						mediaType,
						prompt:
							typeof bg.prompt_summary === "string"
								? bg.prompt_summary
								: undefined,
						createdAt: String(bg.created_at),
					});
				}
			}

			const entityFrontmatterByCharacter: Record<
				string,
				Record<string, unknown>
			> = {};
			for (const vp of characterVisualProfiles) {
				entityFrontmatterByCharacter[String(vp.character)] = {
					visualProfile: vp,
				};
			}

			const timelineEntriesByNodeId: Record<
				string,
				Record<string, unknown>
			> = {};
			for (const img of nodeImages) {
				const nid = String(img.node_id);
				const bucket =
					(timelineEntriesByNodeId[nid]?.nodeImages as SqlRow[] | undefined) ??
					[];
				bucket.push({
					...img,
					archivePath: nodeImageArchiveById.get(String(img.id)) ?? null,
				});
				timelineEntriesByNodeId[nid] = { nodeImages: bucket };
			}

			return {
				worldEntries: {
					imageWorkflows,
					characterOutfits,
					tagLibraryEntries,
					characterVisualProfiles,
					backgroundAssets: backgroundAssets.map((bg) => ({
						...bg,
						archivePath: bgArchiveById.get(String(bg.id)) ?? null,
					})),
				},
				files,
				mediaEntries,
				entityFrontmatterByCharacter,
				timelineEntriesByNodeId,
			};
		},
		importSection(input) {
			const { db, storyId, worldData, files, nodeIdMap } = input;
			const tag = input.packMediaTag ?? randomUUID().slice(0, 12);

			// 导入故事包时始终清洗 TTS 配置，禁止携带本机回环开启或环境变量引用。
			const existingTts = db
				.prepare("SELECT value FROM story_kv WHERE story_id = ? AND key = ?")
				.get(storyId, VISUAL_STAGE_TTS_KV_KEY) as
				| { readonly value: string }
				| undefined;
			if (existingTts !== undefined) {
				let parsedValue: unknown = null;
				try {
					parsedValue = JSON.parse(existingTts.value) as unknown;
				} catch {
					parsedValue = null;
				}
				const sanitized = sanitizeTtsSettingsForImport(parsedValue);
				db.prepare(
					"UPDATE story_kv SET value = ? WHERE story_id = ? AND key = ?",
				).run(JSON.stringify(sanitized), storyId, VISUAL_STAGE_TTS_KV_KEY);
			}

			const workflowIdMap = new Map<string, string>();
			const selectWorkflowById = db.prepare(
				"SELECT id FROM image_workflows WHERE id = ?",
			);
			const selectWorkflowByName = db.prepare(
				"SELECT id FROM image_workflows WHERE name = ?",
			);
			for (const wf of asArray(worldData.imageWorkflows)) {
				const sourceId =
					typeof wf.id === "string" && wf.id.length > 0 ? wf.id : randomUUID();
				const existingById = selectWorkflowById.get(sourceId) as
					| { readonly id: string }
					| undefined;
				if (existingById !== undefined) {
					workflowIdMap.set(sourceId, existingById.id);
					continue;
				}
				const wfName = typeof wf.name === "string" ? wf.name : "";
				const existingByName =
					wfName.length > 0
						? (selectWorkflowByName.get(wfName) as
								| { readonly id: string }
								| undefined)
						: undefined;
				if (existingByName !== undefined) {
					workflowIdMap.set(sourceId, existingByName.id);
					continue;
				}
				insertRow(db, "image_workflows", { ...wf, id: sourceId });
				workflowIdMap.set(sourceId, sourceId);
			}
			const seenProfiles = new Set<string>();
			for (const vp of [
				...(input.entityVisualProfiles ?? []),
				...asArray(worldData.characterVisualProfiles),
			]) {
				const charName = String(vp.character ?? "").trim();
				if (!charName || seenProfiles.has(charName)) continue;
				seenProfiles.add(charName);
				insertRow(db, "character_visual_profiles", {
					...(vp as SqlRow),
					story_id: storyId,
				});
			}
			for (const outfit of asArray(worldData.characterOutfits)) {
				insertRow(db, "character_outfits", {
					...outfit,
					id: randomUUID(),
					story_id: storyId,
				});
			}
			for (const tagEntry of asArray(worldData.tagLibraryEntries)) {
				insertRow(db, "tag_library_entries", {
					...tagEntry,
					id: randomUUID(),
					story_id: storyId,
				});
			}

			let importedMediaFiles = 0;
			const archiveToDest = new Map<string, string>();
			const selectNodeExists = db.prepare("SELECT 1 FROM nodes WHERE id = ?");

			const copyArchiveMedia = (
				archivePath: unknown,
				subDir: string,
				fallbackName: string,
			): string | null => {
				if (
					typeof archivePath !== "string" ||
					archivePath.length === 0 ||
					input.imagesMediaDir === undefined
				) {
					return null;
				}
				let mapped = archiveToDest.get(archivePath);
				if (mapped === undefined) {
					assertSafeArchiveEntryPath(archivePath);
					const bytes = files[archivePath];
					if (bytes === undefined) {
						throw new Error(`故事包缺少媒体文件：${archivePath}`);
					}
					const base = archivePath.split("/").pop() ?? fallbackName;
					mapped = `pack-${tag}/${subDir}${base}`;
					const target = resolve(input.imagesMediaDir, mapped);
					if (!isInsideDirectory(input.imagesMediaDir, target)) {
						throw new Error(`媒体目标路径越界：${mapped}`);
					}
					mkdirSync(dirname(target), { recursive: true });
					writeFileSync(target, bytes);
					input.trackCreatedFile?.(target);
					archiveToDest.set(archivePath, mapped);
					importedMediaFiles += 1;
				}
				return mapped;
			};

			for (const rec of input.timelineRecords ?? []) {
				const imgs = asArray(rec.nodeImages);
				for (const rawImg of imgs) {
					const { archivePath, ...rest } = rawImg as SqlRow & {
						archivePath?: string | null;
					};
					const mappedNodeId = nodeIdMap.get(String(rest.node_id));
					if (
						mappedNodeId === undefined ||
						selectNodeExists.get(mappedNodeId) === undefined
					) {
						continue;
					}
					const sourceWorkflowId =
						typeof rest.workflow_id === "string" ? rest.workflow_id : "";
					const mappedWorkflowId =
						workflowIdMap.get(sourceWorkflowId) ?? sourceWorkflowId;
					if (
						mappedWorkflowId.length === 0 ||
						selectWorkflowById.get(mappedWorkflowId) === undefined
					) {
						continue;
					}
					const copied = copyArchiveMedia(archivePath, "", "img.png");
					const fileName = copied ?? rest.file_name ?? null;
					insertRow(db, "node_images", {
						...rest,
						id: randomUUID(),
						story_id: storyId,
						node_id: mappedNodeId,
						workflow_id: mappedWorkflowId,
						file_name: fileName,
					});
				}
			}

			for (const rawBg of asArray(worldData.backgroundAssets)) {
				const { archivePath, ...rest } = rawBg as SqlRow & {
					archivePath?: string | null;
				};
				const sceneKey = String(rest.scene_key ?? "").trim();
				if (sceneKey.length === 0) continue;
				const rawNodeId =
					typeof rest.source_node_id === "string" ? rest.source_node_id : null;
				const mappedRaw =
					rawNodeId === null ? null : (nodeIdMap.get(rawNodeId) ?? null);
				const mappedSourceNodeId =
					mappedRaw !== null && selectNodeExists.get(mappedRaw) !== undefined
						? mappedRaw
						: null;
				const copied = copyArchiveMedia(archivePath, "backgrounds/", "bg.png");
				const mediaPath = copied ?? rest.media_path ?? null;
				const now = new Date().toISOString();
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
					randomUUID(),
					storyId,
					sceneKey,
					String(rest.location ?? ""),
					String(rest.mood_tag ?? ""),
					String(rest.prompt_summary ?? ""),
					typeof mediaPath === "string" ? mediaPath : null,
					mappedSourceNodeId,
					typeof rest.created_at === "string" ? rest.created_at : now,
					typeof rest.updated_at === "string" ? rest.updated_at : now,
				);
			}

			return { importedMediaFiles };
		},
	};
}
