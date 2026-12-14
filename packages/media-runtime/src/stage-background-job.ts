import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	type DomainBackgroundJobHandler,
	type JsonValue,
	type LlmClient,
	type StoryStore,
	isJsonObject,
	readStoryPluginScopeState,
} from "@dramaticer/core";
import { collectLiveVisualContext } from "@dramaticer/visual-stage";
import { compileImagePrompt } from "@dramaticer/visual-stage";
import {
	type ImageClientFactory,
	type ImageProviderClient,
	createDefaultImageClientFactory,
} from "./client.js";
import type { ImagesConfig } from "./config.js";
import { imageExtensionOf } from "./media.js";
import { IMAGE_MAX_ATTEMPTS } from "./queue.js";
import { VISUAL_STAGE_PLUGIN_ID } from "./types.js";
import { visualStageStore } from "./visual-stage-store.js";

export const STAGE_BACKGROUND_JOB_KIND = "illustration_stage_background";
export const PENDING_STAGE_BACKGROUNDS_KV_KEY =
	"visual_stage.pending_stage_backgrounds";

export interface PendingStageBackgroundTask {
	readonly assetId: string;
	readonly storyId: string;
	readonly sceneKey: string;
	readonly location: string;
	readonly moodTag: string;
	readonly promptSummary: string;
	readonly workflowId: string;
	readonly seed: number;
	readonly attempts: number;
	readonly requestedAt: string;
}

export function readPendingStageBackgrounds(
	store: StoryStore,
	storyId: string,
): PendingStageBackgroundTask[] {
	const raw = store.getStoryValue(storyId, PENDING_STAGE_BACKGROUNDS_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const out: PendingStageBackgroundTask[] = [];
	for (const item of raw) {
		if (!isJsonObject(item)) continue;
		if (
			typeof item.assetId !== "string" ||
			typeof item.storyId !== "string" ||
			typeof item.sceneKey !== "string" ||
			typeof item.workflowId !== "string"
		) {
			continue;
		}
		out.push({
			assetId: item.assetId,
			storyId: item.storyId,
			sceneKey: item.sceneKey,
			location: typeof item.location === "string" ? item.location : "",
			moodTag: typeof item.moodTag === "string" ? item.moodTag : "",
			promptSummary:
				typeof item.promptSummary === "string" ? item.promptSummary : "",
			workflowId: item.workflowId,
			seed: typeof item.seed === "number" ? item.seed : 1,
			attempts: typeof item.attempts === "number" ? item.attempts : 0,
			requestedAt:
				typeof item.requestedAt === "string"
					? item.requestedAt
					: new Date().toISOString(),
		});
	}
	return out;
}

function writePendingStageBackgrounds(
	store: StoryStore,
	storyId: string,
	tasks: readonly PendingStageBackgroundTask[],
): void {
	store.setStoryValue(
		storyId,
		PENDING_STAGE_BACKGROUNDS_KV_KEY,
		tasks.length === 0
			? null
			: (JSON.parse(JSON.stringify(tasks)) as JsonValue),
	);
}

export function enqueueStageBackgroundTask(
	store: StoryStore,
	storyId: string,
	task: Omit<PendingStageBackgroundTask, "attempts">,
): void {
	const existing = readPendingStageBackgrounds(store, storyId).filter(
		(item) => item.assetId !== task.assetId,
	);
	existing.push({ ...task, attempts: 0 });
	writePendingStageBackgrounds(store, storyId, existing);
	store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: [STAGE_BACKGROUND_JOB_KIND],
	});
}

export function stageBackgroundNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	const scope = readStoryPluginScopeState(store, storyId);
	if (scope.resolved.switches[VISUAL_STAGE_PLUGIN_ID] !== true) {
		return false;
	}
	return readPendingStageBackgrounds(store, storyId).some(
		(task) => task.attempts < IMAGE_MAX_ATTEMPTS,
	);
}

export interface StageBackgroundHandlerOptions {
	readonly config: ImagesConfig;
	readonly mediaDir: string;
	readonly createClient?: ImageClientFactory;
}

/**
 * 舞台背景异步生图任务（`world.gapJob`、`tier: "gap"`、`budgetCategory: "exempt_illustration"`）：
 * 零主写手与零文本 LLM 调用，仅基于已沉淀的场景摘要/地点/氛围编译风景提示词并调用生图后端。
 */
export function createStageBackgroundJobHandler(
	options: StageBackgroundHandlerOptions,
): DomainBackgroundJobHandler<StoryStore, LlmClient> {
	const createClient =
		options.createClient ?? createDefaultImageClientFactory();
	const clients = new Map<string, ImageProviderClient>();
	const clientFor = (providerId: string): ImageProviderClient => {
		const provider = options.config.providers.get(providerId);
		if (provider === undefined) {
			throw new Error(`图像 provider 没有配置：${providerId}`);
		}
		const cached = clients.get(providerId);
		if (cached !== undefined) return cached;
		const client = createClient(provider);
		clients.set(providerId, client);
		return client;
	};

	return async ({ store, job, signal }) => {
		const tasks = readPendingStageBackgrounds(store, job.storyId);
		const target = tasks.find((task) => task.attempts < IMAGE_MAX_ATTEMPTS);
		if (target === undefined) return;
		if (signal?.aborted) throw signal.reason;

		const vsStore = visualStageStore(store.extensionDb);
		const asset = vsStore.getBackgroundAsset(target.assetId);
		if (asset === null || asset.storyId !== job.storyId) {
			const remaining = tasks.filter((item) => item.assetId !== target.assetId);
			writePendingStageBackgrounds(store, job.storyId, remaining);
			return;
		}

		const workflow = vsStore.getImageWorkflow(target.workflowId);
		if (workflow === null || !options.config.providers.has(workflow.provider)) {
			const remaining = tasks.filter((item) => item.assetId !== target.assetId);
			writePendingStageBackgrounds(store, job.storyId, remaining);
			throw new Error("舞台背景生成缺少可用 workflow 或 provider");
		}

		const liveContext =
			asset.sourceNodeId !== null
				? collectLiveVisualContext(store, job.storyId, asset.sourceNodeId)
				: undefined;
		const sceneDescription =
			target.promptSummary.trim() ||
			target.location.trim() ||
			target.sceneKey ||
			"scenery";
		const compiled = compileImagePrompt({
			profiles: [],
			state: liveContext?.state ?? {},
			request: {
				scene: sceneDescription,
				shot: "scenery",
				mood: target.moodTag.trim() || undefined,
			},
			style: "tags",
			liveContext,
		});
		const fixedSeed =
			workflow.kind === "novelai" ? workflow.payload.fixedSeed : null;

		try {
			const generated = await clientFor(workflow.provider).generate({
				template: workflow,
				prompt: compiled.prompt,
				negativePrompt: compiled.negativePrompt,
				seed: fixedSeed ?? target.seed,
				width: null,
				height: null,
				characters: [],
			});
			const ext = imageExtensionOf(generated.mediaType);
			const relPath = `backgrounds/${job.storyId}/${asset.id}.${ext}`;
			const diskPath = path.join(
				options.mediaDir,
				"backgrounds",
				job.storyId,
				`${asset.id}.${ext}`,
			);
			await mkdir(path.dirname(diskPath), { recursive: true });
			await writeFile(diskPath, generated.bytes);
			vsStore.updateBackgroundAssetMedia(asset.id, relPath);

			const remaining = readPendingStageBackgrounds(store, job.storyId).filter(
				(item) => item.assetId !== target.assetId,
			);
			writePendingStageBackgrounds(store, job.storyId, remaining);
			if (stageBackgroundNeedsRun(store, job.storyId)) {
				store.enqueueStoryBackgroundJobs({
					storyId: job.storyId,
					kinds: [STAGE_BACKGROUND_JOB_KIND],
				});
			}
		} catch (error) {
			const current = readPendingStageBackgrounds(store, job.storyId);
			const updated = current
				.map((item) =>
					item.assetId === target.assetId
						? { ...item, attempts: item.attempts + 1 }
						: item,
				)
				.filter((item) => item.attempts < IMAGE_MAX_ATTEMPTS);
			writePendingStageBackgrounds(store, job.storyId, updated);
			throw error;
		}
	};
}
