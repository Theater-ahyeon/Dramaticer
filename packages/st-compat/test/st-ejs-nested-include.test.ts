import { afterEach, describe, expect, it } from "vitest";
import {
	type StEjsRuntime,
	type StEjsSandbox,
	createStEjsRuntime,
	createStEjsSandbox,
} from "../src/st-ejs/index.js";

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

describe("EJS 嵌套 include", () => {
	it("经真实运行时入口渲染多级 include，并传递数据与变量", async () => {
		const { runtime } = runtimeWithTemplates({
			甲: "甲[<%- include('乙', { name: '汐音' }) %>]",
			乙: "乙[<%- include('丙') %>]",
			丙: "<%= name %>:<%= getvar('score') %>",
		});
		await runtime.invokeSandboxFunction("setvar", ["score", 7]);
		expect(await runtime.render("前<%- include('甲') %>后")).toBe(
			"前甲[乙[汐音:7]]后",
		);
	});

	it("显式 await include 时保留包含异步调用的模板", async () => {
		const { runtime } = runtimeWithTemplates({
			甲: "<%- await include('乙') %>",
			乙: "<%- await Promise.resolve('异步正文') %>",
		});
		expect(await runtime.render("<%- await include('甲') %>")).toBe("异步正文");
	});

	it("EJS 原生 include 的循环引用同样被拒绝", async () => {
		const { runtime } = runtimeWithTemplates({
			甲: "<%- include('乙') %>",
			乙: "<%- include('甲') %>",
		});
		await expect(runtime.render("<%- include('甲') %>")).rejects.toThrow(
			/循环引用/,
		);
	});

	it("同一模板可以重复 include，不误报循环引用", async () => {
		const { runtime } = runtimeWithTemplates({
			甲: "<%- include('乙') %>",
			乙: "正文",
		});
		expect(
			await runtime.render("<%- include('甲') %>|<%- include('甲') %>"),
		).toBe("正文|正文");
	});

	it("直接与间接循环引用都给出明确错误", async () => {
		const direct = runtimeWithTemplates({ 甲: "<%- include('甲') %>" });
		await expect(direct.runtime.render("<%- include('甲') %>")).rejects.toThrow(
			/循环引用.*甲/,
		);
		const indirect = runtimeWithTemplates({
			甲: "<%- include('乙') %>",
			乙: "<%- include('丙') %>",
			丙: "<%- include('甲') %>",
		});
		await expect(
			indirect.runtime.render("<%- include('甲') %>"),
		).rejects.toThrow(/循环引用.*甲/);
	});

	it("超过深度上限时给出明确错误", async () => {
		const templates: Record<string, string> = {};
		for (let index = 0; index < 65; index += 1) {
			templates[`片段${index}`] = `<%- include('片段${index + 1}') %>`;
		}
		templates.片段65 = "终点";
		const { runtime } = runtimeWithTemplates(templates);
		await expect(runtime.render("<%- include('片段0') %>")).rejects.toThrow(
			/include 嵌套超过 64 层/,
		);
	});
});
