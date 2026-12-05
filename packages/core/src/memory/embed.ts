import {
	type DomainBackgroundJobHandler,
	requireJobNodeId,
} from "../domain/background.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { StoryStore } from "../store/story-store.js";

export interface EmbeddingsHandlerOptions {
	readonly embedder: EmbeddingClient;
}

export const EMBEDDINGS_JOB_KIND = "embeddings";

/**
 * 为任务楼层里还没有向量的块（或因嵌入模型变更而标脏的块）调用 embedding。
 * 按当前嵌入模型记录 `embedding_model_id` 并受 `batchMaxFloors` 增量约束。
 */
export function createEmbeddingsHandler(
	options: EmbeddingsHandlerOptions,
): DomainBackgroundJobHandler<StoryStore> {
	if (options.embedder === undefined) {
		throw new Error("embedding 处理器需要一个 EmbeddingClient");
	}
	const embedder = options.embedder;
	return async ({ store, job }) => {
		const nodeId = requireJobNodeId(job);
		const modelId =
			typeof embedder.model === "string" && embedder.model.trim().length > 0
				? embedder.model.trim()
				: "default";
		store.markStaleVectorsIfModelChanged(modelId, job.storyId);
		const chunks = store.listChunksMissingVectors(nodeId);
		if (chunks.length === 0) return;
		const vectors = await embedder.embed(chunks.map((chunk) => chunk.text));
		if (vectors.length !== chunks.length) {
			throw new Error(
				`embedding 返回 ${vectors.length} 条向量，期望 ${chunks.length} 条`,
			);
		}
		store.insertChunkVectors(
			chunks.map((chunk, index) => ({
				chunkId: chunk.chunkId,
				embedding: vectors[index] as number[],
				embeddingModelId: modelId,
			})),
		);
	};
}

/**
 * 检测全局或指定故事的嵌入模型是否与已有向量漂移，标脏并按故事 `batchMaxFloors`
 * 增量重新入队一批待重建楼层。
 */
export function reconcileEmbeddingModelDrift(
	store: StoryStore,
	currentModelId: string,
	options: { readonly storyId?: string; readonly enqueue?: boolean } = {},
): { readonly markedStale: number; readonly requeued: number } {
	const modelId = currentModelId.trim();
	if (modelId.length === 0) return { markedStale: 0, requeued: 0 };
	const markedStale = store.markStaleVectorsIfModelChanged(
		modelId,
		options.storyId,
	);
	let requeued = 0;
	if (options.enqueue !== false) {
		const stories =
			options.storyId !== undefined
				? [store.getStory(options.storyId)].filter((s) => s !== null)
				: store.listStories();
		for (const story of stories) {
			const batchLimit = store.getStorySettings(story.id).batchMaxFloors;
			requeued += store.requeueStaleEmbeddingsJobs(story.id, batchLimit);
		}
	}
	return { markedStale, requeued };
}
