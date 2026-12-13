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
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, groupChatApi, mcpApi } from "../src/api";
import { assetsApi } from "../src/api/assets";
import { loadOnDemandModuleSwitch } from "../src/lib/on-demand-modules";
import { ToastProvider } from "../src/lib/toast";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import { NextWorkbench } from "../src/shell/NextWorkbench";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

import { MiniDocument, MiniElement, MiniNode } from "./helpers/mini-dom";

function createMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (key: string) => map.get(key) ?? null,
		key: (idx: number) => [...map.keys()][idx] ?? null,
		removeItem: (key: string) => {
			map.delete(key);
		},
		setItem: (key: string, val: string) => {
			map.set(key, String(val));
		},
	};
}

function installMiniDom() {
	const prev = {
		window: globalThis.window,
		document: globalThis.document,
		Element: globalThis.Element,
		HTMLElement: globalThis.HTMLElement,
		HTMLIFrameElement: globalThis.HTMLIFrameElement,
		HTMLStyleElement: globalThis.HTMLStyleElement,
		Node: globalThis.Node,
		localStorage: globalThis.localStorage,
		IS_REACT_ACT_ENVIRONMENT: (
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT,
	};
	const storage = createMemoryStorage();
	const doc = new MiniDocument();
	const win = {
		document: doc,
		location: { search: "?ui=next", pathname: "/settings" },
		innerWidth: 1440,
		innerHeight: 900,
		visualViewport: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => true,
		navigator: { userAgent: "vitest" },
		Element: MiniElement,
		HTMLElement: MiniElement,
		HTMLIFrameElement: MiniElement,
		Node: MiniNode,
		localStorage: storage,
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
		localStorage: storage,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		doc,
		storage,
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
	if (!found) throw new Error(`找不到元素 data-testid="${testId}"`);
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

async function flushMicrotasks(rounds = 8) {
	for (let i = 0; i < rounds; i += 1) {
		await Promise.resolve();
	}
}

async function waitForTestId(
	root: MiniNode,
	testId: string,
): Promise<MiniElement> {
	for (let i = 0; i < 30; i += 1) {
		const hit = queryTestId(root, testId);
		if (hit) return hit;
		await act(async () => {
			await vi.dynamicImportSettled();
			await flushMicrotasks(8);
		});
	}
	return byTestId(root, testId);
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
		await flushMicrotasks();
	});
}

async function changeEl(el: MiniElement, value: string): Promise<void> {
	await act(async () => {
		el.value = value;
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		onChange?.({ target: el, currentTarget: el });
		await flushMicrotasks();
	});
}

async function changeCheck(el: MiniElement, checked: boolean): Promise<void> {
	await act(async () => {
		el.checked = checked;
		const onChange = reactProps(el).onChange as
			| ((e: unknown) => void)
			| undefined;
		onChange?.({ target: el, currentTarget: el });
		await flushMicrotasks();
	});
}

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

describe("W3-M3 按需活体世界、多卡群聊与 MCP 服务管理（零首屏开销与懒加载）", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("默认关闭 native.living-world 与 native.mcp 时：工作台与设置页零多余 UI、零相关 HTTP 请求", async () => {
		const env = installMiniDom();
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

		const wbContainer = env.doc.createElement("div");
		const settingsContainer = env.doc.createElement("div");
		env.doc.body.appendChild(wbContainer);
		env.doc.body.appendChild(settingsContainer);
		const wbRoot = createRoot(wbContainer as unknown as Element);
		const settingsRoot = createRoot(settingsContainer as unknown as Element);
		const noop = () => {};

		try {
			await act(async () => {
				wbRoot.render(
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
				settingsRoot.render(
					<MemoryRouter initialEntries={["/settings"]}>
						<ToastProvider>
							<NextShellProvider active>
								<NextSettingsView />
							</NextShellProvider>
						</ToastProvider>
					</MemoryRouter>,
				);
				await flushMicrotasks(12);
			});

			expect(
				queryTestId(wbContainer, NEXT_TESTIDS.workbenchLivingWorldToggleBtn),
			).toBeNull();
			expect(
				queryTestId(wbContainer, NEXT_TESTIDS.livingWorldPanel),
			).toBeNull();
			expect(queryTestId(settingsContainer, NEXT_TESTIDS.mcpPanel)).toBeNull();

			const lwToggle = byTestId(
				settingsContainer,
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.living-world`,
			);
			const mcpToggle = byTestId(
				settingsContainer,
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.mcp`,
			);
			expect(lwToggle.getAttribute("aria-checked")).toBe("false");
			expect(mcpToggle.getAttribute("aria-checked")).toBe("false");

			expect(livingWorldSpy).not.toHaveBeenCalled();
			expect(listCastSpy).not.toHaveBeenCalled();
			expect(listMcpSpy).not.toHaveBeenCalled();
		} finally {
			await act(async () => {
				wbRoot.unmount();
				settingsRoot.unmount();
			});
			env.restore();
		}
	});

	it("开启 native.living-world 后：工作台懒加载幕后提案审批与多卡群聊防串戏调度", async () => {
		const env = installMiniDom();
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

		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);
		const noop = () => {};

		try {
			await act(async () => {
				root.render(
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
				await flushMicrotasks(10);
			});

			const toggleBtn = byTestId(
				container,
				NEXT_TESTIDS.workbenchLivingWorldToggleBtn,
			);
			await clickEl(toggleBtn);
			const panel = await waitForTestId(
				container,
				NEXT_TESTIDS.livingWorldPanel,
			);
			expect(panel.textContent).toContain("码头传闻");

			// 批准 beat-1 与忽略 beat-2
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.livingWorldApprovePrefix}beat-1`),
			);
			expect(beatSpy).toHaveBeenCalledWith("s-lw-1", "beat-1", {
				action: "surface",
			});
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.livingWorldDismissPrefix}beat-2`),
			);
			expect(beatSpy).toHaveBeenCalledWith("s-lw-1", "beat-2", {
				action: "dismiss",
			});
			await clickEl(byTestId(container, NEXT_TESTIDS.livingWorldPauseBtn));
			expect(pauseSpy).toHaveBeenCalledWith("s-lw-1", { paused: true });

			// 切换到多卡群聊标签
			await clickEl(byTestId(container, NEXT_TESTIDS.livingWorldTabGroupChat));
			await waitForTestId(container, NEXT_TESTIDS.groupChatAddProfileSelect);

			// 添加两位群聊成员并绑定认知隔离实体
			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatAddProfileSelect),
				"prof-linwan",
			);
			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatAddEntitySelect),
				"ent-1",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.groupChatAddBtn));
			expect(upsertCastSpy).toHaveBeenCalledWith(
				"s-lw-1",
				"prof-linwan",
				expect.objectContaining({ entityId: "ent-1" }),
			);

			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatAddProfileSelect),
				"prof-shenqing",
			);
			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatAddEntitySelect),
				"ent-2",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.groupChatAddBtn));

			// 上移第二位成员以调整发言序
			const secondCard = byTestId(
				container,
				"next-group-chat-member-prof-shenqing",
			);
			const moveUpBtn = secondCard.childNodes
				.flatMap((c) => c.childNodes)
				.flatMap((c) => c.childNodes)
				.find(
					(n): n is MiniElement =>
						n instanceof MiniElement && n.textContent === "上移",
				);
			if (!moveUpBtn) throw new Error("未找到上移按钮");
			await clickEl(moveUpBtn);
			expect(replaceCastSpy).toHaveBeenCalled();

			// 调度发言人（weighted random_pool 与 manual_call + anti-bleed excludeLastSpeaker）
			await changeCheck(
				byTestId(container, NEXT_TESTIDS.groupChatExcludeLastCheck),
				false,
			);
			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatStrategySelect),
				"random_pool",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.groupChatScheduleBtn));
			expect(nextSpeakerSpy).toHaveBeenCalledWith("s-lw-1", {
				strategy: "random_pool",
				excludeLastSpeaker: false,
			});

			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatStrategySelect),
				"manual_call",
			);
			await changeEl(
				byTestId(container, NEXT_TESTIDS.groupChatManualSelect),
				"prof-linwan",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.groupChatScheduleBtn));
			expect(nextSpeakerSpy).toHaveBeenCalledWith("s-lw-1", {
				strategy: "manual_call",
				profileId: "prof-linwan",
				excludeLastSpeaker: false,
			});
			const schedResult = byTestId(
				container,
				NEXT_TESTIDS.groupChatScheduleResult,
			);
			expect(schedResult.textContent).toContain("林晚");
			expect(schedResult.textContent).toContain("s-lw-1:prof-linwan");

			// 移除成员
			await clickEl(
				byTestId(container, "next-group-chat-remove-prof-shenqing"),
			);
			expect(removeCastSpy).toHaveBeenCalledWith("s-lw-1", "prof-shenqing");
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
	});

	it("开启 native.mcp 后：懒加载 MCP 管理面板并完成 stdio/SSE 增删改、启停、探测与工具授权", async () => {
		const env = installMiniDom();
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
				await flushMicrotasks(10);
			});

			expect(listMcpSpy).not.toHaveBeenCalled();
			expect(queryTestId(container, NEXT_TESTIDS.mcpPanel)).toBeNull();

			// 点击开启 native.mcp 开关
			const mcpToggle = byTestId(
				container,
				`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.mcp`,
			);
			await clickEl(mcpToggle);
			expect(loadOnDemandModuleSwitch("native.mcp", false, env.storage)).toBe(
				true,
			);

			const mcpPanel = await waitForTestId(container, NEXT_TESTIDS.mcpPanel);
			expect(mcpPanel.textContent).toContain("MCP 工具服务管理");
			expect(listMcpSpy).toHaveBeenCalledTimes(1);

			// 添加 stdio 服务器
			await clickEl(byTestId(container, NEXT_TESTIDS.mcpAddBtn));
			await changeEl(
				byTestId(container, NEXT_TESTIDS.mcpNameInput),
				"本地资料库",
			);
			await changeEl(byTestId(container, NEXT_TESTIDS.mcpCommandInput), "npx");
			await changeEl(
				byTestId(container, NEXT_TESTIDS.mcpArgsInput),
				"-y @example/mcp-server",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.mcpSaveBtn));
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

			// 编辑为 streamable-http（SSE）服务器
			await clickEl(byTestId(container, `${NEXT_TESTIDS.mcpEditPrefix}mcp_1`));
			await changeEl(
				byTestId(container, NEXT_TESTIDS.mcpTransportSelect),
				"streamable-http",
			);
			await changeEl(
				byTestId(container, NEXT_TESTIDS.mcpUrlInput),
				"http://127.0.0.1:9123/sse",
			);
			await clickEl(byTestId(container, NEXT_TESTIDS.mcpSaveBtn));
			expect(registerSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "mcp_1",
					transport: {
						transport: "streamable-http",
						url: "http://127.0.0.1:9123/sse",
					},
				}),
			);

			// 停用再启用、探测工具、授权工具、删除
			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.mcpTogglePrefix}mcp_1`),
			);
			expect(registerSpy).toHaveBeenCalledWith(
				expect.objectContaining({ id: "mcp_1", enabled: false }),
			);

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.mcpDiscoverPrefix}mcp_1`),
			);
			expect(discoverSpy).toHaveBeenCalledWith("mcp_1");
			expect(mcpPanel.textContent).toContain("lookup_codex");

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.mcpApproveAllPrefix}mcp_1`),
			);
			expect(approveSpy).toHaveBeenCalledWith("mcp_1", {
				tools: ["lookup_codex"],
				mode: "replace",
			});

			await clickEl(
				byTestId(container, `${NEXT_TESTIDS.mcpDeletePrefix}mcp_1`),
			);
			expect(deleteSpy).toHaveBeenCalledWith("mcp_1");
		} finally {
			await act(async () => {
				root.unmount();
			});
			env.restore();
		}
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
