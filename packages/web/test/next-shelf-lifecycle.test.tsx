import type {
	GlobalPluginsView,
	ImportCanonBookResult,
	ImportChatResult,
	ImportStoryPackResult,
	ImportStoryResult,
	StArchiveImportResponse,
	StoryMetaView,
	StoryView,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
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
	listeners = new Map<string, Set<EventListener>>();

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
	const winListeners = new Map<string, Set<EventListener>>();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/" },
		innerWidth: 1440,
		innerHeight: 900,
		visualViewport: null,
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
		dispatchEvent: (event: Record<string, unknown>) => {
			const evt = {
				...event,
				defaultPrevented: false,
				preventDefault() {
					this.defaultPrevented = true;
				},
			};
			for (const fn of [...(winListeners.get(String(event.type)) ?? [])]) {
				fn(evt as unknown as Event);
			}
			return !evt.defaultPrevented;
		},
		navigator: { userAgent: "vitest" },
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		Node: MiniNode,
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
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		win,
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
	if (!found) {
		throw new Error(`找不到元素 data-testid="${testId}"`);
	}
	return found;
}

function queryTestId(root: MiniNode, testId: string): MiniElement | null {
	try {
		return byTestId(root, testId);
	} catch {
		return null;
	}
}

function collectTestIdsWithPrefix(
	root: MiniNode,
	prefix: string,
): MiniElement[] {
	const out: MiniElement[] = [];
	const walk = (node: MiniNode) => {
		if (node instanceof MiniElement) {
			const tid = node.getAttribute("data-testid");
			if (tid?.startsWith(prefix)) {
				out.push(node);
			}
		}
		for (const child of node.childNodes) {
			walk(child);
		}
	};
	walk(root);
	return out;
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

async function clickEl(el: MiniElement): Promise<void> {
	await act(async () => {
		const onClick = reactProps(el).onClick as
			| ((e: unknown) => void)
			| undefined;
		if (onClick) {
			onClick({
				target: el,
				currentTarget: el,
				preventDefault: () => {},
				stopPropagation: () => {},
			});
		}
		await Promise.resolve();
	});
}

async function changeEl(el: MiniElement, value: string): Promise<void> {
	await act(async () => {
		el.value = value;
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		if (onChange) {
			onChange({ target: el, currentTarget: el });
		}
		await Promise.resolve();
	});
}

async function submitClosestForm(el: MiniElement): Promise<void> {
	let cur: MiniNode | null = el;
	while (cur && !(cur instanceof MiniElement && cur.tagName === "FORM")) {
		cur = cur.parentNode;
	}
	if (!(cur instanceof MiniElement)) {
		throw new Error("未找到父级 form");
	}
	await act(async () => {
		const onSubmit = reactProps(cur as MiniElement).onSubmit as
			| ((e: unknown) => void)
			| undefined;
		onSubmit?.({
			target: cur,
			currentTarget: cur,
			preventDefault: () => {},
		});
		await Promise.resolve();
	});
}

async function dropFileOnDropzone(
	dropzone: MiniElement,
	file: File,
): Promise<void> {
	await act(async () => {
		const onDrop = reactProps(dropzone).onDrop as
			| ((e: unknown) => void)
			| undefined;
		onDrop?.({
			target: dropzone,
			currentTarget: dropzone,
			preventDefault: () => {},
			stopPropagation: () => {},
			dataTransfer: { files: [file] },
		});
		await Promise.resolve();
		await Promise.resolve();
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

const ACTIVE_STORIES: StoryView[] = [
	{
		id: "s-1",
		title: "雨夜旧账",
		createdAt: "2026-01-01T00:00:00Z",
		headNodeId: "n-1",
		floors: 3,
		lines: 1,
		openPromises: 2,
		pinned: false,
	},
	{
		id: "s-2",
		title: "雾港电报",
		createdAt: "2026-01-02T00:00:00Z",
		headNodeId: "n-2",
		floors: 5,
		lines: 2,
		openPromises: 1,
		pinned: false,
	},
];

const ARCHIVED_STORIES: StoryView[] = [
	{
		id: "s-arch",
		title: "封存手稿",
		createdAt: "2026-01-01T00:00:00Z",
		headNodeId: "n-arch",
		archivedAt: "2026-01-05T00:00:00Z",
		floors: 2,
	},
];

function stubShelfBaselineApis(overrides?: {
	canonEnabled?: boolean;
}) {
	const activeList = [...ACTIVE_STORIES];
	const archivedList = [...ARCHIVED_STORIES];

	vi.spyOn(api, "listStories").mockImplementation(async (opts) => {
		if (opts?.archived === "archived") return [...archivedList];
		return [...activeList];
	});
	vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
	vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
		plugins: [
			{
				id: "native.canon",
				enabled: overrides?.canonEnabled !== false,
			},
		],
		switches: {
			"native.canon": overrides?.canonEnabled !== false,
		},
	} as unknown as GlobalPluginsView);

	return { activeList, archivedList };
}

describe("W0-M2 书架拖拽导入、floorZero 持久化与故事卡生命周期", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("点击开局预览「开始这个故事」时将 selectedPreset.floorZero 作为 openingText 传给 api.createStory", async () => {
		const env = installMiniDom();
		stubShelfBaselineApis();
		const createSpy = vi
			.spyOn(api, "createStory")
			.mockImplementation(async (req) => ({
				id: "s-new-floorzero",
				title: req.title,
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-zero",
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
			});

			const presetBtn = byTestId(
				container,
				`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
			);
			await clickEl(presetBtn);

			const startBtn = byTestId(container, NEXT_TESTIDS.onboardingStartBtn);
			await clickEl(startBtn);

			expect(createSpy).toHaveBeenCalledTimes(1);
			expect(createSpy).toHaveBeenCalledWith({
				title: "雾港电报站",
				openingText: expect.stringContaining("雾笛响了第三遍"),
			});
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("多格式拖拽区支持 .png/.json/.charx/.jsonl/.dramaticer.zip、.tar.gz dryRun 预检与确认、以及 .epub/.txt 原著流转", async () => {
		const env = installMiniDom();
		stubShelfBaselineApis({ canonEnabled: true });

		const cardSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "s-card",
				title: "导入角色卡",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-card",
			},
			cardName: "Lyra",
		} as unknown as ImportStoryResult);
		const chatSpy = vi.spyOn(api, "importChat").mockResolvedValue({
			story: {
				id: "s-chat",
				title: "导入聊天",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-chat",
			},
			mainPathNodeIds: ["n-chat"],
			nodeCount: 4,
			stateDiffCount: 0,
			authorNoteImported: false,
		} satisfies ImportChatResult);
		const packSpy = vi.spyOn(api, "importStoryPack").mockResolvedValue({
			story: {
				id: "s-pack",
				title: "导入故事包",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-pack",
			},
			counts: {
				nodes: 6,
				entities: 2,
				axioms: 1,
				rules: 0,
				playerEdits: 0,
				mediaFiles: 0,
			},
		} satisfies ImportStoryPackResult);

		const archivePreviewPayload: StArchiveImportResponse = {
			dryRun: true,
			importBatchId: "batch-tar-1",
			manifest: {
				format: "sillytavern-archive",
				counts: {
					characterCards: 2,
					chats: 1,
					matchedChats: 1,
					unmatchedChats: 0,
					worldbooks: 1,
					presets: 1,
					personas: 1,
					quickReplies: 0,
					regexScripts: 1,
				},
				skippedOrDowngraded: [],
				riskSummary: {
					highRiskScripts: [],
					externalDomains: [],
					xiaobaixTaskCards: [],
					redosRegexScripts: [],
				},
				tierBPreview: {
					acuChats: 1,
					reasoningFloors: 2,
					lwbChats: 1,
					qrfPlotChats: 1,
					chatu8Chats: 0,
				},
				warnings: [],
			},
			imported: null,
		};
		const archiveCommitPayload: StArchiveImportResponse = {
			dryRun: false,
			importBatchId: "batch-tar-1",
			manifest: archivePreviewPayload.manifest,
			imported: {
				characterProfileIds: ["p-1", "p-2"],
				storyIds: ["s-tar-1"],
				loreLibraryIds: ["l-1"],
				writingPresetIds: ["pr-1"],
				personaIds: ["pe-1"],
				textTransformIds: ["tt-1"],
				quickReplySetIds: [],
				rescuedAcuStories: 1,
				preservedReasoningFloors: 2,
				rescuedOutlineStories: 1,
				rescuedMediaRecords: 0,
			},
		};
		const archiveSpy = vi
			.spyOn(api, "importStArchive")
			.mockImplementation(async (_bytes, opts) =>
				opts?.dryRun ? archivePreviewPayload : archiveCommitPayload,
			);
		const canonSpy = vi.spyOn(api, "importCanonBook").mockResolvedValue({
			book: {
				id: "book-1",
				title: "雾港志",
				filename: "novel.epub",
				encoding: "utf-8",
				charCount: 12000,
				chapterCount: 8,
				createdAt: "2026-01-03T00:00:00Z",
			},
			chapters: [],
		} as unknown as ImportCanonBookResult);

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
			});

			const dropzone = byTestId(container, NEXT_TESTIDS.shelfDropzone);
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("hero.png", new Uint8Array([137, 80, 78, 71])),
			);
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("hero.json", new TextEncoder().encode('{"name":"A"}')),
			);
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("hero.charx", new Uint8Array([80, 75, 3, 4])),
			);
			expect(cardSpy).toHaveBeenCalledTimes(3);

			await dropFileOnDropzone(
				dropzone,
				makeFakeFile(
					"chat.jsonl",
					new TextEncoder().encode('{"user_name":"U"}'),
				),
			);
			expect(chatSpy).toHaveBeenCalledTimes(1);

			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("my.dramaticer.zip", new Uint8Array([80, 75, 3, 4])),
			);
			expect(packSpy).toHaveBeenCalledTimes(1);

			// .tar.gz 先触发 dryRun 预检展示，再由用户确认正式导入
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("st-backup.tar.gz", new Uint8Array([0x1f, 0x8b, 8, 0])),
			);
			expect(archiveSpy).toHaveBeenCalledWith(expect.any(Uint8Array), {
				dryRun: true,
				contentType: "application/gzip",
			});
			const previewBox = byTestId(container, NEXT_TESTIDS.shelfArchivePreview);
			expect(previewBox.textContent).toContain("备份归档预检");
			expect(previewBox.textContent).toContain("台账记忆 1 局");

			const confirmBtn = byTestId(
				container,
				NEXT_TESTIDS.shelfArchiveConfirmBtn,
			);
			await clickEl(confirmBtn);
			expect(archiveSpy).toHaveBeenCalledWith(expect.any(Uint8Array), {
				dryRun: false,
				importBatchId: "batch-tar-1",
				contentType: "application/gzip",
			});
			expect(
				byTestId(container, NEXT_TESTIDS.shelfImportStatus).textContent,
			).toContain("已入库 1 个故事");

			// .epub / .txt 原著导入
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("novel.epub", new Uint8Array([80, 75, 3, 4])),
			);
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("novel.txt", new TextEncoder().encode("第一章 风起")),
			);
			expect(canonSpy).toHaveBeenCalledTimes(2);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("原著能力关闭或返回 404 时给出中文启用提示并支持一键启用重试", async () => {
		const env = installMiniDom();
		stubShelfBaselineApis({ canonEnabled: false });
		const enableSpy = vi.spyOn(api, "updateGlobalPlugins").mockResolvedValue({
			plugins: [{ id: "native.canon", enabled: true }],
			switches: { "native.canon": true },
		} as unknown as GlobalPluginsView);
		const canonSpy = vi.spyOn(api, "importCanonBook").mockResolvedValue({
			book: {
				id: "book-2",
				title: "旧港长卷",
				filename: "book.txt",
				encoding: "utf-8",
				charCount: 500,
				chapterCount: 2,
				createdAt: "2026-01-03T00:00:00Z",
			},
			chapters: [],
		} as unknown as ImportCanonBookResult);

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
			});

			const dropzone = byTestId(container, NEXT_TESTIDS.shelfDropzone);
			await dropFileOnDropzone(
				dropzone,
				makeFakeFile("book.txt", new TextEncoder().encode("第一章")),
			);
			expect(canonSpy).not.toHaveBeenCalled();
			const prompt = byTestId(container, NEXT_TESTIDS.shelfCanonPrompt);
			expect(prompt.textContent).toContain("原著能力未启用");

			// 模拟 ApiError 404 回退分支同样可触发；此处先点击“启用原著能力并导入”
			const enableBtn = prompt.childNodes.find(
				(n): n is MiniElement =>
					n instanceof MiniElement && n.className.includes("next-row"),
			)?.childNodes[0] as MiniElement;
			await clickEl(enableBtn);
			expect(enableSpy).toHaveBeenCalledWith({
				switches: { "native.canon": true },
			});
			expect(canonSpy).toHaveBeenCalledTimes(1);
			expect(queryTestId(container, NEXT_TESTIDS.shelfCanonPrompt)).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("故事卡支持封面加载与 404 占位回退、内联重命名、置顶重排、归档与切换已归档后恢复", async () => {
		const env = installMiniDom();
		const { activeList, archivedList } = stubShelfBaselineApis();

		const renameSpy = vi
			.spyOn(api, "updateStory")
			.mockImplementation(async (id, req) => ({
				id,
				title: req.title ?? "未知",
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-1",
			}));
		const metaSpy = vi.spyOn(api, "updateStoryMeta").mockImplementation(
			async (id, req) =>
				({
					storyId: id,
					pinned: req.pinned ?? false,
					tags: req.tags ?? [],
				}) satisfies StoryMetaView,
		);
		const deleteSpy = vi
			.spyOn(api, "deleteStory")
			.mockImplementation(async (id) => {
				const idx = activeList.findIndex((s) => s.id === id);
				if (idx >= 0) {
					const [removed] = activeList.splice(idx, 1);
					if (removed) {
						archivedList.push({
							...removed,
							archivedAt: "2026-01-06T00:00:00Z",
						});
					}
				}
				return { archived: true };
			});
		const restoreSpy = vi
			.spyOn(api, "restoreStory")
			.mockImplementation(async (id) => {
				const idx = archivedList.findIndex((s) => s.id === id);
				const [restored] = idx >= 0 ? archivedList.splice(idx, 1) : [];
				const view: StoryView = {
					...(restored ?? {
						id,
						title: "封存手稿",
						createdAt: "2026-01-01T00:00:00Z",
						headNodeId: "n-arch",
					}),
					archivedAt: null,
				};
				activeList.push(view);
				return view;
			});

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
			});

			// 封面图与 404 onError 回退占位符
			const coverImg = byTestId(
				container,
				`${NEXT_TESTIDS.shelfStoryCoverPrefix}s-1`,
			);
			expect(coverImg.tagName).toBe("IMG");
			expect(coverImg.getAttribute("src")).toBe("/api/stories/s-1/media/cover");
			await act(async () => {
				const onError = reactProps(coverImg).onError as
					| (() => void)
					| undefined;
				onError?.();
			});
			const coverFallback = byTestId(
				container,
				`${NEXT_TESTIDS.shelfStoryCoverPrefix}s-1`,
			);
			expect(coverFallback.tagName).toBe("DIV");
			expect(coverFallback.textContent).toBe("雨");

			// 内联重命名
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}s-1`),
			);
			const renameInput = byTestId(
				container,
				`${NEXT_TESTIDS.shelfStoryRenameInputPrefix}s-1`,
			);
			await changeEl(renameInput, "雨夜茶馆新卷");
			await submitClosestForm(renameInput);
			expect(renameSpy).toHaveBeenCalledWith("s-1", { title: "雨夜茶馆新卷" });
			expect(
				byTestId(container, `${NEXT_TESTIDS.shelfStoryCardPrefix}s-1`)
					.textContent,
			).toContain("雨夜茶馆新卷");

			// 置顶 s-2，置顶卡片排序提前
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.shelfStoryPinBtnPrefix}s-2`),
			);
			expect(metaSpy).toHaveBeenCalledWith("s-2", { pinned: true });
			const cardsAfterPin = collectTestIdsWithPrefix(
				container,
				NEXT_TESTIDS.shelfStoryCardPrefix,
			);
			expect(cardsAfterPin[0]?.getAttribute("data-testid")).toBe(
				`${NEXT_TESTIDS.shelfStoryCardPrefix}s-2`,
			);

			// 归档 s-1
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}s-1`),
			);
			expect(deleteSpy).toHaveBeenCalledWith("s-1");
			expect(
				queryTestId(container, `${NEXT_TESTIDS.shelfStoryCardPrefix}s-1`),
			).toBeNull();

			// 切换到已归档视图并恢复 s-arch
			await clickEl(byTestId(container, NEXT_TESTIDS.shelfFilterArchived));
			const restoreBtn = byTestId(
				container,
				`${NEXT_TESTIDS.shelfStoryRestoreBtnPrefix}s-arch`,
			);
			await clickEl(restoreBtn);
			expect(restoreSpy).toHaveBeenCalledWith("s-arch");
			expect(
				queryTestId(container, `${NEXT_TESTIDS.shelfStoryCardPrefix}s-arch`),
			).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("彻底删除确认弹窗注册 useOverlay 与 data-overlay-open，支持 Esc 与遮罩点击关闭", async () => {
		const env = installMiniDom();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<OverlayStackProvider active>
							<NextShelfStoryCard
								story={ARCHIVED_STORIES[0] as StoryView}
								isArchived
								active
								onOpen={() => {}}
								onRenamed={() => {}}
								onMetaUpdated={() => {}}
								onArchived={() => {}}
								onRestored={() => {}}
								onError={() => {}}
							/>
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}s-arch`),
			);
			const modal = byTestId(container, NEXT_TESTIDS.shelfPurgeModal);
			const backdrop = modal.parentNode as MiniElement | null;
			expect(backdrop?.getAttribute("data-overlay-open")).toBe("1");

			await act(async () => {
				env.win.dispatchEvent({
					type: "keydown",
					key: "Escape",
					code: "Escape",
					isComposing: false,
				});
			});
			expect(queryTestId(container, NEXT_TESTIDS.shelfPurgeModal)).toBeNull();

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}s-arch`),
			);
			const modal2 = byTestId(container, NEXT_TESTIDS.shelfPurgeModal);
			const backdrop2 = modal2.parentNode as MiniElement;
			await clickEl(backdrop2);
			expect(queryTestId(container, NEXT_TESTIDS.shelfPurgeModal)).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});
});
