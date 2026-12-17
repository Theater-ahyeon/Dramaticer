import {
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryStore,
	buildSettlementMessages,
	createEventStream,
	createSceneLogHandler,
	deriveCanonicalProseView,
	deriveDisplayProseView,
	deriveExportProseView,
	deriveGlobalSearchProseView,
	globalSearch,
	listRegisteredExternalBlockAliases,
	prepareSettlementForNodes,
	readCorrectionProseView,
	readSceneLogFloorProse,
	readSettlementFloorProse,
	resolveFloorFactsLedgerPathGuide,
	rewriteFloorSegment,
	validateBlockSpanBoundary,
} from "@dramaticer/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ST_MVU_PATH_GUIDE_LINES,
	registerStCompatCoreHooks,
	unregisterStCompatCoreHooks,
} from "../src/block-aliases.js";

function createCaptureClient(replyText: string): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const result: LlmResult = {
		text: replyText,
		reasoning: "",
		toolCalls: [],
		model: "fake-model",
		channel: "fake",
		finishReason: "stop",
		stopReason: "stop",
		usage: {
			promptTokens: 12,
			completionTokens: 12,
			totalTokens: 24,
			reasoningTokens: 0,
			cachedTokens: 0,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return result;
		},
		stream() {
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: replyText });
				return result;
			});
		},
	};
	return { client, requests };
}

beforeEach(() => {
	registerStCompatCoreHooks();
});

afterEach(() => {
	registerStCompatCoreHooks();
});

describe("W1-B 差分契约测试：ST 协议块别名注册与五消费方唯一正文视图一致性", () => {
	const POLLUTED_RAW = [
		"<thinking>内部思考：本轮安排角色在雾港码头交接密信</thinking>",
		"<style>.status-card { background: #111; color: #eee; }</style>",
		"<!-- st-renderer-marker -->",
		"潮水拍打着木桩，林雪收拢黑伞，将火漆封口的信封递到你的掌心。",
		"",
		"<旁白>远处雾港灯塔的旋转光束掠过海面。</旁白>",
		"",
		'<div class="status"><div class="status-row"><span>HP: 88/100</span><span>好感：65</span></div></div>',
		"<UpdateVariable>",
		'<JSONPatch>[{"op":"replace","path":"/hp","value":88},{"op":"replace","path":"/affection","value":65}]</JSONPatch>',
		"</UpdateVariable>",
		"<StatusPlaceHolderImpl/>",
		"<tucao>小剧场吐槽：这封信里有秘密</tucao>",
		"<scene-planning>下一幕准备触发钟楼异响</scene-planning>",
		"```json",
		'{"hp": 88, "affection": 65}',
		"```",
		"她压低声音说道：“子夜敲钟之前，千万不要拆开它。”",
	].join("\n");

	it("输出被截断时，变量与补丁残片不进入显示、检索、记忆和导出", () => {
		for (const tail of [
			"<UpdateVariable><Analysis>内部推演",
			"<JSONPatch>[{",
			"<updatevariable>残片",
		]) {
			const raw = `灯还亮着。<StatusPlaceHolderImpl>雨停了。${tail}`;
			for (const view of [
				deriveDisplayProseView,
				deriveGlobalSearchProseView,
				readSceneLogFloorProse,
				readSettlementFloorProse,
				readCorrectionProseView,
				deriveExportProseView,
			]) {
				expect(view(raw)).toBe("灯还亮着。雨停了。");
			}
		}
	});

	const EXPECTED_PROSE = [
		"潮水拍打着木桩，林雪收拢黑伞，将火漆封口的信封递到你的掌心。",
		"",
		"远处雾港灯塔的旋转光束掠过海面。",
		"",
		"她压低声音说道：“子夜敲钟之前，千万不要拆开它。”",
	].join("\n");

	it("五个消费方（显示、全局检索、场记、结算器、局部改写/导出）对含 ST/MVU 与 HTML 状态栏的同一原文产出逐字节一致的正文视图", async () => {
		expect(listRegisteredExternalBlockAliases()).toEqual(
			expect.arrayContaining([
				"JSONPatch",
				"StatusPlaceHolderImpl",
				"UpdateVariable",
				"planning",
				"tucao",
			]),
		);

		const canonical = deriveCanonicalProseView(POLLUTED_RAW);
		const displayView = deriveDisplayProseView(POLLUTED_RAW);
		const globalSearchView = deriveGlobalSearchProseView(POLLUTED_RAW);
		const sceneLogView = readSceneLogFloorProse(POLLUTED_RAW);
		const settleView = readSettlementFloorProse(POLLUTED_RAW);
		const correctionView = readCorrectionProseView(POLLUTED_RAW);
		const exportView = deriveExportProseView(POLLUTED_RAW);

		// 1. 逐字节一致断言（Differential Contract）
		expect(canonical).toBe(EXPECTED_PROSE);
		expect(displayView).toBe(canonical);
		expect(globalSearchView).toBe(canonical);
		expect(sceneLogView).toBe(canonical);
		expect(settleView).toBe(canonical);
		expect(correctionView).toBe(canonical);
		expect(exportView).toBe(canonical);

		// 2. 确认零协议块/状态栏污染
		for (const forbidden of [
			"UpdateVariable",
			"JSONPatch",
			"StatusPlaceHolderImpl",
			"tucao",
			"scene-planning",
			"HP: 88/100",
			"好感：65",
			"background: #111",
			"内部思考",
			"小剧场吐槽",
			"钟楼异响",
			"st-renderer-marker",
		]) {
			expect(canonical).not.toContain(forbidden);
		}

		// 3. 真实端到端链路核验：globalSearch / scene-log / settle / correction 实际载荷逐一断言
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-diff", title: "雾港差分验证" });
			const u1 = store.appendNode({
				storyId: "s-diff",
				parentId: null,
				role: "user",
				raw: "我在雾港码头等她。",
			});
			const a1 = store.appendNode({
				storyId: "s-diff",
				parentId: u1.id,
				role: "assistant",
				raw: POLLUTED_RAW,
			});

			// Global search
			const searchResult = globalSearch(store, "火漆封口");
			const hit = searchResult.groups
				.find((g) => g.key === "prose")
				?.hits.find((h) => h.nodeId === a1.id);
			expect(hit).toBeDefined();
			expect(hit?.snippet).toContain("火漆封口");
			expect(hit?.snippet).not.toContain("UpdateVariable");
			expect(hit?.snippet).not.toContain("HP: 88");
			expect(hit?.snippet).not.toContain("内部思考");

			// Settler prompt input
			const window = prepareSettlementForNodes(store, "s-diff", [a1.id]);
			if (window === null) {
				throw new Error("expected non-null settlement window");
			}
			const settleMsgs = buildSettlementMessages(window);
			const settleUser = settleMsgs[1]?.content ?? "";
			expect(settleUser).toContain(EXPECTED_PROSE);
			expect(settleUser).not.toContain("UpdateVariable");
			expect(settleUser).not.toContain("JSONPatch");
			expect(settleUser).not.toContain("HP: 88");
			expect(settleUser).not.toContain("小剧场吐槽");

			// Scene-log prompt input
			const sceneCapture = createCaptureClient(
				JSON.stringify({
					beat: "交接",
					states: [],
					present: ["林雪"],
					sceneEnds: false,
				}),
			);
			const sceneHandler = createSceneLogHandler();
			await sceneHandler({
				store,
				client: sceneCapture.client,
				job: {
					id: 1,
					storyId: "s-diff",
					kind: "scene_log",
					nodeId: a1.id,
					status: "running",
					attempts: 1,
					lastError: null,
					createdAt: new Date().toISOString(),
					startedAt: null,
					finishedAt: null,
				},
			});
			const sceneHistory = sceneCapture.requests[0]?.messages[1]?.content ?? "";
			expect(sceneHistory).toContain(EXPECTED_PROSE);
			expect(sceneHistory).not.toContain("UpdateVariable");
			expect(sceneHistory).not.toContain("JSONPatch");
			expect(sceneHistory).not.toContain("StatusPlaceHolderImpl");
			expect(sceneHistory).not.toContain("HP: 88");

			// Correction REPLACE prompt input & raw immutability
			const corrCapture = createCaptureClient(
				"她压低声音说道：“子夜之前，先回客栈再拆开它。”",
			);
			const corrResult = await rewriteFloorSegment({
				store,
				client: corrCapture.client,
				storyId: "s-diff",
				nodeId: a1.id,
				quote: "她压低声音说道：“子夜敲钟之前，千万不要拆开它。”",
				instruction: "改成先回客栈再拆开",
			});
			const corrPrompt = corrCapture.requests[0]?.messages[1]?.content ?? "";
			expect(corrPrompt).toContain(EXPECTED_PROSE);
			expect(corrPrompt).not.toContain("UpdateVariable");
			expect(corrPrompt).not.toContain("JSONPatch");
			expect(corrPrompt).not.toContain("HP: 88");
			expect(corrResult.node.raw).toContain("先回客栈再拆开它");
			// I4 原文不可变
			expect(store.getNode(a1.id)?.raw).toBe(POLLUTED_RAW);
		} finally {
			store.close();
		}
	});

	it("D10：st-compat 通过插件钩子注册 mvu.* 禁写路径说明，注销后核心提示词不含 mvu.* 说明行", () => {
		expect(ST_MVU_PATH_GUIDE_LINES).toEqual([
			"- mvu.* 是卡片变量，只由卡片输出的变量更新块经程序写入，这里一律不写。",
		]);
		const withPlugin = resolveFloorFactsLedgerPathGuide();
		for (const line of ST_MVU_PATH_GUIDE_LINES) {
			expect(withPlugin).toContain(line);
		}

		unregisterStCompatCoreHooks();
		const withoutPlugin = resolveFloorFactsLedgerPathGuide();
		for (const line of ST_MVU_PATH_GUIDE_LINES) {
			expect(withoutPlugin).not.toContain(line);
		}
	});

	it("D9 边界守卫：已注册的 ST 协议标签（含自包含占位符）禁止被局部改写切开", () => {
		const uvStart = POLLUTED_RAW.indexOf("<UpdateVariable>");
		expect(() =>
			validateBlockSpanBoundary(
				POLLUTED_RAW,
				uvStart + 2,
				uvStart + 10,
				"replace",
			),
		).toThrow(/切开块标签/);

		const phStart = POLLUTED_RAW.indexOf("<StatusPlaceHolderImpl/>");
		expect(() =>
			validateBlockSpanBoundary(
				POLLUTED_RAW,
				phStart + 3,
				phStart + 12,
				"replace",
			),
		).toThrow(/切开块标签/);
	});
});
