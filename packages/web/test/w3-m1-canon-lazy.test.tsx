import { readFileSync } from "node:fs";
import type {
	CanonBookDetailView,
	CanonBookView,
	CanonChapterRecord,
	CanonCompiledView,
	CanonDirectionView,
	GlobalPluginsView,
	ImportCanonBookResult,
	StartCanonStoryResult,
	StoryBootstrapView,
	StoryCanonPageView,
	StoryCanonView,
	StoryView,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import {
	loadLocalCanonCursor,
	saveLocalCanonCursor,
} from "../src/features/canon/canon-cursor-state";
import { createComposerStore } from "../src/lib/composer-store";
import { loadOnDemandModuleSwitch } from "../src/lib/on-demand-modules";
import { createStreamingStore } from "../src/lib/streaming-store";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayComposer } from "../src/shell/NextPlayComposer";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextShelfView } from "../src/shell/NextShelfView";
import { NextShellProvider } from "../src/shell/next-context";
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
	files: File[] | null = null;
	listeners = new Map<string, Set<EventListener>>();

	get options(): MiniElement[] {
		return this.childNodes.filter(
			(c): c is MiniElement =>
				c instanceof MiniElement && c.tagName === "OPTION",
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
		if (name === "value") this.value = str;
		if (name === "disabled") this.disabled = true;
	}
	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}
	removeAttribute(name: string): void {
		this.attributes.delete(name);
		if (name === "id") this.id = "";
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
	focus(): void {
		this.ownerDocument.activeElement = this;
	}
	blur(): void {
		if (this.ownerDocument.activeElement === this) {
			this.ownerDocument.activeElement = null;
		}
	}
	getClientRects(): readonly unknown[] {
		return [{ left: 0, top: 0, width: 100, height: 24 }];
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

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (key: string) => map.get(key) ?? null,
		key: (idx: number) => [...map.keys()][idx] ?? null,
		removeItem: (key: string) => {
			map.delete(key);
		},
		setItem: (key: string, val: string) => {
			map.set(key, String(val));
		},
	};
}

function installMiniDom() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: globalThis.HTMLIFrameElement,
		HTMLStyleElement: globalThis.HTMLStyleElement,
		Node: globalThis.Node,
		localStorage: globalThis.localStorage,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const storage = createMemoryStorage();
	const doc = new MiniDocument();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/" },
		innerWidth: 1440,
		innerHeight: 900,
		visualViewport: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => true,
		navigator: { userAgent: "vitest" },
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		Node: MiniNode,
		localStorage: storage,
	};
	doc.defaultView = win;
	Object.assign(globalThis, {
		window: win,
		document: doc,
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		HTMLStyleElement: MiniElement,
		Node: MiniNode,
		localStorage: storage,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		storage,
		restore: () => {
			Object.assign(globalThis, prev);
		},
	};
}

function byTestId(root: MiniNode, testId: string): MiniElement {
	const walk = (node: MiniNode): MiniElement | null => {
		if (
			node instanceof MiniElement &&
			node.getAttribute("data-testid") === testId
		) {
			return node;
		}
		for (const child of node.childNodes) {
			const hit = walk(child);
			if (hit) return hit;
		}
		return null;
	};
	const found = walk(root);
	if (!found) throw new Error(`找不到元素 data-testid="${testId}"`);
	return found;
}

function queryTestId(root: MiniNode, testId: string): MiniElement | null {
	try {
		return byTestId(root, testId);
	} catch {
		return null;
	}
}

function reactProps(el: MiniElement): Record<string, unknown> {
	for (const key of Object.keys(el)) {
		if (key.startsWith("__reactProps$")) {
			return (
				(el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}
			);
		}
	}
	return {};
}

async function flushMicrotasks(rounds = 6) {
	for (let i = 0; i < rounds; i += 1) {
		await Promise.resolve();
	}
}

async function waitForTestId(
	root: MiniNode,
	testId: string,
): Promise<MiniElement> {
	for (let i = 0; i < 30; i += 1) {
		const hit = queryTestId(root, testId);
		if (hit) return hit;
		await act(async () => {
			await vi.dynamicImportSettled();
			await flushMicrotasks(8);
		});
	}
	return byTestId(root, testId);
}

async function clickEl(el: MiniElement): Promise<void> {
	await act(async () => {
		const onClick = reactProps(el).onClick as
			| ((e: unknown) => void)
			| undefined;
		onClick?.({
			target: el,
			currentTarget: el,
			preventDefault: () => {},
			stopPropagation: () => {},
		});
		await flushMicrotasks();
	});
}

async function changeEl(el: MiniElement, value: string): Promise<void> {
	await act(async () => {
		el.value = value;
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		onChange?.({ target: el, currentTarget: el });
		await flushMicrotasks();
	});
}

async function changeFileInput(el: MiniElement, file: File): Promise<void> {
	await act(async () => {
		el.files = [file];
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		onChange?.({ target: el, currentTarget: el });
		await flushMicrotasks();
	});
}

function makeFakeFile(name: string, bytes: Uint8Array, type = ""): File {
	return {
		name,
		type,
		size: bytes.byteLength,
		arrayBuffer: async () =>
			bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as File;
}

const SAMPLE_BOOK: CanonBookView = {
	id: "book-1",
	title: "雾港旧闻",
	filename: "fog-harbor.epub",
	encoding: "utf-8",
	charCount: 4200,
	chapterCount: 3,
	status: "ready",
	hasText: true,
	createdAt: "2026-01-01T00:00:00Z",
};

const SAMPLE_CHAPTERS: readonly CanonChapterRecord[] = [
	{
		id: "ch-1",
		bookId: "book-1",
		ordinal: 1,
		volumeTitle: "第一卷 潮起",
		title: "灯塔守夜",
		kind: "chapter",
		paragraphCount: 3,
		charCount: 300,
		paragraphs: [
			"夜潮拍打防波堤。",
			"铜铃响了三声，值夜人推门而出。",
			"雾中驶来一艘未点灯的黑船。",
		],
		createdAt: "2026-01-01T00:00:00Z",
	},
	{
		id: "ch-2",
		bookId: "book-1",
		ordinal: 2,
		volumeTitle: "第一卷 潮起",
		title: "旧账入港",
		kind: "chapter",
		paragraphCount: 2,
		charCount: 220,
		paragraphs: ["码头账房的煤油灯彻夜未熄。", "船长把半枚青铜徽记留在柜台。"],
		createdAt: "2026-01-01T00:00:00Z",
	},
	{
		id: "ch-3",
		bookId: "book-1",
		ordinal: 3,
		volumeTitle: "第二卷 暗门",
		title: "钟楼密信",
		kind: "chapter",
		paragraphCount: 2,
		charCount: 200,
		paragraphs: ["钟楼齿轮停在十一点。", "抽屉夹层藏着一封火漆信。"],
		createdAt: "2026-01-01T00:00:00Z",
	},
];

const SAMPLE_BOOK_DETAIL: CanonBookDetailView = {
	book: SAMPLE_BOOK,
	chapters: SAMPLE_CHAPTERS.map(({ paragraphs: _p, ...summary }) => summary),
};

function makeBootstrap(canon: CanonDirectionView | null): StoryBootstrapView {
	return {
		story: {
			id: "s-canon-1",
			title: "雾港同人线",
			createdAt: "2026-01-01T00:00:00Z",
			headNodeId: "n-1",
			cardId: null,
		},
		settings: {
			storyId: "s-canon-1",
			turnMode: "fast",
			persona: "旅人",
		} as unknown as StoryBootstrapView["settings"],
		path: {
			storyId: "s-canon-1",
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId: "s-canon-1",
					parentId: null,
					role: "assistant",
					raw: "雾气漫过石阶。",
					createdAt: "2026-01-01T00:00:00Z",
					images: [],
				},
			],
		},
		floors: { floors: [] },
		direction: {
			wants: [],
			opens: [],
			pushDirections: [],
			canon,
		} as unknown as StoryBootstrapView["direction"],
		dock: { present: [] } as unknown as StoryBootstrapView["dock"],
		backgroundHealth: {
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
		},
		plugins: {
			storyId: "s-canon-1",
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: [],
			options: {},
			loreMigration: {
				totalCount: 0,
				migratedCount: 0,
				pendingCount: 0,
				migratedAt: null,
			},
		},
		activeTurn: { active: false, status: "idle", runId: null, mode: null },
		entities: [],
	} as unknown as StoryBootstrapView;
}

describe("W3-M1 按需原著同人引擎（零首屏开销、懒加载、切入开局与游标偏离条）", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("默认关闭 native.canon 时：书架与写作台不挂载原著组件、零杂项 UI、零 canon HTTP 请求", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "listStories").mockResolvedValue([]);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "compat.st-importer": true },
		} as unknown as GlobalPluginsView);
		const listCanonSpy = vi.spyOn(api, "listCanonBooks");
		const getStoryCanonSpy = vi.spyOn(api, "getStoryCanon");
		const getStoryCanonPageSpy = vi.spyOn(api, "getStoryCanonPage");
		const getCanonBookSpy = vi.spyOn(api, "getCanonBook");

		const composerStore = createComposerStore({
			initialStoryId: "s-normal",
			storage: null,
		});
		const streamingStore = createStreamingStore();

		const shelfContainer = env.doc.createElement("div");
		const playContainer = env.doc.createElement("div");
		env.doc.body.appendChild(shelfContainer);
		env.doc.body.appendChild(playContainer);
		const shelfRoot = createRoot(shelfContainer as unknown as Element);
		const playRoot = createRoot(playContainer as unknown as Element);

		try {
			await act(async () => {
				shelfRoot.render(
					<MemoryRouter initialEntries={["/"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextShelfView />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks();
			});

			expect(
				queryTestId(shelfContainer, NEXT_TESTIDS.shelfTabCanon),
			).toBeNull();
			expect(queryTestId(shelfContainer, "canon-shelf-panel")).toBeNull();
			expect(listCanonSpy).not.toHaveBeenCalled();

			const noop = () => {};
			await act(async () => {
				playRoot.render(
					<ToastProvider>
						<NextPlayComposer
							storyId="s-normal"
							canonEnabled={false}
							canonInfo={null}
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
				await flushMicrotasks();
			});

			expect(queryTestId(playContainer, "canon-cursor-bar")).toBeNull();
			expect(getStoryCanonSpy).not.toHaveBeenCalled();
			expect(getStoryCanonPageSpy).not.toHaveBeenCalled();
			expect(getCanonBookSpy).not.toHaveBeenCalled();
		} finally {
			await act(async () => {
				shelfRoot.unmount();
				playRoot.unmount();
			});
			composerStore.dispose();
			streamingStore.dispose();
			env.restore();
		}
	});

	it("设置页「按需故事模块」可开关原著同人引擎，且 Play 视图禁用开关时零 canon 请求与零杂项", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 2048,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "compat.st-importer": true },
		} as unknown as GlobalPluginsView);
		const updateGlobalSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.canon": true },
			} as unknown as GlobalPluginsView);
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(
			makeBootstrap({
				bookId: "book-1",
				bookTitle: "雾港旧闻",
				eventId: 10,
				eventOrdinal: 1,
				chapterOrdinal: 1,
				title: "灯塔守夜",
				summary: "雾夜巡视",
				upcoming: [],
				pendingAdvance: 0,
				windowMode: "summary_only",
				allowFullBookSpoilers: false,
			}),
		);
		const getStoryCanonSpy = vi.spyOn(api, "getStoryCanon");

		const settingsContainer = env.doc.createElement("div");
		const playContainer = env.doc.createElement("div");
		env.doc.body.appendChild(settingsContainer);
		env.doc.body.appendChild(playContainer);
		const settingsRoot = createRoot(settingsContainer as unknown as Element);
		const playRoot = createRoot(playContainer as unknown as Element);

		try {
			await act(async () => {
				settingsRoot.render(
					<MemoryRouter initialEntries={["/settings"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextSettingsView />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks();
			});

			expect(
				queryTestId(settingsContainer, NEXT_TESTIDS.settingsGroupModules),
			).not.toBeNull();
			const canonToggle = byTestId(
				settingsContainer,
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.canon`,
			);
			expect(canonToggle.getAttribute("aria-checked")).toBe("false");
			expect(canonToggle.textContent).toBe("已关闭");

			await clickEl(canonToggle);
			expect(canonToggle.getAttribute("aria-checked")).toBe("true");
			expect(canonToggle.textContent).toBe("已开启");
			expect(loadOnDemandModuleSwitch("native.canon", false, env.storage)).toBe(
				true,
			);
			expect(updateGlobalSpy).toHaveBeenCalledWith({
				switches: { "native.canon": true },
			});

			// 即使服务端带回了 canon direction，若 capabilities=[] 显式禁用则不挂载游标条且零请求
			await act(async () => {
				playRoot.render(
					<MemoryRouter initialEntries={["/stories/s-canon-1/play"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextPlayView storyId="s-canon-1" active capabilities={[]} />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks();
			});

			expect(
				queryTestId(playContainer, NEXT_TESTIDS.canonTrackBadge),
			).toBeNull();
			expect(queryTestId(playContainer, "canon-cursor-bar")).toBeNull();
			expect(getStoryCanonSpy).not.toHaveBeenCalled();
		} finally {
			await act(async () => {
				settingsRoot.unmount();
				playRoot.unmount();
			});
			env.restore();
		}
	});

	it("开启 native.canon 后：CanonShelfPanel 懒加载导入 EPUB/TXT、预览分卷章节并从章节切入开局", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "listStories").mockResolvedValue([]);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [{ id: "native.canon", enabled: true }],
			switches: { "native.canon": true },
		} as unknown as GlobalPluginsView);

		const booksState: CanonBookView[] = [];
		vi.spyOn(api, "listCanonBooks").mockImplementation(async () => [
			...booksState,
		]);
		const importSpy = vi
			.spyOn(api, "importCanonBook")
			.mockImplementation(async () => {
				booksState.push(SAMPLE_BOOK);
				return {
					book: SAMPLE_BOOK,
					chapters: SAMPLE_BOOK_DETAIL.chapters,
				} satisfies ImportCanonBookResult;
			});
		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getCanonChapter").mockImplementation(
			async (_bookId, chapterId) =>
				SAMPLE_CHAPTERS.find((c) => c.id === chapterId) ?? SAMPLE_CHAPTERS[0],
		);
		const createStorySpy = vi
			.spyOn(api, "createStory")
			.mockImplementation(async (req) => ({
				id: "s-cutin-1",
				title: req.title,
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-cutin-0",
			}));

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<MemoryRouter initialEntries={["/"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextShelfView />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks();
			});

			const canonTab = byTestId(container, NEXT_TESTIDS.shelfTabCanon);
			await clickEl(canonTab);
			const panel = await waitForTestId(container, "canon-shelf-panel");
			expect(panel).toBeTruthy();

			const fileInput = byTestId(container, "canon-import-input");
			await changeFileInput(
				fileInput,
				makeFakeFile("fog-harbor.epub", new Uint8Array([80, 75, 3, 4])),
			);
			expect(importSpy).toHaveBeenCalledTimes(1);
			expect(byTestId(container, "canon-chapters-list").textContent).toContain(
				"第一卷 潮起",
			);

			await clickEl(byTestId(container, "canon-chapter-item-2"));
			expect(
				byTestId(container, "canon-chapter-preview").textContent,
			).toContain("码头账房的煤油灯彻夜未熄");

			await clickEl(byTestId(container, "canon-start-from-chapter-btn"));
			expect(createStorySpy).toHaveBeenCalledWith({
				title: "雾港旧闻 · 旧账入港",
				openingText: expect.stringContaining("第 2 章「旧账入港」"),
			});

			const savedCursor = loadLocalCanonCursor("s-cutin-1", env.storage);
			expect(savedCursor?.bookId).toBe("book-1");
			expect(savedCursor?.chapterOrdinal).toBe(2);
			expect(savedCursor?.startChapterOrdinal).toBe(2);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("CanonShelfPanel 在已汇编原著下走 startCanonStory 绑定开局事件", async () => {
		const env = installMiniDom();
		const compiledBook: CanonBookView = {
			...SAMPLE_BOOK,
			status: "extracted",
		};
		vi.spyOn(api, "listCanonBooks").mockResolvedValue([compiledBook]);
		vi.spyOn(api, "getCanonBook").mockResolvedValue({
			book: compiledBook,
			chapters: SAMPLE_BOOK_DETAIL.chapters,
		});
		vi.spyOn(api, "getCanonChapter").mockResolvedValue(SAMPLE_CHAPTERS[1]);
		vi.spyOn(api, "getCanonCompiled").mockResolvedValue({
			compilation: {
				bookId: "book-1",
				status: "done",
				model: "m1",
				llmCalls: 1,
				llmTokens: 100,
				lastError: null,
				startedAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			},
			entities: [],
			events: [
				{
					id: 202,
					bookId: "book-1",
					chapterId: "ch-2",
					chapterOrdinal: 2,
					seq: 1,
					title: "船长留徽",
					summary: "船长把半枚青铜徽记留在柜台。",
					digest: "留徽",
					participants: ["船长"],
					location: "码头账房",
					timeText: null,
					paragraphStart: 1,
					paragraphEnd: 2,
					isInterlude: false,
					timelineOrder: 2,
					isTurningPoint: true,
					createdAt: "2026-01-01T00:00:00Z",
				},
			],
			voices: [],
			facts: [],
			pages: null,
			worldIndex: null,
		} as unknown as CanonCompiledView);

		const startCanonSpy = vi.spyOn(api, "startCanonStory").mockResolvedValue({
			story: {
				id: "s-compiled-1",
				title: "雾港旧闻 · 旧账入港",
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-0",
			} as StoryView,
		} as unknown as StartCanonStoryResult);
		const openedIds: string[] = [];

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			const { CanonShelfPanel } = await import(
				"../src/features/canon/CanonShelfPanel"
			);
			await act(async () => {
				root.render(
					<ToastProvider>
						<CanonShelfPanel onOpenStory={(id) => openedIds.push(id)} />
					</ToastProvider>,
				);
				await flushMicrotasks(10);
			});

			await clickEl(byTestId(container, "canon-chapter-item-2"));
			await clickEl(byTestId(container, "canon-start-from-chapter-btn"));

			expect(startCanonSpy).toHaveBeenCalledWith({
				title: "雾港旧闻 · 旧账入港",
				bookId: "book-1",
				startEventId: 202,
				identityKind: "custom",
				playerName: "旅人",
			});
			expect(openedIds).toEqual(["s-compiled-1"]);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("CanonCursorBar 展示原著游标、支持上下章/跳章、防剧透开关与蝴蝶效应偏离度计算", async () => {
		const env = installMiniDom();
		saveLocalCanonCursor(
			"s-cutin-2",
			{
				storyId: "s-cutin-2",
				bookId: "book-1",
				bookTitle: "雾港旧闻",
				chapterId: "ch-1",
				chapterOrdinal: 1,
				chapterTitle: "灯塔守夜",
				totalChapters: 3,
				startChapterOrdinal: 1,
				paragraphStart: 1,
				paragraphEnd: 3,
				totalParagraphs: 3,
				allowFullBookSpoilers: false,
				manualJumpCount: 0,
			},
			env.storage,
		);

		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getCanonChapter").mockImplementation(
			async (_bookId, chapterId) =>
				SAMPLE_CHAPTERS.find((c) => c.id === chapterId) ?? SAMPLE_CHAPTERS[0],
		);

		const composerStore = createComposerStore({
			initialStoryId: "s-cutin-2",
			storage: null,
		});
		const streamingStore = createStreamingStore();

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			const noop = () => {};
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextPlayComposer
							storyId="s-cutin-2"
							canonEnabled
							canonInfo={null}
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
				await flushMicrotasks(10);
			});

			const bar = await waitForTestId(container, "canon-cursor-bar");
			expect(bar).toBeTruthy();
			expect(byTestId(container, "canon-cursor-window").textContent).toContain(
				"第 1/3 章 · 第 1–3 段",
			);
			expect(
				byTestId(container, "canon-butterfly-deviation").getAttribute(
					"data-deviation",
				),
			).toBe("0");

			// 下一章 -> 游标前进到第 2 章，偏离度上升至 12%
			await clickEl(byTestId(container, "canon-cursor-next-btn"));
			expect(byTestId(container, "canon-cursor-window").textContent).toContain(
				"第 2/3 章",
			);
			expect(
				Number(
					byTestId(container, "canon-butterfly-deviation").getAttribute(
						"data-deviation",
					),
				),
			).toBeGreaterThan(0);

			// 跳章到第 3 章，偏离度进一步提升
			await changeEl(byTestId(container, "canon-cursor-jump-select"), "3");
			await clickEl(byTestId(container, "canon-cursor-jump-btn"));
			expect(byTestId(container, "canon-cursor-window").textContent).toContain(
				"第 3/3 章",
			);
			expect(
				Number(
					byTestId(container, "canon-butterfly-deviation").getAttribute(
						"data-deviation",
					),
				),
			).toBeGreaterThanOrEqual(32);

			// 防剧透切换
			const spoilerBtn = byTestId(container, "canon-anti-spoiler-toggle");
			expect(spoilerBtn.getAttribute("aria-pressed")).toBe("true");
			await clickEl(spoilerBtn);
			expect(spoilerBtn.getAttribute("aria-pressed")).toBe("false");
			expect(spoilerBtn.textContent).toBe("防剧透：关闭");
		} finally {
			await act(async () => {
				root.unmount();
			});
			composerStore.dispose();
			streamingStore.dispose();
			env.restore();
		}
	});

	it("CanonCursorBar 绑定服务端原著时调用 startCanonFromHere 与 updateStoryCanonSettings", async () => {
		const env = installMiniDom();
		const serverDirectionCanon: CanonDirectionView = {
			bookId: "book-1",
			bookTitle: "雾港旧闻",
			eventId: 101,
			eventOrdinal: 1,
			chapterOrdinal: 1,
			title: "灯塔守夜",
			summary: "夜潮初起",
			upcoming: [],
			pendingAdvance: 1,
			windowMode: "summary_voice",
			allowFullBookSpoilers: false,
		};
		const baseCursor = {
			storyId: "s-srv-1",
			nodeId: "n-1",
			eventId: 101,
			eventOrdinal: 1,
			chapterOrdinal: 1,
			fromHere: false,
			createdAt: "2026-01-01T00:00:00Z",
		};
		const baseBound: NonNullable<StoryCanonView["bound"]> = {
			storyId: "s-srv-1",
			bookId: "book-1",
			bookTitle: "雾港旧闻",
			startEventId: 101,
			startEventTitle: "灯塔守夜",
			startChapterOrdinal: 1,
			identityKind: "custom",
			playerEntityName: "旅人",
			playerPage: null,
			allowFullBookSpoilers: false,
			windowMode: "summary_voice",
			pendingAdvance: 1,
			createdAt: "2026-01-01T00:00:00Z",
			cursor: baseCursor,
			currentEvent: null,
			timeline: [
				{
					id: 101,
					title: "灯塔守夜",
					summary: "夜潮初起",
					eventOrdinal: 1,
					chapterOrdinal: 1,
					isTurningPoint: false,
				},
				{
					id: 102,
					title: "船长留徽",
					summary: "青铜徽记",
					eventOrdinal: 2,
					chapterOrdinal: 2,
					isTurningPoint: true,
				},
			],
		};

		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getStoryCanon").mockResolvedValue({ bound: baseBound });
		vi.spyOn(api, "getStoryCanonPage").mockResolvedValue({
			bound: {
				storyId: "s-srv-1",
				bookId: "book-1",
				bookTitle: "雾港旧闻",
				chapterCount: 3,
				hasText: true,
				identityKind: "custom",
				playerEntityName: "旅人",
				allowFullBookSpoilers: false,
				windowMode: "summary_voice",
				pendingAdvance: 1,
				cursor: baseBound.cursor,
				currentEventId: 101,
				events: [],
			},
		} as unknown as StoryCanonPageView);
		const jumpSpy = vi.spyOn(api, "startCanonFromHere").mockResolvedValue({
			cursor: { ...baseCursor, eventId: 102, chapterOrdinal: 2 },
			canon: {
				bound: {
					...baseBound,
					cursor: { ...baseCursor, eventId: 102, chapterOrdinal: 2 },
				},
			},
		});
		const settingsSpy = vi
			.spyOn(api, "updateStoryCanonSettings")
			.mockResolvedValue({
				bound: { ...baseBound, allowFullBookSpoilers: true },
			});

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			const { CanonCursorBar } = await import(
				"../src/features/canon/CanonCursorBar"
			);
			await act(async () => {
				root.render(
					<ToastProvider>
						<CanonCursorBar
							storyId="s-srv-1"
							headNodeId="n-1"
							canonInfo={serverDirectionCanon}
							active
						/>
					</ToastProvider>,
				);
				await flushMicrotasks(10);
			});

			await clickEl(byTestId(container, "canon-cursor-next-btn"));
			expect(jumpSpy).toHaveBeenCalledWith("s-srv-1", {
				eventId: 102,
				nodeId: "n-1",
			});

			await clickEl(byTestId(container, "canon-anti-spoiler-toggle"));
			expect(settingsSpy).toHaveBeenCalledWith("s-srv-1", {
				allowFullBookSpoilers: true,
			});
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("D2 分层与懒加载契约：features/canon 零 shell 导入，canon.css 零硬编码色值，shell 仅 lazy 引入", () => {
		for (const rel of [
			"../src/features/canon/CanonShelfPanel.tsx",
			"../src/features/canon/CanonChapterPreview.tsx",
			"../src/features/canon/CanonCursorBar.tsx",
			"../src/features/canon/useCanonCursor.ts",
			"../src/features/canon/canon-cursor-state.ts",
		]) {
			const src = readFileSync(new URL(rel, import.meta.url), "utf8");
			expect(src, rel).not.toMatch(/from\s+["'][^"']*shell\//);
		}
		const shelfSrc = readFileSync(
			new URL("../src/shell/NextShelfView.tsx", import.meta.url),
			"utf8",
		);
		expect(shelfSrc).toContain("lazy(");
		expect(shelfSrc).toContain("CanonShelfPanel");
		expect(shelfSrc).not.toMatch(
			/import\s*\{[^}]*CanonShelfPanel[^}]*\}\s*from/,
		);

		const composerSrc = readFileSync(
			new URL("../src/shell/NextPlayComposer.tsx", import.meta.url),
			"utf8",
		);
		expect(composerSrc).toContain("lazy(");
		expect(composerSrc).toContain("CanonCursorBar");
		expect(composerSrc).not.toMatch(
			/import\s*\{[^}]*CanonCursorBar[^}]*\}\s*from/,
		);

		const css = readFileSync(
			new URL("../src/features/canon/canon.css", import.meta.url),
			"utf8",
		);
		expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(css).not.toMatch(/backdrop-filter/);
	});
});
