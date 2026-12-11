import type { PushDirection } from "@dramaticer/core";
import type {
	StoryDockView,
	StoryFloorsView,
	StoryPath,
	StoryPathNode,
	StoryView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import {
	notifySandboxLiveSync,
	transitionSandboxOnTurnStart,
} from "../sandbox/story-sandbox-sync";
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
	buildFloorMetaMap,
	buildParsedBlocksMap,
	readBoolFlag,
	usePlayLazyTree,
	usePlaySandboxGated,
	usePlayVisualAndPluginFlags,
} from "./play-sandbox-state";
import {
	type Mode,
	type Step,
	findCompatTimeoutHook,
	narrowScreen,
} from "./play-session-types";
import { sp, useLoad, useToast } from "./ui";
import { usePlayContext } from "./usePlayContext";
import { usePlayFloorActions } from "./usePlayFloorActions";
import { usePlayPathState } from "./usePlayPathState";
import {
	parseFloorSearchParam,
	resolveFloorNodeByNo,
	usePlayScrollAndJump,
} from "./usePlayScrollAndJump";
import { usePlaySessionSync } from "./usePlaySessionSync";
import { usePlayTurnStream } from "./usePlayTurnStream";
import {
	invalidateStoryBootstrap,
	useStoryBootstrap,
} from "./useStoryBootstrap";

export { parseFloorSearchParam, resolveFloorNodeByNo };

const EMPTY_NODES: readonly StoryPathNode[] = [];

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
	const nodes = path.data?.nodes ?? EMPTY_NODES;

	const floors = useLoad<StoryFloorsView>(
		() =>
			bootstrap.consume(storyId, "floors", () =>
				api.get<StoryFloorsView>(sp(storyId, "/floors")),
			),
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
	const storyPlugins = useLoad(
		() =>
			bootstrap.consume(storyId, "plugins", () => api.getStoryPlugins(storyId)),
		[storyId],
		{ resetKey: storyId },
	);
	const {
		visualStageEnabled,
		planModeEnabled,
		sandboxNeeded,
		imageWorkflows,
		ttsActive,
		ttsSettings,
		stageModeOpen,
		setStageModeOpen,
	} = usePlayVisualAndPluginFlags({
		storyId,
		storyData: story.data,
		pluginsData: storyPlugins.data,
		nodes,
	});
	const features = useLoad(
		() =>
			bootstrap.consume(storyId, "features", () =>
				api.getStoryFeatures(storyId),
			),
		[storyId],
		{ resetKey: storyId },
	);
	const [canonRequested, setCanonRequested] = useState(false);
	const canonNeeded = canonRequested || story.data?.sourceKind === "canon";
	const canon = useLoad(
		() => (canonNeeded ? api.getStoryCanon(storyId) : Promise.resolve(null)),
		[storyId, canonNeeded],
		{ resetKey: storyId },
	);
	const consumeInitialGreetings = useCallback(
		() =>
			bootstrap.consume(storyId, "greetings", () => api.getGreetings(storyId)),
		[bootstrap.consume, storyId],
	);
	const switchView = useMemo(
		() =>
			new Map(
				(features.data?.groups ?? []).flatMap((g) =>
					g.switches.map((i) => [i.id, i] as const),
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
	const [notesOn, setNotesOn] = useState(() =>
		readBoolFlag("dramaticer.notes"),
	);
	const { treeOpen, setTreeOpen, tree, ensureTree } = usePlayLazyTree({
		storyId,
		nodes,
	});
	const [contextNodeId, setContextNodeId] = useState<string | null>(null);
	const [actions, setActions] = useState<readonly string[]>([]);
	const [directions, setDirections] = useState<readonly PushDirection[]>([]);
	const [dockTab, setDockTab] = useState<DockTab>("world");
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
		setCanonRequested(false);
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

	const metaById = useMemo(
		() => buildFloorMetaMap(floors.data?.floors),
		[floors.data],
	);
	const lastAssistant = [...nodes]
		.reverse()
		.find((node) => node.role === "assistant");
	const nodesRef = useRef(nodes);
	nodesRef.current = nodes;
	const parsed = useMemo(() => buildParsedBlocksMap(nodes), [nodes]);

	const sandboxState = usePlaySandboxGated({
		storyId,
		enabled: sandboxNeeded,
		nodes,
		reloadStoryPlugins: storyPlugins.reload,
		toast,
	});

	const lastId = lastAssistant?.id ?? null;
	const context = usePlayContext(storyId, lastId, dockTick);
	const lastMetaCost =
		lastId === null ? null : (metaById.get(lastId)?.cost ?? null);
	useEffect(() => {
		if (lastId === null) {
			setActions([]);
			return;
		}
		const inline = collectOptions(parsed.get(lastId) ?? []);
		setActions(inline);
		if (lastAssistant?.parentId === null || lastMetaCost === null) return;
		let active = true;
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
	}, [lastId, lastAssistant?.parentId, lastMetaCost, parsed]);

	const initialDirRef = useRef<{
		readonly storyId: string;
		readonly p: Promise<readonly PushDirection[]>;
	} | null>(null);
	const loadDirections = useCallback(() => {
		let active = true;
		if (initialDirRef.current?.storyId !== storyId) {
			initialDirRef.current = {
				storyId,
				p: bootstrap
					.consume(storyId, "direction", () => api.getDirection(storyId))
					.then((v) => v.pushDirections),
			};
		}
		initialDirRef.current.p
			.then((dirs) => {
				if (active) setDirections(dirs);
			})
			.catch(() => {
				if (active) setDirections([]);
			});
		return () => {
			active = false;
		};
	}, [bootstrap.consume, storyId]);

	const skipNextPathReloadRef = useRef(false);
	const refresh = useCallback((): Promise<void> => {
		initialDirRef.current = null;
		invalidateStoryBootstrap(storyId);
		api.invalidateTreeCache(storyId);
		canon.reload();
		const skipPath = skipNextPathReloadRef.current;
		skipNextPathReloadRef.current = false;
		const pathDone = skipPath ? Promise.resolve() : reloadPath();
		floors.reload();
		tree.reload();
		setDockTick((value) => value + 1);
		return pathDone;
	}, [storyId, canon.reload, reloadPath, floors.reload, tree.reload]);

	const settledRefresh = useCallback(() => {
		floors.reload();
		setDockTick((value) => value + 1);
		notifySandboxLiveSync({
			storyId,
			kind: "settled",
			nodeId: nodesRef.current.at(-1)?.id ?? null,
		});
	}, [floors.reload, storyId]);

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
			transitionSandboxOnTurnStart(sandboxHost, storyId);
		},
		onRefresh: refresh,
		onSettledRefresh: settledRefresh,
		onTurnCompleted: (payload) => {
			api.invalidateTreeCache(storyId);
			const appended = paginator.appendCompletedTurn(
				storyId,
				payload.userNode,
				payload.node,
			);
			skipNextPathReloadRef.current = appended;
			notifySandboxLiveSync({
				storyId,
				kind: "turn-completed",
				nodeId: payload.node.id,
			});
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
		consumeInitialHealth: () =>
			bootstrap.consume(storyId, "backgroundHealth", () =>
				api.getBackgroundHealth(storyId),
			),
		onCanonUpdated: () => {
			setCanonRequested(true);
			canon.reload();
		},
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
		ensureTree,
		settingsData: settings.data,
		planModeEnabled,
		imageWorkflowsData: imageWorkflows.data,
		backgroundHealth,
		mode,
		setMode,
		step,
		sendTurn: turn.send,
		retryNode: turn.retryNode,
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
		ttsSettings,
		ttsActive,
		imageWorkflows,
		switchView,
		statusOn,
		canon,
		ensureCanon: () => setCanonRequested(true),
		consumeInitialGreetings,
		dock,
		tree,
		ensureTree,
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
		context,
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
		setDockTick,
		dockOpen,
		setDockOpen,
		openNotes,
		...floorActions,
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
		send: turn.send,
		submit: turn.submit,
		reroll: turn.reroll,
		retryNode: turn.retryNode,
		steer: turn.steer,
		backgroundHealth,
		jumpToNode: scrollJump.jumpToNode,
		allowBlockedDomain: sandboxState.allowBlockedDomain,
		trustPublicSandboxAssets: sandboxState.trustPublicSandboxAssets,
		trustingPublicAssets: sandboxState.trustingPublicAssets,
		headNodeId,
		headRevision,
		openContextFull,
		compatNotice,
		dismissCompatNotice: () => setCompatNotice(null),
		toggleNotes,
		addBlockedDomain: sandboxState.addBlockedDomain,
	};
}

export type PlaySession = ReturnType<typeof usePlaySession>;
