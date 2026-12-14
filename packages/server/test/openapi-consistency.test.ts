import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	InMemoryTelemetry,
	buildOpenApiDocument,
	createV1Runtime,
	handleV1Request,
	listOpenApiOperations,
} from "../src/index.js";

const SECRET = "openapi-consistency-secret-0123456789";

function probePath(path: string): string {
	return path.replace(/\{[^}]+\}/g, "probe-id");
}

async function startApi(): Promise<{ readonly origin: string }> {
	const dataDir = mkdtempSync(join(tmpdir(), "dramaticer-openapi-"));
	const runtime = createV1Runtime({
		dataDir,
		tokenSecret: SECRET,
		telemetry: new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null }),
		env: {},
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
	onTestFinished(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await runtime.close();
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
	});
	return {
		origin: `http://127.0.0.1:${address.port}`,
	};
}

describe("OpenAPI 与路由一致性", () => {
	it("文档中的每个操作都能命中路由，鉴权语义符合文档", async () => {
		const api = await startApi();
		const operations = listOpenApiOperations("1.0.0");
		expect(operations.length).toBeGreaterThan(15);
		const seen = new Set<string>();
		const publicStatuses = new Set([200, 201, 400, 503]);
		for (const operation of operations) {
			const key = `${operation.method} ${operation.path}`;
			expect(seen.has(key), `重复操作 ${key}`).toBe(false);
			seen.add(key);
			const response = await fetch(
				`${api.origin}${probePath(operation.path)}`,
				{
					method: operation.method,
					headers: { "Content-Type": "application/json" },
				},
			);
			if (operation.requiresAuth) {
				expect(
					response.status,
					`${key} 未鉴权时应返回 401，实际 ${response.status}`,
				).toBe(401);
			} else {
				expect(
					publicStatuses.has(response.status),
					`${key} 公开操作返回了意外状态 ${response.status}`,
				).toBe(true);
				expect(response.status).not.toBe(404);
				expect(response.status).not.toBe(405);
			}
		}
	});

	it("文档结构完整：路径参数已声明、错误响应引用统一 schema", () => {
		const document = buildOpenApiDocument("1.0.0");
		expect(document.openapi).toBe("3.1.0");
		for (const [path, rawItem] of Object.entries(document.paths)) {
			expect(path.startsWith("/api/v1/")).toBe(true);
			const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map(
				(match) => match[1] ?? "",
			);
			const item = rawItem as Record<string, unknown>;
			for (const [method, rawOperation] of Object.entries(item)) {
				if (!["get", "post", "patch", "delete", "put"].includes(method)) {
					continue;
				}
				const operation = rawOperation as {
					parameters?: readonly { name?: string; in?: string }[];
					responses?: Record<string, { content?: Record<string, unknown> }>;
				};
				const declared = new Set(
					(operation.parameters ?? [])
						.filter((parameter) => parameter.in === "path")
						.map((parameter) => parameter.name ?? ""),
				);
				for (const placeholder of placeholders) {
					expect(
						declared.has(placeholder),
						`${method.toUpperCase()} ${path} 缺少路径参数 ${placeholder}`,
					).toBe(true);
				}
				for (const [status, response] of Object.entries(
					operation.responses ?? {},
				)) {
					if (Number(status) < 400) continue;
					const schema = response.content?.["application/json"] as
						| { schema?: { $ref?: string } }
						| undefined;
					// /ready 的 503 是降级就绪报告，不是统一错误体。
					const expectedRef =
						path === "/api/v1/ready" && status === "503"
							? "#/components/schemas/V1Ready"
							: "#/components/schemas/V1Error";
					expect(
						schema?.schema?.$ref,
						`${method.toUpperCase()} ${path} ${status} 未引用 ${expectedRef}`,
					).toBe(expectedRef);
				}
			}
		}
	});

	it("运行中的 /openapi.json 与构建结果一致", async () => {
		const api = await startApi();
		const response = await fetch(`${api.origin}/api/v1/openapi.json`);
		expect(response.status).toBe(200);
		const served = (await response.json()) as {
			paths: Record<string, unknown>;
		};
		const built = buildOpenApiDocument();
		expect(Object.keys(served.paths).sort()).toEqual(
			Object.keys(built.paths).sort(),
		);
	});

	it("未被文档收录的路径返回 404，证明探测能发现缺失路由", async () => {
		const api = await startApi();
		const response = await fetch(`${api.origin}/api/v1/not-a-route`);
		expect(response.status).toBe(404);
	});
});
