import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	CharacterOutfitInput,
	CharacterVisualProfile,
	StoryCharacterOutfitsView,
	StoryTagLibraryView,
	StoryVisualProfileGenerateResult,
	StoryVisualProfilesView,
	TagLibraryEntryInput,
} from "@dramaticer/protocol";
import { VISUAL_PROFILE_JOB_KIND } from "./profiles.js";
import {
	type VisualStageRouteContext,
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireStory,
	sendJson,
	toBadRequest,
} from "./routes-common.js";
import { visualStageStore } from "./visual-stage-store.js";

export function handleStoryVisualProfiles(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const view: StoryVisualProfilesView = {
		storyId,
		profiles: visualStageStore(
			ctx.store.extensionDb,
		).listCharacterVisualProfiles(storyId),
	};
	sendJson(res, 200, view);
}

/** `PUT /api/stories/:id/visual-profiles`：玩家保存 12 格与锁定字段。 */
export async function handleStoryVisualProfilesSave(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["profiles"]);
	if (!Array.isArray(body.profiles) || body.profiles.length === 0) {
		throw fieldError("profiles", "profiles 必须是非空数组");
	}
	try {
		visualStageStore(ctx.store.extensionDb).saveCharacterVisualProfiles({
			storyId,
			profiles: body.profiles as readonly CharacterVisualProfile[],
			source: "player",
		});
	} catch (error) {
		throw toBadRequest(error, "profiles");
	}
	const view: StoryVisualProfilesView = {
		storyId,
		profiles: visualStageStore(
			ctx.store.extensionDb,
		).listCharacterVisualProfiles(storyId),
	};
	sendJson(res, 200, view);
}

export function handleStoryVisualProfilesGenerate(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const [job] = ctx.store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: [VISUAL_PROFILE_JOB_KIND],
	});
	if (job === undefined) {
		throw new Error(`故事 ${storyId} 的视觉档案任务没有入队`);
	}
	ctx.scheduler?.schedule(storyId);
	const view: StoryVisualProfileGenerateResult = {
		storyId,
		jobId: job.id,
		kind: job.kind,
	};
	sendJson(res, 202, view);
}

export function handleStoryOutfits(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const view: StoryCharacterOutfitsView = {
		storyId,
		outfits: visualStageStore(ctx.store.extensionDb).listCharacterOutfits(
			storyId,
		),
	};
	sendJson(res, 200, view);
}

export async function handleStoryOutfitsSave(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["outfits"]);
	if (!Array.isArray(body.outfits)) {
		throw fieldError("outfits", "outfits 必须是数组");
	}
	try {
		visualStageStore(ctx.store.extensionDb).replaceCharacterOutfits({
			storyId,
			outfits: body.outfits as readonly CharacterOutfitInput[],
		});
	} catch (error) {
		throw toBadRequest(error, "outfits");
	}
	const view: StoryCharacterOutfitsView = {
		storyId,
		outfits: visualStageStore(ctx.store.extensionDb).listCharacterOutfits(
			storyId,
		),
	};
	sendJson(res, 200, view);
}

export function handleStoryImageTags(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const view: StoryTagLibraryView = {
		storyId,
		entries: visualStageStore(ctx.store.extensionDb).listTagLibraryEntries(
			storyId,
		),
	};
	sendJson(res, 200, view);
}

export async function handleStoryImageTagsSave(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["entries"]);
	if (!Array.isArray(body.entries)) {
		throw fieldError("entries", "entries 必须是数组");
	}
	try {
		visualStageStore(ctx.store.extensionDb).replaceTagLibraryEntries({
			storyId,
			entries: body.entries as readonly TagLibraryEntryInput[],
		});
	} catch (error) {
		throw toBadRequest(error, "entries");
	}
	const view: StoryTagLibraryView = {
		storyId,
		entries: visualStageStore(ctx.store.extensionDb).listTagLibraryEntries(
			storyId,
		),
	};
	sendJson(res, 200, view);
}
