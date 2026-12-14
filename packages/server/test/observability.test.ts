import { describe, expect, it } from "vitest";
import {
	InMemoryTelemetry,
	initTelemetryFromEnv,
	redactTelemetryValue,
} from "../src/index.js";

interface CapturedPost {
	readonly url: string;
	readonly body: Record<string, unknown>;
}

function fakeFetch(): {
	fetch: typeof fetch;
	posts: CapturedPost[];
} {
	const posts: CapturedPost[] = [];
	const impl = (async (input: string | URL | Request, init?: RequestInit) => {
		posts.push({
			url: String(input),
			body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
		});
		return new Response("", { status: 200 });
	}) as typeof fetch;
	return { fetch: impl, posts };
}

describe("脱敏", () => {
	it("按键名递归脱敏并保留普通字段", () => {
		const result = redactTelemetryValue({
			email: "user@example.com",
			password: "p",
			nested: {
				authorization: "Bearer abc",
				apiKey: "k",
				api_key: "k2",
				privateKey: "pk",
				cookie: "c",
				secret: "s",
				token: "t",
				credential: "c2",
				ok: 1,
			},
			list: [{ password: "x" }, "plain"],
		}) as Record<string, unknown>;
		expect(result.email).toBe("user@example.com");
		expect(result.password).toBe("[redacted]");
		const nested = result.nested as Record<string, unknown>;
		for (const key of [
			"authorization",
			"apiKey",
			"api_key",
			"privateKey",
			"cookie",
			"secret",
			"token",
			"credential",
		]) {
			expect(nested[key]).toBe("[redacted]");
		}
		expect(nested.ok).toBe(1);
		expect(result.list).toEqual([{ password: "[redacted]" }, "plain"]);
	});

	it("循环引用与过深对象不会抛错", () => {
		const circular: Record<string, unknown> = { name: "a" };
		circular.self = circular;
		expect(redactTelemetryValue(circular)).toEqual({
			name: "a",
			self: "[circular]",
		});
		let deep: Record<string, unknown> = { value: 1 };
		for (let index = 0; index < 10; index += 1) deep = { next: deep };
		expect(JSON.stringify(redactTelemetryValue(deep))).toContain("[truncated]");
	});
});

describe("结构化日志与指标", () => {
	it("日志输出单行 JSON，敏感字段已脱敏", () => {
		const lines: string[] = [];
		const telemetry = new InMemoryTelemetry({
			serviceName: "dramaticer-test",
			environment: "test",
			log: (line) => lines.push(line),
			now: () => 1_700_000_000_000,
		});
		telemetry.log("info", "登录失败", {
			email: "user@example.com",
			password: "secret-value",
			nested: { authorization: "Bearer x" },
		});
		expect(lines).toHaveLength(1);
		const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
		expect(parsed).toMatchObject({
			level: "info",
			service: "dramaticer-test",
			environment: "test",
			msg: "登录失败",
			email: "user@example.com",
		});
		expect(parsed.password).toBe("[redacted]");
		expect(lines[0]).not.toContain("secret-value");
		expect(lines[0]).not.toContain("Bearer x");
	});

	it("Prometheus 文本按名称排序并转义标签", () => {
		const telemetry = new InMemoryTelemetry({ log: () => {} });
		telemetry.recordCounter("requests_total", 1, { route: '/api/"a"' });
		telemetry.recordCounter("requests_total", 2, { route: '/api/"a"' });
		telemetry.setGauge("queue_depth", 3);
		const text = telemetry.metricsText();
		expect(text).toContain("# TYPE queue_depth gauge");
		expect(text).toContain("queue_depth 3");
		expect(text).toContain("# TYPE requests_total counter");
		expect(text).toContain('requests_total{route="/api/\\"a\\""} 3');
	});
});

describe("Span", () => {
	it("记录状态、属性并在重复 end 时只计一次", () => {
		const telemetry = new InMemoryTelemetry({ log: () => {} });
		const span = telemetry.startSpan("http.v1", {
			route: "/api/v1/me",
			authorization: "Bearer secret",
		});
		expect(span.attributes.authorization).toBe("[redacted]");
		span.setAttribute("userId", "u1");
		span.end("ok", { "http.response.status_code": 200 });
		span.end("error", { "http.response.status_code": 500 });
		expect(span.status).toBe("ok");
		expect(span.attributes["http.response.status_code"]).toBe(200);
		expect(telemetry.metricsText()).toContain('otel_span_total{status="ok"} 1');
		expect(telemetry.metricsText()).toContain(
			'otel_span_duration_ms_sum{name="http.v1"}',
		);
	});
});

describe("OTLP/HTTP 导出", () => {
	it("flush 分别导出 traces/metrics/logs，并清空已导出批次", async () => {
		const { fetch, posts } = fakeFetch();
		const telemetry = new InMemoryTelemetry({
			serviceName: "dramaticer",
			serviceVersion: "9.9.9",
			environment: "test",
			log: () => {},
			fetchImpl: fetch,
			otlpEndpoint: "http://127.0.0.1:4318/",
			otlpHeaders: { "x-tenant": "t1" },
		});
		const span = telemetry.startSpan("job.run", { password: "x" });
		span.end("error", { attempts: 2 });
		telemetry.recordCounter("jobs_total", 1, { result: "failed" });
		telemetry.setGauge("queue_depth", 4, { queue: "outbox" });
		telemetry.log("warn", "队列积压", { pending: 4 });

		await telemetry.flush();
		expect(posts.map((post) => post.url)).toEqual([
			"http://127.0.0.1:4318/v1/traces",
			"http://127.0.0.1:4318/v1/metrics",
			"http://127.0.0.1:4318/v1/logs",
		]);

		const traces = posts[0]?.body as {
			resourceSpans: {
				resource: { attributes: { key: string; value: unknown }[] };
				scopeSpans: { spans: Record<string, unknown>[] }[];
			}[];
		};
		expect(traces.resourceSpans[0]?.resource.attributes).toContainEqual({
			key: "service.name",
			value: { stringValue: "dramaticer" },
		});
		const exported = traces.resourceSpans[0]?.scopeSpans[0]?.spans[0];
		expect(exported).toMatchObject({
			name: "job.run",
			kind: 1,
			status: { code: 2 },
			startTimeUnixNano: expect.stringMatching(/^\d+$/),
		});
		const attributes = exported?.attributes as {
			key: string;
			value: unknown;
		}[];
		expect(attributes).toContainEqual({
			key: "password",
			value: { stringValue: "[redacted]" },
		});

		const metrics = posts[1]?.body as {
			resourceMetrics: {
				scopeMetrics: {
					metrics: {
						name: string;
						sum?: { isMonotonic: boolean };
						gauge?: unknown;
					}[];
				}[];
			}[];
		};
		const series = metrics.resourceMetrics[0]?.scopeMetrics[0]?.metrics ?? [];
		expect(series.find((metric) => metric.name === "jobs_total")).toMatchObject(
			{ sum: { isMonotonic: true } },
		);
		expect(
			series.find((metric) => metric.name === "queue_depth")?.gauge,
		).toBeDefined();

		const logs = posts[2]?.body as {
			resourceLogs: {
				scopeLogs: {
					logRecords: {
						severityText: string;
						body: { stringValue: string };
						attributes: { key: string; value: unknown }[];
					}[];
				}[];
			}[];
		};
		const record = logs.resourceLogs[0]?.scopeLogs[0]?.logRecords[0];
		expect(record).toMatchObject({
			severityText: "WARN",
			body: { stringValue: "队列积压" },
		});
		expect(record?.attributes).toContainEqual({
			key: "pending",
			value: { intValue: "4" },
		});

		await telemetry.flush();
		expect(posts).toHaveLength(4);
		expect(posts[3]?.url).toBe("http://127.0.0.1:4318/v1/metrics");
	});

	it("未配置端点时 flush 不发起请求", async () => {
		const { fetch, posts } = fakeFetch();
		const telemetry = new InMemoryTelemetry({
			log: () => {},
			fetchImpl: fetch,
			otlpEndpoint: null,
		});
		telemetry.recordCounter("c", 1);
		await telemetry.flush();
		expect(posts).toHaveLength(0);
	});

	it("导出失败只记警告，不影响 flush 完成", async () => {
		const lines: string[] = [];
		const telemetry = new InMemoryTelemetry({
			log: (line) => lines.push(line),
			otlpEndpoint: "http://127.0.0.1:4318",
			fetchImpl: (async () =>
				new Response("err", { status: 500 })) as typeof fetch,
		});
		telemetry.recordCounter("c", 1);
		await expect(telemetry.flush()).resolves.toBeUndefined();
		expect(lines.join("\n")).toContain("OTLP 导出失败");
	});

	it("initTelemetryFromEnv 使用 OTEL 服务名与端点", async () => {
		const lines: string[] = [];
		const telemetry = initTelemetryFromEnv(
			{
				OTEL_SERVICE_NAME: "dramaticer-env",
				OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
			},
			{ log: (line) => lines.push(line) },
		);
		telemetry.log("info", "hello");
		const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
		expect(parsed.service).toBe("dramaticer-env");
	});
});
