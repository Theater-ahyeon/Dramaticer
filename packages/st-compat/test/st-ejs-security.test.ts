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
import {
	StEjsPermissionUnavailableError,
	type StEjsRuntime,
	type StEjsSandbox,
	StEjsSandboxTimeoutError,
	StEjsSecurityError,
	createStEjsRuntime,
	createStEjsSandbox,
	probeNodePermissionSupport,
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
		serverHost?: string;
		allowServerEjs?: boolean;
	} = {},
): StEjsSandbox {
	const sandbox = createStEjsSandbox({
		runtime,
		allowServerEjs: true,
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

describe("st-ejs 独立子进程安全回归", () => {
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
		expect(output).toContain("this-env:ok:{}");
		expect(output).toContain("global-process:ok:undefined");
		expect(output).toContain("read-env:blocked:");
		expect(output).toContain("read-data:blocked:");
		expect(output).toContain("dynamic-import:blocked:");
		expect(output).not.toContain("canary-secret-123");
		expect(output).not.toContain("server-password-canary");
		expect(output).not.toContain("file-canary-456");
		expect(output).not.toContain("private-data-canary-789");
		expect(process.env.DRAMATICER_TEST_CANARY_SECRET).toBe("canary-secret-123");
	}, 15_000);

	it("内存炸弹只终止子进程，宿主继续执行", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime);
		const startedAt = performance.now();
		await expect(
			sandbox.execute({
				template:
					"<% const a = []; while (true) a.push(new Array(1e6).fill(1)); %>",
				source: "内存炸弹",
				escape: "string",
			}),
		).rejects.toThrow(/沙箱子进程提前退出|内存|heap|SIGABRT/);
		expect(performance.now() - startedAt).toBeLessThan(10_000);
		expect(await runtime.render("<%= 6 * 7 %>")).toBe("42");
	}, 20_000);

	it("无限死循环在预算内以 SIGKILL 终止并返回超时错误", async () => {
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
		expect(performance.now() - startedAt).toBeLessThan(5_000);
		expect(await runtime.render("<%= 1 + 1 %>")).toBe("2");
	}, 10_000);

	it("非回环监听默认拒绝服务端 EJS 并给出结构化安全原因", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime, {
			serverHost: "0.0.0.0",
			allowServerEjs: undefined,
		});
		await expect(runtime.render("<%= 1 %>")).rejects.toMatchObject({
			name: "StEjsSecurityError",
			code: "server_ejs_disabled",
		});
		await expect(runtime.render("<%= 1 %>")).rejects.toBeInstanceOf(
			StEjsSecurityError,
		);
	});

	it("显式 false 或环境变量 0 在回环地址也拒绝执行", async () => {
		const disabled = createStEjsRuntime();
		sandboxed(disabled, { allowServerEjs: false });
		await expect(disabled.render("<%= 1 %>")).rejects.toMatchObject({
			code: "server_ejs_disabled",
		});

		process.env.DRAMATICER_ALLOW_SERVER_EJS = "0";
		const envDisabled = createStEjsRuntime();
		sandboxed(envDisabled, { allowServerEjs: undefined });
		await expect(envDisabled.render("<%= 1 %>")).rejects.toMatchObject({
			code: "server_ejs_disabled",
		});
	});

	it("D12：同故事常驻热子进程复用 PID 且跨次执行隔离 VM 上下文；空闲或 dispose 后立即回收", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime, { idleMs: 180 });
		const first = await sandbox.run({
			template: "<% globalThis.__leaked = 999; %><%= 2 + 3 %>",
			source: "热复用1",
			escape: "string",
		});
		expect(first.output).toBe("5");
		const pid1 = sandbox.activeChildPid;
		expect(pid1).not.toBeNull();

		const second = await sandbox.run({
			template: "<%= typeof globalThis.__leaked %>",
			source: "热复用2",
			escape: "string",
		});
		expect(second.output).toBe("undefined");
		expect(sandbox.activeChildPid).toBe(pid1);

		await new Promise((resolve) => setTimeout(resolve, 260));
		expect(sandbox.activeChildPid).toBeNull();

		const third = await sandbox.run({
			template: "<%= 9 %>",
			source: "热复用3",
			escape: "string",
		});
		expect(third.output).toBe("9");
		expect(sandbox.activeChildPid).not.toBeNull();
		await sandbox.dispose();
		expect(sandbox.activeChildPid).toBeNull();
	}, 15_000);

	it("D12：process.permission 不可用时复杂 JS fail-closed 拒绝执行，安全子集走纯 AST 且零子进程", async () => {
		expect(probeNodePermissionSupport()).toBe(true);
		const runtime = createStEjsRuntime();
		const sandbox = sandboxed(runtime, {
			permissionProbe: () => false,
		});
		// 复杂任意 JS（箭头函数）严格 fail-closed，绝不降级裸跑
		await expect(
			sandbox.run({
				template: "<% const fn = () => 1 + 1; %><%= fn() %>",
				source: "能力探测失败-复杂JS",
				escape: "string",
			}),
		).rejects.toBeInstanceOf(StEjsPermissionUnavailableError);
		expect(sandbox.activeChildPid).toBeNull();
		// 安全子集表达式通过纯 AST 求值，同样零子进程
		const astRes = await sandbox.run({
			template: "<%= 1 + 1 %>",
			source: "能力探测失败-安全子集",
			escape: "string",
		});
		expect(astRes.output).toBe("2");
		expect(sandbox.activeChildPid).toBeNull();
	});

	it("D12：回合内 mode=turn 服从 I17 钩子预算超时跳过并回收热进程", async () => {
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
		expect(sandbox.activeChildPid).toBeNull();
		const recovered = await sandbox.run(
			{ template: "<%= 'ok' %>", source: "超时后恢复", escape: "string" },
			{ mode: "display" },
		);
		expect(recovered.output).toBe("ok");
	}, 15_000);
});
