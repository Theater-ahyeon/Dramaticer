import { randomBytes } from "node:crypto";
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
	StoryStore,
	createLlmChannel,
} from "@dramaticer/core";
import type { SandboxVendorAssetUrls } from "@dramaticer/protocol";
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
	assertBindAllowed,
	createLoginRateLimiter,
	createSessionStore,
	resolveSessionsFilePath,
} from "./auth.js";
import { BackgroundScheduler } from "./background.js";
import { repoRoot } from "./config.js";
import { ServerEventHub } from "./event-hub.js";
import { LanAccessController } from "./lan-access.js";
import { createMaintenanceState } from "./routes-backup.js";
import { requireStory } from "./routes-common.js";
import { dispatchStoryCardExportRoute } from "./routes-export.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import { CARD_IMPORT_MAX_BODY_BYTES, toStoryView } from "./routes-stories.js";
import { WorldsmithRunCoordinator } from "./routes-worldsmith.js";
import type {
	BackgroundWorkerControl,
	ServerRouteExtension,
} from "./routes.js";
import { StoryRuntimeManager } from "./runtime.js";
import {
	type SandboxAssetsContext,
	ensureVendorSandboxAssets,
} from "./sandbox-assets.js";
import {
	MAX_JSON_BODY_BYTES,
	type RunningServer,
	type StartServerOptions,
	closeServerResources,
	formatHost,
	listenServer,
	loadInitialChannelsState,
	prepareCardImportSession,
	reconcileStartupEmbeddingDrift,
	recoverCoreInterruptedState,
} from "./server-bootstrap.js";
import {
	createRequestHandler,
	normalizeShutdownToken,
} from "./server-request.js";
import { SSE_HEARTBEAT_MS } from "./sse.js";
import { TurnCoordinator, TurnRunRegistry } from "./turns.js";

export {
	MAX_JSON_BODY_BYTES,
	type RunningServer,
	type ServerChannelsOptions,
	type ServerImagesOptions,
	type StartServerOptions,
} from "./server-bootstrap.js";
export {
	SERVER_SHUTDOWN_TOKEN_ENV,
	SHUTDOWN_TOKEN_HEADER,
} from "./server-request.js";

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
	const docsRoot = options.docsRoot ?? path.join(repoRoot, "docs");
	let docsIndexPromise: Promise<AssistantDocsIndex> | null = null;
	const loadDocsIndex = (): Promise<AssistantDocsIndex> => {
		if (docsIndexPromise === null) {
			docsIndexPromise = AssistantDocsIndex.load(docsRoot).catch((error) => {
				docsIndexPromise = null;
				throw error;
			});
		}
		return docsIndexPromise;
	};
	const assistantSearch = options.assistantSearch ?? null;
	const channels = options.channels ?? null;
	const images = options.images ?? null;
	// 设置页保存的密钥要立即生效，所以环境变量用一份可写的表；测试传入的表复制一份再改。
	const channelsEnv: Record<string, string | undefined> =
		channels?.env === undefined ? process.env : { ...channels.env };
	const imagesEnv = images?.env ?? channelsEnv;
	const imagesMediaDir =
		images?.mediaDir ??
		options.mediaDir ??
		path.join(path.dirname(options.dbPath), "images");
	const sandboxAssetsDir = options.mediaDir ?? imagesMediaDir;
	const bootNonce = randomBytes(16).toString("hex");
	const [imagesConfig, { loadConfig, initialConfig }, vendorUrls] =
		await Promise.all([
			images === null
				? Promise.resolve(emptyImagesConfig())
				: loadImagesConfig(images.path, imagesEnv),
			loadInitialChannelsState(channels, channelsEnv, log),
			ensureVendorSandboxAssets(
				sandboxAssetsDir,
				bootNonce,
				readStVendorAssets(),
			),
			AssistantDocsIndex.validateRoot(docsRoot),
		]);
	const baseExtensions = withCanonHostExtensions(
		options.extensions ?? createStCompatHostExtensions(),
	);
	const extensions = withVisualStageHostExtensions(baseExtensions, {
		imagesConfig,
		mediaDir: imagesMediaDir,
	});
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
	recoverCoreInterruptedState(store);
	visualStageStore(store.extensionDb).requeueRunningNodeImages();
	// 原著抽取不自动续跑：上次进程留下的 running 退回 paused，等玩家点继续；全书汇编标为失败。
	const canonDb = canonStore(store);
	canonDb.markInterruptedCanonExtractions();
	canonDb.markInterruptedCanonCompilations();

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
	const eventHub = new ServerEventHub({
		heartbeatMs: options.heartbeatMs ?? SSE_HEARTBEAT_MS,
		...(options.now === undefined ? {} : { now: options.now }),
	});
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
					isStoryBusy: (storyId) => turns.isActive(storyId),
					eventHub,
					log,
					...(options.now === undefined ? {} : { now: options.now }),
				});
	reconcileStartupEmbeddingDrift(
		store,
		initialConfig?.embeddings.get("default")?.model,
		scheduler,
		log,
	);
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
		prepareCardImport(body, storyId) {
			return prepareCardImportSession({
				store,
				extensions,
				imagesMediaDir,
				body,
				storyId,
			});
		},
		toStoryView(storyId) {
			return toStoryView(requireStory(store, storyId), store);
		},
	};
	const activeServerPort: { value?: number } = {};
	const routeExtensions: readonly ServerRouteExtension[] = [
		{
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
		},
		{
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
		},
		{
			id: "compat.card-export",
			handle: ({ res, url, method, parts }) =>
				dispatchStoryCardExportRoute(res, url, method, parts, {
					store,
					imagesMediaDir,
					extensions,
				}),
		},
	];
	const backgroundWorkers: readonly BackgroundWorkerControl[] =
		canonWorker === null ? [] : [canonWorker];
	const sessionsFilePath = store.isFileBacked()
		? resolveSessionsFilePath(options.dbPath)
		: null;
	const sessions = createSessionStore({
		filePath: sessionsFilePath,
		ttlMs: sessionTtlMs,
		now: options.now,
		log,
	});
	const loginRateLimiter = createLoginRateLimiter({ now: options.now });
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
		loadDocsIndex,
		assistantSearch,
		extensions,
		turns,
		runs,
		eventHub,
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
		sessionTtlMs,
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
		await listenServer(server, options.port, options.host);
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
		await closeServerResources({
			loginRateLimiter,
			lanAccess,
			turns,
			assistantRuns,
			worldsmithRuns,
			backgroundWorkers,
			scheduler,
			eventHub,
			scopeManager,
			server,
			store,
		});
	};
	closeSelf = close;
	return { origin, bootNonce, store, close };
}
