import type { StoryTree } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { BranchTreeDrawer } from "../src/v4/BranchTreeDrawer";
import {
	LEDGER_BOUND_TEMPLATES,
	LedgerBoundsPanel,
	validateBoundsRows,
} from "../src/v4/LedgerBoundsPanel";
import {
	MemoryWikiPanel,
	buildStatementMetaTags,
} from "../src/v4/MemoryWikiPanel";
import {
	MemoAssistantFloorRow,
	MemoUserFloorRow,
} from "../src/v4/PlayFloorList";
import type { MemoryView, Page } from "../src/v4/memory-types";

const NOOP_ACTIONS = {
	switchBranch: async () => {},
	createSwipeCandidate: async () => true,
	editNodeCandidate: async () => true,
	retryNode: () => {},
	copyFloorText: async () => {},
	toggleMoreMenu: () => {},
	closeMoreMenu: () => {},
	touchNode: () => {},
	branchHere: () => {},
	openBookmarks: () => {},
	setNotesOn: () => {},
	setWhyOpen: () => {},
	toggleFloorBookmark: () => {},
	captureSelectionBeforeClick: () => {},
	startFix: () => {},
	organizeImages: () => {},
	openContextFull: () => {},
	inspectProseSelection: () => {},
	sendChoice: () => {},
	reloadPath: () => {},
	toggleTtsParagraph: () => {},
	revealHidden: () => {},
	hideRevealed: () => {},
	toggleRawView: () => {},
	setText: () => {},
	refresh: () => {},
	onSandboxRejected: () => {},
	toggleNotes: () => {},
	setUndoFor: () => {},
	undo: () => {},
	reroll: () => {},
	setFix: () => {},
	setFixText: () => {},
	submitFix: () => {},
	openCheckpointDialog: () => {},
	openForkDialog: () => {},
};

describe("Wave 3B 前端组件与客户端契约", () => {
	it("PlayFloorList 菜单具备 role=menu / role=menuitem、存档点徽标及分叉入口", () => {
		const assistantHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoAssistantFloorRow
					storyId="s1"
					node={{
						id: "n2",
						storyId: "s1",
						parentId: "n1",
						role: "assistant",
						raw: "钟楼的风铃响了起来。",
						createdAt: "2026-12-06T00:00:00Z",
						images: [],
					}}
					meta={{
						nodeId: "n2",
						role: "assistant",
						no: 2,
						slate: null,
						notes: [],
						cost: null,
					}}
					parsedItems={[{ kind: "text", text: "钟楼的风铃响了起来。" }]}
					frame={undefined}
					siblingIds={["n2"]}
					busy={false}
					isLastAssistant={true}
					lastRef={undefined}
					statusOn={true}
					visualStageEnabled={false}
					workflows={[]}
					sandboxData={null}
					headNodeId="n2"
					headRevision={1}
					menuOpen={true}
					touched={false}
					isBookmarked={false}
					checkpoint={{
						label: "决战前夜",
						createdAt: "2026-12-06T00:00:00Z",
					}}
					isJumped={false}
					isNotesOpen={false}
					isHiddenRevealed={false}
					isRawView={false}
					isOrganizing={false}
					imageHintText={null}
					whyOpen={false}
					activeUndoKey={null}
					activeFix={null}
					fixText=""
					fixBusy={false}
					ttsActive={false}
					ttsActiveParagraph={null}
					ttsStatus={null}
					ttsSpeakers={undefined}
					deferred={false}
					actions={NOOP_ACTIONS}
				/>
			</MemoryRouter>,
		);
		expect(assistantHtml).toContain('role="menu"');
		expect(assistantHtml).toContain('role="menuitem"');
		expect(assistantHtml).toContain("存档点 · 决战前夜");
		expect(assistantHtml).toContain("管理存档点");
		expect(assistantHtml).toContain("从这里分叉为新故事");

		const userHtml = renderToStaticMarkup(
			<MemoryRouter>
				<MemoUserFloorRow
					storyId="s1"
					node={{
						id: "n1",
						storyId: "s1",
						parentId: null,
						role: "user",
						raw: "我推开大门。",
						createdAt: "2026-12-06T00:00:00Z",
						images: [],
					}}
					meta={{
						nodeId: "n1",
						role: "user",
						no: 1,
						slate: null,
						notes: [],
						cost: null,
					}}
					siblingIds={["n1"]}
					busy={false}
					showGenerateReply={false}
					menuOpen={true}
					touched={false}
					deferred={false}
					actions={NOOP_ACTIONS}
				/>
			</MemoryRouter>,
		);
		expect(userHtml).toContain('role="menu"');
		expect(userHtml).toContain('role="menuitem"');
		expect(userHtml).toContain("设为存档点");
		expect(userHtml).toContain("从这里分叉为新故事");
	});

	it("BranchTreeDrawer 展示存档点徽标、仅看存档点筛选、重命名/删除与分叉操作", () => {
		const tree: StoryTree = {
			storyId: "s1",
			headNodeId: "n2",
			roots: ["n1"],
			nodes: [
				{
					id: "n1",
					parentId: null,
					role: "assistant",
					createdAt: "2026-12-06T00:00:00Z",
					preview: "雨夜钟楼。",
					childIds: ["n2"],
				},
				{
					id: "n2",
					parentId: "n1",
					role: "user",
					createdAt: "2026-12-06T00:01:00Z",
					preview: "走进门厅。",
					childIds: [],
				},
			],
		};
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<BranchTreeDrawer
					open={true}
					storyId="s1"
					storyTitle="雾港旧案"
					tree={tree}
					busy={false}
					checkpoints={{
						n1: { label: "雨夜开篇", createdAt: "2026-12-06T00:00:00Z" },
					}}
					onClose={() => {}}
					onSelectNode={() => {}}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("仅看存档点 (1)");
		expect(html).toContain("存档点 · 雨夜开篇");
		expect(html).toContain("重命名存档点");
		expect(html).toContain("删除存档点");
		expect(html).toContain("设为存档点");
		expect(html).toContain("分叉为新故事");
	});

	it("LedgerBoundsPanel 渲染常见模板、规则表，并严格校验上下限与单轮变动幅度", () => {
		const html = renderToStaticMarkup(
			<LedgerBoundsPanel
				storyId="s1"
				initialBounds={{
					"*.好感度": { min: 0, max: 100, maxDeltaPerTurn: 15 },
				}}
			/>,
		);
		expect(html).toContain("数值范围限制");
		for (const tpl of LEDGER_BOUND_TEMPLATES) {
			expect(html).toContain(tpl.label);
		}
		expect(html).toContain("*.好感度");
		expect(html).toContain("保存规则");

		expect(
			validateBoundsRows([
				{
					id: "1",
					pattern: "*.好感度",
					min: "0",
					max: "100",
					maxDeltaPerTurn: "15",
				},
			]),
		).toEqual({
			ok: true,
			bounds: { "*.好感度": { min: 0, max: 100, maxDeltaPerTurn: 15 } },
		});

		const emptyPath = validateBoundsRows([
			{ id: "1", pattern: "  ", min: "0", max: "100", maxDeltaPerTurn: "" },
		]);
		expect(emptyPath.ok).toBe(false);

		const minGtMax = validateBoundsRows([
			{ id: "1", pattern: "*.hp", min: "90", max: "10", maxDeltaPerTurn: "" },
		]);
		expect(minGtMax.ok).toBe(false);

		const nonPositiveDelta = validateBoundsRows([
			{ id: "1", pattern: "*.hp", min: "", max: "", maxDeltaPerTurn: "0" },
		]);
		expect(nonPositiveDelta.ok).toBe(false);
	});

	it("MemoryWikiPanel 展示导出 Obsidian 笔记按钮与轻量来源/认知/置信只读小标签", () => {
		const page: Page = {
			id: "ent-1",
			kind: "人物",
			name: "林雪",
			aliases: [],
			uptoFloor: 3,
			lead: "旧宅守夜人",
			leadLocked: false,
			sections: [
				{
					title: "现在",
					statements: [
						{
							id: "st-1",
							text: "位置：灯塔门厅",
							floorNo: 3,
							source: "auto",
							origin: "settler",
							confidence: 0.85,
							epistemic: "restricted",
							locked: false,
							old: false,
							validUntilFloor: null,
							quote: null,
						},
					],
				},
			],
		};
		const data: MemoryView = {
			notebook: [],
			pages: [page],
			situation: null,
			state: [],
			secrets: [],
			timeline: [],
			prefs: [],
			rejections: [],
		};
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<MemoryWikiPanel
					storyId="s1"
					data={data}
					page={page}
					pageId={page.id}
					pageParam={null}
					onSelectPage={() => {}}
					onReload={() => {}}
					onWrite={async () => true}
					problem={() => null}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("导出 Obsidian 笔记");
		expect(html).toContain("后台结算");
		expect(html).toContain("局部知情");
		expect(html).toContain("置信 85%");

		expect(
			buildStatementMetaTags({
				source: "player",
				origin: "player",
				epistemic: "亲历",
				confidence: null,
			}),
		).toEqual(["亲历"]);
	});

	it("ApiClient 正确发送分叉、存档点与数值护栏请求", async () => {
		const calls: Array<{ url: string; method: string; body?: string }> = [];
		const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
			calls.push({
				url: String(input),
				method: init?.method ?? "GET",
				...(typeof init?.body === "string" ? { body: init.body } : {}),
			});
			return {
				ok: true,
				status: 200,
				json: async () => ({
					storyId: "s1",
					checkpoints: {},
					bounds: {},
					deleted: true,
					nodeId: "n1",
				}),
			};
		});
		const client = new ApiClient({
			baseUrl: "",
			fetch: fetchMock as unknown as typeof fetch,
		});

		await client.forkStoryAtNode("s1", "n1", { title: "分支一" });
		await client.getStoryCheckpoints("s1");
		await client.upsertStoryCheckpoint("s1", { nodeId: "n1", label: "节点A" });
		await client.deleteStoryCheckpoint("s1", "n1");
		await client.getStoryLedgerBounds("s1");
		await client.updateStoryLedgerBounds("s1", {
			bounds: { "*.好感度": { min: 0, max: 100, maxDeltaPerTurn: 15 } },
		});

		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"POST /api/stories/s1/nodes/n1/fork-story",
			"GET /api/stories/s1/checkpoints",
			"PUT /api/stories/s1/checkpoints",
			"DELETE /api/stories/s1/checkpoints?nodeId=n1",
			"GET /api/stories/s1/ledger/bounds",
			"PUT /api/stories/s1/ledger/bounds",
		]);
	});
});
