import type { OutboxEvent } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import {
	AesGcmWebhookSecretCipher,
	type ControlPlaneStore,
	StoreWebhookTarget,
	createInMemoryControlPlaneStore,
	parseWebhookSecretKeys,
	signWebhookPayload,
} from "../src/index.js";

const KEY = Buffer.alloc(32, 5).toString("base64url");
const cipher = new AesGcmWebhookSecretCipher(
	parseWebhookSecretKeys(`k1=${KEY}`),
);

function event(id = "evt-1"): OutboxEvent {
	return {
		id,
		kind: "webhook",
		payload: '{"type":"story.created"}',
		idempotencyKey: `idem-${id}`,
		attempts: 0,
		nextAttemptAt: null,
		createdAt: new Date(0).toISOString(),
		deliveredAt: null,
		deadLetteredAt: null,
		lastError: null,
	};
}

async function seed(
	store: ControlPlaneStore,
	url = "https://example.org/hooks",
): Promise<{ orgId: string; endpointId: string; secret: string }> {
	const org = await store.createOrg({
		slug: `hook-${Math.random()}`,
		name: "Hooks",
	});
	const endpointId = crypto.randomUUID();
	const secret = "whsec_target_test_secret";
	const encrypted = cipher.encrypt(secret, { orgId: org.id, endpointId });
	await store.createWebhookEndpoint({
		id: endpointId,
		orgId: org.id,
		url,
		secretCiphertext: encrypted.ciphertext,
		secretKeyId: encrypted.keyId,
		secretLast4: encrypted.last4,
	});
	return { orgId: org.id, endpointId, secret };
}

describe("持久化 webhook 投递", () => {
	it("按订阅解密密钥、签名投递并记录成功", async () => {
		const store = createInMemoryControlPlaneStore();
		const { orgId, endpointId, secret } = await seed(store);
		const requests: { url: string; init: RequestInit }[] = [];
		const target = new StoreWebhookTarget({
			port: store,
			cipher,
			now: () => 1_700_000_000_000,
			fetchImpl: async (url, init) => {
				requests.push({ url, init });
				return new Response(null, { status: 204 });
			},
		});
		await target.deliver(orgId, event());

		expect(requests).toHaveLength(1);
		const headers = requests[0]?.init.headers as Record<string, string>;
		expect(headers["x-dramaticer-event"]).toBe("webhook");
		expect(headers["x-dramaticer-timestamp"]).toBe("1700000000");
		expect(headers["x-dramaticer-signature"]).toBe(
			signWebhookPayload(secret, "1700000000", event().payload),
		);
		expect(headers.authorization).toBeUndefined();

		const deliveries = await store.listWebhookDeliveries(orgId, endpointId);
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]?.status).toBe("delivered");
		expect(deliveries[0]?.attempts).toBe(1);
	});

	it("失败按事件累加尝试次数并抛错交给派发器重试", async () => {
		const store = createInMemoryControlPlaneStore();
		const { orgId, endpointId } = await seed(store);
		const target = new StoreWebhookTarget({
			port: store,
			cipher,
			fetchImpl: async () => new Response("busy", { status: 503 }),
		});
		await expect(target.deliver(orgId, event())).rejects.toThrow(
			"webhook 投递失败",
		);
		await expect(target.deliver(orgId, event())).rejects.toThrow(
			"webhook 投递失败",
		);

		const deliveries = await store.listWebhookDeliveries(orgId, endpointId);
		expect(deliveries).toHaveLength(1);
		expect(deliveries[0]?.status).toBe("failed");
		expect(deliveries[0]?.attempts).toBe(2);
		expect(deliveries[0]?.lastStatusCode).toBe(503);
	});

	it("停用订阅后不再投递，失败信息脱敏且保留在记录里", async () => {
		const store = createInMemoryControlPlaneStore();
		const { orgId, endpointId } = await seed(store);
		let calls = 0;
		const target = new StoreWebhookTarget({
			port: store,
			cipher,
			fetchImpl: async () => {
				calls += 1;
				throw new Error("connect ECONNREFUSED 10.0.0.1:443");
			},
		});
		await expect(target.deliver(orgId, event())).rejects.toThrow(
			"ECONNREFUSED",
		);
		expect(calls).toBe(1);
		const failed = await store.listWebhookDeliveries(orgId, endpointId);
		expect(failed[0]?.lastError).toContain("ECONNREFUSED");
		expect(failed[0]?.lastStatusCode).toBeNull();

		await store.disableWebhookEndpoint(orgId, endpointId);
		await expect(
			target.deliver(orgId, event("evt-2")),
		).resolves.toBeUndefined();
		expect(calls).toBe(1);
	});

	it("多订阅中任一失败即抛错，其余成功仍写记录", async () => {
		const store = createInMemoryControlPlaneStore();
		const org = await store.createOrg({ slug: "multi", name: "Multi" });
		const endpoints: string[] = [];
		for (const [index, url] of [
			"https://example.org/ok",
			"https://example.org/bad",
		].entries()) {
			const endpointId = crypto.randomUUID();
			const encrypted = cipher.encrypt(`whsec_multi_${index}`, {
				orgId: org.id,
				endpointId,
			});
			await store.createWebhookEndpoint({
				id: endpointId,
				orgId: org.id,
				url: url ?? "",
				secretCiphertext: encrypted.ciphertext,
				secretKeyId: encrypted.keyId,
				secretLast4: encrypted.last4,
			});
			endpoints.push(endpointId);
		}
		const target = new StoreWebhookTarget({
			port: store,
			cipher,
			fetchImpl: async (url) =>
				url.endsWith("/ok")
					? new Response(null, { status: 200 })
					: new Response("no", { status: 410 }),
		});
		await expect(target.deliver(org.id, event())).rejects.toThrow(
			"webhook 投递失败",
		);
		const ok = await store.listWebhookDeliveries(org.id, endpoints[0] ?? "");
		const bad = await store.listWebhookDeliveries(org.id, endpoints[1] ?? "");
		expect(ok[0]?.status).toBe("delivered");
		expect(bad[0]?.status).toBe("failed");
	});
});
