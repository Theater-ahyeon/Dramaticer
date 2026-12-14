import { createHash } from "node:crypto";

export interface IdempotencyRecord {
	readonly scope: string;
	readonly key: string;
	readonly requestHash: string;
	readonly status: "in_progress" | "completed";
	readonly responseStatus: number | null;
	readonly responseBody: unknown;
	readonly expiresAt: number;
}

export type IdempotencyBegin =
	| { readonly kind: "new" }
	| { readonly kind: "replay"; readonly record: IdempotencyRecord }
	| {
			readonly kind: "conflict";
			readonly reason: "hash_mismatch" | "in_progress";
	  };

export interface IdempotencyStoreOptions {
	readonly now?: () => number;
	readonly ttlMs?: number;
	readonly maxEntries?: number;
}

/** 幂等存储契约；内存实现同步，Postgres 实现返回 Promise，调用方统一 await。 */
export interface IdempotencyStore {
	begin(
		scope: string,
		key: string,
		requestHash: string,
	): IdempotencyBegin | Promise<IdempotencyBegin>;
	complete(
		scope: string,
		key: string,
		responseStatus: number,
		responseBody: unknown,
	): void | Promise<void>;
	fail(scope: string, key: string): void | Promise<void>;
}

const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

export function assertIdempotencyKey(key: string): string {
	if (!KEY_PATTERN.test(key)) {
		throw new Error("Idempotency-Key 只允许 1-200 个字母、数字与 . _ : -");
	}
	return key;
}

/** 请求指纹：方法与路径加入哈希，避免同一 key 被不同接口复用。 */
export function hashIdempotentRequest(
	method: string,
	path: string,
	body: unknown,
): string {
	const canonical = stableStringify(body);
	return createHash("sha256")
		.update(`${method.toUpperCase()} ${path}\n${canonical}`)
		.digest("hex");
}

export function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) {
		return `[${value.map((item) => stableStringify(item)).join(",")}]`;
	}
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
		.join(",")}}`;
}

/**
 * 内存幂等存储：本地与单实例使用；生产以控制面 `idempotency_keys` 表实现同一语义。
 * 同 key 并发请求会得到 409，而不是重复执行写操作。
 */
export class InMemoryIdempotencyStore implements IdempotencyStore {
	readonly #records = new Map<string, IdempotencyRecord>();
	readonly #now: () => number;
	readonly #ttlMs: number;
	readonly #maxEntries: number;

	constructor(options: IdempotencyStoreOptions = {}) {
		this.#now = options.now ?? (() => Date.now());
		this.#ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1_000;
		this.#maxEntries = options.maxEntries ?? 10_000;
	}

	#id(scope: string, key: string): string {
		return `${scope}\u0000${key}`;
	}

	begin(scope: string, key: string, requestHash: string): IdempotencyBegin {
		this.#sweep();
		const id = this.#id(scope, key);
		const existing = this.#records.get(id);
		if (existing !== undefined && existing.expiresAt <= this.#now()) {
			this.#records.delete(id);
		}
		const current = this.#records.get(id);
		if (current === undefined) {
			this.#records.set(id, {
				scope,
				key,
				requestHash,
				status: "in_progress",
				responseStatus: null,
				responseBody: null,
				expiresAt: this.#now() + this.#ttlMs,
			});
			return { kind: "new" };
		}
		if (current.requestHash !== requestHash) {
			return { kind: "conflict", reason: "hash_mismatch" };
		}
		if (current.status === "in_progress") {
			return { kind: "conflict", reason: "in_progress" };
		}
		return { kind: "replay", record: current };
	}

	complete(
		scope: string,
		key: string,
		responseStatus: number,
		responseBody: unknown,
	): void {
		const id = this.#id(scope, key);
		const existing = this.#records.get(id);
		if (existing === undefined) return;
		this.#records.set(id, {
			...existing,
			status: "completed",
			responseStatus,
			responseBody,
			expiresAt: this.#now() + this.#ttlMs,
		});
		if (this.#records.size > this.#maxEntries) this.#sweep(true);
	}

	fail(scope: string, key: string): void {
		this.#records.delete(this.#id(scope, key));
	}

	#sweep(force = false): void {
		if (!force && this.#records.size < this.#maxEntries) return;
		const now = this.#now();
		for (const [id, record] of this.#records) {
			if (record.expiresAt <= now) this.#records.delete(id);
		}
		if (this.#records.size <= this.#maxEntries) return;
		for (const id of this.#records.keys()) {
			this.#records.delete(id);
			if (this.#records.size <= this.#maxEntries) break;
		}
	}
}
