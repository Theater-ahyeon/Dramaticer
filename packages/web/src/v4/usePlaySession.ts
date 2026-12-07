import type { PushDirection } from "@dramaticer/core";
import { parseBlocks } from "@dramaticer/core/blocks";
import type { SandboxDomainGroup } from "@dramaticer/core/sandbox";
import {
	type BackgroundHealthView,
	type FloorRenderView,
	type ImageWorkflowsView,
	type ReplayMode,
	type SceneControlRequest,
	type StoryFloorsView,
	type StorySandboxView,
	type StoryView,
	type TtsStoryView,
	toDisplayedBlocks,
} from "@dramaticer/protocol";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import { api, isCasConflictApiError } from "../api";
import {
	notifyStorySandboxRefresh,
	useStorySandboxHost,
} from "../sandbox/story-sandbox-context";
import type { DockTab } from "./Dock";
import { collectOptions } from "./FloorProse";
import { usePaletteCommands } from "./Shell";
import { buildBranchOptions } from "./branch-tree";
import type { OnceOverrides } from "./once";
import {
	type FloorBookmark,
	loadBookmarks,
	removeBookmark,
	toggleBookmark,
	updateBookmarkNote,
} from "./play-bookmarks";
import {
	type ComposerSendKind,
	clearStoryDraft,
	loadStoryDraft,
	saveStoryDraft,
} from "./play-draft";
import {
	type AutoScrollTracker,
	PATH_MAX_LIMIT,
	type PlayPathState,
	createAutoScrollTracker,
	createPlayPathPaginator,
} from "./play-path-paging";
import {
	type Mode,
	type Step,
	findCompatTimeoutHook,
	narrowScreen,
} from "./play-session-types";
import { PUSH_TURN_TEXT } from "./push";
import { switchStoryTurnMode } from "./turn-mode";
import { errorText, onStoryMutated, sp, useLoad, useToast } from "./ui";
import { usePlayTurnStream } from "./usePlayTurnStream";

function readViewportHeight(): number {
	if (typeof window === "undefined") return 0;
	return window.visualViewport?.height ?? window.innerHeight;
}

/** 解析路由查询参数 `?floor=<n>`：仅接受正整数，其余返回 null。 */
export function parseFloorSearchParam(raw: string | null): number | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (!/^[1-9]\d*$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * 在当前已加载路径里按 1-based 楼层号定位节点。
 * 服务端 `/floors` 仅返回末尾 80 楼元数据；对更早楼层依据末尾节点偏移确定性推算精确楼层号，
 * 确保跨 >200 楼分页拉取后仍能精确命中目标楼层。
 */
export function resolveFloorNodeByNo(
	nodes: readonly { readonly id: string }[],
	metaById: ReadonlyMap<string, { readonly no: number }>,
	hasMore: boolean,
	floorNo: number,
):
	| { readonly status: "found"; readonly nodeId: string }
	| { readonly status: "load-older" }
	| { readonly status: "not-found" } {
	if (!Number.isInteger(floorNo) || floorNo < 1) {
		return { status: "not-found" };
	}
	for (const node of nodes) {
		if (metaById.get(node.id)?.no === floorNo) {
			return { status: "found", nodeId: node.id };
		}
	}
	let baseFloorNo: number | null = null;
	for (let idx = nodes.length - 1; idx >= 0; idx -= 1) {
		const node = nodes[idx];
		const no = node === undefined ? undefined : metaById.get(node.id)?.no;
		if (no !== undefined) {
			baseFloorNo = no - idx;
			break;
		}
	}
	if (baseFloorNo === null && !hasMore && nodes.length > 0) {
		baseFloorNo = 1;
	}
	if (baseFloorNo !== null) {
		const targetIdx = floorNo - baseFloorNo;
		const hit = targetIdx >= 0 ? nodes[targetIdx] : undefined;
		if (hit !== undefined) {
			return { status: "found", nodeId: hit.id };
		}
		if (floorNo < baseFloorNo && hasMore) {
			return { status: "load-older" };
		}
		return { status: "not-found" };
	}
	return hasMore ? { status: "load-older" } : { status: "not-found" };
}

export function usePlaySession(storyId: string) {
	const toast = useToast();
	const toastRef = useRef(toast);
	toastRef.current = toast;
	const sandboxHost = useStorySandboxHost();
	const story = useLoad<StoryView>(() => api.getStory(storyId), [storyId]);
	// 首屏读最近 PAGE 楼；更早楼层改由 before 游标分段拉取并去重前插，避免触发服务端 PATH_MAX_LIMIT (200) 400。
	const [pathState, setPathState] = useState<PlayPathState>(() => ({
		storyId,
		data: null,
		error: null,
		loading: true,
		loadingOlder: false,
	}));
	const olderRef = useRef(false);
	const failedFocusNodeRef = useRef<string | null>(null);
	const pendingFloorNoRef = useRef<number | null>(null);
	const handledFloorParamRef = useRef<string | null>(null);
	const prevScrollHeightRef = useRef<number | null>(null);
	const paginatorRef = useRef<ReturnType<
		typeof createPlayPathPaginator
	> | null>(null);
	if (paginatorRef.current === null) {
		paginatorRef.current = createPlayPathPaginator({
			getPath: (targetStoryId, options) => api.getPath(targetStoryId, options),
			formatError: errorText,
			onStateChange: setPathState,
			onOlderError: (error) => {
				olderRef.current = false;
				prevScrollHeightRef.current = null;
				pendingFloorNoRef.current = null;
				toastRef.current(errorText(error));
			},
		});
	}
	const paginator = paginatorRef.current;

	useEffect(() => {
		paginator.mount();
		return () => paginator.unmount();
	}, [paginator]);

	useEffect(() => {
		olderRef.current = false;
		prevScrollHeightRef.current = null;
		failedFocusNodeRef.current = null;
		void paginator.resetForStory(storyId);
	}, [paginator, storyId]);

	const reloadPath = useCallback(() => paginator.reload(), [paginator]);
	const loadOlderPage = useCallback(
		async (options?: {
			readonly limit?: number;
			readonly preserveScroll?: boolean;
		}): Promise<boolean> => {
			const current = paginator.state;
			if (current.storyId !== storyId || current.data?.hasMore !== true) {
				return false;
			}
			olderRef.current = true;
			if (options?.preserveScroll !== false) {
				prevScrollHeightRef.current = document.documentElement.scrollHeight;
			}
			const loaded = await paginator.loadOlder(
				options?.limit === undefined ? {} : { limit: options.limit },
			);
			if (!loaded) {
				olderRef.current = false;
				prevScrollHeightRef.current = null;
			}
			return loaded;
		},
		[paginator, storyId],
	);
	const loadOlder = useCallback(() => {
		void loadOlderPage();
	}, [loadOlderPage]);

	const pathData = pathState.storyId === storyId ? pathState.data : null;
	const pathError = pathState.storyId === storyId ? pathState.error : null;
	const pathLoading = pathState.storyId === storyId ? pathState.loading : true;
	const path = useMemo(
		() => ({
			data: pathData,
			error: pathError,
			loading: pathLoading,
			reload: reloadPath,
		}),
		[pathData, pathError, pathLoading, reloadPath],
	);
	const floors = useLoad<StoryFloorsView>(
		() => api.get<StoryFloorsView>(sp(storyId, "/floors")),
		[storyId],
	);
	const settings = useLoad(() => api.getSettings(storyId), [storyId]);
	const channels = useLoad(
		() => api.getChannels().catch(() => null),
		[storyId],
	);
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;
	const storyPlugins = useLoad(() => api.getStoryPlugins(storyId), [storyId]);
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
	const features = useLoad(() => api.getStoryFeatures(storyId), [storyId]);
	const canon = useLoad(() => api.getStoryCanon(storyId), [storyId]);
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
	const dock = useLoad<{ recap: string | null }>(
		() => api.get(sp(storyId, "/dock")),
		[storyId],
	);

	const [mode, setMode] = useState<Mode>("fast");
	const [step, setStep] = useState<Step>("advance");
	const initialDraft = loadStoryDraft(storyId);
	const [text, setText] = useState(() => initialDraft?.text ?? "");
	const [sendKind, setSendKind] = useState<ComposerSendKind>(
		() => initialDraft?.sendKind ?? "ic",
	);
	const [oocNote, setOocNote] = useState(() => initialDraft?.oocNote ?? "");
	const draftStoryRef = useRef(storyId);
	const [bookmarks, setBookmarks] = useState<readonly FloorBookmark[]>(() =>
		loadBookmarks(storyId),
	);
	const [jumpedNodeId, setJumpedNodeId] = useState<string | null>(null);
	const jumpTimerRef = useRef<number | undefined>(undefined);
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
	const [blockedDomains, setBlockedDomains] = useState<string[]>([]);
	const [allowingDomain, setAllowingDomain] = useState<string | null>(null);
	const [trustingPublicAssets, setTrustingPublicAssets] = useState(false);

	// 切换故事或卸载游玩页时清空沙箱拦截状态，不把上一个故事的拦截提示带到下一个故事。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时重置拦截列表
	useEffect(() => {
		setBlockedDomains([]);
		setAllowingDomain(null);
		setTrustingPublicAssets(false);
		return () => {
			setBlockedDomains([]);
		};
	}, [storyId]);
	const tree = useLoad(() => api.getTree(storyId), [storyId]);
	const [actions, setActions] = useState<readonly string[]>([]);
	const [directions, setDirections] = useState<readonly PushDirection[]>([]);
	const [dockTab, setDockTab] = useState<DockTab>("dir");
	const [dockTick, setDockTick] = useState(0);
	// 手机上停靠栏是底部抽屉，批注折叠成每楼末尾的小标记。
	const [dockOpen, setDockOpen] = useState(false);
	const [openNotes, setOpenNotes] = useState<ReadonlySet<string>>(new Set());
	const [organizing, setOrganizing] = useState<ReadonlySet<string>>(new Set());
	const [imageHint, setImageHint] = useState<{
		readonly nodeId: string;
		readonly text: string;
	} | null>(null);
	const [backgroundHealth, setBackgroundHealth] =
		useState<BackgroundHealthView | null>(null);
	const [replayBusy, setReplayBusy] = useState(false);
	const [search, setSearch] = useSearchParams();
	const focusNode = search.get("node");
	const rawFloorParam = search.get("floor");
	const focusFloor = parseFloorSearchParam(rawFloorParam);
	const prevBgActiveRef = useRef(false);
	const settledRefreshRef = useRef<() => void>(() => {});
	const mutatingRef = useRef(false);
	const bottomRef = useRef<HTMLDivElement | null>(null);
	const pinnedToBottomRef = useRef(true);
	const scrollTrackerRef = useRef<AutoScrollTracker | null>(null);
	if (scrollTrackerRef.current === null) {
		scrollTrackerRef.current = createAutoScrollTracker(
			typeof window === "undefined" ? 0 : window.scrollY,
			readViewportHeight(),
		);
	}
	const scrollRafRef = useRef<number | null>(null);
	const cancelPendingAutoScroll = useCallback(() => {
		if (scrollRafRef.current !== null) {
			window.cancelAnimationFrame(scrollRafRef.current);
			scrollRafRef.current = null;
		}
	}, []);
	const scheduleAutoScroll = useCallback(() => {
		if (!pinnedToBottomRef.current) return;
		if (scrollRafRef.current !== null) return;
		scrollRafRef.current = window.requestAnimationFrame(() => {
			scrollRafRef.current = null;
			if (!pinnedToBottomRef.current) return;
			const target = bottomRef.current ?? lastRef.current;
			target?.scrollIntoView({ block: "end" });
		});
	}, []);
	const [showJumpBottom, setShowJumpBottom] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: dockTick 只用来触发重新读取
	useEffect(() => {
		let active = true;
		let timer: number | undefined;
		const load = () => {
			void api
				.getBackgroundHealth(storyId)
				.then((value) => {
					if (!active) return;
					setBackgroundHealth(value);
					const bgActive = value.pendingCount > 0 || value.runningCount > 0;
					if (prevBgActiveRef.current && !bgActive) {
						settledRefreshRef.current();
					}
					prevBgActiveRef.current = bgActive;
					timer = window.setTimeout(load, bgActive ? 4_000 : 20_000);
				})
				.catch(() => {
					if (active) {
						timer = window.setTimeout(load, 20_000);
					}
				});
		};
		load();
		return () => {
			active = false;
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [storyId, dockTick]);
	const lastRef = useRef<HTMLElement | null>(null);
	const dockRef = useRef<HTMLDivElement | null>(null);
	const sheetRef = useRef<HTMLDivElement | null>(null);
	const cmpRef = useRef<HTMLDivElement | null>(null);
	const [compatNotice, setCompatNotice] = useState<{
		readonly nodeId: string;
		readonly summary: string;
	} | null>(null);
	const modeReqRef = useRef(0);
	const confirmedReqIdRef = useRef(0);
	const confirmedModeRef = useRef<Mode>("fast");

	// 输入台会随选项和「⋯」展开变高。把实际高度写进 CSS 变量，正文留白与滚动定位跟着变，
	// 滚到底时最后几行不会被浮层盖住。
	useEffect(() => {
		const cmp = cmpRef.current;
		const sheet = sheetRef.current;
		if (cmp === null || sheet === null) return;
		const sync = () => {
			sheet.style.setProperty("--cmp-h", `${cmp.offsetHeight}px`);
		};
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(cmp);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		const stored = settings.data?.turnMode;
		if (stored !== undefined) {
			const effective = !planModeEnabled && stored === "plan" ? "fast" : stored;
			confirmedModeRef.current = effective;
			setMode(effective);
		}
	}, [settings.data, planModeEnabled]);

	// 换故事时彻底复位分页、临时选项、建议、批注展开、贴底锁与写法请求计数，并恢复对应故事草稿与书签。
	useEffect(() => {
		modeReqRef.current += 1;
		confirmedReqIdRef.current = modeReqRef.current;
		confirmedModeRef.current = "fast";
		setBlockedDomains([]);
		setCompatNotice(null);
		pendingFloorNoRef.current = null;
		handledFloorParamRef.current = null;
		failedFocusNodeRef.current = null;
		setJumpedNodeId(null);
		setOnce({});
		setActions([]);
		setDirections([]);
		setOpenNotes(new Set());
		setOrganizing(new Set());
		setImageHint(null);
		setWhyOpen(false);
		setTreeOpen(false);
		setContextNodeId(null);
		setBackgroundHealth(null);
		prevBgActiveRef.current = false;
		pinnedToBottomRef.current = true;
		cancelPendingAutoScroll();
		scrollTrackerRef.current?.reset(
			typeof window === "undefined" ? 0 : window.scrollY,
			readViewportHeight(),
		);
		setShowJumpBottom(false);
		setBookmarks(loadBookmarks(storyId));
		if (draftStoryRef.current !== storyId) {
			draftStoryRef.current = storyId;
			const restored = loadStoryDraft(storyId);
			setText(restored?.text ?? "");
			setSendKind(restored?.sendKind ?? "ic");
			setOocNote(restored?.oocNote ?? "");
		}
	}, [storyId, cancelPendingAutoScroll]);

	// 按故事实时持久化输入台未发送草稿，避免切换记忆/设定页或刷新丢稿。
	useEffect(() => {
		if (draftStoryRef.current !== storyId) return;
		if (text === "" && oocNote === "" && sendKind === "ic") {
			clearStoryDraft(storyId);
			return;
		}
		saveStoryDraft(storyId, { text, sendKind, oocNote });
	}, [storyId, text, sendKind, oocNote]);

	useEffect(() => {
		return () => {
			if (jumpTimerRef.current !== undefined) {
				window.clearTimeout(jumpTimerRef.current);
			}
		};
	}, []);

	const nodes = path.data?.nodes ?? [];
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
							[node.id, toDisplayedBlocks(parseBlocks(node.raw))] as const,
					),
			),
		[nodes],
	);
	const sandbox = useLoad<StorySandboxView>(
		() => api.getStorySandbox(storyId),
		[storyId],
	);
	useEffect(() => {
		if (sandboxHost.reloadTick === 0) return;
		sandbox.reload();
	}, [sandboxHost.reloadTick, sandbox.reload]);
	const sandboxRenderKey = [
		sandbox.data?.sandboxEnabled === true ? "1" : "0",
		sandbox.data?.allowDynamicEval === true ? "1" : "0",
		(sandbox.data?.renderers ?? [])
			.map((r) => `${r.id}:${r.enabled ? "1" : "0"}`)
			.join(","),
		(sandbox.data?.grantedCapabilities ?? []).join(","),
	].join("|");
	const assistantIds = useMemo(
		() =>
			nodes.filter((node) => node.role === "assistant").map((node) => node.id),
		[nodes],
	);
	// 渲染片断由服务端的插件内核派生；没有渲染器认领时这里只有空结果。
	const [rendered, setRendered] = useState<
		ReadonlyMap<string, FloorRenderView>
	>(() => new Map());
	// biome-ignore lint/correctness/useExhaustiveDependencies: 沙箱启用态、动态求值、渲染器开关与授权能力变化时重新获取楼层渲染许可
	useEffect(() => {
		if (assistantIds.length === 0) {
			setRendered(new Map());
			return;
		}
		let active = true;
		api
			.renderFloors(storyId, assistantIds)
			.then((view) => {
				if (!active) return;
				setRendered(
					new Map(
						view.floors
							.filter((floor) => floor.renderer !== null)
							.map((floor) => [floor.nodeId, floor] as const),
					),
				);
			})
			.catch(() => {
				// 瞬时错误时保留已有渲染结果，避免正文闪烁丢失。
			});
		return () => {
			active = false;
		};
	}, [storyId, assistantIds, sandboxRenderKey]);

	// 从上下文或后台失败定位跳过来时，直接翻到这一条对应的楼层；更早楼层尚未加载时沿 before 游标继续加载。
	useEffect(() => {
		if (focusNode === null) {
			failedFocusNodeRef.current = null;
			return;
		}
		const node = nodes.find((item) => item.id === focusNode);
		if (node !== undefined) {
			failedFocusNodeRef.current = null;
			document
				.getElementById(`floor-${node.id}`)
				?.scrollIntoView({ block: "center" });
			return;
		}
		if (
			path.data?.hasMore === true &&
			failedFocusNodeRef.current !== focusNode
		) {
			void loadOlderPage({
				limit: PATH_MAX_LIMIT,
				preserveScroll: false,
			}).then((loaded) => {
				if (!loaded) failedFocusNodeRef.current = focusNode;
			});
		}
	}, [focusNode, nodes, path.data?.hasMore, loadOlderPage]);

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

	const refresh = useCallback((): Promise<void> => {
		canon.reload();
		const pathDone = reloadPath();
		floors.reload();
		dock.reload();
		tree.reload();
		setDockTick((value) => value + 1);
		return pathDone;
	}, [canon.reload, reloadPath, floors.reload, dock.reload, tree.reload]);

	const settledRefresh = useCallback(() => {
		floors.reload();
		dock.reload();
		setDockTick((value) => value + 1);
		sandboxHost.eventBus.emit("state:changed", { storyId });
	}, [floors.reload, dock.reload, sandboxHost.eventBus, storyId]);
	settledRefreshRef.current = settledRefresh;

	// 有插图在画、或刚点了「画这一幕」时轮询路径，直到结果落定或整理出记录。
	const imagesWorking = nodes.some((node) =>
		node.images.some(
			(image) => image.status === "pending" || image.status === "running",
		),
	);
	useEffect(() => {
		if (!imagesWorking && organizing.size === 0) return;
		const timer = setInterval(() => path.reload(), 1_500);
		return () => clearInterval(timer);
	}, [imagesWorking, organizing.size, path.reload]);
	useEffect(() => {
		if (organizing.size === 0) return;
		const arrived = nodes.filter(
			(node) => organizing.has(node.id) && node.images.length > 0,
		);
		if (arrived.length === 0) return;
		setOrganizing((previous) => {
			const next = new Set(previous);
			for (const node of arrived) next.delete(node.id);
			return next;
		});
	}, [nodes, organizing]);
	// 整理可能一张图都没给出；不要让轮询一直跑下去。
	useEffect(() => {
		if (organizing.size === 0) return;
		const timer = setTimeout(() => setOrganizing(new Set()), 45_000);
		return () => clearTimeout(timer);
	}, [organizing]);

	const organizeImages = (nodeId: string) => {
		const config = settings.data?.imageConfig;
		if (config === undefined) return;
		if (config.mode === "off") {
			setImageHint({
				nodeId,
				text: "生图模式已关闭；先在故事设置的「生图」里开启。",
			});
			return;
		}
		const workflowId = config.workflowId.trim();
		const ready = (imageWorkflows.data?.workflows ?? []).some(
			(workflow) => workflow.id === workflowId,
		);
		if (workflowId === "" || !ready) {
			setImageHint({
				nodeId,
				text: "还没有可用的生图模板；先在故事设置的「功能 · 视觉舞台」里选择生图模板。",
			});
			return;
		}
		setImageHint(null);
		setOrganizing((previous) => new Set(previous).add(nodeId));
		api
			.organizeNodeImages(storyId, nodeId)
			.then(() => toast("已排入后台画面整理"))
			.catch((error: unknown) => {
				setOrganizing((previous) => {
					const next = new Set(previous);
					next.delete(nodeId);
					return next;
				});
				toast(errorText(error));
			});
	};

	const branches = useMemo(() => buildBranchOptions(tree.data), [tree.data]);

	const casGuard = () => {
		const headNodeId = path.data?.headNodeId ?? tree.data?.headNodeId;
		const headRevision = path.data?.headRevision ?? tree.data?.headRevision;
		return {
			...(headNodeId === undefined ? {} : { expectedHeadId: headNodeId }),
			...(headRevision === undefined ? {} : { expectedRevision: headRevision }),
		};
	};

	const notifyActionError = (error: unknown) => {
		if (isCasConflictApiError(error)) {
			toast("分支版本已变化，已自动刷新最新分支");
			refresh();
			return;
		}
		toast(errorText(error));
	};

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
		onStartTurn: () => {
			setWhyOpen(false);
			setCompatNotice(null);
		},
		onRefresh: refresh,
		onSettledRefresh: settledRefresh,
		onTurnCompleted: (payload) => {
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

	const sceneControl = async (request: SceneControlRequest, done: string) => {
		if (lastAssistant === undefined) return;
		try {
			await api.sceneControl(lastAssistant.id, request);
			toast(done);
			sandboxHost.eventBus.emit("floor:updated", { nodeId: lastAssistant.id });
			refresh();
		} catch (error) {
			toast(errorText(error));
		}
	};

	const branchHere = async (nodeId: string, no: number | undefined) => {
		if (mutatingRef.current) return;
		mutatingRef.current = true;
		const previousHead = path.data?.headNodeId ?? tree.data?.headNodeId ?? null;
		try {
			await api.setHead(storyId, nodeId, casGuard());
			toast(
				`已回到第 ${no ?? "?"} 楼`,
				previousHead !== null && previousHead !== nodeId
					? {
							label: "返回原分支",
							onClick: () => {
								void api
									.setHead(storyId, previousHead)
									.then(() => {
										toast("已返回原分支");
										refresh();
									})
									.catch((err: unknown) => toast(errorText(err)));
							},
						}
					: undefined,
			);
			sandboxHost.eventBus.emit("branch:switched", { headNodeId: nodeId });
			refresh();
		} catch (error) {
			notifyActionError(error);
		} finally {
			mutatingRef.current = false;
		}
	};

	const switchBranch = async (leafId: string) => {
		if (leafId === "" || mutatingRef.current) return;
		mutatingRef.current = true;
		const previousHead = path.data?.headNodeId ?? tree.data?.headNodeId ?? null;
		try {
			await api.setHead(storyId, leafId, casGuard());
			sandboxHost.eventBus.emit("branch:switched", { headNodeId: leafId });
			refresh();
			if (previousHead !== null && previousHead !== leafId) {
				toast("已切换分支", {
					label: "返回原分支",
					onClick: () => {
						void api
							.setHead(storyId, previousHead)
							.then(() => {
								toast("已返回原分支");
								refresh();
							})
							.catch((err: unknown) => toast(errorText(err)));
					},
				});
			}
		} catch (error) {
			notifyActionError(error);
		} finally {
			mutatingRef.current = false;
		}
	};

	const flashNode = useCallback((nodeId: string) => {
		setJumpedNodeId(nodeId);
		if (jumpTimerRef.current !== undefined) {
			window.clearTimeout(jumpTimerRef.current);
		}
		jumpTimerRef.current = window.setTimeout(() => {
			setJumpedNodeId((current) => (current === nodeId ? null : current));
		}, 1500);
	}, []);

	const jumpToNode = useCallback(
		(nodeId: string) => {
			setDockOpen(false);
			pinnedToBottomRef.current = false;
			cancelPendingAutoScroll();
			setSearch(
				(previous) => {
					const next = new URLSearchParams(previous);
					next.set("node", nodeId);
					next.delete("floor");
					return next;
				},
				{ replace: true },
			);
			if (nodes.some((item) => item.id === nodeId)) {
				document
					.getElementById(`floor-${nodeId}`)
					?.scrollIntoView({ behavior: "smooth", block: "center" });
				flashNode(nodeId);
				return;
			}
			if (path.data?.hasMore === true) {
				failedFocusNodeRef.current = null;
				void loadOlderPage({
					limit: PATH_MAX_LIMIT,
					preserveScroll: false,
				});
			}
		},
		[
			setSearch,
			nodes,
			path.data?.hasMore,
			flashNode,
			loadOlderPage,
			cancelPendingAutoScroll,
		],
	);

	const replayBackground = async (
		replayMode: ReplayMode,
		startNodeId?: string,
	) => {
		const target =
			startNodeId ??
			backgroundHealth?.failedNodeId ??
			lastId ??
			nodes[0]?.id ??
			null;
		if (target === null || replayBusy) return;
		setReplayBusy(true);
		try {
			const result = await api.replayBackground(storyId, {
				startNodeId: target,
				mode: replayMode,
				...casGuard(),
			});
			if (result.status === "committed") {
				toast(
					replayMode === "deterministic"
						? `已完成重新计算（${result.recomputedNodes} 楼）`
						: `已完成后台重放（${result.recomputedNodes} 楼）`,
				);
			} else {
				toast(result.error ?? "后台重放失败");
			}
			refresh();
		} catch (error) {
			notifyActionError(error);
		} finally {
			setReplayBusy(false);
		}
	};

	const createSwipeCandidate = async (
		nodeId: string,
		rawText: string,
	): Promise<boolean> => {
		try {
			await api.swipeNode(nodeId, { text: rawText, ...casGuard() });
			toast("已新增候选");
			sandboxHost.eventBus.emit("floor:updated", { nodeId });
			refresh();
			return true;
		} catch (error) {
			notifyActionError(error);
			return false;
		}
	};

	const editNodeCandidate = async (
		nodeId: string,
		rawText: string,
	): Promise<boolean> => {
		try {
			await api.editNode(nodeId, { text: rawText, ...casGuard() });
			toast("已保存编辑版本");
			sandboxHost.eventBus.emit("floor:updated", { nodeId });
			refresh();
			return true;
		} catch (error) {
			notifyActionError(error);
			return false;
		}
	};

	const composerHandlerRef = useRef({
		send: turn.send,
		setText,
	});
	composerHandlerRef.current = { send: turn.send, setText };

	useEffect(() => {
		const onSandboxRefresh = (event: Event) => {
			const detail = (event as CustomEvent<{ readonly storyId?: string }>)
				.detail;
			if (!detail?.storyId || detail.storyId === storyId) {
				sandbox.reload();
				storyPlugins.reload();
			}
		};
		const onFloorsMutated = (event: Event) => {
			const detail = (event as CustomEvent<{ readonly storyId?: string }>)
				.detail;
			if (!detail?.storyId || detail.storyId === storyId) {
				refresh();
			}
		};
		const onComposerAction = (event: Event) => {
			const detail = (
				event as CustomEvent<{
					readonly storyId?: string;
					readonly kind?: "fillInput" | "sendMessage";
					readonly text?: string;
				}>
			).detail;
			if (!detail || detail.storyId !== storyId || !detail.text) return;
			if (detail.kind === "fillInput") {
				composerHandlerRef.current.setText(detail.text);
			} else if (detail.kind === "sendMessage") {
				composerHandlerRef.current.send(detail.text, null);
			}
		};
		const onCloseMobileDock = () => setDockOpen(false);
		const offStoryMutated = onStoryMutated(storyId, refresh);
		window.addEventListener("dramaticer:sandbox-refresh", onSandboxRefresh);
		window.addEventListener("dramaticer:floors-mutated", onFloorsMutated);
		window.addEventListener(
			"dramaticer:sandbox-composer-action",
			onComposerAction,
		);
		window.addEventListener("dramaticer:close-mobile-dock", onCloseMobileDock);
		return () => {
			offStoryMutated();
			window.removeEventListener(
				"dramaticer:sandbox-refresh",
				onSandboxRefresh,
			);
			window.removeEventListener("dramaticer:floors-mutated", onFloorsMutated);
			window.removeEventListener(
				"dramaticer:sandbox-composer-action",
				onComposerAction,
			);
			window.removeEventListener(
				"dramaticer:close-mobile-dock",
				onCloseMobileDock,
			);
		};
	}, [storyId, sandbox.reload, storyPlugins.reload, refresh]);

	const allowBlockedDomain = async (
		domain: string,
		group: SandboxDomainGroup = "media",
	) => {
		setAllowingDomain(domain);
		try {
			await api.updateSandboxDomain(storyId, domain, true, group);
			sandbox.reload();
			notifyStorySandboxRefresh(storyId);
			setBlockedDomains((previous) =>
				previous.filter((item) => item !== domain),
			);
			toast(`已放行 ${domain}`);
		} catch (error) {
			toast(errorText(error));
		} finally {
			setAllowingDomain(null);
		}
	};

	const trustPublicSandboxAssets = async (domains?: readonly string[]) => {
		setTrustingPublicAssets(true);
		try {
			const result = await api.trustSandboxPublicAssets(storyId, {
				enableSandbox: true,
				...(domains === undefined ? {} : { domains }),
			});
			sandbox.reload();
			storyPlugins.reload();
			notifyStorySandboxRefresh(storyId);
			const allowedNow = new Set([
				...result.allowedMedia,
				...result.allowedCdn,
			]);
			if (allowedNow.size > 0) {
				setBlockedDomains((previous) =>
					previous.filter((item) => !allowedNow.has(item)),
				);
			}
			const totalAllowed = allowedNow.size;
			const skippedNote =
				result.skippedApiDomains.length > 0
					? `，${result.skippedApiDomains.length} 个网络请求需手动允许`
					: "";
			toast(
				totalAllowed > 0
					? `已启用原卡前端并允许 ${totalAllowed} 个外部资源${skippedNote}`
					: `已启用原卡前端${skippedNote}`,
			);
			return result;
		} catch (error) {
			toast(errorText(error));
			return null;
		} finally {
			setTrustingPublicAssets(false);
		}
	};

	const changeMode = async (value: Mode) => {
		const reqId = ++modeReqRef.current;
		await switchStoryTurnMode({
			storyId,
			next: value,
			current: mode,
			previous: confirmedModeRef.current,
			getRollbackMode: () => confirmedModeRef.current,
			onConfirmed: (confirmed) => {
				if (reqId >= confirmedReqIdRef.current) {
					confirmedReqIdRef.current = reqId;
					confirmedModeRef.current = confirmed;
				}
			},
			setMode,
			updateSettings: (id, update) => api.updateSettings(id, update),
			onError: (error) => toast(errorText(error)),
			isLatest: () => reqId === modeReqRef.current,
		});
	};

	const advanceCanon = async (count: number) => {
		try {
			await api.advanceCanon(storyId, count);
			canon.reload();
			turn.send(PUSH_TURN_TEXT, step);
		} catch (error) {
			toast(errorText(error));
		}
	};

	const jumpCanon = async (eventIdText: string): Promise<boolean> => {
		const eventId = Number(eventIdText);
		if (!Number.isInteger(eventId) || eventId < 1) return false;
		try {
			await api.startCanonFromHere(storyId, { eventId });
			toast("已从这里开始");
			refresh();
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		}
	};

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

	useEffect(() => {
		if (!dockOpen || contextNodeId !== null) return;
		const close = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setDockOpen(false);
			}
		};
		window.addEventListener("keydown", close);
		return () => window.removeEventListener("keydown", close);
	}, [dockOpen, contextNodeId]);

	// 从抽屉里跳到某一楼时，抽屉让开。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在目标楼层变化时收起
	useEffect(() => {
		setDockOpen(false);
	}, [focusNode]);

	const toggleNotes = (nodeId: string) =>
		setOpenNotes((current) => {
			const next = new Set(current);
			if (next.has(nodeId)) next.delete(nodeId);
			else next.add(nodeId);
			return next;
		});

	usePaletteCommands(
		useCallback(
			() => [
				{
					label: "继续生成",
					run: () => composerHandlerRef.current.send(PUSH_TURN_TEXT, "advance"),
				},
				{ label: "查看上下文", run: () => openContextFull(lastId) },
				{
					label: notesOn ? "关掉批注" : "打开批注",
					run: () => setNotesOn((v) => !v),
				},
				...(visualStageEnabled
					? [
							{
								label: stageModeOpen ? "关闭舞台模式" : "打开舞台模式",
								run: () => setStageModeOpen((v) => !v),
							},
						]
					: []),
			],
			[openContextFull, lastId, notesOn, visualStageEnabled, stageModeOpen],
		),
	);

	useEffect(() => {
		try {
			localStorage.setItem(
				"dramaticer.stageMode",
				stageModeOpen ? "on" : "off",
			);
		} catch {
			// 隐私模式忽略。
		}
	}, [stageModeOpen]);

	useEffect(() => {
		try {
			localStorage.setItem("dramaticer.notes", notesOn ? "on" : "off");
		} catch {
			// 隐私模式下存不了，只影响下次打开时的默认值。
		}
	}, [notesOn]);

	// 追踪用户是否在页面底部：监听向上滚轮/触控立即解除贴底锁，并结合 visualViewport 避免移动软键盘弹起误判。
	useEffect(() => {
		const tracker = scrollTrackerRef.current;
		if (tracker === null) return;
		const isNestedScrollTarget = (target: EventTarget | null): boolean =>
			target instanceof Element &&
			target.closest(
				'.dockwrap, [role="dialog"], .assistant-drawer, textarea',
			) !== null;

		const onWheel = (event: WheelEvent) => {
			if (isNestedScrollTarget(event.target)) return;
			const res = tracker.onWheel(event.deltaY);
			if (res.unpinnedNow) {
				pinnedToBottomRef.current = false;
				cancelPendingAutoScroll();
			}
		};
		const onTouchStart = (event: TouchEvent) => {
			if (isNestedScrollTarget(event.target)) return;
			const y = event.touches[0]?.clientY;
			if (y !== undefined) tracker.onTouchStart(y);
		};
		const onTouchMove = (event: TouchEvent) => {
			if (isNestedScrollTarget(event.target)) return;
			const y = event.touches[0]?.clientY;
			if (y === undefined) return;
			const res = tracker.onTouchMove(y);
			if (res.unpinnedNow) {
				pinnedToBottomRef.current = false;
				cancelPendingAutoScroll();
			}
		};
		const onTouchEnd = () => {
			tracker.onTouchEnd();
		};
		const onViewportResize = () => {
			const res = tracker.onViewportResize(readViewportHeight());
			if (res.keepPinned) {
				pinnedToBottomRef.current = true;
				scheduleAutoScroll();
			}
		};
		const onScroll = () => {
			const doc = document.documentElement;
			const res = tracker.onScroll({
				scrollHeight: doc.scrollHeight,
				scrollY: window.scrollY,
				viewportHeight: readViewportHeight(),
			});
			pinnedToBottomRef.current = res.pinned;
			if (!res.pinned) cancelPendingAutoScroll();
			setShowJumpBottom(res.showJumpBottom);
		};

		window.addEventListener("wheel", onWheel, { passive: true });
		window.addEventListener("touchstart", onTouchStart, { passive: true });
		window.addEventListener("touchmove", onTouchMove, { passive: true });
		window.addEventListener("touchend", onTouchEnd, { passive: true });
		window.addEventListener("touchcancel", onTouchEnd, { passive: true });
		window.addEventListener("scroll", onScroll, { passive: true });
		window.visualViewport?.addEventListener("resize", onViewportResize, {
			passive: true,
		});
		return () => {
			cancelPendingAutoScroll();
			window.removeEventListener("wheel", onWheel);
			window.removeEventListener("touchstart", onTouchStart);
			window.removeEventListener("touchmove", onTouchMove);
			window.removeEventListener("touchend", onTouchEnd);
			window.removeEventListener("touchcancel", onTouchEnd);
			window.removeEventListener("scroll", onScroll);
			window.visualViewport?.removeEventListener("resize", onViewportResize);
		};
	}, [cancelPendingAutoScroll, scheduleAutoScroll]);

	// 向上加载更早楼层时保持视口位置不跳动。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在楼层数变化后修正滚动偏移
	useLayoutEffect(() => {
		const prevHeight = prevScrollHeightRef.current;
		if (prevHeight === null) return;
		prevScrollHeightRef.current = null;
		const delta = document.documentElement.scrollHeight - prevHeight;
		if (delta > 0) window.scrollBy(0, delta);
	}, [nodes.length]);

	// 流式输出与新楼层出现时：尊重 ?node= / ?floor= 定位，仅当用户贴近底部时按 rAF 合帧跟随。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 按楼层与流式内容增量跟随底部
	useEffect(() => {
		if (olderRef.current) {
			olderRef.current = false;
			return;
		}
		if (
			focusNode !== null ||
			focusFloor !== null ||
			pendingFloorNoRef.current !== null
		)
			return;
		if (!pinnedToBottomRef.current) return;
		scheduleAutoScroll();
	}, [
		nodes.length,
		turn.streaming?.text,
		turn.streaming?.blocks,
		turn.streaming === null,
		focusNode,
		focusFloor,
		scheduleAutoScroll,
	]);

	const clearFloorParam = useCallback(() => {
		setSearch(
			(previous) => {
				if (!previous.has("floor")) return previous;
				const next = new URLSearchParams(previous);
				next.delete("floor");
				return next;
			},
			{ replace: true },
		);
	}, [setSearch]);

	const jumpToFloorNo = useCallback(
		(floorNo: number): boolean => {
			const resolved = resolveFloorNodeByNo(
				nodes,
				metaById,
				path.data?.hasMore === true,
				floorNo,
			);
			if (resolved.status === "found") {
				pendingFloorNoRef.current = null;
				jumpToNode(resolved.nodeId);
				return true;
			}
			if (resolved.status === "load-older") {
				pendingFloorNoRef.current = floorNo;
				void loadOlderPage({
					limit: PATH_MAX_LIMIT,
					preserveScroll: false,
				}).then((loaded) => {
					if (!loaded) {
						pendingFloorNoRef.current = null;
						clearFloorParam();
					}
				});
				return true;
			}
			pendingFloorNoRef.current = null;
			return false;
		},
		[
			nodes,
			metaById,
			path.data?.hasMore,
			jumpToNode,
			loadOlderPage,
			clearFloorParam,
		],
	);

	// 响应记忆出处直跳 `?floor=<n>`：等待路径与楼层编号加载就绪后自动定位并高亮，并清理查询参数避免重复跳转。
	useEffect(() => {
		if (rawFloorParam === null) {
			handledFloorParamRef.current = null;
			return;
		}
		if (focusFloor === null) {
			clearFloorParam();
			return;
		}
		if (path.loading || (floors.loading && floors.error === null)) return;
		const token = `${storyId}:${focusFloor}`;
		if (handledFloorParamRef.current === token) return;
		handledFloorParamRef.current = token;
		pinnedToBottomRef.current = false;
		cancelPendingAutoScroll();
		const started = jumpToFloorNo(focusFloor);
		if (!started) {
			clearFloorParam();
			toastRef.current(`未找到第 ${focusFloor} 楼`);
		}
	}, [
		storyId,
		rawFloorParam,
		focusFloor,
		path.loading,
		floors.loading,
		floors.error,
		jumpToFloorNo,
		clearFloorParam,
		cancelPendingAutoScroll,
	]);

	useEffect(() => {
		const targetNo = pendingFloorNoRef.current;
		if (targetNo === null) return;
		const resolved = resolveFloorNodeByNo(
			nodes,
			metaById,
			path.data?.hasMore === true,
			targetNo,
		);
		if (resolved.status === "found") {
			pendingFloorNoRef.current = null;
			jumpToNode(resolved.nodeId);
			return;
		}
		if (resolved.status === "not-found") {
			pendingFloorNoRef.current = null;
			clearFloorParam();
			toastRef.current(`未找到第 ${targetNo} 楼`);
			return;
		}
		void loadOlderPage({
			limit: PATH_MAX_LIMIT,
			preserveScroll: false,
		}).then((loaded) => {
			if (!loaded) {
				pendingFloorNoRef.current = null;
				clearFloorParam();
			}
		});
	}, [
		nodes,
		metaById,
		path.data?.hasMore,
		jumpToNode,
		loadOlderPage,
		clearFloorParam,
	]);

	const toggleFloorBookmark = useCallback(
		(nodeId: string, floorNo: number | null, raw: string) => {
			const res = toggleBookmark(storyId, { nodeId, floorNo, raw });
			setBookmarks(res.bookmarks);
			toast(res.added ? "已收藏至书签" : "已取消书签");
		},
		[storyId, toast],
	);

	const updateFloorBookmarkNote = useCallback(
		(nodeId: string, note: string) => {
			setBookmarks(updateBookmarkNote(storyId, nodeId, note));
		},
		[storyId],
	);

	const removeFloorBookmark = useCallback(
		(nodeId: string) => {
			setBookmarks(removeBookmark(storyId, nodeId));
			toast("已移除书签");
		},
		[storyId, toast],
	);

	const scrollToBottom = useCallback(() => {
		scrollTrackerRef.current?.pinToBottom();
		pinnedToBottomRef.current = true;
		setShowJumpBottom(false);
		const target = bottomRef.current ?? lastRef.current;
		target?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, []);

	const title = story.data?.title ?? "";
	const allowedSet = new Set(sandbox.data?.allowedDomains ?? []);
	const unallowedBlocked = blockedDomains.filter(
		(domain) => !allowedSet.has(domain),
	);

	return {
		story,
		title,
		channels: channels.data,
		needsModel,
		path,
		nodes,
		metaById,
		lastAssistant,
		lastId,
		parsed,
		sandbox,
		rendered,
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
		bookmarks,
		jumpedNodeId,
		jumpToFloorNo,
		toggleFloorBookmark,
		updateFloorBookmarkNote,
		removeFloorBookmark,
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
		unallowedBlocked,
		allowingDomain,
		streaming: turn.streaming,
		setStreaming: turn.setStreaming,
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
		organizing,
		imageHint,
		abort: turn.abort,
		lastRef,
		bottomRef,
		showJumpBottom,
		scrollToBottom,
		dockRef,
		sheetRef,
		cmpRef,
		loadOlder,
		reloadPath,
		refresh,
		casGuard,
		organizeImages,
		send: turn.send,
		submit: turn.submit,
		reroll: turn.reroll,
		retryNode: turn.retryNode,
		steer: turn.steer,
		sceneControl,
		branchHere,
		switchBranch,
		backgroundHealth,
		replayBusy,
		jumpToNode,
		replayBackground,
		createSwipeCandidate,
		editNodeCandidate,
		allowBlockedDomain,
		trustPublicSandboxAssets,
		trustingPublicAssets,
		headNodeId: path.data?.headNodeId ?? tree.data?.headNodeId ?? null,
		headRevision: path.data?.headRevision ?? tree.data?.headRevision ?? null,
		changeMode,
		advanceCanon,
		jumpCanon,
		openContextFull,
		compatNotice,
		dismissCompatNotice: () => setCompatNotice(null),
		toggleNotes,
		addBlockedDomain: (host: string) =>
			setBlockedDomains((previous) =>
				previous.includes(host) ? previous : [...previous, host],
			),
	};
}

export type PlaySession = ReturnType<typeof usePlaySession>;
