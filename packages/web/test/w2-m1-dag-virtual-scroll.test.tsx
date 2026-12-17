import type {
	BackgroundReplayStatusView,
	BranchCompareView,
	StoryPathNode,
	StoryTree,
} from "@dramaticer/protocol";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../src/api";
import { branchCompareApi } from "../src/api/branch-compare-api";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import { NextBranchDagDrawer } from "../src/shell/NextBranchDagDrawer";
import { NextFloorList } from "../src/shell/NextFloorList";
import { NextMobileFloorSheet } from "../src/shell/NextPlayMenus";
import { NextWorkbench } from "../src/shell/NextWorkbench";
import { NEXT_TESTIDS } from "../src/shell/testids";

const noop = () => {};

function makeNodes(count: number): StoryPathNode[] {
	const out: StoryPathNode[] = [];
	for (let i = 0; i < count; i += 1) {
		out.push({
			id: `n-${i + 1}`,
			storyId: "s-1",
			parentId: i === 0 ? null : `n-${i}`,
			role: i % 2 === 0 ? "assistant" : "user",
			raw: `第 ${i + 1} 楼正文内容：雾港灯塔微亮。`,
			createdAt: "2026-01-01T00:00:00Z",
			images: [],
		});
	}
	return out;
}

function makeFloorListProps(nodes: readonly StoryPathNode[]) {
	return {
		nodes,
		floorMetaById: new Map(),
		entityMatcher: compileEntityMatcher([]),
		entityUnderlines: false,
		stageMode: "book" as const,
		userAvatarUrl: null,
		isMobile: false,
		focusedNodeId: null,
		inlineEditNodeId: null,
		replaceSession: null,
		storyId: "s-1",
		active: true,
		onFocusNode: noop,
		onEntityClick: noop,
		onOpenVersions: noop,
		onRerollLast: noop,
		onAddCandidate: noop,
		onStartInlineEdit: noop,
		onSaveInlineEdit: noop,
		onCancelInlineEdit: noop,
		onStartReplace: noop,
		onUpdateReplaceInstruction: noop,
		onRunReplacePreview: noop,
		onAdoptReplace: noop,
		onCancelReplace: noop,
		onLongPressAction: noop,
	};
}

const SAMPLE_TREE: StoryTree = {
	storyId: "s-1",
	headNodeId: "n-3",
	headRevision: 4,
	roots: ["n-1"],
	nodes: [
		{
			id: "n-1",
			parentId: null,
			role: "assistant",
			createdAt: "2026-01-01T00:00:00Z",
			preview: "茶馆雨夜开场",
			childIds: ["n-2"],
		},
		{
			id: "n-2",
			parentId: "n-1",
			role: "user",
			createdAt: "2026-01-01T00:01:00Z",
			preview: "询问青铜徽记",
			childIds: ["n-3", "n-4"],
		},
		{
			id: "n-3",
			parentId: "n-2",
			role: "assistant",
			createdAt: "2026-01-01T00:02:00Z",
			preview: "沈青收起铜匙",
			childIds: [],
		},
		{
			id: "n-4",
			parentId: "n-2",
			role: "assistant",
			createdAt: "2026-01-01T00:03:00Z",
			preview: "沈青推窗望向码头",
			childIds: [],
		},
	],
};

const IDLE_REPLAY_STATUS: BackgroundReplayStatusView = {
	storyId: "s-1",
	startNodeId: null,
	active: false,
	status: "idle",
	runId: null,
	lastSeq: 0,
	firstSeq: 0,
	startedAt: null,
	finishedAt: null,
};

const SAMPLE_COMPARE_VIEW: BranchCompareView = {
	storyId: "s-1",
	leftNodeId: "n-3",
	rightNodeId: "n-4",
	lca: {
		nodeId: "n-2",
		floorNo: 2,
		role: "user",
		excerpt: "询问青铜徽记",
		charCount: 6,
		createdAt: "2026-01-01T00:01:00Z",
	},
	leftBranch: {
		targetNodeId: "n-3",
		targetFloorNo: 3,
		targetRole: "assistant",
		targetExcerpt: "沈青收起铜匙",
		divergedSteps: 1,
		totalChars: 6,
		floors: [
			{
				nodeId: "n-3",
				floorNo: 3,
				role: "assistant",
				excerpt: "沈青收起铜匙",
				charCount: 6,
				createdAt: "2026-01-01T00:02:00Z",
			},
		],
	},
	rightBranch: {
		targetNodeId: "n-4",
		targetFloorNo: 3,
		targetRole: "assistant",
		targetExcerpt: "沈青推窗望向码头",
		divergedSteps: 1,
		totalChars: 8,
		floors: [
			{
				nodeId: "n-4",
				floorNo: 3,
				role: "assistant",
				excerpt: "沈青推窗望向码头",
				charCount: 8,
				createdAt: "2026-01-01T00:03:00Z",
			},
		],
	},
	stateDiffs: [
		{
			key: "character.沈青.位置",
			path: ["character", "沈青", "位置"],
			namespace: "character",
			kind: "changed",
			leftValue: "茶馆",
			rightValue: "码头",
		},
	],
	stateSummary: {
		total: 1,
		added: 0,
		removed: 0,
		changed: 1,
		unchangedKeys: 2,
	},
};

function makeDomRect(top: number): DOMRect {
	return {
		top,
		bottom: top + 900,
		left: 0,
		right: 1200,
		width: 1200,
		height: 900,
		x: 0,
		y: top,
		toJSON: () => ({}),
	};
}

describe("W2-M1: 500楼虚拟滚动、时空树DAG、分支对比与节点重提取", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("500 楼时仅挂载可见窗口子集，滚动与跳楼更新切片，卸载清理 ResizeObserver 与监听；<=80 楼走直出路径", () => {
		const observeSpy = vi.spyOn(ResizeObserver.prototype, "observe");
		const disconnectSpy = vi.spyOn(ResizeObserver.prototype, "disconnect");
		const addSpy = vi.spyOn(window, "addEventListener");
		const removeSpy = vi.spyOn(window, "removeEventListener");
		let currentScrollY = 0;
		Object.defineProperty(window, "scrollY", {
			get: () => currentScrollY,
			configurable: true,
		});
		vi.spyOn(window, "scrollTo").mockImplementation(
			(optionsOrX?: ScrollToOptions | number, y?: number) => {
				if (typeof optionsOrX === "number") {
					currentScrollY = y ?? 0;
				} else if (optionsOrX && typeof optionsOrX.top === "number") {
					currentScrollY = optionsOrX.top;
				}
			},
		);

		// 1. <= 80 楼不启用虚拟窗口
		const smallNodes = makeNodes(5);
		const { container, rerender, unmount } = render(
			<NextFloorList {...makeFloorListProps(smallNodes)} />,
		);
		expect(screen.queryByTestId(NEXT_TESTIDS.floorWindowViewport)).toBeNull();
		expect(container.querySelectorAll("article")).toHaveLength(5);

		// 2. 500 楼启用虚拟窗口，仅挂载少数 DOM 节点
		const nodes500 = makeNodes(500);
		rerender(<NextFloorList {...makeFloorListProps(nodes500)} />);

		const viewport = screen.getByTestId(NEXT_TESTIDS.floorWindowViewport);
		expect(viewport.getAttribute("data-total-floors")).toBe("500");

		const initialArticles = container.querySelectorAll("article");
		expect(initialArticles.length).toBeGreaterThan(5);
		expect(initialArticles.length).toBeLessThan(40);
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-1`),
		).not.toBeNull();
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-300`),
		).toBeNull();

		// 3. 向下滚动更新窗口切片（模拟浏览器窗口滚动至 scrollY = 18000px）
		currentScrollY = 18_000;
		const rectSpy = vi
			.spyOn(viewport, "getBoundingClientRect")
			.mockReturnValue(makeDomRect(-18_000));
		fireEvent.scroll(window);
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-1`),
		).toBeNull();
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-102`),
		).not.toBeNull();
		rectSpy.mockRestore();

		// 4. 跳至第 450 楼
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.floorWindowJumpInput), {
			target: { value: "450" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.floorWindowJumpSubmit));
		expect(
			screen.queryByTestId(`${NEXT_TESTIDS.floorItemPrefix}n-450`),
		).not.toBeNull();

		// 5. 卸载清理 ResizeObserver 与全局 scroll/resize 监听
		expect(observeSpy).toHaveBeenCalled();
		const scrollAdded = addSpy.mock.calls.filter(
			([t]) => t === "scroll",
		).length;
		const resizeAdded = addSpy.mock.calls.filter(
			([t]) => t === "resize",
		).length;
		expect(scrollAdded).toBeGreaterThan(0);
		expect(resizeAdded).toBeGreaterThan(0);

		unmount();
		expect(disconnectSpy).toHaveBeenCalled();
		const scrollRemoved = removeSpy.mock.calls.filter(
			([t]) => t === "scroll",
		).length;
		const resizeRemoved = removeSpy.mock.calls.filter(
			([t]) => t === "resize",
		).length;
		expect(scrollRemoved).toBeGreaterThanOrEqual(scrollAdded);
		expect(resizeRemoved).toBeGreaterThanOrEqual(resizeAdded);
	});

	it("NextBranchDagDrawer 渲染 SVG DAG、切支线、懒加载 BranchComparePanel、SSE 重提取/中止与 409 冲突处理", async () => {
		vi.spyOn(api, "getTreeLazy").mockResolvedValue(SAMPLE_TREE);
		vi.spyOn(api, "getActiveReplay").mockResolvedValue(IDLE_REPLAY_STATUS);
		vi.spyOn(branchCompareApi, "compareBranches").mockResolvedValue(
			SAMPLE_COMPARE_VIEW,
		);

		const onSelectHead = vi.fn();
		const onRefreshStory = vi.fn();

		await import("../src/features/compare/BranchComparePanel");
		render(
			<ToastProvider>
				<OverlayStackProvider>
					<NextBranchDagDrawer
						storyId="s-1"
						open={true}
						headRevision={4}
						onClose={noop}
						onSelectHead={onSelectHead}
						onRefreshStory={onRefreshStory}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		const drawer = await screen.findByTestId(NEXT_TESTIDS.branchDagDrawer);
		expect(drawer.textContent).toContain("时空树");
		await screen.findByTestId(NEXT_TESTIDS.branchDagSvg);
		const node4 = await screen.findByTestId(
			`${NEXT_TESTIDS.branchDagNodePrefix}n-4`,
		);

		// 1. 选中 n-4 并切支线
		fireEvent.click(node4);
		const switchBtn = screen.getByTestId(
			NEXT_TESTIDS.branchDagSwitchBtn,
		) as HTMLButtonElement;
		fireEvent.click(switchBtn);
		expect(onSelectHead).toHaveBeenCalledWith("n-4");
		expect(node4.getAttribute("data-head")).toBe("true");
		expect(switchBtn.disabled).toBe(true);

		// 2. 打开 BranchComparePanel 并排对比台账与剧情
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.branchDagOpenCompareBtn));
		const comparePanel = await screen.findByTestId("branch-compare-panel");
		await waitFor(() => {
			expect(comparePanel.textContent).toContain("茶馆");
			expect(comparePanel.textContent).toContain("码头");
		});

		// 3. 从此楼重新提取：SSE 实时进度 + 完成刷新
		const streamSpy = vi
			.spyOn(api, "streamReplayBackground")
			.mockImplementation(async function* () {
				yield {
					event: "replay.started",
					data: {
						storyId: "s-1",
						startNodeId: "n-4",
						runId: "run-1",
						streamId: "st-1",
					},
				};
				yield {
					event: "replay.progress",
					data: { phase: "extract", detail: "正在提取第 1/1 楼" },
				};
				yield {
					event: "replay.completed",
					data: {
						runId: "run-1",
						status: "committed",
						mode: "llm",
						replayGeneration: 1,
						recomputedNodes: 1,
						staleBranchHeadIds: [],
					},
				};
			});

		const replayBtn = screen.getByTestId(NEXT_TESTIDS.branchDagReplayBtn);
		fireEvent.click(replayBtn);
		await waitFor(() => {
			expect(streamSpy).toHaveBeenCalledWith(
				"s-1",
				expect.objectContaining({
					startNodeId: "n-4",
					mode: "llm",
					expectedRevision: 4,
				}),
				expect.any(AbortSignal),
			);
			expect(
				screen.getByTestId(NEXT_TESTIDS.branchDagReplayStatus).textContent,
			).toContain("重新提取完成");
			expect(onRefreshStory).toHaveBeenCalled();
		});

		// 4. 运行中支持 Abort 中止
		streamSpy.mockImplementation(async function* (_s, _req, signal) {
			yield {
				event: "replay.started",
				data: {
					storyId: "s-1",
					startNodeId: "n-4",
					runId: "run-99",
					streamId: "st-99",
				},
			};
			await new Promise<void>((_, reject) => {
				signal?.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				);
			});
		});
		const abortSpy = vi.spyOn(api, "abortReplay").mockResolvedValue({
			storyId: "s-1",
			runId: "run-99",
			aborted: true,
			status: "aborted",
		});

		fireEvent.click(replayBtn);
		const abortBtn = await screen.findByTestId(
			NEXT_TESTIDS.branchDagReplayAbortBtn,
		);
		fireEvent.click(abortBtn);
		await waitFor(() => {
			expect(abortSpy).toHaveBeenCalledWith("s-1", "run-99");
			expect(
				screen.getByTestId(NEXT_TESTIDS.branchDagReplayStatus).textContent,
			).toContain("已中止重新提取");
		});

		// 5. HTTP 409 冲突优雅提示
		streamSpy.mockImplementation(async function* () {
			yield* [];
			throw new ApiError(409, {
				code: "conflict",
				message: "当前正在生成回复，请稍后再重放后台结算",
			});
		});
		fireEvent.click(replayBtn);
		await waitFor(() => {
			const statusEl = screen.getByTestId(NEXT_TESTIDS.branchDagReplayStatus);
			expect(statusEl.getAttribute("role")).toBe("alert");
			expect(statusEl.textContent).toContain("当前正在生成回复");
		});
	});

	it("工作台「时空」签与楼层尾行动作均可直接打开时空树 / 支线对比 / 节点重提取", async () => {
		vi.spyOn(api, "getTreeLazy").mockResolvedValue(SAMPLE_TREE);
		const onOpenDag = vi.fn();
		const onOpenDagAtNode = vi.fn();

		render(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-1"
						headNodeId="n-3"
						open={true}
						activeTab="timeline"
						isDesktop={true}
						isStreaming={false}
						settings={null}
						direction={null}
						onClose={noop}
						onSelectTab={noop}
						onSwitchHead={noop}
						onChangeMode={noop}
						onToggleStateLock={async () => {}}
						onOpenDag={onOpenDag}
					/>
					<NextFloorList
						{...makeFloorListProps(makeNodes(2))}
						onOpenDagAtNode={onOpenDagAtNode}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		const wbDagBtn = await screen.findByTestId(
			NEXT_TESTIDS.workbenchTimelineOpenDagBtn,
		);
		fireEvent.click(wbDagBtn);
		fireEvent.click(
			screen.getByTestId(NEXT_TESTIDS.workbenchTimelineCompareBtn),
		);
		fireEvent.click(
			screen.getByTestId(NEXT_TESTIDS.workbenchTimelineReplayBtn),
		);
		expect(onOpenDag).toHaveBeenCalledWith("n-3", "inspect");
		expect(onOpenDag).toHaveBeenCalledWith("n-3", "compare");
		expect(onOpenDag).toHaveBeenCalledWith("n-3", "replay");

		const moreSummary = screen.getByText("更多操作", { exact: true });
		expect(moreSummary.tagName).toBe("SUMMARY");
		const moreDetails = moreSummary.closest("details");
		expect(moreDetails?.hasAttribute("open")).toBe(false);
		fireEvent.click(moreSummary);
		expect(moreDetails?.hasAttribute("open")).toBe(true);
		expect(
			screen.getByTestId(NEXT_TESTIDS.floorActionCompareBtn).closest("details"),
		).toBe(moreDetails);
		expect(
			screen.getByTestId(NEXT_TESTIDS.floorActionReplayBtn).closest("details"),
		).toBe(moreDetails);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.floorActionCompareBtn));
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.floorActionReplayBtn));
		expect(onOpenDagAtNode).toHaveBeenCalledWith(
			expect.objectContaining({ id: "n-2" }),
			"compare",
		);
		expect(onOpenDagAtNode).toHaveBeenCalledWith(
			expect.objectContaining({ id: "n-2" }),
			"replay",
		);
	});

	it("NextMobileFloorSheet 注册 useOverlay 并支持 data-overlay-open 与 Esc / 遮罩关闭", async () => {
		const sampleNode = makeNodes(1)[0];
		const onClose = vi.fn();

		const { rerender } = render(
			<OverlayStackProvider active>
				<NextMobileFloorSheet
					node={sampleNode ?? null}
					active
					onClose={onClose}
					onAction={noop}
				/>
			</OverlayStackProvider>,
		);

		const sheet = screen.getByTestId(NEXT_TESTIDS.mobileFloorSheet);
		const backdrop = sheet.parentElement;
		expect(backdrop?.getAttribute("data-overlay-open")).toBe("1");

		await act(async () => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }),
			);
		});
		expect(onClose).toHaveBeenCalledTimes(1);

		rerender(
			<OverlayStackProvider active>
				<NextMobileFloorSheet
					node={sampleNode ?? null}
					active={false}
					onClose={onClose}
					onAction={noop}
				/>
			</OverlayStackProvider>,
		);
		await act(async () => {
			window.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }),
			);
		});
		// active=false 时不注册到 OverlayStack，Escape 不再触发 onClose
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
