import type { IncomingMessage, ServerResponse } from "node:http";
import { visualStageStore } from "@dramaticer/media-runtime";
import {
	type VisualStageRouteContext,
	requireMethod,
	requireNode,
	requireVisualStageEnabled,
} from "./routes-common.js";
import {
	handleImageDelete,
	handleImageFile,
	handleImageProviders,
	handleImageRedraw,
	handleImageRetry,
	handleNodeImageList,
	handleNodeImages,
	handleNodeOrganizeImages,
	handleStoryImageImport,
	handleStoryImageOrganizerEntries,
	handleStoryImageOrganizerRules,
	handleStoryImageOrganizerRulesSave,
	handleStoryStageExpressionsImport,
	handleStoryStageExpressionsList,
} from "./routes-media.js";
import {
	handleStoryImageTags,
	handleStoryImageTagsSave,
	handleStoryOutfits,
	handleStoryOutfitsSave,
	handleStoryVisualProfiles,
	handleStoryVisualProfilesGenerate,
	handleStoryVisualProfilesSave,
} from "./routes-profiles.js";
import {
	handleStoryStage,
	handleStoryStageBackground,
	handleStoryStageBackgroundFile,
} from "./routes-stage.js";
import {
	handleStoryTtsAttribute,
	handleStoryTtsGet,
	handleStoryTtsPut,
	handleStoryTtsSpeak,
} from "./routes-tts.js";
import {
	handleImageWorkflowDelete,
	handleImageWorkflowDetect,
	handleImageWorkflowImport,
	handleImageWorkflows,
	handleMcpImageWorkflowSave,
	handleNovelAiTemplateSave,
} from "./routes-workflows.js";

function requireVisualStageEnabledForImage(
	ctx: VisualStageRouteContext,
	imageId: string,
): void {
	const image = visualStageStore(ctx.store.extensionDb).getNodeImage(imageId);
	if (image !== null) {
		requireVisualStageEnabled(ctx.store, image.storyId);
	}
}

/** 分发 `native.visual-stage` 负责的 `/api/*` 路由；未匹配时返回 `false`。 */
export async function dispatchVisualStageApiRoute(input: {
	readonly req: IncomingMessage;
	readonly res: ServerResponse;
	readonly url: URL;
	readonly method: string;
	readonly parts: readonly string[];
	readonly ctx: VisualStageRouteContext;
}): Promise<boolean> {
	const { req, res, url, method, parts, ctx } = input;
	const [first, second, third] = parts;

	if (first === "images") {
		if (second === "providers" && parts.length === 2) {
			requireMethod(method, ["GET"]);
			await handleImageProviders(res, ctx);
			return true;
		}
		if (second === "workflows") {
			if (parts.length === 2) {
				requireMethod(method, ["GET"]);
				handleImageWorkflows(res, ctx);
				return true;
			}
			if (parts.length === 3 && third === "detect") {
				requireMethod(method, ["POST"]);
				await handleImageWorkflowDetect(req, res, ctx);
				return true;
			}
			if (parts.length === 3 && third === "mcp") {
				requireMethod(method, ["POST"]);
				await handleMcpImageWorkflowSave(req, res, ctx);
				return true;
			}
			if (parts.length === 3 && third === "novelai") {
				requireMethod(method, ["POST"]);
				await handleNovelAiTemplateSave(req, res, ctx);
				return true;
			}
			if (parts.length === 3 && third === "import") {
				requireMethod(method, ["POST"]);
				await handleImageWorkflowImport(req, res, ctx);
				return true;
			}
			if (parts.length === 3 && third !== undefined) {
				requireMethod(method, ["DELETE"]);
				handleImageWorkflowDelete(res, ctx, third);
				return true;
			}
			return false;
		}
		if (parts.length === 3 && second !== undefined && third === "retry") {
			requireMethod(method, ["POST"]);
			requireVisualStageEnabledForImage(ctx, second);
			handleImageRetry(res, ctx, second);
			return true;
		}
		if (parts.length === 3 && second !== undefined && third === "redraw") {
			requireMethod(method, ["POST"]);
			requireVisualStageEnabledForImage(ctx, second);
			await handleImageRedraw(req, res, ctx, second);
			return true;
		}
		if (
			parts.length === 2 &&
			second !== undefined &&
			second !== "providers" &&
			second !== "workflows"
		) {
			requireMethod(method, ["DELETE"]);
			requireVisualStageEnabledForImage(ctx, second);
			await handleImageDelete(res, ctx, second);
			return true;
		}
		if (parts.length === 3 && second !== undefined && third === "file") {
			requireMethod(method, ["GET"]);
			await handleImageFile(res, ctx, second);
			return true;
		}
		return false;
	}

	if (first === "nodes" && second !== undefined && parts.length === 3) {
		if (third === "images") {
			requireMethod(method, ["GET", "POST"]);
			const node = requireNode(ctx.store, second);
			requireVisualStageEnabled(ctx.store, node.storyId);
			if (method === "GET") {
				handleNodeImageList(res, ctx, second);
				return true;
			}
			await handleNodeImages(req, res, ctx, second);
			return true;
		}
		return false;
	}

	if (first === "stories" && second !== undefined) {
		const storyId = second;
		if (parts.length === 3) {
			switch (third) {
				case "visual-profiles":
					if (method === "PUT") {
						requireVisualStageEnabled(ctx.store, storyId);
						await handleStoryVisualProfilesSave(req, res, ctx, storyId);
						return true;
					}
					requireMethod(method, ["GET"]);
					requireVisualStageEnabled(ctx.store, storyId);
					handleStoryVisualProfiles(res, ctx, storyId);
					return true;
				case "outfits":
					if (method === "PUT") {
						requireVisualStageEnabled(ctx.store, storyId);
						await handleStoryOutfitsSave(req, res, ctx, storyId);
						return true;
					}
					requireMethod(method, ["GET"]);
					requireVisualStageEnabled(ctx.store, storyId);
					handleStoryOutfits(res, ctx, storyId);
					return true;
				case "image-tags":
					if (method === "PUT") {
						requireVisualStageEnabled(ctx.store, storyId);
						await handleStoryImageTagsSave(req, res, ctx, storyId);
						return true;
					}
					requireMethod(method, ["GET"]);
					requireVisualStageEnabled(ctx.store, storyId);
					handleStoryImageTags(res, ctx, storyId);
					return true;
				case "stage":
					requireMethod(method, ["GET"]);
					handleStoryStage(res, url, ctx, storyId);
					return true;
				case "tts":
					if (method === "PUT") {
						await handleStoryTtsPut(req, res, ctx, storyId);
						return true;
					}
					requireMethod(method, ["GET"]);
					handleStoryTtsGet(res, ctx, storyId);
					return true;
				default:
					return false;
			}
		}
		if (third === "stage" && parts.length === 4 && parts[3] === "background") {
			requireMethod(method, ["POST"]);
			await handleStoryStageBackground(req, res, ctx, storyId);
			return true;
		}
		if (
			third === "stage" &&
			parts.length === 6 &&
			parts[3] === "background" &&
			parts[4] !== undefined &&
			parts[5] === "file"
		) {
			requireMethod(method, ["GET"]);
			await handleStoryStageBackgroundFile(res, ctx, storyId, parts[4]);
			return true;
		}
		if (third === "tts" && parts.length === 4 && parts[3] === "attribute") {
			requireMethod(method, ["POST"]);
			await handleStoryTtsAttribute(req, res, ctx, storyId);
			return true;
		}
		if (third === "tts" && parts.length === 4 && parts[3] === "speak") {
			requireMethod(method, ["POST"]);
			await handleStoryTtsSpeak(req, res, ctx, storyId);
			return true;
		}
		if (
			third === "visual-profiles" &&
			parts.length === 4 &&
			parts[3] === "generate"
		) {
			requireMethod(method, ["POST"]);
			requireVisualStageEnabled(ctx.store, storyId);
			handleStoryVisualProfilesGenerate(res, ctx, storyId);
			return true;
		}
		if (third === "images" && parts.length === 4 && parts[3] === "import-st") {
			requireMethod(method, ["POST"]);
			requireVisualStageEnabled(ctx.store, storyId);
			await handleStoryImageImport(req, res, ctx, storyId);
			return true;
		}
		if (third === "visual-stage" && parts[3] === "expressions") {
			if (parts.length === 4) {
				requireMethod(method, ["GET"]);
				requireVisualStageEnabled(ctx.store, storyId);
				handleStoryStageExpressionsList(res, ctx, storyId);
				return true;
			}
			if (parts.length === 5 && parts[4] === "import") {
				requireMethod(method, ["POST"]);
				requireVisualStageEnabled(ctx.store, storyId);
				await handleStoryStageExpressionsImport(req, res, ctx, storyId);
				return true;
			}
			return false;
		}
		if (
			third === "image-organizer" &&
			parts.length === 4 &&
			parts[3] === "entries"
		) {
			requireMethod(method, ["GET"]);
			requireVisualStageEnabled(ctx.store, storyId);
			handleStoryImageOrganizerEntries(res, ctx, storyId);
			return true;
		}
		if (
			third === "image-organizer" &&
			parts.length === 4 &&
			parts[3] === "rules"
		) {
			if (method === "PUT") {
				requireVisualStageEnabled(ctx.store, storyId);
				await handleStoryImageOrganizerRulesSave(req, res, ctx, storyId);
				return true;
			}
			requireMethod(method, ["GET"]);
			requireVisualStageEnabled(ctx.store, storyId);
			handleStoryImageOrganizerRules(res, ctx, storyId);
			return true;
		}
		if (
			third === "nodes" &&
			parts.length === 5 &&
			parts[3] !== undefined &&
			parts[4] === "organize-images"
		) {
			requireMethod(method, ["POST"]);
			requireVisualStageEnabled(ctx.store, storyId);
			handleNodeOrganizeImages(res, ctx, storyId, parts[3]);
			return true;
		}
	}

	return false;
}
