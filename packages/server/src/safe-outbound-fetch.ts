import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;

/**
 * 服务端安全外发请求封装（W1-S / I18）：
 * - 仅允许 http/https；
 * - 永禁云元数据 IP 与主机名（不可通过配置绕过）；
 * - 默认禁止私网/回环/链路本地/保留地址；
 * - 通过单次 DNS 解析 + TCP/TLS 连接 IP Pinning 阻断 DNS-Rebinding；
 * - 禁止自动跳转，逐跳按同套规则复核重定向目标并剥离跨源敏感头。
 */

export type OutboundFetchBlockCode =
	| "invalid_protocol"
	| "metadata_blocked"
	| "private_network_blocked"
	| "dns_lookup_failed"
	| "redirect_limit_exceeded"
	| "host_not_allowed";

export class OutboundFetchBlockedError extends Error {
	readonly code: OutboundFetchBlockCode;
	readonly targetUrl: string;
	readonly resolvedIp: string | null;

	constructor(
		code: OutboundFetchBlockCode,
		message: string,
		targetUrl: string,
		resolvedIp: string | null = null,
	) {
		super(message);
		this.name = "OutboundFetchBlockedError";
		this.code = code;
		this.targetUrl = targetUrl;
		this.resolvedIp = resolvedIp;
	}
}

export type OutboundDnsLookup = (
	hostname: string,
) => Promise<readonly LookupAddress[]>;

export interface SafeOutboundFetchOptions {
	/** 是否允许回环与私网地址（如本机 Ollama）；云元数据地址始终禁止，不可覆盖。 */
	readonly allowPrivateNetworks?: boolean;
	/** 可选主机白名单（精确主机名或 `*.example.com` 后缀）；配置后未命中直接拒绝。 */
	readonly allowedHosts?: readonly string[];
	/** 最大重定向次数（默认 5，设 0 禁重定向）。 */
	readonly maxRedirects?: number;
	/** 单次外发超时毫秒数（默认 30_000）。 */
	readonly timeoutMs?: number;
	/** 可注入 DNS 解析器（用于离线确定性单元测试）。 */
	readonly dnsLookup?: OutboundDnsLookup;
	/** 可注入底层已校验 IP 请求执行器（用于离线单元测试断言被 pin 的精确 IP）。 */
	readonly transport?: (request: PinnedOutboundRequest) => Promise<Response>;
}

export interface PinnedOutboundRequest {
	readonly url: URL;
	readonly pinnedAddress: string;
	readonly pinnedFamily: 4 | 6;
	readonly method: string;
	readonly headers: Record<string, string>;
	readonly body: Buffer | null;
	readonly signal?: AbortSignal;
	readonly timeoutMs: number;
}

export interface ValidatedOutboundTarget {
	readonly url: URL;
	readonly pinnedAddress: string;
	readonly pinnedFamily: 4 | 6;
	readonly allAddresses: readonly LookupAddress[];
}

const CLOUD_METADATA_HOSTS = new Set([
	"metadata.google.internal",
	"metadata.goog",
	"metadata",
	"instance-data",
	"instance-data.ec2.internal",
	"169.254.169.254",
	"169.254.170.2",
	"169.254.169.253",
	"fd00:ec2::254",
	"100.100.100.200",
]);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function stripBrackets(hostname: string): string {
	const trimmed = hostname.trim().toLowerCase().replace(/\.+$/, "");
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		return trimmed.slice(1, -1);
	}
	return trimmed;
}

function parseIpv4Octets(
	ip: string,
): readonly [number, number, number, number] | null {
	const parts = ip.split(".");
	if (parts.length !== 4) return null;
	const octets: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const n = Number(part);
		if (!Number.isInteger(n) || n < 0 || n > 255) return null;
		octets.push(n);
	}
	return octets as unknown as readonly [number, number, number, number];
}

function expandIpv6Groups(raw: string): number[] | null {
	const zoneIdx = raw.indexOf("%");
	const ip = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
	if (ip.length === 0) return null;
	const hasDouble = ip.includes("::");
	if (hasDouble && ip.indexOf("::") !== ip.lastIndexOf("::")) return null;
	const [leftRaw, rightRaw] = hasDouble ? ip.split("::") : [ip, ""];
	const parseHalf = (segment: string): number[] | null => {
		if (segment.length === 0) return [];
		const parts = segment.split(":");
		const out: number[] = [];
		for (let i = 0; i < parts.length; i += 1) {
			const part = parts[i];
			if (part === undefined || part.length === 0) return null;
			if (part.includes(".")) {
				if (i !== parts.length - 1) return null;
				const v4 = parseIpv4Octets(part);
				if (v4 === null) return null;
				out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
			} else {
				if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
				out.push(Number.parseInt(part, 16));
			}
		}
		return out;
	};
	const left = parseHalf(leftRaw ?? "");
	const right = parseHalf(rightRaw ?? "");
	if (left === null || right === null) return null;
	if (!hasDouble) {
		return left.length === 8 ? left : null;
	}
	const missing = 8 - (left.length + right.length);
	if (missing < 1) return null;
	return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function extractMappedIpv4(
	groups: readonly number[],
): readonly [number, number, number, number] | null {
	// ::ffff:a.b.c.d (IPv4-mapped) 或 ::a.b.c.d (IPv4-compatible) 或 64:ff9b::/96 (NAT64)
	const isMapped =
		groups[0] === 0 &&
		groups[1] === 0 &&
		groups[2] === 0 &&
		groups[3] === 0 &&
		groups[4] === 0 &&
		groups[5] === 0xffff;
	const isNat64 =
		groups[0] === 0x0064 &&
		groups[1] === 0xff9b &&
		groups[2] === 0 &&
		groups[3] === 0 &&
		groups[4] === 0 &&
		groups[5] === 0;
	if (!isMapped && !isNat64) return null;
	const hi = groups[6] ?? 0;
	const lo = groups[7] ?? 0;
	return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

/** 判定主机名是否指向云厂商实例元数据服务。 */
export function isCloudMetadataHost(hostname: string): boolean {
	const clean = stripBrackets(hostname);
	if (CLOUD_METADATA_HOSTS.has(clean)) return true;
	if (clean.endsWith(".metadata.google.internal")) return true;
	return isCloudMetadataIp(clean);
}

/** 判定 IPv4/IPv6 地址是否指向云元数据端点（含 IPv4-mapped IPv6 与 AWS IMDSv2 IPv6）。 */
export function isCloudMetadataIp(rawIp: string): boolean {
	const clean = stripBrackets(rawIp);
	const v4 = parseIpv4Octets(clean);
	if (v4 !== null) {
		const [a, b, c, d] = v4;
		// AWS/GCP/Azure/DigitalOcean/OpenStack IMDS (169.254.169.254 / .253, ECS 169.254.170.2)
		if (a === 169 && b === 254 && (c === 169 || c === 170)) return true;
		// Alibaba Cloud metadata (100.100.100.200)
		if (a === 100 && b === 100 && c === 100 && d === 200) return true;
		return false;
	}
	const groups = expandIpv6Groups(clean);
	if (groups === null) return false;
	const mapped = extractMappedIpv4(groups);
	if (mapped !== null) {
		return isCloudMetadataIp(mapped.join("."));
	}
	// AWS IPv6 IMDS: fd00:ec2::254
	return (
		groups[0] === 0xfd00 &&
		groups[1] === 0x0ec2 &&
		groups[2] === 0 &&
		groups[3] === 0 &&
		groups[4] === 0 &&
		groups[5] === 0 &&
		groups[6] === 0 &&
		groups[7] === 0x0254
	);
}

/** 判定 IPv4/IPv6 是否属于回环、私网、链路本地、CGNAT 或保留网段。 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
	const clean = stripBrackets(rawIp);
	const v4 = parseIpv4Octets(clean);
	if (v4 !== null) {
		const [a, b] = v4;
		if (a === 0) return true; // 0.0.0.0/8
		if (a === 10) return true; // 10.0.0.0/8
		if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
		if (a === 127) return true; // 127.0.0.0/8 loopback
		if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
		if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
		if (a === 192 && b === 168) return true; // 192.168.0.0/16
		if (a === 192 && b === 0 && v4[2] === 0) return true; // 192.0.0.0/24
		if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
		if (a >= 224) return true; // multicast & reserved
		return false;
	}
	const groups = expandIpv6Groups(clean);
	if (groups === null) return true;
	const mapped = extractMappedIpv4(groups);
	if (mapped !== null) {
		return isPrivateOrReservedIp(mapped.join("."));
	}
	const allZero = groups.every((g) => g === 0);
	if (allZero) return true; // ::
	const isLoopback =
		groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
	if (isLoopback) return true; // ::1
	const first = groups[0] ?? 0;
	if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
	if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
	if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
	return false;
}

export function hostMatchesAllowlist(
	hostname: string,
	allowlist: readonly string[],
): boolean {
	const clean = stripBrackets(hostname);
	for (const rawPattern of allowlist) {
		const pattern = stripBrackets(rawPattern);
		if (pattern.length === 0) continue;
		if (pattern.startsWith("*.")) {
			const suffix = pattern.slice(2);
			if (suffix.length > 0 && clean.endsWith(`.${suffix}`)) {
				return true;
			}
		} else if (clean === pattern) {
			return true;
		}
	}
	return false;
}

async function resolveAddresses(
	hostname: string,
	customLookup?: OutboundDnsLookup,
): Promise<readonly LookupAddress[]> {
	const clean = stripBrackets(hostname);
	const literalVersion = isIP(clean);
	if (literalVersion === 4 || literalVersion === 6) {
		return [{ address: clean, family: literalVersion }];
	}
	if (customLookup !== undefined) {
		return await customLookup(clean);
	}
	return await dnsLookup(clean, { all: true, verbatim: true });
}

/** 校验目标 URL 并执行单次 DNS 解析，返回已锁定（pinned）的安全目标 IP。 */
export async function validateOutboundUrl(
	input: string | URL,
	options: SafeOutboundFetchOptions = {},
): Promise<ValidatedOutboundTarget> {
	const url = input instanceof URL ? input : new URL(input);
	const rawUrl = url.toString();
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new OutboundFetchBlockedError(
			"invalid_protocol",
			`不支持的外发协议 ${url.protocol}，仅允许 http/https`,
			rawUrl,
		);
	}
	const cleanHost = stripBrackets(url.hostname);
	if (cleanHost.length === 0) {
		throw new OutboundFetchBlockedError(
			"invalid_protocol",
			"目标 URL 缺少主机名",
			rawUrl,
		);
	}
	if (isCloudMetadataHost(cleanHost)) {
		throw new OutboundFetchBlockedError(
			"metadata_blocked",
			`拒绝访问云元数据主机：${cleanHost}`,
			rawUrl,
		);
	}
	if (
		options.allowedHosts !== undefined &&
		!hostMatchesAllowlist(cleanHost, options.allowedHosts)
	) {
		throw new OutboundFetchBlockedError(
			"host_not_allowed",
			`主机 ${cleanHost} 不在允许白名单内`,
			rawUrl,
		);
	}
	let addresses: readonly LookupAddress[];
	try {
		addresses = await resolveAddresses(cleanHost, options.dnsLookup);
	} catch (error) {
		throw new OutboundFetchBlockedError(
			"dns_lookup_failed",
			`DNS 解析失败（${cleanHost}）：${error instanceof Error ? error.message : String(error)}`,
			rawUrl,
		);
	}
	if (addresses.length === 0) {
		throw new OutboundFetchBlockedError(
			"dns_lookup_failed",
			`DNS 未返回任何 IP 地址：${cleanHost}`,
			rawUrl,
		);
	}
	for (const entry of addresses) {
		if (isCloudMetadataIp(entry.address)) {
			throw new OutboundFetchBlockedError(
				"metadata_blocked",
				`拒绝访问解析到云元数据地址的目标：${cleanHost} -> ${entry.address}`,
				rawUrl,
				entry.address,
			);
		}
		if (
			options.allowPrivateNetworks !== true &&
			isPrivateOrReservedIp(entry.address)
		) {
			throw new OutboundFetchBlockedError(
				"private_network_blocked",
				`拒绝访问内网或保留地址：${cleanHost} -> ${entry.address}`,
				rawUrl,
				entry.address,
			);
		}
	}
	const primary = addresses[0];
	if (primary === undefined || (primary.family !== 4 && primary.family !== 6)) {
		throw new OutboundFetchBlockedError(
			"dns_lookup_failed",
			`DNS 返回了无效地址族：${cleanHost}`,
			rawUrl,
		);
	}
	return {
		url,
		pinnedAddress: primary.address,
		pinnedFamily: primary.family,
		allAddresses: addresses,
	};
}

function normalizeHeaders(
	headersInit?: FetchInit["headers"],
): Record<string, string> {
	const out: Record<string, string> = {};
	if (headersInit === undefined) return out;
	const h = new Headers(headersInit);
	h.forEach((value, key) => {
		out[key] = value;
	});
	return out;
}

async function normalizeBody(body?: FetchInit["body"]): Promise<Buffer | null> {
	if (body === undefined || body === null) return null;
	if (typeof body === "string") return Buffer.from(body, "utf8");
	if (body instanceof Uint8Array) return Buffer.from(body);
	if (body instanceof ArrayBuffer) return Buffer.from(body);
	if (body instanceof URLSearchParams) {
		return Buffer.from(body.toString(), "utf8");
	}
	if (body instanceof Blob) {
		return Buffer.from(await body.arrayBuffer());
	}
	throw new Error("safeOutboundFetch 不支持的请求体类型");
}

function executePinnedNodeRequest(
	request: PinnedOutboundRequest,
): Promise<Response> {
	return new Promise<Response>((resolve, reject) => {
		const isHttps = request.url.protocol === "https:";
		const port =
			request.url.port.length > 0
				? Number(request.url.port)
				: isHttps
					? 443
					: 80;
		const cleanHost = stripBrackets(request.url.hostname);
		const headers: Record<string, string> = {
			...request.headers,
			host: request.url.host,
		};
		if (request.body !== null && headers["content-length"] === undefined) {
			headers["content-length"] = String(request.body.length);
		}
		// 强制返回已校验的 pinned IP，确保底层的 connect 不会发起二次 DNS 查询（阻断 DNS-Rebinding）。
		const pinnedLookup: http.ClientRequestArgs["lookup"] = (
			_hostname,
			lookupOpts,
			callback,
		) => {
			if (lookupOpts?.all === true) {
				callback(null, [
					{ address: request.pinnedAddress, family: request.pinnedFamily },
				]);
				return;
			}
			callback(null, request.pinnedAddress, request.pinnedFamily);
		};
		const reqOptions: https.RequestOptions = {
			protocol: request.url.protocol,
			hostname: cleanHost,
			port,
			path: `${request.url.pathname}${request.url.search}`,
			method: request.method,
			headers,
			lookup: pinnedLookup,
			timeout: request.timeoutMs,
			...(isHttps && isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
		};
		const mod = isHttps ? https : http;
		const req = mod.request(reqOptions, (res) => {
			const chunks: Buffer[] = [];
			res.on("data", (chunk: Buffer | string) => {
				chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
			});
			res.on("error", reject);
			res.on("end", () => {
				const respHeaders = new Headers();
				for (const [k, v] of Object.entries(res.headers)) {
					if (v === undefined) continue;
					if (Array.isArray(v)) {
						for (const item of v) respHeaders.append(k, item);
					} else {
						respHeaders.set(k, v);
					}
				}
				const status = res.statusCode ?? 502;
				const bodyBuf =
					status === 204 || status === 304 || request.method === "HEAD"
						? null
						: Buffer.concat(chunks);
				resolve(
					new Response(bodyBuf, {
						status,
						statusText: res.statusMessage ?? "",
						headers: respHeaders,
					}),
				);
			});
		});
		const onAbort = (): void => {
			req.destroy(
				request.signal?.reason instanceof Error
					? request.signal.reason
					: new Error("请求已中止"),
			);
		};
		if (request.signal !== undefined) {
			if (request.signal.aborted) {
				onAbort();
				return;
			}
			request.signal.addEventListener("abort", onAbort, { once: true });
		}
		req.on("timeout", () => {
			req.destroy(new Error(`外发请求超时（${request.timeoutMs}ms）`));
		});
		req.on("error", (err) => {
			request.signal?.removeEventListener("abort", onAbort);
			reject(err);
		});
		req.on("close", () => {
			request.signal?.removeEventListener("abort", onAbort);
		});
		if (request.body !== null) {
			req.write(request.body);
		}
		req.end();
	});
}

/**
 * 抗 SSRF / 抗 DNS-Rebinding / 永禁云元数据的服务端外发请求入口。
 */
export async function safeOutboundFetch(
	input: string | URL,
	init: RequestInit = {},
	options: SafeOutboundFetchOptions = {},
): Promise<Response> {
	const maxRedirects = options.maxRedirects ?? 5;
	const timeoutMs = options.timeoutMs ?? 30_000;
	const transport = options.transport ?? executePinnedNodeRequest;
	let currentUrl = input instanceof URL ? input : new URL(input);
	let currentMethod = (init.method ?? "GET").toUpperCase();
	let currentHeaders = normalizeHeaders(init.headers);
	let currentBody = await normalizeBody(init.body);

	for (let hop = 0; hop <= maxRedirects; hop += 1) {
		const validated = await validateOutboundUrl(currentUrl, options);
		const response = await transport({
			url: validated.url,
			pinnedAddress: validated.pinnedAddress,
			pinnedFamily: validated.pinnedFamily,
			method: currentMethod,
			headers: currentHeaders,
			body: currentBody,
			signal: init.signal ?? undefined,
			timeoutMs,
		});
		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}
		const location = response.headers.get("location");
		if (location === null || location.trim().length === 0) {
			return response;
		}
		if (hop === maxRedirects) {
			throw new OutboundFetchBlockedError(
				"redirect_limit_exceeded",
				`外发请求重定向超过上限 ${maxRedirects} 次`,
				currentUrl.toString(),
			);
		}
		const nextUrl = new URL(location, currentUrl);
		if (nextUrl.origin !== currentUrl.origin) {
			const stripped: Record<string, string> = {};
			for (const [k, v] of Object.entries(currentHeaders)) {
				if (k !== "authorization" && k !== "cookie") {
					stripped[k] = v;
				}
			}
			currentHeaders = stripped;
		}
		if (
			response.status === 303 ||
			((response.status === 301 || response.status === 302) &&
				currentMethod === "POST")
		) {
			currentMethod = "GET";
			currentBody = null;
		}
		currentUrl = nextUrl;
	}
	throw new OutboundFetchBlockedError(
		"redirect_limit_exceeded",
		`外发请求重定向超过上限 ${maxRedirects} 次`,
		currentUrl.toString(),
	);
}
