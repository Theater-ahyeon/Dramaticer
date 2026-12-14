import { existsSync, statSync } from "node:fs";
import type http from "node:http";
import {
	type AssistantSearchClient,
	type HostExtensions,
	type LlmChannel,
	type LlmChannelConfig,
	type LlmChannelsConfig,
	type StoryStore,
	loadChannelsConfig,
	markInterruptedWorldsmithSessions,
	readChannelWarnings,
	reconcileEmbeddingModelDrift,
} from "@dramaticer/core";
import type { AssistantRunCoordinator } from "./assistant.js";
import type { LoginRateLimiter } from "./auth.js";
import type {
	BackgroundRegistryFactory,
	BackgroundScheduler,
} from "./background.js";
import type { ServerEventHub } from "./event-hub.js";
import type { LanAccessController } from "./lan-access.js";
import { afterCardImport } from "./routes-card.js";
import { requireExtensionCodec } from "./routes-common.js";
import {
	parseCardPayload,
	parseCardWithMedia,
	parseWorldHandles,
	parseWorldPayload,
} from "./routes-stories-import.js";
import type { WorldsmithRunCoordinator } from "./routes-worldsmith.js";
import type { BackgroundWorkerControl } from "./routes.js";
import type {
	RuntimeClientFactory,
	RuntimeEmbedderFactory,
	StoryRuntimeManager,
} from "./runtime.js";
import {
	cleanupPreparedCardMediaFile,
	commitImportedCardMediaRecords,
	prepareImportedCardMediaFile,
} from "./story-media.js";
import type { TurnCoordinator } from "./turns.js";
import { closeDefaultV1Runtimes } from "./v1/default-runtime.js";
import type { V1Runtime } from "./v1/runtime.js";

/** 角色卡以 base64 JSON 上传，这个上限要能装下一张卡。 */
export const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;

/** 渠道配置来源；模型客户端与 embedding 客户端都可以在测试里替换。 */
export interface ServerChannelsOptions {
	/** 渠道配置文件路径；渠道管理接口需要它才能读写。 */
	readonly path?: string;
	readonly load?: () => Promise<LlmChannelsConfig>;
	/** 解析 `${VAR}` 与报告密钥是否已设置时使用的环境变量。 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** 设置页保存的密钥写到这个 env 文件；不设置时只能手动编辑 .env。 */
	readonly envFile?: string;
	/** 获取模型列表用；测试注入假实现。 */
	readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	readonly createClient?: RuntimeClientFactory;
	readonly createEmbedder?: RuntimeEmbedderFactory;
	/** 渠道体检用的适配器；测试注入假通道。 */
	readonly createChannel?: (config: LlmChannelConfig) => LlmChannel;
	readonly createBackgroundRegistry?: BackgroundRegistryFactory;
}

/** 生图配置文件来源；文件不存在时生图功能关闭。 */
export interface ServerImagesOptions {
	readonly path: string;
	/** 解析 `${VAR}` 使用的环境变量。 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** 生成文件目录；默认是数据库文件同目录的 `images/`。 */
	readonly mediaDir?: string;
}

export interface StartServerOptions {
	readonly dbPath: string;
	readonly webRoot: string;
	readonly host: string;
	readonly port: number;
	readonly password: string | null;
	/** 是否信任反向代理透传的 X-Forwarded-* 头；默认 false（直连安全默认）。 */
	readonly trustProxy?: boolean;
	/** 登录会话有效期（毫秒）；默认 30 天。 */
	readonly sessionTtlMs?: number;
	readonly maxJsonBodyBytes?: number;
	/** 不设置时不提供对话接口。 */
	readonly channels?: ServerChannelsOptions;
	/** 不设置时生图接口没有 provider，workflow 列表仍可读。 */
	readonly images?: ServerImagesOptions;
	/** 内置文档目录；默认是仓库根目录的 `docs/`，缺失或为空时启动失败。 */
	readonly docsRoot?: string;
	/** 显式开启资料员联网搜索；不设置时不注册 web_search。 */
	readonly assistantSearch?: AssistantSearchClient | null;
	/** 宿主注入的编解码与楼层渲染扩展；默认挂载 st-compat 适配器。 */
	readonly extensions?: HostExtensions<StoryStore>;
	/** 可选独立媒体目录（全量备份/恢复时一并纳入归档）。 */
	readonly mediaDir?: string;
	/** 仅由本机宿主进程注入的回环优雅停服令牌（至少 16 字符）；未设置时停服接口不可用。 */
	readonly shutdownToken?: string | null;
	/** 收到合法回环停服请求后执行的关闭回调；默认关闭当前服务实例。 */
	readonly onShutdown?: () => void;
	readonly heartbeatMs?: number;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
	/** 显式注入的 v1 运行时；缺省时由 `/api/v1` 路由按数据目录懒创建。 */
	readonly v1Runtime?: V1Runtime;
}

export interface RunningServer {
	readonly origin: string;
	readonly bootNonce: string;
	readonly store: StoryStore;
	close(): Promise<void>;
}

export async function loadInitialChannelsState(
	channels: ServerChannelsOptions | null,
	channelsEnv: Readonly<Record<string, string | undefined>>,
	log: (line: string) => void,
): Promise<{
	readonly loadConfig: (() => Promise<LlmChannelsConfig>) | null;
	readonly initialConfig: LlmChannelsConfig | null;
}> {
	const loadConfig =
		channels === null ? null : resolveChannelsLoader(channels, channelsEnv);
	// 新装环境还没有渠道文件时照常启动，由设置页的向导创建；文件写错了仍然启动失败。
	const channelsFileMissing =
		channels !== null &&
		channels.load === undefined &&
		channels.path !== undefined &&
		!existsSync(channels.path);
	if (channelsFileMissing) {
		log("还没有配置模型渠道：在「设置 · 模型与渠道」里添加");
	}
	const initialConfig =
		loadConfig === null || channelsFileMissing ? null : await loadConfig();
	if (initialConfig !== null) {
		for (const warning of readChannelWarnings(initialConfig)) {
			log(`渠道配置提醒：${warning}`);
		}
	}
	return { loadConfig, initialConfig };
}

export function recoverCoreInterruptedState(store: StoryStore): void {
	// 上一个进程在执行中途退出时留下的 running 行不在 drain 的候选里，先退回待办。
	store.requeueRunningBackgroundJobs();
	// 上一个进程在 staging 中断的重放记录标记为失败，避免挡住新的重放请求。
	store.markInterruptedReplayRuns();
	// 上一次进程留下的深回合运行没有结束，保留事件并标为中断。
	store.markInterruptedTurnRuns();
	// 助手运行不在进程里排队：上一次进程留下的 running 直接标为中断。
	store.markInterruptedAssistantConversations();
	// 创世工坊运行同样不在进程里排队：上一次进程留下的 running 标为中断。
	markInterruptedWorldsmithSessions(store);
}

export function reconcileStartupEmbeddingDrift(
	store: StoryStore,
	defaultEmbedModel: string | undefined,
	scheduler: BackgroundScheduler | null,
	log: (line: string) => void,
): void {
	if (defaultEmbedModel === undefined) return;
	const drift = reconcileEmbeddingModelDrift(store, defaultEmbedModel);
	if (drift.markedStale > 0 || drift.requeued > 0) {
		log(
			`嵌入模型变更：已标记 ${drift.markedStale} 条旧向量待重建，已入队 ${drift.requeued} 楼增量重算`,
		);
	}
	if (drift.requeued > 0 && scheduler !== null) {
		for (const story of store.listStories()) {
			if (store.getStaleVectorStats(story.id).staleCount > 0) {
				scheduler.schedule(story.id);
			}
		}
	}
}

export function scheduleRecoveredBackgroundJobs(
	store: StoryStore,
	scheduler: BackgroundScheduler | null,
): number {
	if (scheduler === null) return 0;
	let scheduled = 0;
	for (const story of store.listStories()) {
		if (store.countBackgroundJobs({ storyId: story.id }).pending > 0) {
			scheduler.schedule(story.id);
			scheduled += 1;
		}
	}
	return scheduled;
}

export async function prepareCardImportSession(input: {
	readonly store: StoryStore;
	readonly extensions: HostExtensions<StoryStore>;
	readonly imagesMediaDir: string;
	readonly body: Record<string, unknown>;
	readonly storyId: string;
}) {
	const { store, extensions, imagesMediaDir, body, storyId } = input;
	const request = {
		card: body.card === undefined ? null : parseCardPayload(body.card),
		worlds: parseWorldPayload(body.worlds),
	};
	if (request.card === null && request.worlds.length === 0) {
		return null;
	}
	const cardCodec = requireExtensionCodec(
		extensions.content.card,
		"角色卡",
		store,
	);
	const parsedCardWithMedia =
		request.card === null ? null : parseCardWithMedia(request.card, cardCodec);
	const parsedCard = parsedCardWithMedia?.parsedCard ?? null;
	const parsedWorlds = parseWorldHandles(request.worlds, cardCodec);
	const preparedMedia =
		parsedCard !== null && request.card !== null && parsedCardWithMedia !== null
			? await prepareImportedCardMediaFile({
					storyId,
					mediaDir: imagesMediaDir,
					coverMedia: parsedCardWithMedia.coverMedia,
					extraPortraits: parsedCardWithMedia.extraPortraits,
				})
			: null;
	return {
		cardName: parsedCard?.name ?? null,
		prepareStory: (fallbackTitle: string) => {
			store.createStory({ id: storyId, title: fallbackTitle });
		},
		applyInTransaction(startedStoryId: string) {
			if (parsedCard === null || request.card === null) return null;
			const imported = cardCodec.importContent(store, startedStoryId, {
				card: parsedCard,
				worlds: parsedWorlds,
				skipCharacterEntity: true,
			});
			store.updateStorySettings(startedStoryId, {
				cardName: imported.cardName,
				characterPrompt: imported.characterPrompt,
			});
			commitImportedCardMediaRecords({
				store,
				storyId: startedStoryId,
				cardName: parsedCard.name,
				prepared: preparedMedia,
			});
			afterCardImport(
				store,
				startedStoryId,
				parsedCard,
				request.card.data,
				cardCodec,
			);
			return imported.cardName;
		},
		async cleanup() {
			await cleanupPreparedCardMediaFile(preparedMedia);
		},
	};
}

export function listenServer(
	server: http.Server,
	port: number,
	host: string,
): Promise<void> {
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const onError = (error: Error): void => {
		server.off("listening", onListening);
		reject(error);
	};
	const onListening = (): void => {
		server.off("error", onError);
		resolve();
	};
	server.once("error", onError);
	server.once("listening", onListening);
	server.listen(port, host);
	return promise;
}

export function formatHost(host: string): string {
	return host.includes(":") ? `[${host}]` : host;
}

export async function closeServerResources(input: {
	readonly loginRateLimiter: LoginRateLimiter;
	readonly lanAccess: LanAccessController;
	readonly turns: TurnCoordinator;
	readonly assistantRuns: AssistantRunCoordinator;
	readonly worldsmithRuns: WorldsmithRunCoordinator;
	readonly backgroundWorkers: readonly BackgroundWorkerControl[];
	readonly scheduler: BackgroundScheduler | null;
	readonly eventHub?: ServerEventHub | null;
	readonly scopeManager: StoryRuntimeManager;
	readonly server: http.Server;
	readonly store: StoryStore;
	readonly v1Runtime?: V1Runtime | null;
}): Promise<void> {
	input.loginRateLimiter.clear();
	await input.lanAccess.close();
	await input.turns.abortAll();
	await input.assistantRuns.abortAll();
	await input.worldsmithRuns.abortAll();
	for (const worker of input.backgroundWorkers) {
		await worker.close();
	}
	input.eventHub?.close();
	await input.scheduler?.close();
	await input.scopeManager.close();
	const finished = Promise.withResolvers<void>();
	input.server.close((error) =>
		error ? finished.reject(error) : finished.resolve(),
	);
	input.server.closeAllConnections();
	await finished.promise;
	if (input.store.isFileBacked()) {
		try {
			input.store.extensionDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
		} catch {
			// 非 WAL 模式或只读环境忽略，继续正常关闭。
		}
	}
	input.store.close();
	await input.v1Runtime?.close();
	await closeDefaultV1Runtimes();
}

const CHANNELS_ENV_VERSIONS = new WeakMap<object, number>();

export function getChannelsEnvVersion(
	env: Readonly<Record<string, string | undefined>>,
): number {
	return CHANNELS_ENV_VERSIONS.get(env) ?? 0;
}

export function bumpChannelsEnvVersion(
	env: Readonly<Record<string, string | undefined>>,
): number {
	const next = getChannelsEnvVersion(env) + 1;
	CHANNELS_ENV_VERSIONS.set(env, next);
	return next;
}

function resolveChannelsLoader(
	options: ServerChannelsOptions,
	env: Readonly<Record<string, string | undefined>>,
): () => Promise<LlmChannelsConfig> {
	if (options.load !== undefined) return options.load;
	const channelsPath = options.path;
	if (channelsPath === undefined) {
		throw new Error("channels 需要 path 或 load");
	}
	let cached: {
		readonly mtimeMs: number;
		readonly size: number;
		readonly envVersion: number;
		readonly config: LlmChannelsConfig;
	} | null = null;
	return async () => {
		const envVersion = getChannelsEnvVersion(env);
		try {
			const st = statSync(channelsPath);
			if (
				cached !== null &&
				cached.mtimeMs === st.mtimeMs &&
				cached.size === st.size &&
				cached.envVersion === envVersion
			) {
				return cached.config;
			}
			const config = await loadChannelsConfig(channelsPath, env);
			cached = { mtimeMs: st.mtimeMs, size: st.size, envVersion, config };
			return config;
		} catch (error) {
			cached = null;
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
				return loadChannelsConfig(channelsPath, env);
			}
			throw error;
		}
	};
}
