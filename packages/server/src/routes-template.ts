// server 路由：故事模板导出（GET /api/stories/:id/export/template，严守 I2 脱敏门禁）。
import type { ServerResponse } from "node:http";
import { exportStoryTemplate } from "@dramaticer/core";
import type { StoryTemplateExportDto } from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import { fieldError, requireMethod, requireStory } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** 处理 `GET /api/stories/:id/export/template[?format=json|zip&includeOpening=true|false]`。 */
export function handleStoryTemplateExportRoute(
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): boolean {
	if (parts.length !== 4 || parts[2] !== "export" || parts[3] !== "template") {
		return false;
	}
	requireMethod(method, ["GET"]);
	requireStory(options.store, storyId);

	const rawFormat = url.searchParams.get("format") ?? "json";
	if (rawFormat !== "json" && rawFormat !== "zip") {
		throw fieldError("format", 'format 只支持 "json" 或 "zip"');
	}
	const rawIncludeOpening = url.searchParams.get("includeOpening");
	let includeOpening = true;
	if (rawIncludeOpening !== null) {
		if (rawIncludeOpening === "true" || rawIncludeOpening === "1") {
			includeOpening = true;
		} else if (rawIncludeOpening === "false" || rawIncludeOpening === "0") {
			includeOpening = false;
		} else {
			throw fieldError(
				"includeOpening",
				'includeOpening 必须是 "true" 或 "false"',
			);
		}
	}

	const output = exportStoryTemplate(options.store, storyId, {
		includeOpening,
		...(options.now === undefined
			? {}
			: { exportedAt: new Date(options.now()).toISOString() }),
	});

	if (rawFormat === "zip") {
		const encodedName = encodeURIComponent(output.zipFileName);
		res.writeHead(200, {
			"Content-Type": "application/zip",
			"Content-Length": output.zipBytes.byteLength,
			"Content-Disposition": `attachment; filename="story.dramaticer-template.zip"; filename*=UTF-8''${encodedName}`,
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, no-store",
		});
		res.end(output.zipBytes);
		return true;
	}

	if (
		url.searchParams.get("download") === "1" ||
		url.searchParams.get("download") === "true"
	) {
		const buf = Buffer.from(output.json, "utf8");
		const encodedName = encodeURIComponent(output.fileName);
		res.writeHead(200, {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Length": buf.byteLength,
			"Content-Disposition": `attachment; filename="story.dramaticer-template.json"; filename*=UTF-8''${encodedName}`,
			"X-Content-Type-Options": "nosniff",
			"Cache-Control": "private, no-store",
		});
		res.end(buf);
		return true;
	}

	const view: StoryTemplateExportDto = output.template;
	sendJson(res, 200, view);
	return true;
}
