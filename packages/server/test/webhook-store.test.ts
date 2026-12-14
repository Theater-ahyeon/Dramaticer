import { newDb } from "pg-mem";
import { describe, expect, it } from "vitest";
import {
	AesGcmWebhookSecretCipher,
	type ControlPlaneDatabase,
	type ControlPlaneStore,
	type PgPoolLike,
	type WebhookEndpointRecord,
	applyControlPlaneMigrations,
	createInMemoryControlPlaneStore,
	createPostgresControlPlaneDatabase,
	createPostgresControlPlaneStore,
	parseWebhookSecretKeys,
} from "../src/index.js";

const KEY = Buffer.alloc(32, 3).toString("base64url");
const cipher = new AesGcmWebhookSecretCipher(
	parseWebhookSecretKeys(`k1=${KEY}`),
);

interface Fixture {
	readonly name: string;
	readonly db: ControlPlaneDatabase;
	readonly store: ControlPlaneStore;
}

async function fixtures(): Promise<readonly Fixture[]> {
	const memory = newDb({ noAstCoverageCheck: true });
	const adapter = memory.adapters.createPg();
	const pool = new adapter.Pool();
	const db = createPostgresControlPlaneDatabase(pool as unknown as PgPoolLike);
	await applyControlPlaneMigrations(db);
	return [
		{ name: "内存", db, store: createInMemoryControlPlaneStore() },
		{ name: "Postgres", db, store: createPostgresControlPlaneStore(db) },
	];
}

async function seeded(fixture: Fixture): Promise<{
	readonly orgId: string;
	readonly endpoint: WebhookEndpointRecord;
}> {
	const org = await fixture.store.createOrg({
		slug: `wh-${fixture.name}-${Math.random()}`,
		name: "Webhook Org",
	});
	const endpointId = crypto.randomUUID();
	const encrypted = await cipher.encrypt("whsec_super_secret_value", {
		orgId: org.id,
		endpointId,
	});
	const endpoint = await fixture.store.createWebhookEndpoint({
		id: endpointId,
		orgId: org.id,
		url: "https://example.org/hooks/dramaticer",
		secretCiphertext: encrypted.ciphertext,
		secretKeyId: encrypted.keyId,
		secretLast4: encrypted.last4,
	});
	return { orgId: org.id, endpoint };
}

describe.each(["内存", "Postgres"])("webhook 订阅仓储（%s）", (name) => {
	it("创建、读取、列举与停用，且密文可按绑定解密", async () => {
		const fixture = (await fixtures()).find((item) => item.name === name);
		if (fixture === undefined) throw new Error("fixture 缺失");
		const { orgId, endpoint } = await seeded(fixture);
		expect(endpoint.enabled).toBe(true);
		expect(endpoint.secretLast4).toBe("alue");
		expect(endpoint.disabledAt).toBeNull();

		const listed = await fixture.store.listWebhookEndpoints(orgId);
		expect(listed.map((item) => item.id)).toEqual([endpoint.id]);
		expect(JSON.stringify(listed)).not.toContain("whsec_super_secret_value");

		const secrets = await fixture.store.listWebhookEndpointSecrets(orgId);
		expect(secrets).toHaveLength(1);
		expect(
			await cipher.decrypt(
				secrets[0]?.secretCiphertext ?? "",
				secrets[0]?.secretKeyId ?? "",
				{ orgId, endpointId: endpoint.id },
			),
		).toBe("whsec_super_secret_value");

		const disabled = await fixture.store.disableWebhookEndpoint(
			orgId,
			endpoint.id,
		);
		expect(disabled?.enabled).toBe(false);
		expect(disabled?.disabledAt).not.toBeNull();
		expect(await fixture.store.listWebhookEndpoints(orgId)).toHaveLength(0);
		expect(
			await fixture.store.listWebhookEndpoints(orgId, {
				includeDisabled: true,
			}),
		).toHaveLength(1);
		expect(await fixture.store.listWebhookEndpointSecrets(orgId)).toHaveLength(
			0,
		);
		expect(
			await fixture.store.disableWebhookEndpoint(orgId, endpoint.id),
		).toBeNull();

		const reenabled = await fixture.store.enableWebhookEndpoint(
			orgId,
			endpoint.id,
		);
		expect(reenabled?.enabled).toBe(true);
		expect(reenabled?.disabledAt).toBeNull();
		const foreign = await fixture.store.createOrg({
			slug: `enable-foreign-${Math.random()}`,
			name: "Foreign",
		});
		expect(
			await fixture.store.enableWebhookEndpoint(foreign.id, endpoint.id),
		).toBeNull();
	});

	it("订阅按组织隔离，跨组织读取与停用不可见", async () => {
		const fixture = (await fixtures()).find((item) => item.name === name);
		if (fixture === undefined) throw new Error("fixture 缺失");
		const { orgId, endpoint } = await seeded(fixture);
		const other = await fixture.store.createOrg({
			slug: `other-${fixture.name}-${Math.random()}`,
			name: "Other",
		});
		expect(
			await fixture.store.getWebhookEndpoint(other.id, endpoint.id),
		).toBeNull();
		expect(
			await fixture.store.disableWebhookEndpoint(other.id, endpoint.id),
		).toBeNull();
		expect(await fixture.store.listWebhookEndpoints(other.id)).toHaveLength(0);
		expect(
			await fixture.store.listWebhookEndpointSecrets(other.id),
		).toHaveLength(0);
		expect(
			(await fixture.store.getWebhookEndpoint(orgId, endpoint.id))?.orgId,
		).toBe(orgId);
	});

	it("投递记录按端点+事件累加尝试次数并保留最后错误", async () => {
		const fixture = (await fixtures()).find((item) => item.name === name);
		if (fixture === undefined) throw new Error("fixture 缺失");
		const { orgId, endpoint } = await seeded(fixture);
		const first = await fixture.store.recordWebhookDelivery({
			orgId,
			endpointId: endpoint.id,
			eventId: "evt-1",
			kind: "webhook",
			status: "failed",
			lastStatusCode: 500,
			lastError: "接收方返回 500",
		});
		expect(first.attempts).toBe(1);
		expect(first.status).toBe("failed");
		expect(first.lastStatusCode).toBe(500);

		const second = await fixture.store.recordWebhookDelivery({
			orgId,
			endpointId: endpoint.id,
			eventId: "evt-1",
			kind: "webhook",
			status: "delivered",
			lastStatusCode: 204,
			lastError: null,
		});
		expect(second.id).toBe(first.id);
		expect(second.attempts).toBe(2);
		expect(second.status).toBe("delivered");
		expect(second.lastStatusCode).toBe(204);
		expect(second.lastError).toBeNull();

		const other = await fixture.store.createOrg({
			slug: `delivery-other-${Math.random()}`,
			name: "Other",
		});
		expect(
			await fixture.store.listWebhookDeliveries(other.id, endpoint.id),
		).toHaveLength(0);
		const listed = await fixture.store.listWebhookDeliveries(
			orgId,
			endpoint.id,
		);
		expect(listed).toHaveLength(1);
		expect(listed[0]?.id).toBe(first.id);
		expect(
			await fixture.store.getWebhookDelivery(orgId, endpoint.id, first.id),
		).toMatchObject({ id: first.id, eventId: "evt-1" });
		expect(
			await fixture.store.getWebhookDelivery(other.id, endpoint.id, first.id),
		).toBeNull();
		expect(
			await fixture.store.getWebhookDelivery(
				orgId,
				endpoint.id,
				"missing-delivery",
			),
		).toBeNull();

		expect(
			await fixture.store.countConsecutiveWebhookFailures(orgId, endpoint.id),
		).toBe(0);
		const failedTwo = await fixture.store.recordWebhookDelivery({
			orgId,
			endpointId: endpoint.id,
			eventId: "evt-2",
			kind: "webhook",
			status: "failed",
			lastError: "500",
		});
		expect(failedTwo.attempts).toBe(1);
		await fixture.store.recordWebhookDelivery({
			orgId,
			endpointId: endpoint.id,
			eventId: "evt-3",
			kind: "webhook",
			status: "failed",
			lastError: "500",
		});
		expect(
			await fixture.store.countConsecutiveWebhookFailures(orgId, endpoint.id),
		).toBe(2);
		expect(
			await fixture.store.countConsecutiveWebhookFailures(
				orgId,
				endpoint.id,
				1,
			),
		).toBe(1);
	});
});
