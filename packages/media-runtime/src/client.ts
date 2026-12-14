import type { ImageWorkflowRecord } from "@dramaticer/protocol";
import {
	type ComfyUiClientOptions,
	type ComfyUiFetch,
	createComfyUiClient,
} from "./comfyui.js";
import type { ImageProviderConfig } from "./config.js";
import { type NovelAiCharacterPrompt, createNovelAiClient } from "./novelai.js";
import { generateOpenAiImage } from "./openai-images.js";

/** 一次出图的输入：模板决定后端与参数，其余由出图任务按楼层填入。 */
export interface ImageGenerateInput {
	readonly template: ImageWorkflowRecord;
	readonly prompt: string;
	readonly negativePrompt: string | null;
	readonly seed: number;
	readonly width: number | null;
	readonly height: number | null;
	/** 画面整理展开的多人物提示词；ComfyUI 忽略。 */
	readonly characters?: readonly NovelAiCharacterPrompt[];
}

export interface ImageGenerated {
	readonly promptId: string;
	readonly fileName: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}

/** 图像后端统一的生成入口。 */
export interface ImageProviderClient {
	generate(input: ImageGenerateInput): Promise<ImageGenerated>;
}

/** 由 provider 配置创建客户端；测试注入假实现，零网络。 */
export type ImageClientFactory = (
	provider: ImageProviderConfig,
) => ImageProviderClient;

export interface DefaultImageClientOptions {
	readonly fetch?: ComfyUiFetch;
	readonly sleep?: ComfyUiClientOptions["sleep"];
	readonly now?: () => number;
}

/** 生产环境按 provider 的 api 创建客户端；模板与后端不一致时直接报错。 */
export function createDefaultImageClientFactory(
	options: DefaultImageClientOptions = {},
): ImageClientFactory {
	const fetchImpl =
		options.fetch ??
		((input: string | URL | Request, init?: RequestInit) => fetch(input, init));
	return (provider) => {
		if (provider.api === "openai") {
			return {
				generate(input) {
					if (input.template.kind !== "openai") {
						throw new Error(
							`模板 ${input.template.name} 不能用 OpenAI 后端 ${provider.id}`,
						);
					}
					return generateOpenAiImage(provider, {
						parameters: input.template.payload,
						prompt: input.prompt,
						negativePrompt: input.negativePrompt,
						seed: input.seed,
						fetchImpl: (input, init) => fetchImpl(input.toString(), init),
					});
				},
			};
		}
		if (provider.api === "novelai") {
			const client = createNovelAiClient(provider, {
				fetch: fetchImpl,
				...(options.sleep === undefined ? {} : { sleep: options.sleep }),
				...(options.now === undefined ? {} : { now: options.now }),
			});
			return {
				generate(input) {
					if (input.template.kind !== "novelai") {
						throw new Error(
							`模板 ${input.template.name} 是 ${input.template.kind}，不能用 NovelAI 后端 ${provider.id}`,
						);
					}
					return client.generate({
						parameters: input.template.payload,
						prompt: input.prompt,
						negativePrompt: input.negativePrompt,
						seed: input.seed,
						characters: input.characters ?? [],
					});
				},
			};
		}
		return {
			generate(input) {
				// ComfyUI 客户端在创建时计算总时长的截止点，所以每张图新建一个。
				const client = createComfyUiClient(provider, {
					fetch: fetchImpl,
					...(options.sleep === undefined ? {} : { sleep: options.sleep }),
					...(options.now === undefined ? {} : { now: options.now }),
				});
				if (input.template.kind !== "comfyui") {
					throw new Error(
						`模板 ${input.template.name} 是 ${input.template.kind}，不能用 ComfyUI 后端 ${provider.id}`,
					);
				}
				return client.generate({
					workflow: input.template.payload,
					slots: input.template.slots,
					prompt: input.prompt,
					negativePrompt: input.negativePrompt,
					seed: input.seed,
					width: input.width,
					height: input.height,
				});
			},
		};
	};
}
