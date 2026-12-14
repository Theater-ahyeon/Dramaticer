import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildStCardUiScript } from "../src/st-renderer/shim.js";

function boot(
	floors: readonly { readonly role: string; readonly message: string }[],
	continueBridge?: (
		request: Record<string, unknown>,
	) => Promise<{ text: string }>,
) {
	const requests: Record<string, unknown>[] = [];
	const window: Record<string, unknown> = {
		addEventListener: () => {},
		console,
		dramaticerBridge: {
			writeState: async () => null,
			readState: async () => null,
			...(continueBridge === undefined
				? {}
				: {
						backgroundGenerate: async (request: Record<string, unknown>) => {
							requests.push(request);
							return continueBridge(request);
						},
					}),
		},
	};
	window.window = window;
	vm.createContext(window);
	vm.runInContext(
		buildStCardUiScript({
			storyId: "s-continue",
			rendererId: "test",
			nodeId: "n-continue",
			characterName: "汐音",
			raw: "",
			mvu: {},
			floorsWindow: floors.map((floor, index) => ({
				message_id: index,
				nodeId: `n-${index}`,
				role: floor.role as "user" | "assistant" | "system",
				name: floor.role === "user" ? "你" : "汐音",
				message: floor.message,
				is_hidden: false,
				swipe_id: 0,
			})),
			loreEntries: [],
			scripts: [],
			events: {},
		}),
		window,
	);
	const helper = window.TavernHelper as {
		readonly triggerSlash: (command: string) => Promise<string>;
	};
	return { helper, requests };
}

const history = [
	{ role: "user", message: "推开门" },
	{ role: "assistant", message: "门后是一条长廊。" },
];

describe("/continue 续写", () => {
	it("通过真实垫片入口携带末尾助手正文请求续写，并返回生成文本", async () => {
		const { helper, requests } = boot(history, async () => ({
			text: "走廊尽头亮着灯。",
		}));
		expect(await helper.triggerSlash("/continue")).toBe("走廊尽头亮着灯。");
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			renderer: "test",
			mode: "quiet",
			prompt:
				"接着上面的内容继续写，不要重复已经写过的部分，直接从断开的地方开始。",
			orderedPrompts: history.map((floor) => ({
				role: floor.role,
				content: floor.message,
			})),
		});
	});

	it("接受自定义续写指令，并保留长助手正文的末尾", async () => {
		const latest = `开头${"正文".repeat(9000)}末尾`;
		const { helper, requests } = boot(
			[...history, { role: "assistant", message: latest }],
			async () => ({ text: "续写" }),
		);
		expect(await helper.triggerSlash("/continue 只续写环境")).toBe("续写");
		const request = requests[0] as {
			prompt: string;
			orderedPrompts: { content: string }[];
		};
		expect(request.prompt).toBe("只续写环境");
		expect(request.orderedPrompts).toHaveLength(1);
		expect(request.orderedPrompts[0].content.endsWith("末尾")).toBe(true);
		expect(
			request.orderedPrompts.reduce(
				(total, item) => total + item.content.length,
				0,
			),
		).toBeLessThanOrEqual(16000);
	});

	it("循环内 /continue 只跳过本轮，不请求续写", async () => {
		const { helper, requests } = boot(history, async () => ({
			text: "不可调用",
		}));
		expect(
			await helper.triggerSlash(
				"/setvar i 0 | /while left=i right=3 rule=lt {: /addvar i 1 | /if left=i right=2 rule=eq {: /continue :} | /echo 抵达 :}",
			),
		).toBe("抵达");
		expect(requests).toHaveLength(0);
	});

	it("非循环闭包内 /continue 仍执行续写", async () => {
		const { helper, requests } = boot(history, async () => ({
			text: "续写正文",
		}));
		expect(await helper.triggerSlash("/run {: /continue :}")).toBe("续写正文");
		expect(requests).toHaveLength(1);
	});

	it("没有末尾助手正文或桥接能力时明确报错", async () => {
		const empty = boot([{ role: "user", message: "推开门" }], async () => ({
			text: "不可调用",
		}));
		await expect(empty.helper.triggerSlash("/continue")).rejects.toThrow(
			/没有可续写的助手正文/,
		);
		expect(empty.requests).toHaveLength(0);
		const unavailable = boot(history);
		await expect(unavailable.helper.triggerSlash("/continue")).rejects.toThrow(
			/backgroundGenerate/,
		);
	});
});
