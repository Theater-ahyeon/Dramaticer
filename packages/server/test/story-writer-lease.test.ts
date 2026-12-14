import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { ControlPlaneError } from "../src/control-plane/auth.js";
import { createInMemoryControlPlaneStore } from "../src/control-plane/store.js";
import { ControlPlaneTenantResolver } from "../src/control-plane/tenant-resolver.js";
import { TenantStoryService } from "../src/data-plane/story-service.js";
import { LocalObjectStore } from "../src/storage/object-store.js";

const context = { actor: "user-1", requestId: "req-1" };

async function setup() {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-writer-lease-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const store = createInMemoryControlPlaneStore();
	const org = await store.createOrg({ slug: "lease-org", name: "Lease Org" });
	await store.createTenant({ orgId: org.id, schemaVersion: 1 });
	const tenants = new ControlPlaneTenantResolver({ store, dataDir: dir });
	const objects = new LocalObjectStore(join(dir, "objects"));
	const makeService = (instanceId: string) =>
		new TenantStoryService({
			tenants,
			objects,
			instanceId,
			writerLeaseTtlMs: 30_000,
		});
	return { dir, store, org, makeService };
}

describe("租户库单写者租约", () => {
	it("第二个实例被明确拒绝，释放后可以接管", async () => {
		const { org, makeService } = await setup();
		const first = makeService("instance-a");
		const second = makeService("instance-b");

		const story = await first.create(org.id, "山门", context);
		expect(story.title).toBe("山门");

		const denied = await second
			.create(org.id, "越权写入", context)
			.catch((error: unknown) => error);
		expect(denied).toBeInstanceOf(ControlPlaneError);
		expect((denied as ControlPlaneError).status).toBe(503);
		expect((denied as ControlPlaneError).code).toBe("tenant_unavailable");

		await first.close();
		const taken = await second.create(org.id, "接管写入", context);
		expect(taken.title).toBe("接管写入");
		await second.close();
	});

	it("同一实例重复解析复用租约，不重复递增 fencing token", async () => {
		const { org, store, makeService } = await setup();
		const service = makeService("instance-a");
		await service.create(org.id, "第一次", context);
		await service.create(org.id, "第二次", context);
		const tenant = await store.getTenant(org.id);
		expect(tenant?.leaseOwner).toBe("instance-a");
		expect(tenant?.leaseFencingToken).toBe(1);
		await service.close();
		const released = await store.getTenant(org.id);
		expect(released?.leaseOwner).toBeNull();
		expect(released?.leaseExpiresAt).toBeNull();
	});
});
