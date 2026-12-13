import { readFileSync } from "node:fs";
import {
	DEFAULT_IMAGE_CONFIG,
	type FloorRenderView,
	type StoryBootstrapView,
	type StoryPath,
	type StoryPathNode,
	type StorySandboxHostBootstrapView,
	type TurnCompletedPayload,
} from "@dramaticer/protocol";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import { createPlayPathPaginator } from "../src/lib/play-path-paging";
import { createStreamingStore } from "../src/lib/streaming-store";
import { ToastProvider } from "../src/lib/toast";
import { StorySandboxContextProvider } from "../src/sandbox/story-sandbox-context";
import { NextFloorList } from "../src/shell/NextFloorList";
import {
	NextCompanionStageSlot,
	NextHeavyCardSlot,
} from "../src/shell/NextPlayStageExtras";
import { NextStreamingSection } from "../src/shell/NextStreamingSection";
import {
	type PlayActionContext,
	addFloorCandidateAction,
	switchFloorCandidateAction,
} from "../src/shell/play-actions";
import { executePlayTurnStream } from "../src/shell/play-controller";
import { NEXT_TESTIDS } from "../src/shell/testids";
import { createStoryUndoStack } from "../src/shell/undo-stack";
import { usePlaySession } from "../src/shell/usePlaySession";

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
}

class MiniElement extends MiniNode {
	tagName: string;
	attributes = new Map<string, string>();
	dataset: Record<string, string> = {};
	style: Record<string, string> & {
		setProperty: (k: string, v: string) => void;
		removeProperty: (k: string) => void;
	};
	disabled = false;
	className = "";
	id = "";
	contentWindow: unknown = null;
	private listeners = new Map<string, Set<EventListener>>();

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
	blur(): void {}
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
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/stories/s-1/play" },
		innerWidth: 1440,
		innerHeight: 900,
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => true,
		matchMedia: mediaStub,
		getComputedStyle: computedStyleStub,
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		requestAnimationFrame: (cb: (t: number) => void) =>
			globalThis.setTimeout(() => cb(Date.now()), 0),
		cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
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
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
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

const noop = () => {};

function makeFloorListProps(
	overrides?: Partial<Parameters<typeof NextFloorList>[0]>,
) {
	return {
		nodes: [],
		floorMetaById: new Map(),
		entityMatcher: compileEntityMatcher([]),
		entityUnderlines: false,
		stageMode: "book" as const,
		userAvatarUrl: null,
		isMobile: false,
		focusedNodeId: null,
		inlineEditNodeId: null,
		replaceSession: null,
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
		...overrides,
	};
}

describe("W0-M4: 富文本楼层、思考流、多模态图片、真实 Swipe/重写与切故事中止", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("渲染 Markdown、BlockContent（含 <thinking>/<选项>）、data-raw-start/end、attachments 与 node.images", () => {
		const nodes: readonly StoryPathNode[] = [
			{
				id: "n-user",
				storyId: "s-1",
				parentId: null,
				role: "user",
				raw: "请看这张 **线稿**",
				createdAt: "2026-01-01T00:00:00Z",
				images: [],
				attachments: [
					{
						id: "att-1",
						mediaBlobId: "blob-1",
						mimeType: "image/png",
						url: "/api/media/blobs/blob-1",
						filename: "sketch.png",
					},
				],
			},
			{
				id: "n-ai",
				storyId: "s-1",
				parentId: "n-user",
				role: "assistant",
				raw: "<thinking>先铺垫氛围</thinking>雨夜中，**沈青**递出`青铜钥匙`。\n<选项>\n接过钥匙\n转身离开\n</选项>",
				createdAt: "2026-01-01T00:01:00Z",
				candidateCount: 2,
				candidateIndex: 2,
				images: [
					{
						id: "img-1",
						nodeId: "n-ai",
						ordinal: 0,
						status: "done",
						url: "/api/images/img-1",
						width: 512,
						height: 512,
						error: null,
						insertAfterParagraph: null,
						title: "雨夜铜匙",
						prompt: "rainy night key",
						negativePrompt: null,
						workflowId: "wf-1",
						seed: 42,
					},
				],
			},
		];

		const html = renderToStaticMarkup(
			<NextFloorList
				{...makeFloorListProps({
					nodes,
					storyId: "s-1",
				})}
			/>,
		);

		// Markdown + BlockContent
		expect(html).toContain("<strong>线稿</strong>");
		expect(html).toContain("<strong>沈青</strong>");
		expect(html).toContain('<code class="next-md-inline-code">青铜钥匙</code>');
		expect(html).toContain('<details class="block block-thinking"');
		expect(html).toContain("先铺垫氛围");
		expect(html).toContain('class="block block-options"');
		expect(html).toContain("接过钥匙");
		// data-raw-start/end preserved for local rewrite
		expect(html).toContain("data-raw-start=");
		expect(html).toContain("data-raw-end=");
		// User attachment & AI image
		expect(html).toContain("/api/media/blobs/blob-1");
		expect(html).toContain("/api/images/img-1");
		expect(html).toContain("雨夜铜匙");
		// Inline prev/next swipe buttons + badge
		expect(html).toContain(
			`data-testid="${NEXT_TESTIDS.floorSwipePrevPrefix}n-ai"`,
		);
		expect(html).toContain(
			`data-testid="${NEXT_TESTIDS.floorSwipeBadgePrefix}n-ai"`,
		);
		expect(html).toContain(
			`data-testid="${NEXT_TESTIDS.floorSwipeNextPrefix}n-ai"`,
		);
		expect(html).toContain("2/2");
	});

	it("根楼层 floorZero (parentId === null) 禁用重写与新增版本按钮且动作拒绝", async () => {
		const floorZero: StoryPathNode = {
			id: "n-0",
			storyId: "s-1",
			parentId: null,
			role: "assistant",
			raw: "开场白：雾气漫过石桥。",
			createdAt: "2026-01-01T00:00:00Z",
			images: [],
		};
		const html = renderToStaticMarkup(
			<NextFloorList {...makeFloorListProps({ nodes: [floorZero] })} />,
		);
		expect(html).toMatch(
			new RegExp(
				`disabled=""[^>]*data-testid="${NEXT_TESTIDS.floorRerollBtn}"|data-testid="${NEXT_TESTIDS.floorRerollBtn}"[^>]*disabled=""`,
			),
		);
		expect(html).toMatch(
			new RegExp(
				`disabled=""[^>]*data-testid="${NEXT_TESTIDS.floorAddCandidateBtn}"|data-testid="${NEXT_TESTIDS.floorAddCandidateBtn}"[^>]*disabled=""`,
			),
		);

		const regenSpy = vi.spyOn(api, "streamRegenerate");
		const toast = vi.fn();
		const paginator = createPlayPathPaginator({
			getPath: async () => ({
				storyId: "s-1",
				headNodeId: "n-0",
				nodes: [floorZero],
				hasMore: false,
			}),
			formatError: String,
			onStateChange: () => {},
		});
		const ctx: PlayActionContext = {
			storyId: "s-1",
			paginator,
			undoStack: createStoryUndoStack(),
			toast,
			getPath: () => null,
			getSettings: () => null,
			setSettings: () => {},
			isStreaming: () => false,
		};
		await addFloorCandidateAction(ctx, floorZero);
		expect(regenSpy).not.toHaveBeenCalled();
		expect(toast).toHaveBeenCalledWith(expect.stringContaining("第 0 楼"));
	});

	it("NextStreamingSection 渲染流式 thinking 折叠预览，且不阻塞 breathing placeholder", () => {
		const store = createStreamingStore();
		store.set({
			mode: "fast",
			said: "你好",
			rawSaid: "你好",
			pushLabel: null,
			text: "",
			thinking: "思考片段内容",
			blocks: null,
			stages: [],
			checks: [],
			error: null,
			runId: "r-1",
			streamId: "st-1",
		});
		const html = renderToStaticMarkup(
			<NextStreamingSection
				streamingStore={store}
				lastPersistedUserText="你好"
			/>,
		);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.streamingThinking}"`);
		expect(html).toContain("思考片段内容");
		expect(html).toContain(
			`data-testid="${NEXT_TESTIDS.breathingPlaceholder}"`,
		);
		store.dispose();
	});

	it("NextHeavyCardSlot 挂载真实 StorySandboxHost（无硬编码 stub srcDoc），且 NextCompanionStageSlot 在 visualStageEnabled=false 时不渲染", async () => {
		const stageExtrasSrc = readFileSync(
			new URL("../src/shell/NextPlayStageExtras.tsx", import.meta.url),
			"utf8",
		);
		expect(stageExtrasSrc).not.toContain("<!doctype html>");
		expect(stageExtrasSrc).toContain("StorySandboxHost");

		const companionHtml = renderToStaticMarkup(
			<NextCompanionStageSlot
				open={true}
				visualStageEnabled={false}
				sceneTitle="测试"
				cast={[]}
				hasVisualAssets={false}
				lastFloorRaw={null}
			/>,
		);
		expect(companionHtml).toBe("");

		const env = installMiniDom();
		try {
			const bootstrapView: StorySandboxHostBootstrapView = {
				storyId: "s-1",
				enabled: true,
				renderer: "st-card-sandbox",
				characterName: "银麒",
				permissions: [],
				allowedDomainGroups: { media: [], cdn: [], api: [] },
				grantedCapabilities: [],
				allowDynamicEval: false,
				bootNonce: "nonce-1",
				headNodeId: "n-1",
				headRevision: 1,
				storageQuotaBytes: 65536,
				mvuState: {},
				nativeProjection: {},
				floorsWindow: [],
				loreEntries: [],
				events: {},
				vendorAssetUrls: {
					jqueryJs: "/vendor/jquery.js",
					lodashJs: "/vendor/lodash.js",
					toastrJs: "/vendor/toastr.js",
					toastrCss: "/vendor/toastr.css",
				},
				storyAssets: [],
				inlineScripts: [],
				storageSnapshot: { local: {}, session: {} },
			};
			vi.spyOn(api, "getStorySandboxHost").mockResolvedValue(bootstrapView);
			vi.spyOn(api, "getStorySandbox").mockResolvedValue({
				storyId: "s-1",
				allowedDomains: [],
				allowedDomainGroups: { media: [], cdn: [], api: [] },
				detectedDomains: [],
				detectedDomainSuggestions: [],
				grantedCapabilities: [],
				allowDynamicEval: false,
				sandboxEnabled: true,
				hasCardFrontend: true,
				regexRuleCount: 0,
				renderers: [],
			});

			await import("../src/sandbox/StorySandboxHost");
			const container = env.doc.createElement("div");
			env.doc.body.appendChild(container);
			const root = createRoot(container as unknown as Element);

			await act(async () => {
				root.render(
					<MemoryRouter initialEntries={["/stories/s-1/play"]}>
						<ToastProvider>
							<StorySandboxContextProvider storyId="s-1">
								<NextHeavyCardSlot
									storyId="s-1"
									active={true}
									open={true}
									hasCardFrontend={true}
									onClose={noop}
								/>
							</StorySandboxContextProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				await new Promise((r) => setTimeout(r, 30));
			});

			const hostNodes = findElements(
				env.doc.body,
				(el) => el.getAttribute("data-testid") === "story-sandbox-host",
			);
			expect(hostNodes.length).toBe(1);
			const iframes = findElements(
				env.doc.body,
				(el) => el.tagName === "IFRAME",
			);
			expect(iframes.length).toBe(1);
			expect(iframes[0]?.getAttribute("sandbox")).toBe("allow-scripts");
			expect(iframes[0]?.getAttribute("sandbox")).not.toContain(
				"allow-same-origin",
			);

			await act(async () => {
				root.unmount();
			});
		} finally {
			env.restore();
		}
	});

	it("楼层渲染器激活时按需懒加载 FloorFrame，严禁 allow-same-origin", async () => {
		const env = installMiniDom();
		try {
			const aiNode: StoryPathNode = {
				id: "n-render",
				storyId: "s-1",
				parentId: "n-u0",
				role: "assistant",
				raw: "原文保持不变",
				createdAt: "2026-01-01T00:00:01Z",
				images: [],
			};
			const floorRender: FloorRenderView = {
				nodeId: "n-render",
				renderer: "card-renderer",
				name: "状态面板渲染器",
				html: "<div class='card-panel'>HP: 100</div>",
				script: null,
				style: null,
				permissions: [],
				failures: [],
			};
			await import("../src/components/chat/FloorFrame");
			const container = env.doc.createElement("div");
			env.doc.body.appendChild(container);
			const root = createRoot(container as unknown as Element);

			await act(async () => {
				root.render(
					<MemoryRouter initialEntries={["/stories/s-1/play"]}>
						<ToastProvider>
							<StorySandboxContextProvider storyId="s-1">
								<NextFloorList
									{...makeFloorListProps({
										nodes: [aiNode],
										storyId: "s-1",
										floorRendersById: new Map([["n-render", floorRender]]),
									})}
								/>
							</StorySandboxContextProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await new Promise((r) => setTimeout(r, 30));
			});
			await act(async () => {
				await new Promise((r) => setTimeout(r, 30));
			});

			const frameWrapper = findElements(
				env.doc.body,
				(el) =>
					el.getAttribute("data-testid") ===
					`${NEXT_TESTIDS.floorFramePrefix}n-render`,
			);
			expect(frameWrapper.length).toBe(1);
			const iframes = findElements(
				env.doc.body,
				(el) => el.tagName === "IFRAME",
			);
			expect(iframes.length).toBe(1);
			expect(iframes[0]?.getAttribute("sandbox")).toBe("allow-scripts");
			expect(iframes[0]?.getAttribute("sandbox")).not.toContain(
				"allow-same-origin",
			);

			await act(async () => {
				root.unmount();
			});
		} finally {
			env.restore();
		}
	});

	it("executePlayTurnStream 上传图片附件并传 attachmentMediaIds（不转成 [附件:] 文本），addFloorCandidateAction 走 streamRegenerate 且支持行内切换候选", async () => {
		const uploadSpy = vi.spyOn(api, "uploadMediaBlob").mockResolvedValue({
			blob: {
				id: "blob-img-1",
				sha256: "a".repeat(64),
				mimeType: "image/png",
				kind: "attachment",
				byteSize: 10,
				filename: "photo.png",
				createdAt: "2026-01-01T00:00:00Z",
			},
			url: "/api/media/blobs/blob-img-1",
		});

		const assistantNode1: StoryPathNode = {
			id: "n-a1",
			storyId: "s-1",
			parentId: "n-u1",
			role: "assistant",
			raw: "版本一",
			createdAt: "2026-01-01T00:00:01Z",
			images: [],
			candidateCount: 1,
			candidateIndex: 1,
		};
		const userNode1: StoryPathNode = {
			id: "n-u1",
			storyId: "s-1",
			parentId: null,
			role: "user",
			raw: "描述画面",
			createdAt: "2026-01-01T00:00:00Z",
			images: [],
			attachments: [
				{
					id: "att-1",
					mediaBlobId: "blob-img-1",
					mimeType: "image/png",
					url: "/api/media/blobs/blob-img-1",
					filename: "photo.png",
				},
			],
		};

		const streamTurnSpy = vi
			.spyOn(api, "streamTurn")
			.mockImplementation(async function* () {
				yield {
					event: "turn.started",
					data: {
						storyId: "s-1",
						userNodeId: "n-u1",
						runId: null,
						streamId: "st-1",
					},
				};
				yield {
					event: "turn.completed",
					data: {
						storyId: "s-1",
						userNode: userNode1,
						node: assistantNode1,
						blocks: [],
						stateDiffs: [],
						plotNotes: [],
						usage: {
							promptTokens: 10,
							completionTokens: 5,
							totalTokens: 15,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						trace: {} as TurnCompletedPayload["trace"],
						firstTokenMs: 12,
						headRevision: 2,
					},
				};
			});

		const streamingStore = createStreamingStore();
		const paginator = createPlayPathPaginator({
			getPath: async () => ({
				storyId: "s-1",
				headNodeId: null,
				nodes: [],
				hasMore: false,
			}),
			formatError: String,
			onStateChange: () => {},
		});
		paginator.seed("s-1", {
			storyId: "s-1",
			headNodeId: null,
			headRevision: 0,
			nodes: [],
			hasMore: false,
		});

		const ok = await executePlayTurnStream({
			storyId: "s-1",
			mode: "fast",
			text: "描述画面",
			attachments: [
				{
					id: "c-1",
					name: "photo.png",
					mimeType: "image/png",
					dataUrl: "data:image/png;base64,AAAA",
				},
			],
			headNodeId: null,
			headRevision: 0,
			signal: new AbortController().signal,
			streamingStore,
			paginator,
			onFloorMeta: () => {},
			onCompleted: () => {},
			onRetry: () => {},
		});

		expect(ok).toBe(true);
		expect(uploadSpy).toHaveBeenCalledWith({
			contentBase64: "AAAA",
			mimeType: "image/png",
			kind: "attachment",
			filename: "photo.png",
		});
		expect(streamTurnSpy).toHaveBeenCalledWith(
			"s-1",
			expect.objectContaining({
				text: "描述画面",
				attachmentMediaIds: ["blob-img-1"],
			}),
			expect.any(AbortSignal),
		);
		expect(paginator.state.data?.nodes[0]?.attachments?.[0]?.mediaBlobId).toBe(
			"blob-img-1",
		);

		// Now verify addFloorCandidateAction uses streamRegenerate (not swipeNode)
		const swipeSpy = vi.spyOn(api, "swipeNode");
		const regenSpy = vi
			.spyOn(api, "streamRegenerate")
			.mockImplementation(async function* () {
				yield {
					event: "thinking.delta",
					data: { delta: "重算思路" },
				};
				yield {
					event: "text.delta",
					data: { delta: "版本二" },
				};
				yield {
					event: "turn.completed",
					data: {
						storyId: "s-1",
						userNode: userNode1,
						node: {
							...assistantNode1,
							id: "n-a2",
							raw: "版本二",
						},
						blocks: [],
						stateDiffs: [],
						plotNotes: [],
						usage: {
							promptTokens: 10,
							completionTokens: 6,
							totalTokens: 16,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						trace: {} as TurnCompletedPayload["trace"],
						firstTokenMs: 10,
						headRevision: 3,
					},
				};
			});

		const ctx: PlayActionContext = {
			storyId: "s-1",
			paginator,
			undoStack: createStoryUndoStack(),
			toast: vi.fn(),
			getPath: () => paginator.state.data,
			getSettings: () => null,
			setSettings: () => {},
			isStreaming: () => false,
			streamingStore,
		};
		await addFloorCandidateAction(ctx, assistantNode1);
		expect(swipeSpy).not.toHaveBeenCalled();
		expect(regenSpy).toHaveBeenCalledWith(
			"n-a1",
			expect.objectContaining({ expectedHeadId: "n-a1" }),
			undefined,
		);
		expect(paginator.state.data?.headNodeId).toBe("n-a2");
		expect(paginator.state.data?.nodes.at(-1)?.candidateCount).toBe(2);

		// Verify inline swipe prev switches back to candidate #1 via getNodeCandidates + setHead
		vi.spyOn(api, "getNodeCandidates").mockResolvedValue({
			nodeId: "n-a2",
			parentId: "n-u1",
			storyId: "s-1",
			total: 2,
			offset: 0,
			limit: 1,
			candidates: [
				{
					id: "n-a1",
					parentId: "n-u1",
					role: "assistant",
					createdAt: "2026-01-01T00:00:01Z",
					preview: "版本一",
					hasChildren: false,
					childCount: 0,
					latestLeafId: "n-a1",
					isHead: false,
				},
			],
		});
		const switchedPath: StoryPath = {
			storyId: "s-1",
			headNodeId: "n-a1",
			headRevision: 4,
			nodes: [
				userNode1,
				{ ...assistantNode1, candidateCount: 2, candidateIndex: 1 },
			],
			hasMore: false,
		};
		const setHeadSpy = vi.spyOn(api, "setHead").mockResolvedValue(switchedPath);
		await switchFloorCandidateAction(
			ctx,
			{ ...assistantNode1, id: "n-a2", candidateCount: 2, candidateIndex: 2 },
			-1,
		);
		expect(setHeadSpy).toHaveBeenCalledWith("s-1", "n-a1", {
			expectedRevision: 3,
		});
		expect(paginator.state.data?.headNodeId).toBe("n-a1");
		streamingStore.dispose();
	});

	it("切换故事时立即中止在途 SSE 流并清空 streamingStore，绝不泄露旧 token 到新故事", async () => {
		const env = installMiniDom();
		try {
			const makeBoot = (id: string): StoryBootstrapView => ({
				story: {
					id,
					title: `故事-${id}`,
					createdAt: "2026-01-01T00:00:00Z",
					headNodeId: null,
					headRevision: 0,
				},
				path: {
					storyId: id,
					headNodeId: null,
					headRevision: 0,
					nodes: [],
					hasMore: false,
				},
				floors: { storyId: id, headNodeId: null, floors: [] },
				activeTurn: {
					storyId: id,
					active: false,
					status: "idle",
					runId: null,
					deepRunId: null,
					userNodeId: null,
					mode: null,
					lastSeq: 0,
					firstSeq: 0,
					startedAt: null,
					firstTokenMs: null,
					finishedAt: null,
				},
				settings: {
					storyId: id,
					turnMode: "fast",
					budgetTokens: 4096,
					structuredOutput: "text-tags",
					viewpoint: "third",
					temperature: 0.7,
					reasoning: "off",
					imageConfig: DEFAULT_IMAGE_CONFIG,
				} as unknown as StoryBootstrapView["settings"],
				features: {
					storyId: id,
					profile: "next-gen-native",
					switches: {},
				} as unknown as StoryBootstrapView["features"],
				plugins: {
					storyId: id,
					profileId: "next-gen-native",
					scopeRevision: 1,
					profiles: [],
					plugins: [],
					options: {},
					loreMigration: {
						hasLegacyPlugins: false,
						migratedAt: null,
						summary: null,
					} as unknown as StoryBootstrapView["plugins"]["loreMigration"],
				},
				dock: {
					storyId: id,
					headNodeId: null,
					present: [],
					soon: [],
					openClues: [],
					recentChanges: [],
					latestChange: null,
				} as unknown as StoryBootstrapView["dock"],
				greetings: {
					storyId: id,
					greetings: [],
					currentGreetingIndex: 0,
				} as unknown as StoryBootstrapView["greetings"],
				direction: {
					storyId: id,
					pushDirections: [],
					lines: [],
					canon: null,
				} as unknown as StoryBootstrapView["direction"],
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
			});
			vi.spyOn(api, "getStoryBootstrap").mockImplementation(async (id) =>
				makeBoot(id),
			);

			let capturedSignal: AbortSignal | undefined;
			vi.spyOn(api, "streamTurn").mockImplementation(
				async function* (_sid, _req, signal) {
					capturedSignal = signal;
					yield { event: "text.delta", data: { delta: "旧故事流式片段" } };
					await new Promise<void>((_resolve, reject) => {
						signal?.addEventListener("abort", () => {
							const err = new Error("Aborted");
							err.name = "AbortError";
							reject(err);
						});
					});
				},
			);

			const sessionBox: { current: ReturnType<typeof usePlaySession> | null } =
				{ current: null };
			function Harness({ storyId }: { readonly storyId: string }) {
				const s = usePlaySession({
					storyId,
					active: true,
					onActivateStory: noop,
				});
				useEffect(() => {
					sessionBox.current = s;
				});
				return null;
			}

			const container = env.doc.createElement("div");
			env.doc.body.appendChild(container);
			const root = createRoot(container as unknown as Element);

			await act(async () => {
				root.render(
					<ToastProvider>
						<Harness storyId="s-old" />
					</ToastProvider>,
				);
				await new Promise((r) => setTimeout(r, 15));
			});

			act(() => {
				void sessionBox.current?.runTurnStream({ text: "触发旧故事生成" });
			});
			await act(async () => {
				await new Promise((r) => setTimeout(r, 15));
			});
			expect(capturedSignal?.aborted).toBe(false);
			expect(sessionBox.current?.streamingStore.getSnapshot()?.text).toBe(
				"旧故事流式片段",
			);

			// Switch to s-new mid-stream
			await act(async () => {
				root.render(
					<ToastProvider>
						<Harness storyId="s-new" />
					</ToastProvider>,
				);
				await new Promise((r) => setTimeout(r, 15));
			});

			expect(capturedSignal?.aborted).toBe(true);
			expect(sessionBox.current?.streamingStore.getSnapshot()).toBeNull();

			await act(async () => {
				root.unmount();
			});
		} finally {
			env.restore();
		}
	});
});
