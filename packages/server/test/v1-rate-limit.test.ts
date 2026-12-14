import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	InMemoryTelemetry,
	type V1Runtime,
	createLoginRateLimiter,
	createV1Runtime,
	handleV1Request,
} from "../src/index.js";

const SECRET = "v1-rate-limit-secret-0123456789abcdef";
const PASSWORD = "correct-horse-battery";

async function startApp(now: () => number) {
	const dataDir = mkdtempSync(join(import.meta.dirname, ".tmp-v1-rate-"));
	const runtime: V1Runtime = createV1Runtime({
		dataDir,
		tokenSecret: SECRET,
		env: {},
		telemetry: new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null }),
		loginLimiter: createLoginRateLimiter({
			now,
			windowMs: 60_000,
			maxFailures: 2,
		}),
	});
	const server: Server = createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		void handleV1Request(req, res, url, req.method ?? "GET", runtime);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("测试服务没有监听端口");
	}
	const origin = `http://127.0.0.1:${address.port}`;
	onTestFinished(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await runtime.close();
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
	});
	const post = (path: string, body: unknown): Promise<Response> =>
		fetch(`${origin}${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
	return { origin, post, runtime };
}

describe("/api/v1 登录限速", () => {
	it("连续失败达到上限返回 429，窗口过后恢复", async () => {
		let clock = Date.parse("2026-01-01T00:00:00.000Z");
		const { post, runtime } = await startApp(() => clock);
		const registered = await post("/api/v1/auth/register", {
			email: "owner@example.com",
			password: PASSWORD,
			displayName: "Owner",
			orgSlug: "acme",
			orgName: "Acme",
		});
		expect(registered.status).toBe(201);

		const bad = { email: "owner@example.com", password: "wrong-password" };
		expect((await post("/api/v1/auth/login", bad)).status).toBe(401);
		expect((await post("/api/v1/auth/login", bad)).status).toBe(401);
		const limited = await post("/api/v1/auth/login", bad);
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).not.toBeNull();
		const body = (await limited.json()) as {
			error: { code: string; retryable: boolean };
		};
		expect(body.error.code).toBe("too_many_requests");
		expect(body.error.retryable).toBe(true);

		const metrics = runtime.telemetry.metricsText();
		expect(metrics).toContain(
			'auth_login_failures_total{reason="invalid_credentials"} 2',
		);
		expect(metrics).toContain("auth_login_throttled_total 1");

		clock += 61_000;
		const ok = await post("/api/v1/auth/login", {
			email: "owner@example.com",
			password: PASSWORD,
		});
		expect(ok.status).toBe(200);
	});

	it("成功登录清零失败计数", async () => {
		const clock = Date.parse("2026-01-01T00:00:00.000Z");
		const { post } = await startApp(() => clock);
		await post("/api/v1/auth/register", {
			email: "owner@example.com",
			password: PASSWORD,
			displayName: "Owner",
			orgSlug: "acme",
			orgName: "Acme",
		});
		await post("/api/v1/auth/login", {
			email: "owner@example.com",
			password: "wrong-password",
		});
		expect(
			(
				await post("/api/v1/auth/login", {
					email: "owner@example.com",
					password: PASSWORD,
				})
			).status,
		).toBe(200);
		expect(
			(
				await post("/api/v1/auth/login", {
					email: "owner@example.com",
					password: "wrong-password",
				})
			).status,
		).toBe(401);
		expect(
			(
				await post("/api/v1/auth/login", {
					email: "owner@example.com",
					password: "wrong-password",
				})
			).status,
		).toBe(401);
	});
});
