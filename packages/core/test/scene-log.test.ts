import { describe, expect, it } from "vitest";
import {
	type BackgroundJob,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	SCENE_LOG_WINDOW_STRIDE,
	type StoryStore,
	createSceneLogHandler,
	readLedger,
	selectStridedFloorWindow,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const FIXED_NOW = Date.UTC(2026, 10, 14, 12, 0, 0);

function llmResult(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: {
			promptTokens: null,
			completionTokens: null,
			totalTokens: null,
			reasoningTokens: null,
			cachedTokens: null,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
}

function createFakeClient(replies: readonly string[]): {
	readonly client: LlmClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmClient = {
		async complete(request) {
			requests.push(request);
			const reply = replies[requests.length - 1];
			if (reply === undefined) {
				throw new Error("假客户端没有更多回复");
			}
			return llmResult(reply);
		},
	};
	return { client, requests };
}

function seedStory(store: StoryStore): void {
	store.createStory({ id: "s1", title: "测试" });
	store.appendNode({
		id: "a1",
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "开场。凛站在教室门口。",
	});
	store.appendNode({
		id: "u1",
		storyId: "s1",
		parentId: "a1",
		role: "user",
		raw: "别动不动就让角色死掉，我想看轻松一点的剧情。",
	});
	store.appendNode({
		id: "a2",
		storyId: "s1",
		parentId: "u1",
		role: "assistant",
		raw: "凛笑了一下，把书合上。",
	});
}

function jobFor(nodeId: string): BackgroundJob {
	return {
		id: 1,
		storyId: "s1",
		nodeId,
		kind: "scene_log",
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: new Date(FIXED_NOW).toISOString(),
		startedAt: new Date(FIXED_NOW).toISOString(),
		finishedAt: null,
	};
}

const FOUR_FIELDS = JSON.stringify({
	beat: "试探",
	states: [
		{
			path: ["scene", "current", "place"],
			op: "set",
			value: "教室",
			confidence: 0.9,
			sourceQuote: "把书合上",
		},
	],
	present: ["凛"],
	sceneEnds: false,
});

describe("场记任务", () => {
	it("一次调用产出节拍、硬状态、在场者与场次边界，状态走结算器写入", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client, requests } = createFakeClient([FOUR_FIELDS]);

		await createSceneLogHandler()({ store, client, job: jobFor("a2") });

		expect(requests).toHaveLength(1);
		expect(requests[0]?.temperature).toBe(0);
		expect(requests[0]?.messages[0]?.content).toContain("beat");
		expect(requests[0]?.messages[1]?.content).toContain("最近楼层的原文");
		expect(readLedger(store, "a2", ["scene", "current"])).toEqual({
			place: "教室",
		});
		expect(store.getLedgerSettlement("a2")).not.toBeNull();
		const log = store.getSceneLog("a2");
		expect(log).toMatchObject({
			nodeId: "a2",
			storyId: "s1",
			beat: "试探",
			present: ["凛"],
			sceneEnds: false,
			bits: [],
			conditions: [],
			quotes: { submitted: 1, verified: 1 },
			repairs: [],
		});
		expect(log?.states).toHaveLength(1);
		expect(log?.states[0]?.sourceQuote).toBe("把书合上");
	});

	it("引文对不上照样按楼层锚点写入；没有得知经过的知情写入作为泄密拒收", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const response = JSON.stringify({
			beat: "冲突升级",
			states: [
				{
					path: ["scene", "current", "place"],
					op: "set",
					value: "教室",
					confidence: 0.9,
					sourceQuote: "把书合上",
				},
				{
					path: ["item", "旧信", "holder"],
					op: "set",
					value: "凛",
					confidence: 0.7,
					sourceQuote: "她走进雨里",
				},
				{
					path: ["character", "凛", "status"],
					op: "set",
					value: "平静",
					confidence: 0.5,
				},
				{
					path: ["knowledge", "老师", "信的内容"],
					op: "set",
					value: { factId: "旧信", text: "信里写着凛的秘密" },
					confidence: 0.6,
					sourceQuote: "老师读完了信",
				},
			],
			present: ["凛"],
			sceneEnds: true,
		});
		const { client } = createFakeClient([response]);

		await createSceneLogHandler()({ store, client, job: jobFor("a2") });

		expect(readLedger(store, "a2", ["scene", "current"])).toEqual({
			place: "教室",
		});
		expect(readLedger(store, "a2", ["item", "旧信"])).toEqual({ holder: "凛" });
		expect(readLedger(store, "a2", ["character", "凛"])).toBeUndefined();
		expect(readLedger(store, "a2", ["knowledge", "老师"])).toBeUndefined();
		const log = store.getSceneLog("a2");
		expect(log?.sceneEnds).toBe(true);
		expect(log?.quotes).toEqual({ submitted: 4, verified: 1 });
		expect(log?.states).toHaveLength(2);
		expect(log?.repairs.map((repair) => repair.reason)).toEqual([
			expect.stringContaining("sourceQuote"),
			expect.stringContaining("让未知情者知道了秘密"),
		]);
		const rejections = store.listMemoryRejections("s1");
		expect(rejections.map((item) => item.reason)).toContain(
			"让未知情者知道了秘密，原文里没有得知的经过",
		);
		// 拒收理由里不再有「引文不逐字」。
		for (const item of rejections) expect(item.reason).not.toContain("原话");
	});

	it("空输出整次失败，不写入任何记录", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client } = createFakeClient([""]);

		await expect(
			createSceneLogHandler()({ store, client, job: jobFor("a2") }),
		).rejects.toThrow();
		expect(store.getSceneLog("a2")).toBeNull();
		expect(store.getLedgerSettlement("a2")).toBeNull();
		expect(readLedger(store, "a2", ["scene", "current"])).toBeUndefined();
	});

	it("同一楼层重复执行覆盖同一行，不新增记录", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client } = createFakeClient([FOUR_FIELDS, FOUR_FIELDS]);

		await createSceneLogHandler()({ store, client, job: jobFor("a2") });
		await createSceneLogHandler()({ store, client, job: jobFor("a2") });

		expect(store.getSceneLog("a2")?.states).toHaveLength(1);
		expect(store.getStateDiffs("a2")).toHaveLength(1);
	});

	it("读取最近一层的场记记录时不跨分支", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const { client } = createFakeClient([FOUR_FIELDS]);
		await createSceneLogHandler()({ store, client, job: jobFor("a2") });
		store.appendNode({
			id: "a3",
			storyId: "s1",
			parentId: "u1",
			role: "assistant",
			raw: "凛把书放进抽屉。",
		});

		expect(store.getLatestSceneLogOnPath("a2")?.nodeId).toBe("a2");
		expect(store.getLatestSceneLogOnPath("a3")).toBeNull();
	});

	it("后台模型偶发漏填 present 时归一为空数组并记录修复，非数组类型仍严格拒绝", async () => {
		const { store } = openTempStore();
		seedStory(store);
		const missingPresent = JSON.stringify({
			beat: "静场过渡",
			states: [],
			sceneEnds: false,
		});
		const wrongTypePresent = JSON.stringify({
			beat: "格式错误",
			states: [],
			present: "凛",
			sceneEnds: false,
		});
		const { client } = createFakeClient([missingPresent, wrongTypePresent]);

		// a1 为开新场且缺少 present 与 sceneCard：归一为 present: []、sceneCard: null，不编造人物且正常落库。
		await createSceneLogHandler()({ store, client, job: jobFor("a1") });
		const log = store.getSceneLog("a1");
		expect(log).toMatchObject({
			nodeId: "a1",
			beat: "静场过渡",
			present: [],
			sceneEnds: false,
			sceneCard: null,
		});
		expect(log?.repairs).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path: ["present"], action: "fill" }),
				expect.objectContaining({ path: ["sceneCard"], action: "delete" }),
			]),
		);

		// present 为非数组类型时仍严格拒收。
		await expect(
			createSceneLogHandler()({ store, client, job: jobFor("a2") }),
		).rejects.toThrow("场记记录.present 必须是数组");
		expect(store.getSceneLog("a2")).toBeNull();
	});

	it("连续多轮下 system 字节 100% 恒定、步进窗口内前序楼层前缀恒定、snapshot 后置且正确传入 cacheBreakpoints 与 promptCacheKey", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "缓存稳定测试" });
		const assistantIds: string[] = [];
		let parent: string | null = null;
		// 连续构造 12 轮（共 24 楼），覆盖窗口未滚动与跨越 SCENE_LOG_WINDOW_STRIDE(16) 滚动两种阶段。
		for (let turn = 1; turn <= 12; turn += 1) {
			const uId = `u${turn}`;
			const aId = `a${turn}`;
			store.appendNode({
				id: uId,
				storyId: "s1",
				parentId: parent,
				role: "user",
				raw: `第 ${turn} 轮玩家行动：走向走廊第 ${turn} 扇门。`,
			});
			store.appendNode({
				id: aId,
				storyId: "s1",
				parentId: uId,
				role: "assistant",
				raw: `第 ${turn} 轮正文：凛推开第 ${turn} 扇门，灯火映亮石砖，拿起了桌上的铜钥匙。`,
			});
			assistantIds.push(aId);
			parent = aId;
		}

		// 交替开启/关闭 parts 与新场首楼，验证 system 字节 100% 不变。
		let toggle = false;
		const replies = assistantIds.map((_id, idx) =>
			JSON.stringify({
				beat: `节拍${idx + 1}`,
				states: [
					{
						path: ["scene", "current", "place"],
						op: "set",
						value: `房间${idx + 1}`,
						confidence: 0.9,
						sourceQuote: `第 ${idx + 1} 扇门`,
					},
				],
				present: ["凛"],
				sceneEnds: idx === 2,
				...(idx === 0 || idx === 3
					? {
							sceneCard: {
								present: [{ who: "凛", want: "找钥匙" }],
								change: "进入下一个房间",
							},
						}
					: {}),
				...(idx % 2 === 0 ? { options: ["继续向前", "回头观察"] } : {}),
				events: [],
				will: [],
			}),
		);
		const { client, requests } = createFakeClient(replies);
		const handler = createSceneLogHandler({
			parts: () => {
				toggle = !toggle;
				return { options: toggle, events: true, will: toggle };
			},
		});

		for (const aId of assistantIds) {
			await handler({ store, client, job: jobFor(aId) });
		}

		expect(requests).toHaveLength(12);
		const firstSystem = requests[0]?.messages[0]?.content;
		expect(typeof firstSystem).toBe("string");
		expect(firstSystem).toContain("sceneCard");
		expect(firstSystem).toContain("options");
		expect(firstSystem).toContain("events");
		expect(firstSystem).toContain("will");

		for (let i = 0; i < requests.length; i += 1) {
			const req = requests[i] as LlmRequest;
			// 1. 连续 12 轮（跨开新场 / 切场 / parts 开关切换）system 提示词 100% 字节恒定
			expect(req.messages[0]?.role).toBe("system");
			expect(req.messages[0]?.content).toBe(firstSystem);
			// 2. 显式 cacheBreakpoints 与 promptCacheKey
			expect(req.promptCacheKey).toBe("dramaticer:settler:s1");
			expect(req.cacheBreakpoints?.bp1MessageIndex).toBe(0);
			expect(req.cacheBreakpoints?.bp2MessageIndex).toBeNull();
			const bp3 = req.cacheBreakpoints?.bp3MessageIndex ?? -1;
			expect(bp3).toBe(req.messages.length - 2);
			// 3. snapshot 与「本轮要求」严格位于最后一条动态 user 消息，不污染前序楼层前缀
			for (let m = 1; m <= bp3; m += 1) {
				expect(req.messages[m]?.content).not.toContain("当前台账快照");
				expect(req.messages[m]?.content).not.toContain("本轮要求：");
			}
			const tail = req.messages.at(-1)?.content ?? "";
			expect(tail).toContain("当前台账快照（截至这一楼）：");
			expect(tail).toContain("本轮要求：");
			expect(tail.indexOf("当前台账快照")).toBeLessThan(
				tail.indexOf("本轮要求："),
			);
		}

		// 4. 步进窗口内前 10 轮（楼层数 2..20 < 6 + 16）合并楼层块严格单调只追加、system 100% 字节复现
		for (let i = 1; i < 10; i += 1) {
			const prev = requests[i - 1] as LlmRequest;
			const curr = requests[i] as LlmRequest;
			expect(curr.messages[0]).toEqual(prev.messages[0]);
			const prevMerged = prev.messages[1]?.content ?? "";
			const currMerged = curr.messages[1]?.content ?? "";
			expect(currMerged.startsWith(prevMerged)).toBe(true);
		}

		// 5. 第 11 轮（len=22 >= 6 + 16）按确定性公式前滚裁掉前 16 楼，第 12 轮与第 11 轮共享新锚点前缀
		const r11 = requests[10] as LlmRequest;
		const r12 = requests[11] as LlmRequest;
		const r11Bp3 = r11.cacheBreakpoints?.bp3MessageIndex as number;
		expect(r11Bp3).toBe(1);
		expect(r12.messages[0]).toEqual(r11.messages[0]);
		expect(
			(r12.messages[1]?.content ?? "").startsWith(
				r11.messages[1]?.content ?? "",
			),
		).toBe(true);

		// 6. selectStridedFloorWindow 边界核验
		const seq = Array.from({ length: 24 }, (_, idx) => idx);
		expect(
			selectStridedFloorWindow(seq.slice(0, 6), 6, SCENE_LOG_WINDOW_STRIDE),
		).toEqual([0, 1, 2, 3, 4, 5]);
		expect(selectStridedFloorWindow(seq.slice(0, 21), 6, 16)).toHaveLength(21);
		expect(selectStridedFloorWindow(seq.slice(0, 22), 6, 16)).toEqual([
			16, 17, 18, 19, 20, 21,
		]);
	});
});
