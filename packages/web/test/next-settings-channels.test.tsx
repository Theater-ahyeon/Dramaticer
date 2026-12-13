import { readFileSync } from "node:fs";
import type { ChannelsUpdateRequest, ChannelsView } from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import {
	NextOnboardingWizard,
	isOnboardingNeeded,
} from "../src/shell/NextOnboardingWizard";
import { NextSettingsChannelsSection } from "../src/shell/NextSettingsChannelsSection";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import {
	CHANNEL_PROVIDER_TEMPLATES,
	classifyProbeDiagnostic,
} from "../src/shell/channels-helpers";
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
	dispatchEvent(event: {
		type: string;
		target?: unknown;
		currentTarget?: unknown;
		bubbles?: boolean;
		cancelable?: boolean;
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
		location: { search: "?ui=next", pathname: "/settings" },
		innerWidth: 1440,
		innerHeight: 900,
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => true,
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
	});
}

async function toggleCheckbox(
	el: MiniElement,
	checked: boolean,
): Promise<void> {
	await act(async () => {
		el.checked = checked;
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		if (onChange) {
			onChange({ target: el, currentTarget: el });
		}
		await Promise.resolve();
	});
}

const EMPTY_CHANNELS: ChannelsView = {
	channels: [],
	models: [],
	embeddings: [],
	reranker: null,
	roles: { writer: null, settler: null, planner: null, judge: null },
	configuredRoles: {},
	warnings: [],
};

const SEEDED_CHANNELS: ChannelsView = {
	channels: [
		{
			id: "deepseek",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:4101/v1",
			apiKeyEnv: "DRAMATICER_KEY_DEEPSEEK",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1000,
			timeoutMs: 300_000,
			cacheRetention: "short",
			autoContinueOnTruncation: false,
		},
	],
	models: [
		{
			alias: "main",
			id: "deepseek-chat",
			contextWindow: 131_072,
			maxTokens: 8_192,
			reasoning: false,
			enabled: true,
			channels: ["deepseek"],
			probe: null,
			fallback: null,
		},
		{
			alias: "background",
			id: "deepseek-chat",
			contextWindow: 131_072,
			maxTokens: 4_096,
			reasoning: false,
			enabled: true,
			channels: ["deepseek"],
			probe: null,
			fallback: null,
		},
	],
	embeddings: [],
	reranker: null,
	roles: {
		writer: "main",
		settler: "background",
		planner: "background",
		judge: "background",
	},
	configuredRoles: {
		writer: "main",
		settler: "background",
		planner: "background",
		judge: "background",
	},
	warnings: [],
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W0-M1 渠道管理 CRUD、模型拉取与首次运行引导向导", () => {
	it("NextSettingsView 彻底移除 AudioBgmStudio 且挂载模型渠道管理区块", () => {
		const settingsSrc = readFileSync(
			new URL("../src/shell/NextSettingsView.tsx", import.meta.url),
			"utf8",
		);
		expect(settingsSrc).not.toContain("AudioBgmStudio");
		expect(settingsSrc).not.toContain("audio-bgm");
		expect(settingsSrc).toContain("NextSettingsChannelsSection");

		const html = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active={false}>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.settingsGroupModels}"`);
		expect(html).not.toContain("AudioBgmStudio");
		expect(html).not.toContain("语音与 BGM 工坊");
	});

	it("支持新增渠道、保存密钥（不回显）、拉取并筛选模型、调整回落顺序、保存配置与连通测试", async () => {
		const dom = installMiniDom();
		const container = dom.doc.createElement("div");
		dom.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const saveKeySpy = vi
			.spyOn(api, "saveChannelKey")
			.mockResolvedValue(undefined);
		const listModelsSpy = vi
			.spyOn(api, "listChannelModels")
			.mockResolvedValue(["gpt-4o", "gpt-4o-mini", "deepseek-chat"]);
		const updateChannelsSpy = vi
			.spyOn(api, "updateChannels")
			.mockImplementation(async (req: ChannelsUpdateRequest) => ({
				channels: Object.entries(req.channels).map(([id, ch]) => ({
					id,
					api: ch.api,
					baseUrl: ch.baseUrl,
					apiKeyEnv: ch.apiKeyEnv || null,
					apiKeySet: true,
					requestsPerMinute: ch.requestsPerMinute,
					maxRetries: ch.maxRetries,
					retryBaseDelayMs: ch.retryBaseDelayMs,
					timeoutMs: ch.timeoutMs,
					cacheRetention: ch.cacheRetention ?? "short",
					autoContinueOnTruncation: ch.autoContinueOnTruncation === true,
				})),
				models: Object.entries(req.models).map(([alias, m]) => ({
					alias,
					id: m.id,
					contextWindow: m.contextWindow,
					maxTokens: m.maxTokens,
					reasoning: m.reasoning,
					enabled: m.enabled,
					channels: m.channels,
					probe: null,
					fallback: null,
				})),
				embeddings: [],
				reranker: null,
				roles: {
					writer: req.roles.writer ?? "main",
					settler: req.roles.settler ?? "background",
					planner: req.roles.planner ?? "background",
					judge: req.roles.judge ?? "background",
				},
				configuredRoles: req.roles,
				warnings: [],
			}));
		const probeSpy = vi.spyOn(api, "probeChannel").mockResolvedValue({
			alias: "main",
			channel: "openai",
			probe: {
				probedAt: "2026-12-13T00:00:00Z",
				channel: "openai",
				modelId: "gpt-4o",
				streaming: "streaming",
				functionCalling: "supported",
				thinking: "unsupported",
				prefill: "supported",
				usage: "supported",
				cacheStats: "unsupported",
				structuredOutput: "function-call",
				notes: ["正文增量 4 个"],
			},
		});
		vi.spyOn(api, "getChannels").mockResolvedValue(SEEDED_CHANNELS);

		try {
			const onChannelsChange = vi.fn();
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextSettingsChannelsSection
							channels={SEEDED_CHANNELS}
							onChannelsChange={onChannelsChange}
						/>
					</ToastProvider>,
				);
			});

			// 1. 添加 OpenAI 渠道
			await changeEl(
				byTestId(container, NEXT_TESTIDS.channelsTemplateSelect),
				"openai",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.channelsAddBtn));
			expect(byTestId(container, NEXT_TESTIDS.channelsIdInput).value).toBe(
				"openai",
			);

			// 2. 保存密钥并清空输入，确保不回显明文
			await changeEl(
				byTestId(container, NEXT_TESTIDS.channelsKeyInput),
				"sk-secret-openai-999",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.channelsSaveKeyBtn));
			expect(saveKeySpy).toHaveBeenCalledWith(
				"DRAMATICER_KEY_OPENAI",
				"sk-secret-openai-999",
			);
			expect(byTestId(container, NEXT_TESTIDS.channelsKeyInput).value).toBe("");
			expect(container.textContent).not.toContain("sk-secret-openai-999");
			expect(
				byTestId(container, NEXT_TESTIDS.channelsKeyStatus).textContent,
			).toContain("密钥已加密保存");

			// 3. 拉取远端模型并筛选选择
			await clickEl(byTestId(container, NEXT_TESTIDS.channelsFetchModelsBtn));
			const openaiTpl = CHANNEL_PROVIDER_TEMPLATES.find(
				(t) => t.id === "openai",
			);
			expect(listModelsSpy).toHaveBeenCalledWith({
				api: "openai-completions",
				baseUrl: openaiTpl?.baseUrl,
				apiKeyEnv: "DRAMATICER_KEY_OPENAI",
			});
			await changeEl(
				byTestId(container, NEXT_TESTIDS.channelsModelSearchInput),
				"gpt-4o",
			);
			const picker = byTestId(container, NEXT_TESTIDS.channelsModelPicker);
			expect(picker.options.map((o) => o.value)).toEqual([
				"gpt-4o",
				"gpt-4o-mini",
			]);
			await changeEl(picker, "gpt-4o");
			await changeEl(
				byTestId(container, NEXT_TESTIDS.channelsUtilityModelInput),
				"gpt-4o-mini",
			);

			// 4. 调整回落顺序，使 openai 排在首位
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.channelsFallbackUpPrefix}openai`),
			);

			// 5. 停用再启用，并保存配置
			const enabledToggle = byTestId(
				container,
				NEXT_TESTIDS.channelsEnabledToggle,
			);
			await toggleCheckbox(enabledToggle, false);
			await toggleCheckbox(enabledToggle, true);
			await clickEl(byTestId(container, NEXT_TESTIDS.channelsSaveBtn));
			expect(updateChannelsSpy).toHaveBeenCalledTimes(1);
			const savedReq = updateChannelsSpy.mock.calls[0]?.[0];
			expect(savedReq?.models.main?.id).toBe("gpt-4o");
			expect(savedReq?.models.background?.id).toBe("gpt-4o-mini");
			expect(savedReq?.models.main?.channels).toEqual(["openai", "deepseek"]);
			expect(onChannelsChange).toHaveBeenCalled();

			// 6. 连通测试
			await clickEl(byTestId(container, NEXT_TESTIDS.channelsProbeBtn));
			expect(probeSpy).toHaveBeenCalledWith({
				alias: "main",
				channel: "openai",
			});
			const probeBox = byTestId(container, NEXT_TESTIDS.channelsProbeResult);
			expect(probeBox.getAttribute("data-probe-kind")).toBe("ok");
			expect(probeBox.textContent).toContain("连通正常");
		} finally {
			await act(async () => {
				root.unmount();
			});
			dom.restore();
		}
	});

	it("连通测试诊断明确区分网络、鉴权 401/403、额度/限流 429 与流式中断", () => {
		expect(
			classifyProbeDiagnostic({
				error: new Error("密钥被拒绝（401/403），请检查密钥是否正确"),
			}).kind,
		).toBe("auth");
		expect(
			classifyProbeDiagnostic({
				error: new Error("HTTP 429 rate limit exceeded: quota exhausted"),
			}).kind,
		).toBe("quota");
		expect(
			classifyProbeDiagnostic({
				error: new Error("fetch failed: ECONNREFUSED 127.0.0.1:11434"),
			}).kind,
		).toBe("network");
		expect(
			classifyProbeDiagnostic({
				error: new Error("stream premature close interrupted"),
			}).kind,
		).toBe("stream");
		expect(
			classifyProbeDiagnostic({
				result: {
					alias: "main",
					channel: "relay",
					probe: {
						probedAt: "2026-12-13T00:00:00Z",
						channel: "relay",
						modelId: "gpt-4o",
						streaming: "buffered",
						functionCalling: "supported",
						thinking: "unsupported",
						prefill: "unsupported",
						usage: "supported",
						cacheStats: "unsupported",
						structuredOutput: "function-call",
						notes: ["假流式"],
					},
				},
			}).kind,
		).toBe("stream");
	});

	it("isOnboardingNeeded 判断逻辑与 3 步首次引导向导（可跳过体验 Demo、可完成配置）", async () => {
		expect(isOnboardingNeeded(null)).toBe(false);
		expect(isOnboardingNeeded(EMPTY_CHANNELS)).toBe(true);
		const firstSeedChannel = SEEDED_CHANNELS.channels[0];
		if (!firstSeedChannel) throw new Error("missing seeded channel");
		expect(
			isOnboardingNeeded({
				...SEEDED_CHANNELS,
				channels: [{ ...firstSeedChannel, apiKeySet: false }],
			}),
		).toBe(true);
		expect(isOnboardingNeeded(SEEDED_CHANNELS)).toBe(false);

		const dom = installMiniDom();
		const container = dom.doc.createElement("div");
		dom.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const saveKeySpy = vi
			.spyOn(api, "saveChannelKey")
			.mockResolvedValue(undefined);
		const listModelsSpy = vi
			.spyOn(api, "listChannelModels")
			.mockResolvedValue(["deepseek-chat", "deepseek-reasoner"]);
		const updateChannelsSpy = vi
			.spyOn(api, "updateChannels")
			.mockResolvedValue(SEEDED_CHANNELS);
		const probeSpy = vi.spyOn(api, "probeChannel").mockResolvedValue({
			alias: "main",
			channel: "deepseek",
			probe: {
				probedAt: "2026-12-13T00:00:00Z",
				channel: "deepseek",
				modelId: "deepseek-chat",
				streaming: "streaming",
				functionCalling: "supported",
				thinking: "unsupported",
				prefill: "supported",
				usage: "supported",
				cacheStats: "unsupported",
				structuredOutput: "function-call",
				notes: [],
			},
		});

		try {
			const onClose = vi.fn();
			const onComplete = vi.fn();
			const onPlayDemo = vi.fn();

			await act(async () => {
				root.render(
					<ToastProvider>
						<OverlayStackProvider active>
							<NextOnboardingWizard
								open
								channels={EMPTY_CHANNELS}
								onClose={onClose}
								onComplete={onComplete}
								onPlayDemo={onPlayDemo}
							/>
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});

			// 可随时跳过并触发 0-LLM Demo
			expect(
				byTestId(container, NEXT_TESTIDS.wizardStepIndicator).textContent,
			).toContain("选择服务商");
			await clickEl(byTestId(container, NEXT_TESTIDS.wizardDemoBtn));
			expect(onClose).toHaveBeenCalledTimes(1);
			expect(onPlayDemo).toHaveBeenCalledTimes(1);

			// 走完 3 步流程：Step 1 -> Step 2 -> Step 3 -> 完成
			onClose.mockClear();
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.wizardProviderPrefix}deepseek`),
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.wizardNextBtn));
			expect(
				byTestId(container, NEXT_TESTIDS.wizardStepIndicator).textContent,
			).toContain("填入 API Key 与模型");

			await changeEl(
				byTestId(container, NEXT_TESTIDS.wizardKeyInput),
				"sk-wizard-ds-1",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.wizardFetchModelsBtn));
			expect(saveKeySpy).toHaveBeenCalledWith(
				"DRAMATICER_KEY_DEEPSEEK",
				"sk-wizard-ds-1",
			);
			expect(listModelsSpy).toHaveBeenCalled();

			await clickEl(byTestId(container, NEXT_TESTIDS.wizardNextBtn));
			expect(updateChannelsSpy).toHaveBeenCalledTimes(1);
			expect(
				byTestId(container, NEXT_TESTIDS.wizardStepIndicator).textContent,
			).toContain("测试连通并开始");

			await clickEl(byTestId(container, NEXT_TESTIDS.wizardProbeBtn));
			expect(probeSpy).toHaveBeenCalledWith({
				alias: "main",
				channel: "deepseek",
			});
			expect(
				byTestId(container, NEXT_TESTIDS.wizardProbeResult).getAttribute(
					"data-probe-kind",
				),
			).toBe("ok");

			await clickEl(byTestId(container, NEXT_TESTIDS.wizardFinishBtn));
			expect(onComplete).toHaveBeenCalledWith(SEEDED_CHANNELS);
			expect(onClose).toHaveBeenCalled();
			expect(queryTestId(container, NEXT_TESTIDS.wizardDialog)).not.toBeNull();
		} finally {
			await act(async () => {
				root.unmount();
			});
			dom.restore();
		}
	});
});
