import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { type IncomingHttpHeaders, type Server, createServer } from "node:http";
import { join } from "node:path";
import {
	type OutboxEvent,
	StoryStore,
	appendOutboxEvent,
} from "@dramaticer/core";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	InMemoryTelemetry,
	WebhookDispatchTarget,
	signWebhookPayload,
} from "../src/index.js";
import { parseWorkerArgs, runOutboxPass } from "../src/worker-cli.js";

const EVENT: OutboxEvent = {
	id: "evt-1",
	kind: "webhook",
	payload: JSON.stringify({ hello: "world" }),
	idempotencyKey: "outbox-1",
	attempts: 0,
	nextAttemptAt: null,
	createdAt: "2026-01-01T00:00:00.000Z",
	deliveredAt: null,
	deadLetteredAt: null,
	lastError: null,
};

async function startReceiver(
	status = 202,
): Promise<{ url: string; server: Server; requests: RecordedRequest[] }> {
	const requests: RecordedRequest[] = [];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			requests.push({
				headers: req.headers,
				body: Buffer.concat(chunks).toString("utf8"),
			});
			res.writeHead(status);
			res.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(
		() => new Promise<void>((resolve) => server.close(() => resolve())),
	);
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("接收方没有监听端口");
	}
	return { url: `http://127.0.0.1:${address.port}/hook`, server, requests };
}

interface RecordedRequest {
	readonly headers: IncomingHttpHeaders;
	readonly body: string;
}

describe("WebhookDispatchTarget", () => {
	it("POST 原始 payload，附带事件头与可校验的 HMAC 签名", async () => {
		const receiver = await startReceiver();
		const target = new WebhookDispatchTarget({
			endpoints: [{ url: receiver.url, secret: "s3cr3t" }],
			now: () => 1_700_000_000_000,
			outbound: { allowPrivateNetworks: true },
		});
		await target.deliver(EVENT);
		expect(receiver.requests).toHaveLength(1);
		const request = receiver.requests[0];
		expect(request?.body).toBe(EVENT.payload);
		expect(request?.headers["x-dramaticer-event"]).toBe("webhook");
		expect(request?.headers["x-dramaticer-event-id"]).toBe("evt-1");
		expect(request?.headers["x-dramaticer-idempotency-key"]).toBe("outbox-1");
		expect(request?.headers["x-dramaticer-timestamp"]).toBe("1700000000");
		expect(request?.headers["x-dramaticer-signature"]).toBe(
			signWebhookPayload("s3cr3t", "1700000000", EVENT.payload),
		);
	});

	it("非 2xx 视为失败，交给派发器重试", async () => {
		const receiver = await startReceiver(503);
		const target = new WebhookDispatchTarget({
			endpoints: [{ url: receiver.url, secret: "s3cr3t" }],
			outbound: { allowPrivateNetworks: true },
		});
		await expect(target.deliver(EVENT)).rejects.toThrow("503");
	});

	it("多个接收方依次投递，禁用的接收方跳过", async () => {
		const calls: { url: string; headers: Headers }[] = [];
		const target = new WebhookDispatchTarget({
			endpoints: [
				{ url: "https://a.example.com/hook", secret: "one" },
				{
					url: "https://disabled.example.com/hook",
					secret: "x",
					enabled: false,
				},
				{ url: "https://b.example.com/hook", secret: "two" },
			],
			now: () => 0,
			fetchImpl: async (url, init) => {
				calls.push({ url, headers: new Headers(init.headers) });
				return new Response(null, { status: 204 });
			},
		});
		await target.deliver(EVENT);
		expect(calls.map((call) => call.url)).toEqual([
			"https://a.example.com/hook",
			"https://b.example.com/hook",
		]);
		expect(calls[0]?.headers.get("x-dramaticer-signature")).toBe(
			signWebhookPayload("one", "0", EVENT.payload),
		);
		expect(calls[1]?.headers.get("x-dramaticer-signature")).toBe(
			signWebhookPayload("two", "0", EVENT.payload),
		);
	});

	it("拒绝空接收方、非 http(s) 地址与空密钥", () => {
		expect(() => new WebhookDispatchTarget({ endpoints: [] })).toThrow(
			"至少需要一个接收方",
		);
		expect(
			() =>
				new WebhookDispatchTarget({
					endpoints: [{ url: "ftp://example.com/hook", secret: "x" }],
				}),
		).toThrow("http/https");
		expect(
			() =>
				new WebhookDispatchTarget({
					endpoints: [{ url: "https://example.com/hook", secret: "  " }],
				}),
		).toThrow("密钥不能为空");
	});
});

describe("worker 与 webhook 接线", () => {
	function tenantFixture(): { dataDir: string; dbPath: string } {
		const dataDir = mkdtempSync(join(import.meta.dirname, ".tmp-webhook-"));
		const dbPath = join(dataDir, "tenants", "org-1", "story.sqlite");
		mkdirSync(join(dataDir, "tenants", "org-1"), { recursive: true });
		onTestFinished(() =>
			rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }),
		);
		return { dataDir, dbPath };
	}

	function seedWebhookEvent(dbPath: string): void {
		const store = StoryStore.open(dbPath);
		try {
			store.uow.run((ports) => {
				appendOutboxEvent(ports.sqlite, {
					kind: "webhook",
					payload: EVENT.payload,
					idempotencyKey: EVENT.idempotencyKey,
					createdAt: EVENT.createdAt,
				});
			});
		} finally {
			store.close();
		}
	}

	it("配置接收方后投递成功并标记 delivered_at", async () => {
		const { dataDir, dbPath } = tenantFixture();
		seedWebhookEvent(dbPath);
		const receiver = await startReceiver(204);
		const telemetry = new InMemoryTelemetry({
			log: () => {},
			otlpEndpoint: null,
		});
		try {
			const result = await runOutboxPass({
				dataDir,
				telemetry,
				webhook: {
					endpoints: [{ url: receiver.url, secret: "s3cr3t" }],
					outbound: { allowPrivateNetworks: true },
				},
			});
			expect(result).toMatchObject({ tenants: 1, delivered: 1, retried: 0 });
			expect(receiver.requests[0]?.body).toBe(EVENT.payload);

			const store = StoryStore.open(dbPath);
			try {
				const row = store.uow.run((ports) =>
					ports.sqlite.prepare("SELECT delivered_at FROM outbox_events").get(),
				) as { delivered_at: string | null } | undefined;
				expect(row?.delivered_at).toBeTruthy();
			} finally {
				store.close();
			}
		} finally {
			await telemetry.close();
		}
	});

	it("未配置接收方时 webhook 事件转入死信并保留原因", async () => {
		const { dataDir, dbPath } = tenantFixture();
		seedWebhookEvent(dbPath);
		const telemetry = new InMemoryTelemetry({
			log: () => {},
			otlpEndpoint: null,
		});
		try {
			const result = await runOutboxPass({
				dataDir,
				telemetry,
				maxAttempts: 1,
			});
			expect(result).toMatchObject({ deadLettered: 1, delivered: 0 });
			const store = StoryStore.open(dbPath);
			try {
				const row = store.uow.run((ports) =>
					ports.sqlite
						.prepare("SELECT dead_lettered_at, last_error FROM outbox_events")
						.get(),
				) as { dead_lettered_at: string | null; last_error: string | null };
				expect(row.dead_lettered_at).toBeTruthy();
				expect(row.last_error).toContain("尚未配置");
			} finally {
				store.close();
			}
		} finally {
			await telemetry.close();
		}
	});
});

describe("worker 参数中的 webhook 配置", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("URL 与密钥必须成对设置", () => {
		vi.stubEnv("DRAMATICER_DATA_DIR", "/tmp/dramaticer-worker");
		vi.stubEnv("DRAMATICER_WEBHOOK_URL", "https://hooks.example.com/x");
		expect(() => parseWorkerArgs([])).toThrow("必须同时设置");

		vi.stubEnv("DRAMATICER_WEBHOOK_SECRET", "top-secret");
		const options = parseWorkerArgs([]);
		expect(options.webhook?.endpoints).toEqual([
			{ url: "https://hooks.example.com/x", secret: "top-secret" },
		]);
	});
});
