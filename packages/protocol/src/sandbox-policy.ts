import type {
	SandboxBridgeCapability,
	SandboxCspOptions,
	SandboxDomainGroup,
	SandboxDomainGroups,
} from "@dramaticer/core";

export type {
	SandboxBridgeCapability,
	SandboxCspOptions,
	SandboxDomainGroup,
	SandboxDomainGroups,
};

/** 跨端沙箱交互桥能力白名单（纯浏览器安全契约，与 core 保持逐项一致）。 */
export const SANDBOX_BRIDGE_CAPABILITIES = [
	"readState",
	"openImage",
	"storage",
	"events",
	"overlay",
	"readFloors",
	"readLore",
	"fillInput",
	"sendMessage",
	"writeState",
	"mutateFloors",
	"writeLore",
	"backgroundGenerate",
] as const satisfies readonly SandboxBridgeCapability[];

/** 默认关闭、须玩家显式授权的高权限沙箱能力（I18）。 */
export const HIGH_PRIVILEGE_SANDBOX_CAPABILITIES: readonly SandboxBridgeCapability[] =
	Object.freeze([
		"sendMessage",
		"writeState",
		"mutateFloors",
		"writeLore",
		"backgroundGenerate",
	]);

const HIGH_PRIVILEGE_CAPABILITY_SET: ReadonlySet<string> = new Set(
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
);

const ALL_SANDBOX_CAPABILITY_SET: ReadonlySet<string> = new Set(
	SANDBOX_BRIDGE_CAPABILITIES,
);

export function isHighPrivilegeSandboxCapability(
	capability: SandboxBridgeCapability | string,
): boolean {
	return HIGH_PRIVILEGE_CAPABILITY_SET.has(capability);
}

export function isSandboxBridgeCapability(
	value: unknown,
): value is SandboxBridgeCapability {
	return typeof value === "string" && ALL_SANDBOX_CAPABILITY_SET.has(value);
}

/** 解析沙箱实际开放的能力列表：高权限能力默认关闭，须显式授予才生效（I18）。 */
export function resolveSandboxBridgeCapabilities(
	declared: readonly SandboxBridgeCapability[],
	grantedHighPrivilege: readonly SandboxBridgeCapability[] = [],
): SandboxBridgeCapability[] {
	const granted = new Set<string>(grantedHighPrivilege);
	const resolved: SandboxBridgeCapability[] = [];
	for (const capability of declared) {
		if (!ALL_SANDBOX_CAPABILITY_SET.has(capability)) continue;
		if (
			HIGH_PRIVILEGE_CAPABILITY_SET.has(capability) &&
			!granted.has(capability)
		) {
			continue;
		}
		if (!resolved.includes(capability)) resolved.push(capability);
	}
	return resolved;
}

export function assertSandboxBridgeCapabilityAllowed(
	capability: string,
	declared: readonly SandboxBridgeCapability[],
	grantedHighPrivilege: readonly SandboxBridgeCapability[] = [],
):
	| { readonly allowed: true }
	| { readonly allowed: false; readonly reason: string } {
	if (!ALL_SANDBOX_CAPABILITY_SET.has(capability)) {
		return { allowed: false, reason: `未声明的沙箱交互桥能力：${capability}` };
	}
	if (!declared.includes(capability as SandboxBridgeCapability)) {
		return { allowed: false, reason: `渲染器未声明 ${capability} 权限` };
	}
	if (
		HIGH_PRIVILEGE_CAPABILITY_SET.has(capability) &&
		!grantedHighPrivilege.includes(capability as SandboxBridgeCapability)
	) {
		return {
			allowed: false,
			reason: `高权限沙箱能力 ${capability} 默认关闭，尚未获得玩家显式授权`,
		};
	}
	return { allowed: true };
}

export const SANDBOX_DOMAIN_GROUPS = [
	"media",
	"cdn",
	"api",
] as const satisfies readonly SandboxDomainGroup[];

const HOSTNAME_PATTERN =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

const NUMERIC_OR_HEX_TLD_PATTERN = /(?:^|\.)(?:\d+|0x[0-9a-f]+)$/i;

const CDN_HOST_HINT_PATTERN =
	/(?:^|\.)(?:(?:cdn|unpkg|jsdelivr|cdnjs|skypack|bootcdn|bootcss|staticfile|bytecdntp|baomitu|zstatic|elemecdn|fontawesome|bootstrapcdn|tailwindcss|fonts\.googleapis|fonts\.gstatic|fonts\.loli|fonts\.bunny|fonts\.font|ajax\.googleapis|code\.jquery)\.|(?:esm\.sh|esm\.run|jspm\.io|polyfill\.io|typekit\.net)$)/;

const CDN_COMPANION_DOMAINS: Readonly<Record<string, readonly string[]>> = {
	"fonts.googleapis.com": ["fonts.gstatic.com"],
	"fonts.loli.net": ["gstatic.loli.net"],
	"fonts.useso.com": ["fonts.gstatic.com"],
	"use.fontawesome.com": ["kit.fontawesome.com", "ka-f.fontawesome.com"],
	"kit.fontawesome.com": ["ka-f.fontawesome.com", "ka-p.fontawesome.com"],
};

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

function isForbiddenIpv4Octets([a, b]: readonly [
	number,
	number,
	number,
	number,
]): boolean {
	return (
		a === 0 ||
		a === 127 ||
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 169 && b === 254) ||
		(a === 100 && b >= 64 && b <= 127)
	);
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
	if (
		groups.slice(0, 7).every((g) => g === 0) &&
		(groups[7] === 0 || groups[7] === 1)
	) {
		return true;
	}
	const g0 = groups[0] ?? 0;
	if ((g0 & 0xfe00) === 0xfc00 || (g0 & 0xffc0) === 0xfe80) return true;
	if (
		groups[0] === 0 &&
		groups[1] === 0 &&
		groups[2] === 0 &&
		groups[3] === 0 &&
		groups[4] === 0 &&
		groups[5] === 0xffff
	) {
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

	if (/(?:^|\.)(?:localhost|local|internal)$/.test(rawHost)) return true;
	if (/^(?:\d+|0x[0-9a-f]+)$/i.test(rawHost)) return true;
	if (
		/^(?:0[0-7]+|0x[0-9a-f]+)(?:\.(?:0[0-7]+|0x[0-9a-f]+|\d+)){3}$/i.test(
			rawHost,
		)
	) {
		return true;
	}
	const ipv4 = parseIpv4Octets(rawHost);
	if (ipv4 !== null) return isForbiddenIpv4Octets(ipv4);
	const ipv6 = parseIpv6Groups(rawHost);
	if (ipv6 !== null) return isForbiddenIpv6Groups(ipv6);
	if (rawHost.startsWith("::ffff:")) {
		const mappedTail = rawHost.slice("::ffff:".length);
		if (mappedTail.length > 0 && isForbiddenSsrfHost(mappedTail)) return true;
	}
	if (!rawHost.includes(":") && !rawHost.includes("[")) {
		try {
			const normalized = new URL(`http://${rawHost}`).hostname
				.toLowerCase()
				.replace(/\.$/, "");
			const normalizedIpv4 = parseIpv4Octets(normalized);
			if (normalizedIpv4 !== null) return isForbiddenIpv4Octets(normalizedIpv4);
		} catch {
			const parts = rawHost.split(".");
			if (parts.length <= 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
				const n = parts.map(Number);
				if (n.every((v) => v <= 255)) {
					const a = n.length >= 2 ? (n[0] ?? 0) : 0;
					const b = n.length >= 3 ? (n[1] ?? 0) : 0;
					const c = n.length === 4 ? (n[2] ?? 0) : 0;
					const d = n[n.length - 1] ?? 0;
					if (isForbiddenIpv4Octets([a, b, c, d])) return true;
				}
			}
		}
	}
	return false;
}

export function assertSandboxDomain(value: unknown, label = "域名"): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const raw = value.trim().toLowerCase();
	if (raw.length === 0 || raw.length > 260) {
		throw new Error(`${label} 必须是 1 到 260 个字符的主机名`);
	}
	if (/(?::\/\/|[/?#@;\s])/.test(raw)) {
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

export function expandSandboxCdnCompanionDomains(
	domains: readonly string[],
): string[] {
	return [
		...new Set(
			domains.flatMap((d) => [d, ...(CDN_COMPANION_DOMAINS[d] ?? [])]),
		),
	];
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

/** 三分组分指令收紧的沙箱文档 CSP（纯浏览器安全契约，与 core 保持逐字一致）。 */
export function buildSandboxContentSecurityPolicy(
	input: SandboxCspOptions = {},
): string {
	const mediaDomains = normalizeSandboxDomains(input.media ?? [], "media 域名");
	const cdnDomains = expandSandboxCdnCompanionDomains(
		normalizeSandboxDomains(input.cdn ?? [], "cdn 域名"),
	);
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
		...(input.allowDynamicEval === true ? ["'unsafe-eval'", "blob:"] : []),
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
