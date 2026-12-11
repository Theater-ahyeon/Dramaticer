import type { ServerEventPayload } from "@dramaticer/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	BREAKPOINTS,
	MEDIA_QUERIES,
	getViewportTier,
	isMobileWidth,
	isTabletWidth,
	isWideWidth,
	matchBreakpoint,
} from "../src/lib/breakpoints";
import {
	COMPOSER_DRAFT_DEBOUNCE_MS,
	type DraftStorageLike,
	createComposerStore,
	loadStoryDraft,
} from "../src/lib/composer-store";
import { createOverlayStack } from "../src/lib/overlay-stack";
import { createResourceStore } from "../src/lib/resource-store";
import {
	KBD_OPEN_CLASS,
	attachVisualViewportKbdObserver,
	createShellStore,
	detectUiShellMode,
	syncKbdOpenClass,
} from "../src/lib/shell-store";
import {
	SHORTCUT_REGISTRY,
	dispatchShortcut,
	isEditableTarget,
	matchShortcut,
	shortcutChordKey,
	shortcutSignature,
} from "../src/lib/shortcuts";

function createMemoryStorage(): DraftStorageLike & {
	readonly data: Map<string, string>;
} {
	const data = new Map<string, string>();
	return {
		data,
		getItem: (key) => data.get(key) ?? null,
		setItem: (key, value) => {
			data.set(key, value);
		},
		removeItem: (key) => {
			data.delete(key);
		},
	};
}

describe("D6: breakpoints 单一常量源", () => {
	it("锁定 720 / 1200 / 1360 并准确判定视口档位与媒体查询", () => {
		expect(BREAKPOINTS).toEqual({ mobile: 720, tablet: 1200, wide: 1360 });
		expect(Object.isFrozen(BREAKPOINTS)).toBe(true);
		expect(isMobileWidth(719)).toBe(true);
		expect(isMobileWidth(720)).toBe(false);
		expect(isTabletWidth(720)).toBe(true);
		expect(isTabletWidth(1199)).toBe(true);
		expect(isTabletWidth(1200)).toBe(false);
		expect(isWideWidth(1359)).toBe(false);
		expect(isWideWidth(1360)).toBe(true);
		expect(getViewportTier(390)).toBe("mobile");
		expect(getViewportTier(900)).toBe("tablet");
		expect(getViewportTier(1280)).toBe("desktop");
		expect(getViewportTier(1440)).toBe("wide");

		const seenQueries: string[] = [];
		const hit = matchBreakpoint("mobile", (q) => {
			seenQueries.push(q);
			return { matches: q === MEDIA_QUERIES.mobile };
		});
		expect(hit).toBe(true);
		expect(seenQueries).toEqual(["(max-width: 719px)"]);
	});
});

describe("D4: ComposerStore（400ms 防抖草稿持久化与按故事隔离）", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("连续输入仅在 400ms 防抖后写一次存储，切故事立即冲刷并恢复各自草稿", () => {
		vi.useFakeTimers();
		const storage = createMemoryStorage();
		const setItemSpy = vi.spyOn(storage, "setItem");
		const store = createComposerStore({
			initialStoryId: "s1",
			storage,
			now: () => 1_000,
		});
		expect(COMPOSER_DRAFT_DEBOUNCE_MS).toBe(400);

		const updates: string[] = [];
		const unsub = store.subscribe(() => updates.push(store.getSnapshot().text));

		store.setText("你");
		store.setText("你好");
		store.setText("你好，雨夜");
		expect(updates).toEqual(["你", "你好", "你好，雨夜"]);
		// 399ms 内不落盘
		vi.advanceTimersByTime(399);
		expect(setItemSpy).not.toHaveBeenCalled();

		// 满 400ms 仅落盘一次
		vi.advanceTimersByTime(1);
		expect(loadStoryDraft("s1", storage)?.text).toBe("你好，雨夜");

		// 切故事到 s2：s1 未写更改先冲刷，s2 初始为空
		store.setText("你好，雨夜的酒馆");
		store.setStory("s2");
		expect(loadStoryDraft("s1", storage)?.text).toBe("你好，雨夜的酒馆");
		expect(store.getSnapshot().storyId).toBe("s2");
		expect(store.getSnapshot().text).toBe("");

		store.patch({ text: "旁白注记", sendKind: "ooc", oocNote: "克制一点" });
		store.flush();
		expect(loadStoryDraft("s2", storage)).toMatchObject({
			text: "旁白注记",
			sendKind: "ooc",
			oocNote: "克制一点",
		});

		// 切回 s1 无损恢复
		store.setStory("s1");
		expect(store.getSnapshot().text).toBe("你好，雨夜的酒馆");
		store.clear();
		expect(loadStoryDraft("s1", storage)).toBeNull();
		expect(store.getSnapshot().dirty).toBe(false);

		unsub();
		store.dispose();
	});
});

describe("D4 + X7/R1: ResourceStore（SWR + bootId 全量失效 + revision 去重）", () => {
	it("合并并发同 key 请求，保留旧值做 SWR，并在 bootId 变化时全量失效并重拉活跃订阅", async () => {
		const store = createResourceStore({ now: () => 10_000 });
		let calls = 0;
		const fetcher = vi.fn(async () => {
			calls += 1;
			return { count: calls };
		});

		// 并发两次 fetch 共享同一次请求
		const [r1, r2] = await Promise.all([
			store.fetch("story:s1:dock", fetcher),
			store.fetch("story:s1:dock", fetcher),
		]);
		expect(r1).toEqual({ count: 1 });
		expect(r2).toEqual({ count: 1 });
		expect(fetcher).toHaveBeenCalledTimes(1);

		// 订阅者存在时，首次 connected 记录 bootId，不触发全量失效
		const unsub = store.subscribe("story:s1:dock", () => {});
		store.bindChannel("story.updated", (k) => k.startsWith("story:"));
		const firstConn = store.applyConnectedEvent({
			bootId: "boot-1",
			versions: { "story.updated": 5 },
		});
		expect(firstConn.invalidatedAll).toBe(false);
		expect(fetcher).toHaveBeenCalledTimes(1);

		// 同一 bootId 重连且版本未增长 -> 无失效
		const sameConn = store.applyConnectedEvent({
			bootId: "boot-1",
			versions: { "story.updated": 5 },
		});
		expect(sameConn).toEqual({ invalidatedAll: false, changedChannels: [] });
		expect(fetcher).toHaveBeenCalledTimes(1);

		// X7/R1: 服务重启后 bootId 变化且版本号归零 -> 必须全量失效并重拉活跃资源
		const rebootConn = store.applyConnectedEvent({
			bootId: "boot-2",
			versions: { "story.updated": 0 },
		});
		expect(rebootConn.invalidatedAll).toBe(true);
		expect(store.getBootId()).toBe("boot-2");
		await Promise.resolve();
		await Promise.resolve();
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(store.getEntry<{ count: number }>("story:s1:dock").data).toEqual({
			count: 2,
		});

		// revision 去重：重复或旧 revision 事件直接忽略
		const ev1: ServerEventPayload = {
			kind: "story.updated",
			storyId: "s1",
			headRevision: 10,
			at: "2026-01-01T00:00:00Z",
		};
		const applied1 = store.applyServerEvent(ev1);
		expect(applied1.deduplicated).toBe(false);
		expect(applied1.invalidatedKeys).toContain("story:s1:dock");

		const dup = store.applyServerEvent({ ...ev1, headRevision: 10 });
		expect(dup.deduplicated).toBe(true);
		expect(dup.invalidatedKeys).toEqual([]);

		const older = store.applyServerEvent({ ...ev1, headRevision: 9 });
		expect(older.deduplicated).toBe(true);

		unsub();
		store.reset();
	});
});

describe("D4 + D1 + R2: ShellStore（路由、工作台、?ui=next 与 kbd-open）", () => {
	it("识别 ?ui=next 切壳参数，并通过 visualViewport 仅切换 kbd-open 标志", () => {
		expect(detectUiShellMode("")).toBe("v4");
		expect(detectUiShellMode("?foo=1")).toBe("v4");
		expect(detectUiShellMode("?ui=next")).toBe("next");
		expect(detectUiShellMode("?foo=1&ui=next")).toBe("next");

		const store = createShellStore({
			initialRoute: "/stories/s1/play",
			initialSearch: "?ui=next",
		});
		expect(store.getSnapshot()).toMatchObject({
			activeRoute: "/stories/s1/play",
			workbenchOpen: false,
			workbenchTab: "memory",
			uiMode: "next",
			kbdOpen: false,
		});

		store.setWorkbenchTab("director");
		expect(store.getSnapshot().workbenchOpen).toBe(true);
		expect(store.getSnapshot().workbenchTab).toBe("director");
		store.toggleWorkbench();
		expect(store.getSnapshot().workbenchOpen).toBe(false);

		const classes = new Set<string>();
		const fakeRoot = {
			classList: {
				add: (c: string) => classes.add(c),
				remove: (c: string) => classes.delete(c),
			} as unknown as DOMTokenList,
		};
		syncKbdOpenClass(true, fakeRoot);
		expect(classes.has(KBD_OPEN_CLASS)).toBe(true);
		syncKbdOpenClass(false, fakeRoot);
		expect(classes.has(KBD_OPEN_CLASS)).toBe(false);

		const listeners: (() => void)[] = [];
		let vpHeight = 800;
		const detach = attachVisualViewportKbdObserver(store, {
			viewport: {
				get height() {
					return vpHeight;
				},
				addEventListener: (
					_type: string,
					listener: EventListenerOrEventListenerObject,
				) => {
					if (typeof listener === "function") {
						listeners.push(() => listener({} as Event));
					}
				},
				removeEventListener: () => {
					listeners.length = 0;
				},
			},
			getWindowHeight: () => 800,
		});
		expect(store.getSnapshot().kbdOpen).toBe(false);
		vpHeight = 500;
		for (const fn of listeners) fn();
		expect(store.getSnapshot().kbdOpen).toBe(true);
		detach();
		expect(store.getSnapshot().kbdOpen).toBe(false);
	});
});

describe("D4 + §一: OverlayStack Esc 优先级与草稿零清除保证", () => {
	it("遵循 OverlayStack 栈顶 > 停止生成，永不清空写作台草稿，且 Android 返回键绝不停止生成", () => {
		const storage = createMemoryStorage();
		const composer = createComposerStore({ initialStoryId: "s1", storage });
		composer.setText("这段未发草稿绝不能被 Esc 清空");

		const stack = createOverlayStack();
		const closed: string[] = [];
		const onStopGeneration = vi.fn(() => true);

		stack.push({
			id: "drawer",
			kind: "drawer",
			close: () => closed.push("drawer"),
		});
		stack.push({
			id: "modal",
			kind: "modal",
			close: () => closed.push("modal"),
		});

		// 输入法组合态直接忽略
		expect(stack.handleEscape({ isComposing: true, onStopGeneration })).toBe(
			"none",
		);
		expect(closed).toEqual([]);

		// 栈顶先关
		expect(stack.handleEscape({ onStopGeneration })).toBe("overlay");
		expect(closed).toEqual(["modal"]);
		expect(onStopGeneration).not.toHaveBeenCalled();

		// 再按 Esc 关下一层
		expect(stack.handleEscape({ onStopGeneration })).toBe("overlay");
		expect(closed).toEqual(["modal", "drawer"]);
		expect(onStopGeneration).not.toHaveBeenCalled();

		// Android 返回键在空栈时绝不触发停止生成
		expect(stack.handleEscape({ isAndroidBack: true, onStopGeneration })).toBe(
			"none",
		);
		expect(onStopGeneration).not.toHaveBeenCalled();

		// 桌面 Esc 在空栈时才停止生成
		expect(stack.handleEscape({ onStopGeneration })).toBe("stop-generation");
		expect(onStopGeneration).toHaveBeenCalledTimes(1);

		// 写作台草稿毫发无损
		expect(composer.getSnapshot().text).toBe("这段未发草稿绝不能被 Esc 清空");
		composer.dispose();
	});
});

describe("D16 + §一: SHORTCUT_REGISTRY 单表契约、无重复绑定与可编辑区保护", () => {
	it("全表按 event.code 绑定、零重复键位、且无任何写法切换快捷键", () => {
		const ids = new Set<string>();
		const signatures = new Set<string>();
		const chords = new Set<string>();

		for (const binding of SHORTCUT_REGISTRY) {
			expect(binding.code.length).toBeGreaterThan(0);
			expect(ids.has(binding.id)).toBe(false);
			ids.add(binding.id);

			const sig = shortcutSignature(binding);
			expect(signatures.has(sig)).toBe(false);
			signatures.add(sig);

			const chord = shortcutChordKey(binding);
			expect(chords.has(chord)).toBe(false);
			chords.add(chord);

			// §一/D16：写法切换不绑定任何组合键，且禁止 Alt+Shift（中文输入法热键）
			expect(binding.id.toLowerCase()).not.toMatch(/turn.?mode|writing.?mode/);
			expect(Boolean(binding.alt && binding.shift)).toBe(false);
		}

		// 必含键位核对
		expect(ids.has("workbench.tab.1")).toBe(true);
		expect(ids.has("workbench.tab.4")).toBe(true);
		expect(ids.has("workbench.inspector")).toBe(true);
		expect(ids.has("palette.open")).toBe(true);
		expect(ids.has("floor.swipe.prev")).toBe(true);
		expect(ids.has("floor.swipe.next")).toBe(true);
		expect(ids.has("scene.prev")).toBe(true);
		expect(ids.has("scene.next")).toBe(true);
		expect(ids.has("floor.edit.inline")).toBe(true);
		expect(ids.has("story.undo")).toBe(true);
	});

	it("组合输入态一律静默，且可编辑区内绝不劫持方向键、数字键、方括号、E 与 Ctrl+Z", () => {
		const textareaTarget = { tagName: "TEXTAREA" } as unknown as EventTarget;
		const inputTarget = { tagName: "INPUT" } as unknown as EventTarget;
		const editableDiv = {
			tagName: "DIV",
			isContentEditable: true,
		} as unknown as EventTarget;
		const bodyTarget = { tagName: "BODY" } as unknown as EventTarget;

		expect(isEditableTarget(textareaTarget)).toBe(true);
		expect(isEditableTarget(inputTarget)).toBe(true);
		expect(isEditableTarget(editableDiv)).toBe(true);
		expect(isEditableTarget(bodyTarget)).toBe(false);

		const pushScope = new Set(["push-directions-visible"] as const);

		// 可编辑区内：方向键、裸数字键、[/]、E、Ctrl+Z 一律不劫持
		for (const target of [textareaTarget, inputTarget, editableDiv]) {
			expect(matchShortcut({ code: "ArrowLeft", target })).toBeNull();
			expect(matchShortcut({ code: "ArrowRight", target })).toBeNull();
			expect(
				matchShortcut({ code: "Digit1", target }, { activeScopes: pushScope }),
			).toBeNull();
			expect(matchShortcut({ code: "BracketLeft", target })).toBeNull();
			expect(matchShortcut({ code: "BracketRight", target })).toBeNull();
			expect(matchShortcut({ code: "KeyE", target })).toBeNull();
			expect(matchShortcut({ code: "KeyZ", ctrlKey: true, target })).toBeNull();
		}

		// isComposing 一律静默
		expect(
			matchShortcut({ code: "KeyK", ctrlKey: true, isComposing: true }),
		).toBeNull();
		expect(
			matchShortcut({ code: "ArrowLeft", keyCode: 229, target: bodyTarget }),
		).toBeNull();

		// 非可编辑区正确匹配并分发
		const preventDefault = vi.fn();
		const fired: string[] = [];
		const id = dispatchShortcut(
			{ code: "KeyK", ctrlKey: true, target: textareaTarget, preventDefault },
			{ "palette.open": () => fired.push("palette") },
		);
		expect(id).toBe("palette.open");
		expect(preventDefault).toHaveBeenCalledTimes(1);
		expect(fired).toEqual(["palette"]);

		expect(matchShortcut({ code: "Digit1", altKey: true })?.id).toBe(
			"workbench.tab.1",
		);
		expect(matchShortcut({ code: "KeyI", altKey: true })?.id).toBe(
			"workbench.inspector",
		);
		expect(matchShortcut({ code: "ArrowRight", target: bodyTarget })?.id).toBe(
			"floor.swipe.next",
		);
		expect(matchShortcut({ code: "BracketLeft", target: bodyTarget })?.id).toBe(
			"scene.prev",
		);
		expect(
			matchShortcut({ code: "KeyE", target: bodyTarget }, { isMobile: false })
				?.id,
		).toBe("floor.edit.inline");
		expect(
			matchShortcut({ code: "KeyE", target: bodyTarget }, { isMobile: true }),
		).toBeNull();
		expect(
			matchShortcut({ code: "KeyZ", ctrlKey: true, target: bodyTarget })?.id,
		).toBe("story.undo");
		expect(
			matchShortcut(
				{ code: "Digit2", target: bodyTarget },
				{ activeScopes: pushScope },
			)?.id,
		).toBe("direction.fill.2");
		expect(matchShortcut({ code: "Digit2", target: bodyTarget })).toBeNull();
	});
});
