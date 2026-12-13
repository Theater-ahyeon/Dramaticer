import type {
	BackgroundReplayStatusView,
	BranchCompareView,
	StoryPathNode,
	StoryTree,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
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

class MiniNode {
	nodeType: number;
	nodeName: string;
	ownerDocument: MiniDocument;
	parentNode: MiniNode | null = null;
	childNodes: MiniNode[] = [];
	textContentValue = "";
	constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument) {
		this.nodeType = nodeType;
		this.nodeName = nodeName;
		this.ownerDocument = ownerDocument;
	}
	get firstChild(): MiniNode | null {
		return this.childNodes[0] ?? null;
	}
	get lastChild(): MiniNode | null {
		return this.childNodes.at(-1) ?? null;
	}
	get nextSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
	}
	get previousSibling(): MiniNode | null {
		if (!this.parentNode) return null;
		const idx = this.parentNode.childNodes.indexOf(this);
		return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
	}
	get isConnected(): boolean {
		let cur: MiniNode | null = this;
		while (cur !== null) {
			if (cur === this.ownerDocument.documentElement) return true;
			cur = cur.parentNode;
		}
		return false;
	}
	get textContent(): string {
		if (this.nodeType === 3) return this.textContentValue;
		return this.childNodes.map((c) => c.textContent).join("");
	}
	set textContent(value: string) {
		if (this.nodeType === 3) this.textContentValue = String(value);
		else {
			this.childNodes = [];
			if (value)
				this.appendChild(this.ownerDocument.createTextNode(String(value)));
		}
	}
	get nodeValue(): string {
		return this.textContentValue;
	}
	set nodeValue(value: string) {
		this.textContentValue = String(value);
	}
	appendChild(child: MiniNode): MiniNode {
		if (child.parentNode) child.parentNode.removeChild(child);
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}
	insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
		if (ref === null) return this.appendChild(child);
		if (child.parentNode) child.parentNode.removeChild(child);
		const idx = this.childNodes.indexOf(ref);
		child.parentNode = this;
		if (idx < 0) this.childNodes.push(child);
		else this.childNodes.splice(idx, 0, child);
		return child;
	}
	removeChild(child: MiniNode): MiniNode {
		const idx = this.childNodes.indexOf(child);
		if (idx >= 0) {
			this.childNodes.splice(idx, 1);
			child.parentNode = null;
		}
		return child;
	}
	remove(): void {
		this.parentNode?.removeChild(this);
	}
	contains(other: MiniNode | null): boolean {
		let cur = other;
		while (cur !== null) {
			if (cur === this) return true;
			cur = cur.parentNode;
		}
		return false;
	}
}

class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	dataset: Record<string, string> = {};
	style: Record<string, string> & {
		setProperty: (k: string, v: string) => void;
		removeProperty: (k: string) => void;
	};
	value = "";
	defaultValue = "";
	checked = false;
	selected = false;
	defaultSelected = false;
	disabled = false;
	className = "";
	id = "";
	open = false;
	private listeners = new Map<string, Set<EventListener>>();

	get options(): MiniElement[] {
		return this.childNodes.filter(
			(child): child is MiniElement =>
				child instanceof MiniElement && child.tagName === "OPTION",
		);
	}

	constructor(tag: string, ownerDocument: MiniDocument) {
		super(1, tag.toUpperCase(), ownerDocument);
		this.tagName = tag.toUpperCase();
		const styleObj: Record<string, string> = {};
		this.style = Object.assign(styleObj, {
			setProperty: (k: string, v: string) => {
				styleObj[k] = v;
			},
			removeProperty: (k: string) => {
				delete styleObj[k];
			},
		});
	}
	setAttribute(name: string, value: string): void {
		const str = String(value);
		this.attributes.set(name, str);
		if (name === "id") this.id = str;
		if (name === "class") this.className = str;
		if (name === "disabled") this.disabled = true;
		if (name.startsWith("data-")) {
			const camel = name
				.slice(5)
				.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
			this.dataset[camel] = str;
		}
	}
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === "disabled") this.disabled = false;
	}
	hasAttribute(name: string): boolean {
		return this.attributes.has(name);
	}
	addEventListener(type: string, fn: EventListener): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(fn);
	}
	removeEventListener(type: string, fn: EventListener): void {
		this.listeners.get(type)?.delete(fn);
	}
	dispatchEvent(ev: Event): boolean {
		for (const fn of this.listeners.get(ev.type) ?? []) {
			fn(ev);
		}
		return true;
	}
	focus(): void {
		this.ownerDocument.activeElement = this;
	}
	blur(): void {}
	closest(): Element | null {
		return null;
	}
	querySelectorAll(): readonly MiniElement[] {
		return [];
	}
}

class MiniDocument extends MiniNode {
	documentElement: MiniElement;
	head: MiniElement;
	body: MiniElement;
	activeElement: MiniElement | null = null;
	defaultView: unknown = null;
	constructor() {
		super(9, "#document", null as unknown as MiniDocument);
		this.ownerDocument = this;
		this.documentElement = new MiniElement("html", this);
		this.head = new MiniElement("head", this);
		this.body = new MiniElement("body", this);
		this.documentElement.appendChild(this.head);
		this.documentElement.appendChild(this.body);
	}
	createElement(tag: string): MiniElement {
		return new MiniElement(tag, this);
	}
	createElementNS(_ns: string, tag: string): MiniElement {
		return new MiniElement(tag, this);
	}
	createTextNode(text: string): MiniNode {
		const n = new MiniNode(3, "#text", this);
		n.textContentValue = String(text);
		return n;
	}
	createComment(text: string): MiniNode {
		const n = new MiniNode(8, "#comment", this);
		n.textContentValue = String(text);
		return n;
	}
	addEventListener(): void {}
	removeEventListener(): void {}
}

function installMiniDom() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		Node: globalThis.Node,
		matchMedia: globalThis.matchMedia,
		getComputedStyle: globalThis.getComputedStyle,
		ResizeObserver: globalThis.ResizeObserver,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const doc = new MiniDocument();
	const mediaStub = () => ({
		matches: false,
		media: "",
		addEventListener: () => {},
		removeEventListener: () => {},
	});
	const computedStyleStub = () => ({ getPropertyValue: () => "" });
	const winListeners = new Map<string, Set<EventListener>>();
	let observerDisconnected = 0;
	let observerObserved = 0;
	class MockResizeObserver {
		observe(): void {
			observerObserved += 1;
		}
		unobserve(): void {}
		disconnect(): void {
			observerDisconnected += 1;
		}
	}

	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/stories/s-1/play" },
		innerWidth: 1440,
		innerHeight: 900,
		scrollY: 0,
		event: undefined,
		scrollTo: (opts?: { top?: number }) => {
			if (opts && typeof opts.top === "number") win.scrollY = opts.top;
		},
		addEventListener: (type: string, fn: EventListener) => {
			let set = winListeners.get(type);
			if (!set) {
				set = new Set();
				winListeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener: (type: string, fn: EventListener) => {
			winListeners.get(type)?.delete(fn);
		},
		dispatchEvent: (ev: { readonly type: string }) => {
			for (const fn of winListeners.get(ev.type) ?? []) {
				fn(ev as Event);
			}
			return true;
		},
		matchMedia: mediaStub,
		getComputedStyle: computedStyleStub,
		requestAnimationFrame: (cb: (t: number) => void) =>
			globalThis.setTimeout(() => cb(Date.now()), 0),
		cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		navigator: { userAgent: "vitest" },
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		Node: MiniNode,
	};
	doc.defaultView = win;
	Object.assign(globalThis, {
		window: win,
		document: doc,
		HTMLElement: MiniElement,
		Node: MiniNode,
		matchMedia: mediaStub,
		getComputedStyle: computedStyleStub,
		ResizeObserver: MockResizeObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		win,
		winListeners,
		getObserverStats: () => ({ observerObserved, observerDisconnected }),
		restore: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function findElements(
	root: MiniNode,
	pred: (el: MiniElement) => boolean,
): MiniElement[] {
	const out: MiniElement[] = [];
	const walk = (n: MiniNode) => {
		if (n instanceof MiniElement && pred(n)) out.push(n);
		for (const c of n.childNodes) walk(c);
	};
	walk(root);
	return out;
}

function findByTestId(root: MiniNode, testId: string): MiniElement | null {
	return (
		findElements(root, (el) => el.getAttribute("data-testid") === testId)[0] ??
		null
	);
}

function triggerClick(el: MiniElement): void {
	const clickHandler = Object.entries(el).find(([k]) =>
		k.startsWith("__reactProps$"),
	)?.[1] as { onClick?: (e: unknown) => void } | undefined;
	clickHandler?.onClick?.({
		stopPropagation: () => {},
		preventDefault: () => {},
		target: el,
		currentTarget: el,
	});
}

function triggerChange(el: MiniElement, value: string): void {
	el.value = value;
	const props = Object.entries(el).find(([k]) =>
		k.startsWith("__reactProps$"),
	)?.[1] as { onChange?: (e: unknown) => void } | undefined;
	props?.onChange?.({ target: { value } });
}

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

describe("W2-M1: 500楼虚拟滚动、时空树DAG、分支对比与节点重提取", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("500 楼时仅挂载可见窗口子集，滚动与跳楼更新切片，卸载清理 ResizeObserver 与监听；<=80 楼走直出路径", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			// 1. <= 80 楼不启用虚拟窗口
			const smallNodes = makeNodes(5);
			await act(async () => {
				root.render(<NextFloorList {...makeFloorListProps(smallNodes)} />);
			});
			expect(
				findByTestId(env.doc.body, NEXT_TESTIDS.floorWindowViewport),
			).toBeNull();
			expect(
				findElements(env.doc.body, (el) => el.tagName === "ARTICLE").length,
			).toBe(5);

			// 2. 500 楼启用虚拟窗口，仅挂载少数 DOM 节点
			const nodes500 = makeNodes(500);
			await act(async () => {
				root.render(<NextFloorList {...makeFloorListProps(nodes500)} />);
			});
			const viewport = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.floorWindowViewport,
			);
			expect(viewport).not.toBeNull();
			expect(viewport?.getAttribute("data-total-floors")).toBe("500");

			const initialArticles = findElements(
				env.doc.body,
				(el) => el.tagName === "ARTICLE",
			);
			expect(initialArticles.length).toBeGreaterThan(5);
			expect(initialArticles.length).toBeLessThan(40);
			expect(
				findByTestId(env.doc.body, `${NEXT_TESTIDS.floorItemPrefix}n-1`),
			).not.toBeNull();
			expect(
				findByTestId(env.doc.body, `${NEXT_TESTIDS.floorItemPrefix}n-300`),
			).toBeNull();

			// 3. 向下滚动更新窗口切片
			await act(async () => {
				env.win.scrollY = 18_000;
				env.win.dispatchEvent({ type: "scroll" });
			});
			expect(
				findByTestId(env.doc.body, `${NEXT_TESTIDS.floorItemPrefix}n-1`),
			).toBeNull();
			expect(
				findByTestId(env.doc.body, `${NEXT_TESTIDS.floorItemPrefix}n-102`),
			).not.toBeNull();

			// 4. 跳至第 450 楼
			const jumpInput = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.floorWindowJumpInput,
			);
			const jumpBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.floorWindowJumpSubmit,
			);
			expect(jumpInput).not.toBeNull();
			expect(jumpBtn).not.toBeNull();
			await act(async () => {
				if (jumpInput) triggerChange(jumpInput, "450");
			});
			await act(async () => {
				if (jumpBtn) triggerClick(jumpBtn);
			});
			expect(
				findByTestId(env.doc.body, `${NEXT_TESTIDS.floorItemPrefix}n-450`),
			).not.toBeNull();

			// 5. 卸载清理 ResizeObserver 与全局 scroll/resize 监听
			expect(env.getObserverStats().observerObserved).toBeGreaterThan(0);
			await act(async () => {
				root.unmount();
			});
			expect(env.getObserverStats().observerDisconnected).toBeGreaterThan(0);
			expect(env.winListeners.get("scroll")?.size ?? 0).toBe(0);
			expect(env.winListeners.get("resize")?.size ?? 0).toBe(0);
		} finally {
			env.restore();
		}
	});

	it("NextBranchDagDrawer 渲染 SVG DAG、切支线、懒加载 BranchComparePanel、SSE 重提取/中止与 409 冲突处理", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		vi.spyOn(api, "getTreeLazy").mockResolvedValue(SAMPLE_TREE);
		vi.spyOn(api, "getActiveReplay").mockResolvedValue(IDLE_REPLAY_STATUS);
		vi.spyOn(branchCompareApi, "compareBranches").mockResolvedValue(
			SAMPLE_COMPARE_VIEW,
		);

		const onSelectHead = vi.fn();
		const onRefreshStory = vi.fn();

		try {
			await import("../src/features/compare/BranchComparePanel");
			await act(async () => {
				root.render(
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
				await new Promise((r) => setTimeout(r, 20));
			});

			const drawer = findByTestId(env.doc.body, NEXT_TESTIDS.branchDagDrawer);
			expect(drawer).not.toBeNull();
			expect(drawer?.textContent).toContain("时空树");
			expect(
				findByTestId(env.doc.body, NEXT_TESTIDS.branchDagSvg),
			).not.toBeNull();
			expect(
				findByTestId(env.doc.body, `${NEXT_TESTIDS.branchDagNodePrefix}n-4`),
			).not.toBeNull();

			// 1. 选中 n-4 并切支线
			const node4 = findByTestId(
				env.doc.body,
				`${NEXT_TESTIDS.branchDagNodePrefix}n-4`,
			);
			await act(async () => {
				if (node4) triggerClick(node4);
			});
			const switchBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.branchDagSwitchBtn,
			);
			await act(async () => {
				if (switchBtn) triggerClick(switchBtn);
			});
			expect(onSelectHead).toHaveBeenCalledWith("n-4");
			expect(node4?.getAttribute("data-head")).toBe("true");
			expect(switchBtn?.disabled).toBe(true);

			// 2. 打开 BranchComparePanel 并排对比台账与剧情
			const compareBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.branchDagOpenCompareBtn,
			);
			await act(async () => {
				if (compareBtn) triggerClick(compareBtn);
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				await new Promise((r) => setTimeout(r, 30));
			});
			const comparePanel = findByTestId(env.doc.body, "branch-compare-panel");
			expect(comparePanel).not.toBeNull();
			expect(comparePanel?.textContent).toContain("茶馆");
			expect(comparePanel?.textContent).toContain("码头");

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

			const replayBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.branchDagReplayBtn,
			);
			await act(async () => {
				if (replayBtn) triggerClick(replayBtn);
				await new Promise((r) => setTimeout(r, 20));
			});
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
				findByTestId(env.doc.body, NEXT_TESTIDS.branchDagReplayStatus)
					?.textContent,
			).toContain("重新提取完成");
			expect(onRefreshStory).toHaveBeenCalled();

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

			await act(async () => {
				if (replayBtn) triggerClick(replayBtn);
				await new Promise((r) => setTimeout(r, 15));
			});
			const abortBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.branchDagReplayAbortBtn,
			);
			expect(abortBtn).not.toBeNull();
			await act(async () => {
				if (abortBtn) triggerClick(abortBtn);
				await new Promise((r) => setTimeout(r, 15));
			});
			expect(abortSpy).toHaveBeenCalledWith("s-1", "run-99");
			expect(
				findByTestId(env.doc.body, NEXT_TESTIDS.branchDagReplayStatus)
					?.textContent,
			).toContain("已中止重新提取");

			// 5. HTTP 409 冲突优雅提示
			streamSpy.mockImplementation(async function* () {
				yield* [];
				throw new ApiError(409, {
					code: "conflict",
					message: "当前正在生成回复，请稍后再重放后台结算",
				});
			});
			await act(async () => {
				if (replayBtn) triggerClick(replayBtn);
				await new Promise((r) => setTimeout(r, 15));
			});
			const statusEl = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.branchDagReplayStatus,
			);
			expect(statusEl?.getAttribute("role")).toBe("alert");
			expect(statusEl?.textContent).toContain("当前正在生成回复");

			await act(async () => {
				root.unmount();
			});
		} finally {
			env.restore();
		}
	});

	it("工作台「时空」签与楼层尾行动作均可直接打开时空树 / 支线对比 / 节点重提取", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		vi.spyOn(api, "getTreeLazy").mockResolvedValue(SAMPLE_TREE);
		const onOpenDag = vi.fn();
		const onOpenDagAtNode = vi.fn();

		try {
			await act(async () => {
				root.render(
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
				await new Promise((r) => setTimeout(r, 20));
			});

			const wbDagBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.workbenchTimelineOpenDagBtn,
			);
			const wbCmpBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.workbenchTimelineCompareBtn,
			);
			const wbRepBtn = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.workbenchTimelineReplayBtn,
			);
			await act(async () => {
				if (wbDagBtn) triggerClick(wbDagBtn);
				if (wbCmpBtn) triggerClick(wbCmpBtn);
				if (wbRepBtn) triggerClick(wbRepBtn);
			});
			expect(onOpenDag).toHaveBeenCalledWith("n-3", "inspect");
			expect(onOpenDag).toHaveBeenCalledWith("n-3", "compare");
			expect(onOpenDag).toHaveBeenCalledWith("n-3", "replay");

			const floorCmp = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.floorActionCompareBtn,
			);
			const floorRep = findByTestId(
				env.doc.body,
				NEXT_TESTIDS.floorActionReplayBtn,
			);
			await act(async () => {
				if (floorCmp) triggerClick(floorCmp);
				if (floorRep) triggerClick(floorRep);
			});
			expect(onOpenDagAtNode).toHaveBeenCalledWith(
				expect.objectContaining({ id: "n-2" }),
				"compare",
			);
			expect(onOpenDagAtNode).toHaveBeenCalledWith(
				expect.objectContaining({ id: "n-2" }),
				"replay",
			);

			await act(async () => {
				root.unmount();
			});
		} finally {
			env.restore();
		}
	});

	it("NextMobileFloorSheet 注册 useOverlay 并支持 data-overlay-open 与 Esc / 遮罩关闭", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);
		const sampleNode = makeNodes(1)[0];
		const onClose = vi.fn();

		try {
			await act(async () => {
				root.render(
					<OverlayStackProvider active>
						<NextMobileFloorSheet
							node={sampleNode ?? null}
							active
							onClose={onClose}
							onAction={noop}
						/>
					</OverlayStackProvider>,
				);
			});
			const sheet = findByTestId(env.doc.body, NEXT_TESTIDS.mobileFloorSheet);
			expect(sheet).not.toBeNull();
			const backdrop = sheet?.parentNode as MiniElement | null;
			expect(backdrop?.getAttribute("data-overlay-open")).toBe("1");

			await act(async () => {
				env.win.dispatchEvent({
					type: "keydown",
					key: "Escape",
					code: "Escape",
					isComposing: false,
					preventDefault: () => {},
				} as unknown as Event);
			});
			expect(onClose).toHaveBeenCalledTimes(1);

			await act(async () => {
				root.render(
					<OverlayStackProvider active>
						<NextMobileFloorSheet
							node={sampleNode ?? null}
							active={false}
							onClose={onClose}
							onAction={noop}
						/>
					</OverlayStackProvider>,
				);
			});
			await act(async () => {
				env.win.dispatchEvent({
					type: "keydown",
					key: "Escape",
					code: "Escape",
					isComposing: false,
					preventDefault: () => {},
				} as unknown as Event);
			});
			// active=false 时不注册到 OverlayStack，Escape 不再触发 onClose
			expect(onClose).toHaveBeenCalledTimes(1);

			await act(async () => {
				root.unmount();
			});
		} finally {
			env.restore();
		}
	});
});
