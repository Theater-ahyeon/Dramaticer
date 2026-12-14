import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildStCardUiScript } from "../src/st-renderer/shim.js";

function boot(
	regexes: readonly {
		readonly name: string;
		readonly findRegex: string;
		readonly replaceString: string;
	}[] = [],
) {
	const window: Record<string, unknown> = {
		addEventListener: () => {},
		console,
		dramaticerBridge: {
			writeState: async () => null,
			readState: async () => null,
		},
	};
	window.window = window;
	vm.createContext(window);
	vm.runInContext(
		buildStCardUiScript({
			storyId: "s-script",
			rendererId: "test",
			nodeId: "n-script",
			characterName: "汐音",
			raw: "",
			mvu: {},
			floorsWindow: [],
			loreEntries: [],
			scripts: [],
			events: {},
			tavernRegexes: regexes.map((entry, index) => ({
				id: `r${index}`,
				name: entry.name,
				enabled: true,
				findRegex: entry.findRegex,
				replaceString: entry.replaceString,
			})),
		}),
		window,
	);
	const helper = window.TavernHelper as {
		readonly triggerSlash: (command: string) => Promise<string>;
		readonly getVariable: (key: string) => unknown;
	};
	return { window, helper };
}

describe("STScript 常用指令", () => {
	it("/break 与 /continue 控制循环并保留提前退出值", async () => {
		const { helper } = boot();
		expect(
			await helper.triggerSlash(
				"/setvar i 0 | /while left=i right=5 rule=lt {: /addvar i 1 | /if left=i right=3 rule=lt {: /continue :} else={: /break 到达三 :} | /echo 不可达 :}",
			),
		).toBe("到达三");
		expect(helper.getVariable("i")).toBe(3);
		expect(
			await helper.triggerSlash("/run {: /break 七 | /echo 不可达 :}"),
		).toBe("七");
		expect(
			await helper.triggerSlash(
				"/setvar outer 0 | /setvar inner 0 | /while left=outer right=2 rule=lt {: /addvar outer 1 | /setvar inner 0 | /while left=inner right=3 rule=lt {: /addvar inner 1 | /if left=inner right=2 rule=eq {: /break :} :} :} | /getvar outer",
			),
		).toBe("2");
		expect(helper.getVariable("inner")).toBe(2);
	});

	it("/roll 使用 droll 公式并把总数写入管道", async () => {
		const { helper } = boot();
		expect(await helper.triggerSlash("/roll 1d1+4 | /addvar key=result")).toBe(
			"5",
		);
		expect(helper.getVariable("result")).toBe(5);
		const rolled = await helper.triggerSlash("/roll 2d6");
		expect(Number(rolled)).toBeGreaterThanOrEqual(2);
		expect(Number(rolled)).toBeLessThanOrEqual(12);
		await expect(helper.triggerSlash("/roll bad")).rejects.toThrow(/骰子/);
	});

	it("/regex 执行已启用的命名正则", async () => {
		const { helper } = boot([
			{ name: "清理", findRegex: "foo", replaceString: "bar" },
		]);
		expect(await helper.triggerSlash("/pass foo | /regex name=清理")).toBe(
			"bar",
		);
		expect(await helper.triggerSlash("/pass foo foo | /regex name=清理")).toBe(
			"bar bar",
		);
		await expect(helper.triggerSlash("/regex name=缺失 foo")).rejects.toThrow(
			/正则/,
		);
		await expect(helper.triggerSlash("/regex foo")).rejects.toThrow(/name/);
	});
});
