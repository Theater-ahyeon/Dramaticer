import type { PushDirection } from "@dramaticer/core";
import { parseBlocks } from "@dramaticer/core/blocks";
import {
	type DisplayedContent,
	type ImageWorkflowsView,
	type StoryDockView,
	type StoryFloorsView,
	type StoryPathNode,
	type StoryView,
	type TtsStoryView,
	toDisplayedBlocks,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import type { DockTab } from "./Dock";
import { collectOptions } from "./FloorProse";
import { buildBranchOptions } from "./branch-tree";
import type { OnceOverrides } from "./once";
import {
	type ComposerSendKind,
	clearStoryDraft,
	loadStoryDraft,
	saveStoryDraft,
} from "./play-draft";
import {
	type Mode,
	type Step,
	findCompatTimeoutHook,
	narrowScreen,
} from "./play-session-types";
import { sp, useLoad, useToast } from "./ui";
import { usePlayFloorActions } from "./usePlayFloorActions";
import { usePlayPathState } from "./usePlayPathState";
import { usePlaySandboxState } from "./usePlaySandboxState";
import {
	parseFloorSearchParam,
	resolveFloorNodeByNo,
	usePlayScrollAndJump,
} from "./usePlayScrollAndJump";
import { usePlaySessionSync } from "./usePlaySessionSync";
import { usePlayTurnStream } from "./usePlayTurnStream";
import { useStoryBootstrap } from "./useStoryBootstrap";

export { parseFloorSearchParam, resolveFloorNodeByNo };

/** 加载期复用同一空数组，避免每次渲染产生新引用触发自激渲染循环。 */
const EMPTY_NODES: readonly StoryPathNode[] = [];

/**
 * 按不可变楼层原文（I4）缓存解析结果，新增一楼或加载旧页时 O(1) 增量解析而非重扫全路径。
 */
const PARSED_BLOCKS_CACHE_MAX = 1_000;
const parsedBlocksCache = new Map<string, readonly DisplayedContent[]>();

function getCachedParsedBlocks(
	nodeId: string,
	raw: string,
): readonly DisplayedContent[] {
	const key = `${nodeId}\u0000${raw.length}`;
	const hit = parsedBlocksCache.get(key);
	if (hit !== undefined) return hit;
	const parsed = toDisplayedBlocks(parseBlocks(raw));
	if (parsedBlocksCache.size >= PARSED_BLOCKS_CACHE_MAX) {
		const oldest = parsedBlocksCache.keys().next().value;
		if (oldest !== undefined) parsedBlocksCache.delete(oldest);
	}
	parsedBlocksCache.set(key, parsed);
	return parsed;
}

export function usePlaySession(
	storyId: string,
	options?: { readonly active?: boolean },
) {
	const pageActive = options?.active ?? true;
	const toast = useToast();
	const toastRef = useRef(toast);
	toastRef.current = toast;
	const sandboxHost = useStorySandboxHost();
	const bootstrap = useStoryBootstrap(storyId);

	const story = useLoad<StoryView>(
		() => bootstrap.consume(storyId, "story", () => api.getStory(storyId)),
		[storyId],
		{ resetKey: storyId },
	);

	const {
		paginator,
		path,
		reloadPath,
		loadOlder,
		loadOlderPage,
		loadAroundNode,
		olderRef,
		prevScrollHeightRef,
		clearPendingFloorRef,
	} = usePlayPathState({
		storyId,
		consumeInitialPath: bootstrap.consumePath,
		toastRef,
	});

	const floors = useLoad<StoryFloorsView>(
		() => api.get<StoryFloorsView>(sp(storyId, "/floors")),
		[storyId],
		{ resetKey: storyId },
	);
	const settings = useLoad(
		() =>
			bootstrap.consume(storyId, "settings", () => api.getSettings(storyId)),
		[storyId],
		{ resetKey: storyId },
	);
	const channels = useLoad(() => api.getChannels(), [storyId]);
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;
	const storyPlugins = useLoad(() => api.getStoryPlugins(storyId), [storyId], {
		resetKey: storyId,
	});
	const visualStageEnabled =
		storyPlugins.data?.plugins.some(
			(item) => item.id === "native.visual-stage" && item.enabled,
		) === true;
	const planModeEnabled =
		storyPlugins.data?.plugins.some(
			(item) => item.id === "native.plan-mode" && item.enabled,
		) === true;
	const imageWorkflows = useLoad<ImageWorkflowsView>(
		() =>
			visualStageEnabled
				? api.getImageWorkflows()
				: Promise.resolve({ workflows: [] }),
		[visualStageEnabled],
	);
	const ttsView = useLoad<TtsStoryView | null>(
		() =>
			visualStageEnabled ? api.getStoryTts(storyId) : Promise.resolve(null),
		[storyId, visualStageEnabled],
		{ resetKey: storyId },
	);
	const ttsActive =
		visualStageEnabled && ttsView.data?.settings.enabled === true;
	const [stageModeOpen, setStageModeOpen] = useState(() => {
		try {
			return localStorage.getItem("dramaticer.stageMode") === "on";
		} catch {
			return false;
		}
	});
	const features = useLoad(
		() =>
			bootstrap.consume(storyId, "features", () =>
				api.getStoryFeatures(storyId),
			),
		[storyId],
		{ resetKey: storyId },
	);
	const canon = useLoad(() => api.getStoryCanon(storyId), [storyId], {
		resetKey: storyId,
	});
	const switchView = useMemo(
		() =>
			new Map(
				(features.data?.groups ?? []).flatMap((group) =>
					group.switches.map((item) => [item.id, item] as const),
				),
			),
		[features.data],
	);
	const statusOn = switchView.get("status")?.value !== false;
	const [once, setOnce] = useState<OnceOverrides>({});

	const [mode, setMode] = useState<Mode>("fast");
	const [step, setStep] = useState<Step>("advance");
	const initialDraft = loadStoryDraft(storyId);
	const [text, setText] = useState(() => initialDraft?.text ?? "");
	const [sendKind, setSendKind] = useState<ComposerSendKind>(
		() => initialDraft?.sendKind ?? "ic",
	);
	const [oocNote, setOocNote] = useState(() => initialDraft?.oocNote ?? "");
	const draftStoryRef = useRef(storyId);
	const [whyOpen, setWhyOpen] = useState(false);
	// 批注默认关：正文是主角，系统记了什么去检视器或记事里看。
	const [notesOn, setNotesOn] = useState(() => {
		try {
			return localStorage.getItem("dramaticer.notes") === "on";
		} catch {
			return false;
		}
	});
	const [treeOpen, setTreeOpen] = useState(false);
	const [contextNodeId, setContextNodeId] = useState<string | null>(null);
	const tree = useLoad(() => api.getTree(storyId), [storyId], {
		resetKey: storyId,
	});
	const [actions, setActions] = useState<readonly string[]>([]);
	const [directions, setDirections] = useState<readonly PushDirection[]>([]);
	const [dockTab, setDockTab] = useState<DockTab>("dir");
	const [dockTick, setDockTick] = useState(0);
	const dock = useLoad<StoryDockView>(
		() =>
			bootstrap.consume(storyId, "dock", () =>
				api.get<StoryDockView>(sp(storyId, "/dock")),
			),
		[storyId, dockTick],
		{ resetKey: storyId },
	);
	// 手机上停靠栏是底部抽屉，批注折叠成每楼末尾的小标记。
	const [dockOpen, setDockOpen] = useState(false);
	const [openNotes, setOpenNotes] = useState<ReadonlySet<string>>(new Set());
	const [compatNotice, setCompatNotice] = useState<{
		readonly nodeId: string;
		readonly summary: string;
	} | null>(null);
	const dockRef = useRef<HTMLDivElement | null>(null);
	const sheetRef = useRef<HTMLDivElement | null>(null);
	const cmpRef = useRef<HTMLDivElement | null>(null);

	// 换故事时复位临时选项、建议、批注展开与弹窗，并恢复对应故事草稿。
	useEffect(() => {
		setCompatNotice(null);
		setOnce({});
		setActions([]);
		setDirections([]);
		setOpenNotes(new Set());
		setWhyOpen(false);
		setTreeOpen(false);
		setContextNodeId(null);
		if (draftStoryRef.current !== storyId) {
			draftStoryRef.current = storyId;
			const restored = loadStoryDraft(storyId);
			setText(restored?.text ?? "");
			setSendKind(restored?.sendKind ?? "ic");
			setOocNote(restored?.oocNote ?? "");
		}
	}, [storyId]);

	// 按故事实时持久化输入台未发送草稿，避免切换记忆/设定页或刷新丢稿。
	useEffect(() => {
		if (draftStoryRef.current !== storyId) return;
		if (text === "" && oocNote === "" && sendKind === "ic") {
			clearStoryDraft(storyId);
			return;
		}
		saveStoryDraft(storyId, { text, sendKind, oocNote });
	}, [storyId, text, sendKind, oocNote]);

	const nodes = path.data?.nodes ?? EMPTY_NODES;
	const metaById = useMemo(
		() =>
			new Map(
				(floors.data?.floors ?? []).map((meta) => [meta.nodeId, meta] as const),
			),
		[floors.data],
	);
	const lastAssistant = [...nodes]
		.reverse()
		.find((node) => node.role === "assistant");
	const nodesRef = useRef(nodes);
	nodesRef.current = nodes;
	const parsed = useMemo(
		() =>
			new Map(
				nodes
					.filter((node) => node.role === "assistant")
					.map(
						(node) =>
							[node.id, getCachedParsedBlocks(node.id, node.raw)] as const,
					),
			),
		[nodes],
	);

	const sandboxState = usePlaySandboxState({
		storyId,
		nodes,
		reloadStoryPlugins: storyPlugins.reload,
		toast,
	});

	const lastId = lastAssistant?.id ?? null;
	useEffect(() => {
		if (lastId === null) {
			setActions([]);
			return;
		}
		let active = true;
		const inline = collectOptions(parsed.get(lastId) ?? []);
		setActions(inline);
		api
			.getActions(lastId)
			.then((view) => {
				if (!active) return;
				const prepared = view.actions.map((action) => action.text);
				if (prepared.length > 0)
					setActions([...new Set([...inline, ...prepared])]);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [lastId, parsed]);

	const loadDirections = useCallback(() => {
		let active = true;
		api
			.getDirection(storyId)
			.then((view) => {
				if (active) setDirections(view.pushDirections);
			})
			.catch(() => {
				if (active) setDirections([]);
			});
		return () => {
			active = false;
		};
	}, [storyId]);

	const skipNextPathReloadRef = useRef(false);
	const refresh = useCallback((): Promise<void> => {
		canon.reload();
		const skipPath = skipNextPathReloadRef.current;
		skipNextPathReloadRef.current = false;
		const pathDone = skipPath ? Promise.resolve() : reloadPath();
		floors.reload();
		tree.reload();
		setDockTick((value) => value + 1);
		return pathDone;
	}, [canon.reload, reloadPath, floors.reload, tree.reload]);

	const settledRefresh = useCallback(() => {
		floors.reload();
		setDockTick((value) => value + 1);
		sandboxHost.eventBus.emit("state:changed", { storyId });
	}, [floors.reload, sandboxHost.eventBus, storyId]);

	const branches = useMemo(() => buildBranchOptions(tree.data), [tree.data]);
	const headNodeId = path.data?.headNodeId ?? tree.data?.headNodeId ?? null;
	const headRevision =
		path.data?.headRevision ?? tree.data?.headRevision ?? null;

	const casGuard = () => ({
		...(headNodeId === null ? {} : { expectedHeadId: headNodeId }),
		...(headRevision === null ? {} : { expectedRevision: headRevision }),
	});

	const turn = usePlayTurnStream({
		storyId,
		mode,
		once,
		setOnce,
		text,
		setText,
		lastAssistantId: lastAssistant?.id,
		getLastNode: () => nodesRef.current.at(-1),
		casGuard,
		turnApi: bootstrap.turnApi,
		onStartTurn: () => {
			setWhyOpen(false);
			setCompatNotice(null);
		},
		onRefresh: refresh,
		onSettledRefresh: settledRefresh,
		onTurnCompleted: (payload) => {
			const appended = paginator.appendCompletedTurn(
				storyId,
				payload.userNode,
				payload.node,
			);
			skipNextPathReloadRef.current = appended;
			sandboxHost.eventBus.emit("floor:added", { nodeId: payload.node.id });
			const timeoutHook = findCompatTimeoutHook(payload.trace.hooks);
			if (timeoutHook !== undefined) {
				setCompatNotice({
					nodeId: payload.node.id,
					summary: "兼容扩展本轮执行超时，已跳过以保障正文正常显示。",
				});
			}
		},
	});

	const composerHandlerRef = useRef({
		send: turn.send,
		setText,
	});
	composerHandlerRef.current = { send: turn.send, setText };

	const closeDock = useCallback(() => setDockOpen(false), []);

	const scrollJump = usePlayScrollAndJump({
		storyId,
		nodes,
		metaById,
		hasMore: path.data?.hasMore === true,
		pathLoading: path.loading,
		floorsLoading: floors.loading,
		floorsError: floors.error,
		streamingStore: turn.streamingStore,
		active: pageActive,
		olderRef,
		prevScrollHeightRef,
		clearPendingFloorRef,
		loadOlderPage,
		loadAroundNode,
		onCloseDock: closeDock,
		toast,
		toastRef,
	});

	const openContextFull = useCallback(
		(nodeId: string | null) => {
			const target = nodeId ?? lastId;
			if (target !== null) {
				setContextNodeId(target);
				return;
			}
			setDockTab("ctx");
			if (narrowScreen()) setDockOpen(true);
			else
				dockRef.current?.scrollIntoView({
					behavior: "smooth",
					block: "nearest",
				});
		},
		[lastId],
	);

	const { backgroundHealth } = usePlaySessionSync({
		storyId,
		active: pageActive,
		dockTick,
		dockOpen,
		setDockOpen,
		contextNodeId,
		focusNode: scrollJump.focusNode,
		lastId,
		notesOn,
		setNotesOn,
		visualStageEnabled,
		stageModeOpen,
		setStageModeOpen,
		cmpRef,
		sheetRef,
		settledRefresh,
		refresh,
		reloadSandbox: sandboxState.sandbox.reload,
		reloadStoryPlugins: storyPlugins.reload,
		openContextFull,
		composerHandlerRef,
	});

	const floorActions = usePlayFloorActions({
		storyId,
		nodes,
		lastAssistantId: lastAssistant?.id,
		lastId,
		headNodeId,
		casGuard,
		refresh,
		reloadPath,
		reloadCanon: canon.reload,
		settingsData: settings.data,
		planModeEnabled,
		imageWorkflowsData: imageWorkflows.data,
		backgroundHealth,
		mode,
		setMode,
		step,
		sendTurn: turn.send,
		toast,
	});

	const toggleNotes = (nodeId: string) =>
		setOpenNotes((current) => {
			const next = new Set(current);
			if (next.has(nodeId)) next.delete(nodeId);
			else next.add(nodeId);
			return next;
		});

	const title = story.data?.title ?? "";

	return {
		story,
		title,
		channels: channels.data,
		channelsError: channels.error,
		reloadChannels: channels.reload,
		needsModel,
		path,
		nodes,
		metaById,
		lastAssistant,
		lastId,
		parsed,
		sandbox: sandboxState.sandbox,
		rendered: sandboxState.rendered,
		visualStageEnabled,
		planModeEnabled,
		stageModeOpen: visualStageEnabled && stageModeOpen,
		setStageModeOpen,
		ttsSettings: ttsView.data?.settings ?? null,
		ttsActive,
		imageWorkflows,
		switchView,
		statusOn,
		canon,
		dock,
		tree,
		branches,
		mode,
		step,
		setStep,
		text,
		setText,
		sendKind,
		setSendKind,
		oocNote,
		setOocNote,
		bookmarks: scrollJump.bookmarks,
		jumpedNodeId: scrollJump.jumpedNodeId,
		jumpToFloorNo: scrollJump.jumpToFloorNo,
		toggleFloorBookmark: scrollJump.toggleFloorBookmark,
		updateFloorBookmarkNote: scrollJump.updateFloorBookmarkNote,
		removeFloorBookmark: scrollJump.removeFloorBookmark,
		whyOpen,
		setWhyOpen,
		notesOn,
		setNotesOn,
		once,
		setOnce,
		treeOpen,
		setTreeOpen,
		contextNodeId,
		setContextNodeId,
		unallowedBlocked: sandboxState.unallowedBlocked,
		allowingDomain: sandboxState.allowingDomain,
		streaming: turn.streaming,
		streamingStore: turn.streamingStore,
		setStreaming: turn.setStreaming,
		hasMoreAfter: path.data?.hasMoreAfter === true,
		returnToLatest: reloadPath,
		busy: turn.busy,
		actions,
		directions,
		loadDirections,
		dockTab,
		setDockTab,
		dockTick,
		dockOpen,
		setDockOpen,
		openNotes,
		organizing: floorActions.organizing,
		imageHint: floorActions.imageHint,
		abort: turn.abort,
		lastRef: scrollJump.lastRef,
		bottomRef: scrollJump.bottomRef,
		showJumpBottom: scrollJump.showJumpBottom,
		scrollToBottom: scrollJump.scrollToBottom,
		dockRef,
		sheetRef,
		cmpRef,
		loadOlder,
		reloadPath,
		refresh,
		casGuard,
		organizeImages: floorActions.organizeImages,
		send: turn.send,
		submit: turn.submit,
		reroll: turn.reroll,
		retryNode: turn.retryNode,
		steer: turn.steer,
		sceneControl: floorActions.sceneControl,
		branchHere: floorActions.branchHere,
		switchBranch: floorActions.switchBranch,
		backgroundHealth,
		replayBusy: floorActions.replayBusy,
		jumpToNode: scrollJump.jumpToNode,
		replayBackground: floorActions.replayBackground,
		createSwipeCandidate: floorActions.createSwipeCandidate,
		editNodeCandidate: floorActions.editNodeCandidate,
		allowBlockedDomain: sandboxState.allowBlockedDomain,
		trustPublicSandboxAssets: sandboxState.trustPublicSandboxAssets,
		trustingPublicAssets: sandboxState.trustingPublicAssets,
		headNodeId,
		headRevision,
		changeMode: floorActions.changeMode,
		advanceCanon: floorActions.advanceCanon,
		jumpCanon: floorActions.jumpCanon,
		openContextFull,
		compatNotice,
		dismissCompatNotice: () => setCompatNotice(null),
		toggleNotes,
		addBlockedDomain: sandboxState.addBlockedDomain,
	};
}

export type PlaySession = ReturnType<typeof usePlaySession>;
