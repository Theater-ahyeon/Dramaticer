import type {
	GlobalPluginsView,
	ImportStoryResult,
	LanAccessStatus,
	LanPairingTokenView,
	StoryView,
} from "@dramaticer/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

import { MiniDocument, MiniElement, MiniNode } from "./helpers/mini-dom";

function installMiniDom() {
	const store = new Map<string, string>();
	const winListeners = new Map<string, Set<EventListener>>();
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		HTMLElement: globalThis.HTMLElement,
		HTMLStyleElement: globalThis.HTMLStyleElement,
		Node: globalThis.Node,
		localStorage: globalThis.localStorage,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const doc = new MiniDocument();
	const localStorageMock = {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => {
			store.set(k, String(v));
		},
		removeItem: (k: string) => {
			store.delete(k);
		},
	};
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/" },
		innerWidth: 1440,
		innerHeight: 900,
		visualViewport: null,
		localStorage: localStorageMock,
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
		dispatchEvent: (event: Event) => {
			for (const fn of winListeners.get(event.type) ?? []) {
				fn(event);
			}
			return true;
		},
		setTimeout: globalThis.setTimeout.bind(globalThis),
		navigator: {
			userAgent: "vitest",
			clipboard: { writeText: vi.fn(async () => {}) },
		},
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
		localStorage: localStorageMock,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		win,
		winListeners,
		store,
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
		onClick?.({
			target: el,
			currentTarget: el,
			preventDefault: () => {},
			stopPropagation: () => {},
		});
		await Promise.resolve();
		await Promise.resolve();
	});
}

describe("W2-M2 局域网配对卡片、故事卡导出菜单、纸墨阅读主题包与桌面拖拽/安全模式桥", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("设置页支持局域网开关、配对码生成/作废、会话撤销与阅读主题包切换", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 2048,
			dbPath: "dramaticer.db",
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getSyncOplog").mockResolvedValue({
			deviceId: "dev-local-01",
			entries: [],
			latestSeq: 0,
		} as unknown as Awaited<ReturnType<typeof api.getSyncOplog>>);

		const disabledStatus: LanAccessStatus = {
			enabled: false,
			mode: "disabled",
			canManage: true,
			port: null,
			urls: [],
			activeTokenExpiresAt: null,
			activeSessions: 0,
			passwordEnabled: false,
			sessions: [],
		};
		const enabledStatus: LanAccessStatus = {
			enabled: true,
			mode: "dynamic",
			canManage: true,
			port: 8787,
			urls: ["http://example.invalid:8787"],
			activeTokenExpiresAt: null,
			activeSessions: 1,
			passwordEnabled: false,
			sessions: [
				{
					id: "sess-1",
					deviceName: "Pixel 9",
					userAgent: "Android",
					ip: "127.0.0.1",
					createdAt: "2026-12-13T00:00:00Z",
					lastSeenAt: "2026-12-13T01:00:00Z",
					expiresAt: "2026-12-20T00:00:00Z",
				},
			],
		};

		let currentStatus = disabledStatus;
		vi.spyOn(api.lan, "getStatus").mockImplementation(
			async () => currentStatus,
		);
		const enableSpy = vi
			.spyOn(api.lan, "enable")
			.mockImplementation(async () => {
				currentStatus = enabledStatus;
				return currentStatus;
			});
		const disableSpy = vi
			.spyOn(api.lan, "disable")
			.mockImplementation(async () => {
				currentStatus = disabledStatus;
				return currentStatus;
			});
		const tokenSpy = vi.spyOn(api.lan, "createPairingToken").mockResolvedValue({
			token: "ABCD-EFGH-JKLM-NPQR",
			expiresAt: "2026-12-13T02:00:00Z",
			ttlSeconds: 300,
			pairUrl: "http://example.invalid:8787/login?pair=ABCD-EFGH-JKLM-NPQR",
			pairUrls: ["http://example.invalid:8787/login?pair=ABCD-EFGH-JKLM-NPQR"],
			androidDeepLink:
				"dramaticer://pair?url=http%3A%2F%2Fexample.invalid%3A8787&pair=ABCD-EFGH-JKLM-NPQR",
		} satisfies LanPairingTokenView);
		const revokeSpy = vi
			.spyOn(api.lan, "revokeSession")
			.mockImplementation(async () => {
				currentStatus = { ...enabledStatus, activeSessions: 0, sessions: [] };
				return { revoked: true };
			});

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<MemoryRouter initialEntries={["/settings"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextSettingsView />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
			});

			const lanCard = byTestId(container, NEXT_TESTIDS.lanCard);
			expect(lanCard.textContent).toContain("未开启");

			await clickEl(byTestId(container, NEXT_TESTIDS.lanToggleBtn));
			expect(enableSpy).toHaveBeenCalledTimes(1);
			expect(
				byTestId(container, NEXT_TESTIDS.lanUrlsList).textContent,
			).toContain("http://example.invalid:8787");

			await clickEl(byTestId(container, NEXT_TESTIDS.lanGenTokenBtn));
			expect(tokenSpy).toHaveBeenCalledTimes(1);
			expect(byTestId(container, NEXT_TESTIDS.lanTokenCode).textContent).toBe(
				"ABCD-EFGH-JKLM-NPQR",
			);
			expect(
				byTestId(container, NEXT_TESTIDS.lanPairUrl).textContent,
			).toContain("/login?pair=");

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.lanRevokeSessionPrefix}sess-1`),
			);
			expect(revokeSpy).toHaveBeenCalledWith("sess-1");

			await clickEl(byTestId(container, NEXT_TESTIDS.lanToggleBtn));
			expect(disableSpy).toHaveBeenCalledTimes(1);

			// 切换纸与墨阅读主题包
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.themePackPrefix}warm-apricot`),
			);
			expect(env.doc.documentElement.dataset.themePack).toBe("warm-apricot");
			expect(env.doc.documentElement.dataset.theme).toBe("light");
			expect(env.store.get("dramaticer.themePack")).toBe("warm-apricot");

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.themePackPrefix}pine-soot-care`),
			);
			expect(env.doc.documentElement.dataset.themePack).toBe("pine-soot-care");
			expect(env.doc.documentElement.dataset.theme).toBe("dark");

			// 切回默认主题包：从「跟随系统」还原时应清除被主题包覆盖的 data-theme
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.themePackPrefix}default`),
			);
			expect(env.doc.documentElement.dataset.themePack).toBeUndefined();
			expect(env.doc.documentElement.dataset.theme).toBeUndefined();
			expect(env.doc.documentElement.dataset.oled).toBeUndefined();
			expect(env.doc.documentElement.dataset.warmPaper).toBeUndefined();

			// 若此前显式保存了 OLED 纯黑（或暖纸），从主题包切回 default 时应完整还原
			env.store.set("dramaticer.theme", "dark");
			env.store.set("dramaticer.oled", "1");
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.themePackPrefix}warm-apricot`),
			);
			expect(env.doc.documentElement.dataset.theme).toBe("light");
			expect(env.doc.documentElement.dataset.oled).toBeUndefined();

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.themePackPrefix}default`),
			);
			expect(env.doc.documentElement.dataset.themePack).toBeUndefined();
			expect(env.doc.documentElement.dataset.theme).toBe("dark");
			expect(env.doc.documentElement.dataset.oled).toBe("1");
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("书架卡片导出菜单触发 .png / .charx / .dramaticer.zip 导出并落盘下载", async () => {
		const env = installMiniDom();
		const createUrlSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:mock-card");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

		const cardSpy = vi
			.spyOn(api, "exportStoryCard")
			.mockImplementation(async (_id, format) => ({
				bytes: new Uint8Array([1, 2, 3, 4]),
				filename: format === "png" ? "雾港.png" : "雾港.charx",
			}));
		const packSpy = vi.spyOn(api, "exportStoryPack").mockResolvedValue({
			bytes: new Uint8Array([80, 75, 3, 4]),
			filename: "雾港.dramaticer.zip",
		});

		const story: StoryView = {
			id: "story-export-ui",
			title: "雾港旧档",
			createdAt: "2026-12-13T00:00:00Z",
			headNodeId: "n-1",
			floors: 4,
			lines: 1,
			openPromises: 1,
		};

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<ToastProvider>
						<NextShelfStoryCard
							story={story}
							isArchived={false}
							onOpen={() => {}}
							onRenamed={() => {}}
							onMetaUpdated={() => {}}
							onArchived={() => {}}
							onRestored={() => {}}
							onError={() => {}}
						/>
					</ToastProvider>,
				);
			});

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${story.id}`,
				),
			);
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryExportPngPrefix}${story.id}`,
				),
			);
			expect(cardSpy).toHaveBeenCalledWith(story.id, "png", undefined);
			expect(env.doc.lastClickedAnchor?.download).toBe("雾港.png");

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${story.id}`,
				),
			);
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryExportCharxPrefix}${story.id}`,
				),
			);
			expect(cardSpy).toHaveBeenCalledWith(story.id, "charx", undefined);
			expect(env.doc.lastClickedAnchor?.download).toBe("雾港.charx");

			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${story.id}`,
				),
			);
			await clickEl(
				byTestId(
					container,
					`${NEXT_TESTIDS.shelfStoryExportZipPrefix}${story.id}`,
				),
			);
			expect(packSpy).toHaveBeenCalledWith(story.id);
			expect(createUrlSpy).toHaveBeenCalledTimes(3);
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("桌面端拖拽事件 dramaticer:desktop-file-drop 导入角色卡，安全模式横幅可恢复默认配置", async () => {
		const env = installMiniDom();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [
				{
					id: "c1",
					enabled: true,
					api: "openai",
					model: "gpt-4o",
					hasKey: true,
				},
			],
			roles: { writer: "c1", settler: "c1", planner: "c1" },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "listStories").mockResolvedValue([]);
		vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "native.canon": true },
		} as unknown as GlobalPluginsView);
		const updatePluginsSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.canon": false },
			} as unknown as GlobalPluginsView);
		const importSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "s-dropped",
				title: "拖入的角色卡",
				createdAt: "2026-12-13T00:00:00Z",
				headNodeId: "n-0",
			},
			cardName: "拖入的角色卡",
		} as unknown as ImportStoryResult);

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		try {
			await act(async () => {
				root.render(
					<MemoryRouter initialEntries={["/?safe_css=1&safe_mode=1"]}>
						<NextShellRoot />
					</MemoryRouter>,
				);
			});

			expect(
				queryTestId(container, NEXT_TESTIDS.safeModeBanner),
			).not.toBeNull();
			await clickEl(byTestId(container, NEXT_TESTIDS.safeModeResetPluginsBtn));
			expect(updatePluginsSpy).toHaveBeenCalledTimes(1);

			await act(async () => {
				env.win.dispatchEvent(
					new CustomEvent("dramaticer:desktop-file-drop", {
						detail: {
							name: "hero.png",
							base64: btoa("fake-png-bytes"),
						},
					}),
				);
				await Promise.resolve();
				await Promise.resolve();
			});
			expect(importSpy).toHaveBeenCalledWith({
				card: { format: "png", data: btoa("fake-png-bytes") },
			});
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});
});
