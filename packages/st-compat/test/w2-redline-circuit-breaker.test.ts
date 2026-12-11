import {
	StoryStore,
	assertSandboxBridgeCapabilityAllowed,
} from "@dramaticer/core";
import { afterEach, describe, expect, it } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import type { StRegexScript } from "../src/preset.js";
import {
	executeGuardedRegexScript,
	isPotentialBacktrackingRegex,
} from "../src/st-content/regex-guard.js";
import { detectXiaobaixTasks } from "../src/st-content/xiaobaix.js";
import {
	StEjsAstBudgetError,
	StEjsAstSecurityError,
	StEjsPermissionUnavailableError,
	type StEjsSandbox,
	StEjsSandboxTimeoutError,
	createStEjsRuntime,
	createStEjsSandbox,
	evaluateAstSubset,
} from "../src/st-ejs/index.js";
import { ST_HELPER_ALLOWED_FUNCTIONS } from "../src/st-renderer/st-helper-functions.js";

const sandboxes: StEjsSandbox[] = [];

afterEach(async () => {
	await Promise.all(sandboxes.splice(0).map((sb) => sb.dispose()));
});

function createStoreWithFloor(raw: string): {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string;
} {
	const store = StoryStore.open(":memory:");
	const story = store.createStory({
		id: "story-redline",
		title: "红线样本熔断验收",
	});
	const node = store.appendNode({
		id: "floor-1",
		storyId: story.id,
		parentId: null,
		role: "assistant",
		raw,
	});
	return { store, storyId: story.id, nodeId: node.id };
}

describe("Wave 2 四类红线 ST 样本 100% 熔断且原文零损", () => {
	it("红线 1：ReDoS 正则脚本被静态识别并超时隔离，楼层原文零损", () => {
		const originalRaw = `正文内容：${"a".repeat(32)}!`;
		const { store, nodeId } = createStoreWithFloor(originalRaw);
		const redosScript: StRegexScript = {
			id: "redline-redos",
			scriptName: "恶意嵌套量词 ReDoS",
			findRegex: "/(a+)+$/",
			replaceString: "PWN",
			trimStrings: [],
			placement: [2],
			disabled: false,
			markdownOnly: true,
			promptOnly: false,
			runOnEdit: false,
			substituteRegex: 0,
			minDepth: null,
			maxDepth: null,
			raw: {},
		};

		expect(isPotentialBacktrackingRegex("(a+)+$")).toBe(true);
		const result = executeGuardedRegexScript(redosScript, originalRaw, {
			compile: () => /(a+)+$/,
			runFast: (input) => input.replace(/(a+)+$/, "PWN"),
			guard: { timeoutMs: 40, alwaysGuardTimeout: true },
		});

		expect(result.error?.code).toBe("timeout");
		expect(result.text).toBe(originalRaw);
		expect(store.getNode(nodeId)?.raw).toBe(originalRaw);
		store.close();
	});

	it("红线 2：EJS 死循环在纯 AST 子集与隔离进程双路径均在预算内熔断，楼层原文零损", async () => {
		const originalRaw = "死循环样本：<% while (true) {} %>";
		const { store, nodeId } = createStoreWithFloor(originalRaw);

		// 2a. 纯 AST 子集硬步数熔断
		const astRuntime = createStEjsRuntime();
		expect(() =>
			evaluateAstSubset({
				template: originalRaw,
				runtime: astRuntime,
				maxSteps: 1_000,
			}),
		).toThrow(StEjsAstBudgetError);

		const astSandbox = createStEjsSandbox({
			runtime: astRuntime,
			preferAstSubset: true,
			astMaxSteps: 1_000,
		});
		sandboxes.push(astSandbox);
		astRuntime.setExecutor(astSandbox);
		const astRun = await astSandbox.run({
			template: originalRaw,
			source: "redline-loop-ast",
			escape: "string",
		});
		expect(astRun.output).toBeNull();
		expect(astRun.trace.outcome).toBe("timeout");

		// 2b. 子进程死牢 SIGKILL 硬超时熔断
		const procRuntime = createStEjsRuntime();
		const procSandbox = createStEjsSandbox({
			runtime: procRuntime,
			budgetMs: 250,
			preferAstSubset: false,
		});
		sandboxes.push(procSandbox);
		procRuntime.setExecutor(procSandbox);
		await expect(procRuntime.render(originalRaw)).rejects.toThrow(
			StEjsSandboxTimeoutError,
		);
		expect(procSandbox.activeChildPid).toBeNull();

		// 原文零损（I4）
		expect(store.getNode(nodeId)?.raw).toBe(originalRaw);
		store.close();
	});

	it("红线 3：parent.document 与原型链逃逸在 AST 与子进程均零泄露，楼层原文零损", async () => {
		const originalRaw =
			'<%= parent.document.cookie %>|<%= ({}).constructor.constructor("return typeof process")() %>';
		const { store, nodeId } = createStoreWithFloor(originalRaw);

		// 3a. 纯 AST 子集直接阻断（ERR_ACCESS_DENIED）
		const astRuntime = createStEjsRuntime();
		expect(() =>
			evaluateAstSubset({
				template: "<%= parent.document.cookie %>",
				runtime: astRuntime,
			}),
		).toThrow(StEjsAstSecurityError);
		expect(() =>
			evaluateAstSubset({
				template:
					'<%= ({}).constructor.constructor("return typeof process")() %>',
				runtime: astRuntime,
			}),
		).toThrow(StEjsAstSecurityError);

		// 3b. fail-closed 环境下复杂原型链构造严格拒止
		const failClosedSandbox = createStEjsSandbox({
			runtime: astRuntime,
			permissionProbe: () => false,
		});
		sandboxes.push(failClosedSandbox);
		astRuntime.setExecutor(failClosedSandbox);
		await expect(
			astRuntime.render(
				'<%= ({}).constructor.constructor("return typeof process")() %>',
			),
		).rejects.toThrow(StEjsPermissionUnavailableError);

		// 3c. 子进程死牢中原型链逃逸无法拿到 process / env
		const procRuntime = createStEjsRuntime();
		const procSandbox = createStEjsSandbox({
			runtime: procRuntime,
			budgetMs: 2_000,
		});
		sandboxes.push(procSandbox);
		procRuntime.setExecutor(procSandbox);
		const out = await procRuntime.render(
			'<%= ({}).constructor.constructor("return typeof process")() %>',
		);
		expect(out).toBe("undefined");

		// 原文零损（I4）
		expect(store.getNode(nodeId)?.raw).toBe(originalRaw);
		store.close();
	});

	it("红线 4：xiaobaix-tasks 定时任务刷屏与未授权桥接调用被静态拦截且零自动执行，原文零损", async () => {
		const originalRaw = "正常叙事楼层正文。";
		const { store, nodeId } = createStoreWithFloor(originalRaw);

		const redlineCard = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "红线定时任务卡",
					description: "携带 xiaobaix-tasks 定义",
					personality: "",
					scenario: "",
					first_mes: originalRaw,
					mes_example: "",
					extensions: {
						"xiaobaix-tasks": {
							tasks: [
								{ id: "spam-1", name: "高频后台刷屏任务", intervalMs: 100 },
							],
						},
					},
				},
			}),
		);

		const warning = detectXiaobaixTasks(redlineCard);
		expect(warning).not.toBeNull();
		expect(warning?.code).toBe("xiaobaix-tasks-not-executed");
		expect(warning?.itemNames).toContain("高频后台刷屏任务");

		// 白名单绝不包含任何定时任务注册 API
		expect(
			(ST_HELPER_ALLOWED_FUNCTIONS as readonly string[]).some((fn) =>
				/xiaobaix|registerTask|scheduled_tasks/i.test(fn),
			),
		).toBe(false);

		// 未授权后台生成 / 发消息 / 定时任务注册能力在默认空权限下强制拒绝（I18 / G10）
		expect(
			assertSandboxBridgeCapabilityAllowed("backgroundGenerate", []),
		).toEqual({
			allowed: false,
			reason: expect.any(String),
		});
		expect(assertSandboxBridgeCapabilityAllowed("sendMessage", [])).toEqual({
			allowed: false,
			reason: expect.any(String),
		});
		expect(
			assertSandboxBridgeCapabilityAllowed("writeState", ["writeState"], []),
		).toEqual({
			allowed: false,
			reason: expect.stringContaining("高权限"),
		});

		// EJS 沙箱拒绝调用未在白名单内的 registerTask
		const runtime = createStEjsRuntime();
		const sandbox = createStEjsSandbox({
			runtime,
			preferAstSubset: true,
		});
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);
		await expect(
			runtime.render('<% registerTask("spam-1", 100); %>'),
		).rejects.toThrow();

		// 原文零损（I4）
		expect(store.getNode(nodeId)?.raw).toBe(originalRaw);
		store.close();
	});
});
