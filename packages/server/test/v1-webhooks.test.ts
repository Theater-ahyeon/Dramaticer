import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { dirname, join } from "node:path";
import {
	StoryStore,
	appendOutboxEvent,
	listPendingOutboxEvents,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	InMemoryTelemetry,
	type V1Runtime,
	createV1Runtime,
	handleV1Request,
} from "../src/index.js";

const PASSWORD = "correct-horse-battery";
const SECRET = "v1-webhook-test-secret-0123456789abcdef";
const WEBHOOK_KEY = Buffer.alloc(32, 9).toString("base64url");
const WEBHOOK_KEYS = `k1=${WEBHOOK_KEY}`;

interface App {
	readonly runtime: V1Runtime;
	readonly origin: string;
	readonly server: Server;
}

async function startApp(
	env: Readonly<Record<string, string | undefined>> = {},
): Promise<App> {
	const dataDir = mkdtempSync(join(import.meta.dirname, ".tmp-v1-webhook-"));
	const runtime = createV1Runtime({
		dataDir,
		tokenSecret: SECRET,
		env,
		version: "1.2.3",
		telemetry: new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null }),
	});
	const app: App = {
		runtime,
		origin: "",
		server: createServer((req, res) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			void handleV1Request(req, res, url, req.method ?? "GET", runtime);
		}),
	};
	await new Promise<void>((resolve) =>
		app.server.listen(0, "127.0.0.1", resolve),
	);
	const address = app.server.address();
	if (address === null || typeof address === "string") {
		throw new Error("测试服务没有监听端口");
	}
	const origin = `http://127.0.0.1:${address.port}`;
	onTestFinished(async () => {
		await new Promise<void>((resolve) => app.server.close(() => resolve()));
		await runtime.close();
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
	});
	return Object.assign(app, { origin });
}

function jsonInit(method: string, body: unknown): RequestInit {
	return {
		method,
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	};
}

interface Registered {
	readonly token: string;
	readonly userId: string;
	readonly orgId: string;
}

async function register(
	app: App,
	email: string,
	orgName = "Test Org",
): Promise<Registered> {
	const response = await fetch(`${app.origin}/api/v1/auth/register`, {
		...jsonInit("POST", {
			email,
			password: PASSWORD,
			displayName: email.split("@")[0] ?? "User",
			orgName,
		}),
	});
	expect(response.status).toBe(201);
	const body = (await response.json()) as {
		token: string;
		user: { id: string };
		orgs: { org: { id: string } }[];
	};
	return {
		token: body.token,
		userId: body.user.id,
		orgId: body.orgs[0]?.org.id ?? "",
	};
}

function bearer(token: string): Record<string, string> {
	return { Authorization: `Bearer ${token}` };
}

function webhooksPath(orgId: string): string {
	return `/api/v1/orgs/${orgId}/webhooks`;
}

async function createEndpoint(
	app: App,
	owner: Registered,
	url = "https://example.org/hooks",
): Promise<{ id: string }> {
	const response = await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
		...jsonInit("POST", { url }),
		headers: {
			"Content-Type": "application/json",
			...bearer(owner.token),
		},
	});
	expect(response.status).toBe(201);
	return (await response.json()) as { id: string };
}

async function seedOutboxEvent(
	app: App,
	orgId: string,
	payload: string,
	idempotencyKey: string,
): Promise<string> {
	const binding = await app.runtime.tenants.resolve(orgId);
	mkdirSync(dirname(binding.databasePath), { recursive: true });
	const store = StoryStore.open(binding.databasePath);
	try {
		const event = store.uow.run((ports) =>
			appendOutboxEvent(ports.sqlite, {
				kind: "webhook",
				payload,
				idempotencyKey,
			}),
		);
		return event.id;
	} finally {
		store.close();
	}
}

function pendingWebhookPayloads(app: App, orgId: string): Promise<string[]> {
	return app.runtime.tenants.resolve(orgId).then((binding) => {
		const store = StoryStore.open(binding.databasePath);
		try {
			return store.uow
				.run((ports) => listPendingOutboxEvents(ports.sqlite))
				.filter((event) => event.kind === "webhook")
				.map((event) => event.payload);
		} finally {
			store.close();
		}
	});
}

describe("webhook 订阅 API", () => {
	it("创建只返回一次明文密钥，列表仅含 last4，并写审计", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const plaintext = "whsec_plain_secret_value";

		const created = await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
			...jsonInit("POST", {
				url: "https://example.org/hooks/dramaticer",
				secret: plaintext,
			}),
			headers: {
				"Content-Type": "application/json",
				...bearer(owner.token),
			},
		});
		expect(created.status).toBe(201);
		const createdText = await created.text();
		expect(createdText).toContain(plaintext);
		const endpoint = JSON.parse(createdText) as {
			id: string;
			url: string;
			enabled: boolean;
			secretLast4: string;
			secret: string;
		};
		expect(endpoint).toMatchObject({
			url: "https://example.org/hooks/dramaticer",
			enabled: true,
			secretLast4: "alue",
			secret: plaintext,
		});

		const list = await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
			headers: bearer(owner.token),
		});
		expect(list.status).toBe(200);
		const listText = await list.text();
		expect(listText).not.toContain(plaintext);
		const page = JSON.parse(listText) as {
			items: { id: string; secretLast4: string; enabled: boolean }[];
			nextCursor: string | null;
		};
		expect(page.items).toHaveLength(1);
		expect(page.items[0]).toMatchObject({
			id: endpoint.id,
			secretLast4: "alue",
			enabled: true,
		});
		expect(page.items[0]).not.toHaveProperty("secret");
		expect(page.nextCursor).toBeNull();

		const audit = await fetch(
			`${app.origin}/api/v1/orgs/${owner.orgId}/audit`,
			{ headers: bearer(owner.token) },
		);
		const auditText = await audit.text();
		expect(auditText).not.toContain(plaintext);
		const actions = (
			JSON.parse(auditText) as { items: { action: string }[] }
		).items.map((event) => event.action);
		expect(actions).toContain("webhook.endpoint.create");
	});

	it("未配置密钥时创建返回 503，且不泄露内部错误", async () => {
		const app = await startApp();
		const owner = await register(app, "owner@example.com");
		const response = await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
			...jsonInit("POST", { url: "https://example.org/hooks" }),
			headers: {
				"Content-Type": "application/json",
				...bearer(owner.token),
			},
		});
		expect(response.status).toBe(503);
		const text = await response.text();
		expect(text).toContain("DRAMATICER_WEBHOOK_SECRET_KEYS");
		expect(text).not.toContain(WEBHOOK_KEY);
	});

	it("拒绝非法协议、内嵌凭据与短密钥", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const post = (body: unknown) =>
			fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
				...jsonInit("POST", body),
				headers: {
					"Content-Type": "application/json",
					...bearer(owner.token),
				},
			});

		expect((await post({ url: "ftp://example.org/hook" })).status).toBe(400);
		const credentialed = `${"https:"}//${"user"}:${"pass"}@example.org/hook`;
		expect((await post({ url: credentialed })).status).toBe(400);
		expect(
			(await post({ url: "https://example.org/hook", secret: "short" })).status,
		).toBe(400);
	});

	it("viewer 只读，跨组织不可见，未知订阅 404", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const viewer = await register(app, "viewer@example.com", "Viewer Org");
		const outsider = await register(app, "outsider@example.com", "Other Org");
		await fetch(`${app.origin}/api/v1/orgs/${owner.orgId}/members`, {
			...jsonInit("POST", {
				email: "viewer@example.com",
				role: "viewer",
			}),
			headers: {
				"Content-Type": "application/json",
				...bearer(owner.token),
			},
		});

		const created = (await (
			await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
				...jsonInit("POST", { url: "https://example.org/hooks" }),
				headers: {
					"Content-Type": "application/json",
					...bearer(owner.token),
				},
			})
		).json()) as { id: string };
		const itemPath = `${webhooksPath(owner.orgId)}/${created.id}`;

		const read = await fetch(`${app.origin}${itemPath}`, {
			headers: bearer(viewer.token),
		});
		expect(read.status).toBe(200);

		const deniedWrite = await fetch(
			`${app.origin}${webhooksPath(owner.orgId)}`,
			{
				...jsonInit("POST", { url: "https://example.org/hooks2" }),
				headers: {
					"Content-Type": "application/json",
					...bearer(viewer.token),
				},
			},
		);
		expect(deniedWrite.status).toBe(403);

		const foreignRead = await fetch(`${app.origin}${itemPath}`, {
			headers: bearer(outsider.token),
		});
		expect(foreignRead.status).toBe(403);

		const missing = await fetch(
			`${app.origin}${webhooksPath(owner.orgId)}/does-not-exist`,
			{ headers: bearer(owner.token) },
		);
		expect(missing.status).toBe(404);
	});

	it("停用后列表标记 disabled、重复停用 404、投递记录可查询", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const created = (await (
			await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
				...jsonInit("POST", { url: "https://example.org/hooks" }),
				headers: {
					"Content-Type": "application/json",
					...bearer(owner.token),
				},
			})
		).json()) as { id: string };
		const itemPath = `${webhooksPath(owner.orgId)}/${created.id}`;

		await app.runtime.store.recordWebhookDelivery({
			orgId: owner.orgId,
			endpointId: created.id,
			eventId: "event-1",
			kind: "story.created",
			status: "failed",
			lastStatusCode: 500,
			lastError: "upstream 500",
		});
		const deliveries = await fetch(`${app.origin}${itemPath}/deliveries`, {
			headers: bearer(owner.token),
		});
		expect(deliveries.status).toBe(200);
		const deliveryPage = (await deliveries.json()) as {
			items: { eventId: string; status: string; attempts: number }[];
			nextCursor: null;
		};
		expect(deliveryPage.items).toHaveLength(1);
		expect(deliveryPage.items[0]).toMatchObject({
			eventId: "event-1",
			status: "failed",
		});
		expect(deliveryPage.nextCursor).toBeNull();

		const disabled = await fetch(`${app.origin}${itemPath}`, {
			method: "DELETE",
			headers: bearer(owner.token),
		});
		expect(disabled.status).toBe(204);
		expect(await disabled.text()).toBe("");
		expect(disabled.headers.get("x-request-id")).toBeTruthy();

		const repeated = await fetch(`${app.origin}${itemPath}`, {
			method: "DELETE",
			headers: bearer(owner.token),
		});
		expect(repeated.status).toBe(404);

		const list = await fetch(`${app.origin}${webhooksPath(owner.orgId)}`, {
			headers: bearer(owner.token),
		});
		const page = (await list.json()) as {
			items: { id: string; enabled: boolean }[];
		};
		expect(page.items).toHaveLength(1);
		expect(page.items[0]).toMatchObject({ id: created.id, enabled: false });
	});

	it("恢复接口只允许写角色，并可重新启用已停用订阅", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const viewer = await register(app, "viewer@example.com", "Viewer Org");
		await fetch(`${app.origin}/api/v1/orgs/${owner.orgId}/members`, {
			...jsonInit("POST", { email: "viewer@example.com", role: "viewer" }),
			headers: {
				"Content-Type": "application/json",
				...bearer(owner.token),
			},
		});
		const created = await createEndpoint(app, owner);
		const itemPath = `${webhooksPath(owner.orgId)}/${created.id}`;

		const disabled = await fetch(`${app.origin}${itemPath}`, {
			method: "DELETE",
			headers: bearer(owner.token),
		});
		expect(disabled.status).toBe(204);

		const denied = await fetch(`${app.origin}${itemPath}/enable`, {
			method: "POST",
			headers: bearer(viewer.token),
		});
		expect(denied.status).toBe(403);

		const enabled = await fetch(`${app.origin}${itemPath}/enable`, {
			method: "POST",
			headers: bearer(owner.token),
		});
		expect(enabled.status).toBe(200);
		const body = (await enabled.json()) as { enabled: boolean };
		expect(body.enabled).toBe(true);

		const audit = await fetch(
			`${app.origin}/api/v1/orgs/${owner.orgId}/audit`,
			{ headers: bearer(owner.token) },
		);
		const actions = (
			(await audit.json()) as { items: { action: string }[] }
		).items.map((event) => event.action);
		expect(actions).toContain("webhook.endpoint.enable");
	});

	it("重放复制原 outbox payload，Idempotency-Key 保证只追加一次", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const created = await createEndpoint(app, owner);
		const payload = '{"type":"story.created","storyId":"s-1"}';
		const originalEventId = await seedOutboxEvent(
			app,
			owner.orgId,
			payload,
			"orig-event-1",
		);
		const delivery = await app.runtime.store.recordWebhookDelivery({
			orgId: owner.orgId,
			endpointId: created.id,
			eventId: originalEventId,
			kind: "webhook",
			status: "failed",
			lastStatusCode: 500,
			lastError: "upstream 500",
		});
		const replayPath = `${webhooksPath(owner.orgId)}/${created.id}/deliveries/${delivery.id}/replay`;
		const replay = () =>
			fetch(`${app.origin}${replayPath}`, {
				method: "POST",
				headers: { ...bearer(owner.token), "Idempotency-Key": "replay-1" },
			});

		const first = await replay();
		expect(first.status).toBe(202);
		const firstBody = (await first.json()) as {
			deliveryId: string;
			originalEventId: string;
			eventId: string;
			idempotencyKey: string;
		};
		expect(firstBody).toMatchObject({
			deliveryId: delivery.id,
			originalEventId,
		});
		expect(firstBody.eventId).not.toBe(originalEventId);
		expect(firstBody.idempotencyKey).toBe(`webhook-replay:${delivery.id}`);

		const second = await replay();
		expect(second.status).toBe(202);
		expect(second.headers.get("idempotency-replayed")).toBe("true");
		expect((await second.json()) as object).toEqual(firstBody);

		const payloads = await pendingWebhookPayloads(app, owner.orgId);
		expect(payloads.filter((item) => item === payload)).toHaveLength(2);

		const audit = await fetch(
			`${app.origin}/api/v1/orgs/${owner.orgId}/audit`,
			{ headers: bearer(owner.token) },
		);
		const actions = (
			(await audit.json()) as { items: { action: string }[] }
		).items.map((event) => event.action);
		expect(actions).toContain("webhook.delivery.replay");
	});

	it("重放缺少幂等键、订阅停用或投递不存在时明确拒绝", async () => {
		const app = await startApp({
			DRAMATICER_WEBHOOK_SECRET_KEYS: WEBHOOK_KEYS,
		});
		const owner = await register(app, "owner@example.com");
		const created = await createEndpoint(app, owner);
		const originalEventId = await seedOutboxEvent(
			app,
			owner.orgId,
			'{"type":"story.archived"}',
			"orig-event-2",
		);
		const delivery = await app.runtime.store.recordWebhookDelivery({
			orgId: owner.orgId,
			endpointId: created.id,
			eventId: originalEventId,
			kind: "webhook",
			status: "failed",
			lastError: "boom",
		});
		const base = `${app.origin}${webhooksPath(owner.orgId)}/${created.id}/deliveries`;
		const noKey = await fetch(`${base}/${delivery.id}/replay`, {
			method: "POST",
			headers: bearer(owner.token),
		});
		expect(noKey.status).toBe(400);

		const missing = await fetch(`${base}/not-found/replay`, {
			method: "POST",
			headers: { ...bearer(owner.token), "Idempotency-Key": "replay-missing" },
		});
		expect(missing.status).toBe(404);

		await fetch(`${app.origin}${webhooksPath(owner.orgId)}/${created.id}`, {
			method: "DELETE",
			headers: bearer(owner.token),
		});
		const disabled = await fetch(`${base}/${delivery.id}/replay`, {
			method: "POST",
			headers: { ...bearer(owner.token), "Idempotency-Key": "replay-disabled" },
		});
		expect(disabled.status).toBe(409);
		const disabledText = await disabled.text();
		expect(disabledText).toContain("已停用");
	});
});
