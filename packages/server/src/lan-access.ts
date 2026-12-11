import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type http from "node:http";
import path from "node:path";
import { isJsonObject } from "@dramaticer/core";
import type {
	ApiOkResult,
	AuthMethodsView,
	LanAccessMode,
	LanAccessStatus,
	LanPairingTokenView,
	LanRevokeSessionsResult,
} from "@dramaticer/protocol";
import {
	DEFAULT_SESSION_TTL_MS,
	type LoginRateLimiter,
	type ProxyAwareRequest,
	type SessionStore,
	buildSessionCookie,
	createLoginRateLimiter,
	createSessionStore,
	isLoopbackHost,
	isSecureRequest,
	resolveClientIp,
	resolveSessionsFilePath,
} from "./auth.js";
import { HttpError, readJsonBody, sendEmpty, sendJson } from "./http.js";
import {
	bindLanServer,
	buildLanUrls,
	closeLanServer,
	discoverLanIpv4s,
	isVirtualNetworkInterface,
	rankLanIpv4Interfaces,
} from "./lan-network.js";

export { discoverLanIpv4s, isVirtualNetworkInterface, rankLanIpv4Interfaces };

export const DEFAULT_LAN_PORT = 8787;
export const LAN_SESSIONS_FILE_NAME = "lan-sessions.json";
export const LAN_CONFIG_KV_KEY = "lan.config";

const DEFAULT_TOKEN_TTL_SECONDS = 300;
const MIN_TOKEN_TTL_SECONDS = 60;
const MAX_TOKEN_TTL_SECONDS = 900;
const PAIR_RATE_WINDOW_MS = 5 * 60 * 1000;
const PAIR_MAX_FAILURES = 5;
const PAIRING_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export interface LanAccessConfig {
	readonly enabled: boolean;
	readonly preferredPort: number;
}

export function resolveLanSessionsFilePath(dbPath: string): string | null {
	const sessionsPath = resolveSessionsFilePath(dbPath);
	if (sessionsPath === null) return null;
	return path.join(path.dirname(sessionsPath), LAN_SESSIONS_FILE_NAME);
}

export function buildAndroidPairDeepLink(
	baseUrl: string,
	token: string,
): string {
	return `dramaticer://pair?url=${encodeURIComponent(baseUrl)}&pair=${encodeURIComponent(token)}`;
}

interface ActivePairingToken {
	readonly digest: Buffer;
	readonly expiresAtMs: number;
}

export interface LanAccessOptions {
	readonly mainHost: string;
	readonly getMainPort: () => number | null;
	readonly passwordEnabled: boolean;
	readonly sessionTtlMs?: number;
	readonly sessionsFilePath?: string | null;
	readonly trustProxy?: boolean;
	readonly getLanConfig?: () => LanAccessConfig | null;
	readonly saveLanConfig?: (config: LanAccessConfig) => void;
	readonly createLanRequestListener: () => http.RequestListener;
	readonly now?: () => number;
	readonly listLanAddresses?: () => readonly string[];
	readonly log: (line: string) => void;
}

export class LanAccessController {
	readonly #mainHost: string;
	readonly #getMainPort: () => number | null;
	readonly #passwordEnabled: boolean;
	readonly #trustProxy: boolean;
	readonly #getLanConfig: (() => LanAccessConfig | null) | undefined;
	readonly #saveLanConfig: ((config: LanAccessConfig) => void) | undefined;
	readonly #createLanRequestListener: () => http.RequestListener;
	readonly #now: () => number;
	readonly #listLanAddresses: () => readonly string[];
	readonly #log: (line: string) => void;
	readonly #lanSessions: SessionStore;
	readonly #pairRateLimiter: LoginRateLimiter;
	#lanServer: http.Server | null = null;
	#lanPort: number | null = null;
	#preferredPort: number;
	#activeToken: ActivePairingToken | null = null;

	constructor(options: LanAccessOptions) {
		this.#mainHost = options.mainHost;
		this.#getMainPort = options.getMainPort;
		this.#passwordEnabled = options.passwordEnabled;
		this.#trustProxy = options.trustProxy ?? false;
		this.#getLanConfig = options.getLanConfig;
		this.#saveLanConfig = options.saveLanConfig;
		this.#createLanRequestListener = options.createLanRequestListener;
		this.#now = options.now ?? (() => Date.now());
		this.#listLanAddresses = options.listLanAddresses ?? discoverLanIpv4s;
		this.#log = options.log;
		this.#preferredPort = normalizePreferredPort(
			options.getLanConfig?.()?.preferredPort,
		);
		this.#lanSessions = createSessionStore({
			filePath: options.sessionsFilePath ?? null,
			ttlMs: options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS,
			now: this.#now,
			log: this.#log,
		});
		this.#pairRateLimiter = createLoginRateLimiter({
			windowMs: PAIR_RATE_WINDOW_MS,
			maxFailures: PAIR_MAX_FAILURES,
			now: this.#now,
		});
	}

	get trustProxy(): boolean {
		return this.#trustProxy;
	}

	get preferredPort(): number {
		return this.#preferredPort;
	}

	get mode(): LanAccessMode {
		if (!isLoopbackHost(this.#mainHost)) return "cli_host";
		return this.#lanServer !== null ? "dynamic" : "disabled";
	}

	get enabled(): boolean {
		return this.mode !== "disabled";
	}

	get port(): number | null {
		if (this.mode === "cli_host") return this.#getMainPort();
		return this.#lanPort;
	}

	hasLanSession(token: string): boolean {
		return this.#lanSessions.has(token);
	}

	authMethods(): AuthMethodsView {
		return {
			password: this.#passwordEnabled,
			pairing: this.enabled,
		};
	}

	status(canManage: boolean): LanAccessStatus {
		this.#pruneExpiredToken();
		const activePort = this.port;
		const urls =
			this.enabled && activePort !== null
				? buildLanUrls(this.#listLanAddresses(), activePort)
				: [];
		return {
			enabled: this.enabled,
			mode: this.mode,
			canManage,
			port: activePort,
			urls,
			activeTokenExpiresAt:
				this.#activeToken === null
					? null
					: new Date(this.#activeToken.expiresAtMs).toISOString(),
			activeSessions: this.#lanSessions.size(),
			passwordEnabled: this.#passwordEnabled,
		};
	}

	async enable(requestedPort?: number): Promise<LanAccessStatus> {
		if (this.mode === "cli_host") {
			return this.status(true);
		}
		if (this.#lanServer !== null) {
			return this.status(true);
		}
		if (
			requestedPort !== undefined &&
			(!Number.isInteger(requestedPort) ||
				requestedPort < 0 ||
				requestedPort > 65535)
		) {
			throw new HttpError(
				400,
				"bad_request",
				"局域网端口必须是 0 到 65535 的整数",
				{ path: "port" },
			);
		}
		const persistedPreferred = normalizePreferredPort(
			this.#getLanConfig?.()?.preferredPort ?? this.#preferredPort,
		);
		const targetPort = requestedPort ?? persistedPreferred;
		const { server, boundPort } = await bindLanServer({
			createListener: this.#createLanRequestListener,
			targetPort,
			fallbackOnConflict: requestedPort === undefined,
			mainPort: this.#getMainPort(),
			log: this.#log,
		});
		this.#lanServer = server;
		this.#lanPort = boundPort;
		this.#preferredPort =
			requestedPort === 0
				? boundPort
				: requestedPort !== undefined
					? requestedPort
					: persistedPreferred;
		this.#persistConfig({
			enabled: true,
			preferredPort: this.#preferredPort,
		});
		this.#log(`局域网访问已开启：0.0.0.0:${boundPort}（需单次配对码登录）`);
		return this.status(true);
	}

	async restoreIfEnabled(): Promise<LanAccessStatus | null> {
		if (this.mode === "cli_host") return null;
		if (this.#lanServer !== null) return this.status(true);
		const saved = this.#getLanConfig?.() ?? null;
		if (saved === null || !saved.enabled) return null;
		const preferred = normalizePreferredPort(saved.preferredPort);
		const { server, boundPort } = await bindLanServer({
			createListener: this.#createLanRequestListener,
			targetPort: preferred,
			fallbackOnConflict: true,
			mainPort: this.#getMainPort(),
			log: this.#log,
		});
		this.#lanServer = server;
		this.#lanPort = boundPort;
		this.#preferredPort = preferred;
		this.#log(
			`局域网访问已自动恢复：0.0.0.0:${boundPort}（保留已配对设备会话）`,
		);
		return this.status(true);
	}

	async disable(): Promise<LanAccessStatus> {
		if (this.mode === "cli_host") {
			throw new HttpError(
				400,
				"bad_request",
				"当前由启动参数 --host 绑定了非回环地址，请在启动配置中关闭局域网监听",
			);
		}
		this.#activeToken = null;
		this.#lanSessions.revokeAll();
		this.#pairRateLimiter.clear();
		const server = this.#lanServer;
		this.#lanServer = null;
		this.#lanPort = null;
		this.#persistConfig({
			enabled: false,
			preferredPort: this.#preferredPort,
		});
		if (server !== null) {
			await closeLanServer(server);
			this.#log("局域网访问已关闭，所有局域网设备会话已断开");
		}
		return this.status(true);
	}

	createPairingToken(ttlSeconds?: number): LanPairingTokenView {
		if (!this.enabled) {
			throw new HttpError(400, "bad_request", "请先开启局域网访问再生成配对码");
		}
		const ttl = ttlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS;
		if (
			!Number.isInteger(ttl) ||
			ttl < MIN_TOKEN_TTL_SECONDS ||
			ttl > MAX_TOKEN_TTL_SECONDS
		) {
			throw new HttpError(
				400,
				"bad_request",
				`配对码有效期必须在 ${MIN_TOKEN_TTL_SECONDS} 到 ${MAX_TOKEN_TTL_SECONDS} 秒之间`,
				{ path: "ttlSeconds" },
			);
		}
		const token = generateReadableToken();
		const normalized = normalizePairingToken(token);
		const expiresAtMs = this.#now() + ttl * 1000;
		this.#activeToken = {
			digest: sha256(normalized),
			expiresAtMs,
		};
		const activePort = this.port;
		const urls =
			activePort !== null
				? buildLanUrls(this.#listLanAddresses(), activePort)
				: [];
		const pairUrls = urls.map(
			(base) => `${base}/login?pair=${encodeURIComponent(token)}`,
		);
		return {
			token,
			expiresAt: new Date(expiresAtMs).toISOString(),
			ttlSeconds: ttl,
			pairUrl: pairUrls[0] ?? null,
			pairUrls,
		};
	}

	clearPairingToken(): void {
		this.#activeToken = null;
	}

	revokeSessions(): LanRevokeSessionsResult {
		return { revoked: this.#lanSessions.revokeAll() };
	}

	pair(
		providedToken: string,
		clientIpOrReq: string | ProxyAwareRequest,
	): string {
		if (!this.enabled) {
			throw new HttpError(403, "forbidden", "当前未开启局域网访问");
		}
		const clientIp =
			typeof clientIpOrReq === "string"
				? clientIpOrReq
				: resolveClientIp(clientIpOrReq, this.#trustProxy);
		if (!this.#pairRateLimiter.check(clientIp).allowed) {
			throw new HttpError(
				429,
				"too_many_requests",
				"配对码尝试次数过多，请稍后再试",
			);
		}
		this.#pruneExpiredToken();
		const normalized = normalizePairingToken(providedToken);
		if (normalized.length === 0 || this.#activeToken === null) {
			this.#pairRateLimiter.recordFailure(clientIp);
			throw new HttpError(401, "unauthorized", "配对码无效或已过期");
		}
		const providedDigest = sha256(normalized);
		if (!timingSafeEqual(providedDigest, this.#activeToken.digest)) {
			this.#pairRateLimiter.recordFailure(clientIp);
			throw new HttpError(401, "unauthorized", "配对码无效或已过期");
		}
		// 单次消费：成功后立即销毁配对码并清零该 IP 失败计数
		this.#activeToken = null;
		this.#pairRateLimiter.reset(clientIp);
		return this.#lanSessions.create();
	}

	async close(): Promise<void> {
		this.#activeToken = null;
		// 停机关闭时不清空已持久化的局域网会话，确保服务重启后已配对设备免重扫码续玩
		this.#pairRateLimiter.clear();
		const server = this.#lanServer;
		this.#lanServer = null;
		this.#lanPort = null;
		if (server !== null) {
			await closeLanServer(server);
		}
	}

	#persistConfig(config: LanAccessConfig): void {
		try {
			this.#saveLanConfig?.(config);
		} catch (error) {
			this.#log(
				`保存局域网配置失败：${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	#pruneExpiredToken(): void {
		if (
			this.#activeToken !== null &&
			this.#now() >= this.#activeToken.expiresAtMs
		) {
			this.#activeToken = null;
		}
	}
}

export function isLoopbackSocketAddress(
	remoteAddress: string | undefined,
): boolean {
	if (remoteAddress === undefined) return false;
	const normalized = remoteAddress.trim().toLowerCase();
	if (normalized === "::1" || normalized === "127.0.0.1") return true;
	if (normalized.startsWith("::ffff:")) {
		return isLoopbackHost(normalized.slice("::ffff:".length));
	}
	return isLoopbackHost(normalized);
}

export function isLocalManagementClient(
	req: http.IncomingMessage,
	viaLanListener: boolean,
): boolean {
	if (viaLanListener) return false;
	return isLoopbackSocketAddress(req.socket.remoteAddress);
}

export async function handleLanRoute(params: {
	readonly req: http.IncomingMessage;
	readonly res: http.ServerResponse;
	readonly pathname: string;
	readonly method: string;
	readonly maxJsonBodyBytes: number;
	readonly viaLanListener: boolean;
	readonly lan: LanAccessController;
	readonly sessionTtlMs?: number;
	readonly trustProxy?: boolean;
}): Promise<boolean> {
	const {
		req,
		res,
		pathname,
		method,
		maxJsonBodyBytes,
		viaLanListener,
		lan,
		sessionTtlMs = DEFAULT_SESSION_TTL_MS,
		trustProxy,
	} = params;
	const effectiveTrustProxy = trustProxy ?? lan.trustProxy;

	if (pathname === "/api/auth/methods") {
		if (method !== "GET") {
			throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
		}
		const view: AuthMethodsView = lan.authMethods();
		sendJson(res, 200, view);
		return true;
	}

	if (pathname === "/api/lan/pair") {
		if (method !== "POST") {
			throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
		}
		const body = await readJsonBody(req, maxJsonBodyBytes);
		if (
			!isJsonObject(body) ||
			typeof body.token !== "string" ||
			body.token.trim().length === 0
		) {
			throw new HttpError(400, "bad_request", "请求体缺少字符串字段 token", {
				path: "token",
			});
		}
		const clientIp = resolveClientIp(req, effectiveTrustProxy);
		const sessionToken = lan.pair(body.token, clientIp);
		sendEmpty(res, 204, {
			"Set-Cookie": buildSessionCookie(sessionToken, {
				secure: isSecureRequest(req, effectiveTrustProxy),
				maxAgeSeconds: Math.floor(sessionTtlMs / 1000),
			}),
		});
		return true;
	}

	if (!pathname.startsWith("/api/lan/")) {
		return false;
	}

	// 以下管理端点一律严格限定仅回环本机可调用（局域网设备 403）
	const canManage = isLocalManagementClient(req, viaLanListener);
	if (pathname === "/api/lan/status" && method === "GET") {
		if (!canManage) {
			throw new HttpError(403, "forbidden", "局域网管理接口仅限本机访问");
		}
		const view: LanAccessStatus = lan.status(true);
		sendJson(res, 200, view);
		return true;
	}

	if (!canManage) {
		throw new HttpError(403, "forbidden", "局域网管理接口仅限本机访问");
	}

	if (pathname === "/api/lan/enable" && method === "POST") {
		const body = await readOptionalJsonBody(req, maxJsonBodyBytes);
		const requestedPort =
			isJsonObject(body) && body.port !== undefined
				? Number(body.port)
				: undefined;
		const view: LanAccessStatus = await lan.enable(requestedPort);
		sendJson(res, 200, view);
		return true;
	}

	if (pathname === "/api/lan/disable" && method === "POST") {
		const view: LanAccessStatus = await lan.disable();
		sendJson(res, 200, view);
		return true;
	}

	if (pathname === "/api/lan/pairing-token" && method === "POST") {
		const body = await readOptionalJsonBody(req, maxJsonBodyBytes);
		const ttlSeconds =
			isJsonObject(body) && body.ttlSeconds !== undefined
				? Number(body.ttlSeconds)
				: undefined;
		const view: LanPairingTokenView = lan.createPairingToken(ttlSeconds);
		sendJson(res, 201, view);
		return true;
	}

	if (pathname === "/api/lan/pairing-token" && method === "DELETE") {
		lan.clearPairingToken();
		const ok: ApiOkResult = { ok: true };
		sendJson(res, 200, ok);
		return true;
	}

	if (pathname === "/api/lan/revoke-sessions" && method === "POST") {
		const result: LanRevokeSessionsResult = lan.revokeSessions();
		sendJson(res, 200, result);
		return true;
	}

	throw new HttpError(404, "not_found", "没有找到局域网管理接口");
}

async function readOptionalJsonBody(
	req: http.IncomingMessage,
	maxBytes: number,
): Promise<unknown> {
	const contentLength = req.headers["content-length"];
	if (contentLength === "0") return {};
	try {
		return await readJsonBody(req, maxBytes);
	} catch (error) {
		if (
			error instanceof HttpError &&
			error.code === "bad_request" &&
			error.message.includes("JSON")
		) {
			return {};
		}
		throw error;
	}
}

function generateReadableToken(): string {
	// 16 字符 × 5 bit = 80 bit 熵，排除易混淆字符 0/O/1/I
	const bytes = randomBytes(16);
	let chars = "";
	for (let i = 0; i < 16; i += 1) {
		const byte = bytes[i] ?? 0;
		chars += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];
	}
	return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

export function normalizePairingToken(raw: string): string {
	return raw.replace(/[\s-]+/g, "").toUpperCase();
}

function sha256(value: string): Buffer {
	return createHash("sha256").update(value, "utf8").digest();
}

function normalizePreferredPort(raw: unknown): number {
	if (
		typeof raw === "number" &&
		Number.isInteger(raw) &&
		raw >= 1 &&
		raw <= 65535
	) {
		return raw;
	}
	return DEFAULT_LAN_PORT;
}
