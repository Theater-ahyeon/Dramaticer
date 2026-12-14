import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, normalize, resolve, sep } from "node:path";

export interface PutObjectOptions {
	readonly contentType?: string;
	readonly metadata?: Readonly<Record<string, string>>;
}

export interface StoredObject {
	readonly key: string;
	readonly size: number;
	readonly contentType: string;
	readonly sha256: string;
	readonly metadata: Readonly<Record<string, string>>;
}

export interface ObjectListing {
	readonly keys: readonly string[];
	readonly nextCursor: string | null;
}

/** 对象存储端口：本地文件、S3 兼容与未来其它后端共用。 */
export interface ObjectStore {
	put(
		key: string,
		body: Uint8Array,
		options?: PutObjectOptions,
	): Promise<StoredObject>;
	get(key: string): Promise<Buffer>;
	head(key: string): Promise<StoredObject | null>;
	delete(key: string): Promise<boolean>;
	list(
		prefix: string,
		options?: { readonly limit?: number; readonly cursor?: string | null },
	): Promise<ObjectListing>;
	presignGet(key: string, expiresSeconds: number): Promise<string | null>;
}

const META_SUFFIX = ".meta.json";

function sha256Hex(body: Uint8Array): string {
	return createHash("sha256").update(body).digest("hex");
}

/** 只允许相对、非穿越、非绝对路径的 key。 */
export function assertSafeObjectKey(key: string): string {
	if (key.length === 0 || key.length > 1_024) {
		throw new Error("对象 key 长度不合法");
	}
	if (key.startsWith("/") || key.includes("\\") || key.includes("\0")) {
		throw new Error("对象 key 不能是绝对路径或包含非法字符");
	}
	const normalized = normalize(key);
	if (
		normalized === "." ||
		normalized === ".." ||
		normalized.startsWith(`..${sep}`) ||
		normalized.includes(`${sep}..${sep}`)
	) {
		throw new Error("对象 key 不能包含路径穿越");
	}
	return normalized.split(sep).join("/");
}

/** 本地文件系统对象存储；适合桌面、单机与测试。 */
export class LocalObjectStore implements ObjectStore {
	readonly #root: string;

	constructor(root: string) {
		this.#root = resolve(root);
		mkdirSync(this.#root, { recursive: true });
	}

	#pathFor(key: string): string {
		const safe = assertSafeObjectKey(key);
		const path = resolve(join(this.#root, safe));
		if (path !== this.#root && !path.startsWith(`${this.#root}${sep}`)) {
			throw new Error("对象路径越界");
		}
		return path;
	}

	async put(
		key: string,
		body: Uint8Array,
		options: PutObjectOptions = {},
	): Promise<StoredObject> {
		const path = this.#pathFor(key);
		const directory = dirname(path);
		mkdirSync(directory, { recursive: true });
		const temp = join(directory, `.${randomUUID()}.tmp`);
		try {
			writeFileSync(temp, body);
			renameSync(temp, path);
		} finally {
			rmSync(temp, { force: true });
		}
		const stored: StoredObject = {
			key: assertSafeObjectKey(key),
			size: body.byteLength,
			contentType: options.contentType ?? "application/octet-stream",
			sha256: sha256Hex(body),
			metadata: options.metadata ?? {},
		};
		writeFileSync(`${path}${META_SUFFIX}`, JSON.stringify(stored), "utf8");
		return stored;
	}

	async get(key: string): Promise<Buffer> {
		return readFileSync(this.#pathFor(key));
	}

	async head(key: string): Promise<StoredObject | null> {
		const path = this.#pathFor(key);
		if (!existsSync(path)) return null;
		const metaPath = `${path}${META_SUFFIX}`;
		if (existsSync(metaPath)) {
			try {
				const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as unknown;
				if (typeof parsed === "object" && parsed !== null) {
					return parsed as StoredObject;
				}
			} catch {
				// 元数据损坏时按真实文件重新计算。
			}
		}
		const body = readFileSync(path);
		return {
			key: assertSafeObjectKey(key),
			size: statSync(path).size,
			contentType: "application/octet-stream",
			sha256: sha256Hex(body),
			metadata: {},
		};
	}

	async delete(key: string): Promise<boolean> {
		const path = this.#pathFor(key);
		if (!existsSync(path)) return false;
		rmSync(path, { force: true });
		rmSync(`${path}${META_SUFFIX}`, { force: true });
		return true;
	}

	async list(
		prefix: string,
		options: { readonly limit?: number; readonly cursor?: string | null } = {},
	): Promise<ObjectListing> {
		const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
		const keys: string[] = [];
		const walk = (directory: string, relative: string): void => {
			if (!existsSync(directory)) return;
			const entries = readdirSync(directory);
			for (const name of entries) {
				const path = join(directory, name);
				const next = relative.length === 0 ? name : `${relative}/${name}`;
				if (statSync(path).isDirectory()) {
					walk(path, next);
				} else if (!name.endsWith(META_SUFFIX) && next.startsWith(prefix)) {
					keys.push(next);
				}
			}
		};
		walk(this.#root, "");
		keys.sort();
		const start =
			options.cursor === null || options.cursor === undefined
				? 0
				: keys.findIndex((key) => key > (options.cursor as string));
		const offset = start < 0 ? keys.length : start;
		const page = keys.slice(offset, offset + limit);
		return {
			keys: page,
			nextCursor:
				page.length === limit ? (page[page.length - 1] ?? null) : null,
		};
	}

	async presignGet(
		_key: string,
		_expiresSeconds: number,
	): Promise<string | null> {
		return null;
	}
}
