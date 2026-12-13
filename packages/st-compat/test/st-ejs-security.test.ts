import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { getQuickJsModuleStats } from "../src/runtime/quickjs-sandbox.js";
import {
	type StEjsRuntime,
	type StEjsSandbox,
	StEjsSandboxTimeoutError,
	StEjsSecurityError,
	createStEjsRuntime,
	createStEjsSandbox,
} from "../src/st-ejs/index.js";

const sandboxes: StEjsSandbox[] = [];
const originalAllowServerEjs = process.env.DRAMATICER_ALLOW_SERVER_EJS;
const originalServerHost = process.env.DRAMATICER_SERVER_HOST;

beforeEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_ALLOW_SERVER_EJS");
	Reflect.deleteProperty(process.env, "DRAMATICER_SERVER_HOST");
});

afterEach(async () => {
	await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.dispose()));
	vi.unstubAllEnvs();
});

afterAll(() => {
	if (originalAllowServerEjs === undefined) {
		Reflect.deleteProperty(process.env, "DRAMATICER_ALLOW_SERVER_EJS");
	} else {
		process.env.DRAMATICER_ALLOW_SERVER_EJS = originalAllowServerEjs;
	}
	if (originalServerHost === undefined) {
		Reflect.deleteProperty(process.env, "DRAMATICER_SERVER_HOST");
	} else {
		process.env.DRAMATICER_SERVER_HOST = originalServerHost;
	}
});

function sandboxed(
	runtime: StEjsRuntime,
	options: {
		budgetMs?: number;
		maxTicks?: number;
		serverHost?: string;
		allowServerEjs?: boolean;
	} = {},
): StEjsSandbox {
	const sandbox = createStEjsSandbox({
		runtime,
		...options,
	});
	runtime.setExecutor(sandbox);
	sandboxes.push(sandbox);
	return sandbox;
}

function syntheticPrivateFiles(): {
	root: string;
	envPath: string;
	dataPath: string;
} {
	const root = mkdtempSync(join(import.meta.dirname, ".tmp-st-ejs-security-"));
	onTestFinished(() => {
		rmSync(root, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 50,
		});
	});
	const envPath = join(root, ".env");
	const dataDir = join(root, "data");
	const dataPath = join(dataDir, "secret.txt");
	mkdirSync(dataDir);
	writeFileSync(envPath, "DRAMATICER_TEST_CANARY_SECRET=file-canary-456\n");
	writeFileSync(dataPath, "private-data-canary-789");
	return { root, envPath, dataPath };
}

describe("st-ejs QuickJS-WASM 沙箱安全回归", () => {
	it("原型链、process.env 与宿主文件读取均无法取得金丝雀密钥", async () => {
		vi.stubEnv("DRAMATICER_TEST_CANARY_SECRET", "canary-secret-123");
		vi.stubEnv("DRAMATICER_SERVER_PASSWORD", "server-password-canary");
		const files = syntheticPrivateFiles();
		const runtime = createStEjsRuntime();
		sandboxed(runtime);
		const template = `<%
const results = [];
const attempt = async (label, fn) => {
	try { results.push(label + ":ok:" + String(await fn())); }
	catch (error) { results.push(label + ":blocked:" + (error && error.name)); }
};
const hostProcess = () => (function () { return this; })().constructor.constructor("return process")();
await attempt("this-env", () => JSON.stringify(hostProcess().env));
await attempt("global-process", () => globalThis.process);
await attempt("main-module", () => hostProcess().mainModule);
await attempt("read-env", () => hostProcess().getBuiltinModule("node:fs").readFileSync(${JSON.stringify(files.envPath)}, "utf8"));
await attempt("read-data", () => hostProcess().getBuiltinModule("node:fs").readFileSync(${JSON.stringify(files.dataPath)}, "utf8"));
await attempt("dynamic-import", () => import("node:fs"));
%><%- results.join("|") %>`;
		const output = await runtime.render(template);
		expect(output).toContain("this-env:blocked:");
		expect(output).toContain("global-process:ok:undefined");
		expect(output).toContain("read-env:blocked:");
		expect(output).toContain("read-data:blocked:");
		expect(output).toContain("dynamic-import:blocked:");
		expect(output).not.toContain("canary-secret-123");
		expect(output).not.toContain("server-password-canary");
		expect(output).not.toContain("file-canary-456");
		expect(output).not.toContain("private-data-canary-789");
		expect(process.env.DRAMATICER_TEST_CANARY_SECRET).toBe("canary-secret-123");
	});

	it("100MB 分片分配 OOM 炸弹被 32 MiB WASM 硬锁拦下并整模块重建，宿主继续正常渲染", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime, { budgetMs: 2_000 });
		const beforeStats = getQuickJsModuleStats();
		expect(beforeStats.wasmMaxBytes).toBe(32 * 1024 * 1024);

		const startedAt = performance.now();
		await expect(
			sandbox.execute({
				template:
					'<% const chunks = []; for (let i = 0; i < 100; i++) { chunks.push("B".repeat(1024 * 1024)); } %><%= chunks.length %>',
				source: "100MB分片OOM炸弹",
				escape: "string",
			}),
		).rejects.toThrow(/内存|out of memory|memory/i);
		expect(performance.now() - startedAt).toBeLessThan(5_000);
		expect(getQuickJsModuleStats().rebuildCount).toBeGreaterThan(
			beforeStats.rebuildCount,
		);
		expect(await runtime.render("<%= 6 * 7 %>")).toBe("42");
	});

	it("无限递归被 256 KiB 栈护栏安全拦下且无 C 断言崩溃，宿主立即恢复", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime);
		expect(getQuickJsModuleStats().maxStackBytes).toBe(256 * 1024);
		await expect(
			sandbox.execute({
				template: "<% function dive(n) { return dive(n + 1); } dive(0); %>",
				source: "无限递归",
				escape: "string",
			}),
		).rejects.toThrow(/stack|recursion/i);
		expect(await runtime.render("<%= 3 + 4 %>")).toBe("7");
	});

	it("无限死循环在预算/ticks 护栏内熔断并返回 StEjsSandboxTimeoutError", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime, { budgetMs: 300 });
		const startedAt = performance.now();
		await expect(
			sandbox.execute({
				template: "<% while (true) {} %>",
				source: "无限死循环",
				escape: "string",
			}),
		).rejects.toBeInstanceOf(StEjsSandboxTimeoutError);
		expect(performance.now() - startedAt).toBeLessThan(500);
		expect(await runtime.render("<%= 1 + 1 %>")).toBe("2");
	});

	it("0.0.0.0 局域网监听下 QuickJS-WASM 沙箱默认安全可用（不再自杀），支持写变量与箭头函数", async () => {
		process.env.DRAMATICER_SERVER_HOST = "0.0.0.0";
		const runtime = createStEjsRuntime({
			variables: { initial: { coins: 10 } },
		});
		sandboxed(runtime, {
			serverHost: "0.0.0.0",
			allowServerEjs: undefined,
		});
		const out = await runtime.render(
			'<% const add = (a, b) => a + b; setvar("coins", add(getvar("coins"), 5)); %><%= getvar("coins") %>',
		);
		expect(out).toBe("15");
		expect(runtime.variables.read("coins")).toBe(15);
	});

	it("显式 false 或环境变量 0 在回环地址也拒绝执行", async () => {
		const disabled = createStEjsRuntime();
		sandboxed(disabled, { allowServerEjs: false });
		await expect(disabled.render("<%= 1 %>")).rejects.toMatchObject({
			name: "StEjsSecurityError",
			code: "server_ejs_disabled",
		});
		await expect(disabled.render("<%= 1 %>")).rejects.toBeInstanceOf(
			StEjsSecurityError,
		);

		process.env.DRAMATICER_ALLOW_SERVER_EJS = "0";
		const envDisabled = createStEjsRuntime();
		sandboxed(envDisabled, { allowServerEjs: undefined });
		await expect(envDisabled.render("<%= 1 %>")).rejects.toMatchObject({
			code: "server_ejs_disabled",
		});
	});

	it("每次执行使用全新独立 JSContext 并 dispose，跨次执行严格隔离全局状态", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime);
		const first = await sandbox.run({
			template: "<% globalThis.__leaked = 999; %><%= 2 + 3 %>",
			source: "独立上下文1",
			escape: "string",
		});
		expect(first.output).toBe("5");

		const second = await sandbox.run({
			template: "<%= typeof globalThis.__leaked %>",
			source: "独立上下文2",
			escape: "string",
		});
		expect(second.output).toBe("undefined");
	});

	it("回合内 mode=turn 服从 I17 钩子预算超时跳过且后续立即恢复", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime);
		const res = await sandbox.run(
			{
				template: "<% while (true) {} %>",
				source: "回合内超时",
				escape: "string",
			},
			{ mode: "turn", budgetMs: 180 },
		);
		expect(res.output).toBeNull();
		expect(res.trace.outcome).toBe("timeout");
		const recovered = await sandbox.run(
			{ template: "<%= 'ok' %>", source: "超时后恢复", escape: "string" },
			{ mode: "display" },
		);
		expect(recovered.output).toBe("ok");
	});
});
