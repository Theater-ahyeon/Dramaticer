import type {
	StoryCheckpointView,
	StoryFloorsView,
	StoryPathNode,
} from "@dramaticer/protocol";
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import type { PlaySearchMode } from "./PlaySearchBar";
import { usePaletteCommands } from "./Shell";
import { useOverlayEscape } from "./overlay-stack";
import {
	type FloorBookmark,
	type NodeMarker,
	mergeNodeMarkers,
	migrateLegacyBookmarksToCheckpoints,
} from "./play-bookmarks";
import { DOCK_COLLAPSED_KEY, storedDockCollapsed } from "./play-sandbox-state";
import { errorText } from "./ui";

type CheckpointMap = Readonly<Record<string, StoryCheckpointView>>;

const DOCK_WIDTH_KEY = "dramaticer.dockWidth";
const DOCK_MIN_W = 300;
const DOCK_MAX_W = 680;
const DOCK_DEFAULT_W = 340;

function readDockWidth(): number {
	try {
		const raw = Number(localStorage.getItem(DOCK_WIDTH_KEY));
		if (Number.isFinite(raw) && raw >= DOCK_MIN_W && raw <= DOCK_MAX_W) {
			return Math.round(raw);
		}
	} catch {}
	return DOCK_DEFAULT_W;
}

/** 协调故事页的统一节点标记（含存量书签无损迁移）与 SideStage 折展/改宽/全屏状态。 */
export function usePlayMarkersAndDock(input: {
	readonly storyId: string;
	readonly active: boolean;
	readonly nodes: readonly StoryPathNode[];
	readonly metaById: ReadonlyMap<string, StoryFloorsView["floors"][number]>;
	readonly bookmarks: readonly FloorBookmark[];
	readonly removeFloorBookmark: (nodeId: string) => void;
	readonly onCloseTree: () => void;
	readonly onCloseMobileDock: () => void;
	readonly onOpenSearchPanel: (mode: PlaySearchMode) => void;
	readonly onToggleSearchPanel: () => void;
	readonly onToggleReadPrefs: () => void;
	readonly onToggleZen: () => void;
	readonly toast: (
		message: string,
		action?: { readonly label: string; readonly onClick: () => void },
	) => void;
}) {
	const {
		storyId,
		active,
		nodes,
		metaById,
		bookmarks,
		removeFloorBookmark,
		onCloseTree,
		onCloseMobileDock,
		onOpenSearchPanel,
		onToggleSearchPanel,
		onToggleReadPrefs,
		onToggleZen,
		toast,
	} = input;

	const [checkpoints, setCheckpoints] = useState<CheckpointMap>({});
	const [checkpointsError, setCheckpointsError] = useState<string | null>(null);
	const [checkpointsTick, setCheckpointsTick] = useState(0);
	const [desktopDockCollapsed, setDesktopDockCollapsed] =
		useState(storedDockCollapsed);
	const [dockPrefExplicit, setDockPrefExplicit] = useState(() => {
		try {
			return localStorage.getItem(DOCK_COLLAPSED_KEY) !== null;
		} catch {
			return false;
		}
	});
	const [dockExpanded, setDockExpanded] = useState(false);
	const [dockWidth, setDockWidth] = useState(readDockWidth);
	const [connectModelOpen, setConnectModelOpen] = useState(false);
	const [mobileSheetTall, setMobileSheetTall] = useState(false);
	const migratedStoryRef = useRef<string | null>(null);

	useOverlayEscape(
		"play-sidestage-expand",
		active && dockExpanded,
		() => setDockExpanded(false),
		"mode",
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时重置标记与全屏状态
	useEffect(() => {
		setCheckpoints({});
		setCheckpointsError(null);
		setDockExpanded(false);
		setConnectModelOpen(false);
		setMobileSheetTall(false);
		migratedStoryRef.current = null;
	}, [storyId]);

	// 监听外部互斥面板（如助手抽屉或原卡分屏）打开时收起冲突浮层。
	useEffect(() => {
		if (!active) return;
		const onExclusive = () => {
			setDockExpanded(false);
			onCloseTree();
			onCloseMobileDock();
		};
		window.addEventListener("dramaticer:sidestage-exclusive", onExclusive);
		return () =>
			window.removeEventListener("dramaticer:sidestage-exclusive", onExclusive);
	}, [active, onCloseTree, onCloseMobileDock]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: checkpointsTick 用于手动触发重新读取
	useEffect(() => {
		if (!storyId) return;
		let alive = true;
		api
			.getStoryCheckpoints(storyId)
			.then((res) => {
				if (!alive) return;
				setCheckpoints(res.checkpoints);
				setCheckpointsError(null);
				if (migratedStoryRef.current !== storyId) {
					migratedStoryRef.current = storyId;
					void migrateLegacyBookmarksToCheckpoints(
						storyId,
						res.checkpoints,
						async (nodeId, label) => {
							try {
								const saved = await api.upsertStoryCheckpoint(storyId, {
									nodeId,
									label,
								});
								if (alive) setCheckpoints(saved.checkpoints);
								return true;
							} catch {
								return false;
							}
						},
					).then((result) => {
						if (alive && result.migrated > 0) {
							for (const b of bookmarks) {
								if (!result.remaining.some((r) => r.nodeId === b.nodeId)) {
									removeFloorBookmark(b.nodeId);
								}
							}
						}
					});
				}
			})
			.catch(() => {
				if (alive) {
					setCheckpointsError("节点标记读取失败，分支树里的标记可能不全。");
				}
			});
		return () => {
			alive = false;
		};
	}, [storyId, checkpointsTick, bookmarks, removeFloorBookmark]);

	const runCheckpointOp = useCallback(
		async <T extends { readonly checkpoints: CheckpointMap }>(
			work: () => Promise<T>,
			message: (res: T) => string,
		): Promise<boolean> => {
			try {
				const res = await work();
				setCheckpoints(res.checkpoints);
				toast(message(res));
				return true;
			} catch (error) {
				toast(errorText(error));
				return false;
			}
		},
		[toast],
	);

	const handleUpsertCheckpoint = useCallback(
		(nodeId: string, label: string) =>
			runCheckpointOp(
				() => api.upsertStoryCheckpoint(storyId, { nodeId, label }),
				(res) => `已保存节点标记「${res.checkpoint.label}」`,
			),
		[storyId, runCheckpointOp],
	);

	const handleDeleteCheckpoint = useCallback(
		async (nodeId: string): Promise<boolean> => {
			const prev = checkpoints[nodeId];
			// 乐观更新：先立即从视图移除，失败则回滚；成功后在 toast 中提供「撤销」。
			if (prev !== undefined) {
				setCheckpoints((cur) => {
					const { [nodeId]: _removed, ...rest } = cur;
					return rest;
				});
			}
			try {
				const res = await api.deleteStoryCheckpoint(storyId, nodeId);
				setCheckpoints(res.checkpoints);
				removeFloorBookmark(nodeId);
				toast(
					prev ? `已移除节点标记「${prev.label}」` : "已移除节点标记",
					prev
						? {
								label: "撤销",
								onClick: () => {
									void handleUpsertCheckpoint(nodeId, prev.label);
								},
							}
						: undefined,
				);
				return true;
			} catch (error) {
				if (prev !== undefined) {
					setCheckpoints((cur) => ({ ...cur, [nodeId]: prev }));
				}
				toast(errorText(error));
				return false;
			}
		},
		[storyId, checkpoints, removeFloorBookmark, toast, handleUpsertCheckpoint],
	);

	const markers = useMemo<readonly NodeMarker[]>(
		() => mergeNodeMarkers({ bookmarks, checkpoints, nodes, metaById }),
		[bookmarks, checkpoints, nodes, metaById],
	);

	const toggleDesktopDock = useCallback((currentCollapsed?: boolean) => {
		setDockExpanded(false);
		setDockPrefExplicit(true);
		setDesktopDockCollapsed((prev) => {
			const base =
				typeof currentCollapsed === "boolean" ? currentCollapsed : prev;
			const next = !base;
			try {
				localStorage.setItem(DOCK_COLLAPSED_KEY, next ? "1" : "0");
			} catch {}
			return next;
		});
	}, []);

	const startDockResize = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			if (event.button !== 0 || dockExpanded) return;
			event.preventDefault();
			const startX = event.clientX;
			const startW = dockWidth;
			let latest = startW;
			const onMove = (ev: PointerEvent) => {
				latest = Math.min(
					DOCK_MAX_W,
					Math.max(DOCK_MIN_W, Math.round(startW + (startX - ev.clientX))),
				);
				setDockWidth(latest);
			};
			const onUp = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				try {
					localStorage.setItem(DOCK_WIDTH_KEY, String(latest));
				} catch {}
			};
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
		},
		[dockExpanded, dockWidth],
	);

	useEffect(() => {
		if (!active) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			const key = event.key.toLowerCase();
			if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === "f") {
				event.preventDefault();
				onToggleSearchPanel();
			} else if (
				event.altKey &&
				!event.ctrlKey &&
				!event.metaKey &&
				key === "b"
			) {
				event.preventDefault();
				toggleDesktopDock();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [active, onToggleSearchPanel, toggleDesktopDock]);

	usePaletteCommands(
		useCallback(
			() =>
				active
					? [
							{
								label: "搜索本故事楼层 / 跳楼",
								run: () => onOpenSearchPanel("search"),
							},
							{
								label:
									markers.length > 0
										? `查看节点标记（${markers.length}）`
										: "查看节点标记",
								run: () => onOpenSearchPanel("bookmarks"),
							},
							{
								label: "查看章节与场次目录",
								run: () => onOpenSearchPanel("toc"),
							},
							{
								label: "阅读排版设置（字号 / 行距 / 栏宽 / 字体）",
								run: onToggleReadPrefs,
							},
							{
								label: desktopDockCollapsed ? "展开右栏" : "收起右栏",
								run: toggleDesktopDock,
							},
							{ label: "切换沉浸阅读", run: onToggleZen },
						]
					: [],
			[
				active,
				onOpenSearchPanel,
				markers.length,
				onToggleReadPrefs,
				desktopDockCollapsed,
				toggleDesktopDock,
				onToggleZen,
			],
		),
	);

	return {
		checkpoints,
		checkpointsError,
		retryCheckpoints: () => setCheckpointsTick((n) => n + 1),
		markers,
		handleUpsertCheckpoint,
		handleDeleteCheckpoint,
		desktopDockCollapsed,
		dockPrefExplicit,
		toggleDesktopDock,
		dockExpanded,
		setDockExpanded,
		dockWidth,
		startDockResize,
		connectModelOpen,
		setConnectModelOpen,
		mobileSheetTall,
		setMobileSheetTall,
	};
}
