import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
	type BackgroundJobPlugin,
	type HostExtensions,
	type JsonObject,
	type SqliteExtensionPort,
	type StoryExtensionPluginFactory,
	type StoryPackManifest,
	type StoryPackSectionCodec,
	type StoryStore,
	assertSafeArchiveEntryPath,
	backgroundJobPlugin,
} from "@dramaticer/core";
import { IMAGE_ORGANIZER_JOB_KIND } from "@dramaticer/protocol";
import type { ImageClientFactory } from "./client.js";
import { type ImagesConfig, emptyImagesConfig } from "./config.js";
import { assertImageConfig } from "./domain-config.js";
import {
	createImageOrganizerHandler,
	imageOrganizerNeedsRun,
} from "./organizer.js";
import {
	VISUAL_PROFILE_JOB_KIND,
	createVisualProfileHandler,
	visualProfileNeedsRun,
} from "./profiles.js";
import {
	ILLUSTRATE_JOB_KIND,
	createIllustrateHandler,
	illustrateNeedsRun,
} from "./queue.js";
import { isInsideDirectory } from "./routes-common.js";
import {
	ILLUSTRATE_TOOL,
	ILLUSTRATE_TOOL_NAME,
	type IllustrateTurnOptions,
	applyIllustrateCalls,
	resolveIllustrateTool,
} from "./tool.js";
import { visualStageStore } from "./visual-stage-store.js";

export const VISUAL_STAGE_PLUGIN_ID = "native.visual-stage";
export const VISUAL_STAGE_PACK_SECTION_ID = "visual-stage";

export interface VisualStagePluginOptions {
	readonly imagesConfig?: ImagesConfig;
	readonly mediaDir?: string;
	readonly createImageClient?: ImageClientFactory;
	readonly illustrateOverride?: IllustrateTurnOptions | null;
}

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

function resolveTurnIllustrateOptions(
	store: StoryStore,
	storyId: string,
	options: VisualStagePluginOptions,
): IllustrateTurnOptions {
	if (
		options.illustrateOverride !== undefined &&
		options.illustrateOverride !== null
	) {
		return options.illustrateOverride;
	}
	const raw = store.getStorySettings(storyId).imageConfig as Record<
		string,
		unknown
	> | null;
	const workflowId =
		typeof raw?.workflowId === "string" ? raw.workflowId.trim() : "";
	const workflow =
		workflowId.length === 0
			? null
			: visualStageStore(store.extensionDb).getImageWorkflow(workflowId);
	const imagesConfig = options.imagesConfig ?? emptyImagesConfig();
	const providerConfigured =
		workflow !== null && imagesConfig.providers.has(workflow.provider);
	return {
		mode:
			raw?.mode === "auto" || raw?.mode === "manual" || raw?.mode === "off"
				? raw.mode
				: "off",
		workflowId,
		maxPerFloor: typeof raw?.maxPerFloor === "number" ? raw.maxPerFloor : 1,
		minFloorsBetween:
			typeof raw?.minFloorsBetween === "number" ? raw.minFloorsBetween : 3,
		providerConfigured,
	};
}

/** 构造 `native.visual-stage` 故事作用域插件工厂（工具 + 提交钩子 + 3 个后台任务）。 */
export function createVisualStageStoryPluginFactory(
	options: VisualStagePluginOptions = {},
): StoryExtensionPluginFactory<StoryStore> {
	const imagesConfig = options.imagesConfig ?? emptyImagesConfig();
	const mediaDir = options.mediaDir ?? "images";

	return {
		pluginId: VISUAL_STAGE_PLUGIN_ID,
		apply(context) {
			const store = context.store;
			const illustrateOptions = resolveTurnIllustrateOptions(
				store,
				context.storyId,
				options,
			);
			const toolSpec = resolveIllustrateTool(
				store,
				context.storyId,
				illustrateOptions,
			);
			if (toolSpec.disabledReason === undefined) {
				context.registerTool(toolSpec, () => "已登记，后台会处理。", [
					"fast",
					"deep",
				]);
			} else {
				context.registerDisabledTool?.(toolSpec, ["fast", "deep"]);
			}

			context.registerTurnCommitHook({
				pluginId: VISUAL_STAGE_PLUGIN_ID,
				onFloorCommit(input) {
					const calls = (input.toolCalls ?? []).filter(
						(call) => call.name === ILLUSTRATE_TOOL_NAME,
					);
					if (calls.length === 0) return;
					if (input.writesLedger === false) {
						const reason = "本回合不写入楼层，不能登记 illustrate";
						return {
							handledToolNames: [ILLUSTRATE_TOOL_NAME],
							toolTraces: calls.map(() => ({
								name: ILLUSTRATE_TOOL_NAME,
								ok: false,
								error: reason,
								permission: "side_effect" as const,
							})),
							images: { accepted: 0, rejected: calls.map(() => reason) },
						};
					}
					const result = applyIllustrateCalls({
						ports: input.ports,
						store,
						storyId: input.storyId,
						nodeId: input.assistantNodeId,
						calls,
						options: illustrateOptions,
					});
					return {
						handledToolNames: [ILLUSTRATE_TOOL_NAME],
						toolTraces: result.calls.map((c) => ({
							...c,
							permission: "side_effect" as const,
						})),
						images: {
							accepted: result.accepted,
							rejected: result.rejected,
						},
					};
				},
			});

			context.registerBackgroundJob(VISUAL_PROFILE_JOB_KIND, {
				handler: createVisualProfileHandler(),
				enqueue: "story",
				tier: "gap",
				needsRun: visualProfileNeedsRun,
			});
			context.registerBackgroundJob(IMAGE_ORGANIZER_JOB_KIND, {
				handler: createImageOrganizerHandler(),
				enqueue: "story",
				tier: "gap",
				needsRun: imageOrganizerNeedsRun,
			});
			context.registerBackgroundJob(ILLUSTRATE_JOB_KIND, {
				handler: createIllustrateHandler({
					config: imagesConfig,
					mediaDir,
					...(options.createImageClient === undefined
						? {}
						: { createClient: options.createImageClient }),
				}),
				enqueue: "story",
				tier: "gap",
				needsRun: illustrateNeedsRun,
			});
		},
	};
}

/** 构造 `.dramaticer.zip` 的 `visual-stage` 编解码段（含 v1 兼容）。 */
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
			if (
				nodeImages.length === 0 &&
				imageWorkflows.length === 0 &&
				characterVisualProfiles.length === 0 &&
				characterOutfits.length === 0 &&
				tagLibraryEntries.length === 0
			) {
				return null;
			}

			const files: Record<string, Uint8Array> = {};
			const mediaEntries: StoryPackManifest["media"][number][] = [];
			const archivePathsUsed = new Set<string>();
			const nodeImageArchiveById = new Map<string, string>();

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
					let archivePath = `media/nodes/${safeSlug(String(row.node_id), "node")}-${Number(row.ordinal ?? 0)}.${ext}`;
					assertSafeArchiveEntryPath(archivePath);
					if (archivePathsUsed.has(archivePath)) {
						const dot = archivePath.lastIndexOf(".");
						const hash = createHash("sha256")
							.update(fileName)
							.digest("hex")
							.slice(0, 6);
						archivePath =
							dot > 0
								? `${archivePath.slice(0, dot)}-${hash}${archivePath.slice(dot)}`
								: `${archivePath}-${hash}`;
					}
					archivePathsUsed.add(archivePath);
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
					let fileName = rest.file_name;
					if (
						typeof archivePath === "string" &&
						archivePath.length > 0 &&
						input.imagesMediaDir !== undefined
					) {
						let mapped = archiveToDest.get(archivePath);
						if (mapped === undefined) {
							assertSafeArchiveEntryPath(archivePath);
							const bytes = files[archivePath];
							if (bytes === undefined) {
								throw new Error(`故事包缺少媒体文件：${archivePath}`);
							}
							const base = archivePath.split("/").pop() ?? "img.png";
							mapped = `pack-${tag}/${base}`;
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
						fileName = mapped;
					}
					insertRow(db, "node_images", {
						...rest,
						id: randomUUID(),
						story_id: storyId,
						node_id: mappedNodeId,
						workflow_id: mappedWorkflowId,
						file_name: fileName ?? null,
					});
				}
			}
			return { importedMediaFiles };
		},
	};
}

export function createVisualStageBackgroundPlugins(
	options: VisualStagePluginOptions = {},
): readonly BackgroundJobPlugin[] {
	const imagesConfig = options.imagesConfig ?? emptyImagesConfig();
	const mediaDir = options.mediaDir ?? "images";
	return [
		backgroundJobPlugin("background.visual-profile", VISUAL_PROFILE_JOB_KIND, {
			handler: createVisualProfileHandler(),
			enqueue: "story",
			tier: "gap",
			needsRun: visualProfileNeedsRun,
		}),
		backgroundJobPlugin(
			"background.image-organizer",
			IMAGE_ORGANIZER_JOB_KIND,
			{
				handler: createImageOrganizerHandler(),
				enqueue: "story",
				tier: "gap",
				needsRun: imageOrganizerNeedsRun,
			},
		),
		backgroundJobPlugin("background.illustrate", ILLUSTRATE_JOB_KIND, {
			handler: createIllustrateHandler({
				config: imagesConfig,
				mediaDir,
				...(options.createImageClient === undefined
					? {}
					: { createClient: options.createImageClient }),
			}),
			enqueue: "story",
			tier: "gap",
			needsRun: illustrateNeedsRun,
		}),
	];
}

/** 将 `native.visual-stage` 扩展合并到现有 `HostExtensions` 中（幂等去重）。 */
export function withVisualStageHostExtensions(
	base: HostExtensions<StoryStore>,
	options: VisualStagePluginOptions = {},
): HostExtensions<StoryStore> {
	const existingPlugins = base.storyPlugins ?? [];
	const filteredPlugins = existingPlugins.filter(
		(plugin) => plugin.pluginId !== VISUAL_STAGE_PLUGIN_ID,
	);
	const existingSections = base.storyPackSections ?? [];
	const filteredSections = existingSections.filter(
		(section) => section.sectionId !== VISUAL_STAGE_PACK_SECTION_ID,
	);
	return {
		...base,
		storyPlugins: [
			...filteredPlugins,
			createVisualStageStoryPluginFactory(options),
		],
		storyPackSections: [
			...filteredSections,
			createVisualStageStoryPackSectionCodec(),
		],
		validateImageConfig: (value: unknown, label?: string) =>
			assertImageConfig(value, label) as unknown as JsonObject,
	};
}

export { ILLUSTRATE_TOOL, ILLUSTRATE_TOOL_NAME };
