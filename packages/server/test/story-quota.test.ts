import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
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

function service(maxStorageBytes: number) {
	const dir = tempDir();
	return {
		dir,
		service: new TenantStoryService({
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
			objects: new LocalObjectStore(join(dir, "objects")),
			maxStorageBytes,
		}),
	};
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
});
