import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	CharacterProfileDto,
	DirectionView,
	GlobalPluginsView,
	LivingWorldStateView,
	McpServerRecordDto,
	StoryCastMemberDto,
	StoryEntitiesView,
	StorySettings,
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
import { api, groupChatApi, mcpApi, syncAutoApi } from "../src/api";
import { assetsApi } from "../src/api/assets";
import { loadOnDemandModuleSwitch } from "../src/lib/on-demand-modules";
import { ToastProvider } from "../src/lib/toast";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextWorkbench } from "../src/shell/NextWorkbench";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

const BASE_SETTINGS = {
	storyId: "s-lw-1",
	turnMode: "fast",
	persona: "旅人",
} as unknown as StorySettings;

const BASE_DIRECTION = {
	storyId: "s-lw-1",
	nodeId: "n-1",
	wants: [],
	opens: [],
	pushDirections: [],
	canon: null,
	spoilers: [],
	hidden: [],
} as unknown as DirectionView;

const SAMPLE_PROFILES: readonly CharacterProfileDto[] = [
	{
		id: "prof-linwan",
		name: "林晚",
		avatarMediaId: null,
		sourceBlobId: null,
		format: "dramaticer",
		payloadJson: "{}",
		ext: {},
		tags: [],
		folder: null,
		favorite: false,
		creatorNotes: "",
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	},
	{
		id: "prof-shenqing",
		name: "沈青",
		avatarMediaId: null,
		sourceBlobId: null,
		format: "dramaticer",
		payloadJson: "{}",
		ext: {},
		tags: [],
		folder: null,
		favorite: false,
		creatorNotes: "",
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
	},
];

function stubQuietSettingsApis() {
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
			deviceId: "dev-1",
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
	vi.spyOn(api.lan, "getStatus").mockResolvedValue({
		enabled: false,
		mode: "disabled",
		canManage: true,
		port: null,
		urls: [],
		activeTokenExpiresAt: null,
		activeSessions: 0,
		passwordEnabled: false,
		sessions: [],
	});
}

describe("W3-M3 按需活体世界、多卡群聊与 MCP 服务管理（零首屏开销与懒加载）", () => {
	const origVisualViewport = Object.getOwnPropertyDescriptor(
		window,
		"visualViewport",
	);

	beforeEach(() => {
		Object.defineProperty(window, "visualViewport", {
			value: null,
			configurable: true,
			writable: true,
		});
	});

	afterEach(() => {
		if (origVisualViewport) {
			Object.defineProperty(window, "visualViewport", origVisualViewport);
		}
		vi.restoreAllMocks();
	});

	it("默认关闭 native.living-world 与 native.mcp 时：工作台与设置页零多余 UI、零相关 HTTP 请求", async () => {
		stubQuietSettingsApis();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 1024,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		vi.spyOn(api, "getSyncOplog").mockResolvedValue({
			deviceId: "dev-1",
			latestSeq: 0,
			latestHlc: null,
			entries: [],
		});

		const livingWorldSpy = vi.spyOn(api, "getLivingWorld");
		const listCastSpy = vi.spyOn(groupChatApi, "listCastMembers");
		const listMcpSpy = vi.spyOn(mcpApi, "listServers");
		const noop = () => {};

		const wbView = render(
			<ToastProvider>
				<NextWorkbench
					storyId="s-lw-1"
					headNodeId="n-1"
					open
					activeTab="director"
					isDesktop
					isStreaming={false}
					settings={BASE_SETTINGS}
					direction={BASE_DIRECTION}
					onClose={noop}
					onSelectTab={noop}
					onSwitchHead={noop}
					onChangeMode={noop}
					onToggleStateLock={async () => {}}
				/>
			</ToastProvider>,
		);
		const settingsView = render(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const lwToggle = await settingsView.findByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.living-world`,
		);
		const mcpToggle = settingsView.getByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.mcp`,
		);

		expect(
			wbView.queryByTestId(NEXT_TESTIDS.workbenchLivingWorldToggleBtn),
		).toBeNull();
		expect(wbView.queryByTestId(NEXT_TESTIDS.livingWorldPanel)).toBeNull();
		expect(settingsView.queryByTestId(NEXT_TESTIDS.mcpPanel)).toBeNull();

		expect(lwToggle.getAttribute("aria-checked")).toBe("false");
		expect(mcpToggle.getAttribute("aria-checked")).toBe("false");

		expect(livingWorldSpy).not.toHaveBeenCalled();
		expect(listCastSpy).not.toHaveBeenCalled();
		expect(listMcpSpy).not.toHaveBeenCalled();
	});

	it("开启 native.living-world 后：工作台懒加载幕后提案审批与多卡群聊防串戏调度", async () => {
		let worldState: LivingWorldStateView = {
			storyId: "s-lw-1",
			paused: false,
			rhythm: {
				phase: "setup",
				throttled: false,
				reason: "节奏平稳",
				sceneEnds: false,
			},
			agendas: [
				{
					storyId: "s-lw-1",
					entityId: "ent-1",
					entityName: "林晚",
					goal: "暗中查访码头账房",
					everyChapters: 1,
					importance: 8,
					progress: "已抵达巷口",
					lastAdvancedNodeId: null,
					dueAtStoryTime: "第1天黄昏",
					triggerLocation: null,
					triggerEventTag: null,
					clockTicks: 0,
					lastTickNodeId: null,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
			beats: [
				{
					id: "beat-1",
					storyId: "s-lw-1",
					sourceNodeId: "n-1",
					entityId: "ent-1",
					title: "码头传闻",
					summary: "水手们议论夜半有人撬开了账房铁箱。",
					suggestedHook: "茶客低声提起码头昨晚的喧闹。",
					visibility: "rumor",
					status: "pending",
					storyTime: "第1天黄昏",
					surfacedNodeId: null,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
				{
					id: "beat-2",
					storyId: "s-lw-1",
					sourceNodeId: "n-1",
					entityId: "ent-2",
					title: "无关集市",
					summary: "集市多了一家布摊。",
					suggestedHook: "",
					visibility: "offscreen",
					status: "pending",
					storyTime: null,
					surfacedNodeId: null,
					createdAt: "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:00:00Z",
				},
			],
		};

		vi.spyOn(api, "getLivingWorld").mockImplementation(async () => worldState);
		const beatSpy = vi
			.spyOn(api, "updateWorldBeat")
			.mockImplementation(async (_sid, beatId, req) => {
				worldState = {
					...worldState,
					beats: worldState.beats.map((b) =>
						b.id === beatId
							? {
									...b,
									status: req.action === "surface" ? "queued" : "dismissed",
								}
							: b,
					),
				};
				return worldState;
			});
		const pauseSpy = vi
			.spyOn(api, "setLivingWorldPaused")
			.mockImplementation(async (_sid, req) => {
				worldState = { ...worldState, paused: req.paused };
				return worldState;
			});

		let castState: StoryCastMemberDto[] = [];
		vi.spyOn(groupChatApi, "listCastMembers").mockImplementation(async () => ({
			storyId: "s-lw-1",
			members: [...castState],
		}));
		vi.spyOn(assetsApi, "listCharacterProfiles").mockResolvedValue({
			profiles: [...SAMPLE_PROFILES],
			total: 2,
		});
		vi.spyOn(api, "getEntities").mockResolvedValue({
			storyId: "s-lw-1",
			entities: [
				{
					id: "ent-1",
					storyId: "s-lw-1",
					name: "林晚",
					kind: "character",
					description: "",
					source: "manual",
					createdAt: "2026-01-01T00:00:00Z",
					aliases: [],
				},
				{
					id: "ent-2",
					storyId: "s-lw-1",
					name: "沈青",
					kind: "character",
					description: "",
					source: "manual",
					createdAt: "2026-01-01T00:00:00Z",
					aliases: [],
				},
			] as unknown as StoryEntitiesView["entities"],
		});
		const upsertCastSpy = vi
			.spyOn(groupChatApi, "upsertCastMember")
			.mockImplementation(async (_sid, profileId, req) => {
				const rec: StoryCastMemberDto = {
					storyId: "s-lw-1",
					profileId,
					entityId: req.entityId ?? null,
					talkativeness: req.talkativeness ?? 0.5,
					muted: req.muted ?? false,
					sortOrder: req.sortOrder ?? castState.length,
					triggerKeywords: req.triggerKeywords ?? [],
					updatedAt: "2026-01-01T00:00:00Z",
				};
				castState = [
					...castState.filter((m) => m.profileId !== profileId),
					rec,
				].sort((a, b) => a.sortOrder - b.sortOrder);
				return { member: rec };
			});
		const replaceCastSpy = vi
			.spyOn(groupChatApi, "replaceCastMembers")
			.mockImplementation(async (_sid, membersReq) => {
				castState = membersReq.map((m, i) => ({
					storyId: "s-lw-1",
					profileId: m.profileId ?? "",
					entityId: m.entityId ?? null,
					talkativeness: m.talkativeness ?? 0.5,
					muted: m.muted ?? false,
					sortOrder: m.sortOrder ?? i,
					triggerKeywords: m.triggerKeywords ?? [],
					updatedAt: "2026-01-01T00:00:00Z",
				}));
				return { storyId: "s-lw-1", members: [...castState] };
			});
		const removeCastSpy = vi
			.spyOn(groupChatApi, "removeCastMember")
			.mockImplementation(async (_sid, profileId) => {
				castState = castState.filter((m) => m.profileId !== profileId);
				return { deleted: true };
			});
		const nextSpeakerSpy = vi
			.spyOn(groupChatApi, "selectNextSpeaker")
			.mockImplementation(async (_sid, req) => {
				const chosen =
					castState.find((m) => m.profileId === req?.profileId) ?? castState[0];
				if (!chosen) throw new Error("empty cast");
				return {
					storyId: "s-lw-1",
					strategy: req?.strategy ?? "round_robin",
					member: chosen,
					displayName: chosen.profileId === "prof-linwan" ? "林晚" : "沈青",
					entityId: chosen.entityId,
					promptCacheKey: `s-lw-1:${chosen.profileId}`,
					reason:
						req?.strategy === "manual_call"
							? "玩家手动点名"
							: req?.strategy === "random_pool"
								? "按发言倾向权重随机抽取"
								: "按序轮询接力",
				};
			});

		const enabledSettings = {
			...BASE_SETTINGS,
			pluginOverrides: { switches: { "native.living-world": true } },
		} as unknown as StorySettings;
		const noop = () => {};

		render(
			<ToastProvider>
				<NextWorkbench
					storyId="s-lw-1"
					headNodeId="n-1"
					open
					activeTab="director"
					isDesktop
					isStreaming={false}
					settings={enabledSettings}
					direction={BASE_DIRECTION}
					onClose={noop}
					onSelectTab={noop}
					onSwitchHead={noop}
					onChangeMode={noop}
					onToggleStateLock={async () => {}}
				/>
			</ToastProvider>,
		);

		fireEvent.click(
			screen.getByTestId(NEXT_TESTIDS.workbenchLivingWorldToggleBtn),
		);
		const panel = await screen.findByTestId(NEXT_TESTIDS.livingWorldPanel);
		await waitFor(() => {
			expect(panel.textContent).toContain("码头传闻");
		});

		// 批准 beat-1 与忽略 beat-2
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.livingWorldApprovePrefix}beat-1`),
		);
		await waitFor(() => {
			expect(beatSpy).toHaveBeenCalledWith("s-lw-1", "beat-1", {
				action: "surface",
			});
		});
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.livingWorldDismissPrefix}beat-2`),
		);
		await waitFor(() => {
			expect(beatSpy).toHaveBeenCalledWith("s-lw-1", "beat-2", {
				action: "dismiss",
			});
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.livingWorldPauseBtn));
		await waitFor(() => {
			expect(pauseSpy).toHaveBeenCalledWith("s-lw-1", { paused: true });
		});

		// 切换到多卡群聊标签
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.livingWorldTabGroupChat));
		await screen.findByTestId(NEXT_TESTIDS.groupChatAddProfileSelect);

		// 添加两位群聊成员并绑定认知隔离实体
		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.groupChatAddProfileSelect),
			{
				target: { value: "prof-linwan" },
			},
		);
		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.groupChatAddEntitySelect),
			{
				target: { value: "ent-1" },
			},
		);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.groupChatAddBtn));
		await waitFor(() => {
			expect(upsertCastSpy).toHaveBeenCalledWith(
				"s-lw-1",
				"prof-linwan",
				expect.objectContaining({ entityId: "ent-1" }),
			);
		});

		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.groupChatAddProfileSelect),
			{
				target: { value: "prof-shenqing" },
			},
		);
		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.groupChatAddEntitySelect),
			{
				target: { value: "ent-2" },
			},
		);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.groupChatAddBtn));

		// 上移第二位成员以调整发言序
		const secondCard = await screen.findByTestId(
			"next-group-chat-member-prof-shenqing",
		);
		fireEvent.click(within(secondCard).getByRole("button", { name: "上移" }));
		await waitFor(() => {
			expect(replaceCastSpy).toHaveBeenCalled();
		});

		// 调度发言人（weighted random_pool 与 manual_call + anti-bleed excludeLastSpeaker）
		const excludeCheck = screen.getByTestId(
			NEXT_TESTIDS.groupChatExcludeLastCheck,
		) as HTMLInputElement;
		if (excludeCheck.checked) fireEvent.click(excludeCheck);
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.groupChatStrategySelect), {
			target: { value: "random_pool" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.groupChatScheduleBtn));
		await waitFor(() => {
			expect(nextSpeakerSpy).toHaveBeenCalledWith("s-lw-1", {
				strategy: "random_pool",
				excludeLastSpeaker: false,
			});
		});

		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.groupChatStrategySelect), {
			target: { value: "manual_call" },
		});
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.groupChatManualSelect), {
			target: { value: "prof-linwan" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.groupChatScheduleBtn));
		await waitFor(() => {
			expect(nextSpeakerSpy).toHaveBeenCalledWith("s-lw-1", {
				strategy: "manual_call",
				profileId: "prof-linwan",
				excludeLastSpeaker: false,
			});
			const schedResult = screen.getByTestId(
				NEXT_TESTIDS.groupChatScheduleResult,
			);
			expect(schedResult.textContent).toContain("林晚");
			expect(schedResult.textContent).toContain("s-lw-1:prof-linwan");
		});

		// 移除成员
		fireEvent.click(screen.getByTestId("next-group-chat-remove-prof-shenqing"));
		await waitFor(() => {
			expect(removeCastSpy).toHaveBeenCalledWith("s-lw-1", "prof-shenqing");
		});
	});

	it("开启 native.mcp 后：懒加载 MCP 管理面板并完成 stdio/SSE 增删改、启停、探测与工具授权", async () => {
		stubQuietSettingsApis();
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 1024,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		vi.spyOn(api, "updateGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: {},
		} as unknown as GlobalPluginsView);
		vi.spyOn(api, "getSyncOplog").mockResolvedValue({
			deviceId: "dev-1",
			latestSeq: 0,
			latestHlc: null,
			entries: [],
		});

		let serverList: McpServerRecordDto[] = [];
		const listMcpSpy = vi
			.spyOn(mcpApi, "listServers")
			.mockImplementation(async () => ({
				servers: [...serverList],
				policy: {
					isLoopbackDeployment: true,
					allowStdio: true,
					requireHttpAllowlist: false,
					httpAllowlist: [],
				},
			}));
		const registerSpy = vi
			.spyOn(mcpApi, "registerServer")
			.mockImplementation(async (req) => {
				const id = req.id ?? `mcp_${serverList.length + 1}`;
				const prev = serverList.find((s) => s.id === id);
				const rec: McpServerRecordDto = {
					id,
					name: req.name,
					transport: req.transport,
					enabled: req.enabled ?? prev?.enabled ?? true,
					timeoutMs: req.timeoutMs ?? 5000,
					approvedTools: prev?.approvedTools ?? [],
					discoveredTools: prev?.discoveredTools ?? [],
					lastDiscoveredAt: prev?.lastDiscoveredAt ?? null,
					createdAt: prev?.createdAt ?? "2026-01-01T00:00:00Z",
					updatedAt: "2026-01-01T00:01:00Z",
				};
				serverList = prev
					? serverList.map((s) => (s.id === id ? rec : s))
					: [...serverList, rec];
				return { server: rec };
			});
		const discoverSpy = vi
			.spyOn(mcpApi, "discoverTools")
			.mockImplementation(async (serverId) => {
				const tools = [
					{
						name: "lookup_codex",
						description: "检索外部设定档案",
						inputSchema: { type: "object" },
					},
				];
				serverList = serverList.map((s) =>
					s.id === serverId
						? {
								...s,
								discoveredTools: tools,
								lastDiscoveredAt: "2026-01-01T00:02:00Z",
							}
						: s,
				);
				const updated = serverList.find((s) => s.id === serverId);
				if (!updated) throw new Error("server not found");
				return { server: updated, tools };
			});
		const approveSpy = vi
			.spyOn(mcpApi, "approveTools")
			.mockImplementation(async (serverId, req) => {
				serverList = serverList.map((s) =>
					s.id === serverId ? { ...s, approvedTools: [...req.tools] } : s,
				);
				const updated = serverList.find((s) => s.id === serverId);
				if (!updated) throw new Error("server not found");
				return { server: updated, approvedTools: [...req.tools] };
			});
		const deleteSpy = vi
			.spyOn(mcpApi, "deleteServer")
			.mockImplementation(async (serverId) => {
				serverList = serverList.filter((s) => s.id !== serverId);
				return { deleted: true, id: serverId };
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

		const mcpToggle = await screen.findByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.mcp`,
		);
		expect(listMcpSpy).not.toHaveBeenCalled();
		expect(screen.queryByTestId(NEXT_TESTIDS.mcpPanel)).toBeNull();

		// 点击开启 native.mcp 开关
		fireEvent.click(mcpToggle);
		expect(loadOnDemandModuleSwitch("native.mcp", false, localStorage)).toBe(
			true,
		);

		const mcpPanel = await screen.findByTestId(NEXT_TESTIDS.mcpPanel);
		expect(mcpPanel.textContent).toContain("MCP 工具服务管理");
		await waitFor(() => {
			expect(listMcpSpy).toHaveBeenCalledTimes(1);
		});

		// 添加 stdio 服务器
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.mcpAddBtn));
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.mcpNameInput), {
			target: { value: "本地资料库" },
		});
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.mcpCommandInput), {
			target: { value: "npx" },
		});
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.mcpArgsInput), {
			target: { value: "-y @example/mcp-server" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.mcpSaveBtn));
		await waitFor(() => {
			expect(registerSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					name: "本地资料库",
					transport: {
						transport: "stdio",
						command: "npx",
						args: ["-y", "@example/mcp-server"],
					},
				}),
			);
		});

		// 编辑为 streamable-http（SSE）服务器
		fireEvent.click(
			await screen.findByTestId(`${NEXT_TESTIDS.mcpEditPrefix}mcp_1`),
		);
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.mcpTransportSelect), {
			target: { value: "streamable-http" },
		});
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.mcpUrlInput), {
			target: { value: "http://127.0.0.1:9123/sse" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.mcpSaveBtn));
		await waitFor(() => {
			expect(registerSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "mcp_1",
					transport: {
						transport: "streamable-http",
						url: "http://127.0.0.1:9123/sse",
					},
				}),
			);
		});

		const clickWhenEnabled = async (testId: string) => {
			const btn = (await screen.findByTestId(testId)) as HTMLButtonElement;
			await waitFor(() => {
				expect(btn.disabled).toBe(false);
			});
			fireEvent.click(btn);
		};

		// 停用再启用、探测工具、授权工具、删除
		await clickWhenEnabled(`${NEXT_TESTIDS.mcpTogglePrefix}mcp_1`);
		await waitFor(() => {
			expect(registerSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: "mcp_1", enabled: false }),
			);
		});

		await clickWhenEnabled(`${NEXT_TESTIDS.mcpDiscoverPrefix}mcp_1`);
		await waitFor(() => {
			expect(discoverSpy).toHaveBeenCalledWith("mcp_1");
			expect(mcpPanel.textContent).toContain("lookup_codex");
		});

		await clickWhenEnabled(`${NEXT_TESTIDS.mcpApproveAllPrefix}mcp_1`);
		await waitFor(() => {
			expect(approveSpy).toHaveBeenCalledWith("mcp_1", {
				tools: ["lookup_codex"],
				mode: "replace",
			});
		});

		await clickWhenEnabled(`${NEXT_TESTIDS.mcpDeletePrefix}mcp_1`);
		await waitFor(() => {
			expect(deleteSpy).toHaveBeenCalledWith("mcp_1");
		});
	});

	it("静态边界：LivingWorldPanel 与 McpServersPanel 严格遵循 D2 零 shell 导入与 React.lazy 分包", () => {
		const lwSrc = readFileSync(
			resolve(
				import.meta.dirname,
				"../src/features/living-world/LivingWorldPanel.tsx",
			),
			"utf8",
		);
		const mcpSrc = readFileSync(
			resolve(import.meta.dirname, "../src/features/mcp/McpServersPanel.tsx"),
			"utf8",
		);
		const wbSlotsSrc = readFileSync(
			resolve(import.meta.dirname, "../src/shell/NextWorkbenchSlots.tsx"),
			"utf8",
		);
		const settingsSrc = readFileSync(
			resolve(import.meta.dirname, "../src/shell/NextSettingsView.tsx"),
			"utf8",
		);
		expect(lwSrc).not.toMatch(/from\s+["'][^"']*shell/);
		expect(mcpSrc).not.toMatch(/from\s+["'][^"']*shell/);
		expect(wbSlotsSrc).toMatch(/lazy\s*\(\s*\(\)\s*=>[\s\S]*LivingWorldPanel/);
		expect(settingsSrc).toMatch(/lazy\s*\(\s*\(\)\s*=>[\s\S]*McpServersPanel/);
	});
});
