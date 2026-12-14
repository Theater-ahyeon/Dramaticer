import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";

export {
	DEFAULT_SESSION_TTL_MS,
	SESSIONS_FILE_NAME,
	type SessionStore,
	type SessionStoreOptions,
	createSessionStore,
	hashSessionToken,
	resolveSessionsFilePath,
} from "./session-store.js";

export const SESSION_COOKIE_NAME = "dramaticer_session";
export const SERVER_PASSWORD_ENV = "DRAMATICER_SERVER_PASSWORD";
export const TRUST_PROXY_ENV = "DRAMATICER_TRUST_PROXY";

/** 登录防暴力破解默认窗口：15 分钟。 */
export const DEFAULT_LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
/** 登录防暴力破解默认失败阈值：同一 IP 在窗口内连续失败 10 次触发冷却。 */
export const DEFAULT_LOGIN_MAX_FAILURES = 10;
const DEFAULT_MAX_TRACKED_KEYS = 4096;

export interface SessionCookieOptions {
	readonly secure?: boolean;
	readonly maxAgeSeconds?: number;
}

export interface AllowedOriginOptions {
	readonly trustProxy?: boolean;
	readonly forwardedHost?: string | string[] | undefined;
	readonly forwardedProto?: string | string[] | undefined;
}

export interface ProxyAwareRequest {
	readonly headers: IncomingHttpHeaders;
	readonly socket?: {
		readonly remoteAddress?: string;
		readonly encrypted?: boolean;
	};
}

export interface LoginRateLimiterOptions {
	readonly windowMs?: number;
	readonly maxFailures?: number;
	readonly maxTrackedKeys?: number;
	readonly now?: () => number;
}

export interface RateLimitCheckResult {
	readonly allowed: boolean;
	readonly retryAfterSeconds: number;
	readonly remainingAttempts: number;
}

export interface LoginRateLimiter {
	check(clientKey: string): Promise<RateLimitCheckResult>;
	recordFailure(clientKey: string): Promise<RateLimitCheckResult>;
	reset(clientKey: string): Promise<void>;
	clear(): Promise<void>;
}

export function createLoginRateLimiter(
	options: LoginRateLimiterOptions = {},
): LoginRateLimiter {
	const windowMs = normalizePositive(
		options.windowMs,
		DEFAULT_LOGIN_RATE_WINDOW_MS,
		"windowMs",
	);
	const maxFailures = normalizePositive(
		options.maxFailures,
		DEFAULT_LOGIN_MAX_FAILURES,
		"maxFailures",
	);
	const maxTrackedKeys = normalizePositive(
		options.maxTrackedKeys,
		DEFAULT_MAX_TRACKED_KEYS,
		"maxTrackedKeys",
	);
	const now = options.now ?? (() => Date.now());
	const failuresByKey = new Map<string, number[]>();

	const evictIfNeeded = (cutoff: number): void => {
		if (failuresByKey.size < maxTrackedKeys) return;
		for (const [key, timestamps] of failuresByKey) {
			const recent = timestamps.filter((ts) => ts > cutoff);
			if (recent.length === 0) {
				failuresByKey.delete(key);
			} else {
				failuresByKey.set(key, recent);
			}
		}
		if (failuresByKey.size >= maxTrackedKeys) {
			const oldestKey = failuresByKey.keys().next().value;
			if (oldestKey !== undefined) {
				failuresByKey.delete(oldestKey);
			}
		}
	};

	const evaluate = (
		recent: readonly number[],
		currentMs: number,
	): RateLimitCheckResult => {
		if (recent.length >= maxFailures) {
			const blockingTs =
				recent[recent.length - maxFailures] ?? recent[0] ?? currentMs;
			const retryAfterSeconds = Math.max(
				1,
				Math.ceil((blockingTs + windowMs - currentMs) / 1000),
			);
			return {
				allowed: false,
				retryAfterSeconds,
				remainingAttempts: 0,
			};
		}
		return {
			allowed: true,
			retryAfterSeconds: 0,
			remainingAttempts: maxFailures - recent.length,
		};
	};

	return {
		async check(clientKey: string): Promise<RateLimitCheckResult> {
			const currentMs = now();
			const cutoff = currentMs - windowMs;
			const existing = failuresByKey.get(clientKey);
			if (existing === undefined) {
				return {
					allowed: true,
					retryAfterSeconds: 0,
					remainingAttempts: maxFailures,
				};
			}
			const recent = existing.filter((ts) => ts > cutoff);
			if (recent.length === 0) {
				failuresByKey.delete(clientKey);
				return {
					allowed: true,
					retryAfterSeconds: 0,
					remainingAttempts: maxFailures,
				};
			}
			failuresByKey.set(clientKey, recent);
			return evaluate(recent, currentMs);
		},

		async recordFailure(clientKey: string): Promise<RateLimitCheckResult> {
			const currentMs = now();
			const cutoff = currentMs - windowMs;
			if (!failuresByKey.has(clientKey)) {
				evictIfNeeded(cutoff);
			}
			const existing = failuresByKey.get(clientKey) ?? [];
			const recent = existing.filter((ts) => ts > cutoff);
			recent.push(currentMs);
			failuresByKey.set(clientKey, recent);
			return evaluate(recent, currentMs);
		},

		async reset(clientKey: string): Promise<void> {
			failuresByKey.delete(clientKey);
		},

		async clear(): Promise<void> {
			failuresByKey.clear();
		},
	};
}

export function isLoopbackHost(host: string): boolean {
	const normalized = host.trim().toLowerCase();
	if (
		normalized === "localhost" ||
		normalized === "::1" ||
		normalized === "[::1]"
	) {
		return true;
	}
	return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized);
}

export function assertBindAllowed(host: string, password: string | null): void {
	if (!isLoopbackHost(host) && (password === null || password.length === 0)) {
		throw new Error(
			`绑定非回环地址 ${host} 时必须设置 ${SERVER_PASSWORD_ENV}，否则网络里的任何人都能读写这个库`,
		);
	}
}

/** 先取摘要再比较，长度不同时也不会从计时差异里推断密码。 */
export function verifyPassword(provided: string, expected: string): boolean {
	const left = createHash("sha256").update(provided, "utf8").digest();
	const right = createHash("sha256").update(expected, "utf8").digest();
	return timingSafeEqual(left, right);
}

export function readSessionToken(
	cookieHeader: string | undefined,
): string | null {
	if (cookieHeader === undefined) return null;
	for (const part of cookieHeader.split(";")) {
		const trimmed = part.trim();
		const separator = trimmed.indexOf("=");
		if (separator < 0) continue;
		if (trimmed.slice(0, separator) !== SESSION_COOKIE_NAME) continue;
		const value = trimmed.slice(separator + 1).trim();
		return value.length > 0 ? value : null;
	}
	return null;
}

export function buildSessionCookie(
	token: string,
	options: SessionCookieOptions = {},
): string {
	const parts = [
		`${SESSION_COOKIE_NAME}=${token}`,
		"HttpOnly",
		"SameSite=Lax",
		"Path=/",
	];
	if (
		options.maxAgeSeconds !== undefined &&
		Number.isFinite(options.maxAgeSeconds) &&
		options.maxAgeSeconds >= 0
	) {
		parts.push(`Max-Age=${Math.floor(options.maxAgeSeconds)}`);
	}
	if (options.secure) {
		parts.push("Secure");
	}
	return parts.join("; ");
}

export function buildClearSessionCookie(
	options: Pick<SessionCookieOptions, "secure"> = {},
): string {
	return buildSessionCookie("", {
		secure: options.secure,
		maxAgeSeconds: 0,
	});
}

/** 判断请求是否通过 HTTPS 到达；未开启 trustProxy 时严格忽略 X-Forwarded-Proto。 */
export function isSecureRequest(
	req: ProxyAwareRequest,
	trustProxy: boolean,
): boolean {
	if (req.socket?.encrypted === true) return true;
	if (!trustProxy) return false;
	const raw = readHeaderString(req.headers["x-forwarded-proto"]);
	if (raw === undefined) return false;
	const firstProto = raw.split(",")[0]?.trim().toLowerCase() ?? "";
	return firstProto === "https";
}

/**
 * 解析用于登录限流的客户端 IP。
 * 开启 trustProxy 时取 X-Forwarded-For 首跳合法 IP；关闭时严格忽略该头，防止伪造绕过。
 */
export function resolveClientIp(
	req: ProxyAwareRequest,
	trustProxy: boolean,
): string {
	if (trustProxy) {
		const rawForwardedFor = readHeaderString(req.headers["x-forwarded-for"]);
		if (rawForwardedFor !== undefined) {
			const firstHop = rawForwardedFor.split(",")[0]?.trim();
			const parsed = normalizeClientIp(firstHop);
			if (parsed !== null) {
				return parsed;
			}
		}
	}
	return normalizeClientIp(req.socket?.remoteAddress) ?? "unknown";
}

/** 非读取类方法都会改变状态，需要校验 Origin。 */
export function isUnsafeMethod(method: string | undefined): boolean {
	return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

/**
 * 浏览器发起的跨站请求一定带 Origin，同站请求带的是自己的地址。
 * 没有 Origin 的是命令行客户端，不构成 CSRF。
 * 开启 trustProxy 时，以反向代理透传的 X-Forwarded-Host（及可选 X-Forwarded-Proto）
 * 替代内部 Host 参与严格同源比对；关闭时忽略所有 X-Forwarded-* 头。
 */
export function isAllowedOrigin(
	origin: string | undefined,
	host: string | undefined,
	options: AllowedOriginOptions = {},
): boolean {
	if (origin === undefined) return true;
	let originUrl: URL;
	try {
		originUrl = new URL(origin);
	} catch {
		return false;
	}
	if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
		return false;
	}

	let expectedHostRaw: string | undefined = host;
	if (options.trustProxy === true) {
		const rawForwardedProto = readHeaderString(options.forwardedProto);
		if (rawForwardedProto !== undefined) {
			const firstProto =
				rawForwardedProto.split(",")[0]?.trim().toLowerCase() ?? "";
			if (firstProto !== "http" && firstProto !== "https") {
				return false;
			}
			if (originUrl.protocol !== `${firstProto}:`) {
				return false;
			}
		}
		const rawForwardedHost = readHeaderString(options.forwardedHost);
		if (rawForwardedHost !== undefined) {
			expectedHostRaw = rawForwardedHost.split(",")[0]?.trim() ?? "";
		}
	}

	if (expectedHostRaw === undefined) return false;
	const expectedHost = parseAuthorityHost(expectedHostRaw, originUrl.protocol);
	if (expectedHost === null) return false;
	return originUrl.host === expectedHost;
}

function readHeaderString(
	value: string | string[] | undefined,
): string | undefined {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) {
		return value.join(", ");
	}
	return undefined;
}

function parseAuthorityHost(
	rawHost: string,
	protocol: "http:" | "https:",
): string | null {
	const trimmed = rawHost.trim();
	if (trimmed.length === 0 || /[\s/@\\?#]/.test(trimmed)) {
		return null;
	}
	try {
		const parsed = new URL(`${protocol}//${trimmed}`);
		if (
			parsed.username !== "" ||
			parsed.password !== "" ||
			parsed.pathname !== "/" ||
			parsed.search !== "" ||
			parsed.hash !== ""
		) {
			return null;
		}
		return parsed.host;
	} catch {
		return null;
	}
}

function normalizeClientIp(raw: string | undefined): string | null {
	if (raw === undefined) return null;
	let candidate = raw.trim();
	if (candidate.length === 0) return null;
	const bracketMatch = /^\[([^\]]+)\](?::\d{1,5})?$/.exec(candidate);
	if (bracketMatch !== null) {
		candidate = bracketMatch[1] ?? "";
	} else {
		const ipv4PortMatch = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(candidate);
		if (ipv4PortMatch !== null) {
			candidate = ipv4PortMatch[1] ?? "";
		}
	}
	const zoneIndex = candidate.indexOf("%");
	if (zoneIndex >= 0) {
		candidate = candidate.slice(0, zoneIndex);
	}
	candidate = candidate.toLowerCase();
	if (candidate.startsWith("::ffff:")) {
		const mapped = candidate.slice("::ffff:".length);
		if (isIP(mapped) === 4) {
			return mapped;
		}
	}
	return isIP(candidate) !== 0 ? candidate : null;
}

function normalizePositive(
	value: number | undefined,
	fallback: number,
	label: string,
): number {
	if (value === undefined) return fallback;
	if (!Number.isFinite(value) || value <= 0) {
		throw new RangeError(`${label} 必须是正数`);
	}
	return Math.floor(value);
}
