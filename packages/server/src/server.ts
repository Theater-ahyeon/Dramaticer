import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
	CanonExtractionWorker,
	type CanonStartStoryHostSupport,
	canonStore,
	dispatchCanonApiRoute,
	withCanonHostExtensions,
} from "@dramaticer/canon";
import {
	AssistantDocsIndex,
	type AssistantSearchClient,
	type HostExtensions,
	type LlmChannel,
	type LlmChannelConfig,
	type LlmChannelsConfig,
	type ParsedCardHandle,
	type ParsedWorldHandle,
	StoryStore,
	createLlmChannel,
	getCoreVersion,
	isCasConflictError,
	isJsonObject,
	isReplayConflictError,
	loadChannelsConfig,
	markInterruptedWorldsmithSessions,
	readChannelWarnings,
	reconcileEmbeddingModelDrift,
} from "@dramaticer/core";
import type {
	ApiErrorCode,
	ApiErrorResponse,
	HealthView,
	NodeImage,
	SandboxVendorAssetUrls,
} from "@dramaticer/protocol";
import {
	createStCompatHostExtensions,
	readStVendorAssets,
} from "@dramaticer/st-compat";
import {
	createVisualStageBackgroundPlugins,
	dispatchVisualStageApiRoute,
	emptyImagesConfig,
	enqueueVisualProfileBackgroundJob,
	loadImagesConfig,
	toNodeImage,
	visualStageStore,
	withVisualStageHostExtensions,
} from "@dramaticer/visual-stage";
import { AssistantRuntimeManager } from "./assistant-runtime.js";
import {
	AssistantCompactionCoordinator,
	AssistantRunCoordinator,
} from "./assistant.js";
import {
	DEFAULT_SESSION_TTL_MS,
	type LoginRateLimiter,
	type SessionStore,
	assertBindAllowed,
	buildClearSessionCookie,
	buildSessionCookie,
	createLoginRateLimiter,
	createSessionStore,
	isAllowedOrigin,
	isSecureRequest,
	isUnsafeMethod,
	readSessionToken,
	resolveClientIp,
	resolveSessionsFilePath,
	verifyPassword,
} from "./auth.js";
import {
	type BackgroundRegistryFactory,
	BackgroundScheduler,
} from "./background.js";
import { repoRoot } from "./config.js";
import {
	HttpError,
	readJsonBody,
	sendEmpty,
	sendError,
	sendJson,
} from "./http.js";
import {
	LanAccessController,
	handleLanRoute,
	isLocalManagementClient,
	isLoopbackSocketAddress,
} from "./lan-access.js";
import {
	type MaintenanceState,
	createMaintenanceState,
} from "./routes-backup.js";
import { afterCardImport } from "./routes-card.js";
import {
	requireExtensionCodec,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
import { dispatchStoryCardExportRoute } from "./routes-export.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import {
	CARD_IMPORT_MAX_BODY_BYTES,
	decodePngBase64,
	parseCardPayload,
	parseWorldPayload,
	toStoryView,
} from "./routes-stories.js";
import { WorldsmithRunCoordinator } from "./routes-worldsmith.js";
import {
	type BackgroundWorkerControl,
	type ServerRouteExtension,
	handleApiRequest,
} from "./routes.js";
import {
	type RuntimeClientFactory,
	type RuntimeEmbedderFactory,
	StoryRuntimeManager,
} from "./runtime.js";
import {
	type SandboxAssetsContext,
	ensureVendorSandboxAssets,
	handleSandboxAssetRequest,
} from "./sandbox-assets.js";
import { SSE_HEARTBEAT_MS } from "./sse.js";
import { resolveStaticFile, serveStaticFile } from "./static-files.js";
import {
	cleanupPreparedCardMediaFile,
	commitImportedCardMediaRecords,
	prepareImportedCardMediaFile,
} from "./story-media.js";
import { TurnCoordinator, TurnRunRegistry } from "./turns.js";

/** 角色卡以 base64 JSON 上传，这个上限要能装下一张卡。 */
export const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024;
/** 桌面宿主进程注入的回环优雅停服令牌环境变量名；未设置时不开放停服接口。 */
export const SERVER_SHUTDOWN_TOKEN_ENV = "DRAMATICER_SHUTDOWN_TOKEN";
/** 回环优雅停服请求头名。 */
export const SHUTDOWN_TOKEN_HEADER = "x-dramaticer-shutdown-token";
const MIN_SHUTDOWN_TOKEN_LENGTH = 16;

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
}

export interface RunningServer {
	readonly origin: string;
	readonly bootNonce: string;
	readonly store: StoryStore;
	close(): Promise<void>;
}

interface HandlerOptions {
	readonly store: StoryStore;
	readonly webRoot: string;
	readonly password: string | null;
	readonly trustProxy: boolean;
	readonly sessionTtlMs: number;
	readonly sessions: SessionStore;
	readonly loginRateLimiter: LoginRateLimiter;
	readonly lanAccess: LanAccessController;
	readonly viaLanListener: boolean;
	readonly maxJsonBodyBytes: number;
	readonly runtime: StoryRuntimeManager | null;
	readonly scopeManager: StoryRuntimeManager;
	readonly assistantRuntime: AssistantRuntimeManager | null;
	readonly assistantRuns: AssistantRunCoordinator;
	readonly assistantCompactions: AssistantCompactionCoordinator;
	readonly worldsmithRuns: WorldsmithRunCoordinator;
	readonly docsIndex: AssistantDocsIndex;
	readonly assistantSearch: AssistantSearchClient | null;
	readonly extensions: HostExtensions<StoryStore>;
	readonly turns: TurnCoordinator;
	readonly runs: TurnRunRegistry;
	readonly scheduler: BackgroundScheduler | null;
	readonly backgroundWorkers: readonly BackgroundWorkerControl[];
	readonly routeExtensions: readonly ServerRouteExtension[];
	readonly channelsPath: string | null;
	readonly channelsEnv: Record<string, string | undefined>;
	readonly envFile: string | null;
	readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	readonly imagesMediaDir: string;
	readonly mediaDir?: string;
	readonly listNodeImagesForNodes?: (
		nodeIds: readonly string[],
	) => readonly NodeImage[];
	readonly onVisualStageStoryReady?: (storyId: string) => void;
	readonly sandboxAssets: SandboxAssetsContext;
	readonly maintenanceState: MaintenanceState;
	readonly createChannel: (config: LlmChannelConfig) => LlmChannel;
	readonly shutdownToken: string | null;
	readonly triggerShutdown: () => void;
	readonly heartbeatMs: number;
	readonly now?: () => number;
	readonly log: (line: string) => void;
}

export async function startServer(
	options: StartServerOptions,
): Promise<RunningServer> {
	const password =
		options.password === null || options.password.length === 0
			? null
			: options.password;
	assertBindAllowed(options.host, password);
	const trustProxy = options.trustProxy ?? false;
	const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
	const log = options.log ?? ((line: string) => console.log(line));
	if (trustProxy && password === null) {
		log(
			"提示：已开启反向代理信任（--trust-proxy）但未设置访问密码（DRAMATICER_SERVER_PASSWORD）；若面向公网暴露，请设置密码或由反代层鉴权",
		);
	}
	const docsIndex = await AssistantDocsIndex.load(
		options.docsRoot ?? path.join(repoRoot, "docs"),
	);
	const assistantSearch = options.assistantSearch ?? null;
	const channels = options.channels ?? null;
	const images = options.images ?? null;
	// 设置页保存的密钥要立即生效，所以环境变量用一份可写的表；测试传入的表复制一份再改。
	const channelsEnv: Record<string, string | undefined> =
		channels?.env === undefined ? process.env : { ...channels.env };
	const imagesEnv = images?.env ?? channelsEnv;
	const imagesConfig =
		images === null
			? emptyImagesConfig()
			: await loadImagesConfig(images.path, imagesEnv);
	const imagesMediaDir =
		images?.mediaDir ??
		options.mediaDir ??
		path.join(path.dirname(options.dbPath), "images");
	const baseExtensions = withCanonHostExtensions(
		options.extensions ?? createStCompatHostExtensions(),
	);
	const extensions = withVisualStageHostExtensions(baseExtensions, {
		imagesConfig,
		mediaDir: imagesMediaDir,
	});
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
	const sandboxAssetsDir = options.mediaDir ?? imagesMediaDir;
	const bootNonce = randomBytes(16).toString("hex");
	const vendorUrls: SandboxVendorAssetUrls = await ensureVendorSandboxAssets(
		sandboxAssetsDir,
		bootNonce,
		readStVendorAssets(),
	);
	const sandboxAssets: SandboxAssetsContext = {
		dir: sandboxAssetsDir,
		bootNonce,
		vendorUrls,
	};
	const maintenanceState = createMaintenanceState();
	const embeddingDimensions =
		initialConfig?.embeddings.get("default")?.dimensions;
	const store = StoryStore.open(
		options.dbPath,
		embeddingDimensions === undefined ? {} : { embeddingDimensions },
	);
	// 上一个进程在执行中途退出时留下的 running 行不在 drain 的候选里，先退回待办。
	store.requeueRunningBackgroundJobs();
	visualStageStore(store.extensionDb).requeueRunningNodeImages();
	// 上一个进程在 staging 中断的重放记录标记为失败，避免挡住新的重放请求。
	store.markInterruptedReplayRuns();
	// 原著抽取不自动续跑：上次进程留下的 running 退回 paused，等玩家点继续。
	const canonDb = canonStore(store);
	canonDb.markInterruptedCanonExtractions();
	// 全书汇编同样不自动续跑：上次进程留下的 running 标为失败，可以重新汇编。
	canonDb.markInterruptedCanonCompilations();
	// 上一次进程留下的深回合运行没有结束，保留事件并标为中断。
	store.markInterruptedTurnRuns();
	// 助手运行不在进程里排队：上一次进程留下的 running 直接标为中断。
	store.markInterruptedAssistantConversations();
	// 创世工坊运行同样不在进程里排队：上一次进程留下的 running 标为中断。
	markInterruptedWorldsmithSessions(store);
	const scopeManager = new StoryRuntimeManager({
		store,
		loadConfig,
		extensions,
		...(channels?.createClient === undefined
			? {}
			: { createClient: channels.createClient }),
		...(channels?.createEmbedder === undefined
			? {}
			: { createEmbedder: channels.createEmbedder }),
	});
	const runtime =
		channels === null || loadConfig === null ? null : scopeManager;
	const assistantRuntime =
		channels === null || loadConfig === null
			? null
			: new AssistantRuntimeManager({
					loadConfig,
					createClient: channels.createClient,
					createEmbedder: channels.createEmbedder,
				});
	const assistantRuns = new AssistantRunCoordinator();
	const assistantCompactions = new AssistantCompactionCoordinator();
	const worldsmithRuns = new WorldsmithRunCoordinator();
	const turns = new TurnCoordinator();
	const runs = new TurnRunRegistry();
	const scheduler =
		runtime === null
			? null
			: new BackgroundScheduler({
					store,
					runtime,
					...(channels?.createBackgroundRegistry === undefined
						? {}
						: { createRegistry: channels.createBackgroundRegistry }),
					extraPlugins: createVisualStageBackgroundPlugins({
						imagesConfig,
						mediaDir: imagesMediaDir,
					}),
					followUpJobKinds: ["illustrate"],
					log,
					...(options.now === undefined ? {} : { now: options.now }),
				});
	const defaultEmbedModel = initialConfig?.embeddings.get("default")?.model;
	if (defaultEmbedModel !== undefined) {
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
	const canonWorker =
		runtime === null
			? null
			: new CanonExtractionWorker({
					store,
					runtime: { get: () => runtime.bookBackground() },
					log,
				});
	const maxJsonBodyBytes = options.maxJsonBodyBytes ?? MAX_JSON_BODY_BYTES;
	const canonStartSupport: CanonStartStoryHostSupport = {
		maxCardBodyBytes: CARD_IMPORT_MAX_BODY_BYTES,
		resolvePersona(body) {
			const { personaRecord, personaText } = resolveRequestedPersona(
				store,
				body,
			);
			return {
				playerNameFallback: personaRecord?.name ?? null,
				personaText,
			};
		},
		async prepareCardImport(body, storyId) {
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
			let parsedCard: ParsedCardHandle | null = null;
			let coverMedia: {
				readonly bytes: Uint8Array;
				readonly mediaType: string;
			} | null = null;
			let extraPortraits: {
				readonly name: string;
				readonly bytes: Uint8Array;
				readonly mediaType: string;
			}[] = [];
			if (request.card !== null) {
				try {
					if (request.card.format === "png") {
						const cardBytes = decodePngBase64(request.card.data);
						parsedCard = cardCodec.parseCard({
							format: "png",
							data: cardBytes,
						});
						coverMedia = { bytes: cardBytes, mediaType: "image/png" };
					} else if (request.card.format === "charx") {
						const charxBytes = decodePngBase64(request.card.data);
						parsedCard = cardCodec.parseCard({
							format: "charx",
							data: charxBytes,
						});
						coverMedia = parsedCard.coverMedia ?? null;
						extraPortraits = (parsedCard.embeddedAssets ?? [])
							.filter((asset) =>
								/^image\/(?:png|jpeg|jpg|webp|gif|avif)$/i.test(
									asset.mediaType,
								),
							)
							.map((asset) => ({
								name: asset.name,
								bytes: asset.bytes,
								mediaType: asset.mediaType,
							}));
					} else {
						parsedCard = cardCodec.parseCard({
							format: "json",
							data: request.card.data,
						});
					}
				} catch (error) {
					throw toBadRequest(error, "card");
				}
			}
			const parsedWorlds: ParsedWorldHandle[] = request.worlds.map(
				(text, index) => {
					try {
						return cardCodec.parseWorld(text);
					} catch (error) {
						throw toBadRequest(error, `worlds[${index}]`);
					}
				},
			);
			const preparedMedia =
				parsedCard !== null && request.card !== null
					? await prepareImportedCardMediaFile({
							storyId,
							mediaDir: imagesMediaDir,
							coverMedia,
							extraPortraits,
						})
					: null;
			return {
				cardName: parsedCard?.name ?? null,
				prepareStory: (fallbackTitle) => {
					store.createStory({ id: storyId, title: fallbackTitle });
				},
				applyInTransaction(startedStoryId) {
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
		},
		toStoryView(storyId) {
			return toStoryView(requireStory(store, storyId), store);
		},
	};
	const canonRouteExtension: ServerRouteExtension = {
		id: "native.canon",
		handle: ({ req, res, url, method, parts }) =>
			dispatchCanonApiRoute({
				req,
				res,
				url,
				method,
				parts,
				ctx: {
					store,
					maxJsonBodyBytes,
					worker: canonWorker,
					startStorySupport: canonStartSupport,
				},
			}),
	};
	const activeServerPort: { value?: number } = {};
	const visualStageRouteExtension: ServerRouteExtension = {
		id: "native.visual-stage",
		handle: ({ req, res, url, method, parts }) =>
			dispatchVisualStageApiRoute({
				req,
				res,
				url,
				method,
				parts,
				ctx: {
					store,
					maxJsonBodyBytes,
					imagesConfig,
					imagesPath: images?.path ?? null,
					imagesEnv,
					imagesMediaDir,
					extensions,
					scheduler,
					ttsEnv: channelsEnv,
					serverPort: () => activeServerPort.value,
				},
			}),
	};
	const cardExportRouteExtension: ServerRouteExtension = {
		id: "compat.card-export",
		handle: ({ res, url, method, parts }) =>
			dispatchStoryCardExportRoute(res, url, method, parts, {
				store,
				imagesMediaDir,
				extensions,
			}),
	};
	const backgroundWorkers: readonly BackgroundWorkerControl[] =
		canonWorker === null ? [] : [canonWorker];
	const routeExtensions: readonly ServerRouteExtension[] = [
		canonRouteExtension,
		visualStageRouteExtension,
		cardExportRouteExtension,
	];
	const sessionsFilePath = store.isFileBacked()
		? resolveSessionsFilePath(options.dbPath)
		: null;
	const sessions = createSessionStore({
		filePath: sessionsFilePath,
		ttlMs: sessionTtlMs,
		now: options.now,
		log,
	});
	const loginRateLimiter = createLoginRateLimiter({
		now: options.now,
	});
	const shutdownToken = normalizeShutdownToken(options.shutdownToken);
	let closeSelf: () => Promise<void> = async () => {};
	const triggerShutdown = (): void => {
		if (options.onShutdown !== undefined) {
			options.onShutdown();
			return;
		}
		void closeSelf();
	};
	const baseHandlerOptions = {
		store,
		webRoot: options.webRoot,
		password,
		trustProxy,
		sessionTtlMs,
		sessions,
		loginRateLimiter,
		maxJsonBodyBytes,
		runtime,
		scopeManager,
		assistantRuntime,
		assistantRuns,
		assistantCompactions,
		worldsmithRuns,
		docsIndex,
		assistantSearch,
		extensions,
		turns,
		runs,
		scheduler,
		backgroundWorkers,
		routeExtensions,
		channelsPath: channels?.path ?? null,
		channelsEnv,
		envFile: channels?.envFile ?? null,
		...(channels?.fetch === undefined ? {} : { fetch: channels.fetch }),
		imagesMediaDir,
		...(options.mediaDir === undefined ? {} : { mediaDir: options.mediaDir }),
		listNodeImagesForNodes: (nodeIds: readonly string[]) =>
			visualStageStore(store.extensionDb)
				.listNodeImagesForNodes(nodeIds)
				.map(toNodeImage),
		onVisualStageStoryReady: (storyId: string) => {
			enqueueVisualProfileBackgroundJob(store, storyId);
		},
		sandboxAssets,
		maintenanceState,
		createChannel: channels?.createChannel ?? createLlmChannel,
		shutdownToken,
		triggerShutdown,
		heartbeatMs: options.heartbeatMs ?? SSE_HEARTBEAT_MS,
		now: options.now,
		log,
	};
	const lanAccess: LanAccessController = new LanAccessController({
		mainHost: options.host,
		getMainPort: () => activeServerPort.value ?? null,
		passwordEnabled: password !== null,
		createLanRequestListener: (): http.RequestListener =>
			createRequestHandler({
				...baseHandlerOptions,
				lanAccess,
				viaLanListener: true,
			}),
		now: options.now,
		log,
	});
	const server = http.createServer(
		createRequestHandler({
			...baseHandlerOptions,
			lanAccess,
			viaLanListener: false,
		}),
	);
	try {
		await listen(server, options.port, options.host);
	} catch (error) {
		store.close();
		throw error;
	}
	const address = server.address() as AddressInfo;
	activeServerPort.value = address.port;
	const origin = `http://${formatHost(address.address)}:${address.port}`;
	let closed = false;
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		loginRateLimiter.clear();
		await lanAccess.close();
		await turns.abortAll();
		await assistantRuns.abortAll();
		await worldsmithRuns.abortAll();
		await canonWorker?.close();
		await scheduler?.close();
		await scopeManager.close();
		const finished = Promise.withResolvers<void>();
		server.close((error) =>
			error ? finished.reject(error) : finished.resolve(),
		);
		server.closeAllConnections();
		await finished.promise;
		if (store.isFileBacked()) {
			try {
				store.extensionDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
			} catch {
				// 非 WAL 模式或只读环境忽略，继续正常关闭。
			}
		}
		store.close();
	};
	closeSelf = close;
	return {
		origin,
		bootNonce,
		store,
		close,
	};
}

function createRequestHandler(options: HandlerOptions): http.RequestListener {
	return (req, res) => {
		const startedAt = Date.now();
		handleRequest(req, res, options)
			.catch((error: unknown) => {
				if (res.headersSent) {
					res.destroy();
					return;
				}
				if (isCasConflictError(error)) {
					sendError(res, 409, "conflict", error.message, error.details);
					return;
				}
				if (isReplayConflictError(error)) {
					sendError(res, 409, "conflict", error.message);
					return;
				}
				if (isHttpErrorLike(error)) {
					sendError(
						res,
						error.status,
						error.code,
						error.message,
						error.details,
					);
					return;
				}
				options.log(
					`错误：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
				);
				sendError(res, 500, "internal", "服务器内部错误");
			})
			.finally(() => {
				const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
				options.log(
					`${req.method ?? "?"} ${pathname} ${res.statusCode} ${Date.now() - startedAt}ms`,
				);
			});
	};
}

async function handleRequest(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	options: HandlerOptions,
): Promise<void> {
	const method = req.method ?? "GET";
	if (
		isUnsafeMethod(method) &&
		!isAllowedOrigin(req.headers.origin, req.headers.host, {
			trustProxy: options.trustProxy,
			forwardedHost: req.headers["x-forwarded-host"],
			forwardedProto: req.headers["x-forwarded-proto"],
		})
	) {
		throw new HttpError(403, "forbidden", "请求来源不被允许");
	}
	const url = parseRequestUrl(req, options.log);
	if (
		await handleSandboxAssetRequest(
			res,
			url.pathname,
			method,
			options.sandboxAssets.dir,
			options.sandboxAssets.bootNonce,
		)
	) {
		return;
	}
	if (url.pathname === "/api/health") {
		requireMethod(method, ["GET"]);
		const health: HealthView = {
			status: "ok",
			version: getCoreVersion(),
			schemaVersion: options.store.getSchemaVersion(),
		};
		sendJson(res, 200, health);
		return;
	}
	if (url.pathname === "/api/system/shutdown") {
		if (options.shutdownToken === null) {
			throw new HttpError(404, "not_found", "没有这个接口");
		}
		requireMethod(method, ["POST"]);
		if (!hasLocalShutdownAuth(req, options)) {
			throw new HttpError(403, "forbidden", "优雅停服接口仅限本机宿主调用");
		}
		let scheduled = false;
		const scheduleShutdown = (): void => {
			if (scheduled) return;
			scheduled = true;
			setImmediate(options.triggerShutdown);
		};
		res.once("finish", scheduleShutdown);
		res.once("close", scheduleShutdown);
		sendEmpty(res, 204);
		return;
	}
	if (url.pathname === "/api/login") {
		requireMethod(method, ["POST"]);
		if (options.password === null) {
			throw new HttpError(400, "bad_request", "服务没有设置访问密码");
		}
		const clientIp = resolveClientIp(req, options.trustProxy);
		const limit = options.loginRateLimiter.check(clientIp);
		if (!limit.allowed) {
			const errorBody: ApiErrorResponse = {
				error: {
					code: "too_many_requests",
					message: `登录失败次数过多，请在 ${limit.retryAfterSeconds} 秒后再试`,
					details: { retryAfterSeconds: limit.retryAfterSeconds },
				},
			};
			sendJson(res, 429, errorBody, {
				"Retry-After": String(limit.retryAfterSeconds),
			});
			return;
		}
		const body = await readJsonBody(req, options.maxJsonBodyBytes);
		if (
			!isJsonObject(body) ||
			typeof body.password !== "string" ||
			body.password.length === 0
		) {
			throw new HttpError(400, "bad_request", "请求体缺少字符串字段 password", {
				path: "password",
			});
		}
		if (!verifyPassword(body.password, options.password)) {
			options.loginRateLimiter.recordFailure(clientIp);
			throw new HttpError(401, "unauthorized", "密码错误");
		}
		options.loginRateLimiter.reset(clientIp);
		const token = options.sessions.create();
		sendEmpty(res, 204, {
			"Set-Cookie": buildSessionCookie(token, {
				secure: isSecureRequest(req, options.trustProxy),
				maxAgeSeconds: Math.floor(options.sessionTtlMs / 1000),
			}),
		});
		return;
	}
	if (url.pathname === "/api/logout") {
		requireMethod(method, ["POST"]);
		const token = readSessionToken(req.headers.cookie);
		if (token !== null) {
			options.sessions.revoke(token);
		}
		sendEmpty(res, 204, {
			"Set-Cookie": buildClearSessionCookie({
				secure: isSecureRequest(req, options.trustProxy),
			}),
		});
		return;
	}
	if (
		url.pathname === "/api/auth/methods" ||
		url.pathname === "/api/lan/pair"
	) {
		await handleLanRoute({
			req,
			res,
			pathname: url.pathname,
			method,
			maxJsonBodyBytes: options.maxJsonBodyBytes,
			viaLanListener: options.viaLanListener,
			lan: options.lanAccess,
		});
		return;
	}
	if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
		const needsSession = options.password !== null || options.viaLanListener;
		const allowedLocalStatusProbe =
			url.pathname === "/api/backup/status" &&
			method === "GET" &&
			hasLocalShutdownAuth(req, options);
		if (
			needsSession &&
			!allowedLocalStatusProbe &&
			!hasSession(req, options.sessions, options.lanAccess)
		) {
			throw new HttpError(401, "unauthorized", "需要先登录");
		}
		if (url.pathname.startsWith("/api/lan/")) {
			if (
				!isLocalManagementClient(req, options.viaLanListener) ||
				(options.trustProxy &&
					!isLoopbackSocketAddress(resolveClientIp(req, true)))
			) {
				throw new HttpError(403, "forbidden", "局域网管理接口仅限本机访问");
			}
			await handleLanRoute({
				req,
				res,
				pathname: url.pathname,
				method,
				maxJsonBodyBytes: options.maxJsonBodyBytes,
				viaLanListener: options.viaLanListener,
				lan: options.lanAccess,
			});
			return;
		}
		await handleApiRequest(req, res, url, method, {
			store: options.store,
			maxJsonBodyBytes: options.maxJsonBodyBytes,
			runtime: options.runtime,
			scopeManager: options.scopeManager,
			assistantRuntime: options.assistantRuntime,
			assistantRuns: options.assistantRuns,
			assistantCompactions: options.assistantCompactions,
			worldsmithRuns: options.worldsmithRuns,
			docsIndex: options.docsIndex,
			assistantSearch: options.assistantSearch,
			turns: options.turns,
			runs: options.runs,
			scheduler: options.scheduler,
			backgroundWorkers: options.backgroundWorkers,
			routeExtensions: options.routeExtensions,
			channelsPath: options.channelsPath,
			channelsEnv: options.channelsEnv,
			envFile: options.envFile,
			...(options.fetch === undefined ? {} : { fetch: options.fetch }),
			imagesMediaDir: options.imagesMediaDir,
			...(options.mediaDir === undefined ? {} : { mediaDir: options.mediaDir }),
			...(options.listNodeImagesForNodes === undefined
				? {}
				: { listNodeImagesForNodes: options.listNodeImagesForNodes }),
			...(options.onVisualStageStoryReady === undefined
				? {}
				: { onVisualStageStoryReady: options.onVisualStageStoryReady }),
			sandboxAssets: options.sandboxAssets,
			maintenanceState: options.maintenanceState,
			createChannel: options.createChannel,
			extensions: options.extensions,
			log: options.log,
			heartbeatMs: options.heartbeatMs,
			now: options.now,
		});
		return;
	}
	if (method !== "GET" && method !== "HEAD") {
		throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
	const file = await resolveStaticFile(options.webRoot, url.pathname);
	if (file === null) {
		throw new HttpError(404, "not_found", "没有找到文件");
	}
	await serveStaticFile(res, file, method === "HEAD");
}

function parseRequestUrl(
	req: http.IncomingMessage,
	log: (line: string) => void,
): URL {
	try {
		return new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
	} catch {
		log(`无效的请求路径：${req.method ?? "?"}`);
		throw new HttpError(400, "bad_request", "请求路径不合法");
	}
}

function requireMethod(method: string, allowed: readonly string[]): void {
	if (!allowed.includes(method)) {
		throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
}

function hasSession(
	req: http.IncomingMessage,
	sessions: SessionStore,
	lanAccess: LanAccessController,
): boolean {
	const token = readSessionToken(req.headers.cookie);
	return (
		token !== null && (sessions.has(token) || lanAccess.hasLanSession(token))
	);
}

function normalizeShutdownToken(raw: string | null | undefined): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed.length >= MIN_SHUTDOWN_TOKEN_LENGTH ? trimmed : null;
}

function hasLocalShutdownAuth(
	req: http.IncomingMessage,
	options: Pick<
		HandlerOptions,
		"shutdownToken" | "viaLanListener" | "trustProxy"
	>,
): boolean {
	if (options.shutdownToken === null) return false;
	if (!isLocalManagementClient(req, options.viaLanListener)) return false;
	if (options.trustProxy && req.headers["x-forwarded-for"] !== undefined) {
		return false;
	}
	if (
		req.headers.origin !== undefined ||
		req.headers["sec-fetch-site"] !== undefined
	) {
		return false;
	}
	const raw = req.headers[SHUTDOWN_TOKEN_HEADER];
	const provided = Array.isArray(raw) ? raw[0] : raw;
	if (typeof provided !== "string" || provided.length === 0) return false;
	return verifyPassword(provided, options.shutdownToken);
}

function listen(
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

function resolveChannelsLoader(
	options: ServerChannelsOptions,
	env: Readonly<Record<string, string | undefined>>,
): () => Promise<LlmChannelsConfig> {
	if (options.load !== undefined) return options.load;
	const path = options.path;
	if (path === undefined) {
		throw new Error("channels 需要 path 或 load");
	}
	return () => loadChannelsConfig(path, env);
}

function formatHost(host: string): string {
	return host.includes(":") ? `[${host}]` : host;
}

function isHttpErrorLike(error: unknown): error is {
	readonly status: number;
	readonly code: ApiErrorCode;
	readonly message: string;
	readonly details?: unknown;
} {
	if (error instanceof HttpError) return true;
	return (
		error instanceof Error &&
		error.name === "HttpError" &&
		typeof (error as { status?: unknown }).status === "number" &&
		typeof (error as { code?: unknown }).code === "string"
	);
}
