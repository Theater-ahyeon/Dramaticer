import { readFileSync } from "node:fs";
import type {
	DisplayedContent,
	TtsAttributedParagraph,
	TtsStorySettings,
	WritingPresetDetailDto,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Prose, extractSpeakableParagraphs } from "../src/v4/FloorProse";
import * as PlayFloorListModule from "../src/v4/PlayFloorList";
import {
	INITIAL_PRESET_SAVE_FEEDBACK,
	PresetDetailDrawer,
	resolvePresetFeedbackReset,
} from "../src/v4/PresetDetailDrawer";
import { PresetEditForm } from "../src/v4/PresetEditForm";
import { PresetLibrarySection } from "../src/v4/PresetLibrarySection";
import { StreamingFloorSection } from "../src/v4/StreamingFloorSection";
import {
	TtsMiniBar,
	TtsMiniBarView,
	handleTtsMiniBarKeyDown,
} from "../src/v4/TtsMiniBar";
import { diffPresets } from "../src/v4/preset-diff";
import {
	applyPresetDraftToRawJson,
	createPresetEditorDraft,
	isPresetDraftDirty,
	parsePresetForEditor,
	validatePresetEditorDraft,
} from "../src/v4/preset-editor-model";
import {
	type TtsPlaybackController,
	type TtsPlaybackControllerOptions,
	type TtsPlaybackState,
	createTtsPlaybackController,
} from "../src/v4/tts-player";
import {
	EMPTY_NODE_TTS_SNAPSHOT,
	TTS_AUTO_CONTINUE_KEY,
	createFloorTtsStore,
	loadTtsAutoContinue,
	saveTtsAutoContinue,
} from "../src/v4/useFloorTts";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const SAMPLE_TTS_SETTINGS: TtsStorySettings = {
	enabled: true,
	mode: "browser",
	narrator: { voice: "", rate: 1, pitch: 1, lang: "zh-CN" },
	characters: [
		{
			entityId: "ent-1",
			characterName: "林疏",
			config: { voice: "voice-lin", rate: 1.1, pitch: 1, lang: "zh-CN" },
		},
	],
	endpoint: {
		baseUrl: "",
		model: "tts-1",
		apiKeyRef: "",
		responseFormat: "mp3",
		allowLocalhost: false,
	},
};

function makeFakeControllerDriver() {
	let opts: TtsPlaybackControllerOptions | null = null;
	let state: TtsPlaybackState | null = null;
	const played: {
		nodeId: string;
		paragraphIndex: number;
		text: string;
		speakerName: string | null;
	}[] = [];

	const set = (next: TtsPlaybackState | null) => {
		state = next;
		opts?.onStateChange(next);
	};

	const factory = (
		nextOpts: TtsPlaybackControllerOptions,
	): TtsPlaybackController => {
		opts = nextOpts;
		return {
			playParagraph(nodeId, paragraphIndex, text, speaker) {
				played.push({
					nodeId,
					paragraphIndex,
					text,
					speakerName: speaker?.speakerName ?? null,
				});
				set({ nodeId, paragraphIndex, status: "playing" });
			},
			toggleParagraph(nodeId, paragraphIndex, text, speaker) {
				if (
					state !== null &&
					state.nodeId === nodeId &&
					state.paragraphIndex === paragraphIndex
				) {
					if (state.status === "paused") {
						set({ ...state, status: "playing" });
					} else {
						set(null);
					}
					return;
				}
				played.push({
					nodeId,
					paragraphIndex,
					text,
					speakerName: speaker?.speakerName ?? null,
				});
				set({ nodeId, paragraphIndex, status: "playing" });
			},
			pause() {
				if (state?.status === "playing") set({ ...state, status: "paused" });
			},
			resume() {
				if (state?.status === "paused") set({ ...state, status: "playing" });
			},
			togglePause() {
				if (state?.status === "playing") set({ ...state, status: "paused" });
				else if (state?.status === "paused")
					set({ ...state, status: "playing" });
			},
			stop() {
				if (state !== null) set(null);
			},
			getState: () => state,
		};
	};

	return {
		factory,
		played,
		emitNaturalEnd() {
			if (state === null) return;
			const ended = {
				nodeId: state.nodeId,
				paragraphIndex: state.paragraphIndex,
			};
			set(null);
			opts?.onEnded?.(ended);
		},
	};
}

describe("Wave 11-1：StreamingFloorSection 抽离与 FloorProse 段落提取", () => {
	it("StreamingFloorSection 独立渲染阶段元数据、思考折叠与流式正文，并保持 PlayFloorList memo 导出", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<StreamingFloorSection
					nodes={[]}
					streaming={{
						mode: "plan",
						said: "推门而入",
						rawSaid: "推门而入",
						pushLabel: null,
						text: "雨声沿着屋檐滑落。",
						thinking: "先铺陈雨夜氛围",
						startedAt: Date.now() - 2_000,
						firstTokenMs: 120,
						streamId: "s-1",
						blocks: null,
						stages: ["梳理记忆"],
						checks: ["事实校验通过"],
						error: null,
						runId: null,
					}}
					statusOn={true}
					lastRef={{ current: null }}
					onDismiss={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain('data-testid="streaming-stage-meta"');
		expect(html).toContain("当前：梳理记忆");
		expect(html).toContain("查看本轮思考");
		expect(html).toContain("雨声沿着屋檐滑落。");
		expect(PlayFloorListModule.MemoAssistantFloorRow).toBeDefined();
		expect(PlayFloorListModule.MemoUserFloorRow).toBeDefined();
	});

	it("extractSpeakableParagraphs 与 Prose 保持完全一致的段落编号并清理注音/元标签/代码块", () => {
		const items: DisplayedContent[] = [
			{
				kind: "text",
				text: [
					"<thinking>内部思考不朗读</thinking>",
					"## 雨夜港湾",
					"```",
					"code fence skipped",
					"```",
					"---",
					"「<ruby>灯塔<rp>(</rp><rt>dengta</rt><rp>)</rp></ruby>还亮着。」",
					"> 一行引文",
				].join("\n"),
			},
		];
		const extracted = extractSpeakableParagraphs(items);
		expect(extracted).toEqual([
			{ paragraphIndex: 1, text: "雨夜港湾" },
			{ paragraphIndex: 2, text: "「灯塔还亮着。」" },
			{ paragraphIndex: 3, text: "一行引文" },
		]);

		const html = renderToStaticMarkup(
			<Prose
				items={items}
				nodeId="n1"
				tts={{
					activeParagraph: 2,
					status: "paused",
					onToggleParagraph: vi.fn(),
				}}
			/>,
		);
		expect(html).toContain('data-paragraph-index="2" data-tts-active="true"');
		expect(html).toContain('data-tts-state="paused"');
		expect(html).toContain("继续朗读第 2 段（旁白）");
	});
});

describe("Wave 11-2：useFloorTts 自动连播状态机、重绘隔离与 TtsMiniBar", () => {
	it("tts-player 浏览器模式支持暂停/继续，且仅在自然播完触发 onEnded", () => {
		const calls: string[] = [];
		const utterances: {
			onend: (() => void) | null;
			onerror: (() => void) | null;
		}[] = [];
		class FakeUtterance {
			text: string;
			lang = "";
			rate = 1;
			pitch = 1;
			voice: unknown = null;
			onend: (() => void) | null = null;
			onerror: (() => void) | null = null;
			constructor(text: string) {
				this.text = text;
				utterances.push(this);
			}
		}
		vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
		vi.stubGlobal("window", {
			speechSynthesis: {
				getVoices: () => [],
				speak: () => calls.push("speak"),
				pause: () => calls.push("pause"),
				resume: () => calls.push("resume"),
				cancel: () => calls.push("cancel"),
			},
		});

		const states: (TtsPlaybackState | null)[] = [];
		const ended: { nodeId: string; paragraphIndex: number }[] = [];
		const ctrl = createTtsPlaybackController({
			storyId: "s1",
			getSettings: () => SAMPLE_TTS_SETTINGS,
			onStateChange: (next) => states.push(next),
			onEnded: (ev) => ended.push(ev),
			onError: vi.fn(),
		});

		ctrl.toggleParagraph("n1", 1, "第一段。", null);
		expect(ctrl.getState()).toEqual({
			nodeId: "n1",
			paragraphIndex: 1,
			status: "playing",
		});

		ctrl.pause();
		expect(ctrl.getState()?.status).toBe("paused");

		// 再次点击同段按钮从暂停恢复播放
		ctrl.toggleParagraph("n1", 1, "第一段。", null);
		expect(ctrl.getState()?.status).toBe("playing");

		// 自然播完触发 onEnded
		utterances[0]?.onend?.();
		expect(ended).toEqual([{ nodeId: "n1", paragraphIndex: 1 }]);

		// 出错与手动停止不触发 onEnded
		ctrl.playParagraph("n1", 2, "第二段。", null);
		utterances[1]?.onerror?.();
		expect(ended).toHaveLength(1);

		ctrl.playParagraph("n1", 3, "第三段。", null);
		ctrl.stop();
		expect(ended).toHaveLength(1);
		expect(calls).toContain("pause");
		expect(calls).toContain("resume");
		expect(states.length).toBeGreaterThan(3);
	});

	it("useFloorTts 状态机支持整楼自动连播、平滑滚动、持久化开关，且零触发无关历史楼层重绘", async () => {
		let persisted = false;
		const scrolled: { nodeId: string; paragraphIndex: number }[] = [];
		const driver = makeFakeControllerDriver();

		const parsed = new Map<string, readonly DisplayedContent[]>([
			[
				"n-active",
				[
					{
						kind: "text",
						text: "第一段旁白。\n「第二段对话。」\n第三段收尾。",
					},
				],
			],
			["n-old-1", [{ kind: "text", text: "旧楼层一。" }]],
			["n-old-2", [{ kind: "text", text: "旧楼层二。" }]],
		]);
		const metaById = new Map([
			[
				"n-active",
				{
					nodeId: "n-active",
					role: "assistant" as const,
					no: 6,
					cost: null,
					notes: [],
					slate: null,
				},
			],
		]);
		const attributed: TtsAttributedParagraph[] = [
			{
				paragraphIndex: 1,
				speakerKind: "narrator",
				speakerName: "旁白",
				entityId: null,
				text: "第一段旁白。",
				isDialogue: false,
			},
			{
				paragraphIndex: 2,
				speakerKind: "character",
				speakerName: "林疏",
				entityId: "ent-1",
				text: "「第二段对话。」",
				isDialogue: true,
			},
			{
				paragraphIndex: 3,
				speakerKind: "narrator",
				speakerName: "旁白",
				entityId: null,
				text: "第三段收尾。",
				isDialogue: false,
			},
		];

		const store = createFloorTtsStore(
			{
				storyId: "s1",
				ttsActive: true,
				ttsSettings: SAMPLE_TTS_SETTINGS,
				nodes: [
					{
						id: "n-old-1",
						storyId: "s1",
						parentId: null,
						role: "assistant",
						raw: "旧楼层一。",
						createdAt: "",
						images: [],
					},
					{
						id: "n-old-2",
						storyId: "s1",
						parentId: "n-old-1",
						role: "assistant",
						raw: "旧楼层二。",
						createdAt: "",
						images: [],
					},
					{
						id: "n-active",
						storyId: "s1",
						parentId: "n-old-2",
						role: "assistant",
						raw: "第一段旁白。\n「第二段对话。」\n第三段收尾。",
						createdAt: "",
						images: [],
					},
				],
				parsed,
				metaById,
				onError: vi.fn(),
			},
			{
				createController: driver.factory,
				attributeParagraphs: async (_sid, nid) =>
					nid === "n-active" ? attributed : [],
				scrollToParagraph: (nodeId, paragraphIndex) =>
					scrolled.push({ nodeId, paragraphIndex }),
				loadAutoContinue: () => persisted,
				saveAutoContinue: (enabled) => {
					persisted = enabled;
				},
			},
		);

		store.syncInputs({
			storyId: "s1",
			ttsActive: true,
			ttsSettings: SAMPLE_TTS_SETTINGS,
			nodes: [
				{
					id: "n-active",
					storyId: "s1",
					parentId: "n-old-2",
					role: "assistant",
					raw: "第一段旁白。\n「第二段对话。」\n第三段收尾。",
					createdAt: "",
					images: [],
				},
			],
			parsed,
			metaById,
			onError: vi.fn(),
		});
		await Promise.resolve();
		await Promise.resolve();

		const activeHits = vi.fn();
		const old1Hits = vi.fn();
		const old2Hits = vi.fn();
		const barHits = vi.fn();
		store.subscribeNode("n-active", activeHits);
		store.subscribeNode("n-old-1", old1Hits);
		store.subscribeNode("n-old-2", old2Hits);
		store.subscribeBar(barHits);

		// 开启整楼自动连播并持久化
		store.toggleAutoContinue();
		expect(persisted).toBe(true);

		// 点播第 1 段
		store.toggleParagraph("n-active", 1, "第一段旁白。", attributed[0] ?? null);
		expect(store.getBarSnapshot()).toMatchObject({
			nodeId: "n-active",
			floorNo: 6,
			currentOrder: 1,
			totalParagraphs: 3,
			speakerName: "旁白",
			status: "playing",
			autoContinue: true,
			hasPrev: false,
			hasNext: true,
		});
		expect(store.prevParagraph()).toBe(false);

		// 暂停 -> 继续
		store.togglePause();
		expect(store.getBarSnapshot()?.status).toBe("paused");
		store.togglePause();
		expect(store.getBarSnapshot()?.status).toBe("playing");

		// 第 1 段自然播完 -> 自动切第 2 段（林疏）并平滑滚动
		driver.emitNaturalEnd();
		expect(store.getBarSnapshot()).toMatchObject({
			paragraphIndex: 2,
			currentOrder: 2,
			totalParagraphs: 3,
			speakerName: "林疏",
			hasPrev: true,
			hasNext: true,
		});
		expect(scrolled).toEqual([{ nodeId: "n-active", paragraphIndex: 2 }]);

		// 手动下一句到第 3 段，再上一句回第 2 段，最后自动播完第 3 段后自然停止
		expect(store.nextParagraph()).toBe(true);
		expect(store.getBarSnapshot()?.paragraphIndex).toBe(3);
		expect(store.nextParagraph()).toBe(false);
		expect(store.prevParagraph()).toBe(true);
		expect(store.getBarSnapshot()?.paragraphIndex).toBe(2);

		driver.emitNaturalEnd(); // 2 -> 3
		expect(store.getBarSnapshot()?.paragraphIndex).toBe(3);
		driver.emitNaturalEnd(); // 3 末段结束 -> 停播
		expect(store.getBarSnapshot()).toBeNull();

		// 关键验证：整个播放/暂停/切段/连播过程中，无关历史楼层 0 次被通知重绘！
		expect(old1Hits).not.toHaveBeenCalled();
		expect(old2Hits).not.toHaveBeenCalled();
		expect(store.getNodeSnapshot("n-old-1")).toBe(EMPTY_NODE_TTS_SNAPSHOT);
		expect(store.getNodeSnapshot("n-old-2")).toBe(EMPTY_NODE_TTS_SNAPSHOT);
		expect(activeHits).toHaveBeenCalled();
		expect(barHits).toHaveBeenCalled();

		// localStorage 持久化读写校验
		const mem = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => mem.get(k) ?? null,
			setItem: (k: string, v: string) => void mem.set(k, v),
		});
		expect(loadTtsAutoContinue()).toBe(false);
		saveTtsAutoContinue(true);
		expect(mem.get(TTS_AUTO_CONTINUE_KEY)).toBe("1");
		expect(loadTtsAutoContinue()).toBe(true);
		store.dispose();
	});

	it("TtsMiniBar 渲染说话人/进度/按钮，空闲不渲染，键盘 ←/→/Esc 无障碍可用", () => {
		const idleStore = createFloorTtsStore({
			storyId: "s1",
			ttsActive: false,
			ttsSettings: null,
			nodes: [],
			parsed: new Map(),
			metaById: new Map(),
			onError: vi.fn(),
		});
		expect(renderToStaticMarkup(<TtsMiniBar store={idleStore} />)).toBe("");

		const html = renderToStaticMarkup(
			<TtsMiniBarView
				snapshot={{
					nodeId: "n1",
					floorNo: 4,
					paragraphIndex: 3,
					currentOrder: 3,
					totalParagraphs: 12,
					status: "paused",
					speakerName: "林疏",
					autoContinue: true,
					hasPrev: true,
					hasNext: true,
				}}
				onPrev={vi.fn()}
				onTogglePause={vi.fn()}
				onNext={vi.fn()}
				onStop={vi.fn()}
				onToggleAutoContinue={vi.fn()}
			/>,
		);
		expect(html).toContain('data-testid="tts-minibar"');
		expect(html).toContain("林疏");
		expect(html).toContain("第 4 楼 · 第 3 / 12 段");
		expect(html).toContain("已暂停");
		expect(html).toContain("继续");
		expect(html).toContain("自动连播本楼");
		expect(html).toContain('aria-pressed="true"');

		const onPrev = vi.fn();
		const onNext = vi.fn();
		const onStop = vi.fn();
		const prevent = vi.fn();
		const stopProp = vi.fn();

		expect(
			handleTtsMiniBarKeyDown(
				{
					key: "ArrowLeft",
					altKey: false,
					ctrlKey: false,
					metaKey: false,
					preventDefault: prevent,
					stopPropagation: stopProp,
				},
				{ hasPrev: true, hasNext: true },
				{ onPrev, onNext, onStop },
			),
		).toBe(true);
		expect(onPrev).toHaveBeenCalledTimes(1);

		expect(
			handleTtsMiniBarKeyDown(
				{
					key: "ArrowRight",
					altKey: false,
					ctrlKey: false,
					metaKey: false,
					preventDefault: prevent,
					stopPropagation: stopProp,
				},
				{ hasPrev: true, hasNext: false },
				{ onPrev, onNext, onStop },
			),
		).toBe(false);
		expect(onNext).not.toHaveBeenCalled();

		expect(
			handleTtsMiniBarKeyDown(
				{
					key: "Escape",
					altKey: false,
					ctrlKey: false,
					metaKey: false,
					preventDefault: prevent,
					stopPropagation: stopProp,
				},
				{ hasPrev: true, hasNext: true },
				{ onPrev, onNext, onStop },
			),
		).toBe(true);
		expect(onStop).toHaveBeenCalledTimes(1);
		expect(stopProp).toHaveBeenCalledTimes(1);
	});
});

describe("Wave 11-3：预设可视化参数编辑、无损回写、双预设 diff 与抽屉 UI", () => {
	const rawA = JSON.stringify({
		name: "沉静电影感",
		temperature: 0.78,
		top_p: 0.92,
		openai_max_tokens: 2400,
		presence_penalty: 0.1,
		frequency_penalty: 0.2,
		openai_max_context: 32000,
		custom_vendor_flag: { keepMe: true },
		prompts: [
			{
				identifier: "main",
				name: "核心文风",
				role: "system",
				content: "保持克制冷静的描写。\n避免夸张感叹。",
				enabled: true,
				injection_depth: 0,
			},
			{
				identifier: "extra",
				name: "节奏控制",
				role: "system",
				content: "慢镜头刻画环境。",
				enabled: false,
			},
			{
				identifier: "chatHistory",
				name: "历史占位",
				marker: true,
				content: "",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [
					{ identifier: "extra", enabled: false },
					{ identifier: "main", enabled: true },
					{ identifier: "chatHistory", enabled: true },
				],
			},
			{
				character_id: 100000,
				order: [{ identifier: "main", enabled: true }],
			},
		],
	});

	const rawB = JSON.stringify({
		name: "紧凑悬疑版",
		temperature: 0.62,
		top_p: 0.92,
		openai_max_tokens: 1800,
		presence_penalty: 0.1,
		frequency_penalty: 0.35,
		prompts: [
			{
				identifier: "main",
				name: "核心文风",
				role: "system",
				content: "保持克制冷静的描写。\n加强悬疑与对话推进。",
				enabled: true,
			},
			{
				identifier: "twist",
				name: "伏笔提醒",
				role: "system",
				content: "每场结尾埋下一个悬念。",
				enabled: true,
			},
		],
	});

	it("解析、校验范围、dirty 标记与无损回写 rawJson 保留未知字段与 marker 并同步 prompt_order", () => {
		const parsed = parsePresetForEditor(rawA);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		// 过滤 marker 且按 prompt_order 100001 排序（extra 在 main 之前）
		expect(parsed.model.prompts.map((p) => p.identifier)).toEqual([
			"extra",
			"main",
		]);
		expect(parsed.model.sampling).toEqual({
			temperature: 0.78,
			top_p: 0.92,
			max_tokens: 2400,
			presence_penalty: 0.1,
			frequency_penalty: 0.2,
		});

		const initial = createPresetEditorDraft("沉静电影感", parsed.model);
		expect(isPresetDraftDirty(initial, initial)).toBe(false);

		// 越界参数拦截
		const bad = validatePresetEditorDraft({
			...initial,
			name: "   ",
			sampling: {
				...initial.sampling,
				temperature: "2.5",
				top_p: "-0.1",
				max_tokens: "128.5",
				presence_penalty: "3",
				frequency_penalty: "abc",
			},
		});
		expect(bad.valid).toBe(false);
		expect(bad.nameError).toBeTruthy();
		expect(Object.keys(bad.fieldErrors)).toHaveLength(5);

		// 合法修改：调整温度/最大输出/切换 extra 启用，无损写回
		const extraKey = parsed.model.prompts[0]?.entryKey ?? "";
		const edited = {
			...initial,
			sampling: {
				...initial.sampling,
				temperature: "0.85",
				max_tokens: "3000",
			},
			promptEnabled: {
				...initial.promptEnabled,
				[extraKey]: true,
			},
		};
		expect(isPresetDraftDirty(initial, edited)).toBe(true);
		const nextRaw = applyPresetDraftToRawJson(
			rawA,
			parsed.model,
			initial,
			edited,
		);
		const obj = JSON.parse(nextRaw) as Record<string, unknown>;
		expect(obj.temperature).toBe(0.85);
		expect(obj.openai_max_tokens).toBe(3000);
		expect(obj.openai_max_context).toBe(32000);
		expect(obj.custom_vendor_flag).toEqual({ keepMe: true });

		const prompts = obj.prompts as Record<string, unknown>[];
		expect(prompts[1]?.enabled).toBe(true);
		expect(prompts[0]?.injection_depth).toBe(0);
		expect(prompts[2]?.marker).toBe(true);

		const orders = obj.prompt_order as {
			character_id: number;
			order: { identifier: string; enabled: boolean }[];
		}[];
		expect(
			orders[0]?.order.find((o) => o.identifier === "extra")?.enabled,
		).toBe(true);
		// 非活跃组 100000 完整保留
		expect(orders[1]?.character_id).toBe(100000);
	});

	it("diffPresets 清晰对比两套预设的采样参数差异与提示词条目增删改（复用 text-diff）", () => {
		const diff = diffPresets(rawA, rawB);
		expect(diff.hasAnyDiff).toBe(true);
		expect(diff.stats).toEqual({
			changedParams: 3,
			addedPrompts: 1,
			removedPrompts: 1,
			modifiedPrompts: 1,
			unchangedPrompts: 0,
		});
		expect(diff.paramDiffs.filter((p) => p.changed).map((p) => p.key)).toEqual([
			"temperature",
			"max_tokens",
			"frequency_penalty",
		]);

		const mainDiff = diff.promptDiffs.find((p) => p.name === "核心文风");
		expect(mainDiff?.kind).toBe("modified");
		expect(mainDiff?.contentDiff?.hasChanges).toBe(true);
		expect(diff.promptDiffs.find((p) => p.name === "节奏控制")?.kind).toBe(
			"removed",
		);
		expect(diff.promptDiffs.find((p) => p.name === "伏笔提醒")?.kind).toBe(
			"added",
		);

		// 相同预设零差异
		expect(diffPresets(rawA, rawA).hasAnyDiff).toBe(false);
	});

	it("PresetLibrarySection 与 PresetDetailDrawer 渲染编辑/对比入口与字级 diff，CSS 零模糊零硬编码色", () => {
		const presets: WritingPresetDto[] = [
			{
				id: "p1",
				name: "沉静电影感",
				isDefault: true,
				createdAt: "2026-12-06T00:00:00Z",
				updatedAt: "2026-12-06T00:00:00Z",
				summary: {
					sizeBytes: 1024,
					promptCount: 2,
					enabledPromptCount: 1,
					regexCount: 0,
					temperature: 0.78,
					maxTokens: 2400,
				},
			},
			{
				id: "p2",
				name: "紧凑悬疑版",
				isDefault: false,
				createdAt: "2026-12-06T00:00:00Z",
				updatedAt: "2026-12-06T00:00:00Z",
				summary: {
					sizeBytes: 900,
					promptCount: 2,
					enabledPromptCount: 2,
					regexCount: 0,
					temperature: 0.62,
					maxTokens: 1800,
				},
			},
		];
		const [p1, p2] = presets;
		expect(p1).toBeDefined();
		expect(p2).toBeDefined();
		if (p1 === undefined || p2 === undefined) return;
		const detailCache: Record<string, WritingPresetDetailDto> = {
			p1: { ...p1, rawJson: rawA },
			p2: { ...p2, rawJson: rawB },
		};

		const listHtml = renderToStaticMarkup(
			<PresetLibrarySection initialPresets={presets} />,
		);
		expect(listHtml).toContain("对比预设");
		expect(listHtml).toContain("查看 / 编辑");
		expect(listHtml).toContain('aria-label="摘要预览：沉静电影感"');

		const editHtml = renderToStaticMarkup(
			<PresetDetailDrawer
				open={true}
				mode="edit"
				presets={presets}
				activePresetId="p1"
				compareLeftId="p1"
				compareRightId="p2"
				detailCache={detailCache}
				loadingIds={new Set()}
				onRequestDetail={vi.fn()}
				onModeChange={vi.fn()}
				onCompareChange={vi.fn()}
				onSave={vi.fn()}
				onClose={vi.fn()}
			/>,
		);
		expect(editHtml).toContain('role="dialog"');
		expect(editHtml).toContain("温度 (temperature)");
		expect(editHtml).toContain("核采样 (top_p)");
		expect(editHtml).toContain("最大输出 (max_tokens)");
		expect(editHtml).toContain("话题惩罚 (presence_penalty)");
		expect(editHtml).toContain("频率惩罚 (frequency_penalty)");
		expect(editHtml).toContain("启用提示词：核心文风");
		expect(editHtml).toContain("启用提示词：节奏控制");
		expect(editHtml).toContain("保存修改");

		const compareHtml = renderToStaticMarkup(
			<PresetDetailDrawer
				open={true}
				mode="compare"
				presets={presets}
				activePresetId="p1"
				compareLeftId="p1"
				compareRightId="p2"
				detailCache={detailCache}
				loadingIds={new Set()}
				onRequestDetail={vi.fn()}
				onModeChange={vi.fn()}
				onCompareChange={vi.fn()}
				onSave={vi.fn()}
				onClose={vi.fn()}
			/>,
		);
		expect(compareHtml).toContain('data-testid="preset-compare-panel"');
		expect(compareHtml).toContain("参数差异 3 项");
		expect(compareHtml).toContain("diff-del");
		expect(compareHtml).toContain("diff-ins");
		expect(compareHtml).toContain("伏笔提醒");

		const presetCss = readFileSync(
			new URL("../src/v4/PresetLibrary.css", import.meta.url),
			"utf8",
		);
		expect(presetCss).not.toMatch(/backdrop-filter/);
		expect(presetCss.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
	});

	it("回归（#251）：保存预设刷新 detailCache 后抽屉内「已保存修改」保持可见，仅切预设或开关抽屉才重置", () => {
		const savedFeedback = {
			saveNotice: "已保存修改",
			saveError: null,
			confirmDiscard: false,
		};

		// 保存成功后同一预设 detailCache 更新（open 与 activePresetId 不变）：必须保留「已保存修改」
		expect(
			resolvePresetFeedbackReset(
				{ open: true, activePresetId: "p1" },
				{ open: true, activePresetId: "p1" },
				savedFeedback,
			),
		).toBe(savedFeedback);

		// 切换到另一套预设：复位反馈状态
		expect(
			resolvePresetFeedbackReset(
				{ open: true, activePresetId: "p1" },
				{ open: true, activePresetId: "p2" },
				savedFeedback,
			),
		).toEqual(INITIAL_PRESET_SAVE_FEEDBACK);

		// 关闭或重新打开抽屉：复位反馈状态
		expect(
			resolvePresetFeedbackReset(
				{ open: true, activePresetId: "p1" },
				{ open: false, activePresetId: "p1" },
				savedFeedback,
			),
		).toEqual(INITIAL_PRESET_SAVE_FEEDBACK);

		// 抽屉底部粘性栏渲染「已保存修改」确保 390px 移动端及长列表滚动后同样清晰可见
		const parsed = parsePresetForEditor(rawA);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		const draft = createPresetEditorDraft("沉静电影感", parsed.model);
		const formHtml = renderToStaticMarkup(
			<PresetEditForm
				model={parsed.model}
				draft={draft}
				validation={validatePresetEditorDraft(draft)}
				dirty={false}
				saving={false}
				saveError={null}
				saveNotice="已保存修改"
				onChange={vi.fn()}
				onReset={vi.fn()}
				onSave={vi.fn()}
			/>,
		);
		expect(formHtml).toContain('data-testid="preset-save-notice"');
		expect(formHtml).toContain(">已保存修改<");

		// 防止再次引入 [initialDraft] 副作用误清空保存提示
		const drawerSrc = readFileSync(
			new URL("../src/v4/PresetDetailDrawer.tsx", import.meta.url),
			"utf8",
		);
		expect(drawerSrc).toContain("[activePresetId, open]");
		expect(drawerSrc).not.toMatch(
			/setSaveNotice\(null\)[\s\S]{0,120}\[initialDraft\]/,
		);
	});
});
