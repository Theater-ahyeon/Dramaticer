import type { JsonValue } from "../json.js";

const SCAN_CHUNK_SIZE = 512 * 1024;
const SCAN_CHUNK_OVERLAP = 4_096;

const HOSTNAME_PATTERN =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

const NUMERIC_OR_HEX_TLD_PATTERN = /(?:^|\.)(?:\d+|0x[0-9a-f]+)$/i;

export const SANDBOX_DOMAIN_GROUPS = ["media", "cdn", "api"] as const;

export type SandboxDomainGroup = (typeof SANDBOX_DOMAIN_GROUPS)[number];

export interface SandboxDomainGroups {
	readonly media: readonly string[];
	readonly cdn: readonly string[];
	readonly api: readonly string[];
}

export interface SandboxCspOptions {
	readonly media?: readonly string[];
	readonly cdn?: readonly string[];
	readonly api?: readonly string[];
	/** 本地静态资产根来源（仅用于 `/sandbox-assets/<bootNonce>/` 脚本、样式与字体，严禁进入 connect-src）。 */
	readonly localAssetOrigin?: string | null;
	readonly bootNonce?: string | null;
	/** 高风险显式开关（默认关闭，I18）：仅当玩家对当前故事显式开启时才在 script-src 附加 `'unsafe-eval'`。 */
	readonly allowDynamicEval?: boolean;
}

export function isSandboxDomainGroup(
	value: unknown,
): value is SandboxDomainGroup {
	return value === "media" || value === "cdn" || value === "api";
}

function splitHostAndPort(value: string): {
	readonly host: string;
	readonly port: string | null;
	readonly isBracketedIpv6: boolean;
} | null {
	if (value.startsWith("[")) {
		const close = value.indexOf("]");
		if (close <= 1) return null;
		const host = value.slice(1, close);
		const rest = value.slice(close + 1);
		if (rest === "") {
			return { host, port: null, isBracketedIpv6: true };
		}
		if (!rest.startsWith(":")) return null;
		const port = rest.slice(1);
		return { host, port, isBracketedIpv6: true };
	}
	const firstColon = value.indexOf(":");
	if (firstColon < 0) {
		return { host: value, port: null, isBracketedIpv6: false };
	}
	const lastColon = value.lastIndexOf(":");
	if (firstColon !== lastColon) {
		// 未加方括号的 IPv6（如 ::1、fe80::1）
		return { host: value, port: null, isBracketedIpv6: false };
	}
	return {
		host: value.slice(0, firstColon),
		port: value.slice(firstColon + 1),
		isBracketedIpv6: false,
	};
}

function parseIpv4Octets(
	host: string,
): readonly [number, number, number, number] | null {
	const parts = host.split(".");
	if (parts.length !== 4) return null;
	const nums: number[] = [];
	for (const part of parts) {
		if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
		const n = Number(part);
		if (n < 0 || n > 255) return null;
		nums.push(n);
	}
	return [
		nums[0] as number,
		nums[1] as number,
		nums[2] as number,
		nums[3] as number,
	];
}

function isForbiddenIpv4Octets(
	octets: readonly [number, number, number, number],
): boolean {
	const [a, b] = octets;
	if (a === 0) return true; // 0.0.0.0/8
	if (a === 127) return true; // 127.0.0.0/8 回环
	if (a === 10) return true; // 10.0.0.0/8 RFC1918
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
	if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 链路本地
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
	return false;
}

function parseIpv6Groups(raw: string): number[] | null {
	const lower = raw.toLowerCase();
	const zoneIndex = lower.indexOf("%");
	const addr = zoneIndex >= 0 ? lower.slice(0, zoneIndex) : lower;
	if (!addr.includes(":")) return null;
	const halves = addr.split("::");
	if (halves.length > 2) return null;

	const parseSide = (side: string): number[] | null => {
		if (side === "") return [];
		const parts = side.split(":");
		const groups: number[] = [];
		for (let i = 0; i < parts.length; i += 1) {
			const part = parts[i] ?? "";
			if (part.includes(".")) {
				if (i !== parts.length - 1) return null;
				const octets = parseIpv4Octets(part);
				if (octets === null) return null;
				groups.push((octets[0] << 8) | octets[1]);
				groups.push((octets[2] << 8) | octets[3]);
			} else {
				if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
				groups.push(Number.parseInt(part, 16));
			}
		}
		return groups;
	};

	if (halves.length === 1) {
		const groups = parseSide(halves[0] ?? "");
		return groups !== null && groups.length === 8 ? groups : null;
	}
	const left = parseSide(halves[0] ?? "");
	const right = parseSide(halves[1] ?? "");
	if (left === null || right === null) return null;
	const missing = 8 - (left.length + right.length);
	if (missing < 1) return null;
	return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isForbiddenIpv6Groups(groups: readonly number[]): boolean {
	const allZeroExceptLast =
		groups.slice(0, 7).every((g) => g === 0) &&
		(groups[7] === 0 || groups[7] === 1);
	if (allZeroExceptLast) return true; // :: 与 ::1

	const g0 = groups[0] ?? 0;
	if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA 内网
	if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地

	// ::ffff:0:0/96 IPv4 映射地址
	const isV4Mapped =
		groups[0] === 0 &&
		groups[1] === 0 &&
		groups[2] === 0 &&
		groups[3] === 0 &&
		groups[4] === 0 &&
		groups[5] === 0xffff;
	if (isV4Mapped) {
		const hi = groups[6] ?? 0;
		const lo = groups[7] ?? 0;
		return isForbiddenIpv4Octets([
			(hi >>> 8) & 0xff,
			hi & 0xff,
			(lo >>> 8) & 0xff,
			lo & 0xff,
		]);
	}
	return false;
}

/** 检测回环、通配、链路本地与 RFC1918 等内网 SSRF 目标。 */
export function isForbiddenSsrfHost(hostOrHostPort: string): boolean {
	const trimmed = hostOrHostPort.trim().toLowerCase();
	if (trimmed.length === 0) return true;
	const split = splitHostAndPort(trimmed);
	const rawHost = (split?.host ?? trimmed).replace(/\.$/, "");
	if (rawHost.length === 0) return true;

	if (
		rawHost === "localhost" ||
		rawHost.endsWith(".localhost") ||
		rawHost.endsWith(".local") ||
		rawHost.endsWith(".internal")
	) {
		return true;
	}
	// 纯整数或十六进制单段 IP（如 2130706433 / 0x7f000001 / 0）
	if (/^\d+$/.test(rawHost) || /^0x[0-9a-f]+$/i.test(rawHost)) {
		return true;
	}
	// 八进制或十六进制点分形式（如 0177.0.0.1）
	if (
		/^(?:0[0-7]+|0x[0-9a-f]+)(?:\.(?:0[0-7]+|0x[0-9a-f]+|\d+)){3}$/i.test(
			rawHost,
		)
	) {
		return true;
	}
	const ipv4 = parseIpv4Octets(rawHost);
	if (ipv4 !== null) {
		return isForbiddenIpv4Octets(ipv4);
	}
	const ipv6 = parseIpv6Groups(rawHost);
	if (ipv6 !== null) {
		return isForbiddenIpv6Groups(ipv6);
	}
	if (rawHost.startsWith("::ffff:")) {
		const mappedTail = rawHost.slice("::ffff:".length);
		if (mappedTail.length > 0 && isForbiddenSsrfHost(mappedTail)) {
			return true;
		}
	}
	if (!rawHost.includes(":") && !rawHost.includes("[")) {
		try {
			const normalized = new URL(`http://${rawHost}`).hostname
				.toLowerCase()
				.replace(/\.$/, "");
			const normalizedIpv4 = parseIpv4Octets(normalized);
			if (normalizedIpv4 !== null) {
				return isForbiddenIpv4Octets(normalizedIpv4);
			}
		} catch {
			// 非法八进制或非标准数字点分写法（如 127.0.0.08）：按十进制兜底拦截 SSRF
			const parts = rawHost.split(".");
			if (
				parts.length >= 1 &&
				parts.length <= 4 &&
				parts.every((part) => /^\d{1,3}$/.test(part))
			) {
				const nums = parts.map((part) => Number(part));
				if (nums.every((n) => n >= 0 && n <= 255)) {
					const expanded: readonly [number, number, number, number] =
						nums.length === 4
							? [
									nums[0] as number,
									nums[1] as number,
									nums[2] as number,
									nums[3] as number,
								]
							: nums.length === 3
								? [nums[0] as number, nums[1] as number, 0, nums[2] as number]
								: nums.length === 2
									? [nums[0] as number, 0, 0, nums[1] as number]
									: [0, 0, 0, nums[0] as number];
					if (isForbiddenIpv4Octets(expanded)) return true;
				}
			}
		}
	}
	return false;
}

function collectMatchesFromChunk(
	chunk: string,
	found: Set<string>,
	isFinalChunk: boolean,
): void {
	const extract = (rawUrl: string): void => {
		let url: URL;
		try {
			url = new URL(rawUrl);
		} catch {
			return;
		}
		const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
		if (hostname.length === 0) return;
		if (isForbiddenSsrfHost(hostname)) return;
		const isIpv6 = hostname.startsWith("[");
		const isCanonicalIpv4 = parseIpv4Octets(hostname) !== null;
		if (!isIpv6 && !isCanonicalIpv4) {
			if (
				!HOSTNAME_PATTERN.test(hostname) ||
				NUMERIC_OR_HEX_TLD_PATTERN.test(hostname)
			) {
				return;
			}
		}
		if (!isIpv6 && !hostname.includes(".") && url.port === "") {
			return;
		}
		if (url.port !== "") {
			const portNum = Number(url.port);
			if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return;
			found.add(`${hostname}:${url.port}`);
		} else {
			found.add(hostname);
		}
	};

	for (const match of chunk.matchAll(/https?:\/\/[^\s"'`<>()\\]+/gi)) {
		const endIndex = (match.index ?? 0) + match[0].length;
		const afterScheme = match[0].slice(match[0].indexOf("://") + 3);
		const authorityComplete = /[/?#]/.test(afterScheme);
		if (!isFinalChunk && endIndex === chunk.length && !authorityComplete) {
			continue;
		}
		extract(match[0]);
	}
	for (const match of chunk.matchAll(
		/(?:^|[\s"'`(=,:])(\/\/[a-z0-9\[][^\s"'`<>()\\]*)/gi,
	)) {
		const candidate = match[1];
		if (candidate === undefined || candidate.startsWith("///")) continue;
		const endIndex = (match.index ?? 0) + match[0].length;
		const afterSlashes = candidate.slice(2);
		const authorityComplete = /[/?#]/.test(afterSlashes);
		if (!isFinalChunk && endIndex === chunk.length && !authorityComplete) {
			continue;
		}
		extract(`https:${candidate}`);
	}
}

/**
 * 分块全量扫描脚本、模板与样式里的外部域名（支持 http/https 与协议相对 `//host/...`，
 * 消除 2 MB 截断盲区）；自动过滤回环与内网 SSRF 地址。
 */
export function scanSandboxDomains(text: string): string[] {
	const found = new Set<string>();
	if (text.length <= SCAN_CHUNK_SIZE) {
		collectMatchesFromChunk(text, found, true);
		return [...found].sort();
	}
	const step = SCAN_CHUNK_SIZE - SCAN_CHUNK_OVERLAP;
	for (let offset = 0; offset < text.length; offset += step) {
		const isFinalChunk = offset + SCAN_CHUNK_SIZE >= text.length;
		const slice = text.slice(offset, offset + SCAN_CHUNK_SIZE);
		collectMatchesFromChunk(slice, found, isFinalChunk);
		if (isFinalChunk) break;
	}
	return [...found].sort();
}

/** 多个文本一起扫；用于一张卡的正文、扩展与随卡渲染器。 */
export function scanSandboxDomainsInTexts(texts: readonly string[]): string[] {
	const found = new Set<string>();
	for (const text of texts) {
		for (const domain of scanSandboxDomains(text)) found.add(domain);
	}
	return [...found].sort();
}

/**
 * 校验并规范化外部主机名（支持可选 `:port`）。
 * 严禁协议/路径/空白/分号，且硬拒回环、通配与内网 SSRF 地址。
 */
export function assertSandboxDomain(value: unknown, label = "域名"): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const raw = value.trim().toLowerCase();
	if (raw.length === 0 || raw.length > 260) {
		throw new Error(`${label} 必须是 1 到 260 个字符的主机名`);
	}
	if (
		raw.includes("://") ||
		raw.includes("/") ||
		raw.includes("?") ||
		raw.includes("#") ||
		raw.includes("@") ||
		raw.includes(";") ||
		/\s/.test(raw)
	) {
		throw new Error(
			`${label} 只能是主机名（可选 :port），不带协议或路径：${raw}`,
		);
	}
	const split = splitHostAndPort(raw);
	if (split === null) {
		throw new Error(`${label} 不是合法的主机名：${raw}`);
	}
	const host = split.host.replace(/\.$/, "");
	if (host.length === 0 || host.length > 253) {
		throw new Error(`${label} 主机名长度不合法：${raw}`);
	}
	if (split.port !== null) {
		if (!/^\d{1,5}$/.test(split.port)) {
			throw new Error(`${label} 的端口必须是 1 到 65535 的整数：${raw}`);
		}
		const portNum = Number(split.port);
		if (portNum < 1 || portNum > 65535) {
			throw new Error(`${label} 的端口必须在 1 到 65535 之间：${raw}`);
		}
	}
	const ipv6 = split.isBracketedIpv6
		? parseIpv6Groups(host)
		: parseIpv6Groups(raw);
	if (ipv6 !== null) {
		if (isForbiddenSsrfHost(raw)) {
			throw new Error(`${label} 禁止使用回环或内网地址（SSRF 防护）：${raw}`);
		}
		return split.port !== null ? `[${host}]:${split.port}` : `[${host}]`;
	}
	if (isForbiddenSsrfHost(raw)) {
		throw new Error(`${label} 禁止使用回环或内网地址（SSRF 防护）：${raw}`);
	}
	const ipv4 = parseIpv4Octets(host);
	if (
		ipv4 === null &&
		(!HOSTNAME_PATTERN.test(host) || NUMERIC_OR_HEX_TLD_PATTERN.test(host))
	) {
		throw new Error(`${label} 不是合法的主机名：${raw}`);
	}
	return split.port !== null ? `${host}:${split.port}` : host;
}

export function normalizeSandboxDomains(
	value: unknown,
	label = "域名列表",
): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	return value
		.map((item, index) => assertSandboxDomain(item, `${label}[${index}]`))
		.filter((domain, index, all) => all.indexOf(domain) === index);
}

const CDN_HOST_HINT_PATTERN =
	/(?:^|\.)(?:cdn|unpkg|jsdelivr|cdnjs|esm\.sh|esm\.run|skypack|bootcdn|bootcss|staticfile|bytecdntp|baomitu|zstatic|elemecdn|fontawesome|bootstrapcdn|tailwindcss|jspm\.io|polyfill\.io|typekit\.net|fonts\.googleapis|fonts\.gstatic|fonts\.loli|fonts\.bunny|fonts\.font|ajax\.googleapis|code\.jquery)\./;

const DOMAIN_GROUP_RISK_RANK: Readonly<Record<SandboxDomainGroup, number>> = {
	media: 0,
	cdn: 1,
	api: 2,
};

/** 合并两份域名分组提示：遵循安全保守原则（`api` > `cdn` > `media`），防止联网接口降级放行。 */
export function mergeSandboxDomainHint(
	first: SandboxDomainGroup | undefined,
	second: SandboxDomainGroup | undefined,
): SandboxDomainGroup {
	if (first === undefined) return second ?? "media";
	if (second === undefined) return first;
	return DOMAIN_GROUP_RISK_RANK[first] >= DOMAIN_GROUP_RISK_RANK[second]
		? first
		: second;
}

/** 仅用于界面的默认分组提示；绝不绕过玩家审批。 */
export function classifySandboxDomainHint(
	domain: string,
	texts: readonly string[] = [],
): SandboxDomainGroup {
	const lower = domain.toLowerCase();
	if (lower.includes(":")) return "api";
	if (/(?:^|\.)(?:api|ws|wss|rpc|graphql)\./.test(lower)) return "api";
	const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const joined = texts.join("\n");
	if (
		joined.length > 0 &&
		new RegExp(
			`(?:\\bfetch|\\bXMLHttpRequest[^;\\n]{0,60}\\.open|\\bWebSocket|\\bEventSource|\\baxios\\.(?:get|post|put|patch|delete|request))\\s*\\([^;)\\n]{0,160}${escaped}`,
			"i",
		).test(joined)
	) {
		return "api";
	}
	if (
		CDN_HOST_HINT_PATTERN.test(lower) ||
		lower.includes("cdn.") ||
		lower.startsWith("fonts.")
	) {
		return "cdn";
	}
	if (
		joined.length > 0 &&
		new RegExp(
			`(?:<script[^>]{0,160}|<link[^>]{0,160}stylesheet[^>]{0,160}|@import\\s+[^\\n]{0,160}|import\\s+[^\\n]{0,160})${escaped}|${escaped}[^\\s"']*\\.(?:m?js|css|woff2?|ttf|otf)\\b`,
			"i",
		).test(joined)
	) {
		return "cdn";
	}
	return "media";
}

function validateLocalAssetPrefix(
	localAssetOrigin: string | null | undefined,
	bootNonce: string | null | undefined,
): string | null {
	if (
		typeof localAssetOrigin !== "string" ||
		localAssetOrigin.trim() === "" ||
		typeof bootNonce !== "string" ||
		!/^[a-f0-9]{16,128}$/i.test(bootNonce)
	) {
		return null;
	}
	let parsed: URL;
	try {
		parsed = new URL(localAssetOrigin);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return null;
	}
	return `${parsed.origin}/sandbox-assets/${bootNonce}/`;
}

/**
 * 三分组分指令收紧的沙箱文档 CSP：
 * 1. `media`（图床与静态媒体）：仅进 `img-src` / `media-src` / `font-src`，严禁 `script-src` / `connect-src`；
 * 2. `cdn`（公开前端 CDN）：仅 `https://` 进 `script-src` / `style-src` / `img-src` / `media-src` / `font-src`，严禁 `connect-src`；
 * 3. `api`（自定义 API）：仅进 `connect-src`（`http`/`https`/`ws`/`wss`，支持 `:port`）；
 * 4. `/sandbox-assets/<bootNonce>/` 仅进 `script-src` / `style-src` / `font-src`，严禁进入 `connect-src`。
 */
export function buildSandboxContentSecurityPolicy(
	input: SandboxCspOptions = {},
): string {
	const mediaDomains = normalizeSandboxDomains(input.media ?? [], "media 域名");
	const cdnDomains = normalizeSandboxDomains(input.cdn ?? [], "cdn 域名");
	const apiDomains = normalizeSandboxDomains(input.api ?? [], "api 域名");

	const assetPrefix = validateLocalAssetPrefix(
		input.localAssetOrigin,
		input.bootNonce,
	);
	const mediaOrigins = mediaDomains.flatMap((d) => [
		`http://${d}`,
		`https://${d}`,
	]);
	const cdnHttpsOrigins = cdnDomains.map((d) => `https://${d}`);
	const apiConnectOrigins = apiDomains.flatMap((d) => [
		`http://${d}`,
		`https://${d}`,
		`ws://${d}`,
		`wss://${d}`,
	]);

	const scriptSources = [
		"'unsafe-inline'",
		...(input.allowDynamicEval === true ? ["'unsafe-eval'"] : []),
		...(assetPrefix === null ? [] : [assetPrefix]),
		...cdnHttpsOrigins,
	];
	const styleSources = [
		"'unsafe-inline'",
		...(assetPrefix === null ? [] : [assetPrefix]),
		...cdnHttpsOrigins,
	];
	const imgSources = ["data:", "blob:", ...mediaOrigins, ...cdnHttpsOrigins];
	const mediaSources = ["data:", "blob:", ...mediaOrigins, ...cdnHttpsOrigins];
	const fontSources = [
		"data:",
		...(assetPrefix === null ? [] : [assetPrefix]),
		...mediaOrigins,
		...cdnHttpsOrigins,
	];
	const connectSources = apiConnectOrigins;

	return [
		"default-src 'none'",
		`script-src ${scriptSources.join(" ")}`,
		`style-src ${styleSources.join(" ")}`,
		`img-src ${imgSources.join(" ")}`,
		`font-src ${fontSources.join(" ")}`,
		`media-src ${mediaSources.join(" ")}`,
		`connect-src ${connectSources.length === 0 ? "'none'" : connectSources.join(" ")}`,
		"worker-src blob:",
	].join("; ");
}

/** 沙箱里的消息只允许普通 JSON；父页面会再按字段白名单收窄。 */
export function isSandboxJsonValue(value: unknown): value is JsonValue {
	if (value === null) return true;
	switch (typeof value) {
		case "string":
		case "boolean":
		case "number":
			return typeof value !== "number" || Number.isFinite(value);
		case "object": {
			if (Array.isArray(value)) return value.every(isSandboxJsonValue);
			if (Object.getPrototypeOf(value) !== Object.prototype) return false;
			return Object.values(value as Record<string, unknown>).every(
				isSandboxJsonValue,
			);
		}
		default:
			return false;
	}
}
