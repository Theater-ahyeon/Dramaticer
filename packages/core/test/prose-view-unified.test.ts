import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkStVocabRatchet } from "../../../scripts/check-st-vocab-ratchet.mjs";
import {
	FLOOR_FACTS_LEDGER_PATH_GUIDE,
	type LlmRequest,
	type LlmStreamingClient,
	buildSettlementMessages,
	createSceneLogHandler,
	deriveCanonicalProseView,
	deriveDisplayProseView,
	deriveExportProseView,
	deriveGlobalSearchProseView,
	globalSearch,
	listLedgerPathGuideSnippets,
	listRegisteredExternalBlockAliases,
	prepareSettlementForNodes,
	readCorrectionProseView,
	readSceneLogFloorProse,
	readSettlementFloorProse,
	registerExternalBlockAliases,
	registerLedgerPathGuideSnippet,
	resetExternalBlockAliases,
	resetLedgerPathGuideSnippets,
	resolveFloorFactsLedgerPathGuide,
	rewriteFloorSegment,
	validateBlockSpanBoundary,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function createCaptureClient(replyText: string): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return {
				text: replyText,
				model: "fake-model",
				channel: "fake",
				finishReason: "stop",
				stopReason: "stop",
				reasoning: "",
				toolCalls: [],
				usage: {
					promptTokens: 10,
					completionTokens: 10,
					totalTokens: 20,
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
		},
		stream() {
			return {
				async *[Symbol.asyncIterator]() {
					yield { type: "text_delta" as const, delta: replyText };
				},
				result: async () => client.complete({ messages: [] }),
			};
		},
	};
	return { client, requests };
}

afterEach(() => {
	resetExternalBlockAliases();
	resetLedgerPathGuideSnippets();
});

describe("D9 统一块注册表与唯一正文视图（deriveCanonicalProseView）", () => {
	it("剥离全部内置非正文协议块、HTML 样式/脚本/注释/嵌套状态栏与围栏状态块，保留正文与旁白/悄悄话", () => {
		const raw = [
			"<thinking>先整理时间线与人物位置</thinking>",
			"<style>.status-bar { color: crimson; }</style>",
			"<script>window.__leak = 1;</script>",
			"<!-- hidden comment -->",
			"雨丝斜打在青石板上，沈砚合上油纸伞，步入长廊。",
			"",
			"<旁白>檐角的铜铃在风里轻轻作响。<thinking>内嵌思考也须剥离</thinking></旁白>",
			"",
			'<div class="status-bar"><div class="row"><span>生命：100</span><span>地点：长廊</span></div></div>',
			'<section id="hud-panel" data-panel="info"><p>隐藏面板数据</p></section>',
			'<div style="display: none">隐藏状态文本</div>',
			"<状态栏>地点：长廊\n气血：100</状态栏>",
			'<变量更新>{"place":"长廊"}</变量更新>',
			'<state_update>{"mood":"calm"}</state_update>',
			"<plot_note>伏笔：铜铃</plot_note>",
			"<选项>1. 推门\n2. 转身</选项>",
			"<分析>节奏分析文本</分析>",
			"```json",
			'{"hp": 100, "location": "长廊"}',
			"```",
			"```html",
			'<div class="status">HP 100</div>',
			"```",
			"<悄悄话>门后有人在听。</悄悄话>",
			"他按住腰间剑柄，低声说：今天 1 < 2 的规矩不管用。",
		].join("\n");

		const prose = deriveCanonicalProseView(raw);

		expect(prose).toBe(
			[
				"雨丝斜打在青石板上，沈砚合上油纸伞，步入长廊。",
				"",
				"檐角的铜铃在风里轻轻作响。",
				"",
				"门后有人在听。",
				"他按住腰间剑柄，低声说：今天 1 < 2 的规矩不管用。",
			].join("\n"),
		);
		expect(prose).not.toContain("时间线");
		expect(prose).not.toContain("crimson");
		expect(prose).not.toContain("__leak");
		expect(prose).not.toContain("hidden comment");
		expect(prose).not.toContain("生命：100");
		expect(prose).not.toContain("隐藏面板数据");
		expect(prose).not.toContain("隐藏状态文本");
		expect(prose).not.toContain("气血：100");
		expect(prose).not.toContain("伏笔：铜铃");
		expect(prose).not.toContain("1. 推门");
		expect(prose).not.toContain("节奏分析文本");
		expect(prose).not.toContain('"hp"');
	});

	it("支持外部插件注册自定义非正文块别名、占位符标签与动态匹配器，并同步保护边界校验", () => {
		const dispose = registerExternalBlockAliases({
			sourceId: "plugin.custom-protocol",
			aliases: ["CustomStatePatch", "CustomNotes"],
			placeholderAliases: ["CustomHudAnchor"],
			matchers: [(tag) => /^[\w-]*outline[\w-]*$/i.test(tag)],
		});

		expect(listRegisteredExternalBlockAliases()).toEqual([
			"CustomHudAnchor",
			"CustomNotes",
			"CustomStatePatch",
		]);

		const raw = [
			"夜色渐浓，灯火微弱。",
			"<CustomStatePatch>{delta: 1}</CustomStatePatch>",
			"<CustomHudAnchor>",
			"<scene-outline>内部提纲</scene-outline>",
			"门扉悄然开启。",
		].join("\n");

		expect(deriveCanonicalProseView(raw)).toBe(
			"夜色渐浓，灯火微弱。\n\n门扉悄然开启。",
		);

		// 边界校验同样拒绝切开已注册的外部协议块标签
		const tagIdx = raw.indexOf("<CustomStatePatch>");
		expect(() =>
			validateBlockSpanBoundary(raw, tagIdx + 2, tagIdx + 10, "replace"),
		).toThrow(/切开块标签/);

		dispose();
		expect(listRegisteredExternalBlockAliases()).toEqual([]);
		expect(deriveCanonicalProseView(raw)).toContain("CustomStatePatch");
	});

	it("未闭合流式思考块剥离至文末，自包含占位符无闭合标签时不误删后文", () => {
		expect(
			deriveCanonicalProseView("前半段正文。<thinking>截断未闭合的思考内容"),
		).toBe("前半段正文。");

		registerExternalBlockAliases({
			sourceId: "plugin.placeholder",
			aliases: [],
			placeholderAliases: ["InlineWidgetMarker"],
		});
		expect(
			deriveCanonicalProseView("第一段。\n<InlineWidgetMarker>\n第二段。"),
		).toBe("第一段。\n\n第二段。");
	});

	it("五个核心消费方（显示、全局检索、场记、结算器、局部改写与导出）对同一原文得到逐字节一致的正文视图", async () => {
		registerExternalBlockAliases({
			sourceId: "plugin.demo-ext",
			aliases: ["ExtDeltaBlock"],
			placeholderAliases: ["ExtSlotMarker"],
		});

		const raw = [
			"<thinking>构思下一句</thinking>",
			"<style>.hud{display:block}</style>",
			'<div class="status"><span>体力：90</span></div>',
			"<ExtDeltaBlock>secret_delta_payload</ExtDeltaBlock>",
			"<ExtSlotMarker/>",
			"林雪将铜钥匙轻轻放回青石桌上。",
			"",
			"窗外的雾港灯塔亮起微光。",
		].join("\n");

		const expectedProse =
			"林雪将铜钥匙轻轻放回青石桌上。\n\n窗外的雾港灯塔亮起微光。";

		const displayView = deriveDisplayProseView(raw);
		const searchView = deriveGlobalSearchProseView(raw);
		const sceneLogView = readSceneLogFloorProse(raw);
		const settleView = readSettlementFloorProse(raw);
		const correctionView = readCorrectionProseView(raw);
		const exportView = deriveExportProseView(raw);

		expect(displayView).toBe(expectedProse);
		expect(searchView).toBe(displayView);
		expect(sceneLogView).toBe(displayView);
		expect(settleView).toBe(displayView);
		expect(correctionView).toBe(displayView);
		expect(exportView).toBe(displayView);

		// 端到端核验各消费方实际输入 / 检索输出均不泄漏非正文协议块
		const { store } = openTempStore();
		store.createStory({ id: "s-d9", title: "雾港测试" });
		const u1 = store.appendNode({
			storyId: "s-d9",
			parentId: null,
			role: "user",
			raw: "我走近青石桌。",
		});
		const a1 = store.appendNode({
			storyId: "s-d9",
			parentId: u1.id,
			role: "assistant",
			raw,
		});

		// 1. globalSearch 片段不含任何非正文标签或载荷
		const searchRes = globalSearch(store, "铜钥匙");
		const proseHit = searchRes.groups
			.find((g) => g.key === "prose")
			?.hits.find((h) => h.nodeId === a1.id);
		expect(proseHit?.snippet).toContain("铜钥匙");
		expect(proseHit?.snippet).not.toContain("构思下一句");
		expect(proseHit?.snippet).not.toContain("体力：90");
		expect(proseHit?.snippet).not.toContain("secret_delta_payload");

		// 2. settle 提示词输入严格使用唯一正文视图
		const settleWindow = prepareSettlementForNodes(store, "s-d9", [a1.id]);
		if (settleWindow === null) {
			throw new Error("expected non-null settlement window");
		}
		const settleUserPrompt =
			buildSettlementMessages(settleWindow)[1]?.content ?? "";
		expect(settleUserPrompt).toContain(expectedProse);
		expect(settleUserPrompt).not.toContain("构思下一句");
		expect(settleUserPrompt).not.toContain("体力：90");
		expect(settleUserPrompt).not.toContain("secret_delta_payload");

		// 3. scene-log 提示词输入严格使用唯一正文视图
		const sceneLogCapture = createCaptureClient(
			JSON.stringify({
				beat: "观察",
				states: [],
				present: ["林雪"],
				sceneEnds: false,
			}),
		);
		const sceneLogHandler = createSceneLogHandler();
		await sceneLogHandler({
			store,
			client: sceneLogCapture.client,
			job: {
				id: 1,
				storyId: "s-d9",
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
		const sceneLogHistoryMsg =
			sceneLogCapture.requests[0]?.messages[1]?.content ?? "";
		expect(sceneLogHistoryMsg).toContain(expectedProse);
		expect(sceneLogHistoryMsg).not.toContain("构思下一句");
		expect(sceneLogHistoryMsg).not.toContain("secret_delta_payload");

		// 4. correction REPLACE 上下文严格使用唯一正文视图，且不破坏 I4 原文拼接
		const corrCapture = createCaptureClient("窗外的雾港灯塔骤然亮起。");
		const corrRes = await rewriteFloorSegment({
			store,
			client: corrCapture.client,
			storyId: "s-d9",
			nodeId: a1.id,
			quote: "窗外的雾港灯塔亮起微光。",
			instruction: "改为骤然亮起",
		});
		const corrUserPrompt = corrCapture.requests[0]?.messages[1]?.content ?? "";
		expect(corrUserPrompt).toContain(expectedProse);
		expect(corrUserPrompt).not.toContain("构思下一句");
		expect(corrUserPrompt).not.toContain("secret_delta_payload");
		expect(corrRes.node.raw).toContain("窗外的雾港灯塔骤然亮起。");
		expect(store.getNode(a1.id)?.raw).toBe(raw);
	});
});

describe("D10 台账路径指南插件注册钩子与 ST 词汇棘轮 fail-closed", () => {
	it("核心 FLOOR_FACTS_LEDGER_PATH_GUIDE 默认不含外部生态命名空间，支持插件幂等注册与注销", () => {
		expect(FLOOR_FACTS_LEDGER_PATH_GUIDE.join("\n")).not.toMatch(/mvu/i);
		expect(resolveFloorFactsLedgerPathGuide()).toEqual(
			FLOOR_FACTS_LEDGER_PATH_GUIDE,
		);

		const dispose = registerLedgerPathGuideSnippet({
			id: "plugin.custom-ns",
			lines: ["- custom.<路径> 表示插件自定义状态变量"],
		});
		expect(listLedgerPathGuideSnippets()).toHaveLength(1);
		const resolved = resolveFloorFactsLedgerPathGuide();
		expect(resolved).toContain("- custom.<路径> 表示插件自定义状态变量");
		// 插入在末行实体规范化提示之前
		expect(resolved.at(-1)).toBe(FLOOR_FACTS_LEDGER_PATH_GUIDE.at(-1));

		dispose();
		expect(listLedgerPathGuideSnippets()).toHaveLength(0);
		expect(resolveFloorFactsLedgerPathGuide()).toEqual(
			FLOOR_FACTS_LEDGER_PATH_GUIDE,
		);
	});

	it("ST 词汇棘轮在 packages/core/src 缺失或为空时 fail-closed", () => {
		const tmp = mkdtempSync(join(tmpdir(), "dramaticer-st-vocab-"));
		try {
			const missing = checkStVocabRatchet(tmp);
			expect(missing.failures.length).toBeGreaterThan(0);
			expect(missing.failures[0]).toContain("缺失");

			mkdirSync(join(tmp, "packages", "core", "src"), { recursive: true });
			const empty = checkStVocabRatchet(tmp);
			expect(empty.failures.length).toBeGreaterThan(0);
			expect(empty.failures[0]).toContain("不含任何源码文件");
		} finally {
			rmSync(tmp, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			});
		}
	});
});
