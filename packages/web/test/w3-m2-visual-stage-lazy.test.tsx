import { readFileSync } from "node:fs";
import type {
	GlobalPluginsView,
	ImageProvidersView,
	ImageWorkflowsView,
	NodeImage,
	NodeImageRecord,
	StageExpressionImportResult,
	StageExpressionsView,
	StageModeBackgroundActionResult,
	StageModeStateView,
	StoryBootstrapView,
	StorySettings,
	StoryVisualProfilesView,
	TtsFloorAttributionView,
	TtsStoryView,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { stageExpressionsApi } from "../src/api/stage-expressions-api";
import { visualStageExtraApi } from "../src/api/visual-stage-extra-api";
import { loadOnDemandModuleSwitch } from "../src/lib/on-demand-modules";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextWorkbenchLoreTab } from "../src/shell/NextWorkbenchSlots";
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
		Audio: (globalThis as { Audio?: unknown }).Audio,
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

function findButtonByText(root: MiniNode, label: string): MiniElement {
	const walk = (node: MiniNode): MiniElement | null => {
		if (
			node instanceof MiniElement &&
			node.tagName === "BUTTON" &&
			node.textContent.trim() === label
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
	if (!found) throw new Error(`找不到按钮 "${label}"`);
	return found;
}

function collectByClass(root: MiniNode, className: string): MiniElement[] {
	const out: MiniElement[] = [];
	const walk = (node: MiniNode) => {
		if (
			node instanceof MiniElement &&
			node.className.split(/\s+/).includes(className)
		) {
			out.push(node);
		}
		for (const child of node.childNodes) walk(child);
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

async function flushMicrotasks(rounds = 8) {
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

async function changeCheck(el: MiniElement, checked: boolean): Promise<void> {
	await act(async () => {
		el.checked = checked;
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

function makeBootstrap(visualPluginEnabled: boolean): StoryBootstrapView {
	return {
		story: {
			id: "s-vs-1",
			title: "雾港灯塔夜话",
			createdAt: "2026-01-01T00:00:00Z",
			headNodeId: "n-1",
			cardId: null,
		},
		settings: {
			storyId: "s-vs-1",
			turnMode: "fast",
			persona: "旅人",
			imageConfig: {
				mode: "off",
				workflowId: "",
				maxPerFloor: 1,
				minFloorsBetween: 3,
				trigger: "scene_end",
				recentPromptHistory: 3,
				replacementRules: [],
			},
		} as unknown as StorySettings,
		path: {
			storyId: "s-vs-1",
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId: "s-vs-1",
					parentId: null,
					role: "assistant",
					raw: "雾气漫过石阶。\n林晚低声说道：「别靠近灯塔。」",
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
			canon: null,
		} as unknown as StoryBootstrapView["direction"],
		dock: {
			present: [{ name: "林晚", pageId: "ent-linwan" }],
		} as unknown as StoryBootstrapView["dock"],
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
			storyId: "s-vs-1",
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: visualPluginEnabled
				? [{ id: "native.visual-stage", enabled: true }]
				: [{ id: "native.visual-stage", enabled: false }],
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

describe("W3-M2 按需视觉舞台与多角色配音（零首屏开销、真实立绘舞台、DNA 锁、生图与分段配音）", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("默认关闭 native.visual-stage 时：Play 与工作台零视觉舞台 DOM、零假占位圆圈、零 visual-stage/TTS 请求", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(makeBootstrap(false));
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });

		const getStageSpy = vi.spyOn(api, "getStoryStage");
		const getProfilesSpy = vi.spyOn(api, "getVisualProfiles");
		const getProvidersSpy = vi.spyOn(api, "getImageProviders");
		const getWorkflowsSpy = vi.spyOn(api, "getImageWorkflows");
		const getTtsSpy = vi.spyOn(api, "getStoryTts");
		const speakTtsSpy = vi.spyOn(api, "speakStoryTts");
		const listExprSpy = vi.spyOn(stageExpressionsApi, "listStageExpressions");

		const playContainer = env.doc.createElement("div");
		const wbContainer = env.doc.createElement("div");
		env.doc.body.appendChild(playContainer);
		env.doc.body.appendChild(wbContainer);
		const playRoot = createRoot(playContainer as unknown as Element);
		const wbRoot = createRoot(wbContainer as unknown as Element);

		try {
			await act(async () => {
				playRoot.render(
					<MemoryRouter initialEntries={["/stories/s-vs-1/play"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextPlayView storyId="s-vs-1" active />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks(12);
			});

			expect(
				queryTestId(playContainer, NEXT_TESTIDS.companionToggleBtn),
			).toBeNull();
			expect(queryTestId(playContainer, "companion-stage")).toBeNull();
			expect(
				queryTestId(playContainer, NEXT_TESTIDS.visualStageDrawer),
			).toBeNull();
			expect(queryTestId(playContainer, "visual-stage-workbench")).toBeNull();

			await act(async () => {
				wbRoot.render(
					<ToastProvider>
						<NextWorkbenchLoreTab
							storyId="s-vs-1"
							settings={makeBootstrap(false).settings}
							lore={null}
							onChangeMode={() => {}}
						/>
					</ToastProvider>,
				);
				await flushMicrotasks(10);
			});

			expect(
				queryTestId(wbContainer, NEXT_TESTIDS.workbenchVisualStageToggleBtn),
			).toBeNull();
			expect(queryTestId(wbContainer, "visual-stage-workbench")).toBeNull();

			expect(getStageSpy).not.toHaveBeenCalled();
			expect(getProfilesSpy).not.toHaveBeenCalled();
			expect(getProvidersSpy).not.toHaveBeenCalled();
			expect(getWorkflowsSpy).not.toHaveBeenCalled();
			expect(getTtsSpy).not.toHaveBeenCalled();
			expect(speakTtsSpy).not.toHaveBeenCalled();
			expect(listExprSpy).not.toHaveBeenCalled();
		} finally {
			await act(async () => {
				playRoot.unmount();
				wbRoot.unmount();
			});
			env.restore();
		}
	});

	it("开启 native.visual-stage 后：显示真实表情立绘、懒加载工坊并完成 DNA 锁/NAI-ComfyUI 生图/表情导入/多角色 TTS 合成", async () => {
		const env = installMiniDom();
		const createdUrls: string[] = [];
		const revokedUrls: string[] = [];
		vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
			const u = `blob:tts-${createdUrls.length + 1}`;
			createdUrls.push(u);
			return u;
		});
		vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => {
			revokedUrls.push(u);
		});
		Object.defineProperty(globalThis, "Audio", {
			configurable: true,
			value: class FakeAudio {
				onended: (() => void) | null = null;
				onerror: (() => void) | null = null;
				play() {
					queueMicrotask(() => this.onended?.());
					return Promise.resolve();
				}
				pause() {}
			},
		});

		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 1024,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		vi.spyOn(api, "updateGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "native.visual-stage": true },
		} as unknown as GlobalPluginsView);

		const boot = makeBootstrap(true);
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(boot);

		const stageView: StageModeStateView = {
			enabled: true,
			storyId: "s-vs-1",
			nodeId: "n-1",
			sceneKey: "harbor-rain",
			location: "雾港灯塔",
			weather: "细雨",
			atmosphere: "rain",
			moodTag: "rain",
			sceneSummary: null,
			sceneReviewNodeId: null,
			activeBackground: {
				id: "bg-1",
				storyId: "s-vs-1",
				sceneKey: "harbor-rain",
				location: "雾港灯塔",
				moodTag: "rain",
				promptSummary: "雾港灯塔, rain",
				mediaPath: "bg/1.png",
				mediaUrl: "/api/stories/s-vs-1/stage/background/bg-1/file",
				sourceNodeId: "n-1",
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			},
			availableBackgrounds: [],
			characters: [
				{
					name: "林晚",
					entityId: "ent-linwan",
					portraitUrl: "/api/stories/s-vs-1/media/portrait/linwan::serious",
					outfit: "深青风衣",
					mood: "serious",
					posture: null,
					status: null,
					injuries: null,
					surfaceAttitude: null,
					lockedFields: ["hair"],
				},
			],
			pendingBackgroundJob: false,
		};
		vi.spyOn(api, "getStoryStage").mockResolvedValue(stageView);

		const profilesState: StoryVisualProfilesView = {
			storyId: "s-vs-1",
			profiles: [
				{
					storyId: "s-vs-1",
					character: "林晚",
					source: "player",
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
					profile: {
						character: "林晚",
						base: ["black long hair", "amber eyes"],
						defaultOutfit: "深青风衣",
						outfitPath: null,
						negative: ["lowres"],
						seed: 42,
						backends: {},
						locked: false,
						lockedFields: ["hair"],
						slots: {
							face: {
								front: { clothed: [], bare: [] },
								back: { clothed: [], bare: [] },
							},
							upper: {
								front: { clothed: [], bare: [] },
								back: { clothed: [], bare: [] },
							},
							full: {
								front: { clothed: [], bare: [] },
								back: { clothed: [], bare: [] },
							},
						},
					},
				},
			],
		};
		vi.spyOn(api, "getVisualProfiles").mockResolvedValue(profilesState);
		const saveProfilesSpy = vi
			.spyOn(api, "saveVisualProfiles")
			.mockImplementation(async (_sid, nextProfiles) => ({
				storyId: "s-vs-1",
				profiles: nextProfiles.map((p) => ({
					storyId: "s-vs-1",
					character: p.character,
					profile: p,
					source: "player" as const,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:01:00Z",
				})),
			}));

		vi.spyOn(api, "getImageProviders").mockResolvedValue({
			providers: [
				{
					id: "nai-1",
					api: "novelai",
					baseUrl: "https://example.invalid/novelai",
					configured: true,
					timeoutMs: 30000,
					pollIntervalMs: 0,
				},
				{
					id: "comfy-1",
					api: "comfyui",
					baseUrl: "http://127.0.0.1:8188",
					configured: true,
					timeoutMs: 30000,
					pollIntervalMs: 1000,
				},
			],
		} satisfies ImageProvidersView);
		vi.spyOn(api, "getImageWorkflows").mockResolvedValue({
			workflows: [
				{
					id: "wf-nai",
					name: "NAI V4.5 叙事",
					provider: "nai-1",
					kind: "novelai",
					slots: null,
					payload: {} as never,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
				{
					id: "wf-comfy",
					name: "ComfyUI 纸墨插画",
					provider: "comfy-1",
					kind: "comfyui",
					slots: {} as never,
					payload: {} as never,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		} satisfies ImageWorkflowsView);
		const nodeImagesState: NodeImage[] = [];
		vi.spyOn(api, "getNodeImages").mockImplementation(async () => ({
			nodeId: "n-1",
			images: [...nodeImagesState],
		}));
		const updateSettingsSpy = vi
			.spyOn(api, "updateSettings")
			.mockImplementation(
				async (_sid, patch) =>
					({
						...boot.settings,
						...patch,
					}) as StorySettings,
			);
		const genImageSpy = vi
			.spyOn(visualStageExtraApi, "generateNodeImage")
			.mockImplementation(async (_nid, req) => {
				nodeImagesState.push({
					id: "img-1",
					nodeId: "n-1",
					ordinal: 1,
					status: "failed",
					url: null,
					width: null,
					height: null,
					error: "ComfyUI 队列繁忙",
					insertAfterParagraph: null,
					title: req.scene,
					prompt: req.scene,
					negativePrompt: null,
					workflowId: "wf-comfy",
					seed: 123,
				});
				return {
					id: "img-1",
					storyId: "s-vs-1",
					nodeId: "n-1",
					ordinal: 1,
					status: "pending",
					request: req,
					prompt: null,
					negativePrompt: null,
					insertAfterParagraph: null,
					title: null,
					organizerResult: null,
					promptEdited: false,
					workflowId: "wf-comfy",
					seed: 123,
					attempts: 0,
					fileName: null,
					mediaType: null,
					width: null,
					height: null,
					error: null,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				} satisfies NodeImageRecord;
			});
		const retryImageSpy = vi
			.spyOn(api, "retryImage")
			.mockImplementation(async (imageId) => {
				nodeImagesState[0] = {
					...nodeImagesState[0],
					status: "done",
					url: `/api/images/${imageId}/file`,
					error: null,
				};
				return {} as NodeImageRecord;
			});

		const exprState: StageExpressionsView = {
			storyId: "s-vs-1",
			totalExpressions: 1,
			characters: [
				{
					characterName: "林晚",
					defaultPortraitUrl: null,
					expressions: [
						{
							characterName: "林晚",
							emotion: "serious",
							mediaName: "林晚::serious",
							url: "/api/stories/s-vs-1/media/portrait/linwan::serious",
							mediaType: "image/png",
							byteSize: 128,
							source: "pack",
							createdAt: "2026-01-01T00:00:00Z",
						},
					],
				},
			],
		};
		vi.spyOn(stageExpressionsApi, "listStageExpressions").mockResolvedValue(
			exprState,
		);
		const importExprSpy = vi
			.spyOn(stageExpressionsApi, "importStageExpressions")
			.mockResolvedValue({
				storyId: "s-vs-1",
				characterName: "林晚",
				imported: [],
				skipped: [],
			} satisfies StageExpressionImportResult);
		const activeBg = stageView.activeBackground;
		if (!activeBg) throw new Error("missing activeBackground");
		const bgGenSpy = vi
			.spyOn(api, "saveStoryStageBackground")
			.mockResolvedValue({
				storyId: "s-vs-1",
				asset: activeBg,
				jobEnqueued: true,
			} satisfies StageModeBackgroundActionResult);

		let ttsView: TtsStoryView = {
			storyId: "s-vs-1",
			characters: [{ entityId: "ent-linwan", name: "林晚", aliases: [] }],
			settings: {
				enabled: true,
				mode: "endpoint",
				narrator: { voice: "narrator-zh", rate: 1, pitch: 1, lang: "zh-CN" },
				characters: [],
				endpoint: {
					baseUrl: "http://127.0.0.1:9880/v1/audio/speech",
					model: "gpt-sovits",
					apiKeyRef: "",
					responseFormat: "mp3",
					allowLocalhost: true,
				},
			},
		};
		vi.spyOn(api, "getStoryTts").mockImplementation(async () => ttsView);
		const saveTtsSpy = vi
			.spyOn(api, "saveStoryTts")
			.mockImplementation(async (_sid, req) => {
				ttsView = { ...ttsView, settings: req.settings };
				return ttsView;
			});
		const attrTtsSpy = vi.spyOn(api, "attributeStoryTts").mockResolvedValue({
			storyId: "s-vs-1",
			nodeId: "n-1",
			paragraphs: [
				{
					paragraphIndex: 1,
					text: "雾气漫过石阶。",
					speakerKind: "narrator",
					speakerName: "旁白",
					entityId: null,
					isDialogue: false,
				},
				{
					paragraphIndex: 2,
					text: "林晚低声说道：「别靠近灯塔。」",
					speakerKind: "character",
					speakerName: "林晚",
					entityId: "ent-linwan",
					isDialogue: true,
				},
			],
		} satisfies TtsFloorAttributionView);
		const speakTtsSpy = vi
			.spyOn(api, "speakStoryTts")
			.mockResolvedValue(
				new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }),
			);

		const settingsContainer = env.doc.createElement("div");
		const playContainer = env.doc.createElement("div");
		env.doc.body.appendChild(settingsContainer);
		env.doc.body.appendChild(playContainer);
		const settingsRoot = createRoot(settingsContainer as unknown as Element);
		const playRoot = createRoot(playContainer as unknown as Element);

		try {
			// 1. 设置页切换开启 native.visual-stage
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

			const vsToggle = byTestId(
				settingsContainer,
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
			);
			expect(vsToggle.getAttribute("aria-checked")).toBe("false");
			await clickEl(vsToggle);
			expect(vsToggle.getAttribute("aria-checked")).toBe("true");
			expect(
				loadOnDemandModuleSwitch("native.visual-stage", false, env.storage),
			).toBe(true);

			// 2. Play 视图打开伴侣/视觉舞台，验证真实表情立绘而非占位圆圈
			await act(async () => {
				playRoot.render(
					<MemoryRouter initialEntries={["/stories/s-vs-1/play"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextPlayView storyId="s-vs-1" active />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks(12);
			});

			const companionBtn = byTestId(
				playContainer,
				NEXT_TESTIDS.companionToggleBtn,
			);
			await clickEl(companionBtn);

			const stageEl = await waitForTestId(playContainer, "companion-stage");
			expect(stageEl).toBeTruthy();
			const sprites = collectByClass(stageEl, "companion-sprite");
			expect(sprites).toHaveLength(1);
			expect(sprites[0]?.getAttribute("src")).toBe(
				"/api/stories/s-vs-1/media/portrait/linwan::serious",
			);
			expect(collectByClass(stageEl, "companion-monogram")).toHaveLength(0);

			// 3. 打开懒加载 VisualStageWorkbench
			await clickEl(byTestId(playContainer, NEXT_TESTIDS.visualStageOpenBtn));
			const workbench = await waitForTestId(
				playContainer,
				"visual-stage-workbench",
			);
			expect(workbench).toBeTruthy();

			// 3a. Visual DNA & lockedFields 编辑保存
			await changeEl(
				byTestId(workbench, "visual-dna-base-input"),
				"black long hair, amber eyes, rain coat",
			);
			await clickEl(byTestId(workbench, "visual-dna-lock-outfit"));
			await clickEl(byTestId(workbench, "visual-dna-save-btn"));
			expect(saveProfilesSpy).toHaveBeenCalledTimes(1);
			expect(saveProfilesSpy.mock.calls[0]?.[1]?.[0]?.lockedFields).toEqual([
				"hair",
				"outfit",
			]);
			expect(saveProfilesSpy.mock.calls[0]?.[1]?.[0]?.base).toEqual([
				"black long hair",
				"amber eyes",
				"rain coat",
			]);

			// 3b. NAI / ComfyUI 生图与真实错误/重试流
			await clickEl(byTestId(workbench, "visual-stage-tab-imagegen"));
			await flushMicrotasks(10);
			await changeEl(byTestId(workbench, "visual-workflow-select"), "wf-comfy");
			await changeEl(
				byTestId(workbench, "visual-scene-prompt-input"),
				"雨夜灯塔石阶",
			);
			await clickEl(byTestId(workbench, "visual-generate-image-btn"));

			expect(updateSettingsSpy).toHaveBeenCalledWith("s-vs-1", {
				imageConfig: expect.objectContaining({
					mode: "manual",
					workflowId: "wf-comfy",
				}),
			});
			expect(genImageSpy).toHaveBeenCalledWith("n-1", {
				scene: "雨夜灯塔石阶",
				shot: "medium",
			});
			const imgCard = await waitForTestId(workbench, "visual-node-image-img-1");
			expect(imgCard.textContent).toContain("ComfyUI 队列繁忙");
			await clickEl(findButtonByText(imgCard, "重试"));
			await act(async () => {
				await flushMicrotasks(10);
			});
			expect(retryImageSpy).toHaveBeenCalledWith("img-1");
			expect(imgCard.textContent).toContain("已完成");

			// 3c. 表情立绘导入与背景生成
			await clickEl(byTestId(workbench, "visual-stage-tab-expressions"));
			await flushMicrotasks(10);
			await changeEl(byTestId(workbench, "visual-expr-char-input"), "林晚");
			await changeFileInput(
				byTestId(workbench, "visual-expr-import-input"),
				makeFakeFile(
					"happy.png",
					new Uint8Array([137, 80, 78, 71]),
					"image/png",
				),
			);
			expect(importExprSpy).toHaveBeenCalledWith("s-vs-1", {
				characterName: "林晚",
				files: [
					expect.objectContaining({
						fileName: "happy.png",
						dataBase64: expect.any(String),
					}),
				],
			});
			await clickEl(byTestId(workbench, "visual-stage-bg-generate-btn"));
			expect(bgGenSpy).toHaveBeenCalledTimes(1);

			// 3d. 多角色 TTS 配置、归因与真实音频合成播放
			await clickEl(byTestId(workbench, "visual-stage-tab-tts"));
			await flushMicrotasks(10);
			await changeCheck(byTestId(workbench, "visual-tts-enabled-check"), true);
			await changeEl(
				byTestId(workbench, "visual-tts-char-voice-input"),
				"voice-linwan-1",
			);
			await clickEl(byTestId(workbench, "visual-tts-char-bind-btn"));
			await clickEl(byTestId(workbench, "visual-tts-save-btn"));
			expect(saveTtsSpy).toHaveBeenCalledWith("s-vs-1", {
				settings: expect.objectContaining({
					enabled: true,
					characters: [
						expect.objectContaining({
							entityId: "ent-linwan",
							characterName: "林晚",
							config: expect.objectContaining({ voice: "voice-linwan-1" }),
						}),
					],
				}),
			});

			await clickEl(byTestId(workbench, "visual-tts-attribute-btn"));
			expect(attrTtsSpy).toHaveBeenCalledWith("s-vs-1", { nodeId: "n-1" });
			await clickEl(byTestId(workbench, "visual-tts-speak-seg-2"));
			await act(async () => {
				await flushMicrotasks(10);
			});
			expect(speakTtsSpy).toHaveBeenCalledWith(
				"s-vs-1",
				expect.objectContaining({
					text: "林晚低声说道：「别靠近灯塔。」",
					speakerKind: "character",
					speakerName: "林晚",
					entityId: "ent-linwan",
				}),
				expect.any(Object),
			);
			expect(createdUrls.length).toBe(1);
			expect(revokedUrls).toEqual(createdUrls);
		} finally {
			await act(async () => {
				settingsRoot.unmount();
				playRoot.unmount();
			});
			env.restore();
		}
	});

	it("D2 分层、懒加载边界、零假音频路径与零硬编码色值门禁", () => {
		for (const rel of [
			"../src/features/visual-stage/VisualStageWorkbench.tsx",
			"../src/features/visual-stage/VisualDnaTab.tsx",
			"../src/features/visual-stage/VisualImageGenTab.tsx",
			"../src/features/visual-stage/VisualWorkflowTemplateForm.tsx",
			"../src/features/visual-stage/VisualExpressionStageTab.tsx",
			"../src/features/visual-stage/VisualTtsTab.tsx",
		]) {
			const src = readFileSync(new URL(rel, import.meta.url), "utf8");
			expect(src, rel).not.toMatch(/from\s+["'][^"']*shell\//);
			expect(src, rel).not.toMatch(/\/audio\/[^"']+\.(?:mp3|wav|ogg)/);
		}

		for (const rel of [
			"../src/shell/NextVisualStageSlot.tsx",
			"../src/shell/NextWorkbenchSlots.tsx",
		]) {
			const src = readFileSync(new URL(rel, import.meta.url), "utf8");
			expect(src, rel).toContain("lazy(");
			expect(src, rel).toContain("VisualStageWorkbench");
			expect(src, rel).not.toMatch(
				/import\s*\{[^}]*VisualStageWorkbench[^}]*\}\s*from/,
			);
		}

		const css = readFileSync(
			new URL("../src/features/visual-stage/visual-stage.css", import.meta.url),
			"utf8",
		);
		expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(css).not.toMatch(/backdrop-filter/);
	});

	it("native.mcp 开关不触发 Cordis 全局插件接口；旧缓存 serverVisualStageEnabled=false 打开工坊前先幂等同步服务端开关", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 1024,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		const updateGlobalSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.visual-stage": true },
			} as unknown as GlobalPluginsView);
		const updateStoryPluginsSpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockResolvedValue({
				storyId: "s-vs-sync",
				profileId: "next-gen-native",
				scopeRevision: 2,
				profiles: [],
				plugins: [],
				options: {},
			} as unknown as Awaited<ReturnType<typeof api.updateStoryPlugins>>);
		const getProfilesSpy = vi
			.spyOn(api, "getVisualProfiles")
			.mockResolvedValue({
				storyId: "s-vs-sync",
				profiles: [],
			} as unknown as StoryVisualProfilesView);
		vi.spyOn(api, "getPath").mockResolvedValue({
			storyId: "s-vs-sync",
			headNodeId: null,
			headRevision: 1,
			hasMore: false,
			nodes: [],
		} as unknown as Awaited<ReturnType<typeof api.getPath>>);
		vi.spyOn(api, "listPresets").mockResolvedValue({
			presets: [],
		} as unknown as Awaited<ReturnType<typeof api.listPresets>>);
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({
			sets: [],
		} as unknown as Awaited<ReturnType<typeof api.listQuickReplies>>);

		const settingsContainer = env.doc.createElement("div");
		const wbContainer = env.doc.createElement("div");
		env.doc.body.appendChild(settingsContainer);
		env.doc.body.appendChild(wbContainer);
		const settingsRoot = createRoot(settingsContainer as unknown as Element);
		const wbRoot = createRoot(wbContainer as unknown as Element);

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

			await clickEl(
				byTestId(
					settingsContainer,
					`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.mcp`,
				),
			);
			expect(updateGlobalSpy).not.toHaveBeenCalled();

			await clickEl(
				byTestId(
					settingsContainer,
					`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
				),
			);
			expect(updateGlobalSpy).toHaveBeenCalledWith({
				switches: { "native.visual-stage": true },
			});

			await act(async () => {
				wbRoot.render(
					<ToastProvider>
						<NextWorkbenchLoreTab
							storyId="s-vs-sync"
							settings={makeBootstrap(false).settings}
							lore={null}
							serverVisualStageEnabled={false}
							onChangeMode={() => {}}
						/>
					</ToastProvider>,
				);
				await flushMicrotasks(10);
			});

			await clickEl(
				byTestId(wbContainer, NEXT_TESTIDS.workbenchVisualStageToggleBtn),
			);
			await waitForTestId(wbContainer, "visual-stage-workbench");

			expect(updateStoryPluginsSpy).toHaveBeenCalledWith("s-vs-sync", {
				switches: { "native.visual-stage": true },
			});
			expect(getProfilesSpy).toHaveBeenCalledWith("s-vs-sync");
		} finally {
			await act(async () => {
				settingsRoot.unmount();
				wbRoot.unmount();
			});
			env.restore();
		}
	});
});
