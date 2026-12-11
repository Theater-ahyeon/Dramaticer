import type { FloorNoteView, NodeLedgerView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { CandidateRemixPanel } from "../src/components/chat/CandidateRemixPanel";
import { FloorEditModal } from "../src/components/chat/FloorEditModal";
import { FloorSwipeControl } from "../src/components/chat/FloorSwipeControl";
import type { FloorRowActions } from "../src/v4/FloorRow";
import { AssistantFloorToolbar } from "../src/v4/FloorRowToolbar";
import { InlineRewritePanel } from "../src/v4/InlineRewritePanel";
import { ReadingPrefsPopover } from "../src/v4/ReadingPrefsPopover";
import {
	WorldPulseStrip,
	deriveWorldPulseItems,
	matchPulseDiff,
} from "../src/v4/WorldPulseStrip";
import {
	alignRemixParagraphs,
	buildRemixedRaw,
	rejoinPreservedMeta,
	splitPreservedMeta,
} from "../src/v4/floor-edit-prose";
import { ToastProvider } from "../src/v4/ui";

const noop = () => {};
const noopAsync = async () => {};
const noopBool = async () => true;

const BASE_ACTIONS: FloorRowActions = {
	switchBranch: noopAsync,
	createSwipeCandidate: noopBool,
	editNodeCandidate: noopBool,
	retryNode: noop,
	copyFloorText: noopAsync,
	toggleMoreMenu: noop,
	closeMoreMenu: noop,
	touchNode: noop,
	branchHere: noop,
	setNotesOn: noop,
	setWhyOpen: noop,
	toggleFloorBookmark: noop,
	captureSelectionBeforeClick: noop,
	startFix: noop,
	organizeImages: noop,
	openContextFull: noop,
	inspectProseSelection: noop,
	sendChoice: noop,
	reloadPath: noop,
	toggleTtsParagraph: noop,
	revealHidden: noop,
	hideRevealed: noop,
	toggleRawView: noop,
	setText: noop,
	refresh: noop,
	onSandboxRejected: noop,
	toggleNotes: noop,
	setUndoFor: noop,
	undo: noop,
	reroll: noop,
	setFix: noop,
	setFixText: noop,
	submitFix: noop,
	openCheckpointDialog: noop,
	openForkDialog: noop,
};

describe("100× UX 第一批：世界脉搏、原地浮窗精修、纯净编辑与一击刷卡/混剪", () => {
	it("1. WorldPulseStrip 过滤无操作导演注记、按优先级排序并精确映射台账 diff", () => {
		const notes: readonly FloorNoteView[] = [
			{ tone: "plain", title: "导演 · 不干预", text: "这一轮没有加任何安排" },
			{ tone: "plain", title: "角色", text: "林雪的状态：警觉" },
			{ tone: "plain", title: "时间", text: "current：暴雨夜 · 晚七点五十分" },
			{ tone: "plain", title: "关系", text: "林雪与主角：信任 +1" },
			{ tone: "plain", title: "伏笔", text: "带血的怀表" },
			{ tone: "plain", title: "场景", text: "current的氛围：三人对峙一触即发" },
			{
				tone: "gold",
				title: "怀疑提前泄密",
				text: "林雪尚未见过那封密信",
				hintAction: {
					kind: "suspectedInfoLeak",
					reason: "林雪尚未见过那封密信",
				},
			},
		];

		const items = deriveWorldPulseItems(notes);
		expect(items).toHaveLength(6);
		expect(items.map((item) => item.category)).toEqual([
			"alert",
			"location",
			"location",
			"relation",
			"clue",
			"state",
		]);
		expect(items.find((i) => i.category === "state")?.stateOrdinal).toBe(0);
		expect(items.find((i) => i.category === "location")?.stateOrdinal).toBe(1);
		expect(items[1]?.fullText).toBe("时间：暴雨夜 · 晚七点五十分");
		expect(items[2]?.fullText).toBe("当前氛围：三人对峙一触即发");

		const diffs: NodeLedgerView["diffs"] = [
			{
				id: 1,
				storyId: "s1",
				nodeId: "n2",
				ordinal: 0,
				path: ["character", "林雪", "status"],
				op: "set",
				value: "警觉",
				reason: null,
				source: "extract",
				storyTime: null,
				confidence: 0.9,
				createdAt: "2026-12-11T00:00:00.000Z",
			},
			{
				id: 2,
				storyId: "s1",
				nodeId: "n2",
				ordinal: 1,
				path: ["scene", "current", "location"],
				op: "set",
				value: "雨夜钟楼",
				reason: null,
				source: "extract",
				storyTime: null,
				confidence: 0.95,
				createdAt: "2026-12-11T00:00:00.000Z",
			},
		];
		const locItem = items.find((i) => i.category === "location");
		expect(locItem).toBeDefined();
		if (locItem !== undefined) {
			expect(matchPulseDiff(locItem, diffs)?.path).toEqual([
				"scene",
				"current",
				"location",
			]);
		}

		// 渲染超过 4 条胶囊时自动折叠余量按钮，且平静楼层不渲染任何噪音
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<WorldPulseStrip
						storyId="s1"
						nodeId="n2"
						notes={notes}
						isLatest={true}
						busy={false}
						onStartFix={noop}
						onRerollWithHint={noop}
						onUndoDirector={noop}
						onMutated={noop}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(html).toContain('data-testid="world-pulse-strip"');
		expect(html).toContain("怀疑提前泄密");
		expect(html).toContain("时间：暴雨夜");
		expect(html).not.toContain("current：");
		expect(html).toContain("+2 项变化");

		const quietHtml = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<WorldPulseStrip
						storyId="s1"
						nodeId="n2"
						notes={[
							{
								tone: "plain",
								title: "导演 · 不干预",
								text: "这一轮没有加任何安排",
							},
						]}
						isLatest={false}
						busy={false}
						onStartFix={noop}
						onRerollWithHint={noop}
						onUndoDirector={noop}
						onMutated={noop}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(quietHtml).toBe("");

		const prefsHtml = renderToStaticMarkup(
			<ReadingPrefsPopover open={true} onClose={noop} />,
		);
		expect(prefsHtml).toContain("世界脉搏");
	});

	it("2. splitPreservedMeta / rejoinPreservedMeta 无损隔离隐藏标签块，FloorEditModal 为用户楼层展示保存并重新生成", () => {
		const raw = [
			"<thinking>检查信息差</thinking>",
			"雨丝敲在窗棂上。",
			"",
			"她停下脚步回头看你。",
			"<options>\n追上去\n保持沉默\n</options>",
		].join("\n");

		const split = splitPreservedMeta(raw);
		expect(split.hasPreservedMeta).toBe(true);
		expect(split.hiddenBlockCount).toBe(2);
		expect(split.prose).toBe("雨丝敲在窗棂上。\n\n她停下脚步回头看你。");

		const rejoined = rejoinPreservedMeta(
			split,
			"暴雨砸在窗棂上。\n\n她停下脚步回头看你。",
		);
		expect(rejoined).toContain("<thinking>检查信息差</thinking>");
		expect(rejoined).toContain("暴雨砸在窗棂上。");
		expect(rejoined).toContain("<options>\n追上去\n保持沉默\n</options>");

		const assistantModalHtml = renderToStaticMarkup(
			<FloorEditModal
				mode="edit"
				currentRaw={raw}
				isUserFloor={false}
				saving={false}
				onClose={noop}
				onSubmitText={noop}
			/>,
		);
		expect(assistantModalHtml).toContain("纯净正文");
		expect(assistantModalHtml).toContain("完整原文（含标签）");
		expect(assistantModalHtml).toContain("已自动保护 2 段隐藏标签块");

		const userModalHtml = renderToStaticMarkup(
			<FloorEditModal
				mode="edit"
				currentRaw="我推开那扇生锈的铁门。"
				isUserFloor={true}
				canRegenerateAfter={true}
				saving={false}
				onClose={noop}
				onSubmitText={noop}
			/>,
		);
		expect(userModalHtml).toContain('data-testid="edit-save-and-regen"');
		expect(userModalHtml).toContain("保存并重新生成");
		expect(userModalHtml).toContain("仅保存修改");
	});

	it("3. InlineRewritePanel 原地展示意图芯片与精修输入（replace 与 truncate_continue）", () => {
		const replaceHtml = renderToStaticMarkup(
			<ToastProvider>
				<InlineRewritePanel
					storyId="s1"
					nodeId="n2"
					quote="她冷冷地看了一眼窗外。"
					mode="replace"
					casGuard={() => ({})}
					onBack={noop}
					onAccepted={noop}
					onReverted={noop}
				/>
			</ToastProvider>,
		);
		expect(replaceHtml).toContain('data-testid="inline-rewrite-form"');
		expect(replaceHtml).toContain("更有戏剧张力");
		expect(replaceHtml).toContain("原地改写");

		const truncateHtml = renderToStaticMarkup(
			<ToastProvider>
				<InlineRewritePanel
					storyId="s1"
					nodeId="n2"
					quote="门轴发出刺耳的摩擦声。"
					mode="truncate_continue"
					casGuard={() => ({})}
					onBack={noop}
					onAccepted={noop}
					onReverted={noop}
				/>
			</ToastProvider>,
		);
		expect(truncateHtml).toContain("自然顺畅续写");
		expect(truncateHtml).toContain("截断并续写");
	});

	it("4. FloorSwipeControl 末位候选右钮化作一键「＋」新候选，工具条支持末楼分裂重写与中途楼层重写此楼", () => {
		const swipeHtml = renderToStaticMarkup(
			<ToastProvider>
				<FloorSwipeControl
					nodeId="a2"
					storyId="s1"
					currentRaw="版本二"
					candidateCount={2}
					candidateIndex={2}
					busy={false}
					onSelectCandidate={noop}
					onCreateCandidate={noopBool}
					onRegenerateCandidate={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(swipeHtml).toContain('aria-label="再写一版新候选"');
		expect(swipeHtml).toContain("swipe-gen-btn");

		// 用户楼层末位候选不应触发 AI 重写按钮
		const userSwipeHtml = renderToStaticMarkup(
			<ToastProvider>
				<FloorSwipeControl
					nodeId="u2"
					storyId="s1"
					currentRaw="用户版本二"
					candidateCount={2}
					candidateIndex={2}
					isUserFloor
					busy={false}
					onSelectCandidate={noop}
					onCreateCandidate={noopBool}
					onRegenerateCandidate={vi.fn()}
				/>
			</ToastProvider>,
		);
		expect(userSwipeHtml).not.toContain("swipe-gen-btn");
		expect(userSwipeHtml).toContain('aria-label="下一个候选"');

		const lastToolbarHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantFloorToolbar
					storyId="s1"
					node={{
						id: "a2",
						storyId: "s1",
						parentId: "u2",
						role: "assistant",
						raw: "正文",
						createdAt: "2026-12-11T00:00:00.000Z",
						images: [],
						candidateCount: 2,
						candidateIndex: 2,
					}}
					meta={{
						nodeId: "a2",
						role: "assistant",
						no: 2,
						slate: null,
						notes: [],
						cost: null,
					}}
					cleanProse="正文"
					hasRawDiff={false}
					siblingIds={["a1", "a2"]}
					busy={false}
					isLastAssistant={true}
					visualStageEnabled={false}
					menuOpen={false}
					isBookmarked={false}
					isRawView={false}
					isOrganizing={false}
					whyOpen={false}
					actions={BASE_ACTIONS}
				/>
			</ToastProvider>,
		);
		expect(lastToolbarHtml).toContain("flr-reroll-split");
		expect(lastToolbarHtml).toContain('aria-label="带原因重写"');
		expect(lastToolbarHtml).toContain('aria-label="再写一版新候选"');

		const midToolbarHtml = renderToStaticMarkup(
			<ToastProvider>
				<AssistantFloorToolbar
					storyId="s1"
					node={{
						id: "a1",
						storyId: "s1",
						parentId: "u1",
						role: "assistant",
						raw: "旧正文",
						createdAt: "2026-12-11T00:00:00.000Z",
						images: [],
						candidateCount: 1,
						candidateIndex: 1,
					}}
					meta={{
						nodeId: "a1",
						role: "assistant",
						no: 1,
						slate: null,
						notes: [],
						cost: null,
					}}
					cleanProse="旧正文"
					hasRawDiff={false}
					siblingIds={["a1"]}
					busy={false}
					isLastAssistant={false}
					visualStageEnabled={false}
					menuOpen={true}
					isBookmarked={false}
					isRawView={false}
					isOrganizing={false}
					whyOpen={false}
					actions={BASE_ACTIONS}
				/>
			</ToastProvider>,
		);
		expect(midToolbarHtml).toContain('aria-label="重写此楼"');
		expect(midToolbarHtml).toContain("重写此楼（派生分支）");
	});

	it("5. 跨候选「黄金拼稿」逐段择优拼合正文并无损保留基础版本隐藏标签", () => {
		const baseRaw =
			"<thinking>底稿思考</thinking>\n\n甲版开头封神。\n\n甲版结尾平淡。";
		const targetRaw = "乙版开头一般。\n\n乙版结尾炸裂。";

		const slots = alignRemixParagraphs(baseRaw, targetRaw);
		expect(slots).toHaveLength(2);
		expect(slots[0]?.aText).toBe("甲版开头封神。");
		expect(slots[1]?.bText).toBe("乙版结尾炸裂。");

		const remixed = buildRemixedRaw(baseRaw, slots, ["a", "b"]);
		expect(remixed).toContain("<thinking>底稿思考</thinking>");
		expect(remixed).toContain("甲版开头封神。");
		expect(remixed).toContain("乙版结尾炸裂。");
		expect(remixed).not.toContain("甲版结尾平淡。");
		expect(remixed).not.toContain("乙版开头一般。");

		const remixHtml = renderToStaticMarkup(
			<CandidateRemixPanel
				baseRaw={baseRaw}
				targetRaw={targetRaw}
				targetOrdinal={2}
				onSaveRemix={noop}
			/>,
		);
		expect(remixHtml).toContain('data-testid="candidate-remix-panel"');
		expect(remixHtml).toContain("合成并保存为新候选");
		expect(remixHtml).toContain("甲版开头封神。");
		expect(remixHtml).toContain("乙版结尾炸裂。");
	});
});
