import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
	BackgroundJob,
	DomainBackgroundJobContext,
	LlmClient,
	StoryStore,
} from "@dramaticer/core";
import type {
	CharacterVisualProfile,
	ImagePromptStyle,
	NodeImageRecord,
} from "@dramaticer/protocol";
import { collectLiveVisualContext } from "@dramaticer/visual-stage";
import {
	type GeneratedMedia,
	type MediaGenerationPort,
	compileImagePrompt,
} from "@dramaticer/visual-stage";
import {
	type ImageClientFactory,
	type ImageProviderClient,
	createDefaultImageClientFactory,
} from "./client.js";
import type { ImagesConfig } from "./config.js";
import { imageExtensionOf, readImageDimensions } from "./media.js";
import type { NovelAiCharacterPrompt } from "./novelai.js";
import { visualStageStore } from "./visual-stage-store.js";

export const ILLUSTRATE_JOB_KIND = "illustrate";
export const ENQUEUE_ILLUSTRATE_JOB_KIND = ILLUSTRATE_JOB_KIND;

/** 每次间隙最多处理两张；单张失败按行重试三次。 */
export const IMAGE_BATCH = 2;
export const IMAGE_MAX_ATTEMPTS = 3;

export interface IllustrateHandlerOptions {
	readonly config: ImagesConfig;
	/** 生成文件目录；默认是数据库文件同目录的 `images/`。 */
	readonly mediaDir: string;
	/** 测试注入假 provider；不设置时按 provider 配置创建客户端。 */
	readonly createClient?: ImageClientFactory;
	/** MCP 等外部媒体生成端口。 */
	readonly mediaPort?: MediaGenerationPort;
	/** 生成成功后额外写入内容寻址媒体库。 */
	readonly persistMedia?: (
		image: NodeImageRecord,
		generated: GeneratedMedia,
	) => void;
	/** 第一批固定标签式。 */
	readonly style?: ImagePromptStyle;
}

/**
 * 故事级出图任务：按创建顺序取当前 head 路径上的待出图记录，编译提示词、
 * 调用图像后端、写文件并回填宽高。单行失败只影响该行。
 */
export function createIllustrateHandler(
	options: IllustrateHandlerOptions,
): (
	context: Pick<
		DomainBackgroundJobContext<StoryStore, LlmClient>,
		"store" | "job" | "signal"
	> &
		Partial<Pick<DomainBackgroundJobContext<StoryStore, LlmClient>, "client">>,
) => Promise<void> {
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
		const vsStore = visualStageStore(store.extensionDb);
		const activeNodeIds = new Set(
			store.getPathToHead(job.storyId).map((node) => node.id),
		);
		const pending = vsStore
			.listPendingNodeImages(job.storyId)
			.filter(
				(image) =>
					activeNodeIds.has(image.nodeId) &&
					image.attempts < IMAGE_MAX_ATTEMPTS,
			)
			.slice(0, IMAGE_BATCH);
		if (pending.length === 0) return;
		const profiles = vsStore
			.listCharacterVisualProfiles(job.storyId)
			.map((record) => record.profile);
		for (const image of pending) {
			if (signal?.aborted) throw signal.reason;
			await runOneImage({
				store,
				image,
				profiles,
				config: options.config,
				clientFor,
				mediaDir: options.mediaDir,
				style: options.style ?? "tags",
				mediaPort: options.mediaPort,
				persistMedia: options.persistMedia,
			});
		}
		if (illustrateNeedsRun(store, job.storyId)) {
			store.enqueueStoryBackgroundJobs({
				storyId: job.storyId,
				kinds: [ILLUSTRATE_JOB_KIND],
			});
		}
	};
}

/** 从整理结果里取出这一条记录对应的人物；提示词被改过时退化为空数组。 */
function organizerCharacters(
	image: NodeImageRecord,
): readonly NovelAiCharacterPrompt[] {
	const result = image.organizerResult;
	if (image.promptEdited || result === null || image.prompt === null) return [];
	const negativePrompt = image.negativePrompt ?? "";
	const expanded = result.expanded.find(
		(entry) =>
			entry.prompt === image.prompt && entry.negativePrompt === negativePrompt,
	);
	if (expanded === undefined) return [];
	return expanded.characters.map((character) => ({
		prompt: character.prompt,
		negativePrompt: character.negative,
		center: character.center,
	}));
}

async function runOneImage(input: {
	readonly store: StoryStore;
	readonly image: NodeImageRecord;
	readonly profiles: readonly CharacterVisualProfile[];
	readonly config: ImagesConfig;
	readonly clientFor: (providerId: string) => ImageProviderClient;
	readonly mediaDir: string;
	readonly style: ImagePromptStyle;
	readonly mediaPort?: MediaGenerationPort;
	readonly persistMedia?: (
		image: NodeImageRecord,
		generated: GeneratedMedia,
	) => void;
}): Promise<void> {
	const { store, image } = input;
	const vsStore = visualStageStore(store.extensionDb);
	const workflow = vsStore.getImageWorkflow(image.workflowId);
	if (workflow === null) {
		throw new Error(`图片 workflow 不存在：${image.workflowId}`);
	}
	const provider = workflow.provider;
	if (workflow.kind !== "mcp" && !input.config.providers.has(provider)) {
		throw new Error(`图像 provider 没有配置：${provider}`);
	}
	const reusable = image.prompt !== null;
	const liveContext = reusable
		? undefined
		: collectLiveVisualContext(store, image.storyId, image.nodeId);
	const compiled = reusable
		? {
				prompt: image.prompt as string,
				negativePrompt: image.negativePrompt ?? "",
			}
		: compileImagePrompt({
				profiles: input.profiles,
				state: liveContext?.state ?? store.getStateSnapshot(image.nodeId).state,
				request: image.request,
				style: input.style,
				liveContext,
			});
	const running = vsStore.startNodeImage(image.id, {
		prompt: compiled.prompt,
		negativePrompt: compiled.negativePrompt,
	});
	const fixedSeed =
		workflow.kind === "novelai" ? workflow.payload.fixedSeed : null;
	try {
		const generated: GeneratedMedia =
			workflow.kind === "mcp"
				? await requireMediaPort(input.mediaPort).generate({
						prompt: compiled.prompt,
						negativePrompt: compiled.negativePrompt,
						seed: fixedSeed ?? running.seed ?? 0,
						backend: workflow.payload,
					})
				: await input.clientFor(provider).generate({
						template: workflow,
						prompt: compiled.prompt,
						negativePrompt: compiled.negativePrompt,
						seed: fixedSeed ?? running.seed ?? 0,
						width: null,
						height: null,
						characters: organizerCharacters(running),
					});
		const extension = imageExtensionOf(generated.mediaType);
		const fileName = `${image.storyId}/${image.id}.${extension}`;
		const filePath = path.join(
			input.mediaDir,
			image.storyId,
			`${image.id}.${extension}`,
		);
		await mkdir(path.dirname(filePath), { recursive: true });
		await writeFile(filePath, generated.bytes);
		const dimensions = readImageDimensions(
			generated.bytes,
			generated.mediaType,
		);
		vsStore.finishNodeImage(image.id, {
			fileName,
			mediaType: generated.mediaType,
			width: dimensions.width,
			height: dimensions.height,
		});
		if (input.mediaPort !== undefined) {
			store.putMediaBlob({
				content: generated.bytes,
				mimeType: generated.mediaType,
				kind: "attachment",
				filename: `${image.id}.${extension}`,
			});
		}
		input.persistMedia?.(vsStore.getNodeImage(image.id) ?? running, generated);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		vsStore.failNodeImage(image.id, {
			error: message.length > 0 ? message : "出图失败",
			maxAttempts: IMAGE_MAX_ATTEMPTS,
		});
	}
}

function requireMediaPort(
	port: MediaGenerationPort | undefined,
): MediaGenerationPort {
	if (port === undefined) throw new Error("MCP 生图端口未配置");
	return port;
}

/** 入队条件为 story：当前 head 路径上还有没到三次失败上限的待出图记录。 */
export function illustrateNeedsRun(
	store: StoryStore,
	storyId: string,
): boolean {
	const activeNodeIds = new Set(
		store.getPathToHead(storyId).map((node) => node.id),
	);
	if (activeNodeIds.size === 0) return false;
	return visualStageStore(store.extensionDb)
		.listPendingNodeImages(storyId)
		.some(
			(image) =>
				activeNodeIds.has(image.nodeId) && image.attempts < IMAGE_MAX_ATTEMPTS,
		);
}

/** 手动登记后确保故事级出图任务存在；不需要时返回空数组。 */
export function enqueueIllustrateBackgroundJob(
	store: StoryStore,
	storyId: string,
): BackgroundJob[] {
	if (!illustrateNeedsRun(store, storyId)) return [];
	return store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: [ILLUSTRATE_JOB_KIND],
	});
}
