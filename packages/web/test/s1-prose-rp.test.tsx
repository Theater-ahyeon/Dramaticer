import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	type ChannelsView,
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryGreetingsView,
	type StoryPathNode,
	type StorySettings,
} from "@dramaticer/protocol";
import { fireEvent } from "@testing-library/react";
import { Window as HappyWindow } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { createComposerStore } from "../src/lib/composer-store";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { createStreamingStore } from "../src/lib/streaming-store";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { ToastProvider } from "../src/lib/toast";
import { NextFloorList } from "../src/shell/NextFloorList";
import { NextPlayComposer } from "../src/shell/NextPlayComposer";
import { NextStreamingSection } from "../src/shell/NextStreamingSection";
import { NextTopbarCapsule } from "../src/shell/NextTopbarCapsule";
import {
	APPEARANCE_STORAGE_KEY,
	type AppearanceErrorEvent,
	loadUserAppearance,
	saveUserAppearance,
	subscribeAppearanceErrors,
	uploadDataUrlAsAppearanceMedia,
} from "../src/shell/appearance";
import {
	renderMarkdownText,
	sanitizeHtmlFragment,
	splitStreamingMarkdownBlocks,
} from "../src/shell/rich-markdown";

function installHappyDom() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: globalThis.HTMLIFrameElement,
		Element: globalThis.Element,
		Node: globalThis.Node,
		Event: globalThis.Event,
		CustomEvent: globalThis.CustomEvent,
		localStorage: globalThis.localStorage,
		ResizeObserver: globalThis.ResizeObserver,
		getComputedStyle: globalThis.getComputedStyle,
		IS_REACT_ACT_ENVIRONMENT: Reflect.get(
			globalThis,
			"IS_REACT_ACT_ENVIRONMENT",
		),
	};
	const win = new HappyWindow({
		url: "http://127.0.0.1:8787/stories/s-1/play?ui=next",
		width: 1280,
		height: 900,
	});
	const scrollState = { y: 0 };
	Object.defineProperty(win, "scrollY", {
		configurable: true,
		get: () => scrollState.y,
		set: (v: number) => {
			scrollState.y = v;
		},
	});
	win.scrollTo = ((opts?: ScrollToOptions | number, y?: number) => {
		if (typeof opts === "number") scrollState.y = y ?? 0;
		else if (opts && typeof opts.top === "number") scrollState.y = opts.top;
	}) as typeof win.scrollTo;

	Object.assign(globalThis, {
		window: win,
		document: win.document,
		HTMLElement: win.HTMLElement,
		HTMLIFrameElement: win.HTMLIFrameElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		CustomEvent: win.CustomEvent,
		localStorage: win.localStorage,
		ResizeObserver: win.ResizeObserver,
		getComputedStyle: win.getComputedStyle.bind(win),
		IS_REACT_ACT_ENVIRONMENT: true,
	});

	const container = globalThis.document.createElement("div");
	globalThis.document.body.appendChild(container);
	const root = createRoot(container);

	return {
		win,
		container,
		root,
		restore: async () => {
			await win.happyDOM.close();
			Object.assign(globalThis, prev);
		},
	};
}

function byTestId(root: ParentNode, id: string): HTMLElement | null {
	return root.querySelector(`[data-testid="${id}"]`);
}

function setInputValue(el: HTMLInputElement | null, value: string): void {
	if (!el) throw new Error("missing input element");
	el.value = value;
	const reactProps = Object.entries(el).find(([k]) =>
		k.startsWith("__reactProps$"),
	)?.[1] as
		| {
				readonly onChange?: (e: {
					readonly target: { readonly value: string };
				}) => void;
		  }
		| undefined;
	if (reactProps?.onChange) {
		reactProps.onChange({ target: { value } });
	} else {
		fireEvent.change(el, { target: { value } });
	}
}

const noop = () => {};

function makeFloorNodes(count: number): StoryPathNode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `f-${i + 1}`,
		storyId: "s-1",
		parentId: i === 0 ? null : `f-${i}`,
		role: i % 2 === 0 ? "assistant" : "user",
		raw: `第 ${i + 1} 楼正文：夜雾漫过石桥。`,
		createdAt: "2026-01-01T00:00:00Z",
		images: [],
	}));
}

function makeFloorProps(nodes: readonly StoryPathNode[]) {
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
		onRerollLast: vi.fn(),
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

const SAMPLE_SETTINGS: StorySettings = {
	...DEFAULT_STORY_SETTINGS_VALUES,
	storyId: "s-1",
	cardName: "沈青",
	characterPrompt: null,
	persona: null,
	templateId: null,
	model: "writer-a",
	temperature: 0.8,
	maxTokens: 2048,
	turnMode: "fast",
	viewpoint: null,
	imageConfig: DEFAULT_IMAGE_CONFIG,
	updatedAt: "2026-01-01T00:00:00Z",
};

const SAMPLE_CHANNELS: ChannelsView = {
	channels: [
		{
			id: "ch-a",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:8787/mock",
			apiKeyEnv: "DRAMATICER_KEY_1",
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
			channels: ["ch-a"],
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

describe("Stage 1 · Stream B: 标准富文本、千楼虚拟滚动、高频 RP 接线与真媒体存储", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("1. rich-markdown 支持 GFM 表格、<details>/<summary>、单换行、安全内联 HTML、XSS 净化与划选偏移映射", () => {
		const md = [
			"第一行\n第二行",
			"",
			"| 角色 | 心情 |",
			"| :--- | ---: |",
			"| 沈青 | 警惕 |",
			"",
			"<details><summary>隐藏线索</summary>\n\n**铜匙**藏在茶盒下\n\n</details>",
			"",
			'安全<mark>标记</mark><script>alert(1)</script><iframe src="/evil"></iframe><style>body{display:none}</style><img src="/ok.png" onerror="alert(2)">',
			"",
			"```ts",
			"const hp = 100;",
			"```",
		].join("\n");

		const html = renderToStaticMarkup(
			<div>{renderMarkdownText(md, (t) => t)}</div>,
		);
		expect(html).toContain("<br/>");
		expect(html).toContain("<table");
		expect(html).toContain("<th");
		expect(html).toContain("text-align:right");
		expect(html).toContain("沈青");
		expect(html).toContain("<details>");
		expect(html).toContain("<summary>隐藏线索</summary>");
		expect(html).toContain("<strong>铜匙</strong>");
		expect(html).toContain("<mark>标记</mark>");
		expect(html).toContain('data-lang="ts"');
		expect(html).toContain("data-raw-start=");
		expect(html).toContain("data-raw-end=");
		expect(html).not.toMatch(/<script|<iframe|<style|\bonerror\s*=/i);

		const sanitized = sanitizeHtmlFragment(
			'<a href="javascript:alert(1)" onclick="evil()">点我</a><script>x()</script><iframe srcdoc="x"></iframe><style>a{}</style><mark>ok</mark>',
		);
		expect(sanitized).toContain("<mark>ok</mark>");
		expect(sanitized).not.toMatch(
			/<script|<iframe|<style|\bonclick|javascript:|srcdoc/i,
		);
	});

	it("2. 围栏代码块按需动态加载 highlight.js/lib/core 并高亮渲染", async () => {
		const env = installHappyDom();
		try {
			await act(async () => {
				env.root.render(
					<div>
						{renderMarkdownText(
							"```ts\nconst answer: number = 42;\n```",
							(t) => t,
						)}
					</div>,
				);
			});
			await vi.waitFor(
				async () => {
					await act(async () => {
						await new Promise((r) => setTimeout(r, 20));
					});
					const codeEl = env.container.querySelector("code");
					expect(codeEl?.className).toContain("hljs");
					expect(codeEl?.className).toContain("language-typescript");
				},
				{ timeout: 3000 },
			);
			await act(async () => env.root.unmount());
		} finally {
			await env.restore();
		}
	});

	it("3. NextStreamingSection 增量渲染 Markdown（消除裸露源码与未闭合围栏闪烁）", () => {
		const store = createStreamingStore();
		const streamMd =
			"**沈青**推开木门。\n\n| 项目 | 值 |\n| --- | --- |\n| 气血 | 90 |\n\n```ts\nconst state = 1;";
		expect(splitStreamingMarkdownBlocks(streamMd).length).toBe(3);

		store.set({
			mode: "fast",
			said: "推门进去",
			rawSaid: "推门进去",
			pushLabel: null,
			text: streamMd,
			thinking: "",
			blocks: null,
			stages: [],
			checks: [],
			error: null,
			runId: "r-1",
			streamId: "s-1",
		});
		const html = renderToStaticMarkup(
			<NextStreamingSection
				streamingStore={store}
				lastPersistedUserText="推门进去"
			/>,
		);
		expect(html).toContain("<strong>沈青</strong>");
		expect(html).toContain("<table");
		expect(html).toContain('class="next-md-code"');
		expect(html).not.toContain("**沈青**");
		expect(html).not.toContain("```ts");
		store.dispose();
	});

	it("4. 千楼虚拟滚动（@tanstack/react-virtual）与 Vite vendor-prose 硬护栏", async () => {
		const viteSrc = readFileSync(
			resolve(import.meta.dirname, "../vite.config.ts"),
			"utf8",
		);
		expect(viteSrc).toContain("vendor-prose");
		expect(viteSrc).toContain("includeDependenciesRecursively: false");

		const env = installHappyDom();
		try {
			const nodes1000 = makeFloorNodes(1000);
			await act(async () => {
				env.root.render(<NextFloorList {...makeFloorProps(nodes1000)} />);
			});
			const articles = env.container.querySelectorAll("article");
			expect(articles.length).toBeGreaterThan(5);
			expect(articles.length).toBeLessThan(40);
			expect(
				byTestId(env.container, `${NEXT_TESTIDS.floorItemPrefix}f-1`),
			).not.toBeNull();
			expect(
				byTestId(env.container, `${NEXT_TESTIDS.floorItemPrefix}f-900`),
			).toBeNull();

			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.floorWindowJumpLatest)?.click();
			});
			expect(
				byTestId(env.container, `${NEXT_TESTIDS.floorItemPrefix}f-1000`),
			).not.toBeNull();
			await act(async () => env.root.unmount());
		} finally {
			await env.restore();
		}
	});

	it("5. 第 0 楼备用开场白切换 ‹ 1/3 ›、末楼「重写 ▾」真原因菜单与剧场模式真名头像", async () => {
		const env = installHappyDom();
		const onChooseGreeting = vi.fn();
		const onRerollLast = vi.fn();
		const greetings: StoryGreetingsView = {
			storyId: "s-1",
			greetings: ["开场一", "开场二", "开场三"],
			current: 0,
			atOpening: true,
		};
		try {
			const floorZero = makeFloorNodes(1);
			await act(async () => {
				env.root.render(
					<OverlayStackProvider>
						<NextFloorList
							{...makeFloorProps(floorZero)}
							stageMode="theater"
							assistantName="沈青"
							assistantAvatarUrl="/api/stories/s-1/media/cover"
							userAvatarUrl="/api/media/blobs/u-1"
							greetings={greetings}
							onChooseGreeting={onChooseGreeting}
						/>
					</OverlayStackProvider>,
				);
			});
			expect(
				byTestId(env.container, NEXT_TESTIDS.floorGreetingBadge)?.textContent,
			).toBe("1/3");
			const prevBtn = byTestId(
				env.container,
				NEXT_TESTIDS.floorGreetingPrev,
			) as HTMLButtonElement | null;
			expect(prevBtn?.disabled).toBe(true);
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.floorGreetingNext)?.click();
			});
			expect(onChooseGreeting).toHaveBeenCalledWith(1);
			expect(
				byTestId(env.container, `${NEXT_TESTIDS.floorTheaterNamePrefix}f-1`)
					?.textContent,
			).toBe("沈青");
			expect(
				byTestId(
					env.container,
					`${NEXT_TESTIDS.floorTheaterAvatarPrefix}f-1`,
				)?.getAttribute("src"),
			).toBe("/api/stories/s-1/media/cover");

			const nodes3 = makeFloorNodes(3);
			await act(async () => {
				env.root.render(
					<OverlayStackProvider>
						<NextFloorList
							{...makeFloorProps(nodes3)}
							onRerollLast={onRerollLast}
						/>
					</OverlayStackProvider>,
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.floorRerollBtn)?.click();
			});
			expect(
				byTestId(env.container, NEXT_TESTIDS.floorRerollMenu),
			).not.toBeNull();
			await act(async () => {
				byTestId(
					env.container,
					`${NEXT_TESTIDS.floorRerollOptionPrefix}not-progressed`,
				)?.click();
			});
			expect(onRerollLast).toHaveBeenCalledWith(
				expect.objectContaining({ id: "f-3" }),
				"not-progressed",
				undefined,
			);

			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.floorRerollBtn)?.click();
			});
			await act(async () => {
				setInputValue(
					byTestId(
						env.container,
						NEXT_TESTIDS.floorRerollCustomInput,
					) as HTMLInputElement | null,
					"节奏再克制一点",
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.floorRerollCustomSubmit)?.click();
			});
			expect(onRerollLast).toHaveBeenCalledWith(
				expect.objectContaining({ id: "f-3" }),
				"ignored-instruction",
				"节奏再克制一点",
			);
			await act(async () => env.root.unmount());
		} finally {
			await env.restore();
		}
	});

	it("6. Impersonate（替我写一句）接通 /api/stories/:id/impersonate SSE 并写入写作台", async () => {
		const env = installHappyDom();
		const composerStore = createComposerStore({ initialStoryId: "s-1" });
		const streamingStore = createStreamingStore();
		composerStore.setText("试探一句");

		const encoder = new TextEncoder();
		const fetchMock: typeof fetch = vi.fn(async () => {
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(
						encoder.encode(
							'event: impersonate.started\ndata: {"storyId":"s-1","anchorNodeId":"f-3"}\n\n',
						),
					);
					controller.enqueue(
						encoder.encode(
							'event: text.delta\ndata: {"delta":"我抬手扣了扣桌面，"}\n\n',
						),
					);
					controller.enqueue(
						encoder.encode(
							'event: impersonate.completed\ndata: {"storyId":"s-1","text":"我抬手扣了扣桌面，低声问起那枚铜匙。","reasoning":"","model":"m","channel":null,"usage":{"inputTokens":1,"outputTokens":2},"stopReason":"end_turn"}\n\n',
						),
					);
					controller.close();
				},
			});
			return new Response(stream, {
				status: 200,
				headers: { "Content-Type": "text/event-stream" },
			});
		});

		try {
			await act(async () => {
				env.root.render(
					<ToastProvider>
						<NextPlayComposer
							storyId="s-1"
							headNodeId="f-3"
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
							impersonateFetch={fetchMock}
						/>
					</ToastProvider>,
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.composerImpersonateBtn)?.click();
				await new Promise((r) => setTimeout(r, 30));
			});
			expect(fetchMock).toHaveBeenCalledWith(
				"/api/stories/s-1/impersonate",
				expect.objectContaining({ method: "POST" }),
			);
			expect(composerStore.getSnapshot().text).toBe(
				"我抬手扣了扣桌面，低声问起那枚铜匙。",
			);
			await act(async () => env.root.unmount());
		} finally {
			composerStore.dispose();
			streamingStore.dispose();
			await env.restore();
		}
	});

	it("7. NextTopbarCapsule 严守单故事作用域：绝不调用 api.updateChannels 篡改全局渠道", async () => {
		const env = installHappyDom();
		vi.spyOn(api, "getChannels").mockResolvedValue(SAMPLE_CHANNELS);
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listPersonas").mockResolvedValue({ personas: [] });
		const updateChannelsSpy = vi.spyOn(api, "updateChannels");
		try {
			await act(async () => {
				env.root.render(
					<ToastProvider>
						<OverlayStackProvider>
							<NextTopbarCapsule storyId="s-1" settings={SAMPLE_SETTINGS} />
						</OverlayStackProvider>
					</ToastProvider>,
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.topbarCapsuleBtn)?.click();
				await new Promise((r) => setTimeout(r, 20));
			});
			expect(
				byTestId(env.container, NEXT_TESTIDS.capsuleChannelSelect),
			).toBeNull();
			expect(
				byTestId(env.container, NEXT_TESTIDS.capsuleChannelReadonly)
					?.textContent,
			).toContain("ch-a");
			expect(updateChannelsSpy).not.toHaveBeenCalled();
			await act(async () => env.root.unmount());
		} finally {
			await env.restore();
		}
	});

	it("8. appearance.ts 绝不把 Data URL 写入 localStorage，走后端 /api/media/blobs 上传并显式上报错误", async () => {
		const env = installHappyDom();
		const errors: AppearanceErrorEvent[] = [];
		const unsub = subscribeAppearanceErrors((ev) => errors.push(ev));
		const uploadSpy = vi.spyOn(api, "uploadMediaBlob").mockResolvedValue({
			blob: {
				id: "blob-avatar-1",
				sha256: "abc",
				mimeType: "image/png",
				byteSize: 12,
				kind: "avatar",
				filename: "avatar",
				createdAt: "2026-01-01T00:00:00Z",
			},
			url: "/api/media/blobs/blob-avatar-1",
		});
		const consoleErrSpy = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});

		try {
			saveUserAppearance({
				avatarDataUrl: "data:image/png;base64,iVBORw0KGgo=",
			});
			const storedImmediate =
				env.win.localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? "";
			expect(storedImmediate).not.toContain("data:image/");
			await new Promise((r) => setTimeout(r, 20));
			expect(uploadSpy).toHaveBeenCalledWith(
				expect.objectContaining({ kind: "avatar", mimeType: "image/png" }),
			);
			const storedAfter = loadUserAppearance();
			expect(storedAfter.avatarDataUrl).toBe("/api/media/blobs/blob-avatar-1");
			expect(storedAfter.avatarBlobId).toBe("blob-avatar-1");

			env.win.localStorage.setItem(APPEARANCE_STORAGE_KEY, "{broken-json");
			expect(loadUserAppearance().customCss).toBe("");
			expect(errors.some((e) => e.phase === "load")).toBe(true);

			uploadSpy.mockRejectedValueOnce(new Error("媒体上传服务不可用"));
			await expect(
				uploadDataUrlAsAppearanceMedia(
					"data:image/png;base64,AAAA",
					"wallpaper",
				),
			).rejects.toThrow("媒体上传服务不可用");
			expect(errors.some((e) => e.phase === "upload")).toBe(true);
		} finally {
			unsub();
			consoleErrSpy.mockRestore();
			await env.restore();
		}
	});

	it("写作台提交 /echo 时不得发给模型，并显示拦截提示", async () => {
		const env = installHappyDom();
		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
		});
		const streamingStore = createStreamingStore();
		const onSend = vi.fn();
		try {
			await act(async () => {
				env.root.render(
					<ToastProvider>
						<NextPlayComposer
							storyId=""
							composerStore={composerStore}
							streamingStore={streamingStore}
							turnMode="fast"
							isMobile={false}
							queuedMessage={null}
							onSend={onSend}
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
			});
			await act(async () => {
				setInputValue(
					byTestId(
						env.container,
						NEXT_TESTIDS.composerTextarea,
					) as HTMLInputElement,
					"/echo 你好",
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.composerSendBtn)?.click();
			});
			expect(onSend).not.toHaveBeenCalled();
			expect(env.container.textContent).toContain("你好");
			expect(composerStore.getSnapshot().text).toBe("");
		} finally {
			composerStore.dispose();
			streamingStore.dispose();
			await env.restore();
		}
	});

	it("写作台引导路径同样拦截 STScript，不调用 onSteer", async () => {
		const env = installHappyDom();
		const composerStore = createComposerStore({ storage: null });
		const streamingStore = createStreamingStore();
		streamingStore.set({
			mode: "deep",
			said: "测试",
			pushLabel: null,
			text: "正在生成",
			blocks: null,
			stages: [],
			checks: [],
			error: null,
			runId: "run-1",
		});
		composerStore.setText("/run check");
		const onSteer = vi.fn();
		try {
			await act(async () => {
				env.root.render(
					<ToastProvider>
						<NextPlayComposer
							composerStore={composerStore}
							streamingStore={streamingStore}
							turnMode="deep"
							isMobile={false}
							queuedMessage={null}
							onSend={noop}
							onQueue={noop}
							onCancelQueue={noop}
							onSteer={onSteer}
							onStop={noop}
							onPush={noop}
							onChangeMode={noop}
							onOpenWorkbench={noop}
						/>
					</ToastProvider>,
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.composerSteerBtn)?.click();
			});
			expect(onSteer).not.toHaveBeenCalled();
			expect(env.container.textContent).toContain("未发送给模型");
		} finally {
			composerStore.dispose();
			streamingStore.dispose();
			await env.restore();
		}
	});

	it("写作台保留 /me 角色扮演正文，并拦截生成期管道指令排队", async () => {
		const env = installHappyDom();
		const composerStore = createComposerStore({
			initialStoryId: "s-1",
			storage: null,
		});
		const streamingStore = createStreamingStore();
		const onSend = vi.fn();
		const onQueue = vi.fn();
		try {
			await act(async () => {
				env.root.render(
					<ToastProvider>
						<NextPlayComposer
							composerStore={composerStore}
							streamingStore={streamingStore}
							turnMode="fast"
							isMobile={false}
							queuedMessage={null}
							onSend={onSend}
							onQueue={onQueue}
							onCancelQueue={noop}
							onSteer={noop}
							onStop={noop}
							onPush={noop}
							onChangeMode={noop}
							onOpenWorkbench={noop}
						/>
					</ToastProvider>,
				);
			});
			await act(async () => {
				setInputValue(
					byTestId(
						env.container,
						NEXT_TESTIDS.composerTextarea,
					) as HTMLInputElement,
					"/me 推开门",
				);
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.composerSendBtn)?.click();
			});
			expect(onSend).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ text: "/me 推开门" }),
			);

			await act(async () => {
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
			});
			await act(async () => {
				composerStore.setText("/setvar x=1 | /echo 完成");
			});
			await act(async () => {
				byTestId(env.container, NEXT_TESTIDS.composerSendBtn)?.click();
			});
			expect(onQueue).not.toHaveBeenCalled();
			expect(onSend).toHaveBeenCalledTimes(1);
			expect(env.container.textContent).toContain("未发送给模型");
		} finally {
			composerStore.dispose();
			streamingStore.dispose();
			await env.restore();
		}
	});
});
