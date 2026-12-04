import {
	type DomainBackgroundJobContext,
	type DomainBackgroundJobHandler,
	type GenericBackgroundJobDefinition,
	type GenericBackgroundJobEntry,
	type GenericBackgroundJobRegistry,
	type GenericBackgroundJobType,
	createGenericBackgroundJobRegistry,
} from "../domain/background.js";
import type { LlmClient } from "../domain/llm.js";
import type { StoryStore } from "../store/story-store.js";

export type BackgroundJobContext = DomainBackgroundJobContext<
	StoryStore,
	LlmClient
>;

export type BackgroundJobHandler = DomainBackgroundJobHandler<
	StoryStore,
	LlmClient
>;

/** 一种后台任务类型：处理器加上它的入队条件、档位与可选预算口径/优先级。 */
export type BackgroundJobType = GenericBackgroundJobType<StoryStore, LlmClient>;

/** 任务类型到任务定义的映射；drain 按这里的类型补齐任务。 */
export type BackgroundJobRegistry = GenericBackgroundJobRegistry<
	StoryStore,
	LlmClient
>;

/** 任务定义；入队条件缺省为 confirmed，档位缺省为 gap。 */
export type BackgroundJobDefinition = GenericBackgroundJobDefinition<
	StoryStore,
	LlmClient
>;

/** 处理器可以只写函数，也可以附带入队条件与档位。 */
export type BackgroundJobEntry = GenericBackgroundJobEntry<
	StoryStore,
	LlmClient
>;

export function createBackgroundJobRegistry(
	handlers: Readonly<Record<string, BackgroundJobEntry>>,
): BackgroundJobRegistry {
	return createGenericBackgroundJobRegistry<StoryStore, LlmClient>(handlers);
}
