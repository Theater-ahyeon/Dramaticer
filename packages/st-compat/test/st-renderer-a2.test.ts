import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	StoryPluginAssembler,
	StoryStore,
	compileTurnContext,
	createCompiledTurnIR,
	readStorySandboxPromptInjections,
	updateStoryPluginScope,
	upsertStorySandboxPromptInjections,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	ST_CARD_SANDBOX_PLUGIN_ID,
	ST_HELPER_TAVERN_EVENTS,
	applySandboxPromptInjectionsToIR,
	buildStCardUiScript,
	createStCompatHostExtensions,
} from "../src/index.js";

function openStore(): StoryStore {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-st-a2-"));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

interface ShimHarness {
	readonly window: Record<string, unknown>;
	readonly bridgeCalls: { readonly method: string; readonly arg: unknown }[];
	readonly promptCalls: { readonly op: string; readonly payload: unknown }[];
}

function bootShim(
	options: {
		readonly onBridge?: (method: string, arg: unknown) => unknown;
		readonly onPrompts?: (op: string, payload: unknown) => unknown;
	} = {},
): ShimHarness {
	const bridgeCalls: { readonly method: string; readonly arg: unknown }[] = [];
	const promptCalls: { readonly op: string; readonly payload: unknown }[] = [];
	const bridgeMethods = [
		"readState",
		"writeState",
		"readFloors",
		"mutateFloors",
		"readLore",
		"writeLore",
		"fillInput",
		"sendMessage",
		"openImage",
		"overlay",
		"events",
		"storage",
		"backgroundGenerate",
	];
	const bridge: Record<string, (arg: unknown) => Promise<unknown>> = {};
	for (const method of bridgeMethods) {
		bridge[method] = async (arg: unknown) => {
			bridgeCalls.push({ method, arg });
			if (options.onBridge) return await options.onBridge(method, arg);
			return null;
		};
	}
	const promptBridge = {
		inject: async (payload: unknown) => {
			promptCalls.push({ op: "inject", payload });
			return options.onPrompts
				? await options.onPrompts("inject", payload)
				: {};
		},
		uninject: async (payload: unknown) => {
			promptCalls.push({ op: "uninject", payload });
			return options.onPrompts
				? await options.onPrompts("uninject", payload)
				: {};
		},
		list: async () => {
			promptCalls.push({ op: "list", payload: {} });
			return options.onPrompts ? await options.onPrompts("list", {}) : {};
		},
	};
	const fakeWindow: Record<string, unknown> = {
		dramaticerBridge: bridge,
		dramaticerSandboxPrompts: promptBridge,
		addEventListener: () => {},
		console,
	};
	fakeWindow.window = fakeWindow;
	const script = buildStCardUiScript({
		storyId: "story-a2",
		rendererId: "st-helper-host",
		nodeId: "n1",
		characterName: "汐音",
		raw: "开场白内容",
		mvu: { hp: 10 },
		nativeState: { scene: { time: "夜" } },
		floorsWindow: [
			{
				message_id: 0,
				nodeId: "n0",
				role: "assistant",
				name: "汐音",
				message: "第一楼",
				is_hidden: false,
				swipe_id: 0,
				swipes: ["第一楼"],
			},
			{
				message_id: 1,
				nodeId: "n1",
				role: "user",
				name: "你",
				message: "第二楼",
				is_hidden: false,
				swipe_id: 0,
				swipes: ["第二楼"],
			},
		],
		loreEntries: [
			{
				id: "lore-1",
				name: "古钟",
				content: "午夜会响",
				constant: true,
				keywords: ["钟"],
				disabled: false,
				locked: false,
			},
		],
		scripts: [],
		events: ST_HELPER_TAVERN_EVENTS,
	});
	vm.createContext(fakeWindow);
	vm.runInContext(script, fakeWindow);
	return { window: fakeWindow, bridgeCalls, promptCalls };
}

describe("A2：TavernHelper API、提示词注入池、管道 Slash 与后台静默生成", () => {
	it("injectPrompts / uninjectPrompts 桥接故事注入池，并经 compat.st-card-sandbox 以有界预算编入 IR 且支持一次性自动清理", async () => {
		const harness = bootShim({
			onPrompts: (op, payload) => {
				if (op === "inject") {
					const body = payload as { readonly prompts: readonly unknown[] };
					return { injections: body.prompts };
				}
				return { injections: [] };
			},
		});
		const helper = harness.window.TavernHelper as {
			readonly injectPrompts: (
				prompts: unknown,
				options?: unknown,
			) => Promise<unknown[]>;
			readonly uninjectPrompts: (ids?: unknown) => Promise<unknown[]>;
		};
		const injected = await helper.injectPrompts(
			[
				{
					id: "hud-rule",
					content: "保持界面状态同步",
					position: "in_chat",
					depth: 1,
					role: "system",
				},
			],
			{ once: true },
		);
		expect(injected).toHaveLength(1);
		expect(harness.promptCalls[0]?.op).toBe("inject");
		await helper.uninjectPrompts(["hud-rule"]);
		expect(harness.promptCalls[1]?.op).toBe("uninject");

		// 验证服务端 compat.st-card-sandbox 钩子 + 有界预算 + afterTurn 清理 ephemeral
		const store = openStore();
		store.createStory({ id: "s1", title: "注入测试" });
		updateStoryPluginScope(store, "s1", {
			profileId: DEFAULT_STORY_PLUGIN_PROFILE_ID,
			switches: { [ST_CARD_SANDBOX_PLUGIN_ID]: true },
		});
		upsertStorySandboxPromptInjections(store, "s1", [
			{
				id: "pre",
				content: "前置设定",
				position: "before_prompt",
				role: "system",
				order: 10,
			},
			{
				id: "mid",
				content: "历史中插提醒",
				position: "in_chat",
				depth: 1,
				role: "system",
				order: 20,
			},
			{
				id: "once-note",
				content: "仅本轮有效",
				position: "after_prompt",
				role: "system",
				order: 30,
				ephemeral: true,
			},
		]);
		const ext = createStCompatHostExtensions();
		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: null,
			extensions: ext,
		});
		expect(scope.transportRewriter).not.toBeNull();
		const baseIR = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "角色设定" }],
			chapterArchives: [],
			historyBlocks: [
				{ nodeId: "a0", role: "assistant", content: "历史楼0" },
				{ nodeId: "u1", role: "user", content: "玩家发言" },
			],
			hotSuffix: [],
			contract: null,
			assistantPrefill: null,
			cache: {
				degraded: false,
				degradationReason: null,
				breakFloor: null,
				coldPrefixHash: "h1",
				zoneTokens: {
					coldPrefix: 10,
					chapterArchives: 0,
					historyBlocks: 20,
					hotSuffix: 0,
					contract: 0,
				},
			},
		});
		const compiled = compileTurnContext({
			assembled: {
				messages: [
					{ role: "system", content: "角色设定" },
					{ role: "assistant", content: "历史楼0" },
					{ role: "user", content: "玩家发言" },
				],
				segments: [
					{
						segmentId: "character",
						kind: "slot",
						slot: "character",
						source: "character",
						messages: [{ role: "system", content: "角色设定" }],
						tokens: 10,
					},
					{
						segmentId: "history",
						kind: "slot",
						slot: "history",
						source: "history",
						messages: [
							{ role: "assistant", content: "历史楼0" },
							{ role: "user", content: "玩家发言" },
						],
						tokens: 20,
					},
				],
				trace: {
					budgetTokens: 4096,
					totalTokens: 30,
					entries: [],
				},
				references: {
					loreEntryIds: [],
					sceneAnalysisNodeId: null,
					retrievalNodeIds: [],
				},
			},
			budgetTokens: 4096,
			transportRewriter: scope.transportRewriter,
			transportRewriterPlugin: ST_CARD_SANDBOX_PLUGIN_ID,
			rewriterBudgetMs: 1_000,
		});
		expect(compiled.messages.map((m) => m.content)).toContain("前置设定");
		expect(compiled.messages.map((m) => m.content)).toContain("历史中插提醒");
		expect(compiled.messages.map((m) => m.content)).toContain("仅本轮有效");
		expect(compiled.cache.degradationReason).toContain(
			"compat.st-card-sandbox",
		);

		// 预算上限严格裁剪超额注入
		const tight = applySandboxPromptInjectionsToIR(
			baseIR,
			[
				{
					id: "small",
					content: "短",
					position: "after_prompt",
					depth: 0,
					role: "system",
					order: 1,
					ephemeral: false,
					shouldScan: false,
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "huge",
					content: "超长内容".repeat(400),
					position: "after_prompt",
					depth: 0,
					role: "system",
					order: 2,
					ephemeral: false,
					shouldScan: false,
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			],
			15,
		);
		expect(tight.messages.some((m) => m.content === "短")).toBe(true);
		expect(tight.messages.some((m) => m.content.includes("超长内容"))).toBe(
			false,
		);
		expect(tight.degradationReason).toContain("超预算跳过 1 条");

		// afterTurnHooks 清理 ephemeral，保留常驻注入
		for (const hook of scope.afterTurnHooks) {
			await hook.onAfterTurn({
				storyId: "s1",
				userNodeId: "u1",
				assistantNodeId: "a2",
				raw: "清理临时注入",
			});
		}
		expect(
			readStorySandboxPromptInjections(store, "s1").map((e) => e.id),
		).toEqual(["pre", "mid"]);
		await scope.dispose();
	});

	it("补齐 getWorldbook/setWorldbook/createLorebookEntries、deleteChatMessages（I4 仅隐藏/分支）与完整只读 SillyTavern.getContext()", async () => {
		const harness = bootShim({
			onBridge: (method, arg) => {
				if (method === "readLore") {
					return {
						entries: [
							{
								id: "l1",
								name: "雾都",
								content: "常年大雾",
								constant: false,
								keywords: ["雾"],
								disabled: false,
								locked: false,
							},
						],
					};
				}
				if (method === "writeLore") {
					const body = arg as { readonly entries: readonly unknown[] };
					return { entries: body.entries };
				}
				if (method === "mutateFloors") {
					return {
						messages: [
							{
								message_id: 0,
								nodeId: "n0",
								role: "assistant",
								name: "汐音",
								message: "第一楼",
								is_hidden: false,
								swipe_id: 0,
								swipes: ["第一楼"],
							},
							{
								message_id: 1,
								nodeId: "n1",
								role: "user",
								name: "你",
								message: "第二楼",
								is_hidden: true,
								swipe_id: 0,
								swipes: ["第二楼"],
							},
						],
					};
				}
				return null;
			},
		});
		const helper = harness.window.TavernHelper as {
			readonly getWorldbook: (name?: string) => Promise<
				readonly {
					readonly id: string;
					readonly uid: string;
					readonly comment: string;
					readonly enabled: boolean;
					readonly keys: readonly string[];
				}[]
			>;
			readonly setWorldbook: (
				name: string,
				entries: unknown[],
			) => Promise<unknown>;
			readonly createLorebookEntries: (
				name: string,
				entries: unknown[],
			) => Promise<unknown>;
			readonly deleteChatMessages: (
				ids: unknown,
				options?: unknown,
			) => Promise<unknown>;
		};
		const book = await helper.getWorldbook("汐音");
		expect(book[0]?.uid).toBe("l1");
		expect(book[0]?.comment).toBe("雾都");
		expect(book[0]?.enabled).toBe(true);
		expect(book[0]?.keys).toEqual(["雾"]);

		await helper.setWorldbook("汐音", [
			{
				uid: "l1",
				comment: "雾都新注",
				content: "夜色沉沉",
				enabled: false,
				strategy: { type: "constant", keys: ["雾", "夜"] },
			},
		]);
		const writeCall = harness.bridgeCalls.find((c) => c.method === "writeLore");
		expect(writeCall?.arg).toEqual({
			renderer: "st-helper-host",
			entries: [
				{
					id: "l1",
					name: "雾都新注",
					content: "夜色沉沉",
					constant: true,
					keywords: ["雾", "夜"],
					disabled: true,
				},
			],
		});

		await helper.createLorebookEntries("汐音", [
			{ comment: "新条目", content: "正文", keys: ["关键词"] },
		]);
		const createCall = harness.bridgeCalls.filter(
			(c) => c.method === "writeLore",
		)[1];
		expect(createCall?.arg).toEqual({
			renderer: "st-helper-host",
			entries: [
				{
					name: "新条目",
					content: "正文",
					keywords: ["关键词"],
				},
			],
		});

		await helper.deleteChatMessages([1], { branch: true });
		const delCall = harness.bridgeCalls.find(
			(c) => c.method === "mutateFloors",
		);
		expect(delCall?.arg).toEqual({
			renderer: "st-helper-host",
			operations: [{ op: "delete", message_id: 1, mode: "branch" }],
		});

		const st = harness.window.SillyTavern as {
			readonly getContext: () => {
				readonly chat: readonly {
					readonly mes: string;
					readonly is_user: boolean;
				}[];
				readonly groupId: null;
				readonly maxContext: number;
				readonly onlineStatus: string;
				readonly getCurrentChatId: () => string;
				readonly substituteParams: (text: string) => string;
			};
		};
		const ctx = st.getContext();
		expect(Object.isFrozen(ctx)).toBe(true);
		expect(ctx.chat[0]?.mes).toBe("第一楼");
		expect(ctx.chat[1]?.is_user).toBe(true);
		expect(ctx.groupId).toBeNull();
		expect(ctx.maxContext).toBe(8192);
		expect(ctx.onlineStatus).toBe("connected");
		expect(ctx.getCurrentChatId()).toBe("story-a2");
		expect(ctx.substituteParams("{{char}}对{{user}}微笑")).toBe("汐音对你微笑");
	});

	it("triggerSlash 支持 | 管道串联、变量与楼层指令，以及 generate/generateRaw/generateQuiet 后台生成", async () => {
		const harness = bootShim({
			onBridge: (method, arg) => {
				if (method === "backgroundGenerate") {
					const req = arg as {
						readonly mode?: string;
						readonly prompt?: string;
					};
					return { text: `[${req.mode}]${req.prompt ?? ""}` };
				}
				if (method === "mutateFloors") {
					return {
						messages: [
							{
								message_id: 0,
								nodeId: "n0",
								role: "assistant",
								name: "汐音",
								message: "第一楼",
								is_hidden: false,
								swipe_id: 0,
								swipes: ["第一楼"],
							},
							{
								message_id: 1,
								nodeId: "n1",
								role: "user",
								name: "你",
								message: "第二楼",
								is_hidden: true,
								swipe_id: 0,
								swipes: ["第二楼"],
							},
						],
					};
				}
				return null;
			},
		});
		const helper = harness.window.TavernHelper as {
			readonly triggerSlash: (cmd: string) => Promise<string>;
			readonly getVariable: (path: string) => unknown;
			readonly generate: (opts: unknown) => Promise<string>;
			readonly generateRaw: (opts: unknown) => Promise<string>;
			readonly generateQuiet: (opts: unknown) => Promise<string>;
		};

		const piped = await helper.triggerSlash(
			"/setvar key=score 10 | /addvar key=score 5 | /getvar score",
		);
		expect(piped).toBe("15");
		expect(helper.getVariable("score")).toBe(15);

		const quotedPipe = await helper.triggerSlash(
			'/echo "左 | 右" | /setvar key=label',
		);
		expect(quotedPipe).toBe("左 | 右");
		expect(helper.getVariable("label")).toBe("左 | 右");

		const flushed = await helper.triggerSlash(
			"/flushvar score || /getvar score",
		);
		expect(flushed).toBe("");
		expect(helper.getVariable("score")).toBeUndefined();

		await helper.triggerSlash(
			"/hide 0 || /unhide 0 || /sendas name=汐音 幕间旁白",
		);
		const floorOps = harness.bridgeCalls
			.filter((c) => c.method === "mutateFloors")
			.map((c) => c.arg);
		expect(floorOps).toHaveLength(3);

		const genFromSlash = await helper.triggerSlash(
			"/genraw system=摘要器 总结当前场景 | /setvar key=recap",
		);
		expect(genFromSlash).toBe("[raw]总结当前场景");
		expect(helper.getVariable("recap")).toBe("[raw]总结当前场景");

		expect(await helper.generate({ user_input: "继续" })).toBe(
			"[generate]继续",
		);
		expect(await helper.generateRaw({ prompt: "纯提示" })).toBe("[raw]纯提示");
		expect(await helper.generateQuiet("静默检查")).toBe("[quiet]静默检查");
	});
});
