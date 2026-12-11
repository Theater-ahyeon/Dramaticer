/** 校验写域前缀列表：允许省略，出现时每项为非空点分隔路径且不重复。 */
export function assertAllowedStatePrefixes(
	value: unknown,
	label: string,
): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) throw new Error(`${label} 必须是数组`);
	const seen = new Set<string>();
	return value.map((item, index) => {
		if (
			typeof item !== "string" ||
			item.trim().length === 0 ||
			item.split(".").some((segment) => segment.length === 0)
		) {
			throw new Error(`${label}[${index}] 必须是非空状态路径前缀`);
		}
		if (seen.has(item)) throw new Error(`${label} 重复声明了 ${item}`);
		seen.add(item);
		return item;
	});
}

/**
 * 声明里的正则写法：`/pattern/flags` 按字面量解析，其余按普通源码解析。
 * 字面量形式让跨行匹配这类需要标志的来源能原样写进 JSON。
 */
export function parseFloorRendererPattern(source: string): RegExp {
	const literal = /^\/([\s\S]+)\/([dgimsuvy]*)$/.exec(source);
	if (literal !== null) {
		try {
			return new RegExp(literal[1] ?? "", literal[2]);
		} catch {
			// 字面量解析失败时按普通源码再试一次，由调用方看到真正的错误。
		}
	}
	return new RegExp(source);
}

/** 沙箱拒绝记录的两类来源：交互桥越权，以及被拦截的联网请求。 */
export const SANDBOX_REJECTION_KINDS = ["bridge", "network"] as const;

export type SandboxRejectionKind = (typeof SANDBOX_REJECTION_KINDS)[number];

export function isSandboxRejectionKind(
	value: unknown,
): value is SandboxRejectionKind {
	return (
		typeof value === "string" &&
		(SANDBOX_REJECTION_KINDS as readonly string[]).includes(value)
	);
}

export interface SandboxRejection {
	readonly id: number;
	readonly storyId: string;
	readonly nodeId: string | null;
	/** 发起调用的渲染器 id。 */
	readonly renderer: string;
	readonly kind: SandboxRejectionKind;
	/** 被拒绝的方法名，或请求的地址。 */
	readonly target: string;
	readonly reason: string;
	readonly createdAt: string;
}

export interface RecordSandboxRejectionInput {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly renderer: string;
	readonly kind: SandboxRejectionKind;
	readonly target: string;
	readonly reason: string;
}

export const SANDBOX_STORAGE_SCOPES = [
	"local",
	"session",
	"chat",
	"message",
	"script",
] as const;

export type SandboxStorageScope = (typeof SANDBOX_STORAGE_SCOPES)[number];

export function isSandboxStorageScope(
	value: unknown,
): value is SandboxStorageScope {
	return (
		typeof value === "string" &&
		(SANDBOX_STORAGE_SCOPES as readonly string[]).includes(value)
	);
}

export const SANDBOX_STORAGE_STORY_QUOTA_BYTES = 2 * 1024 * 1024;

export interface SandboxStorageWriteOptions {
	readonly scopeKind?: SandboxStorageScope;
	readonly nodeId?: string | null;
	readonly scriptId?: string | null;
}

export interface SandboxStorageEntry {
	readonly storyId: string;
	readonly scopeKind: SandboxStorageScope;
	readonly scope: SandboxStorageScope;
	readonly nodeId: string | null;
	readonly scriptId: string | null;
	readonly key: string;
	readonly value: string;
	readonly updatedAt: string;
}
