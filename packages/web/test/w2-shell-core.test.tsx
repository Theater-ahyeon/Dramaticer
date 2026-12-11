import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { BackgroundHealthView, StoryPathNode } from "@dramaticer/protocol";
import { Profiler, act, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveActiveUiShell } from "../src/App";
import { ApiError } from "../src/api";
import { createComposerStore } from "../src/lib/composer-store";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import { createOverlayStack } from "../src/lib/overlay-stack";
import { SHORTCUT_REGISTRY } from "../src/lib/shortcuts";
import { createStreamingStore } from "../src/lib/streaming-store";
import { ToastProvider } from "../src/lib/toast";
import { NextFloorList } from "../src/shell/NextFloorList";
import { NextPlayComposer } from "../src/shell/NextPlayComposer";
import { NextPushDirectionsTail } from "../src/shell/NextPlayOverlays";
import { NextPlayTopbar } from "../src/shell/NextPlayTopbar";
import { NextShelfView } from "../src/shell/NextShelfView";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import {
	USER_CSS_STYLE_ID,
	applyUserAppearance,
	isSafeCssMode,
} from "../src/shell/appearance";
import {
	hitTestEntityAtPoint,
	snapToSentenceRange,
} from "../src/shell/entity-hit-test";
import { NextShellProvider } from "../src/shell/next-context";
import { deriveHealthAlertText } from "../src/shell/play-controller";
import { NEXT_TESTIDS } from "../src/shell/testids";
import { MAX_UNDO_STEPS, createStoryUndoStack } from "../src/shell/undo-stack";

/** 零外部依赖最小 DOM 宿主，用于在 Vitest 中挂载真实 React 19 `createRoot` 与 `<Profiler>`。 */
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
		if (this.nodeType === 3) {
			this.textContentValue = String(value);
		} else {
			this.childNodes = [];
			if (value) {
				this.appendChild(this.ownerDocument.createTextNode(String(value)));
			}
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
	}
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === "id") this.id = "";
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
	focus(): void {
		this.ownerDocument.activeElement = this;
	}
	blur(): void {
		if (this.ownerDocument.activeElement === this) {
			this.ownerDocument.activeElement = null;
		}
	}
	getClientRects(): readonly unknown[] {
		return [];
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
	getElementById(id: string): MiniElement | null {
		const walk = (node: MiniNode): MiniElement | null => {
			if (node instanceof MiniElement && node.id === id) return node;
			for (const child of node.childNodes) {
				const found = walk(child);
				if (found) return found;
			}
			return null;
		};
		return walk(this.documentElement);
	}
	addEventListener(): void {}
	removeEventListener(): void {}
}

function installMiniDom() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLStyleElement: globalThis.HTMLStyleElement,
		Node: globalThis.Node,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const doc = new MiniDocument();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/" },
		innerWidth: 1440,
		innerHeight: 900,
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => true,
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
		HTMLStyleElement: MiniElement,
		Node: MiniNode,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		restore: () => {
			Object.assign(globalThis, prev);
		},
	};
}

const SAMPLE_NODES: readonly StoryPathNode[] = [
	{
		id: "n-1",
		storyId: "s-1",
		parentId: null,
		role: "assistant",
		raw: "沈青将青铜徽记放在茶馆柜台上，窗外雨声细密。",
		createdAt: "2026-01-01T00:00:00Z",
		images: [],
		candidateCount: 2,
		candidateIndex: 1,
	},
	{
		id: "n-2",
		storyId: "s-1",
		parentId: "n-1",
		role: "user",
		raw: "我走近柜台，查看徽记背面的刻字。",
		createdAt: "2026-01-01T00:01:00Z",
		images: [],
	},
	{
		id: "n-3",
		storyId: "s-1",
		parentId: "n-2",
		role: "assistant",
		raw: "刻字模糊却能认出「癸卯零九」。沈青抬眼看向门口。",
		createdAt: "2026-01-01T00:02:00Z",
		images: [],
	},
];

describe("W2-A 新壳核心契约与性能门禁", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("React <Profiler> 门禁：写作台连续输入 50 字对正文楼层列表与页面壳零重绘", async () => {
		const env = installMiniDom();
		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
			debounceMs: 400,
		});
		const streamingStore = createStreamingStore();
		const matcher = compileEntityMatcher([
			{ id: "e-1", name: "沈青", kind: "character" },
		]);

		let pageShellRenders = 0;
		let topbarUpdates = 0;
		let floorListUpdates = 0;
		let composerUpdates = 0;
		const noop = () => {};
		const emptyMeta = new Map();
		const dirs = [{ id: "d1", text: "继续追问徽记来历" }];

		function PlayHarness() {
			pageShellRenders += 1;
			const [focused] = useState<string | null>(null);
			return (
				<ToastProvider>
					<Profiler
						id="page-topbar"
						onRender={(_id, phase) => {
							if (phase === "update") topbarUpdates += 1;
						}}
					>
						<NextPlayTopbar
							title="测试故事"
							canonInfo={null}
							stageMode="book"
							zenMode={false}
							undoCount={0}
							alertMessage={null}
							onToggleBranch={noop}
							onSetStageMode={noop}
							onToggleZen={noop}
							onToggleTypo={noop}
							onUndo={noop}
							onToggleWorkbench={noop}
							onOpenInspector={noop}
						/>
					</Profiler>
					<Profiler
						id="floor-list"
						onRender={(_id, phase) => {
							if (phase === "update") floorListUpdates += 1;
						}}
					>
						<NextFloorList
							nodes={SAMPLE_NODES}
							floorMetaById={emptyMeta}
							entityMatcher={matcher}
							entityUnderlines={false}
							stageMode="book"
							userAvatarUrl={null}
							isMobile={false}
							focusedNodeId={focused}
							inlineEditNodeId={null}
							replaceSession={null}
							onFocusNode={noop}
							onEntityClick={noop}
							onOpenVersions={noop}
							onRerollLast={noop}
							onAddCandidate={noop}
							onStartInlineEdit={noop}
							onSaveInlineEdit={noop}
							onCancelInlineEdit={noop}
							onStartReplace={noop}
							onUpdateReplaceInstruction={noop}
							onRunReplacePreview={noop}
							onAdoptReplace={noop}
							onCancelReplace={noop}
							onLongPressAction={noop}
						/>
					</Profiler>
					<NextPushDirectionsTail
						composerStore={composerStore}
						items={dirs}
						visible
						onDirectSend={noop}
					/>
					<Profiler
						id="composer"
						onRender={(_id, phase) => {
							if (phase === "update") composerUpdates += 1;
						}}
					>
						<NextPlayComposer
							composerStore={composerStore}
							streamingStore={streamingStore}
							turnMode="fast"
							isMobile={false}
							queuedMessage={null}
							onSend={noop}
							onQueue={noop}
							onCancelQueue={noop}
							onSteer={noop}
							onStop={noop}
							onPush={noop}
							onChangeMode={noop}
							onOpenWorkbench={noop}
						/>
					</Profiler>
				</ToastProvider>
			);
		}

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(<PlayHarness />);
			});

			const initialShellRenders = pageShellRenders;
			// 连续键入 50 个中文字符
			let acc = "";
			for (let i = 1; i <= 50; i += 1) {
				acc += "墨";
				await act(async () => {
					composerStore.setText(acc);
				});
			}

			expect(composerStore.getSnapshot().text).toHaveLength(50);
			expect(composerUpdates).toBe(50);
			expect(floorListUpdates).toBe(0);
			expect(topbarUpdates).toBe(0);
			expect(pageShellRenders - initialShellRenders).toBe(0);
		} finally {
			await act(async () => {
				root.unmount();
			});
			composerStore.dispose();
			streamingStore.dispose();
			env.restore();
		}
	});

	it("U1 3+1 一级导航：仅包含书架 / 故事 / 资产库 / 设置，无创世工坊一级入口", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/?ui=next"]}>
				<NextShellRoot />
			</MemoryRouter>,
		);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.navShelf}"`);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.navStory}"`);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.navAssets}"`);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.navSettings}"`);
		expect(html).not.toContain("创世工坊");
		// D16：写法切换不得绑定任何快捷键
		expect(
			SHORTCUT_REGISTRY.some(
				(s) => s.id.includes("mode") || s.description.includes("写法"),
			),
		).toBe(false);
	});

	it("U10 生成期：fast 写法绝不提供 Steer 按钮，plan/deep 写法在有 runId 时提供 Steer", () => {
		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
		});
		const streamingStore = createStreamingStore();
		streamingStore.set({
			mode: "fast",
			said: "测试",
			pushLabel: null,
			text: "正在生成",
			blocks: null,
			stages: [],
			checks: [],
			error: null,
			runId: "run-1",
		});
		const noop = () => {};

		const fastHtml = renderToStaticMarkup(
			<ToastProvider>
				<NextPlayComposer
					composerStore={composerStore}
					streamingStore={streamingStore}
					turnMode="fast"
					isMobile={false}
					queuedMessage={null}
					onSend={noop}
					onQueue={noop}
					onCancelQueue={noop}
					onSteer={noop}
					onStop={noop}
					onPush={noop}
					onChangeMode={noop}
					onOpenWorkbench={noop}
				/>
			</ToastProvider>,
		);
		expect(fastHtml).not.toContain(
			`data-testid="${NEXT_TESTIDS.composerSteerBtn}"`,
		);

		const planHtml = renderToStaticMarkup(
			<ToastProvider>
				<NextPlayComposer
					composerStore={composerStore}
					streamingStore={streamingStore}
					turnMode="plan"
					isMobile={false}
					queuedMessage={null}
					onSend={noop}
					onQueue={noop}
					onCancelQueue={noop}
					onSteer={noop}
					onStop={noop}
					onPush={noop}
					onChangeMode={noop}
					onOpenWorkbench={noop}
				/>
			</ToastProvider>,
		);
		expect(planHtml).toContain(
			`data-testid="${NEXT_TESTIDS.composerSteerBtn}"`,
		);
		composerStore.dispose();
		streamingStore.dispose();
	});

	it("§一 Esc 永不清空写作台草稿，仅按 OverlayStack 栈顶 > 停止生成顺序处理", () => {
		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
		});
		composerStore.setText("这段草稿绝不能被 Esc 清空");
		const stack = createOverlayStack();
		let overlayClosed = false;
		let stopped = false;
		stack.push({
			id: "palette",
			close: () => {
				overlayClosed = true;
			},
		});

		expect(
			stack.handleEscape({
				onStopGeneration: () => {
					stopped = true;
					return true;
				},
			}),
		).toBe("overlay");
		expect(overlayClosed).toBe(true);
		expect(stopped).toBe(false);
		expect(composerStore.getSnapshot().text).toBe("这段草稿绝不能被 Esc 清空");

		expect(
			stack.handleEscape({
				onStopGeneration: () => {
					stopped = true;
					return true;
				},
			}),
		).toBe("stop-generation");
		expect(stopped).toBe(true);
		expect(composerStore.getSnapshot().text).toBe("这段草稿绝不能被 Esc 清空");
		composerStore.dispose();
	});

	it("U8 + X9：默认关闭实体下划线时正文零预包裹，点击时按需 caretPositionFromPoint 命中实体", () => {
		const matcher = compileEntityMatcher([
			{ id: "e-shen", name: "沈青", kind: "character", aliases: ["掌柜"] },
		]);
		const noop = () => {};
		const html = renderToStaticMarkup(
			<NextFloorList
				nodes={SAMPLE_NODES}
				floorMetaById={new Map()}
				entityMatcher={matcher}
				entityUnderlines={false}
				stageMode="book"
				userAvatarUrl={null}
				isMobile={false}
				focusedNodeId={null}
				inlineEditNodeId={null}
				replaceSession={null}
				onFocusNode={noop}
				onEntityClick={noop}
				onOpenVersions={noop}
				onRerollLast={noop}
				onAddCandidate={noop}
				onStartInlineEdit={noop}
				onSaveInlineEdit={noop}
				onCancelInlineEdit={noop}
				onStartReplace={noop}
				onUpdateReplaceInstruction={noop}
				onRunReplacePreview={noop}
				onAdoptReplace={noop}
				onCancelReplace={noop}
				onLongPressAction={noop}
			/>,
		);
		expect(html).not.toContain("next-entity-mark");

		// 模拟 caretPositionFromPoint 命中「沈青」
		const textNode = {
			nodeType: 3,
			textContent: "沈青将青铜徽记放在茶馆柜台上。",
		} as unknown as Node;
		const hit = hitTestEntityAtPoint(100, 100, matcher, {
			caretPositionFromPoint: () => ({ offsetNode: textNode, offset: 1 }),
		});
		expect(hit?.entityId).toBe("e-shen");
		expect(hit?.matchedText).toBe("沈青");

		// 点击空白或非实体位置返回 null（回退 caretRangeFromPoint 同样生效）
		const miss = hitTestEntityAtPoint(200, 100, matcher, {
			caretRangeFromPoint: () => ({
				startContainer: textNode,
				startOffset: 10,
			}),
		});
		expect(miss).toBeNull();
	});

	it("U6 顶栏单胶囊与持久健康告警条（健康隐藏、异常显示 role=alert）", () => {
		const healthy: BackgroundHealthView = {
			light: "green",
			paused: false,
			failures: 0,
			failedNodeId: null,
			failedFloorNo: null,
			kind: null,
			model: null,
			channel: null,
			error: null,
			at: null,
			pendingCount: 0,
			runningCount: 0,
			staleBranches: [],
			activeReplay: null,
			roles: [],
		};
		expect(deriveHealthAlertText(healthy)).toBeNull();
		const unhealthy: BackgroundHealthView = {
			...healthy,
			light: "red",
			failures: 2,
			error: "模型超时",
		};
		expect(deriveHealthAlertText(unhealthy)).toContain("失败 2 次");

		const noop = () => {};
		const branchHtml = renderToStaticMarkup(
			<NextPlayTopbar
				title="测试故事"
				canonInfo={null}
				stageMode="book"
				zenMode={false}
				undoCount={0}
				alertMessage={null}
				onToggleBranch={noop}
				onSetStageMode={noop}
				onToggleZen={noop}
				onToggleTypo={noop}
				onUndo={noop}
				onToggleWorkbench={noop}
				onOpenInspector={noop}
			/>,
		);
		expect(branchHtml).toContain(
			`data-testid="${NEXT_TESTIDS.branchDropdownBtn}"`,
		);
		expect(branchHtml).not.toContain(
			`data-testid="${NEXT_TESTIDS.canonTrackBadge}"`,
		);
		expect(branchHtml).not.toContain(
			`data-testid="${NEXT_TESTIDS.healthAlertBanner}"`,
		);

		const canonAlertHtml = renderToStaticMarkup(
			<NextPlayTopbar
				title="原著故事"
				canonInfo={{
					bookId: "b1",
					bookTitle: "旧书",
					eventId: 1,
					eventOrdinal: 1,
					chapterOrdinal: 1,
					title: "开篇",
					summary: "",
					upcoming: [],
					pendingAdvance: 1,
					windowMode: "summary_only",
					allowFullBookSpoilers: false,
				}}
				stageMode="book"
				zenMode={false}
				undoCount={1}
				alertMessage="后台任务最近失败 2 次"
				onToggleBranch={noop}
				onSetStageMode={noop}
				onToggleZen={noop}
				onToggleTypo={noop}
				onUndo={noop}
				onToggleWorkbench={noop}
				onOpenInspector={noop}
			/>,
		);
		expect(canonAlertHtml).toContain(
			`data-testid="${NEXT_TESTIDS.canonTrackBadge}"`,
		);
		expect(canonAlertHtml).toContain("蝴蝶轨·已改写");
		expect(canonAlertHtml).not.toContain(
			`data-testid="${NEXT_TESTIDS.branchDropdownBtn}"`,
		);
		expect(canonAlertHtml).toContain(`role="alert"`);
		expect(canonAlertHtml).toContain(
			`data-testid="${NEXT_TESTIDS.healthAlertBanner}"`,
		);
	});

	it("U12 REPLACE 句界吸附、原位删除线与新墨对比及截断续写待落定徽标", () => {
		const raw = "雨落了一夜。沈青把钥匙推过桌角！窗外传来马车声。";
		const snapped = snapToSentenceRange(raw, 8, 12);
		expect(snapped.quote).toBe("沈青把钥匙推过桌角！");

		const noop = () => {};
		const html = renderToStaticMarkup(
			<NextFloorList
				nodes={SAMPLE_NODES}
				floorMetaById={new Map()}
				entityMatcher={compileEntityMatcher([])}
				entityUnderlines={false}
				stageMode="book"
				userAvatarUrl={null}
				isMobile={false}
				focusedNodeId="n-3"
				inlineEditNodeId={null}
				replaceSession={{
					nodeId: "n-3",
					start: 0,
					end: 10,
					oldQuote: "刻字模糊却能认出",
					instruction: "更克制",
					previewNew: "铜纹斑驳，依稀辨得",
					pending: false,
					truncatedPending: true,
				}}
				onFocusNode={noop}
				onEntityClick={noop}
				onOpenVersions={noop}
				onRerollLast={noop}
				onAddCandidate={noop}
				onStartInlineEdit={noop}
				onSaveInlineEdit={noop}
				onCancelInlineEdit={noop}
				onStartReplace={noop}
				onUpdateReplaceInstruction={noop}
				onRunReplacePreview={noop}
				onAdoptReplace={noop}
				onCancelReplace={noop}
				onLongPressAction={noop}
			/>,
		);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.replaceDiffOld}"`);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.replaceDiffNew}"`);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.floorTruncatedBadge}"`);
		expect(html).toContain("本楼状态待落定");
		expect(html).toContain("去套话");
		expect(html).toContain("更克制");
		expect(html).toContain("加动作");
	});

	it("D17 15 步 CAS 撤销栈：支持树指针移动、反向 player_edit 与 409 冲突优雅失效", async () => {
		const stack = createStoryUndoStack(MAX_UNDO_STEPS);
		const applied: string[] = [];

		// 压入 17 步，只保留最新 15 步
		for (let i = 1; i <= 17; i += 1) {
			stack.push({
				kind: "tree_head",
				storyId: "s-1",
				label: `step-${i}`,
				prevHeadNodeId: `n-${i}`,
				expectedHeadRevision: i,
				apply: async (action) => {
					applied.push(`head:${action.prevHeadNodeId}`);
				},
			});
		}
		expect(stack.size("s-1")).toBe(15);

		// 压入 1 步反向 player_edit
		stack.push({
			kind: "player_edit",
			storyId: "s-1",
			label: "解锁状态",
			expectedEditRevision: 9,
			apply: async (action) => {
				applied.push(`edit:${action.expectedEditRevision}`);
			},
		});
		expect(stack.size("s-1")).toBe(15);

		const r1 = await stack.undo("s-1");
		expect(r1.ok).toBe(true);
		expect(applied[0]).toBe("edit:9");

		const r2 = await stack.undo("s-1");
		expect(r2.ok).toBe(true);
		expect(applied[1]).toBe("head:n-17");

		// 遇到 409 CAS 冲突时清空该故事剩余过期栈并给出分支树提示
		stack.push({
			kind: "tree_head",
			storyId: "s-1",
			label: "conflict-step",
			prevHeadNodeId: "n-old",
			expectedHeadRevision: 1,
			apply: async () => {
				throw new ApiError(409, {
					code: "conflict",
					message: "修订号冲突",
					details: { code: "CAS_CONFLICT" },
				});
			},
		});
		const conflict = await stack.undo("s-1");
		expect(conflict.ok).toBe(false);
		if (!conflict.ok) {
			expect(conflict.reason).toBe("conflict");
			expect(conflict.message).toContain("分支树");
		}
		expect(stack.size("s-1")).toBe(0);
	});

	it("双轨外观与 ?safe_css=1 逃生舱：正常注入 #dramaticer-user-css，safe_css=1 立即绕过并移除", () => {
		const env = installMiniDom();
		try {
			expect(isSafeCssMode("?ui=next&safe_css=1")).toBe(true);
			expect(isSafeCssMode("?ui=next")).toBe(false);

			applyUserAppearance(
				{
					avatarDataUrl: null,
					wallpaperDataUrl: null,
					customFontDataUrl: null,
					customFontName: null,
					customCss: ".next-shell { letter-spacing: 0.02em; }",
				},
				"?ui=next",
			);
			const injected = env.doc.getElementById(USER_CSS_STYLE_ID);
			expect(injected).not.toBeNull();
			expect(injected?.textContent).toContain("letter-spacing");

			applyUserAppearance(
				{
					avatarDataUrl: null,
					wallpaperDataUrl: null,
					customFontDataUrl: null,
					customFontName: null,
					customCss: ".next-shell { letter-spacing: 0.02em; }",
				},
				"?ui=next&safe_css=1",
			);
			expect(env.doc.getElementById(USER_CSS_STYLE_ID)).toBeNull();
		} finally {
			env.restore();
		}
	});

	it("R4 首 3 分钟开局流：第 0 楼本地预览立即渲染且零 LLM / turns 网络调用", () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const html = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/?ui=next"]}>
				<ToastProvider>
					<NextShellProvider active={false} search="?ui=next">
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(html).toContain(
			`data-testid="${NEXT_TESTIDS.onboardingPreviewCard}"`,
		);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.onboardingFloorZero}"`);
		expect(html).toContain("第 0 楼");
		expect(html).toContain("零模型调用");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("D1/D5 门禁：shell.css 零 #hex、零 backdrop-filter、含 content-visibility 且 ≤ 6 KB gz；?ui=next 切壳准确", () => {
		const css = readFileSync(
			new URL("../src/shell/shell.css", import.meta.url),
			"utf8",
		);
		expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(css).not.toMatch(/backdrop-filter/);
		expect(css).toContain("content-visibility: auto");
		expect(css).toContain("contain-intrinsic-size: auto 180px");
		const gzKb = gzipSync(css, { level: 9 }).length / 1024;
		expect(gzKb).toBeLessThanOrEqual(6);

		expect(resolveActiveUiShell("")).toBe("next");
		expect(resolveActiveUiShell("?ui=next")).toBe("next");
		expect(resolveActiveUiShell("?ui=v4")).toBe("next");
	});
});
