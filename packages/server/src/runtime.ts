import {
	type BackgroundJobRegistry,
	type ContextSlotProviders,
	type ContextTemplate,
	DEFAULT_CONTEXT_TEMPLATE_ID,
	DEFAULT_STORY_SETTINGS_VALUES,
	type EmbeddingClient,
	type HostExtensions,
	type LlmChannelsConfig,
	type LlmClient,
	type LlmStreamingClient,
	type LlmToolTransport,
	type RerankClient,
	type StoryAssembledScope,
	StoryPluginAssembler,
	type StorySettings,
	type StoryStore,
	type TransportRewriter,
	createDefaultContextTemplate,
	createEmbeddingClient,
	createFallbackClient,
	createLlmClient,
	createRerankClient,
	createUsageRecordingClient,
	emptyHostExtensions,
	readGlobalPluginSettings,
	readPluginsScopeRevision,
	readWritingRevision,
	resolveDefaultMaxTokens,
	resolveModelForRole,
	resolveSupportsPrefill,
	resolveToolTransport,
} from "@dramaticer/core";
import { HttpError } from "./http.js";

function isMissingChannelsConfigError(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const code = (error as NodeJS.ErrnoException).code;
	if (code === "ENOENT") return true;
	return /的顶层必须是对象|还没有配置|没有可用模型/.test(error.message);
}

function noChannelHttpError(
	message = "还没有连接写作模型，请先前往「全局设置」配置模型与渠道",
): HttpError {
	return new HttpError(400, "bad_request", message, { code: "NO_CHANNEL" });
}

/** 按模型别名创建客户端；正文与后台任务各用一份，限速互不影响。 */
export type RuntimeClientFactory = (
	config: LlmChannelsConfig,
	modelAlias: string,
) => LlmStreamingClient;

export type RuntimeEmbedderFactory = (
	config: LlmChannelsConfig,
) => EmbeddingClient;

export const BACKGROUND_MODEL_ALIAS = "background";
export const DEFAULT_EMBEDDING_ALIAS = "default";

/** 不挂在故事上的后台任务（原著抽取）用这份客户端与模型别名。 */
export interface BookBackgroundRuntime {
	readonly client: LlmStreamingClient;
	readonly model: string;
}

/** 一个故事跑一回合需要的全部东西；设置、插件作用域或渠道配置变化后整体重建。 */
export interface StoryRuntime {
	readonly settings: StorySettings;
	readonly storyScope: StoryAssembledScope;
	readonly backgroundRegistry: BackgroundJobRegistry;
	readonly transportRewriter: TransportRewriter | null;
	readonly modelAlias: string;
	/** 正文模型的工具传输方式，来自模型配置或体检结果。 */
	readonly toolTransport: LlmToolTransport;
	/** 渠道是否支持尾预填充，来自体检结果。 */
	readonly supportsPrefill: boolean;
	/** 本轮生成的输出上限：保存过设置时用设置值，否则按思考档位与 writer 模型上限计算。 */
	readonly maxTokens: number;
	readonly template: ContextTemplate;
	readonly providers: ContextSlotProviders;
	readonly chatClient: LlmStreamingClient;
	readonly backgroundClient: LlmClient | null;
	readonly plannerClient: LlmClient | null;
	readonly embedder: EmbeddingClient | null;
	readonly reranker: RerankClient | null;
}

export interface StoryRuntimeManagerOptions {
	readonly store: StoryStore;
	readonly loadConfig?: (() => Promise<LlmChannelsConfig>) | null;
	readonly extensions?: HostExtensions<StoryStore>;
	readonly globalPluginDefaults?: Readonly<Record<string, boolean>>;
	readonly createClient?: RuntimeClientFactory;
	readonly createEmbedder?: RuntimeEmbedderFactory;
	/** 组合根注入故事级客户端包装；兼容层在服务端装配入口绑定。 */
	readonly wrapStoryClient?: (client: LlmClient, storyId: string) => LlmClient;
	readonly wrapStoryStreamingClient?: (
		client: LlmStreamingClient,
		storyId: string,
	) => LlmStreamingClient;
}

interface CachedRuntime {
	readonly key: string;
	readonly scopeKey: string;
	readonly runtime: StoryRuntime;
}

interface CachedScope {
	readonly key: string;
	readonly scope: StoryAssembledScope;
}

const MAX_CACHED_RUNTIMES = 16;
const MAX_CACHED_SCOPES = 32;

/** 设置更新时间、插件作用域版本或渠道配置变化后重建并回收旧故事运行时，其余时候复用缓存。 */
export class StoryRuntimeManager {
	readonly #store: StoryStore;
	readonly #loadConfig: (() => Promise<LlmChannelsConfig>) | null;
	readonly #extensions: HostExtensions<StoryStore>;
	readonly #globalPluginDefaults: Readonly<Record<string, boolean>>;
	readonly #assembler = new StoryPluginAssembler();
	readonly #createClient: RuntimeClientFactory;
	readonly #createEmbedder: RuntimeEmbedderFactory;
	#wrapStoryClient: (client: LlmClient, storyId: string) => LlmClient;
	#wrapStoryStreamingClient: (
		client: LlmStreamingClient,
		storyId: string,
	) => LlmStreamingClient;
	readonly #cache = new Map<string, CachedRuntime>();
	readonly #scopeCache = new Map<string, CachedScope>();
	readonly #inFlightRuntime = new Map<
		string,
		{ readonly key: string; readonly promise: Promise<StoryRuntime> }
	>();
	readonly #inFlightScope = new Map<
		string,
		{ readonly key: string; readonly promise: Promise<StoryAssembledScope> }
	>();
	#bookBackground: {
		readonly key: string;
		readonly runtime: BookBackgroundRuntime | null;
	} | null = null;

	constructor(options: StoryRuntimeManagerOptions) {
		this.#store = options.store;
		this.#loadConfig = options.loadConfig ?? null;
		this.#extensions = options.extensions ?? emptyHostExtensions<StoryStore>();
		this.#globalPluginDefaults = options.globalPluginDefaults ?? {};
		this.#createClient =
			options.createClient ??
			((config, alias) =>
				createLlmClient(config, {
					defaultModel: alias,
					cacheDir: null,
					allowSameJudgeFamily: true,
				}));
		this.#createEmbedder =
			options.createEmbedder ?? ((config) => createEmbeddingClient(config));
		this.#wrapStoryClient = options.wrapStoryClient ?? ((client) => client);
		this.#wrapStoryStreamingClient =
			options.wrapStoryStreamingClient ?? ((client) => client);
	}

	async get(storyId: string): Promise<StoryRuntime> {
		if (this.#loadConfig === null) {
			throw noChannelHttpError();
		}
		const settings = this.#store.getStorySettings(storyId);
		const scopeRevision = readPluginsScopeRevision(this.#store, storyId);
		const mergedGlobals = {
			...readGlobalPluginSettings(this.#store),
			...this.#globalPluginDefaults,
		};
		let config: LlmChannelsConfig;
		try {
			config = await this.#loadConfig();
		} catch (error) {
			if (isMissingChannelsConfigError(error)) {
				throw noChannelHttpError();
			}
			throw error;
		}
		const writingRevision = readWritingRevision(this.#store, storyId);
		const scopeKey = `${settings.updatedAt}\u0000${scopeRevision}\u0000${writingRevision}\u0000${JSON.stringify(mergedGlobals)}`;
		const key = `${scopeKey}\u0000${configFingerprint(config)}`;
		const cached = this.#cache.get(storyId);
		if (cached?.key === key) {
			// LRU touch：移至 Map 尾部
			this.#cache.delete(storyId);
			this.#cache.set(storyId, cached);
			return cached.runtime;
		}
		const pending = this.#inFlightRuntime.get(storyId);
		if (pending?.key === key) return pending.promise;
		const promise = (async () => {
			const runtime = await this.#build(storyId, settings, config);
			const prev = this.#cache.get(storyId);
			this.#cache.delete(storyId);
			this.#cache.set(storyId, { key, scopeKey, runtime });
			if (prev !== undefined) {
				await prev.runtime.storyScope.dispose();
			}
			const oldScope = this.#scopeCache.get(storyId);
			if (oldScope !== undefined) {
				this.#scopeCache.delete(storyId);
				await oldScope.scope.dispose();
			}
			await this.#evictRuntimeOverflow();
			return runtime;
		})();
		this.#inFlightRuntime.set(storyId, { key, promise });
		try {
			return await promise;
		} finally {
			if (this.#inFlightRuntime.get(storyId)?.promise === promise) {
				this.#inFlightRuntime.delete(storyId);
			}
		}
	}

	/** 取得故事作用域装配结果（供楼层渲染与沙箱策略复用，不要求已配置模型渠道）。 */
	async getScope(storyId: string): Promise<StoryAssembledScope> {
		const settings = this.#store.getStorySettings(storyId);
		const scopeRevision = readPluginsScopeRevision(this.#store, storyId);
		const mergedGlobals = {
			...readGlobalPluginSettings(this.#store),
			...this.#globalPluginDefaults,
		};
		const writingRevision = readWritingRevision(this.#store, storyId);
		const scopeKey = `${settings.updatedAt}\u0000${scopeRevision}\u0000${writingRevision}\u0000${JSON.stringify(mergedGlobals)}`;
		const cachedRuntime = this.#cache.get(storyId);
		if (cachedRuntime?.scopeKey === scopeKey) {
			this.#cache.delete(storyId);
			this.#cache.set(storyId, cachedRuntime);
			return cachedRuntime.runtime.storyScope;
		}
		const cachedScope = this.#scopeCache.get(storyId);
		if (cachedScope?.key === scopeKey) {
			this.#scopeCache.delete(storyId);
			this.#scopeCache.set(storyId, cachedScope);
			return cachedScope.scope;
		}
		const pending = this.#inFlightScope.get(storyId);
		if (pending?.key === scopeKey) return pending.promise;
		const promise = (async () => {
			const scope = await this.#assembler.assemble({
				store: this.#store,
				storyId,
				characterPrompt: settings.characterPrompt,
				persona: settings.persona,
				historyBlockPolicy: settings.historyBlockPolicy,
				worldModel: settings.worldModel,
				extensions: this.#extensions,
				globalDefaults: mergedGlobals,
			});
			const prev = this.#scopeCache.get(storyId);
			this.#scopeCache.delete(storyId);
			this.#scopeCache.set(storyId, { key: scopeKey, scope });
			if (prev !== undefined) {
				await prev.scope.dispose();
			}
			await this.#evictScopeOverflow();
			return scope;
		})();
		this.#inFlightScope.set(storyId, { key: scopeKey, promise });
		try {
			return await promise;
		} finally {
			if (this.#inFlightScope.get(storyId)?.promise === promise) {
				this.#inFlightScope.delete(storyId);
			}
		}
	}

	async #evictRuntimeOverflow(): Promise<void> {
		while (this.#cache.size > MAX_CACHED_RUNTIMES) {
			const oldestKey = this.#cache.keys().next().value;
			if (oldestKey === undefined) break;
			const evicted = this.#cache.get(oldestKey);
			this.#cache.delete(oldestKey);
			if (evicted !== undefined) {
				await evicted.runtime.storyScope.dispose();
			}
		}
	}

	async #evictScopeOverflow(): Promise<void> {
		while (this.#scopeCache.size > MAX_CACHED_SCOPES) {
			const oldestKey = this.#scopeCache.keys().next().value;
			if (oldestKey === undefined) break;
			const evicted = this.#scopeCache.get(oldestKey);
			this.#scopeCache.delete(oldestKey);
			if (evicted !== undefined) {
				await evicted.scope.dispose();
			}
		}
	}

	/** 原子热重载或配置变更时释放并移除单个故事运行时实例。 */
	async disposeStory(storyId: string): Promise<void> {
		const cached = this.#cache.get(storyId);
		if (cached !== undefined) {
			this.#cache.delete(storyId);
			await cached.runtime.storyScope.dispose();
		}
		const cachedScope = this.#scopeCache.get(storyId);
		if (cachedScope !== undefined) {
			this.#scopeCache.delete(storyId);
			await cachedScope.scope.dispose();
		}
	}

	/** 关闭服务端时统一释放全部故事级内核与资源。 */
	async close(): Promise<void> {
		const runtimes = [...this.#cache.values()];
		this.#cache.clear();
		const scopes = [...this.#scopeCache.values()];
		this.#scopeCache.clear();
		for (const item of runtimes) {
			await item.runtime.storyScope.dispose();
		}
		for (const item of scopes) {
			await item.scope.dispose();
		}
	}

	/**
	 * 故事级后台重放用的客户端（settler 岗位）；不要求配置 writer 或装配槽位。
	 */
	async backgroundClient(_storyId: string): Promise<LlmStreamingClient | null> {
		if (this.#loadConfig === null) return null;
		let config: LlmChannelsConfig;
		try {
			config = await this.#loadConfig();
		} catch (error) {
			if (isMissingChannelsConfigError(error)) return null;
			throw error;
		}
		const alias = backgroundRoleAlias(config, "settler");
		return alias === null ? null : this.#backgroundClient(config, alias);
	}

	/**
	 * 原著抽取不绑定故事：按后台角色（settler）取模型，配置变化后重建客户端。
	 * 没有可用的后台模型时返回 null，由调用方把任务标为失败。
	 */
	async bookBackground(): Promise<BookBackgroundRuntime | null> {
		if (this.#loadConfig === null) return null;
		let config: LlmChannelsConfig;
		try {
			config = await this.#loadConfig();
		} catch (error) {
			if (isMissingChannelsConfigError(error)) return null;
			throw error;
		}
		const key = configFingerprint(config);
		if (this.#bookBackground?.key === key) return this.#bookBackground.runtime;
		const alias = backgroundRoleAlias(config, "settler");
		const runtime =
			alias === null
				? null
				: {
						client: createUsageRecordingClient(
							this.#backgroundClient(config, alias),
							{
								role: "settler",
								source: "book_extract",
								onRecord: (event) => {
									this.#store.recordLlmUsage(event);
								},
							},
						),
						model: alias,
					};
		this.#bookBackground = { key, runtime };
		return runtime;
	}

	/**
	 * 后台岗位的客户端：模型配了 `fallback` 且保底可用时包一层，主模型所有渠道
	 * 都失败后改用保底（refactor/03）。正文写作不走这里。
	 */
	#backgroundClient(
		config: LlmChannelsConfig,
		alias: string,
	): LlmStreamingClient {
		const primary = this.#createClient(config, alias);
		const fallbackAlias = config.models.get(alias)?.fallback ?? null;
		const fallback =
			fallbackAlias === null ? undefined : config.models.get(fallbackAlias);
		if (fallbackAlias === null || fallback === undefined || !fallback.enabled) {
			return primary;
		}
		return createFallbackClient({
			primary,
			fallback: this.#createClient(config, fallbackAlias),
		});
	}

	async #build(
		storyId: string,
		settings: StorySettings,
		config: LlmChannelsConfig,
	): Promise<StoryRuntime> {
		let modelAlias: string;
		try {
			modelAlias = settings.model ?? resolveModelForRole(config, "writer");
		} catch {
			throw noChannelHttpError();
		}
		const model = config.models.get(modelAlias);
		if (model === undefined) {
			throw noChannelHttpError(
				`故事设置的模型 ${modelAlias} 不在渠道配置里，请前往「全局设置」检查模型与渠道`,
			);
		}
		if (!model.enabled) {
			throw noChannelHttpError(
				`故事设置的模型 ${modelAlias} 已经被停用，请前往「全局设置」启用或更换模型`,
			);
		}
		const toolTransport = resolveToolTransport(model);
		const supportsPrefill = resolveSupportsPrefill(model);
		const settlerAlias = backgroundRoleAlias(config, "settler");
		const plannerAlias = backgroundRoleAlias(config, "planner");
		const template = resolveTemplate(
			this.#store,
			settings.templateId,
			settings.structuredOutput,
			settings.contextLayout,
		);
		const embedder = config.embeddings.has(DEFAULT_EMBEDDING_ALIAS)
			? this.#createEmbedder(config)
			: null;
		const reranker = createRerankClient(config);
		const adaptiveMaxTokens = resolveDefaultMaxTokens(
			config,
			modelAlias,
			settings.reasoning,
		);
		const maxTokens = !this.#store.hasStorySettings(storyId)
			? adaptiveMaxTokens
			: settings.reasoning !== "off" &&
					settings.maxTokens === DEFAULT_STORY_SETTINGS_VALUES.maxTokens
				? Math.max(settings.maxTokens, adaptiveMaxTokens)
				: settings.maxTokens;
		const rawChatClient = this.#createClient(config, modelAlias);
		const backgroundClient =
			settlerAlias === null
				? null
				: this.#wrapStoryClient(
						this.#backgroundClient(config, settlerAlias),
						storyId,
					);
		const plannerClient =
			plannerAlias === null
				? null
				: this.#wrapStoryClient(
						this.#backgroundClient(config, plannerAlias),
						storyId,
					);
		const storyScope = await this.#assembler.assemble({
			store: this.#store,
			storyId,
			characterPrompt: settings.characterPrompt,
			persona: settings.persona,
			embedder,
			reranker,
			historyBlockPolicy: settings.historyBlockPolicy,
			worldModel: settings.worldModel,
			plannerClient,
			extensions: this.#extensions,
			globalDefaults: {
				...readGlobalPluginSettings(this.#store),
				...this.#globalPluginDefaults,
			},
		});
		const chatClient = this.#wrapStoryStreamingClient(rawChatClient, storyId);
		return {
			settings,
			storyScope,
			backgroundRegistry: storyScope.backgroundRegistry,
			transportRewriter: storyScope.transportRewriter,
			modelAlias,
			toolTransport,
			supportsPrefill,
			maxTokens,
			template,
			providers: storyScope.providers,
			chatClient,
			backgroundClient,
			plannerClient,
			embedder,
			reranker,
		};
	}
}

/**
 * 后台角色取模型别名：显式配置的模型停用时直接报错，
 * 缺省回落的 background 不存在或停用时返回 null（后台客户端不可用）。
 */
function backgroundRoleAlias(
	config: LlmChannelsConfig,
	role: "settler" | "planner",
): string | null {
	const configured = config.roles.get(role);
	const alias =
		configured ??
		(config.models.has(BACKGROUND_MODEL_ALIAS) ? BACKGROUND_MODEL_ALIAS : null);
	if (alias === null) return null;
	const model = config.models.get(alias);
	if (model === undefined || !model.enabled) {
		if (configured !== undefined) {
			throw new Error(`角色 ${role} 指向的模型 ${alias} 已经被停用`);
		}
		return null;
	}
	return alias;
}

function resolveTemplate(
	store: StoryStore,
	templateId: string | null,
	structuredOutput: StorySettings["structuredOutput"],
	layout: StorySettings["contextLayout"],
): ContextTemplate {
	if (templateId === null || templateId === DEFAULT_CONTEXT_TEMPLATE_ID) {
		return createDefaultContextTemplate({ structuredOutput, layout });
	}
	const record = store.getContextTemplate(templateId);
	if (record === null) {
		throw new Error(`故事引用的上下文模板不存在：${templateId}`);
	}
	return record.template;
}

/** 配置对象的稳定指纹；渠道文件改过就会重建客户端。 */
function configFingerprint(config: LlmChannelsConfig): string {
	return JSON.stringify({
		channels: [...config.channels.values()],
		models: [...config.models.values()],
		roles: [...config.roles.entries()].sort(([a], [b]) => a.localeCompare(b)),
		embeddings: [...config.embeddings.values()],
		reranker: config.reranker,
	});
}
