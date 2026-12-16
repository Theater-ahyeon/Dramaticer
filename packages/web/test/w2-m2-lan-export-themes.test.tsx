import type {
	GlobalPluginsView,
	ImportStoryResult,
	LanAccessStatus,
	LanPairingTokenView,
	StoryView,
} from "@dramaticer/protocol";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, syncAutoApi } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
import { NextShellRoot } from "../src/shell/NextShellRoot";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

describe("W2-M2 局域网配对卡片、故事卡导出菜单、纸墨阅读主题包与桌面拖拽/安全模式桥", () => {
	const origVisualViewport = Object.getOwnPropertyDescriptor(
		window,
		"visualViewport",
	);

	afterEach(() => {
		if (origVisualViewport) {
			Object.defineProperty(window, "visualViewport", origVisualViewport);
		}
		document.documentElement.removeAttribute("data-theme-pack");
		document.documentElement.removeAttribute("data-theme");
		document.documentElement.removeAttribute("data-oled");
		document.documentElement.removeAttribute("data-warm-paper");
		vi.restoreAllMocks();
	});

	it("设置页支持局域网开关、配对码生成/作废、会话撤销与阅读主题包切换", async () => {
		Object.defineProperty(window, "visualViewport", {
			value: null,
			configurable: true,
			writable: true,
		});
		vi.spyOn(syncAutoApi, "getSyncAutoStatus").mockResolvedValue({
			config: {
				enabled: false,
				hasPassphrase: false,
				debounceMs: 2_000,
				pollIntervalMs: 15_000,
				syncMediaOnPull: true,
				transport: null,
			},
			status: {
				enabled: false,
				running: false,
				state: "idle",
				deviceId: "dev-local-01",
				transportKind: null,
				lastSyncAt: null,
				lastPushAt: null,
				lastPullAt: null,
				lastError: null,
				pendingConflictCount: 0,
				conflictRetryCount: 0,
				nextRetryAt: null,
				pushedSegments: 0,
				pulledSegments: 0,
				pushedBlobs: 0,
				pulledBlobs: 0,
			},
		});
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

		render(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		await waitFor(() => {
			expect(screen.getByTestId(NEXT_TESTIDS.lanCard).textContent).toContain(
				"未开启",
			);
		});

		const clickWhenEnabled = async (testId: string) => {
			const btn = (await screen.findByTestId(testId)) as HTMLButtonElement;
			await waitFor(() => {
				expect(btn.disabled).toBe(false);
			});
			fireEvent.click(btn);
		};

		await clickWhenEnabled(NEXT_TESTIDS.lanToggleBtn);
		await waitFor(() => {
			expect(enableSpy).toHaveBeenCalledTimes(1);
			expect(
				screen.getByTestId(NEXT_TESTIDS.lanUrlsList).textContent,
			).toContain("http://example.invalid:8787");
		});

		await clickWhenEnabled(NEXT_TESTIDS.lanGenTokenBtn);
		await waitFor(() => {
			expect(tokenSpy).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId(NEXT_TESTIDS.lanTokenCode).textContent).toBe(
				"ABCD-EFGH-JKLM-NPQR",
			);
		});
		expect(screen.getByTestId(NEXT_TESTIDS.lanPairUrl).textContent).toContain(
			"/login?pair=",
		);

		await clickWhenEnabled(`${NEXT_TESTIDS.lanRevokeSessionPrefix}sess-1`);
		await waitFor(() => {
			expect(revokeSpy).toHaveBeenCalledWith("sess-1");
		});

		await clickWhenEnabled(NEXT_TESTIDS.lanToggleBtn);
		await waitFor(() => {
			expect(disableSpy).toHaveBeenCalledTimes(1);
		});

		// 切换纸与墨阅读主题包
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.themePackPrefix}warm-apricot`),
		);
		expect(document.documentElement.dataset.themePack).toBe("warm-apricot");
		expect(document.documentElement.dataset.theme).toBe("light");
		expect(localStorage.getItem("dramaticer.themePack")).toBe("warm-apricot");

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.themePackPrefix}pine-soot-care`),
		);
		expect(document.documentElement.dataset.themePack).toBe("pine-soot-care");
		expect(document.documentElement.dataset.theme).toBe("dark");

		// 切回默认主题包：从「跟随系统」还原时应清除被主题包覆盖的 data-theme
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.themePackPrefix}default`),
		);
		expect(document.documentElement.dataset.themePack).toBeUndefined();
		expect(document.documentElement.dataset.theme).toBeUndefined();
		expect(document.documentElement.dataset.oled).toBeUndefined();
		expect(document.documentElement.dataset.warmPaper).toBeUndefined();

		// 若此前显式保存了 OLED 纯黑（或暖纸），从主题包切回 default 时应完整还原
		localStorage.setItem("dramaticer.theme", "dark");
		localStorage.setItem("dramaticer.oled", "1");
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.themePackPrefix}warm-apricot`),
		);
		expect(document.documentElement.dataset.theme).toBe("light");
		expect(document.documentElement.dataset.oled).toBeUndefined();

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.themePackPrefix}default`),
		);
		expect(document.documentElement.dataset.themePack).toBeUndefined();
		expect(document.documentElement.dataset.theme).toBe("dark");
		expect(document.documentElement.dataset.oled).toBe("1");
	});

	it("书架卡片导出菜单触发 .png / .charx / .dramaticer.zip 导出并落盘下载", async () => {
		const createUrlSpy = vi
			.spyOn(URL, "createObjectURL")
			.mockReturnValue("blob:mock-card");
		vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const clickedDownloads: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
			this: HTMLAnchorElement,
		) {
			clickedDownloads.push(this.download);
		});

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

		render(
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

		const exportBtn = () =>
			screen.getByTestId(
				`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${story.id}`,
			) as HTMLButtonElement;
		const openExportMenu = async () => {
			await waitFor(() => {
				expect(exportBtn().disabled).toBe(false);
			});
			fireEvent.click(exportBtn());
		};

		await openExportMenu();
		fireEvent.click(
			await screen.findByTestId(
				`${NEXT_TESTIDS.shelfStoryExportPngPrefix}${story.id}`,
			),
		);
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledWith(story.id, "png", undefined);
			expect(clickedDownloads.at(-1)).toBe("雾港.png");
		});

		await openExportMenu();
		fireEvent.click(
			await screen.findByTestId(
				`${NEXT_TESTIDS.shelfStoryExportCharxPrefix}${story.id}`,
			),
		);
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledWith(story.id, "charx", undefined);
			expect(clickedDownloads.at(-1)).toBe("雾港.charx");
		});

		await openExportMenu();
		fireEvent.click(
			await screen.findByTestId(
				`${NEXT_TESTIDS.shelfStoryExportZipPrefix}${story.id}`,
			),
		);
		await waitFor(() => {
			expect(packSpy).toHaveBeenCalledWith(story.id);
			expect(createUrlSpy).toHaveBeenCalledTimes(3);
		});
	});

	it("桌面端拖拽事件 dramaticer:desktop-file-drop 导入角色卡，安全模式横幅可恢复默认配置", async () => {
		Object.defineProperty(window, "visualViewport", {
			value: null,
			configurable: true,
			writable: true,
		});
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

		render(
			<MemoryRouter initialEntries={["/?safe_css=1&safe_mode=1"]}>
				<NextShellRoot />
			</MemoryRouter>,
		);

		expect(
			await screen.findByTestId(NEXT_TESTIDS.safeModeBanner),
		).not.toBeNull();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.safeModeResetPluginsBtn));
		await waitFor(() => {
			expect(updatePluginsSpy).toHaveBeenCalledTimes(1);
		});

		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("dramaticer:desktop-file-drop", {
					detail: {
						name: "hero.png",
						base64: btoa("fake-png-bytes"),
					},
				}),
			);
		});
		await waitFor(() => {
			expect(importSpy).toHaveBeenCalledWith({
				card: { format: "png", data: btoa("fake-png-bytes") },
			});
		});
	});

	it("安全模式重置插件失败时显示错误且不报成功、不写本机开关", async () => {
		localStorage.clear();
		Object.defineProperty(window, "visualViewport", {
			value: null,
			configurable: true,
			writable: true,
		});
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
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
			.mockRejectedValue(new Error("重置服务端插件失败"));

		render(
			<MemoryRouter initialEntries={["/?safe_css=1&safe_mode=1"]}>
				<NextShellRoot />
			</MemoryRouter>,
		);

		expect(await screen.findByTestId(NEXT_TESTIDS.safeModeBanner)).toBeTruthy();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.safeModeResetPluginsBtn));
		await waitFor(() => {
			expect(updatePluginsSpy).toHaveBeenCalledTimes(1);
			expect(screen.getByText("重置服务端插件失败")).toBeTruthy();
		});
		expect(screen.queryByText("已重置扩展开关并清除自定义样式")).toBeNull();
		expect(screen.getByTestId(NEXT_TESTIDS.safeModeBanner)).toBeTruthy();
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
	});
});
