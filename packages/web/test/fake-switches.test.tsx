import {
	DEFAULT_IMAGE_CONFIG,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StoryBootstrapView,
	type StorySandboxView,
} from "@dramaticer/protocol";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { createAssetsApi } from "../src/api/assets";
import { ApiClient } from "../src/api/client";
import { HttpTransport } from "../src/api/http";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

const RENDERERS: StorySandboxView = {
	storyId: "s-renderers",
	allowedDomains: [],
	allowedDomainGroups: { media: [], cdn: [], api: [] },
	detectedDomains: [],
	detectedDomainSuggestions: [],
	grantedCapabilities: [],
	regexRuleCount: 1,
	renderers: [
		{
			id: "st-content-regex",
			plugin: "st-compat",
			name: "卡片美化正则",
			permissions: [],
			enabled: true,
		},
	],
};

const BACKUP_STATUS = {
	fileBacked: true,
	schemaVersion: 1,
	dbSizeBytes: 0,
	mediaFileCount: 0,
	mediaSizeBytes: 0,
	activeTurnCount: 0,
	activeAssistantCount: 0,
	lastBackupAt: null,
};

const PLUGIN = {
	format: "declarative-plugin",
	formatVersion: 1,
	name: "player.renderer",
	version: "1.0.0",
	kind: "floor-renderer",
	payload: {
		id: "player-status",
		name: "玩家状态栏",
		blockTypes: ["状态"],
		permissions: [],
		template: "<div>{{content}}</div>",
	},
};

function renderSettings() {
	return render(
		<MemoryRouter initialEntries={["/settings"]}>
			<ToastProvider>
				<NextShellProvider active={false} initialStoryId="s-renderers">
					<NextSettingsView />
				</NextShellProvider>
			</ToastProvider>
		</MemoryRouter>,
	);
}

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => {
			throw new Error("单元测试禁止网络访问");
		}),
	);
	vi.spyOn(api, "getGlobalPlugins").mockRejectedValue(
		new Error("离线合成用例"),
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("前端写接口真实入口", () => {
	it("设置页可以读取并切换卡片美化正则，关闭后写回服务器", async () => {
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			embeddings: [],
			reranker: null,
			roles: { writer: null, settler: null, planner: null, judge: null },
			configuredRoles: {},
			warnings: [],
		});
		vi.spyOn(api, "getBackupStatus").mockResolvedValue(BACKUP_STATUS);
		vi.spyOn(api, "getStorySandbox").mockResolvedValue(RENDERERS);
		const toggle = vi.spyOn(api, "setFloorRendererEnabled").mockResolvedValue({
			...RENDERERS,
			renderers: RENDERERS.renderers.map((renderer) => ({
				...renderer,
				enabled: false,
			})),
		});
		renderSettings();

		const button = await screen.findByRole("switch", {
			name: "卡片美化正则",
		});
		expect(button.getAttribute("aria-checked")).toBe("true");
		fireEvent.click(button);
		await waitFor(() => {
			expect(toggle).toHaveBeenCalledWith(
				"s-renderers",
				"st-content-regex",
				false,
			);
		});
		expect(button.getAttribute("aria-checked")).toBe("false");
	});

	it("设置页可以安装玩家提供的楼层渲染器 JSON 并刷新列表", async () => {
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			embeddings: [],
			reranker: null,
			roles: { writer: null, settler: null, planner: null, judge: null },
			configuredRoles: {},
			warnings: [],
		});
		vi.spyOn(api, "getBackupStatus").mockResolvedValue(BACKUP_STATUS);
		vi.spyOn(api, "getStorySandbox").mockResolvedValue(RENDERERS);
		const install = vi.spyOn(api, "installFloorRenderer").mockResolvedValue({
			...RENDERERS,
			renderers: [
				...RENDERERS.renderers,
				{
					id: "player-status",
					plugin: "player",
					name: "玩家状态栏",
					permissions: [],
					enabled: true,
				},
			],
		});
		renderSettings();

		const input = await screen.findByTestId(
			NEXT_TESTIDS.settingsRendererInstallInput,
		);
		fireEvent.change(input, {
			target: { files: [new File([JSON.stringify(PLUGIN)], "renderer.json")] },
		});
		await waitFor(() => {
			expect(install).toHaveBeenCalledWith("s-renderers", PLUGIN);
		});
		expect(
			await screen.findByRole("switch", { name: "玩家状态栏" }),
		).toBeTruthy();
	});

	it("点击正文选项会记录玩家选择并发送原始行文本", async () => {
		const boot: StoryBootstrapView = {
			story: {
				id: "s-options",
				title: "选项测试",
				createdAt: "2026-12-13T00:00:00.000Z",
				headNodeId: "n-options",
			},
			settings: {
				...DEFAULT_STORY_SETTINGS_VALUES,
				storyId: "s-options",
				cardName: "选项测试",
				characterPrompt: null,
				persona: null,
				templateId: null,
				model: null,
				temperature: 0.8,
				maxTokens: 2048,
				turnMode: "fast",
				viewpoint: null,
				imageConfig: DEFAULT_IMAGE_CONFIG,
				updatedAt: "2026-12-13T00:00:00.000Z",
			},
			features: { storyId: "s-options", tier: "lite", groups: [] },
			path: {
				storyId: "s-options",
				headNodeId: "n-options",
				headRevision: 1,
				hasMore: false,
				nodes: [
					{
						id: "n-options",
						storyId: "s-options",
						parentId: null,
						role: "assistant",
						raw: "<选项>\n接过钥匙\n转身离开\n</选项>",
						createdAt: "2026-12-13T00:00:00.000Z",
						images: [],
					},
				],
			},
			floors: { storyId: "s-options", headNodeId: "n-options", floors: [] },
			activeTurn: {
				storyId: "s-options",
				active: false,
				runId: null,
				deepRunId: null,
				userNodeId: null,
				status: "idle",
				mode: null,
				lastSeq: 0,
				firstSeq: 0,
				startedAt: null,
				firstTokenMs: null,
				finishedAt: null,
			},
			plugins: {
				storyId: "s-options",
				profileId: "next-gen-native",
				scopeRevision: 1,
				profiles: [],
				plugins: [],
				options: {},
				loreMigration: {
					totalCount: 0,
					migratedCount: 0,
					pendingCount: 0,
					stagedAxiomCount: 0,
				},
			},
			dock: {
				storyId: "s-options",
				present: [],
				secrets: [],
				soon: [],
				sceneGoal: null,
				recap: null,
			},
			greetings: {
				storyId: "s-options",
				greetings: [],
				current: null,
				atOpening: false,
			},
			direction: {
				storyId: "s-options",
				nodeId: "n-options",
				spoilers: "hide",
				wants: [],
				opens: [],
				pushDirections: [],
				hidden: null,
				maxOpenPromises: 5,
				canAdd: true,
				canon: null,
			},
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
		};
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(boot);
		vi.spyOn(api, "listPresets").mockResolvedValue({ presets: [] });
		vi.spyOn(api, "listQuickReplies").mockResolvedValue({ sets: [] });
		const stream = vi
			.spyOn(api, "streamTurn")
			.mockImplementation(async function* () {});
		const record = vi.spyOn(api, "recordChoice").mockResolvedValue({
			event: {
				id: "pref-1",
				storyId: "s-options",
				nodeId: "n-options",
				kind: "choice",
				payload: { choiceText: "接过钥匙" },
				createdAt: "2026-12-13T00:00:00.000Z",
			},
		});
		render(
			<MemoryRouter initialEntries={["/stories/s-options/play"]}>
				<ToastProvider>
					<NextShellProvider active={false} initialStoryId="s-options">
						<NextPlayView storyId="s-options" active={false} />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		fireEvent.click(await screen.findByRole("button", { name: "接过钥匙" }));
		await waitFor(() => {
			expect(record).toHaveBeenCalledWith("n-options", { text: "接过钥匙" });
			expect(stream).toHaveBeenCalledWith(
				"s-options",
				expect.objectContaining({ text: "接过钥匙" }),
				expect.any(AbortSignal),
			);
		});
	});

	it("安装文件不是合法 JSON 时显示错误且不调用写接口", async () => {
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			embeddings: [],
			reranker: null,
			roles: { writer: null, settler: null, planner: null, judge: null },
			configuredRoles: {},
			warnings: [],
		});
		vi.spyOn(api, "getBackupStatus").mockResolvedValue(BACKUP_STATUS);
		vi.spyOn(api, "getStorySandbox").mockResolvedValue(RENDERERS);
		const install = vi.spyOn(api, "installFloorRenderer");
		renderSettings();

		const input = await screen.findByTestId(
			NEXT_TESTIDS.settingsRendererInstallInput,
		);
		fireEvent.change(input, {
			target: { files: [new File(["{invalid"], "renderer.json")] },
		});
		expect(
			await within(
				screen.getByTestId(NEXT_TESTIDS.settingsGroupRenderers),
			).findByRole("alert"),
		).toBeTruthy();
		expect(install).not.toHaveBeenCalled();
	});

	it("web 不再暴露没有产品入口的 swipeNode 与重复设置写接口", () => {
		const client = new ApiClient({
			fetch: async () => new Response(null, { status: 204 }),
		});
		expect("swipeNode" in client).toBe(false);
		const assets = createAssetsApi(new HttpTransport());
		expect("updateStorySettings" in assets).toBe(false);
	});
});
