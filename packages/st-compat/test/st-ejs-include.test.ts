import { afterEach, describe, expect, it } from "vitest";
import {
	type StEjsRuntime,
	type StEjsSandbox,
	createStEjsRuntime,
	createStEjsSandbox,
} from "../src/st-ejs/index.js";
import { StEjsTemplateRegistry } from "../src/st-ejs/templates.js";

const sandboxes: StEjsSandbox[] = [];

function runtimeWithTemplates(templates: Readonly<Record<string, string>>): {
	runtime: StEjsRuntime;
	sandbox: StEjsSandbox;
} {
	const runtime = createStEjsRuntime({ templates });
	const sandbox = createStEjsSandbox({ runtime });
	runtime.setExecutor(sandbox);
	sandboxes.push(sandbox);
	return { runtime, sandbox };
}

afterEach(async () => {
	await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.dispose()));
});

describe("EJS include 注册表", () => {
	it("注册表拒绝空白名称，并允许注册后覆盖同名模板", () => {
		const registry = new StEjsTemplateRegistry();
		expect(() => registry.register("   ", "正文")).toThrow(/非空字符串/);
		expect(() => registry.read("缺失")).toThrow(/未注册/);
		registry.register("片段", "旧正文");
		registry.register("片段", "新正文");
		expect(registry.size).toBe(1);
	});
	it("只渲染已注册的模板，并接受 include 数据", async () => {
		const { runtime } = runtimeWithTemplates({
			片段: "你好，<%= name %>",
		});
		expect(
			await runtime.render('<%- await include("片段", { name: "汐音" }) %>', {
				source: "预设",
			}),
		).toBe("你好，汐音");
	});

	it("未注册名称与路径遍历直接报错，不读取宿主文件", async () => {
		const { runtime } = runtimeWithTemplates({ 片段: "正文" });
		await expect(runtime.render("<%- include('缺失') %>")).rejects.toThrow(
			/未注册/,
		);
		await expect(
			runtime.render("<%- include('../../../.env') %>"),
		).rejects.toThrow(/未注册/);
		await expect(
			runtime.render("<%- include('/etc/passwd') %>"),
		).rejects.toThrow(/未注册/);
	});

	it("宿主运行路径也使用同一注册表", async () => {
		const runtime = createStEjsRuntime({ templates: { 片段: "正文" } });
		expect(await runtime.render("<%- await include('片段') %>")).toBe("正文");
	});
});
