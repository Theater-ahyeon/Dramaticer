// server 路由：故事封面与角色立绘（`story_media` 核心存储；视觉舞台接口已迁入 `@dramaticer/visual-stage`）。
import type { ServerResponse } from "node:http";
import { renderCoverPlaceholder } from "./cover-placeholder.js";
import { HttpError } from "./http.js";
import { requireStory } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { readStoryMediaFile } from "./story-media.js";

/** 封面：有导入的卡面图时原样返回，否则按标题生成 2:3 占位图。 */
export async function handleStoryCover(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	const story = requireStory(options.store, storyId);
	const record = options.store.getStoryMedia(storyId, "cover", "cover");
	if (record !== null) {
		const media = await readStoryMediaFile(options.imagesMediaDir, record);
		if (media !== null) {
			res.writeHead(200, {
				"Content-Type": media.mediaType,
				"Content-Length": media.bytes.length,
				"X-Content-Type-Options": "nosniff",
				// 同一地址可能因为重新导入换成别的图，不能长期缓存。
				"Cache-Control": "private, no-cache",
			});
			res.end(media.bytes);
			return;
		}
	}
	const placeholder = Buffer.from(renderCoverPlaceholder(story.title), "utf8");
	res.writeHead(200, {
		"Content-Type": "image/svg+xml; charset=utf-8",
		"Content-Length": placeholder.length,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-cache",
	});
	res.end(placeholder);
}

/** 人物立绘；没有导入过这个人物时返回 404，前端不显示图片。 */
export async function handleStoryPortrait(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	name: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const record = options.store.getStoryMedia(storyId, "portrait", name);
	const media =
		record === null
			? null
			: await readStoryMediaFile(options.imagesMediaDir, record);
	if (media === null) {
		throw new HttpError(404, "not_found", "人物立绘不存在");
	}
	res.writeHead(200, {
		"Content-Type": media.mediaType,
		"Content-Length": media.bytes.length,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-cache",
	});
	res.end(media.bytes);
}
