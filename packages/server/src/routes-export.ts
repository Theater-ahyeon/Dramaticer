// server 路由：多格式小说出版导出（TXT / 图文 Markdown ZIP / 标准 EPUB 3.0）。
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import {
	type BookExportChapter,
	type BookExportCover,
	type BookExportFloor,
	type BookExportImage,
	type CardExportFormat,
	type CardExportMediaAsset,
	type SerialChapter,
	type StoryStore,
	type TimelineNode,
	exportBookFormat,
	exportStoryWikiObsidianZip,
	isBookExportFormat,
	readSerialView,
} from "@dramaticer/core";
import { HttpError } from "./http.js";
import {
	fieldError,
	requireExtensionCodec,
	requireMethod,
	requireStory,
	requireStoryNode,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { readStoryMediaFile, resolveMediaFile } from "./story-media.js";

interface NodeImageDiskRow {
	readonly id: string;
	readonly node_id: string;
	readonly ordinal: number;
	readonly title: string | null;
	readonly insert_after_paragraph: number | null;
	readonly file_name: string | null;
	readonly media_type: string | null;
}

interface PlannedSection {
	readonly ordinal: number;
	readonly start: number;
	readonly end: number;
}

function planChapterSections(
	chapters: readonly SerialChapter[],
	position: ReadonlyMap<string, number>,
	pathLength: number,
): PlannedSection[] {
	if (pathLength === 0) return [];
	if (chapters.length === 0) {
		return [{ ordinal: 1, start: 0, end: pathLength - 1 }];
	}
	const sections: PlannedSection[] = [];
	let cursor = 0;
	for (const chapter of chapters) {
		const end =
			chapter.endNodeId === null
				? pathLength - 1
				: position.get(chapter.endNodeId);
		if (end === undefined || end < cursor) continue;
		sections.push({ ordinal: chapter.ordinal, start: cursor, end });
		cursor = end + 1;
	}
	if (sections.length === 0) {
		return [{ ordinal: 1, start: 0, end: pathLength - 1 }];
	}
	const last = sections[sections.length - 1];
	if (last !== undefined && cursor < pathLength) {
		sections[sections.length - 1] = {
			ordinal: last.ordinal,
			start: last.start,
			end: pathLength - 1,
		};
	}
	return sections;
}

function planSceneSummaries(
	scenes: readonly {
		readonly startNodeId: string;
		readonly summary: string | null;
	}[],
	position: ReadonlyMap<string, number>,
): Map<number, string> {
	const at = new Map<number, string>();
	for (const scene of scenes) {
		if (scene.summary === null || scene.summary.trim().length === 0) continue;
		const index = position.get(scene.startNodeId);
		if (index === undefined) continue;
		at.set(index, scene.summary);
	}
	return at;
}

async function readFloorImagesForPath(
	store: StoryStore,
	storyId: string,
	pathNodeIds: ReadonlySet<string>,
	imagesMediaDir: string,
): Promise<Map<string, BookExportImage[]>> {
	const grouped = new Map<string, BookExportImage[]>();
	if (pathNodeIds.size === 0) return grouped;
	const tableExists = store.extensionDb
		.prepare(
			"SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'node_images'",
		)
		.get();
	if (tableExists === undefined) return grouped;

	const rows = store.extensionDb
		.prepare(
			`SELECT id, node_id, ordinal, title, insert_after_paragraph, file_name, media_type
			FROM node_images
			WHERE story_id = ? AND status = 'done' AND file_name IS NOT NULL
			ORDER BY ordinal ASC`,
		)
		.all(storyId) as NodeImageDiskRow[];

	for (const row of rows) {
		if (!pathNodeIds.has(row.node_id) || row.file_name === null) continue;
		const safePath = await resolveMediaFile(imagesMediaDir, row.file_name);
		if (safePath === null) continue;
		let rawBytes: Buffer;
		try {
			rawBytes = await readFile(safePath);
		} catch {
			continue;
		}
		if (rawBytes.byteLength === 0) continue;
		const image: BookExportImage = {
			id: row.id,
			title: row.title,
			mediaType: row.media_type ?? "image/png",
			bytes: new Uint8Array(rawBytes),
			insertAfterParagraph: row.insert_after_paragraph,
		};
		const list = grouped.get(row.node_id);
		if (list === undefined) grouped.set(row.node_id, [image]);
		else list.push(image);
	}
	return grouped;
}

function asciiFallbackName(format: "txt" | "md-zip" | "epub"): string {
	switch (format) {
		case "txt":
			return "story.txt";
		case "md-zip":
			return "story.md.zip";
		case "epub":
			return "story.epub";
	}
}

/** `GET /api/stories/:id/export-file?format=txt|md-zip|epub`：多格式阅读出版导出。 */
export async function handleStoryExportFile(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url: URL,
): Promise<void> {
	const story = requireStory(options.store, storyId);
	const rawFormat = url.searchParams.get("format");
	if (!isBookExportFormat(rawFormat)) {
		throw fieldError("format", 'format 必须是 "txt"、"md-zip" 或 "epub"');
	}
	const rawNodeId = url.searchParams.get("nodeId");
	if (rawNodeId !== null && rawNodeId.trim().length > 0) {
		requireStoryNode(options.store, storyId, rawNodeId.trim());
	}
	const rawIncludeUser = url.searchParams.get("includeUser");
	let includeUserFloors = true;
	if (rawIncludeUser !== null) {
		if (rawIncludeUser === "true" || rawIncludeUser === "1") {
			includeUserFloors = true;
		} else if (rawIncludeUser === "false" || rawIncludeUser === "0") {
			includeUserFloors = false;
		} else {
			throw fieldError("includeUser", 'includeUser 必须是 "true" 或 "false"');
		}
	}

	const nodeId =
		rawNodeId !== null && rawNodeId.trim().length > 0
			? rawNodeId.trim()
			: undefined;
	const view = readSerialView(
		options.store,
		storyId,
		nodeId === undefined ? {} : { nodeId },
	);
	const path: TimelineNode[] =
		view.nodeId === null ? [] : options.store.getPathToNode(view.nodeId);
	const position = new Map(path.map((node, index) => [node.id, index]));
	const summaryAt = planSceneSummaries(view.scenes, position);
	const sections = planChapterSections(view.chapters, position, path.length);

	let cover: BookExportCover | null = null;
	let imagesByNode = new Map<string, BookExportImage[]>();
	if (rawFormat !== "txt") {
		const coverRecord = options.store.getStoryMedia(storyId, "cover", "cover");
		if (coverRecord !== null) {
			const coverMedia = await readStoryMediaFile(
				options.imagesMediaDir,
				coverRecord,
			);
			if (coverMedia !== null && coverMedia.bytes.byteLength > 0) {
				cover = {
					mediaType: coverMedia.mediaType,
					bytes: new Uint8Array(coverMedia.bytes),
				};
			}
		}
		imagesByNode = await readFloorImagesForPath(
			options.store,
			storyId,
			new Set(path.map((node) => node.id)),
			options.imagesMediaDir,
		);
	}

	const chapters: BookExportChapter[] = sections.map((section) => {
		const floors: BookExportFloor[] = [];
		for (let index = section.start; index <= section.end; index += 1) {
			const node = path[index];
			if (node === undefined) continue;
			const nodeImages = imagesByNode.get(node.id);
			floors.push({
				id: node.id,
				role: node.role,
				raw: node.raw,
				sceneSummary: summaryAt.get(index) ?? null,
				...(nodeImages === undefined ? {} : { images: nodeImages }),
			});
		}
		return {
			ordinal: section.ordinal,
			floors,
		};
	});

	const lastNode = path[path.length - 1];
	const output = exportBookFormat(
		{
			storyId: story.id,
			title: story.title,
			modifiedAt: lastNode?.createdAt ?? story.createdAt,
			chapters,
			cover,
			includeUserFloors,
		},
		rawFormat,
	);

	const encodedName = encodeURIComponent(output.fileName);
	res.writeHead(200, {
		"Content-Type": output.mediaType,
		"Content-Length": output.bytes.byteLength,
		"Content-Disposition": `attachment; filename="${asciiFallbackName(rawFormat)}"; filename*=UTF-8''${encodedName}`,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-store",
	});
	res.end(output.bytes);
}

/** `GET /api/stories/:id/export/wiki-zip`：导出 Obsidian 友好 Markdown 百科 ZIP。 */
export function handleStoryWikiZipExport(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url: URL,
): void {
	requireStory(options.store, storyId);
	const rawNodeId = url.searchParams.get("nodeId");
	const nodeId =
		rawNodeId !== null && rawNodeId.trim().length > 0
			? rawNodeId.trim()
			: undefined;
	if (nodeId !== undefined) {
		requireStoryNode(options.store, storyId, nodeId);
	}
	const output = exportStoryWikiObsidianZip(options.store, storyId, {
		...(nodeId === undefined ? {} : { nodeId }),
		...(options.now === undefined
			? {}
			: { exportedAt: new Date(options.now()).toISOString() }),
	});
	const encodedName = encodeURIComponent(output.fileName);
	res.writeHead(200, {
		"Content-Type": output.mediaType,
		"Content-Length": output.bytes.byteLength,
		"Content-Disposition": `attachment; filename="wiki-obsidian.zip"; filename*=UTF-8''${encodedName}`,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-store",
	});
	res.end(output.bytes);
}

export function parseCardExportFormat(raw: string | null): CardExportFormat {
	if (raw === "png" || raw === "charx") return raw;
	throw fieldError("format", 'format 必须是 "png" 或 "charx"');
}

export function sendCardExportResponse(
	res: ServerResponse,
	output: {
		readonly format: CardExportFormat;
		readonly fileName: string;
		readonly mediaType: string;
		readonly bytes: Uint8Array;
	},
): void {
	const fallback =
		output.format === "charx" ? "character.charx" : "character.png";
	const encodedName = encodeURIComponent(output.fileName);
	res.writeHead(200, {
		"Content-Type": output.mediaType,
		"Content-Length": output.bytes.byteLength,
		"Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${encodedName}`,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-store",
	});
	res.end(output.bytes);
}

/** `GET /api/stories/:id/export-card?format=png|charx`：导出标准角色卡（.png / .charx）。 */
export async function handleStoryExportCard(
	res: ServerResponse,
	options: Pick<ApiRouteOptions, "store" | "imagesMediaDir" | "extensions">,
	storyId: string,
	url: URL,
): Promise<void> {
	requireStory(options.store, storyId);
	const format = parseCardExportFormat(url.searchParams.get("format"));
	const cardCodec = requireExtensionCodec(
		options.extensions.content.card,
		"角色卡导出",
	);
	if (typeof cardCodec.exportCard !== "function") {
		throw new HttpError(501, "internal", "当前宿主未启用角色卡导出能力");
	}

	const coverRecord = options.store.getStoryMedia(storyId, "cover", "cover");
	let cover: { readonly mediaType: string; readonly bytes: Uint8Array } | null =
		null;
	if (coverRecord !== null) {
		const media = await readStoryMediaFile(options.imagesMediaDir, coverRecord);
		if (media !== null && media.bytes.byteLength > 0) {
			cover = {
				mediaType: media.mediaType,
				bytes: new Uint8Array(media.bytes),
			};
		}
	}

	const portraits: CardExportMediaAsset[] = [];
	if (format === "charx") {
		const mediaRecords = options.store.listStoryMedia(storyId);
		for (const record of mediaRecords) {
			if (record.slot !== "portrait") continue;
			if (coverRecord !== null && record.fileName === coverRecord.fileName) {
				continue;
			}
			const media = await readStoryMediaFile(options.imagesMediaDir, record);
			if (media === null || media.bytes.byteLength === 0) continue;
			portraits.push({
				name: record.name,
				mediaType: media.mediaType,
				bytes: new Uint8Array(media.bytes),
			});
		}
	}

	const output = cardCodec.exportCard(options.store, storyId, {
		format,
		cover,
		portraits,
	});
	sendCardExportResponse(res, output);
}

/** 独立路由扩展：处理 `GET /api/stories/:id/export-card`，由组合根 `server.ts` 注册。 */
export async function dispatchStoryCardExportRoute(
	res: ServerResponse,
	url: URL,
	method: string,
	parts: readonly string[],
	options: Pick<ApiRouteOptions, "store" | "imagesMediaDir" | "extensions">,
): Promise<boolean> {
	if (
		parts.length !== 3 ||
		parts[0] !== "stories" ||
		parts[1] === undefined ||
		parts[2] !== "export-card"
	) {
		return false;
	}
	requireMethod(method, ["GET"]);
	await handleStoryExportCard(res, options, parts[1], url);
	return true;
}
