import { readFileSync } from "node:fs";
import vm from "node:vm";
import type {
	StoryFloorsView,
	StoryPath,
	StoryTree,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlayHeader, resolveStoryFloorCount } from "../src/v4/PlayHeader";
import { nextDisplayTheme } from "../src/v4/Shell";
import {
	getRegisteredModalCount,
	registerModal,
} from "../src/v4/useModalFocusTrap";

const readRepoFile = (rel: string): string =>
	readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

const readPublicBinary = (name: string): Buffer =>
	readFileSync(new URL(`../public/${name}`, import.meta.url));

function makeNode(
	id: string,
	parentId: string | null,
	role: "user" | "assistant" = "assistant",
): StoryPath["nodes"][number] {
	return {
		id,
		storyId: "s-long",
		parentId,
		role,
		raw: `内容-${id}`,
		createdAt: "2026-12-07T00:00:00Z",
		images: [],
	};
}

describe("Wave A3：Web P0 修复与 PWA 防毒化回归测试", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("1. useModalFocusTrap 移除全局 document.body MutationObserver 并支持显式模态栈入栈/还原焦点", () => {
		const trapSrc = readRepoFile("packages/web/src/v4/useModalFocusTrap.ts");
		expect(trapSrc).not.toContain("MutationObserver");

		class FakeElement {}
		const makeFakeEl = (opts: {
			readonly tagName?: string;
			readonly focusables?: HTMLElement[];
			readonly onFocus?: () => void;
		}): HTMLElement => {
			const children = opts.focusables ?? [];
			const inst = new FakeElement();
			return Object.assign(inst, {
				tagName: opts.tagName ?? "DIV",
				isConnected: true,
				contains(target: unknown) {
					return target === inst || children.includes(target as HTMLElement);
				},
				querySelectorAll() {
					return children;
				},
				getClientRects() {
					return [{ width: 100, height: 40 }];
				},
				focus() {
					opts.onFocus?.();
				},
			}) as unknown as HTMLElement;
		};
		vi.stubGlobal("HTMLElement", FakeElement);

		const focusLog: string[] = [];
		const triggerBtn = makeFakeEl({
			tagName: "BUTTON",
			onFocus: () => focusLog.push("trigger"),
		});
		const modalABtn = makeFakeEl({
			tagName: "BUTTON",
			onFocus: () => focusLog.push("modalA-btn"),
		});
		const modalA = makeFakeEl({
			focusables: [modalABtn],
		});
		const modalBBtn = makeFakeEl({
			tagName: "BUTTON",
			onFocus: () => focusLog.push("modalB-btn"),
		});
		const modalB = makeFakeEl({
			focusables: [modalBBtn],
		});

		const fakeDoc = { activeElement: triggerBtn as unknown };
		vi.stubGlobal("document", fakeDoc);

		expect(getRegisteredModalCount()).toBe(0);
		const unregisterA = registerModal(modalA);
		expect(getRegisteredModalCount()).toBe(1);
		expect(focusLog).toEqual(["modalA-btn"]);
		fakeDoc.activeElement = modalABtn;

		const unregisterB = registerModal(modalB);
		expect(getRegisteredModalCount()).toBe(2);
		expect(focusLog).toEqual(["modalA-btn", "modalB-btn"]);
		fakeDoc.activeElement = modalBBtn;

		unregisterB();
		expect(getRegisteredModalCount()).toBe(1);
		expect(focusLog).toEqual(["modalA-btn", "modalB-btn", "modalA-btn"]);
		fakeDoc.activeElement = modalABtn;

		unregisterA();
		expect(getRegisteredModalCount()).toBe(0);
		expect(focusLog).toEqual([
			"modalA-btn",
			"modalB-btn",
			"modalA-btn",
			"trigger",
		]);
	});

	it("2. resolveStoryFloorCount 与 PlayHeader 在长对话分页（60 条窗口 / 130 楼）下展示真实楼层深度", () => {
		const pagedNodes = Array.from({ length: 60 }, (_, idx) => {
			const floorNo = 71 + idx;
			const role = floorNo % 2 === 0 ? "assistant" : "user";
			return makeNode(
				`n${floorNo}`,
				floorNo === 71 ? "n70" : `n${floorNo - 1}`,
				role,
			);
		});
		const pagedPath: StoryPath = {
			storyId: "s-long",
			headNodeId: "n130",
			headRevision: 130,
			hasMore: true,
			hasMoreAfter: false,
			startFloorNo: 71,
			nodes: pagedNodes,
		};
		expect(
			resolveStoryFloorCount({
				path: pagedPath,
				nodes: pagedNodes,
				metaById: new Map(),
				lastAssistant: pagedNodes.at(-1),
				tree: null,
			}),
		).toBe(130);

		// 即使缺少 startFloorNo，也能从 metaById.no 拿到真实深度 130
		const metaMap = new Map<string, StoryFloorsView["floors"][number]>([
			[
				"n130",
				{
					nodeId: "n130",
					role: "assistant",
					no: 130,
					slate: null,
					notes: [],
					cost: null,
				},
			],
		]);
		expect(
			resolveStoryFloorCount({
				path: { ...pagedPath, startFloorNo: undefined },
				nodes: pagedNodes,
				metaById: metaMap,
				lastAssistant: pagedNodes.at(-1),
				tree: null,
			}),
		).toBe(130);

		// 跳转历史中段（hasMoreAfter: true）时从完整 StoryTree 计算主线深度
		const treeNodes: StoryTree["nodes"] = Array.from(
			{ length: 130 },
			(_, idx) => {
				const floorNo = idx + 1;
				return {
					id: `n${floorNo}`,
					parentId: floorNo === 1 ? null : `n${floorNo - 1}`,
					role: floorNo % 2 === 0 ? "assistant" : "user",
					createdAt: "2026-12-07T00:00:00Z",
					preview: "",
					childIds: floorNo === 130 ? [] : [`n${floorNo + 1}`],
				};
			},
		);
		const tree: StoryTree = {
			storyId: "s-long",
			headNodeId: "n130",
			roots: ["n1"],
			nodes: treeNodes,
		};
		expect(
			resolveStoryFloorCount({
				path: {
					storyId: "s-long",
					headNodeId: "n130",
					hasMore: false,
					hasMoreAfter: true,
					startFloorNo: 1,
					nodes: pagedNodes.slice(0, 20),
				},
				nodes: pagedNodes.slice(0, 20),
				metaById: new Map(),
				tree,
				headNodeId: "n130",
			}),
		).toBe(130);

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s-long"
					title="长故事"
					branches={[]}
					headNodeId="n130"
					treeNodeCount={130}
					floorCount={130}
					totalDepth={130}
					busy={false}
					dockOpen={false}
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("第 130 楼");
	});

	it("3. Shell 侧栏主题切换保留 warm-paper 与 oled 状态，不被 light/dark 抹掉", () => {
		expect(nextDisplayTheme("auto")).toBe("dark");
		expect(nextDisplayTheme("dark")).toBe("oled");
		expect(nextDisplayTheme("oled")).toBe("light");
		expect(nextDisplayTheme("light")).toBe("warm-paper");
		expect(nextDisplayTheme("warm-paper")).toBe("auto");

		const shellSrc = readRepoFile("packages/web/src/v4/Shell.tsx");
		expect(shellSrc).toContain("storedDisplayTheme");
		expect(shellSrc).toContain("onDisplayThemeChange");
		expect(shellSrc).toContain("setDisplayTheme");
	});

	it("4. PlayFloorList 修复候选父节点引用，Play/Header/FloorList/Composer 全链路门控 active", () => {
		const floorListSrc = readRepoFile("packages/web/src/v4/PlayFloorList.tsx");
		expect(floorListSrc).toContain(
			"collectSiblingIds(\n\t\t\ttree.data,\n\t\t\tsession.lastAssistant?.parentId ?? null,",
		);
		expect(floorListSrc).not.toContain("collectSiblingIds(tree.data, lastId)");
		expect(floorListSrc).toContain("if (!active || busy || lastId === null)");
		expect(floorListSrc).toContain("if (!active) return;");

		const playSrc = readRepoFile("packages/web/src/v4/Play.tsx");
		expect(playSrc).toContain("active={active}");

		const headerSrc = readRepoFile("packages/web/src/v4/PlayHeader.tsx");
		expect(headerSrc).toContain("if (!active) return;");
		expect(headerSrc).toContain("shellActions.openShortcuts()");
		expect(headerSrc).not.toContain("<ShortcutsModal");
		const shellSrc = readRepoFile("packages/web/src/v4/Shell.tsx");
		expect(shellSrc).toContain("<ShortcutsModal");

		const composerSrc = readRepoFile("packages/web/src/v4/PlayComposer.tsx");
		expect(composerSrc).toContain(
			'useOverlayEscape(\n\t\t"play-composer-abort",\n\t\tactive && busy',
		);
	});

	it("5. PWA PNG 图标规格正确且 sw.js 严格校验 Content-Type 防 HTML 缓存毒化（含 manifest network-first）", async () => {
		const checkPng = (name: string, expectedW: number, expectedH: number) => {
			const buf = readPublicBinary(name);
			expect(buf.subarray(0, 8)).toEqual(
				Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			);
			expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
			expect(buf.readUInt32BE(16)).toBe(expectedW);
			expect(buf.readUInt32BE(20)).toBe(expectedH);
		};
		checkPng("icon-192.png", 192, 192);
		checkPng("icon-512.png", 512, 512);
		checkPng("apple-touch-icon.png", 180, 180);

		const manifest = JSON.parse(
			readRepoFile("packages/web/public/manifest.webmanifest"),
		) as { icons: { src: string; sizes: string; type: string }[] };
		expect(
			manifest.icons.some(
				(i) => i.src === "/icon-192.png" && i.sizes === "192x192",
			),
		).toBe(true);
		expect(
			manifest.icons.some(
				(i) => i.src === "/icon-512.png" && i.sizes === "512x512",
			),
		).toBe(true);

		const indexHtml = readRepoFile("packages/web/index.html");
		expect(indexHtml).toContain('href="/icon-192.png"');
		expect(indexHtml).toContain('href="/apple-touch-icon.png"');

		// 在隔离沙箱中执行 sw.js，验证防毒化与 network-first 行为
		const swSource = readRepoFile("packages/web/public/sw.js");
		const listeners = new Map<string, (event: unknown) => void>();
		const cacheMap = new Map<string, Response>();
		const fakeCache = {
			match: async (req: Request | string) => {
				const url = typeof req === "string" ? req : req.url;
				return cacheMap.get(url);
			},
			put: async (req: Request | string, res: Response) => {
				const url = typeof req === "string" ? req : req.url;
				cacheMap.set(url, res);
			},
			delete: async (req: Request | string) => {
				const url = typeof req === "string" ? req : req.url;
				return cacheMap.delete(url);
			},
		};
		let fetchHandler!: (url: string) => Promise<Response>;
		const context = vm.createContext({
			URL,
			Set,
			Promise,
			caches: {
				open: async () => fakeCache,
				keys: async () => ["dramaticer-assets-v1", "dramaticer-assets-v2"],
				delete: async () => true,
			},
			fetch: (req: Request) => fetchHandler(req.url),
			self: {
				location: { origin: "http://127.0.0.1:8787" },
				skipWaiting: () => {},
				clients: { claim: async () => {} },
				addEventListener: (type: string, cb: (event: unknown) => void) => {
					listeners.set(type, cb);
				},
			},
		});
		vm.runInContext(swSource, context);

		const onFetch = listeners.get("fetch");
		expect(onFetch).toBeDefined();
		const dispatchFetch = async (url: string): Promise<Response> => {
			let responded: Promise<Response> | null = null;
			onFetch?.({
				request: {
					method: "GET",
					url,
					headers: new Headers(),
				},
				respondWith: (p: Promise<Response>) => {
					responded = p;
				},
			});
			if (responded === null) {
				throw new Error(`Expected sw.js respondWith for ${url}`);
			}
			return await responded;
		};

		const basicResponse = (
			body: string,
			contentType: string,
			status = 200,
		): Response => {
			const res = new Response(body, {
				status,
				headers: { "content-type": contentType },
			});
			Object.defineProperty(res, "type", { value: "basic" });
			return res;
		};

		// 1) 缺失 JS 返回 200 text/html SPA 回退 -> 绝不写入缓存
		fetchHandler = async () =>
			basicResponse("<!doctype html><html></html>", "text/html; charset=utf-8");
		const poisonedJs = await dispatchFetch(
			"http://127.0.0.1:8787/assets/missing-hash.js",
		);
		expect(poisonedJs.status).toBe(200);
		expect(cacheMap.size).toBe(0);

		// 2) 缺失 CSS 返回 200 text/html -> 绝不写入缓存
		const poisonedCss = await dispatchFetch(
			"http://127.0.0.1:8787/assets/missing-hash.css",
		);
		expect(poisonedCss.status).toBe(200);
		expect(cacheMap.size).toBe(0);

		// 3) 真实 JS / CSS 正常写入缓存
		fetchHandler = async (url) =>
			url.endsWith(".css")
				? basicResponse("body{}", "text/css; charset=utf-8")
				: basicResponse(
						"console.log(1)",
						"application/javascript; charset=utf-8",
					);
		await dispatchFetch("http://127.0.0.1:8787/assets/app-ok.js");
		await dispatchFetch("http://127.0.0.1:8787/assets/app-ok.css");
		expect(cacheMap.has("http://127.0.0.1:8787/assets/app-ok.js")).toBe(true);
		expect(cacheMap.has("http://127.0.0.1:8787/assets/app-ok.css")).toBe(true);

		// 4) /manifest.webmanifest 走 network-first，联网拿到新版本，断网回退缓存
		fetchHandler = async () =>
			basicResponse('{"name":"Dramaticer v2"}', "application/manifest+json");
		const m1 = await dispatchFetch(
			"http://127.0.0.1:8787/manifest.webmanifest",
		);
		expect(await m1.text()).toContain("Dramaticer v2");

		fetchHandler = async () =>
			basicResponse('{"name":"Dramaticer v3"}', "application/manifest+json");
		const m2 = await dispatchFetch(
			"http://127.0.0.1:8787/manifest.webmanifest",
		);
		expect(await m2.text()).toContain("Dramaticer v3");

		fetchHandler = async () => {
			throw new Error("offline");
		};
		const mOffline = await dispatchFetch(
			"http://127.0.0.1:8787/manifest.webmanifest",
		);
		expect(await mOffline.text()).toContain("Dramaticer v3");

		// 5) public/sw.js 保留 dramaticer-assets-v2 开发回退，且 vite.config.ts 在构建时按 dist/index.html 哈希自动戳入 CACHE_NAME
		expect(swSource).toContain('const CACHE_NAME = "dramaticer-assets-v2";');
		const viteConfigSrc = readRepoFile("packages/web/vite.config.ts");
		expect(viteConfigSrc).toContain("stampSwCacheNamePlugin");
		expect(viteConfigSrc).toContain("dramaticer-assets-");
	});
});
