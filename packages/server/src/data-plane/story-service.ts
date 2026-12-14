import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
	type Story,
	StoryStore,
	appendStoryAudit,
	listStoryAudit,
} from "@dramaticer/core";
import { ControlPlaneError } from "../control-plane/auth.js";
import type { TenantBinding } from "../control-plane/tenant-resolver.js";

export interface TenantStoryAuditContext {
	readonly actor: string;
	readonly requestId: string;
}

export interface TenantStoryServiceOptions {
	readonly tenants: {
		resolve(orgId: string): Promise<TenantBinding>;
	};
	/** 同时打开的租户库上限；超出时关闭最早打开的一个。 */
	readonly maxOpenTenants?: number;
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
	readonly #maxOpenTenants: number;
	readonly #stores = new Map<string, StoryStore>();

	constructor(options: TenantStoryServiceOptions) {
		this.#tenants = options.tenants;
		this.#maxOpenTenants = Math.max(1, options.maxOpenTenants ?? 16);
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
