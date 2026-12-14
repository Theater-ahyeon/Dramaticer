import type http from "node:http";
import {
	type AssistantDocsIndex,
	type AssistantSearchClient,
	type HostExtensions,
	type LlmChannel,
	type LlmChannelConfig,
	type StoryStore,
	getCoreVersion,
	isCasConflictError,
	isJsonObject,
	isReplayConflictError,
} from "@dramaticer/core";
import type {
	ActiveTasksView,
	ApiErrorCode,
	ApiErrorResponse,
	HealthView,
	NodeImage,
} from "@dramaticer/protocol";
import type { AssistantRuntimeManager } from "./assistant-runtime.js";
import type {
	AssistantCompactionCoordinator,
	AssistantRunCoordinator,
} from "./assistant.js";
import {
	type LoginRateLimiter,
	type SessionStore,
	buildClearSessionCookie,
	buildSessionCookie,
	isAllowedOrigin,
	isSecureRequest,
	isUnsafeMethod,
	readSessionToken,
	resolveClientIp,
	verifyPassword,
} from "./auth.js";
import type { BackgroundScheduler } from "./background.js";
import type { ServerEventHub } from "./event-hub.js";
import {
	HttpError,
	flushPendingResponse,
	readJsonBody,
	sendEmpty,
	sendError,
	sendJson,
} from "./http.js";
import {
	type LanAccessController,
	handleLanRoute,
	isLocalManagementClient,
	isLoopbackSocketAddress,
} from "./lan-access.js";
import type { MaintenanceState } from "./routes-backup.js";
import { requireMethod } from "./routes-common.js";
import type { WorldsmithRunCoordinator } from "./routes-worldsmith.js";
import {
	type BackgroundWorkerControl,
	type ServerRouteExtension,
	handleApiRequest,
} from "./routes.js";
import type { StoryRuntimeManager } from "./runtime.js";
import {
	type SandboxAssetsContext,
	handleSandboxAssetRequest,
} from "./sandbox-assets.js";
import { resolveStaticFile, serveStaticFile } from "./static-files.js";
import type { TurnCoordinator, TurnRunRegistry } from "./turns.js";
import type { V1Runtime } from "./v1/runtime.js";

/** 桌面宿主进程注入的回环优雅停服令牌环境变量名；未设置时不开放停服接口。 */
export const SERVER_SHUTDOWN_TOKEN_ENV = "DRAMATICER_SHUTDOWN_TOKEN";
/** 回环优雅停服请求头名。 */
export const SHUTDOWN_TOKEN_HEADER = "x-dramaticer-shutdown-token";
const MIN_SHUTDOWN_TOKEN_LENGTH = 16;

export interface HandlerOptions {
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
	readonly loadDocsIndex: () => Promise<AssistantDocsIndex>;
	readonly assistantSearch: AssistantSearchClient | null;
	readonly extensions: HostExtensions<StoryStore>;
	readonly turns: TurnCoordinator;
	readonly runs: TurnRunRegistry;
	readonly eventHub?: ServerEventHub | null;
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
	/** 显式注入的 v1 运行时；缺省时按数据目录懒创建。 */
	readonly v1Runtime?: V1Runtime;
}

export function normalizeShutdownToken(
	raw: string | null | undefined,
): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed.length >= MIN_SHUTDOWN_TOKEN_LENGTH ? trimmed : null;
}

export function createRequestHandler(
	options: HandlerOptions,
): http.RequestListener {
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
		handleShutdownRequest(req, res, method, options);
		return;
	}
	if (url.pathname === "/api/system/active-tasks") {
		handleActiveTasksRequest(req, res, method, options);
		return;
	}
	if (url.pathname === "/api/login") {
		await handleLoginRequest(req, res, method, options);
		return;
	}
	if (url.pathname === "/api/logout") {
		handleLogoutRequest(req, res, method, options);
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
			sessionTtlMs: options.sessionTtlMs,
			trustProxy: options.trustProxy,
		});
		return;
	}
	if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
		await handleAuthenticatedApiRequest(req, res, url, method, options);
		return;
	}
	if (method !== "GET" && method !== "HEAD") {
		throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
	const file = await resolveStaticFile(options.webRoot, url.pathname);
	if (file === null) {
		throw new HttpError(404, "not_found", "没有找到文件");
	}
	await serveStaticFile(res, file, method === "HEAD", req);
}

function handleActiveTasksRequest(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	method: string,
	options: HandlerOptions,
): void {
	if (options.shutdownToken === null) {
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	requireMethod(method, ["GET"]);
	if (!hasLocalShutdownAuth(req, options)) {
		throw new HttpError(403, "forbidden", "活跃任务查询接口仅限本机宿主调用");
	}
	const view: ActiveTasksView = {
		activeTurnCount: options.turns.activeCount(),
		activeAssistantCount: options.assistantRuns.activeCount(),
		activeWorldsmithCount: options.worldsmithRuns.activeCount(),
	};
	sendJson(res, 200, view);
}

function handleShutdownRequest(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	method: string,
	options: HandlerOptions,
): void {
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
}

async function handleLoginRequest(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	method: string,
	options: HandlerOptions,
): Promise<void> {
	requireMethod(method, ["POST"]);
	if (options.password === null) {
		throw new HttpError(400, "bad_request", "服务没有设置访问密码");
	}
	const clientIp = resolveClientIp(req, options.trustProxy);
	const limit = await options.loginRateLimiter.check(clientIp);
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
		await options.loginRateLimiter.recordFailure(clientIp);
		throw new HttpError(401, "unauthorized", "密码错误");
	}
	await options.loginRateLimiter.reset(clientIp);
	const rawUserAgent = req.headers["user-agent"];
	const userAgent =
		typeof rawUserAgent === "string"
			? rawUserAgent
			: Array.isArray(rawUserAgent)
				? rawUserAgent[0]
				: undefined;
	const token = options.sessions.create({ ip: clientIp, userAgent });
	sendEmpty(res, 204, {
		"Set-Cookie": buildSessionCookie(token, {
			secure: isSecureRequest(req, options.trustProxy),
			maxAgeSeconds: Math.floor(options.sessionTtlMs / 1000),
		}),
	});
}

function handleLogoutRequest(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	method: string,
	options: HandlerOptions,
): void {
	requireMethod(method, ["POST"]);
	const token = readSessionToken(req.headers.cookie);
	if (token !== null) {
		options.sessions.revoke(token);
		options.lanAccess.revokeLanSession(token);
	}
	sendEmpty(res, 204, {
		"Set-Cookie": buildClearSessionCookie({
			secure: isSecureRequest(req, options.trustProxy),
		}),
	});
}

async function handleAuthenticatedApiRequest(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	url: URL,
	method: string,
	options: HandlerOptions,
): Promise<void> {
	const isV1Api =
		url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/");
	const needsSession =
		!isV1Api && (options.password !== null || options.viaLanListener);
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
			sessionTtlMs: options.sessionTtlMs,
			trustProxy: options.trustProxy,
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
		loadDocsIndex: options.loadDocsIndex,
		assistantSearch: options.assistantSearch,
		turns: options.turns,
		runs: options.runs,
		...(options.eventHub === undefined ? {} : { eventHub: options.eventHub }),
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
		...(options.v1Runtime === undefined
			? {}
			: { v1Runtime: options.v1Runtime }),
	});
	await flushPendingResponse(res);
	if (isUnsafeMethod(method) && res.statusCode < 400) {
		const storyCanonMatch = /^\/api\/stories\/([^/]+)\/canon(?:\/|$)/.exec(
			url.pathname,
		);
		if (
			storyCanonMatch !== null ||
			url.pathname === "/api/canon" ||
			url.pathname.startsWith("/api/canon/")
		) {
			const storyId =
				storyCanonMatch !== null && storyCanonMatch[1] !== undefined
					? decodeURIComponent(storyCanonMatch[1])
					: null;
			options.eventHub?.publish("canon.updated", {
				...(storyId === null ? {} : { storyId }),
				detail: { method, path: url.pathname },
			});
		}
	}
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

function hasSession(
	req: http.IncomingMessage,
	sessions: SessionStore,
	lanAccess: LanAccessController,
): boolean {
	const token = readSessionToken(req.headers.cookie);
	if (token === null) return false;
	if (sessions.has(token)) {
		sessions.touch(token);
		return true;
	}
	if (lanAccess.hasLanSession(token)) {
		lanAccess.touchLanSession(token);
		return true;
	}
	return false;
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
