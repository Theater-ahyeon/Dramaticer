import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
	type Story,
	StoryStore,
	appendStoryAudit,
	attachStoryAsset,
	findObjectRefBySha,
	findStoryAsset,
	listStoryAssets,
	listStoryAudit,
	tenantStorageUsage,
	upsertObjectRef,
} from "@dramaticer/core";
import { ControlPlaneError } from "../control-plane/auth.js";
import type { TenantBinding } from "../control-plane/tenant-resolver.js";
import type { ObjectStore } from "../storage/object-store.js";

export interface TenantStoryAuditContext {
	readonly actor: string;
	readonly requestId: string;
}

export interface TenantStoryServiceOptions {
	readonly tenants: {
		resolve(orgId: string): Promise<TenantBinding>;
	};
	readonly objects: ObjectStore;
	/** 同时打开的租户库上限；超出时关闭最早打开的一个。 */
	readonly maxOpenTenants?: number;
	/** 租户对象总字节上限；0 表示不限制。 */
	readonly maxStorageBytes?: number;
	/** 对象已写入但数据库提交失败时的清理回调；用于记录是否回滚成功。 */
	readonly onUploadRollback?: (input: {
		readonly storageKey: string;
		readonly sha256: string;
		readonly cleaned: boolean;
		readonly error: unknown;
	}) => void;
}

export interface StoryAsset {
	readonly id: string;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly mime: string;
	readonly storageKey: string;
	readonly createdAt: string;
}

/** 只接受浏览器可直接安全渲染或明确下载的媒体类型；SVG 可执行脚本，明确排除。 */
const SAFE_ASSET_MIME_PREFIXES = ["audio/", "video/"] as const;
const SAFE_ASSET_MIME_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
	"image/avif",
	"application/json",
	"application/pdf",
	"text/plain",
]);

function assertAssetMime(mime: string): void {
	const normalized = (mime.split(";")[0] ?? "").trim().toLowerCase();
	if (
		SAFE_ASSET_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
		SAFE_ASSET_MIME_TYPES.has(normalized)
	) {
		return;
	}
	throw new ControlPlaneError(400, "bad_request", `不支持的对象类型：${mime}`);
}

function digest(story: Story | null): string | null {
	if (story === null) return null;
	return createHash("sha256")
		.update(
			JSON.stringify({
				id: story.id,
				title: story.title,
				createdAt: story.createdAt,
				cardId: story.cardId ?? null,
			}),
		)
		.digest("hex");
}

/** 按组织解析租户库并执行故事读写；故事审计写入租户库的 `story_audit`。 */
export class TenantStoryService {
	readonly #tenants: TenantStoryServiceOptions["tenants"];
	readonly #objects: ObjectStore;
	readonly #maxOpenTenants: number;
	readonly #maxStorageBytes: number;
	readonly #onUploadRollback: TenantStoryServiceOptions["onUploadRollback"];
	readonly #stores = new Map<string, StoryStore>();

	constructor(options: TenantStoryServiceOptions) {
		this.#tenants = options.tenants;
		this.#objects = options.objects;
		this.#maxOpenTenants = Math.max(1, options.maxOpenTenants ?? 16);
		this.#maxStorageBytes = Math.max(0, options.maxStorageBytes ?? 0);
		this.#onUploadRollback = options.onUploadRollback;
	}

	async #storeFor(orgId: string): Promise<StoryStore> {
		const binding = await this.#tenants.resolve(orgId);
		const existing = this.#stores.get(binding.databasePath);
		if (existing !== undefined) {
			// 重新插入以维持最近使用顺序。
			this.#stores.delete(binding.databasePath);
			this.#stores.set(binding.databasePath, existing);
			return existing;
		}
		mkdirSync(dirname(binding.databasePath), { recursive: true });
		const store = StoryStore.open(binding.databasePath);
		this.#stores.set(binding.databasePath, store);
		while (this.#stores.size > this.#maxOpenTenants) {
			const oldest = this.#stores.keys().next().value;
			if (oldest === undefined) break;
			this.#stores.get(oldest)?.close();
			this.#stores.delete(oldest);
		}
		return store;
	}

	#recordAudit(
		store: StoryStore,
		storyId: string,
		context: TenantStoryAuditContext,
		action: string,
		before: Story | null,
		after: Story | null,
	): void {
		store.uow.run((ports) => {
			appendStoryAudit(ports.sqlite, {
				storyId,
				actor: context.actor,
				action,
				target: `story:${storyId}`,
				beforeHash: digest(before),
				afterHash: digest(after),
				requestId: context.requestId,
			});
		});
	}

	async create(
		orgId: string,
		title: string,
		context: TenantStoryAuditContext,
	): Promise<Story> {
		const store = await this.#storeFor(orgId);
		const story = store.createStory({ title });
		this.#recordAudit(store, story.id, context, "story.create", null, story);
		return story;
	}

	async list(orgId: string): Promise<readonly Story[]> {
		const store = await this.#storeFor(orgId);
		return [...store.listStories()].sort((left, right) => {
			if (left.createdAt !== right.createdAt) {
				return left.createdAt < right.createdAt ? 1 : -1;
			}
			return left.id < right.id ? 1 : -1;
		});
	}

	/** 租户已登记对象的总字节与数量；用于用量接口与配额展示。 */
	async storageUsage(
		orgId: string,
	): Promise<{ readonly bytes: number; readonly objects: number }> {
		const store = await this.#storeFor(orgId);
		return store.uow.run((ports) => tenantStorageUsage(ports.sqlite));
	}

	async get(orgId: string, storyId: string): Promise<Story> {
		const store = await this.#storeFor(orgId);
		const story = store.getStory(storyId);
		if (story === null) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		return story;
	}

	async rename(
		orgId: string,
		storyId: string,
		title: string,
		context: TenantStoryAuditContext,
	): Promise<Story> {
		const store = await this.#storeFor(orgId);
		const before = store.getStory(storyId);
		if (before === null) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		const after = store.updateStoryTitle(storyId, title);
		this.#recordAudit(store, storyId, context, "story.update", before, after);
		return after;
	}

	async archive(
		orgId: string,
		storyId: string,
		context: TenantStoryAuditContext,
	): Promise<void> {
		const store = await this.#storeFor(orgId);
		const before = store.getStory(storyId);
		if (before === null) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		store.archiveStory(storyId);
		this.#recordAudit(store, storyId, context, "story.archive", before, null);
	}

	async uploadAsset(
		orgId: string,
		storyId: string,
		body: Uint8Array,
		mime: string,
		context: TenantStoryAuditContext,
	): Promise<StoryAsset> {
		assertAssetMime(mime);
		const store = await this.#storeFor(orgId);
		if (store.getStory(storyId) === null) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		const sha256 = createHash("sha256").update(body).digest("hex");
		const existingRef = store.uow.run((ports) =>
			findObjectRefBySha(ports.sqlite, sha256),
		);
		if (existingRef === null && this.#maxStorageBytes > 0) {
			const usage = store.uow.run((ports) => tenantStorageUsage(ports.sqlite));
			if (usage.bytes + body.byteLength > this.#maxStorageBytes) {
				throw new ControlPlaneError(
					409,
					"quota_exceeded",
					"租户对象存储配额已用尽",
					{ usedBytes: usage.bytes, limitBytes: this.#maxStorageBytes },
				);
			}
		}
		const storageKey = `tenants/${orgId}/stories/${storyId}/assets/${sha256}`;
		let stored: {
			key: string;
			size: number;
			contentType: string;
			sha256: string;
		};
		let created = false;
		if (existingRef === null) {
			stored = await this.#objects.put(storageKey, body, {
				contentType: mime,
			});
			created = true;
		} else {
			stored = {
				key: existingRef.storageKey,
				size: existingRef.sizeBytes,
				contentType: existingRef.mime,
				sha256: existingRef.sha256,
			};
		}
		let record: ReturnType<typeof attachStoryAsset>;
		try {
			record = store.uow.run((ports) => {
				const ref = upsertObjectRef(ports.sqlite, {
					sha256: stored.sha256,
					sizeBytes: stored.size,
					mime: stored.contentType,
					storageKey: stored.key,
				});
				const asset = attachStoryAsset(ports.sqlite, {
					storyId,
					objectRefId: ref.id,
				});
				appendStoryAudit(ports.sqlite, {
					storyId,
					actor: context.actor,
					action: "story.asset_add",
					target: `object:${ref.id}`,
					afterHash: ref.sha256,
					requestId: context.requestId,
				});
				return asset;
			});
		} catch (error) {
			let cleaned = false;
			if (created) {
				try {
					await this.#objects.delete(stored.key);
					cleaned = true;
				} catch {
					cleaned = false;
				}
			}
			this.#onUploadRollback?.({
				storageKey: stored.key,
				sha256,
				cleaned,
				error,
			});
			throw error;
		}
		return {
			id: record.objectRefId,
			sha256: record.sha256,
			sizeBytes: record.sizeBytes,
			mime: record.mime,
			storageKey: record.storageKey,
			createdAt: record.attachedAt,
		};
	}

	async listAssets(
		orgId: string,
		storyId: string,
	): Promise<readonly StoryAsset[]> {
		const store = await this.#storeFor(orgId);
		if (store.getStory(storyId) === null) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		return store.uow
			.run((ports) => listStoryAssets(ports.sqlite, storyId))
			.map((asset) => ({
				id: asset.objectRefId,
				sha256: asset.sha256,
				sizeBytes: asset.sizeBytes,
				mime: asset.mime,
				storageKey: asset.storageKey,
				createdAt: asset.attachedAt,
			}));
	}

	async getAssetBody(
		orgId: string,
		storyId: string,
		assetId: string,
	): Promise<{ asset: StoryAsset; body: Buffer }> {
		const store = await this.#storeFor(orgId);
		if (store.getStory(storyId) === null) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		const asset = store.uow.run((ports) =>
			findStoryAsset(ports.sqlite, storyId, assetId),
		);
		if (asset === null) {
			throw new ControlPlaneError(404, "not_found", "对象不存在");
		}
		let body: Buffer;
		try {
			body = await this.#objects.get(asset.storageKey);
		} catch {
			throw new ControlPlaneError(404, "not_found", "对象内容不存在");
		}
		return {
			asset: {
				id: asset.objectRefId,
				sha256: asset.sha256,
				sizeBytes: asset.sizeBytes,
				mime: asset.mime,
				storageKey: asset.storageKey,
				createdAt: asset.attachedAt,
			},
			body,
		};
	}

	async listAudit(
		orgId: string,
		storyId: string,
	): Promise<
		readonly {
			readonly id: string;
			readonly storyId: string;
			readonly actor: string;
			readonly action: string;
			readonly target: string | null;
			readonly beforeHash: string | null;
			readonly afterHash: string | null;
			readonly requestId: string | null;
			readonly createdAt: string;
		}[]
	> {
		const store = await this.#storeFor(orgId);
		const exists = store.uow.run((ports) =>
			ports.sqlite
				.prepare("SELECT 1 AS found FROM stories WHERE id = ?")
				.get(storyId),
		);
		if (exists === undefined) {
			throw new ControlPlaneError(404, "not_found", "故事不存在");
		}
		return store.uow.run((ports) =>
			listStoryAudit(ports.sqlite, storyId, { limit: 500 }),
		);
	}

	close(): void {
		for (const store of this.#stores.values()) {
			store.close();
		}
		this.#stores.clear();
	}
}
