import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StoryStore } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { ControlPlaneError } from "../src/control-plane/auth.js";
import type { TenantBinding } from "../src/control-plane/tenant-resolver.js";
import { TenantStoryService } from "../src/data-plane/story-service.js";
import { LocalObjectStore } from "../src/storage/object-store.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-quota-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

const context = { actor: "user-1", requestId: "req-1" };

function service(
	maxStorageBytes: number,
	onUploadRollback?: ConstructorParameters<
		typeof TenantStoryService
	>[0]["onUploadRollback"],
) {
	const dir = tempDir();
	const objects = new LocalObjectStore(join(dir, "objects"));
	const stories = new TenantStoryService({
		tenants: {
			resolve: async (orgId: string): Promise<TenantBinding> => ({
				org: {
					id: orgId,
					slug: orgId,
					name: orgId,
					planId: "free",
					region: "local",
					status: "active",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
				tenant: {
					orgId,
					region: "local",
					volumeId: "local",
					schemaVersion: 1,
					status: "ready",
					leaseOwner: null,
					leaseFencingToken: 0,
					leaseExpiresAt: null,
					createdAt: "2026-01-01T00:00:00.000Z",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				databasePath: join(dir, "tenants", orgId, "story.sqlite"),
			}),
		},
		objects,
		maxStorageBytes,
		...(onUploadRollback === undefined ? {} : { onUploadRollback }),
	});
	return { dir, objects, service: stories };
}

describe("租户存储配额", () => {
	it("超出上限的新对象返回 409，重复内容不重复计费", async () => {
		const { service: stories } = service(10);
		const story = await stories.create("org-a", "山门", context);
		const first = new Uint8Array([1, 2, 3, 4, 5, 6]);
		await stories.uploadAsset("org-a", story.id, first, "image/png", context);

		const duplicate = await stories.uploadAsset(
			"org-a",
			story.id,
			first,
			"image/png",
			context,
		);
		expect(duplicate.sha256).toBe(
			(
				await stories.uploadAsset(
					"org-a",
					story.id,
					first,
					"image/png",
					context,
				)
			).sha256,
		);

		const error = await stories
			.uploadAsset(
				"org-a",
				story.id,
				new Uint8Array([9, 9, 9, 9, 9, 9]),
				"image/png",
				context,
			)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ControlPlaneError);
		const typed = error as ControlPlaneError;
		expect(typed.status).toBe(409);
		expect(typed.code).toBe("quota_exceeded");
		expect(typed.details).toEqual({ usedBytes: 6, limitBytes: 10 });
	});

	it("上限为 0 表示不限制", async () => {
		const { service: stories } = service(0);
		const story = await stories.create("org-a", "山门", context);
		for (let index = 0; index < 3; index += 1) {
			await stories.uploadAsset(
				"org-a",
				story.id,
				new Uint8Array([index, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
				"image/png",
				context,
			);
		}
	});

	it("并发上传在写入事务内比较配额，最多只有一个成功", async () => {
		const rollbacks: { cleaned: boolean }[] = [];
		const { service: stories, objects } = service(10, (input) => {
			rollbacks.push(input);
		});
		const story = await stories.create("org-a", "山门", context);
		const results = await Promise.allSettled([
			stories.uploadAsset(
				"org-a",
				story.id,
				new Uint8Array([1, 1, 1, 1, 1, 1]),
				"image/png",
				context,
			),
			stories.uploadAsset(
				"org-a",
				story.id,
				new Uint8Array([2, 2, 2, 2, 2, 2]),
				"image/png",
				context,
			),
		]);
		const fulfilled = results.filter((item) => item.status === "fulfilled");
		const rejected = results.filter(
			(item): item is PromiseRejectedResult => item.status === "rejected",
		);
		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect((rejected[0]?.reason as ControlPlaneError).code).toBe(
			"quota_exceeded",
		);
		expect(rollbacks).toHaveLength(1);
		expect(rollbacks[0]?.cleaned).toBe(true);
		const listing = await objects.list("tenants/org-a", { limit: 100 });
		expect(listing.keys).toHaveLength(1);
	});

	it("相同内容跨故事复用同一存储对象", async () => {
		const { service: stories, objects } = service(0);
		const first = await stories.create("org-a", "山门", context);
		const second = await stories.create("org-a", "后山", context);
		const body = new Uint8Array([1, 2, 3]);
		const left = await stories.uploadAsset(
			"org-a",
			first.id,
			body,
			"image/png",
			context,
		);
		const right = await stories.uploadAsset(
			"org-a",
			second.id,
			body,
			"image/png",
			context,
		);
		expect(right.storageKey).toBe(left.storageKey);
		const listing = await objects.list("tenants/org-a", { limit: 100 });
		expect(listing.keys).toEqual([left.storageKey]);
	});

	it("数据库写入失败时删除刚写入的对象并回调", async () => {
		const rollbacks: {
			storageKey: string;
			sha256: string;
			cleaned: boolean;
		}[] = [];
		const {
			service: stories,
			objects,
			dir,
		} = service(0, (input) => {
			rollbacks.push(input);
		});
		const story = await stories.create("org-a", "山门", context);
		const dbPath = join(dir, "tenants", "org-a", "story.sqlite");
		const raw = StoryStore.open(dbPath);
		raw.uow.run((ports) => {
			ports.sqlite.prepare("DROP TABLE story_assets").run();
		});
		raw.close();

		const body = new Uint8Array([7, 8, 9]);
		await expect(
			stories.uploadAsset("org-a", story.id, body, "image/png", context),
		).rejects.toThrow();
		const sha256 = createHash("sha256").update(body).digest("hex");
		const storageKey = `tenants/org-a/stories/${story.id}/assets/${sha256}`;
		expect(await objects.head(storageKey)).toBeNull();
		expect(rollbacks).toEqual([
			{ storageKey, sha256, cleaned: true, error: expect.any(Error) },
		]);
	});
});
