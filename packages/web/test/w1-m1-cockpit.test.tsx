import { DEFAULT_STORY_SETTINGS_VALUES } from "@dramaticer/core";
import {
	type ChannelsView,
	DEFAULT_IMAGE_CONFIG,
	type ImportWritingPresetResult,
	type LoreLibraryListResponse,
	type PersonaListResponse,
	type QuickReplySetListResponse,
	type StorySettings,
	type StoryView,
	type TextTransformListResponse,
	type WritingPresetDetailDto,
	type WritingPresetListResponse,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { type AssetsApi, createAssetsApi } from "../src/api/assets";
import { HttpTransport } from "../src/api/http";
import {
	LoreLibrariesStudio,
	PromptPresetStudio,
	QuickRepliesStudio,
	STUDIO_RESOURCE_KEYS,
	StudioDepsContext,
	TextTransformsStudio,
} from "../src/features/studios";
import { createComposerStore } from "../src/lib/composer-store";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { createResourceStore } from "../src/lib/resource-store";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayModals } from "../src/shell/NextPlayOverlays";
import { NextPlayTopbar } from "../src/shell/NextPlayTopbar";
import {
	NextQuickReplyBar,
	selectActiveQuickReplyItems,
} from "../src/shell/NextQuickReplyBar";
import { NextTopbarCapsule } from "../src/shell/NextTopbarCapsule";
import { NextWorkbench, WORKBENCH_TABS } from "../src/shell/NextWorkbench";
import { NextWorkbenchLoreTab } from "../src/shell/NextWorkbenchSlots";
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
}

class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	listeners = new Map<string, Set<EventListener>>();
	style: Record<string, string> & {
		setProperty: (k: string, v: string) => void;
		removeProperty: (k: string) => void;
	};
	id = "";
	className = "";
	value = "";
	checked = false;
	disabled = false;
	open = false;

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
	dispatchEvent(event: {
		type: string;
		target?: unknown;
		currentTarget?: unknown;
		bubbles?: boolean;
		defaultPrevented?: boolean;
		preventDefault?: () => void;
		stopPropagation?: () => void;
	}): boolean {
		let stopped = false;
		const evt = {
			...event,
			target: event.target ?? this,
			currentTarget: this as unknown,
			bubbles: event.bubbles ?? true,
			preventDefault: () => {
				evt.defaultPrevented = true;
			},
			stopPropagation: () => {
				stopped = true;
			},
		};
		let cur: MiniNode | null = this;
		while (cur !== null && !stopped) {
			if (cur instanceof MiniElement) {
				evt.currentTarget = cur;
				const set = cur.listeners.get(evt.type);
				if (set) {
					for (const fn of [...set]) {
						fn(evt as unknown as Event);
					}
				}
			}
			cur = evt.bubbles ? cur.parentNode : null;
		}
		return !evt.defaultPrevented;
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
	addEventListener(): void {}
	removeEventListener(): void {}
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
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const doc = new MiniDocument();
	const winListeners = new Map<string, Set<EventListener>>();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/stories/s-1" },
		innerWidth: 1440,
		innerHeight: 900,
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
			const set = winListeners.get(String(event.type));
			if (set) {
				for (const fn of [...set]) fn(evt as unknown as Event);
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

function findFirstByClass(root: MiniNode, cls: string): MiniElement {
	const walk = (node: MiniNode): MiniElement | null => {
		if (
			node instanceof MiniElement &&
			node.className.split(/\s+/).includes(cls)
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
	if (!found) throw new Error(`找不到元素 .${cls}`);
	return found;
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
		} else {
			el.dispatchEvent({ type: "click" });
		}
		await Promise.resolve();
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
		} else {
			el.dispatchEvent({ type: "change" });
		}
		await Promise.resolve();
		await Promise.resolve();
	});
}

const SAMPLE_SETTINGS: StorySettings = {
	...DEFAULT_STORY_SETTINGS_VALUES,
	storyId: "s-1",
	cardName: null,
	characterPrompt: null,
	persona: "冷静的码头调查员",
	templateId: null,
	model: "writer-a",
	temperature: 0.8,
	maxTokens: 2048,
	turnMode: "fast",
	viewpoint: null,
	imageConfig: DEFAULT_IMAGE_CONFIG,
	updatedAt: "2026-01-01T00:00:00Z",
};

const SAMPLE_PRESET_APPLY_RESULT: ImportWritingPresetResult = {
	dials: {
		style: "card",
		person: "second",
		protagonistPerson: "inherit",
		characterPerson: "third",
		length: "medium",
		pace: "medium",
		rating: "card",
		thinking: "low",
		inputHandling: "strict",
		actForMe: false,
		antiSycophancy: false,
		antiGrease: false,
		stylePack: true,
	},
	recommended: null,
	overrides: {},
	preset: {
		name: "长篇悬疑预设",
		total: 2,
		mapped: 0,
		packCount: 2,
	},
	entries: [],
	report: { inHistory: 2, unresolvedMacros: 0, dropped: 0 },
};

const SAMPLE_CHANNELS: ChannelsView = {
	channels: [
		{
			id: "ch-primary",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:4100/v1",
			apiKeyEnv: "DRAMATICER_KEY_1",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1000,
			timeoutMs: 300_000,
			cacheRetention: "short",
		},
		{
			id: "ch-backup",
			api: "anthropic-messages",
			baseUrl: "http://127.0.0.1:4101",
			apiKeyEnv: "DRAMATICER_KEY_2",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1000,
			timeoutMs: 300_000,
			cacheRetention: "short",
		},
	],
	models: [
		{
			alias: "writer-a",
			id: "gpt-4o",
			contextWindow: 128_000,
			maxTokens: 4_096,
			reasoning: false,
			enabled: true,
			channels: ["ch-primary", "ch-backup"],
			probe: null,
			fallback: null,
		},
		{
			alias: "writer-b",
			id: "claude-3-7-sonnet",
			contextWindow: 128_000,
			maxTokens: 4_096,
			reasoning: false,
			enabled: true,
			channels: ["ch-backup"],
			probe: null,
			fallback: null,
		},
	],
	embeddings: [],
	reranker: null,
	roles: { writer: "writer-a", settler: null, planner: null, judge: null },
	configuredRoles: { writer: "writer-a" },
	warnings: [],
};

const SAMPLE_PRESETS: WritingPresetListResponse = {
	presets: [
		{
			id: "preset-1",
			name: "长篇悬疑预设",
			isDefault: true,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
			summary: {
				sizeBytes: 512,
				promptCount: 2,
				enabledPromptCount: 2,
				regexCount: 0,
				temperature: 0.72,
				maxTokens: 3200,
			},
		},
	],
};

const SAMPLE_PRESET_DETAIL: WritingPresetDetailDto = {
	...SAMPLE_PRESETS.presets[0],
	rawJson: JSON.stringify({ temperature: 0.72, max_tokens: 3200, prompts: [] }),
};

const SAMPLE_PERSONAS: PersonaListResponse = {
	defaultPersonaId: "per-1",
	personas: [
		{
			id: "per-1",
			name: "沈砚（人设）",
			description: "冷静的码头调查员",
			defaultRoleSlot: "主角",
			avatarMediaId: null,
			injectPosition: null,
			injectDepth: null,
			injectRole: null,
			defaultCardId: null,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{
			id: "per-2",
			name: "陆星（人设）",
			description: "夜班电报员",
			defaultRoleSlot: "主角",
			avatarMediaId: null,
			injectPosition: null,
			injectDepth: null,
			injectRole: null,
			defaultCardId: null,
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
	],
};

const SAMPLE_QUICK_REPLIES: QuickReplySetListResponse = {
	sets: [
		{
			id: "qr-global",
			name: "全局常用",
			scope: "global",
			scopeId: null,
			description: "",
			enabled: true,
			items: [
				{
					id: "item-g-insert",
					label: "环顾",
					title: "插入动作描写",
					message: "我放慢脚步环顾四周。",
					preventAutoExecute: true,
					order: 0,
				},
				{
					id: "item-g-assist",
					label: "问助手",
					title: "打开写作助手",
					message: "/assistant 检查最近伏笔",
					preventAutoExecute: false,
					order: 1,
				},
			],
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{
			id: "qr-story",
			name: "本故事指令",
			scope: "story",
			scopeId: "s-1",
			description: "",
			enabled: true,
			items: [
				{
					id: "item-s-send",
					label: "追问",
					title: "直接发送",
					message: "你刚才说的账本在哪里？",
					preventAutoExecute: false,
					order: 0,
				},
				{
					id: "item-s-push",
					label: "续写",
					title: "推进剧情",
					message: "/continue",
					preventAutoExecute: false,
					order: 1,
				},
			],
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
		{
			id: "qr-other-story",
			name: "其他故事",
			scope: "story",
			scopeId: "s-other",
			description: "",
			enabled: true,
			items: [
				{
					id: "item-other",
					label: "不应出现",
					title: "",
					message: "noop",
					preventAutoExecute: false,
					order: 0,
				},
			],
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
		},
	],
};

describe("W1-M1 30秒开玩驾驶舱与工作室故事绑定", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("顶栏聚合胶囊：切换模型、优先渠道、保存采样、套用预设与切换人设", async () => {
		const env = installMiniDom();
		const getChannelsSpy = vi
			.spyOn(api, "getChannels")
			.mockResolvedValue(SAMPLE_CHANNELS);
		const updateChannelsSpy = vi
			.spyOn(api, "updateChannels")
			.mockResolvedValue(SAMPLE_CHANNELS);
		vi.spyOn(api, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(api, "getPreset").mockResolvedValue(SAMPLE_PRESET_DETAIL);
		vi.spyOn(api, "listPersonas").mockResolvedValue(SAMPLE_PERSONAS);
		const updateSettingsSpy = vi
			.spyOn(api, "updateSettings")
			.mockImplementation(async (_id, patch) => ({
				...SAMPLE_SETTINGS,
				...patch,
				featureSwitches:
					patch.featureSwitches ?? SAMPLE_SETTINGS.featureSwitches,
			}));
		const applyPresetSpy = vi
			.spyOn(api, "applyStoryPreset")
			.mockResolvedValue(SAMPLE_PRESET_APPLY_RESULT);
		const getSettingsSpy = vi
			.spyOn(api, "getSettings")
			.mockResolvedValue({ ...SAMPLE_SETTINGS, temperature: 0.72 });

		const updatedRecords: StorySettings[] = [];
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<OverlayStackProvider>
							<NextTopbarCapsule
								storyId="s-1"
								settings={SAMPLE_SETTINGS}
								onSettingsUpdated={(next) => updatedRecords.push(next)}
							/>
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});

			await clickEl(byTestId(container, NEXT_TESTIDS.topbarCapsuleBtn));
			expect(getChannelsSpy).toHaveBeenCalledTimes(1);
			const popover = byTestId(container, NEXT_TESTIDS.topbarCapsulePopover);
			expect(popover.getAttribute("data-overlay-open")).toBe("1");

			await changeEl(
				byTestId(container, NEXT_TESTIDS.capsuleModelSelect),
				"writer-b",
			);
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-1", {
				model: "writer-b",
			});

			await changeEl(
				byTestId(container, NEXT_TESTIDS.capsuleChannelSelect),
				"ch-backup",
			);
			expect(updateChannelsSpy).toHaveBeenCalledTimes(1);
			expect(
				updateChannelsSpy.mock.calls[0]?.[0].models["writer-a"]?.channels[0],
			).toBe("ch-backup");

			await changeEl(
				byTestId(container, NEXT_TESTIDS.capsuleTempInput),
				"0.65",
			);
			await changeEl(
				byTestId(container, NEXT_TESTIDS.capsuleMaxTokensInput),
				"4096",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.capsuleSamplingSaveBtn));
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-1", {
				temperature: 0.65,
				maxTokens: 4096,
			});

			await clickEl(byTestId(container, NEXT_TESTIDS.capsulePresetApplyBtn));
			expect(applyPresetSpy).toHaveBeenCalledWith("s-1", {
				preset: SAMPLE_PRESET_DETAIL.rawJson,
				name: "长篇悬疑预设",
			});
			expect(getSettingsSpy).toHaveBeenCalledWith("s-1");

			await changeEl(
				byTestId(container, NEXT_TESTIDS.capsulePersonaSelect),
				"per-2",
			);
			expect(updateSettingsSpy).toHaveBeenCalledWith("s-1", {
				persona: "夜班电报员",
			});
			expect(updatedRecords.length).toBeGreaterThanOrEqual(4);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("手机端顶栏主按钮预算 <= 4 且胶囊/助手收拢到「更多」菜单", () => {
		const html = renderToStaticMarkup(
			<ToastProvider>
				<OverlayStackProvider>
					<NextPlayTopbar
						storyId="s-1"
						title="雾港来信"
						canonInfo={null}
						stageMode="book"
						zenMode={false}
						undoCount={0}
						alertMessage={null}
						isMobile
						settings={SAMPLE_SETTINGS}
						onToggleBranch={() => {}}
						onSetStageMode={() => {}}
						onToggleZen={() => {}}
						onToggleTypo={() => {}}
						onUndo={() => {}}
						onToggleWorkbench={() => {}}
						onOpenInspector={() => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);
		const buttonCount = (html.match(/<button\b/g) ?? []).length;
		expect(buttonCount).toBeLessThanOrEqual(4);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.topbarMoreBtn}"`);
		expect(html).not.toContain(
			`data-testid="${NEXT_TESTIDS.topbarAssistantBtn}"`,
		);
	});

	it("手机端点击「更多」中的顶栏胶囊后关闭更多菜单，胶囊浮层仍保持挂载与打开（回归 F1）", async () => {
		const env = installMiniDom();
		const getChannelsSpy = vi
			.spyOn(api, "getChannels")
			.mockResolvedValue(SAMPLE_CHANNELS);
		vi.spyOn(api, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(api, "listPersonas").mockResolvedValue(SAMPLE_PERSONAS);

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<OverlayStackProvider active>
							<NextPlayTopbar
								storyId="s-1"
								title="雾港来信"
								canonInfo={null}
								stageMode="book"
								zenMode={false}
								undoCount={0}
								alertMessage={null}
								isMobile
								active
								settings={SAMPLE_SETTINGS}
								onToggleBranch={() => {}}
								onSetStageMode={() => {}}
								onToggleZen={() => {}}
								onToggleTypo={() => {}}
								onUndo={() => {}}
								onToggleWorkbench={() => {}}
								onOpenInspector={() => {}}
								onOpenAssistant={() => {}}
							/>
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});

			expect(
				queryTestId(container, NEXT_TESTIDS.topbarCapsulePopover),
			).toBeNull();
			await clickEl(byTestId(container, NEXT_TESTIDS.topbarMoreBtn));
			expect(byTestId(container, NEXT_TESTIDS.topbarMorePopover)).toBeTruthy();

			await clickEl(byTestId(container, NEXT_TESTIDS.topbarCapsuleBtn));
			expect(queryTestId(container, NEXT_TESTIDS.topbarMorePopover)).toBeNull();
			const capsulePopover = byTestId(
				container,
				NEXT_TESTIDS.topbarCapsulePopover,
			);
			expect(capsulePopover.getAttribute("data-overlay-open")).toBe("1");
			expect(getChannelsSpy).toHaveBeenCalledTimes(1);

			await act(async () => {
				env.win.dispatchEvent({
					type: "keydown",
					key: "Escape",
					code: "Escape",
					isComposing: false,
				});
			});
			expect(
				queryTestId(container, NEXT_TESTIDS.topbarCapsulePopover),
			).toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("快捷指令栏：按故事 > 角色 > 全局排序、支持直接发送、填入写作台与斜杠命令", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "listQuickReplies").mockResolvedValue(SAMPLE_QUICK_REPLIES);

		const ordered = selectActiveQuickReplyItems(
			SAMPLE_QUICK_REPLIES.sets,
			"s-1",
			null,
		);
		expect(ordered.map((i) => i.id)).toEqual([
			"item-s-send",
			"item-s-push",
			"item-g-insert",
			"item-g-assist",
		]);

		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
			debounceMs: 400,
		});
		const sent: string[] = [];
		const queued: string[] = [];
		const pushed: string[] = [];
		const assisted: (string | undefined)[] = [];

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextQuickReplyBar
							storyId="s-1"
							generating={false}
							composerStore={composerStore}
							onSend={(t) => sent.push(t)}
							onQueue={(t) => queued.push(t)}
							onPush={(p) => pushed.push(p)}
							onOpenAssistant={(p) => assisted.push(p)}
						/>
					</ToastProvider>,
				);
			});

			expect(
				queryTestId(
					container,
					`${NEXT_TESTIDS.quickReplyChipPrefix}item-other`,
				),
			).toBeNull();

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.quickReplyChipPrefix}item-g-insert`,
				),
			);
			expect(composerStore.getSnapshot().text).toBe("我放慢脚步环顾四周。");
			expect(sent).toEqual([]);

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.quickReplyInsertPrefix}item-s-send`,
				),
			);
			expect(composerStore.getSnapshot().text).toContain(
				"你刚才说的账本在哪里？",
			);

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.quickReplyChipPrefix}item-s-send`),
			);
			expect(sent).toEqual(["你刚才说的账本在哪里？"]);

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.quickReplyChipPrefix}item-s-push`),
			);
			expect(pushed).toEqual(["advance"]);

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.quickReplyChipPrefix}item-g-assist`,
				),
			);
			expect(assisted).toEqual(["检查最近伏笔"]);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("G7 Keep-Alive 守卫：Ctrl+Shift+A 仅在 active=true 时响应，且未打开过不挂载助手", async () => {
		const env = installMiniDom();
		const toggleSpy = vi.fn();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<OverlayStackProvider>
							<NextPlayModals
								storyId="s-1"
								active={false}
								assistantOpen={false}
								branchOpen={false}
								typoOpen={false}
								quickCard={null}
								versionNode={null}
								entityUnderlines
								onCloseBranch={() => {}}
								onCloseTypo={() => {}}
								onToggleEntityUnderlines={() => {}}
								onCloseQuickCard={() => {}}
								onOpenMemory={() => {}}
								onCloseVersion={() => {}}
								onSelectHead={() => {}}
								onToggleAssistant={toggleSpy}
							/>
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});

			await act(async () => {
				env.win.dispatchEvent({
					type: "keydown",
					ctrlKey: true,
					shiftKey: true,
					code: "KeyA",
					isComposing: false,
				});
			});
			expect(toggleSpy).toHaveBeenCalledTimes(0);

			await act(async () => {
				root.render(
					<ToastProvider>
						<OverlayStackProvider>
							<NextPlayModals
								storyId="s-1"
								active
								assistantOpen={false}
								branchOpen={false}
								typoOpen={false}
								quickCard={null}
								versionNode={null}
								entityUnderlines
								onCloseBranch={() => {}}
								onCloseTypo={() => {}}
								onToggleEntityUnderlines={() => {}}
								onCloseQuickCard={() => {}}
								onOpenMemory={() => {}}
								onCloseVersion={() => {}}
								onSelectHead={() => {}}
								onToggleAssistant={toggleSpy}
							/>
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});

			await act(async () => {
				env.win.dispatchEvent({
					type: "keydown",
					ctrlKey: true,
					shiftKey: true,
					code: "KeyA",
					isComposing: false,
				});
			});
			expect(toggleSpy).toHaveBeenCalledTimes(1);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("工作台 5 签严格遵循 GLOSSARY 且支持故事设定快绑与打开助手按钮", async () => {
		expect(WORKBENCH_TABS.map((t) => [t.id, t.label])).toEqual([
			["memory", "记忆与状态"],
			["director", "导演"],
			["timeline", "时空"],
			["lore", "设定与写作"],
			["inspector", "检视器"],
		]);

		const wbHtml = renderToStaticMarkup(
			<ToastProvider>
				<OverlayStackProvider>
					<NextWorkbench
						storyId="s-1"
						storyTitle="雾港"
						headNodeId="n-1"
						open
						activeTab="lore"
						isDesktop
						isStreaming={false}
						settings={SAMPLE_SETTINGS}
						direction={null}
						onClose={() => {}}
						onSelectTab={() => {}}
						onSwitchHead={() => {}}
						onChangeMode={() => {}}
						onToggleStateLock={async () => {}}
						onOpenAssistant={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		expect(wbHtml).toContain("记忆与状态");
		expect(wbHtml).toContain("导演");
		expect(wbHtml).toContain("时空");
		expect(wbHtml).toContain("设定与写作");
		expect(wbHtml).toContain("检视器");
		expect(wbHtml).toContain("打开写作助手");
		expect(wbHtml).not.toContain(`${NEXT_TESTIDS.workbenchTabPrefix}assistant`);

		for (const forbidden of [
			"Swipe",
			"Raw",
			"Lore",
			"Codex",
			"MVU",
			"PromptPreset",
			"QuickReplies",
		]) {
			expect(wbHtml).not.toContain(forbidden);
		}

		const env = installMiniDom();
		vi.spyOn(api, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(api, "getPreset").mockResolvedValue(SAMPLE_PRESET_DETAIL);
		vi.spyOn(api, "listQuickReplies").mockResolvedValue(SAMPLE_QUICK_REPLIES);
		const applyPresetSpy = vi
			.spyOn(api, "applyStoryPreset")
			.mockResolvedValue(SAMPLE_PRESET_APPLY_RESULT);
		const getSettingsSpy = vi
			.spyOn(api, "getSettings")
			.mockResolvedValue(SAMPLE_SETTINGS);
		const updateQrSpy = vi
			.spyOn(api, "updateQuickReplySet")
			.mockResolvedValue(SAMPLE_QUICK_REPLIES.sets[0]);

		const mutatedSpy = vi.fn();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextWorkbenchLoreTab
							storyId="s-1"
							storyTitle="雾港"
							settings={SAMPLE_SETTINGS}
							lore={null}
							onChangeMode={() => {}}
							onQuickRepliesMutated={mutatedSpy}
						/>
					</ToastProvider>,
				);
			});

			await clickEl(byTestId(container, NEXT_TESTIDS.workbenchPresetApplyBtn));
			expect(applyPresetSpy).toHaveBeenCalledTimes(1);
			expect(getSettingsSpy).toHaveBeenCalledWith("s-1");

			await clickEl(
				byTestId(container, NEXT_TESTIDS.workbenchQuickReplyBindBtn),
			);
			expect(updateQrSpy).toHaveBeenCalledWith("qr-global", {
				scope: "story",
				scopeId: "s-1",
				enabled: true,
			});
			expect(mutatedSpy).toHaveBeenCalledTimes(1);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("四大资产工作室支持选择目标故事、作用域筛选与「绑定并应用到当前故事」", async () => {
		const env = installMiniDom();
		const store = createResourceStore({ defaultStaleTimeMs: 60_000 });
		const studioApi: AssetsApi = createAssetsApi(new HttpTransport());

		const stories: StoryView[] = [
			{
				id: "s-1",
				title: "雾港",
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-1",
			},
		];
		const loreRes: LoreLibraryListResponse = {
			libraries: [
				{
					id: "lore-1",
					name: "雾港风物",
					description: "港口",
					entries: [],
					ext: {},
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		};
		const transformRes: TextTransformListResponse = {
			transforms: [
				{
					id: "tr-1",
					name: "折叠推理",
					findRegex: "<think>.*?</think>",
					replaceString: "",
					trimStrings: [],
					placement: ["display"],
					disabled: false,
					displayOnly: true,
					promptOnly: false,
					minDepth: null,
					maxDepth: null,
					macroMode: 0,
					sortOrder: 0,
					ext: {},
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		};

		store.seed(STUDIO_RESOURCE_KEYS.stories, stories);
		store.seed(STUDIO_RESOURCE_KEYS.presets, SAMPLE_PRESETS);
		store.seed(STUDIO_RESOURCE_KEYS.quickReplies, SAMPLE_QUICK_REPLIES);
		store.seed(STUDIO_RESOURCE_KEYS.loreLibraries, loreRes);
		store.seed(STUDIO_RESOURCE_KEYS.textTransforms, transformRes);

		vi.spyOn(studioApi, "listStories").mockResolvedValue(stories);
		vi.spyOn(studioApi, "listPresets").mockResolvedValue(SAMPLE_PRESETS);
		vi.spyOn(studioApi, "getPreset").mockResolvedValue(SAMPLE_PRESET_DETAIL);
		const applyPresetSpy = vi
			.spyOn(studioApi, "applyStoryPreset")
			.mockResolvedValue(SAMPLE_PRESET_APPLY_RESULT);
		const updateQrSpy = vi
			.spyOn(studioApi, "updateQuickReplySet")
			.mockResolvedValue(SAMPLE_QUICK_REPLIES.sets[0]);
		vi.spyOn(studioApi, "listStoryLoreLibraries").mockResolvedValue({
			storyId: "s-1",
			links: [],
		});
		const bindLoreSpy = vi
			.spyOn(studioApi, "putStoryLoreLibraries")
			.mockResolvedValue({
				storyId: "s-1",
				links: [
					{
						storyId: "s-1",
						libraryId: "lore-1",
						enabled: true,
						priority: 0,
						updatedAt: "2026-01-01T00:00:00Z",
					},
				],
			});
		const updateTransformSpy = vi
			.spyOn(studioApi, "updateTextTransform")
			.mockResolvedValue(transformRes.transforms[0]);

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const wrap = (node: React.ReactNode) => (
			<MemoryRouter>
				<StudioDepsContext.Provider value={{ api: studioApi, store }}>
					<ToastProvider>{node}</ToastProvider>
				</StudioDepsContext.Provider>
			</MemoryRouter>
		);

		try {
			await act(async () => {
				root.render(wrap(<PromptPresetStudio />));
			});
			await clickEl(findFirstByClass(container, "studio-item"));
			await clickEl(byTestId(container, "studio-bind-story-btn"));
			expect(applyPresetSpy).toHaveBeenCalledWith(
				"s-1",
				expect.objectContaining({ name: "长篇悬疑预设" }),
			);

			await act(async () => {
				root.render(wrap(<QuickRepliesStudio />));
			});
			expect(byTestId(container, "studio-scope-filter")).toBeTruthy();
			await clickEl(findFirstByClass(container, "studio-item"));
			await clickEl(byTestId(container, "studio-bind-story-btn"));
			expect(updateQrSpy).toHaveBeenCalledWith(
				"qr-global",
				expect.objectContaining({
					scope: "story",
					scopeId: "s-1",
					enabled: true,
				}),
			);

			await act(async () => {
				root.render(wrap(<LoreLibrariesStudio />));
			});
			await clickEl(findFirstByClass(container, "studio-item"));
			await clickEl(byTestId(container, "studio-bind-story-btn"));
			expect(bindLoreSpy).toHaveBeenCalledWith("s-1", {
				libraryId: "lore-1",
				enabled: true,
				priority: 0,
			});

			await act(async () => {
				root.render(wrap(<TextTransformsStudio />));
			});
			expect(byTestId(container, "studio-scope-filter")).toBeTruthy();
			await clickEl(findFirstByClass(container, "studio-item"));
			await clickEl(byTestId(container, "studio-bind-story-btn"));
			expect(updateTransformSpy).toHaveBeenCalledWith("tr-1", {
				disabled: false,
				ext: { storyIds: ["s-1"] },
			});
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});
});
