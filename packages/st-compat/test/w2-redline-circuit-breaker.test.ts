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
	type StEjsSandbox,
	StEjsSandboxTimeoutError,
	createStEjsRuntime,
	createStEjsSandbox,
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
	it("红线 1：ReDoS 正则经 re2js 线性完结与 QuickJS 45ms 回退熔断双防护，楼层原文零损", () => {
		const originalRaw = `正文内容：${"a".repeat(32)}!`;
		const { store, nodeId } = createStoreWithFloor(originalRaw);
		const nestedScript: StRegexScript = {
			id: "redline-redos-re2",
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
		const linearResult = executeGuardedRegexScript(nestedScript, originalRaw, {
			compile: () => /(a+)+$/,
		});
		expect(linearResult.engine).toBe("re2js");
		expect(linearResult.error).toBeNull();
		expect(linearResult.durationMs).toBeLessThan(15);
		expect(linearResult.text).toBe(originalRaw);

		const pcreRedosScript: StRegexScript = {
			...nestedScript,
			id: "redline-redos-pcre",
			scriptName: "恶意前瞻 ReDoS",
			findRegex: "/(?=(a+)+b)a+$/",
		};
		const fallbackResult = executeGuardedRegexScript(
			pcreRedosScript,
			originalRaw,
			{
				compile: () => /(?=(a+)+b)a+$/,
				guard: { timeoutMs: 40 },
			},
		);
		expect(fallbackResult.engine).toBe("quickjs");
		expect(fallbackResult.error?.code).toBe("timeout");
		expect(fallbackResult.durationMs).toBeLessThan(100);
		expect(fallbackResult.text).toBe(originalRaw);
		expect(store.getNode(nodeId)?.raw).toBe(originalRaw);
		store.close();
	});

	it("红线 2：EJS 死循环在 QuickJS-WASM 沙箱 ticks/超时双护栏内熔断，楼层原文零损", async () => {
		const originalRaw = "死循环样本：<% while (true) {} %>";
		const { store, nodeId } = createStoreWithFloor(originalRaw);

		const runtime = createStEjsRuntime();
		const sandbox = createStEjsSandbox({
			runtime,
			budgetMs: 250,
			maxTicks: 200_000,
		});
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		const runResult = await sandbox.run({
			template: originalRaw,
			source: "redline-loop-wasm",
			escape: "string",
		});
		expect(runResult.output).toBeNull();
		expect(runResult.trace.outcome).toBe("timeout");

		await expect(runtime.render(originalRaw)).rejects.toThrow(
			StEjsSandboxTimeoutError,
		);

		// 原文零损（I4）
		expect(store.getNode(nodeId)?.raw).toBe(originalRaw);
		store.close();
	});

	it("红线 3：parent.document 与原型链逃逸在 QuickJS-WASM 零泄露，楼层原文零损", async () => {
		const originalRaw =
			'<%= parent.document.cookie %>|<%= ({}).constructor.constructor("return typeof process")() %>';
		const { store, nodeId } = createStoreWithFloor(originalRaw);

		const runtime = createStEjsRuntime();
		const sandbox = createStEjsSandbox({
			runtime,
			budgetMs: 2_000,
		});
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		await expect(
			runtime.render("<%= parent.document.cookie %>"),
		).rejects.toThrow();

		const out = await runtime.render(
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
		const sandbox = createStEjsSandbox({ runtime });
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
