import { createHash, randomBytes } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";

/** 默认登录会话有效期：30 天。 */
export const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** 持久化会话文件名，存放在数据库文件同目录（仅保存 token 的 SHA-256 哈希）。 */
export const SESSIONS_FILE_NAME = "sessions.json";

const SESSIONS_FILE_VERSION = 1;
const DEFAULT_MAX_SESSIONS = 512;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

/** 登录会话存储契约：支持内存模式与文件持久化模式。 */
export interface SessionStore {
	create(): string;
	has(token: string): boolean;
	revoke(token: string): boolean;
	size(): number;
	revokeAll(): number;
}

export interface SessionStoreOptions {
	/** 持久化会话文件路径；省略或传 null 时降级为纯内存存储。 */
	readonly filePath?: string | null;
	/** 单个会话有效期（毫秒）；默认 30 天。 */
	readonly ttlMs?: number;
	/** 最多保留的活跃会话数，超出时按创建时间淘汰最旧条目；默认 512。 */
	readonly maxSessions?: number;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
}

interface SessionEntry {
	readonly createdAt: number;
	readonly expiresAt: number;
}

interface PersistedSessionRecord {
	readonly tokenHash: string;
	readonly createdAt: number;
	readonly expiresAt: number;
}

interface PersistedSessionsPayload {
	readonly version: 1;
	readonly sessions: readonly PersistedSessionRecord[];
}

export function hashSessionToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * 按数据库路径推导持久化会话文件路径；内存数据库（如 `:memory:`）返回 null，
 * 自动降级为纯内存会话存储。
 */
export function resolveSessionsFilePath(dbPath: string): string | null {
	const trimmed = dbPath.trim();
	if (
		trimmed.length === 0 ||
		trimmed === ":memory:" ||
		trimmed.toLowerCase().startsWith("file::memory:") ||
		/(?:^|[?&])mode=memory(?:&|$)/i.test(trimmed)
	) {
		return null;
	}
	return path.join(path.dirname(path.resolve(trimmed)), SESSIONS_FILE_NAME);
}

export function createSessionStore(
	options: SessionStoreOptions = {},
): SessionStore {
	const filePath =
		options.filePath === undefined || options.filePath === null
			? null
			: path.resolve(options.filePath);
	const ttlMs = normalizePositiveInt(
		options.ttlMs,
		DEFAULT_SESSION_TTL_MS,
		"session ttlMs",
	);
	const maxSessions = normalizePositiveInt(
		options.maxSessions,
		DEFAULT_MAX_SESSIONS,
		"session maxSessions",
	);
	const now = options.now ?? (() => Date.now());
	const log = options.log;
	const entries = new Map<string, SessionEntry>();

	const pruneExpired = (currentMs: number): boolean => {
		let changed = false;
		for (const [digest, entry] of entries) {
			if (entry.expiresAt <= currentMs) {
				entries.delete(digest);
				changed = true;
			}
		}
		return changed;
	};

	const enforceCapacity = (): boolean => {
		if (entries.size <= maxSessions) return false;
		const ordered = [...entries.entries()].sort(
			(a, b) => a[1].createdAt - b[1].createdAt,
		);
		const removeCount = entries.size - maxSessions;
		for (let i = 0; i < removeCount; i += 1) {
			const victim = ordered[i];
			if (victim !== undefined) {
				entries.delete(victim[0]);
			}
		}
		return removeCount > 0;
	};

	const persist = (): void => {
		if (filePath === null) return;
		const payload: PersistedSessionsPayload = {
			version: SESSIONS_FILE_VERSION,
			sessions: [...entries.entries()].map(([tokenHash, entry]) => ({
				tokenHash,
				createdAt: entry.createdAt,
				expiresAt: entry.expiresAt,
			})),
		};
		atomicWriteRestrictedFile(
			filePath,
			`${JSON.stringify(payload, null, 2)}\n`,
		);
	};

	if (filePath !== null && existsSync(filePath)) {
		const loadedDirty = loadPersistedSessions(filePath, entries, now(), log);
		const trimmed = enforceCapacity();
		if (loadedDirty || trimmed) {
			try {
				persist();
			} catch (error) {
				log?.(
					`会话存储清理回写失败：${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	return {
		create(): string {
			const currentMs = now();
			pruneExpired(currentMs);
			const token = randomBytes(32).toString("hex");
			const digest = hashSessionToken(token);
			entries.set(digest, {
				createdAt: currentMs,
				expiresAt: currentMs + ttlMs,
			});
			enforceCapacity();
			persist();
			return token;
		},

		has(token: string): boolean {
			if (token.length === 0) return false;
			const currentMs = now();
			const digest = hashSessionToken(token);
			const entry = entries.get(digest);
			if (entry === undefined) return false;
			if (entry.expiresAt <= currentMs) {
				entries.delete(digest);
				pruneExpired(currentMs);
				persist();
				return false;
			}
			return true;
		},

		revoke(token: string): boolean {
			const currentMs = now();
			const pruned = pruneExpired(currentMs);
			const removed =
				token.length > 0 ? entries.delete(hashSessionToken(token)) : false;
			if (removed || pruned) {
				persist();
			}
			return removed;
		},

		size(): number {
			const pruned = pruneExpired(now());
			if (pruned) {
				persist();
			}
			return entries.size;
		},

		revokeAll(): number {
			pruneExpired(now());
			const count = entries.size;
			entries.clear();
			if (count > 0 || (filePath !== null && existsSync(filePath))) {
				persist();
			}
			return count;
		},
	};
}

function loadPersistedSessions(
	filePath: string,
	entries: Map<string, SessionEntry>,
	currentMs: number,
	log?: (line: string) => void,
): boolean {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
	} catch (error) {
		log?.(
			`读取持久化会话文件失败，已忽略旧会话：${error instanceof Error ? error.message : String(error)}`,
		);
		return false;
	}
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		(parsed as { version?: unknown }).version !== SESSIONS_FILE_VERSION ||
		!Array.isArray((parsed as { sessions?: unknown }).sessions)
	) {
		log?.("持久化会话文件格式不受支持，已忽略旧会话");
		return false;
	}
	let dirty = false;
	const records = (parsed as { sessions: readonly unknown[] }).sessions;
	for (const item of records) {
		if (typeof item !== "object" || item === null) {
			dirty = true;
			continue;
		}
		const record = item as {
			tokenHash?: unknown;
			createdAt?: unknown;
			expiresAt?: unknown;
		};
		if (
			typeof record.tokenHash !== "string" ||
			!SHA256_HEX_RE.test(record.tokenHash) ||
			typeof record.expiresAt !== "number" ||
			!Number.isFinite(record.expiresAt)
		) {
			dirty = true;
			continue;
		}
		if (record.expiresAt <= currentMs) {
			dirty = true;
			continue;
		}
		const createdAt =
			typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
				? record.createdAt
				: currentMs;
		const normalizedHash = record.tokenHash.toLowerCase();
		const existing = entries.get(normalizedHash);
		if (existing !== undefined) {
			dirty = true;
			if (existing.expiresAt >= record.expiresAt) continue;
		}
		entries.set(normalizedHash, {
			createdAt,
			expiresAt: record.expiresAt,
		});
	}
	return dirty;
}

function atomicWriteRestrictedFile(filePath: string, content: string): void {
	const dir = path.dirname(filePath);
	mkdirSync(dir, { recursive: true });
	const tmpPath = path.join(
		dir,
		`.${path.basename(filePath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
	);
	try {
		writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
		if (process.platform !== "win32") {
			chmodSync(tmpPath, 0o600);
		}
		renameSync(tmpPath, filePath);
	} catch (error) {
		try {
			if (existsSync(tmpPath)) {
				rmSync(tmpPath, { force: true });
			}
		} catch {
			// 临时文件清理失败不掩盖原始写入异常
		}
		throw error;
	}
}

function normalizePositiveInt(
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
