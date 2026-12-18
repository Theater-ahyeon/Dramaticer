import { createHash } from "node:crypto";
import vm from "node:vm";
import type { SandboxFloorsMutateRequest } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import { createStorySandboxHeadController } from "../src/sandbox/StorySandboxHost";
import {
	type FloorSandboxTheme,
	MAX_FLOOR_BRIDGE_TEXT,
	buildFloorSandboxDocument,
	extractRejectedRequestId,
	parseFloorSandboxMessage,
} from "../src/sandbox/floor-sandbox";
import { FLOOR_SANDBOX_CRYPTO_SHIM } from "../src/sandbox/sandbox-crypto-bridge";
import { diagnoseSandboxViolation } from "../src/sandbox/sandbox-diagnostics";
import {
	MAX_EVENT_LOOP_DEPTH,
	StorySandboxEventBus,
	sanitizeSandboxEventDepth,
} from "../src/sandbox/story-event-bus";

const THEME: FloorSandboxTheme = {
	dataTheme: "dark",
	variables: { "--ink": "#ebe5da", "--paper": "#1c1a17" },
};

function build(
	overrides: Partial<Parameters<typeof buildFloorSandboxDocument>[0]> = {},
) {
	return buildFloorSandboxDocument({
		html: '<div id="probe">气力：3</div>',
		script: 'window.dramaticerBridge.sendMessage("继续");',
		style: ".probe{color:var(--ink)}",
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		theme: THEME,
		permissions: ["sendMessage"],
		...overrides,
	});
}

describe("楼层沙箱文档", () => {
	it("未获外部脚本权限时只映射本次启动的模块，不连带放行子域和前缀", () => {
		const bootNonce = "a".repeat(32);
		const localAssetOrigin = "http://127.0.0.1:4173";
		const path = `/sandbox-assets/${bootNonce}/${"b".repeat(64)}.mjs`;
		const vendorAssets = {
			jqueryJs: "j",
			lodashJs: "l",
			toastrJs: "t",
			toastrCss: "c",
			moduleImports: {
				"https://example.invalid.example.org/use.js": path,
				"https://example.org/allowed.js": path,
				"https://example.invalid.example.org/stale.js": path.replace(
					bootNonce,
					"c".repeat(32),
				),
				"https://example.invalid.example.org/": path,
				"https://example.invalid.example.org/external.js":
					"https://example.com/load.mjs",
			},
		};
		const doc = build({
			vendorAssets,
			bootNonce,
			localAssetOrigin,
			allowedDomainGroups: { media: [], api: [], cdn: ["example.org"] },
		});
		const map = /<script type="importmap">(.*?)<\/script>/.exec(doc)?.[1];
		expect(JSON.parse(map ?? "{}")).toEqual({
			imports: {
				"https://example.invalid.example.org/use.js": localAssetOrigin + path,
			},
		});
		expect(build({ vendorAssets, localAssetOrigin })).not.toContain(
			'type="importmap"',
		);
	});

	it("默认不联网，CSP 只允许内联脚本与样式，严格禁用 allow-same-origin", () => {
		const document = build();
		expect(document).toContain("default-src 'none'");
		expect(document).toContain("script-src 'unsafe-inline'");
		expect(document).toContain("connect-src 'none'");
		expect(document).not.toContain("allow-same-origin");
	});

	it("三分组域名各自严格进入对应 CSP 指令；本地与非法域名直接失败", () => {
		const document = build({
			allowedDomainGroups: {
				media: ["example.org"],
				cdn: ["example.com"],
				api: ["example.invalid:8443"],
			},
		});
		expect(document).toContain(
			"img-src data: blob: http://example.org https://example.org",
		);
		expect(document).toContain(
			"script-src 'unsafe-inline' https://example.com",
		);
		expect(document).toContain(
			"connect-src http://example.invalid:8443 https://example.invalid:8443 ws://example.invalid:8443 wss://example.invalid:8443",
		);
		expect(document).toContain("wss://example.invalid:8443");
		expect(() =>
			build({ allowedDomainGroups: { media: ["a;b"], cdn: [], api: [] } }),
		).toThrow();
		expect(() =>
			build({
				allowedDomainGroups: { media: [], cdn: [], api: ["127.0.0.1:8080"] },
			}),
		).toThrow();
	});

	it("主题变量与 data-theme 一起进沙箱", () => {
		const document = build();
		expect(document).toContain('data-theme="dark"');
		expect(document).toContain(
			'html[data-theme="dark"] { color-scheme: dark; }',
		);
		expect(document).toContain("--ink");
		expect(document).toContain("#ebe5da");
		expect(document).toContain("--paper");
	});

	it("交互桥暴露 L0 13 能力方法、Proxy localStorage 与 about:srcdoc 相对路径保护", () => {
		const document = build({
			storageSnapshot: { local: { hp: "100" }, session: {} },
		});
		for (const method of [
			"sendMessage",
			"fillInput",
			"readState",
			"writeState",
			"openImage",
			"overlay",
			"events",
			"storage",
			"readFloors",
			"mutateFloors",
			"readLore",
			"writeLore",
			"backgroundGenerate",
		]) {
			expect(document).toContain(method);
		}
		expect(document).toContain("window.dramaticerBridge");
		expect(document).toContain("securitypolicyviolation");
		expect(document).toContain("ResizeObserver");
		expect(document).toContain("MutationObserver");
		expect(document).toContain("floor:bridge-result");
		expect(document).toContain("about:srcdoc");
		expect(document).toContain("hp");
		expect(MAX_FLOOR_BRIDGE_TEXT).toBe(16_384);
	});

	it("渲染内容以 JSON 注入，无法闭合脚本标签", () => {
		const document = build({ html: '</script><img src=x onerror="alert(1)">' });
		expect(document).not.toContain("</script><img");
		expect(document).toContain("\\u003c/script");
	});

	it("生成文档保留完整主机名并允许已审批 api 域名的 fetch/XHR/WebSocket 请求", async () => {
		const htmlDoc = build({
			html: '<div id="probe">ok</div>',
			script: null,
			allowedDomainGroups: {
				media: ["example.org"],
				cdn: ["example.com"],
				api: ["api.example.net", "api.example.net:8443"],
			},
			inlineScripts: [
				{
					id: "fallback-1",
					name: "回退脚本",
					content: "window.__inlineFallbackRan = true;",
					isModule: false,
				},
			],
		});
		expect(htmlDoc).toContain('replace(/\\.$/, "")');
		expect(htmlDoc).not.toContain('replace(/.$/, "")');

		const scriptMatch = /<script>\n([\s\S]*?)\n<\/script>\n<\/body>/.exec(
			htmlDoc,
		);
		expect(scriptMatch).not.toBeNull();
		const inlineJs = scriptMatch?.[1] ?? "";

		const posted: unknown[] = [];
		const fetchedUrls: string[] = [];
		const appendedScripts: { textContent: string; type: string }[] = [];
		const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
		const docListeners = new Map<string, ((...args: unknown[]) => void)[]>();
		const floorRoot = {
			innerHTML: "",
			querySelectorAll: () => [],
		};
		const makeEl = (tag: string) => ({
			tagName: tag,
			textContent: "",
			type: "",
			style: { setProperty: () => {} },
			attributes: [],
			setAttribute: () => {},
			addEventListener: () => {},
		});
		const fakeDocument = {
			documentElement: {
				scrollHeight: 100,
				setAttribute: () => {},
				removeAttribute: () => {},
				style: { setProperty: () => {} },
			},
			body: {
				scrollHeight: 100,
				appendChild: (el: {
					tagName?: string;
					textContent: string;
					type: string;
				}) => {
					if (el.tagName === "script" && el.textContent) {
						appendedScripts.push({
							textContent: el.textContent,
							type: el.type,
						});
					}
					return el;
				},
			},
			head: { appendChild: () => {} },
			createElement: (tag: string) => makeEl(tag),
			getElementById: (id: string) => (id === "floor-root" ? floorRoot : null),
			addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
				const arr = docListeners.get(type) ?? [];
				arr.push(fn);
				docListeners.set(type, arr);
			},
		};
		function FakeXhr() {}
		FakeXhr.prototype.open = (method: string, url: string) => {
			fetchedUrls.push(`XHR:${method}:${url}`);
		};
		function FakeWs(this: { url: string }, url: string) {
			this.url = url;
			fetchedUrls.push(`WS:${url}`);
		}
		const fakeWindow: Record<string, unknown> = {
			URL,
			Event: class Event {
				readonly type: string;
				constructor(type: string) {
					this.type = type;
				}
			},
			XMLHttpRequest: FakeXhr,
			WebSocket: FakeWs,
			fetch: async (url: string) => {
				fetchedUrls.push(`FETCH:${url}`);
				return { ok: true };
			},
			addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
				const arr = listeners.get(type) ?? [];
				arr.push(fn);
				listeners.set(type, arr);
			},
		};
		fakeWindow.window = fakeWindow;
		fakeWindow.document = fakeDocument;
		fakeWindow.parent = {
			postMessage: (msg: unknown) => {
				posted.push(msg);
			},
		};

		vm.createContext(fakeWindow);
		vm.runInContext(inlineJs, fakeWindow);
		for (const s of appendedScripts) {
			vm.runInContext(s.textContent, fakeWindow);
		}
		expect(fakeWindow.__inlineFallbackRan).toBe(true);

		const runFetch = fakeWindow.fetch as (url: string) => Promise<unknown>;
		const apiHttpUrl = ["https", "://api.example.net/v1/chat"].join("");
		const apiPortUrl = ["https", "://api.example.net:8443/v1/chat"].join("");
		const apiXhrUrl = ["https", "://api.example.net/v1/stream"].join("");
		const apiWsUrl = ["wss", "://api.example.net:8443/ws"].join("");
		await expect(runFetch(apiHttpUrl)).resolves.toBeDefined();
		await expect(runFetch(apiPortUrl)).resolves.toBeDefined();

		const xhr = new (
			fakeWindow.XMLHttpRequest as new () => {
				open: (m: string, u: string) => void;
			}
		)();
		expect(() => xhr.open("POST", apiXhrUrl)).not.toThrow();
		expect(
			() => new (fakeWindow.WebSocket as new (u: string) => unknown)(apiWsUrl),
		).not.toThrow();

		// 非 api 组域名与本地 API 仍被拒绝（按 Fetch 标准返回 rejected Promise）
		await expect(runFetch("https://example.org/pic.png")).rejects.toThrow(
			/沙箱拒绝联网请求/,
		);
		await expect(runFetch("https://example.com/lib.js")).rejects.toThrow(
			/沙箱拒绝联网请求/,
		);
		await expect(runFetch("/api/stories/s1")).rejects.toThrow(
			/沙箱拒绝联网请求/,
		);
		expect(fetchedUrls).toEqual([
			`FETCH:${apiHttpUrl}`,
			`FETCH:${apiPortUrl}`,
			`XHR:POST:${apiXhrUrl}`,
			`WS:${apiWsUrl}`,
		]);
		expect(
			posted.some(
				(msg) =>
					typeof msg === "object" &&
					msg !== null &&
					(msg as { type?: string }).type === "floor:violation",
			),
		).toBe(true);
	});
});

describe("StorySandboxEventBus 环路深度校验与 StorySandboxHost CAS 刷新", () => {
	it("拦截负数、NaN、Infinity、小数与 >= MAX_EVENT_LOOP_DEPTH 的事件深度", () => {
		const bus = new StorySandboxEventBus();
		const received: unknown[] = [];
		bus.registerFrame(
			"f2",
			() =>
				({
					postMessage: (msg: unknown) => {
						received.push(msg);
					},
				}) as unknown as Window,
		);

		for (const badDepth of [
			-1,
			-10,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.NEGATIVE_INFINITY,
			1.5,
			MAX_EVENT_LOOP_DEPTH,
			MAX_EVENT_LOOP_DEPTH + 1,
		]) {
			expect(sanitizeSandboxEventDepth(badDepth)).toBeNull();
			const res = bus.emit(
				"floor:added",
				{ badDepth },
				{ sourceFrameId: "f1", depth: badDepth },
			);
			expect(res.delivered).toBe(0);
			expect(res.droppedReason).toBeDefined();
		}
		expect(received).toHaveLength(0);

		expect(sanitizeSandboxEventDepth(undefined)).toBe(0);
		expect(sanitizeSandboxEventDepth(3)).toBe(3);
		const okRes = bus.emit(
			"floor:added",
			{ ok: true },
			{ sourceFrameId: "f1", depth: 3 },
		);
		expect(okRes.delivered).toBe(1);
		expect(received).toEqual([
			{
				type: "sandbox:event",
				event: "floor:added",
				payload: { ok: true },
				depth: 4,
			},
		]);
	});

	it("StorySandboxHost CAS 控制器在连续 mutateFloors 与回合变更事件后刷新 headNodeId 与 headRevision", async () => {
		const bus = new StorySandboxEventBus();
		const sentRequests: SandboxFloorsMutateRequest[] = [];
		let serverHead = { headNodeId: "n1", headRevision: 1 };
		let fetchCount = 0;
		const windowListeners = new Set<() => void>();
		let onFloorMutatedCalls = 0;

		const controller = createStorySandboxHeadController({
			storyId: "story-1",
			hostFrameId: "story-host:story-1",
			initialHead: serverHead,
			eventBus: bus,
			fetchHostBootstrap: async () => {
				fetchCount += 1;
				return serverHead;
			},
			mutateSandboxFloors: async (_storyId, request) => {
				sentRequests.push(request);
				if (
					request.expectedHeadId !== serverHead.headNodeId ||
					request.expectedRevision !== serverHead.headRevision
				) {
					throw new Error("409 CAS_CONFLICT");
				}
				const nextRev = serverHead.headRevision + 1;
				serverHead = { headNodeId: `n${nextRev}`, headRevision: nextRev };
				return {
					storyId: "story-1",
					headNodeId: serverHead.headNodeId,
					headRevision: serverHead.headRevision,
					createdNodeIds: [serverHead.headNodeId],
					hiddenChangedNodeIds: [],
					messages: [],
				};
			},
			onFloorMutated: () => {
				onFloorMutatedCalls += 1;
				for (const fn of windowListeners) fn();
			},
			subscribeFloorsMutated: (handler) => {
				windowListeners.add(handler);
				return () => {
					windowListeners.delete(handler);
				};
			},
		});

		// 1. 连续调用两次 mutateFloors（模拟 setChatMessages + createChatMessages）
		const res1 = await controller.mutateFloors("st-helper-host", [
			{ op: "set", message_id: 0, message: "更新头楼" },
		]);
		const res2 = await controller.mutateFloors("st-helper-host", [
			{ op: "create", role: "assistant", message: "追加楼层" },
		]);
		expect(res1.headNodeId).toBe("n2");
		expect(res1.headRevision).toBe(2);
		expect(res2.headNodeId).toBe("n3");
		expect(res2.headRevision).toBe(3);
		expect(onFloorMutatedCalls).toBe(2);
		// 自身触发的 onFloorMutated 不应引起多余 bootstrap 回拉
		expect(fetchCount).toBe(0);

		// 2. 外部回合完成触发 floor:added，应自动拉取最新 head 并反映到后续 mutateFloors
		serverHead = { headNodeId: "n4", headRevision: 4 };
		bus.emit("floor:added", { nodeId: "n4" });
		const res3 = await controller.mutateFloors("st-helper-host", [
			{ op: "set", message_id: 1, message: "回合后编辑" },
		]);
		expect(fetchCount).toBe(1);
		expect(res3.headNodeId).toBe("n5");
		expect(res3.headRevision).toBe(5);

		// 3. 外部 dramaticer:floors-mutated 事件同样刷新 CAS
		serverHead = { headNodeId: "n6", headRevision: 6 };
		for (const fn of windowListeners) fn();
		const res4 = await controller.mutateFloors("st-helper-host", [
			{ op: "create", role: "assistant", message: "再次追加" },
		]);
		expect(fetchCount).toBe(2);
		expect(res4.headNodeId).toBe("n7");
		expect(res4.headRevision).toBe(7);

		expect(
			sentRequests.map((r) => [r.expectedHeadId, r.expectedRevision]),
		).toEqual([
			["n1", 1],
			["n2", 2],
			["n4", 4],
			["n6", 6],
		]);

		controller.dispose();
	});
});

describe("楼层沙箱消息白名单", () => {
	it("接受高度、桥调用与拒绝事件", () => {
		expect(
			parseFloorSandboxMessage({ type: "floor:height", height: 120.4 }),
		).toEqual({ kind: "height", height: 121 });
		expect(
			parseFloorSandboxMessage({
				type: "floor:bridge",
				id: 3,
				method: "readState",
				args: [["mvu", "counter"]],
			}),
		).toEqual({
			kind: "bridge",
			id: 3,
			method: "readState",
			args: [["mvu", "counter"]],
		});
		expect(
			parseFloorSandboxMessage({
				type: "floor:violation",
				kind: "network",
				target: "https://example.com/x",
				reason: "沙箱默认禁止联网",
			}),
		).toEqual({
			kind: "violation",
			rejection: "network",
			target: "https://example.com/x",
			reason: "沙箱默认禁止联网",
		});
	});

	it("拒绝形状不对的消息与超长文本", () => {
		expect(
			parseFloorSandboxMessage({ type: "floor:height", height: 9e9 }),
		).toBeNull();
		expect(
			parseFloorSandboxMessage({
				type: "floor:bridge",
				id: 0,
				method: "sendMessage",
				args: [],
			}),
		).toBeNull();
		expect(
			parseFloorSandboxMessage({
				type: "floor:violation",
				kind: "other",
				target: "x",
				reason: "x",
			}),
		).toBeNull();
		const long = "x".repeat(MAX_FLOOR_BRIDGE_TEXT + 1);
		expect(
			parseFloorSandboxMessage({
				type: "floor:violation",
				kind: "bridge",
				target: long,
				reason: long,
			})?.kind,
		).toBe("violation");
	});

	it("沙箱引导脚本保护 window/document.dispatchEvent 同步重入不爆栈", () => {
		const docHtml = buildFloorSandboxDocument({
			html: "<div>test</div>",
			script: null,
			style: null,
			theme: { dataTheme: "light", variables: {} },
			permissions: [],
		});
		const scriptMatch = docHtml.match(/<script>([\s\S]*?)<\/script>/);
		expect(scriptMatch).not.toBeNull();
		const scriptCode = scriptMatch?.[1] ?? "";

		const winListeners: Record<string, Array<(e: unknown) => void>> = {};
		const docListeners: Record<string, Array<(e: unknown) => void>> = {};
		const fakeBody = {
			scrollHeight: 120,
			children: [],
			appendChild() {},
		};
		const fakeHead = { appendChild() {} };
		const fakeFloorRoot = {
			innerHTML: "",
			scrollHeight: 120,
			querySelectorAll: () => [],
			getBoundingClientRect: () => ({ height: 120 }),
		};
		const fakeDocument: Record<string, unknown> = {
			readyState: "complete",
			documentElement: {
				scrollHeight: 120,
				setAttribute() {},
				removeAttribute() {},
				style: { setProperty() {} },
			},
			head: fakeHead,
			body: fakeBody,
			getElementById: (id: string) =>
				id === "floor-root" ? fakeFloorRoot : null,
			createElement: () => ({
				setAttribute() {},
				addEventListener() {},
				attributes: [],
				style: {},
			}),
			addEventListener(type: string, fn: (e: unknown) => void) {
				if (!docListeners[type]) docListeners[type] = [];
				docListeners[type]?.push(fn);
			},
			dispatchEvent(event: { type?: string }) {
				for (const fn of docListeners[event.type ?? ""] ?? []) fn(event);
				return true;
			},
		};
		const fakeWindow: Record<string, unknown> = {
			document: fakeDocument,
			fetch: () => Promise.resolve({}),
			XMLHttpRequest: class {
				open() {}
			},
			WebSocket: class {},
			addEventListener(type: string, fn: (e: unknown) => void) {
				if (!winListeners[type]) winListeners[type] = [];
				winListeners[type]?.push(fn);
			},
			dispatchEvent(event: { type?: string }) {
				for (const fn of winListeners[event.type ?? ""] ?? []) fn(event);
				return true;
			},
		};
		fakeWindow.window = fakeWindow;
		fakeWindow.self = fakeWindow;
		fakeWindow.globalThis = fakeWindow;
		fakeWindow.parent = { postMessage() {} };
		fakeWindow.URL = URL;
		fakeWindow.console = { error() {}, warn() {}, log() {} };

		const ctx = vm.createContext(fakeWindow);
		vm.runInContext(scriptCode, ctx);

		let winHits = 0;
		(
			fakeWindow.addEventListener as (
				t: string,
				fn: (e: unknown) => void,
			) => void
		)("loop-win", (evt) => {
			winHits += 1;
			(fakeWindow.dispatchEvent as (e: unknown) => boolean)(evt);
		});
		expect(() =>
			(fakeWindow.dispatchEvent as (e: unknown) => boolean)({
				type: "loop-win",
			}),
		).not.toThrow();
		expect(winHits).toBeGreaterThan(0);
		expect(winHits).toBeLessThanOrEqual(8);

		let docHits = 0;
		(
			fakeDocument.addEventListener as (
				t: string,
				fn: (e: unknown) => void,
			) => void
		)("loop-doc", (evt) => {
			docHits += 1;
			(fakeDocument.dispatchEvent as (e: unknown) => boolean)(evt);
		});
		expect(() =>
			(fakeDocument.dispatchEvent as (e: unknown) => boolean)({
				type: "loop-doc",
			}),
		).not.toThrow();
		expect(docHits).toBeGreaterThan(0);
		expect(docHits).toBeLessThanOrEqual(8);
	});

	it("fetch 拒绝返回 rejected Promise 供调用方 .catch 处理，本地模拟 /version，忽略 sandbox.local CSP 违例且联网拒绝严格路由至 api（I18）", async () => {
		const htmlDoc = build({
			allowedDomainGroups: {
				media: [],
				cdn: ["example.com"],
				api: [],
			},
		});
		const scriptMatch = /<script>\n([\s\S]*?)\n<\/script>\n<\/body>/.exec(
			htmlDoc,
		);
		expect(scriptMatch).not.toBeNull();
		const inlineJs = scriptMatch?.[1] ?? "";

		const posted: Array<Record<string, unknown>> = [];
		const fetchedUrls: string[] = [];
		const docListeners = new Map<string, Array<(e: unknown) => void>>();
		const fakeDocument = {
			documentElement: {
				scrollHeight: 100,
				children: [],
				setAttribute: () => {},
				removeAttribute: () => {},
				style: { setProperty: () => {} },
			},
			body: {
				scrollHeight: 100,
				children: [],
				appendChild: () => {},
			},
			head: { appendChild: () => {} },
			readyState: "complete",
			getElementById: () => ({
				innerHTML: "",
				children: [],
				textContent: "",
				querySelectorAll: () => [],
				getBoundingClientRect: () => ({ height: 100 }),
				scrollHeight: 100,
			}),
			createElement: () => ({
				tagName: "DIV",
				textContent: "",
				style: {},
				setAttribute: () => {},
				addEventListener: () => {},
			}),
			addEventListener: (type: string, fn: (e: unknown) => void) => {
				const arr = docListeners.get(type) ?? [];
				arr.push(fn);
				docListeners.set(type, arr);
			},
		};
		class FakeXhr {
			open(_method: string, _url: string) {}
			send(_body?: unknown) {}
		}
		class FakeWs {
			constructor(public readonly url: string) {}
		}
		const fakeWindow: Record<string, unknown> = {
			document: fakeDocument,
			fetch: async (url: string) => {
				fetchedUrls.push(String(url));
				return { ok: true, status: 200 };
			},
			XMLHttpRequest: FakeXhr,
			WebSocket: FakeWs,
			addEventListener: () => {},
			dispatchEvent: () => true,
		};
		fakeWindow.window = fakeWindow;
		fakeWindow.self = fakeWindow;
		fakeWindow.globalThis = fakeWindow;
		fakeWindow.parent = {
			postMessage: (msg: Record<string, unknown>) => posted.push(msg),
		};
		fakeWindow.URL = URL;
		fakeWindow.console = { error() {}, warn() {}, log() {} };

		const ctx = vm.createContext(fakeWindow);
		vm.runInContext(inlineJs, ctx);

		const winFetch = fakeWindow.fetch as (
			input: string,
		) => Promise<{ ok: boolean; json?: () => Promise<Record<string, string>> }>;

		// 1) 未审批 api 的 fetch 不再同步抛错，而是返回 rejected Promise（调用方可 .catch 处理）
		let caughtMsg = "";
		await winFetch("https://example.com/readme.md").catch((e: Error) => {
			caughtMsg = e.message;
		});
		expect(caughtMsg).toContain("沙箱拒绝联网请求");
		await expect(winFetch("/api/users/me")).rejects.toThrow(/拒绝联网/);
		expect(fetchedUrls).toEqual([]);

		// 2) 相对 /version 本地模拟响应，不触网
		const verRes = await winFetch("/version");
		expect(verRes.ok).toBe(true);
		expect(await verRes.json?.()).toMatchObject({ pkgVersion: "1.18.0" });
		expect(fetchedUrls).toEqual([]);

		// 3) securitypolicyviolation 忽略虚拟占位 sandbox.local
		const beforeViolations = posted.filter(
			(m) => m.type === "floor:violation",
		).length;
		for (const fn of docListeners.get("securitypolicyviolation") ?? []) {
			fn({
				blockedURI: ["https:", "", "sandbox.local", "script.js"].join("/"),
				violatedDirective: "script-src",
			});
		}
		expect(posted.filter((m) => m.type === "floor:violation").length).toBe(
			beforeViolations,
		);

		// 4) 诊断路由：联网请求拒绝严格归入 api（绝不降级至 cdn，严守 I18）
		expect(
			diagnoseSandboxViolation({
				rejection: "network",
				target: "https://example.com/v1/chat",
				reason: "沙箱仅允许自定义 API 分组联网：example.com",
			}),
		).toMatchObject({
			kind: "blocked-domain",
			domain: "example.com",
			suggestedGroup: "api",
		});
	});

	it("只读加密垫片对大体积 SHA-256 本地秒算不走超限 postMessage，超限桥消息可提取拒绝 id", async () => {
		const posted: unknown[] = [];
		const sandboxWin: Record<string, unknown> = {
			crypto: {},
			btoa: (s: string) => Buffer.from(s, "binary").toString("base64"),
			atob: (s: string) => Buffer.from(s, "base64").toString("binary"),
		};
		sandboxWin.window = sandboxWin;
		const ctx = vm.createContext({
			window: sandboxWin,
			btoa: sandboxWin.btoa,
			atob: sandboxWin.atob,
			nextId: 1,
			pending: new Map(),
			post: (msg: unknown) => posted.push(msg),
			Uint8Array,
			Int32Array,
			ArrayBuffer,
			DataView,
			Promise,
			Error,
			TypeError,
		});
		vm.runInContext(FLOOR_SANDBOX_CRYPTO_SHIM, ctx);
		const subtle = (
			sandboxWin.crypto as {
				subtle: {
					digest: (alg: string, data: Uint8Array) => Promise<ArrayBuffer>;
				};
			}
		).subtle;
		const big = new Uint8Array(320 * 1024);
		for (let i = 0; i < big.length; i += 1) big[i] = (i * 31 + 7) & 0xff;
		const digestBuf = await subtle.digest("SHA-256", big);
		const gotHex = Buffer.from(digestBuf).toString("hex");
		const expectedHex = createHash("sha256").update(big).digest("hex");
		expect(gotHex).toBe(expectedHex);
		expect(posted).toEqual([]);

		// 超出 512 KB 上限被 parseFloorSandboxMessage 拒收时仍能提取 id 回绝 Promise
		const huge = {
			type: "floor:crypto",
			id: 77,
			payload: {
				op: "digest",
				algorithm: "SHA-512",
				dataB64: "A".repeat(600_000),
			},
		};
		expect(parseFloorSandboxMessage(huge)).toBeNull();
		expect(extractRejectedRequestId(huge)).toBe(77);
	});
});
