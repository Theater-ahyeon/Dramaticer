import type { GlobalPluginsView, StoryPluginsView } from "@dramaticer/protocol";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import { NextSettingsModulesSection } from "../src/shell/NextSettingsModulesSection";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

describe("按需模块开关保存失败", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it("保存失败时显示错误，不把开关显示成已开启，也不写入本机开关", async () => {
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		const updateSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockRejectedValue(new Error("保存失败：插件作用域不可写"));

		render(
			<MemoryRouter>
				<ToastProvider>
					<NextShellProvider active={false}>
						<NextSettingsModulesSection />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const toggle = await screen.findByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
		);
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		fireEvent.click(toggle);

		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith({
				switches: { "native.visual-stage": true },
			});
			expect(screen.getByText("保存失败：插件作用域不可写")).toBeTruthy();
		});
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		expect(toggle.textContent).toBe("已关闭");
		expect(screen.queryByText("已启用「视觉舞台与插图」")).toBeNull();
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
	});

	it("保存成功后服务端故事清单的 plugins[].enabled 变为 true，且不写 localStorage", async () => {
		let storyEnabled = false;
		const storyPluginsView = (enabled: boolean): StoryPluginsView =>
			({
				storyId: "story-1",
				profileId: "next-gen-native",
				scopeRevision: 1,
				profiles: [],
				plugins: [{ id: "native.visual-stage", enabled }],
				options: {},
				loreMigration: {
					totalCount: 0,
					migratedCount: 0,
					pendingCount: 0,
					migratedAt: null,
				},
			}) as unknown as StoryPluginsView;
		vi.spyOn(api, "getStoryPlugins").mockImplementation(async () =>
			storyPluginsView(storyEnabled),
		);
		const updateStorySpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockImplementation(async (_storyId, req) => {
				storyEnabled = req.switches?.["native.visual-stage"] === true;
				return storyPluginsView(storyEnabled);
			});
		const updateGlobalSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.visual-stage": true },
			} as unknown as GlobalPluginsView);

		render(
			<MemoryRouter>
				<ToastProvider>
					<NextShellProvider active={false} initialStoryId="story-1">
						<NextSettingsModulesSection />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const toggle = await screen.findByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
		);
		await waitFor(() => {
			expect(api.getStoryPlugins).toHaveBeenCalledWith("story-1");
		});
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		await act(async () => {
			fireEvent.click(toggle);
		});
		await waitFor(() => {
			expect(toggle.getAttribute("aria-checked")).toBe("true");
		});
		expect(updateGlobalSpy).toHaveBeenCalledWith({
			switches: { "native.visual-stage": true },
		});
		expect(updateStorySpy).toHaveBeenCalledWith("story-1", {
			switches: { "native.visual-stage": true },
		});
		expect(storyEnabled).toBe(true);
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
	});

	it("故事级开关保存失败时显示错误，开关回到服务端故事值且不报成功", async () => {
		const storyPluginsView = (enabled: boolean): StoryPluginsView =>
			({
				storyId: "story-1",
				profileId: "next-gen-native",
				scopeRevision: 1,
				profiles: [],
				plugins: [{ id: "native.visual-stage", enabled }],
				options: {},
				loreMigration: {
					totalCount: 0,
					migratedCount: 0,
					pendingCount: 0,
					migratedAt: null,
				},
			}) as unknown as StoryPluginsView;
		vi.spyOn(api, "getStoryPlugins").mockResolvedValue(storyPluginsView(false));
		const updateGlobalSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.visual-stage": true },
			} as unknown as GlobalPluginsView);
		const updateStorySpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockRejectedValue(new Error("保存故事插件失败"));

		render(
			<MemoryRouter>
				<ToastProvider>
					<NextShellProvider active={false} initialStoryId="story-1">
						<NextSettingsModulesSection />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const toggle = await screen.findByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.visual-stage`,
		);
		await waitFor(() => {
			expect(api.getStoryPlugins).toHaveBeenCalledWith("story-1");
		});
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		fireEvent.click(toggle);
		await waitFor(() => {
			expect(updateGlobalSpy).toHaveBeenCalledWith({
				switches: { "native.visual-stage": true },
			});
			expect(updateStorySpy).toHaveBeenCalledWith("story-1", {
				switches: { "native.visual-stage": true },
			});
			expect(screen.getByText("保存故事插件失败")).toBeTruthy();
		});
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		expect(toggle.textContent).toBe("已关闭");
		expect(screen.queryByText("已启用「视觉舞台与插图」")).toBeNull();
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
	});
});
