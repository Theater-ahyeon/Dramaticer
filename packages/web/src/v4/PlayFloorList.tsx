import type { RerollReason } from "@dramaticer/core";
import type {
	ApiOkResult,
	DisplayedContent,
	ForkStoryResponse,
	ImageWorkflowsView,
	NodeImageRecord,
	StoryCheckpointView,
	StoryEntitiesView,
	TurnTrace,
} from "@dramaticer/protocol";

type Entity = StoryEntitiesView["entities"][number];
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api, isCasConflictApiError } from "../api";
import {
	CardFrontendBanner,
	SandboxBlockedDomainsNotice,
	partitionPublicAssetSuggestions,
} from "../sandbox/CardFrontendBanner";
import {
	CardBootStubFloorCard,
	SandboxInlineFloorSlot,
} from "../sandbox/StorySandboxChrome";
import { extractBlockedDomainHost } from "../sandbox/sandbox-diagnostics";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import {
	isCardBootStubFloor,
	isRawCardFrontendMarkup,
} from "../sandbox/story-sandbox-sync";
import {
	EntityQuickCard,
	type EntityQuickCardTarget,
	clearEntityQuickCardCache,
} from "./EntityQuickCard";
import {
	type CheckpointDraftState,
	type FixDraftState,
	FloorActionDialogs,
	type ForkDraftState,
} from "./FloorActionDialogs";
import {
	type AssistantFloorRowProps,
	type FloorMeta,
	type FloorRowActions,
	MemoAssistantFloorRow,
	MemoUserFloorRow,
	type PathNode,
	type UserFloorRowProps,
} from "./FloorRow";
import { Opening } from "./Opening";
import { ParagraphQuickMenu, SwipeGestureHintPill } from "./ParagraphQuickMenu";
import {
	getStoryReinjectCount,
	onStoryReinjectCountChange,
} from "./PlayComposerMentions";
import {
	type NodeCorrectMode,
	type ProseSelectionTarget,
	type SelectionFactLockInput,
	SelectionRewritePopover,
	applyRawRangeEdit,
	extractProseSelection,
	extractSelectionImageScene,
	pickSelectionImageCharacters,
	resolveSelectionFromRawOffsets,
	resolveUniqueSelectionRange,
} from "./SelectionRewritePopover";
import { StreamingFloorSection } from "./StreamingFloorSection";
import { TtsMiniBar } from "./TtsMiniBar";
import {
	onWorldPulseEnabledChange,
	setWorldPulseEnabled,
	storedWorldPulseEnabled,
} from "./WorldPulseStrip";
import { collectSiblingIds } from "./branch-tree";
import { compileEntityMatcher } from "./entity-matcher";
import { useOverlayEscape } from "./overlay-stack";
import { PAGE } from "./play-session-types";
import { PUSH_TURN_TEXT } from "./push";
import {
	onProseEntityLinksChange,
	setProseEntityLinks,
	storedProseEntityLinks,
} from "./stage";
import { TLink, errorText, sp, useToast } from "./ui";
import { type FloorTtsStore, useFloorTts } from "./useFloorTts";
import { ModalTrapSlot } from "./useModalFocusTrap";
import type { PlaySession } from "./usePlaySession";
import {
	type ParagraphMenuTarget,
	usePlayTouchGestures,
} from "./usePlayTouchGestures";

export {
	MemoAssistantFloorRow,
	MemoUserFloorRow,
	type AssistantFloorRowProps,
	type FixDraftState,
	type FloorMeta,
	type FloorRowActions,
	type PathNode,
	type UserFloorRowProps,
};

/** 超过该楼层数时默认窗口化，仅挂载末尾最近楼层，顶部按需展开。 */
export const FLOOR_WINDOW_THRESHOLD = 35;
export const FLOOR_WINDOW_DEFAULT = 30;
export const FLOOR_WINDOW_STEP = 30;
/** 离屏窗口硬上限：任何跳楼/加载后实际挂载的楼层 DOM 节点不超过 80 个。 */
export const FLOOR_WINDOW_MAX_DOM = 80;
/** 末尾视口内楼层不加 content-visibility: auto，避免首屏延迟评估。 */
const TAIL_EAGER_COUNT = 4;
const TERMINAL_PUNCT_RE = /[。！？….”’」）\].!?'"`~—]$/;

const EMPTY_BLOCKS: readonly DisplayedContent[] = [];
const EMPTY_WORKFLOWS: ImageWorkflowsView["workflows"] = [];
const EMPTY_DOMAINS: readonly string[] = [];
const EMPTY_ENTITIES: readonly Entity[] = [];
const STORY_ENTITIES_CACHE = new Map<string, readonly Entity[]>();
const TRACE_INCOMPLETE_CACHE = new Map<string, boolean>();

function isTurnTraceIncomplete(trace: TurnTrace): boolean {
	return (
		trace.llm.finishReason === "length" ||
		trace.llm.stopReason === "length" ||
		trace.llm.stopReason === "aborted" ||
		trace.llm.truncations.length > 0 ||
		trace.run?.status === "interrupted" ||
		trace.run?.status === "aborted" ||
		trace.deep?.stopReason === "aborted" ||
		trace.deep?.stopReason === "timeout"
	);
}

function isNodeDirectlyIncomplete(node: PathNode | undefined): boolean {
	if (node === undefined) return false;
	const extra = node as PathNode & {
		readonly finishReason?: string | null;
		readonly interrupted?: boolean;
		readonly incomplete?: boolean;
	};
	return (
		extra.finishReason === "length" ||
		extra.interrupted === true ||
		extra.incomplete === true
	);
}

/** 计算当前窗口化应挂载的楼层切片。 */
export function computeVisibleFloorWindow<T>(
	nodes: readonly T[],
	visibleCount: number,
): { readonly hiddenCount: number; readonly visibleNodes: readonly T[] } {
	if (nodes.length <= FLOOR_WINDOW_THRESHOLD || visibleCount >= nodes.length) {
		return { hiddenCount: 0, visibleNodes: nodes };
	}
	const keep = Math.max(FLOOR_WINDOW_DEFAULT, visibleCount);
	if (keep >= nodes.length) {
		return { hiddenCount: 0, visibleNodes: nodes };
	}
	const hiddenCount = nodes.length - keep;
	return { hiddenCount, visibleNodes: nodes.slice(hiddenCount) };
}

/** 超过 80 楼时启用有界滑动 DOM 窗口，保持视口或跳转楼层附近 <= maxDom 个节点。 */
export function computeBoundedFloorWindow<T>(
	nodes: readonly T[],
	visibleCount: number,
	anchorIndex: number | null = null,
	maxDom = FLOOR_WINDOW_MAX_DOM,
): {
	readonly hiddenCount: number;
	readonly hiddenAfterCount: number;
	readonly visibleNodes: readonly T[];
	readonly startIndex: number;
	readonly endIndex: number;
} {
	if (
		nodes.length <= FLOOR_WINDOW_THRESHOLD ||
		(visibleCount >= nodes.length && nodes.length <= maxDom)
	) {
		return {
			hiddenCount: 0,
			hiddenAfterCount: 0,
			visibleNodes: nodes,
			startIndex: 0,
			endIndex: nodes.length,
		};
	}
	const keep = Math.min(
		Math.max(FLOOR_WINDOW_DEFAULT, visibleCount),
		maxDom,
		nodes.length,
	);
	if (anchorIndex !== null) {
		const half = Math.floor(keep / 2);
		const startIndex = Math.max(
			0,
			Math.min(nodes.length - keep, anchorIndex - half),
		);
		const endIndex = Math.min(nodes.length, startIndex + keep);
		return {
			hiddenCount: startIndex,
			hiddenAfterCount: nodes.length - endIndex,
			visibleNodes: nodes.slice(startIndex, endIndex),
			startIndex,
			endIndex,
		};
	}
	const endIndex = nodes.length;
	const startIndex = Math.max(0, endIndex - keep);
	return {
		hiddenCount: startIndex,
		hiddenAfterCount: 0,
		visibleNodes: nodes.slice(startIndex, endIndex),
		startIndex,
		endIndex,
	};
}

export function PlayFloorList({
	storyId,
	session,
	active = true,
	floorTts,
	onOpenSessionZero,
	onSkipSessionZero,
	showSessionZeroSkip = false,
	onOpenBookmarks,
	onQuickConnectModel,
	checkpoints,
	onUpsertCheckpoint,
	onDeleteCheckpoint,
	onForkStory,
	onOpenStory,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
	readonly active?: boolean;
	readonly floorTts?: FloorTtsStore;
	readonly onOpenSessionZero?: () => void;
	readonly onSkipSessionZero?: () => void;
	readonly showSessionZeroSkip?: boolean;
	readonly onOpenBookmarks?: () => void;
	readonly onQuickConnectModel?: () => void;
	readonly checkpoints?: Readonly<Record<string, StoryCheckpointView>>;
	readonly onUpsertCheckpoint?: (
		nodeId: string,
		label: string,
	) => Promise<boolean>;
	readonly onDeleteCheckpoint?: (nodeId: string) => Promise<boolean>;
	readonly onForkStory?: (
		nodeId: string,
		title?: string,
	) => Promise<ForkStoryResponse | null>;
	readonly onOpenStory?: (storyId: string) => void;
}) {
	const toast = useToast();
	const sandboxHost = useStorySandboxHost();
	const [sandboxDismissed, setSandboxDismissed] = useState(false);
	const [localCheckpoints, setLocalCheckpoints] = useState<
		Readonly<Record<string, StoryCheckpointView>>
	>({});
	const effectiveCheckpoints = checkpoints ?? localCheckpoints;
	const [checkpointDraft, setCheckpointDraft] =
		useState<CheckpointDraftState | null>(null);
	const [forkDraft, setForkDraft] = useState<ForkDraftState | null>(null);
	const [fix, setFix] = useState<FixDraftState | null>(null);
	const [selectionPop, setSelectionPop] = useState<ProseSelectionTarget | null>(
		null,
	);
	const [selectionInitMode, setSelectionInitMode] = useState<
		NodeCorrectMode | undefined
	>(undefined);
	const [paraMenu, setParaMenu] = useState<ParagraphMenuTarget | null>(null);
	const [illustratingSelection, setIllustratingSelection] = useState(false);
	const [fixText, setFixText] = useState("");
	const [fixBusy, setFixBusy] = useState(false);
	const [undoFor, setUndoFor] = useState<string | null>(null);
	const [revealedHidden, setRevealedHidden] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [rawViewNodeIds, setRawViewNodeIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [moreActsNodeId, setMoreActsNodeId] = useState<string | null>(null);
	const [touchedNodeId, setTouchedNodeId] = useState<string | null>(null);
	const [visibleWindowCount, setVisibleWindowCount] =
		useState(FLOOR_WINDOW_DEFAULT);
	const [windowAnchorIndex, setWindowAnchorIndex] = useState<number | null>(
		null,
	);
	const [proseEntityLinksOn, setProseEntityLinksOn] = useState(
		storedProseEntityLinks,
	);
	const [worldPulseOn, setWorldPulseOn] = useState(storedWorldPulseEnabled);
	const [entities, setEntities] = useState<readonly Entity[]>(EMPTY_ENTITIES);
	const [entityRefreshTick, setEntityRefreshTick] = useState(0);
	const [quickCardTarget, setQuickCardTarget] =
		useState<EntityQuickCardTarget | null>(null);
	const [traceIncompleteNodeId, setTraceIncompleteNodeId] = useState<
		string | null
	>(null);
	const [continuingNodeId, setContinuingNodeId] = useState<string | null>(null);
	const expandScrollHeightRef = useRef<number | null>(null);
	const pendingRevealNodeIdRef = useRef<string | null>(null);
	const blockedKey = session.unallowedBlocked.join(",");
	// 新增未放行域名时自动重新展示拦截提示条，避免「忽略」后永久静默。
	useEffect(() => {
		if (blockedKey !== "") setSandboxDismissed(false);
	}, [blockedKey]);
	const capturedSelRef = useRef<{
		readonly nodeId: string;
		readonly quote: string;
		readonly range?: { readonly start: number; readonly end: number };
	} | null>(null);
	const fallbackTts = useFloorTts({
		storyId,
		ttsActive: floorTts === undefined && session.ttsActive,
		ttsSettings: session.ttsSettings,
		nodes: session.nodes,
		parsed: session.parsed,
		metaById: session.metaById,
		onError: toast,
	});
	const effectiveTts = floorTts ?? fallbackTts;
	const lastAssistantSiblings = useMemo(() => {
		if (session.lastId === null) return [] as readonly string[];
		return collectSiblingIds(session.tree.data, session.lastId);
	}, [session.lastId, session.tree.data]);

	const openParagraphRewrite = useCallback(
		(target: ParagraphMenuTarget, mode: NodeCorrectMode) => {
			setParaMenu(null);
			const node = session.nodes.find((n) => n.id === target.nodeId);
			if (node === undefined) return;
			const resolved = resolveSelectionFromRawOffsets(
				node.raw,
				target.rawStart,
				target.rawEnd,
			);
			const quote = resolved?.quote ?? target.excerpt;
			const range = resolved?.range ?? {
				start: target.rawStart,
				end: target.rawEnd,
			};
			setSelectionInitMode(mode);
			setSelectionPop({
				nodeId: target.nodeId,
				quote,
				range,
				top: target.rect.top,
				bottom: target.rect.bottom,
				left: target.rect.left,
			});
		},
		[session.nodes],
	);

	const { swipeHint } = usePlayTouchGestures({
		active,
		sheetRef: session.sheetRef,
		lastAssistantId: session.lastId,
		siblingIds: lastAssistantSiblings,
		busy: session.busy,
		dockOpen: session.dockOpen,
		onSwitchBranch: (id) => void session.switchBranch(id),
		onReroll: () => session.reroll(null, ""),
		onOpenDock: () => {
			session.setTreeOpen(false);
			session.setDockOpen(true);
		},
		onOpenParagraphMenu: (target) => {
			setSelectionPop(null);
			setParaMenu(target);
		},
	});
	const [reinjectCount, setReinjectCount] = useState<number>(() =>
		getStoryReinjectCount(storyId),
	);
	useEffect(() => {
		setReinjectCount(getStoryReinjectCount(storyId));
		return onStoryReinjectCountChange(storyId, setReinjectCount);
	}, [storyId]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部沙箱与窗口状态
	useEffect(() => {
		setSandboxDismissed(false);
		setFix(null);
		setSelectionPop(null);
		setSelectionInitMode(undefined);
		setParaMenu(null);
		setIllustratingSelection(false);
		setUndoFor(null);
		setRevealedHidden(new Set());
		setRawViewNodeIds(new Set());
		setMoreActsNodeId(null);
		setTouchedNodeId(null);
		setCheckpointDraft(null);
		setForkDraft(null);
		setLocalCheckpoints({});
		setVisibleWindowCount(FLOOR_WINDOW_DEFAULT);
		setQuickCardTarget(null);
		setTraceIncompleteNodeId(null);
		setContinuingNodeId(null);
	}, [storyId]);

	useEffect(() => {
		if (!active) {
			setSelectionPop(null);
			setMoreActsNodeId(null);
			setTouchedNodeId(null);
			setQuickCardTarget(null);
		}
	}, [active]);

	useEffect(() => {
		if (!active || selectionPop === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(".sel-rewrite-pop") !== null
			) {
				return;
			}
			setSelectionPop(null);
		};
		const onScroll = (event: Event) => {
			if (
				event.target instanceof Element &&
				event.target.closest(".sel-rewrite-pop") !== null
			) {
				return;
			}
			setSelectionPop(null);
		};
		const onResize = () => setSelectionPop(null);
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("scroll", onScroll, {
			passive: true,
			capture: true,
		});
		window.addEventListener("resize", onResize, { passive: true });
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", onResize);
		};
	}, [active, selectionPop]);

	useOverlayEscape(
		"play-floor-more-menu",
		active && moreActsNodeId !== null,
		() => setMoreActsNodeId(null),
		"popover",
	);

	useEffect(() => {
		if (!active || moreActsNodeId === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(".flr-acts, .said-acts") !== null
			) {
				return;
			}
			setMoreActsNodeId(null);
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [active, moreActsNodeId]);

	useOverlayEscape(
		"play-floor-fix-why",
		active && (fix !== null || session.whyOpen),
		() => {
			if (fix !== null && !fixBusy) {
				setFix(null);
			} else if (session.whyOpen) {
				session.setWhyOpen(false);
			}
		},
		"popover",
	);

	useEffect(() => {
		if (!active || touchedNodeId === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(`[data-touched="true"]`) !== null
			) {
				return;
			}
			setTouchedNodeId(null);
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [active, touchedNodeId]);

	const {
		path,
		nodes,
		metaById,
		lastId,
		parsed,
		sandbox,
		rendered,
		imageWorkflows,
		statusOn,
		tree,
		streaming,
		setStreaming,
		busy,
		dockTick,
		openNotes,
		organizing,
		imageHint,
		lastRef,
		whyOpen,
		unallowedBlocked,
		allowingDomain,
	} = session;

	const {
		hiddenCount,
		hiddenAfterCount,
		visibleNodes,
		startIndex: windowStartIndex,
		endIndex: windowEndIndex,
	} = useMemo(
		() =>
			computeBoundedFloorWindow(nodes, visibleWindowCount, windowAnchorIndex),
		[nodes, visibleWindowCount, windowAnchorIndex],
	);

	// 当 loadOlder（不论由顶部按钮还是检索条触发）向前拼接更早楼层时，同步滑动或扩展有界窗口。
	const prevNodeWindowRef = useRef<{
		readonly storyId: string;
		readonly firstId: string | null;
		readonly count: number;
	}>({ storyId, firstId: nodes[0]?.id ?? null, count: nodes.length });
	useEffect(() => {
		const prev = prevNodeWindowRef.current;
		const firstId = nodes[0]?.id ?? null;
		prevNodeWindowRef.current = { storyId, firstId, count: nodes.length };
		if (prev.storyId !== storyId) {
			setVisibleWindowCount(FLOOR_WINDOW_DEFAULT);
			setWindowAnchorIndex(null);
			return;
		}
		const added = nodes.length - prev.count;
		if (added > 0 && prev.firstId !== null && firstId !== prev.firstId) {
			if (nodes.length <= FLOOR_WINDOW_MAX_DOM) {
				setVisibleWindowCount((count) =>
					count >= nodes.length ? count : Math.max(count + added, nodes.length),
				);
			} else {
				const cap = Math.min(
					FLOOR_WINDOW_MAX_DOM,
					Math.max(FLOOR_WINDOW_DEFAULT + FLOOR_WINDOW_STEP, added + 10),
				);
				setVisibleWindowCount(cap);
				setWindowAnchorIndex(Math.max(0, added - Math.floor(cap / 3)));
			}
		}
	}, [storyId, nodes]);

	// 搜楼/书签/外链跳到窗口外楼层时，将 <=80 节点窗口以目标楼层为中心并滚入视口。
	useEffect(() => {
		if (hiddenCount <= 0 && hiddenAfterCount <= 0) return;
		const urlNodeId =
			typeof window === "undefined"
				? null
				: new URLSearchParams(window.location.search).get("node");
		const targetId = session.jumpedNodeId ?? urlNodeId;
		if (targetId === null || targetId === "") return;
		const idx = nodes.findIndex((item) => item.id === targetId);
		if (idx < 0) return;
		if (idx < windowStartIndex || idx >= windowEndIndex) {
			pendingRevealNodeIdRef.current = targetId;
			if (nodes.length <= FLOOR_WINDOW_MAX_DOM) {
				setVisibleWindowCount(nodes.length - idx + 2);
				setWindowAnchorIndex(null);
			} else {
				setVisibleWindowCount((count) =>
					Math.min(FLOOR_WINDOW_MAX_DOM, Math.max(count, FLOOR_WINDOW_DEFAULT)),
				);
				setWindowAnchorIndex(idx);
			}
		}
	}, [
		hiddenCount,
		hiddenAfterCount,
		windowStartIndex,
		windowEndIndex,
		nodes,
		session.jumpedNodeId,
	]);

	// 展开窗口后保持滚动锚点，若由跳转触发则滚到目标楼层。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在窗口展开后校正滚动位置
	useLayoutEffect(() => {
		const targetId = pendingRevealNodeIdRef.current;
		if (targetId !== null) {
			pendingRevealNodeIdRef.current = null;
			document
				.getElementById(`floor-${targetId}`)
				?.scrollIntoView({ block: "center" });
			return;
		}
		const prevHeight = expandScrollHeightRef.current;
		if (prevHeight === null) return;
		expandScrollHeightRef.current = null;
		const delta = document.documentElement.scrollHeight - prevHeight;
		if (delta > 0) window.scrollBy(0, delta);
	}, [visibleWindowCount, windowAnchorIndex]);

	const siblingIdsByParent = useMemo(() => {
		const map = new Map<string | null, readonly string[]>();
		for (const node of nodes) {
			if (!map.has(node.parentId)) {
				map.set(node.parentId, collectSiblingIds(tree.data, node.parentId));
			}
		}
		return map;
	}, [nodes, tree.data]);

	const bookmarkIdSet = useMemo(
		() => new Set(session.bookmarks.map((item) => item.nodeId)),
		[session.bookmarks],
	);

	const workflows = useMemo(
		() => imageWorkflows.data?.workflows ?? EMPTY_WORKFLOWS,
		[imageWorkflows.data],
	);

	// 懒加载并按 storyId + headNodeId 缓存实体摘要（空故事或关闭实体速览时不触发请求）。
	const entityCacheKey = `${storyId}:${session.headNodeId ?? ""}`;
	useEffect(() => {
		if (
			!active ||
			storyId === "" ||
			session.story.error !== null ||
			nodes.length === 0 ||
			!proseEntityLinksOn
		) {
			if (nodes.length === 0 || !proseEntityLinksOn)
				setEntities(EMPTY_ENTITIES);
			return;
		}
		if (entityRefreshTick === 0) {
			const cached = STORY_ENTITIES_CACHE.get(entityCacheKey);
			if (cached !== undefined) {
				setEntities(cached);
				return;
			}
		}
		let cancelled = false;
		api
			.getEntities(storyId)
			.then((res) => {
				if (cancelled) return;
				if (STORY_ENTITIES_CACHE.size >= 30) {
					const oldest = STORY_ENTITIES_CACHE.keys().next().value;
					if (oldest !== undefined) STORY_ENTITIES_CACHE.delete(oldest);
				}
				STORY_ENTITIES_CACHE.set(entityCacheKey, res.entities);
				setEntities(res.entities);
			})
			.catch(() => {
				if (!cancelled) setEntities(EMPTY_ENTITIES);
			});
		return () => {
			cancelled = true;
		};
	}, [
		active,
		storyId,
		session.story.error,
		nodes.length,
		proseEntityLinksOn,
		entityCacheKey,
		entityRefreshTick,
	]);

	// 检查末楼助手回复是否因长度截断或运行中断而未写完（末尾已有完整句末标点时跳过 /trace 请求）。
	const tailMetaCost =
		lastId === null ? null : (metaById.get(lastId)?.cost ?? null);
	useEffect(() => {
		if (!active || lastId === null || busy) {
			setTraceIncompleteNodeId(null);
			return;
		}
		const tailAssistant = session.lastAssistant;
		if (
			tailAssistant?.id === lastId &&
			isNodeDirectlyIncomplete(tailAssistant)
		) {
			setTraceIncompleteNodeId(lastId);
			return;
		}
		if (
			tailMetaCost === null ||
			(tailAssistant?.id === lastId &&
				TERMINAL_PUNCT_RE.test(tailAssistant.raw.trimEnd()))
		) {
			setTraceIncompleteNodeId(null);
			return;
		}
		const cached = TRACE_INCOMPLETE_CACHE.get(lastId);
		if (cached !== undefined) {
			setTraceIncompleteNodeId(cached ? lastId : null);
			return;
		}
		let cancelled = false;
		api
			.getTrace(lastId)
			.then((trace) => {
				if (cancelled) return;
				const incomplete = isTurnTraceIncomplete(trace);
				if (TRACE_INCOMPLETE_CACHE.size >= 60) {
					const oldest = TRACE_INCOMPLETE_CACHE.keys().next().value;
					if (oldest !== undefined) TRACE_INCOMPLETE_CACHE.delete(oldest);
				}
				TRACE_INCOMPLETE_CACHE.set(lastId, incomplete);
				setTraceIncompleteNodeId(incomplete ? lastId : null);
			})
			.catch(() => {
				if (!cancelled) setTraceIncompleteNodeId(null);
			});
		return () => {
			cancelled = true;
		};
	}, [active, lastId, busy, session.lastAssistant, tailMetaCost]);

	const toggleProseEntityLinks = useCallback(() => {
		const next = setProseEntityLinks(!proseEntityLinksOn);
		setProseEntityLinksOn(next);
		if (!next) setQuickCardTarget(null);
	}, [proseEntityLinksOn]);

	useEffect(
		() =>
			onProseEntityLinksChange((next) => {
				setProseEntityLinksOn(next);
				if (!next) setQuickCardTarget(null);
			}),
		[],
	);

	useEffect(() => onWorldPulseEnabledChange(setWorldPulseOn), []);

	const disableWorldPulse = useCallback(() => {
		setWorldPulseOn(setWorldPulseEnabled(false));
		toast("已隐藏世界脉搏（可在「阅读排版」随时重新开启）");
	}, [toast]);

	const entityMatcher = useMemo(
		() =>
			proseEntityLinksOn && entities.length > 0
				? compileEntityMatcher(entities)
				: null,
		[proseEntityLinksOn, entities],
	);

	const openEntityQuickCard = useCallback(
		(entityId: string, anchorEl: HTMLElement) => {
			const matched = entities.find((item) => item.id === entityId);
			if (matched === undefined) return;
			const rect = anchorEl.getBoundingClientRect();
			setSelectionPop(null);
			setQuickCardTarget({
				entity: matched,
				anchorRect: {
					top: Math.round(rect.top),
					bottom: Math.round(rect.bottom),
					left: Math.round(rect.left),
					width: Math.round(rect.width),
				},
			});
		},
		[entities],
	);

	const continueTruncatedFloor = async (nodeId: string) => {
		if (continuingNodeId !== null || session.busy) return;
		const node = nodes.find((item) => item.id === nodeId);
		if (node === undefined) return;
		setContinuingNodeId(nodeId);
		try {
			const trimmedEnd = node.raw.trimEnd().length;
			const spanStart = Math.max(0, trimmedEnd - 48);
			const resolved =
				trimmedEnd >= 2
					? resolveSelectionFromRawOffsets(node.raw, spanStart, trimmedEnd)
					: null;
			if (resolved !== null && resolved.truncateDisabledReason === undefined) {
				await api.correctNode(node.id, {
					quote: resolved.quote,
					range: resolved.range,
					mode: "truncate_continue",
					instruction:
						"上一轮回复在结尾处被截断或中断，请紧接此处继续写完本楼，不要重复已有前文。",
					persistWill: false,
					...session.casGuard(),
				});
				toast("已接续写完本楼");
				session.ensureTree();
				session.refresh();
			} else {
				session.send("请紧接上一楼末尾继续写完，不要重复已写过的内容。", null);
			}
		} catch (error) {
			if (isCasConflictApiError(error)) {
				toast("分支版本已变化，已自动刷新最新分支");
				session.refresh();
			} else {
				toast(errorText(error));
			}
		} finally {
			setContinuingNodeId(null);
		}
	};

	const handleSelectionFactLock = async (
		target: ProseSelectionTarget,
		input: SelectionFactLockInput,
	): Promise<boolean> => {
		try {
			const ns = input.entityKind === "item" ? "item" : "character";
			await api.call<ApiOkResult>("POST", sp(storyId, "/memory/state"), {
				path: [ns, input.entityName, input.field],
				value: input.value,
			});
			clearEntityQuickCardCache(storyId);
			setEntityRefreshTick((v) => v + 1);
			if (input.alsoRewrite && target.replaceDisabledReason === undefined) {
				await api.correctNode(target.nodeId, {
					quote: target.quote,
					...(target.range === undefined ? {} : { range: target.range }),
					mode: "replace",
					instruction: `纠正事实并锁定：${input.entityName} 的 ${input.field} 应为「${input.value}」，请据此改写该句。`,
					persistWill: false,
					...session.casGuard(),
				});
				toast("已锁定事实并改写选中正文");
			} else {
				toast(`已锁定事实「${input.entityName} · ${input.value}」`);
			}
			setSelectionPop(null);
			window.getSelection()?.removeAllRanges();
			session.ensureTree();
			session.refresh();
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		}
	};

	const handleSelectionMarkInfoLeak = async (
		target: ProseSelectionTarget,
		detectedActors: readonly string[],
	): Promise<boolean> => {
		const actorLabel = detectedActors[0] ?? "角色";
		const shortQuote = target.quote.trim().slice(0, 48);
		const mistakenBeliefs: Record<string, string> = {};
		for (const actor of detectedActors) {
			mistakenBeliefs[actor] = "此时尚未得知该信息";
		}
		try {
			await Promise.all([
				api.call<ApiOkResult>("POST", sp(storyId, "/memory/edit"), {
					kind: "secret",
					target: `info-leak-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
					value: {
						text: `禁止信息差穿帮：${shortQuote}`,
						knowers: [],
						mistakenBeliefs,
						unlockWhen: null,
					},
					locked: true,
				}),
				api.call<ApiOkResult>("POST", sp(storyId, "/memory/prefs"), {
					text: `严守信息差：${actorLabel}此时尚未得知「${shortQuote}」，禁止提前知晓或引用`,
				}),
			]);
			clearEntityQuickCardCache(storyId);
			setSelectionPop(null);
			window.getSelection()?.removeAllRanges();
			session.ensureTree();
			session.refresh();
			if (target.replaceDisabledReason === undefined) {
				toast("已锁定信息差边界并写入偏好守则", {
					label: "按穿帮改写此句",
					onClick: () => {
						void api
							.correctNode(target.nodeId, {
								quote: target.quote,
								...(target.range === undefined ? {} : { range: target.range }),
								mode: "replace",
								instruction: `修正信息差穿帮：${actorLabel}此时尚未得知此信息，请改写为符合当前认知边界的反应。`,
								persistWill: false,
								...session.casGuard(),
							})
							.then(() => {
								toast("已按认知边界改写");
								session.refresh();
							})
							.catch((err: unknown) => toast(errorText(err)));
					},
				});
			} else if (target.nodeId === lastId) {
				toast("已锁定信息差边界并写入偏好守则", {
					label: "按穿帮重写本楼",
					onClick: () =>
						session.reroll(
							"off-character",
							`修正信息差穿帮：${actorLabel}此时不知晓「${shortQuote}」`,
						),
				});
			} else {
				toast("已锁定信息差边界并写入偏好守则");
			}
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		}
	};

	const copyFloorText = async (raw: string) => {
		try {
			await navigator.clipboard.writeText(raw);
			toast("已复制本楼正文");
		} catch {
			toast("浏览器不允许自动复制，请手动选中文本复制");
		}
	};

	const captureSelectionBeforeClick = (nodeId: string, nodeRaw: string) => {
		const proseEl = document.querySelector(
			`#floor-${CSS.escape(nodeId)} .prose`,
		);
		if (!(proseEl instanceof HTMLElement)) {
			capturedSelRef.current = null;
			return;
		}
		const extracted = extractProseSelection(
			proseEl,
			nodeRaw,
			window.getSelection(),
		);
		if (extracted !== null && !("error" in extracted)) {
			capturedSelRef.current = {
				nodeId,
				quote: extracted.quote,
				...(extracted.range === undefined ? {} : { range: extracted.range }),
			};
		} else {
			capturedSelRef.current = null;
		}
	};

	const startFix = (
		nodeId: string,
		override?: {
			readonly quote?: string;
			readonly mode?: NodeCorrectMode;
			readonly range?: { readonly start: number; readonly end: number };
		},
	) => {
		const nodeRaw = session.nodes.find((item) => item.id === nodeId)?.raw ?? "";
		let selected = override?.quote ?? "";
		let range = override?.range;
		if (override === undefined) {
			if (capturedSelRef.current?.nodeId === nodeId) {
				selected = capturedSelRef.current.quote;
				range = capturedSelRef.current.range;
				capturedSelRef.current = null;
			} else {
				const proseEl = document.querySelector(
					`#floor-${CSS.escape(nodeId)} .prose`,
				);
				if (proseEl instanceof HTMLElement) {
					const extracted = extractProseSelection(
						proseEl,
						nodeRaw,
						window.getSelection(),
					);
					if (extracted !== null && !("error" in extracted)) {
						selected = extracted.quote;
						range = extracted.range;
					}
				}
			}
		} else if (range === undefined && selected.trim() !== "") {
			range = resolveUniqueSelectionRange(nodeRaw, selected);
		}
		setSelectionPop(null);
		setFix({
			nodeId,
			quote: selected,
			mode: override?.mode ?? "replace",
			...(range === undefined ? {} : { range }),
			persistWill: false,
		});
		setFixText("");
	};

	const inspectProseSelection = (
		nodeId: string,
		raw: string,
		proseEl: HTMLElement,
	) => {
		if (session.busy) return;
		const extracted = extractProseSelection(
			proseEl,
			raw,
			window.getSelection(),
		);
		if (extracted === null || "error" in extracted) {
			// 被动框选用于复制时，不弹出报错打扰玩家。
			setSelectionPop(null);
			return;
		}
		setSelectionInitMode(undefined);
		setSelectionPop({
			nodeId,
			...extracted,
		});
	};

	/** 0-LLM 即时微编辑（删除选中 / 就地修改）：走 editNodeCandidate 新建 I4 兄弟节点，绝不修改原楼原文。 */
	const applySelectionDirectEdit = async (
		target: ProseSelectionTarget,
		replacement: string,
	): Promise<boolean> => {
		if (target.range === undefined) {
			toast("请精确在单段正文内划选后再编辑");
			return false;
		}
		const node = session.nodes.find((item) => item.id === target.nodeId);
		if (node === undefined) return false;
		const result = applyRawRangeEdit(node.raw, target.range, replacement);
		if ("error" in result) {
			toast(result.error);
			return false;
		}
		const ok = await session.editNodeCandidate(node.id, result.nextRaw);
		if (ok) {
			setSelectionPop(null);
			window.getSelection()?.removeAllRanges();
		}
		return ok;
	};

	/** 启用视觉舞台时，直接按选中段落上下文向现有插图队列登记一张配图。 */
	const illustrateSelection = async (
		target: ProseSelectionTarget,
	): Promise<boolean> => {
		if (!session.visualStageEnabled || illustratingSelection) return false;
		const node = session.nodes.find((item) => item.id === target.nodeId);
		if (node === undefined) return false;
		const { scene, paragraphIndex } = extractSelectionImageScene(
			node.raw,
			target,
		);
		if (scene === "") {
			toast("选中内容没有可用于配图的正文");
			return false;
		}
		const meta = metaById.get(node.id);
		const characters = pickSelectionImageCharacters(
			scene,
			meta?.slate?.present ?? [],
		);
		setIllustratingSelection(true);
		try {
			await api.call<NodeImageRecord>(
				"POST",
				`/api/nodes/${encodeURIComponent(node.id)}/images`,
				{
					scene,
					...(characters.length > 0 ? { characters } : {}),
				},
			);
			setSelectionPop(null);
			window.getSelection()?.removeAllRanges();
			session.reloadPath();
			toast(
				paragraphIndex !== null
					? `已为第 ${paragraphIndex} 段排入配图生成`
					: "已为选中段落排入配图生成",
			);
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		} finally {
			setIllustratingSelection(false);
		}
	};

	const submitFix = async () => {
		if (fix === null) return;
		setFixBusy(true);
		try {
			await api.correctNode(fix.nodeId, {
				quote: fix.quote.trim(),
				instruction:
					fixText.trim() ||
					(fix.mode === "truncate_continue" ? "从此处继续重写后续发展" : ""),
				mode: fix.mode,
				...(fix.range === undefined ? {} : { range: fix.range }),
				persistWill: fix.persistWill,
				...session.casGuard(),
			});
			setFix(null);
			toast(fix.mode === "truncate_continue" ? "已从选段续写" : "已改写");
			session.ensureTree();
			session.refresh();
		} catch (error) {
			if (isCasConflictApiError(error)) {
				setFix(null);
				toast("分支版本已变化，已自动刷新最新分支");
				session.refresh();
				return;
			}
			toast(errorText(error));
		} finally {
			setFixBusy(false);
		}
	};

	const undo = async (nodeId: string, rewrite: boolean) => {
		setUndoFor(null);
		try {
			await api.call("POST", sp(storyId, "/director/undo"), { nodeId });
			if (rewrite && nodeId === session.lastAssistant?.id) {
				session.reroll("avoid-line", "别推这条线");
			} else {
				toast("已撤回");
				session.refresh();
			}
		} catch (error) {
			toast(errorText(error));
		}
	};

	const reroll = (
		reason: RerollReason | null,
		label: string,
		targetNodeId?: string,
	) => {
		session.reroll(reason, label, targetNodeId);
	};

	const toggleRawView = (nodeId: string) => {
		setRawViewNodeIds((previous) => {
			const next = new Set(previous);
			if (next.has(nodeId)) next.delete(nodeId);
			else next.add(nodeId);
			return next;
		});
	};

	const openCheckpointDialog = (
		nodeId: string,
		floorNo: number | undefined,
	) => {
		const existing = effectiveCheckpoints[nodeId];
		setCheckpointDraft({
			nodeId,
			floorNo,
			label:
				existing?.label ??
				(floorNo !== undefined ? `第 ${floorNo} 楼存档` : "重要节点"),
			existing: existing !== undefined,
			busy: false,
			error: null,
		});
	};

	const openForkDialog = (nodeId: string, floorNo: number | undefined) => {
		const baseTitle = session.title.trim() || "当前故事";
		const defaultTitle =
			floorNo !== undefined
				? `${baseTitle}（第 ${floorNo} 楼分支）`
				: `${baseTitle}（分支）`;
		setForkDraft({
			nodeId,
			floorNo,
			title: defaultTitle,
			busy: false,
			error: null,
			result: null,
		});
	};

	const submitCheckpoint = async () => {
		if (checkpointDraft === null) return;
		const trimmed = checkpointDraft.label.trim();
		if (trimmed.length === 0) {
			setCheckpointDraft((prev) =>
				prev === null ? null : { ...prev, error: "存档点名称不能为空" },
			);
			return;
		}
		setCheckpointDraft((prev) =>
			prev === null ? null : { ...prev, busy: true, error: null },
		);
		try {
			if (onUpsertCheckpoint !== undefined) {
				const ok = await onUpsertCheckpoint(checkpointDraft.nodeId, trimmed);
				if (ok) setCheckpointDraft(null);
				else {
					setCheckpointDraft((prev) =>
						prev === null ? null : { ...prev, busy: false },
					);
				}
				return;
			}
			const res = await api.upsertStoryCheckpoint(storyId, {
				nodeId: checkpointDraft.nodeId,
				label: trimmed,
			});
			setLocalCheckpoints(res.checkpoints);
			toast(`已保存存档点「${res.checkpoint.label}」`);
			setCheckpointDraft(null);
		} catch (error) {
			setCheckpointDraft((prev) =>
				prev === null
					? null
					: { ...prev, busy: false, error: errorText(error) },
			);
		}
	};

	const removeCheckpoint = async () => {
		if (checkpointDraft === null) return;
		setCheckpointDraft((prev) =>
			prev === null ? null : { ...prev, busy: true, error: null },
		);
		try {
			if (onDeleteCheckpoint !== undefined) {
				const ok = await onDeleteCheckpoint(checkpointDraft.nodeId);
				if (ok) setCheckpointDraft(null);
				else {
					setCheckpointDraft((prev) =>
						prev === null ? null : { ...prev, busy: false },
					);
				}
				return;
			}
			const res = await api.deleteStoryCheckpoint(
				storyId,
				checkpointDraft.nodeId,
			);
			setLocalCheckpoints(res.checkpoints);
			toast("已删除存档点");
			setCheckpointDraft(null);
		} catch (error) {
			setCheckpointDraft((prev) =>
				prev === null
					? null
					: { ...prev, busy: false, error: errorText(error) },
			);
		}
	};

	const confirmForkStory = async () => {
		if (forkDraft === null) return;
		setForkDraft((prev) =>
			prev === null ? null : { ...prev, busy: true, error: null },
		);
		try {
			const trimmedTitle = forkDraft.title.trim();
			const result =
				onForkStory !== undefined
					? await onForkStory(
							forkDraft.nodeId,
							trimmedTitle.length > 0 ? trimmedTitle : undefined,
						)
					: await api.forkStoryAtNode(
							storyId,
							forkDraft.nodeId,
							trimmedTitle.length > 0 ? { title: trimmedTitle } : {},
						);
			if (result === null) {
				setForkDraft((prev) =>
					prev === null ? null : { ...prev, busy: false },
				);
				return;
			}
			if (onForkStory === undefined) {
				toast(`已分叉为新故事「${result.story.title}」`);
			}
			setForkDraft((prev) =>
				prev === null ? null : { ...prev, busy: false, result },
			);
		} catch (error) {
			setForkDraft((prev) =>
				prev === null
					? null
					: { ...prev, busy: false, error: errorText(error) },
			);
		}
	};

	// 通过稳定 ref 分发回调，确保 React.memo 历史楼层行不因回调引用变化而被迫重绘。
	const handlersRef = useRef({
		storyId,
		session,
		effectiveTts,
		onOpenBookmarks,
		copyFloorText,
		captureSelectionBeforeClick,
		startFix,
		inspectProseSelection,
		undo,
		reroll,
		submitFix,
		toggleRawView,
		openCheckpointDialog,
		openForkDialog,
		openEntityQuickCard,
		continueTruncatedFloor,
		disableWorldPulse,
	});
	handlersRef.current = {
		storyId,
		session,
		effectiveTts,
		onOpenBookmarks,
		copyFloorText,
		captureSelectionBeforeClick,
		startFix,
		inspectProseSelection,
		undo,
		reroll,
		submitFix,
		toggleRawView,
		openCheckpointDialog,
		openForkDialog,
		openEntityQuickCard,
		continueTruncatedFloor,
		disableWorldPulse,
	};

	const rowActions = useMemo<FloorRowActions>(
		() => ({
			switchBranch: (targetNodeId) =>
				handlersRef.current.session.switchBranch(targetNodeId),
			createSwipeCandidate: (nodeId, text) =>
				handlersRef.current.session.createSwipeCandidate(nodeId, text),
			editNodeCandidate: (nodeId, text, options) =>
				handlersRef.current.session.editNodeCandidate(nodeId, text, options),
			retryNode: (nodeId) => handlersRef.current.session.retryNode(nodeId),
			copyFloorText: (raw) => handlersRef.current.copyFloorText(raw),
			toggleMoreMenu: (nodeId) =>
				setMoreActsNodeId((current) => (current === nodeId ? null : nodeId)),
			closeMoreMenu: () => setMoreActsNodeId(null),
			touchNode: (nodeId) => setTouchedNodeId(nodeId),
			branchHere: (nodeId, no) =>
				void handlersRef.current.session.branchHere(nodeId, no),
			openBookmarks: () => handlersRef.current.onOpenBookmarks?.(),
			setNotesOn: (on) => handlersRef.current.session.setNotesOn(on),
			setWhyOpen: (updater) => handlersRef.current.session.setWhyOpen(updater),
			toggleFloorBookmark: (nodeId, floorNo, raw) =>
				handlersRef.current.session.toggleFloorBookmark(nodeId, floorNo, raw),
			captureSelectionBeforeClick: (nodeId, nodeRaw) =>
				handlersRef.current.captureSelectionBeforeClick(nodeId, nodeRaw),
			startFix: (nodeId) => handlersRef.current.startFix(nodeId),
			organizeImages: (nodeId) =>
				handlersRef.current.session.organizeImages(nodeId),
			openContextFull: (nodeId) =>
				handlersRef.current.session.openContextFull(nodeId),
			inspectProseSelection: (nodeId, raw, proseEl) =>
				handlersRef.current.inspectProseSelection(nodeId, raw, proseEl),
			sendChoice: (choice) => handlersRef.current.session.send(choice, null),
			reloadPath: () => handlersRef.current.session.reloadPath(),
			toggleTtsParagraph: (nodeId, paragraphIndex, text, speaker) =>
				handlersRef.current.effectiveTts.toggleParagraph(
					nodeId,
					paragraphIndex,
					text,
					speaker,
				),
			revealHidden: (nodeId) =>
				setRevealedHidden((previous) => {
					const next = new Set(previous);
					next.add(nodeId);
					return next;
				}),
			hideRevealed: (nodeId) =>
				setRevealedHidden((previous) => {
					const next = new Set(previous);
					next.delete(nodeId);
					return next;
				}),
			toggleRawView: (nodeId) => handlersRef.current.toggleRawView(nodeId),
			setText: (text) => handlersRef.current.session.setText(text),
			refresh: () => handlersRef.current.session.refresh(),
			onSandboxRejected: (rejection) => {
				if (rejection.kind === "network") {
					const host = extractBlockedDomainHost(rejection.target);
					if (host !== null) {
						handlersRef.current.session.addBlockedDomain(host);
					}
				}
				api
					.recordSandboxRejection(handlersRef.current.storyId, {
						nodeId: rejection.nodeId,
						renderer: rejection.renderer,
						kind: rejection.kind,
						target: rejection.target,
						reason: rejection.reason,
					})
					.catch(() => {});
			},
			toggleNotes: (nodeId) => handlersRef.current.session.toggleNotes(nodeId),
			setUndoFor: (key) => setUndoFor(key),
			undo: (nodeId, rewrite) => void handlersRef.current.undo(nodeId, rewrite),
			reroll: (reason, label, targetNodeId) =>
				handlersRef.current.reroll(reason, label, targetNodeId),
			disableWorldPulse: () => handlersRef.current.disableWorldPulse(),
			setFix: (next) => setFix(next),
			setFixText: (value) => setFixText(value),
			submitFix: () => void handlersRef.current.submitFix(),
			openCheckpointDialog: (nodeId, floorNo) =>
				handlersRef.current.openCheckpointDialog(nodeId, floorNo),
			openForkDialog: (nodeId, floorNo) =>
				handlersRef.current.openForkDialog(nodeId, floorNo),
			onEntityClick: (entityId, anchorEl) =>
				handlersRef.current.openEntityQuickCard(entityId, anchorEl),
			continueTruncated: (nodeId) =>
				void handlersRef.current.continueTruncatedFloor(nodeId),
		}),
		[],
	);

	// 键盘 ← / → 在末楼多候选间切换；tree 未加载时按 candidateCount 懒查兄弟节点。
	const lastCandidateCount = session.lastAssistant?.candidateCount ?? 1;
	const lastCandidateIndex = session.lastAssistant?.candidateIndex ?? 1;
	useEffect(() => {
		if (!active || busy || lastId === null) return;
		const siblingIds = collectSiblingIds(
			tree.data,
			session.lastAssistant?.parentId ?? null,
		);
		const hasSiblings = siblingIds.length > 1 || lastCandidateCount > 1;
		if (!hasSiblings) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey ||
				(event.key !== "ArrowLeft" && event.key !== "ArrowRight")
			) {
				return;
			}
			const el = document.activeElement;
			if (
				el instanceof HTMLElement &&
				(el.tagName === "INPUT" ||
					el.tagName === "TEXTAREA" ||
					el.tagName === "SELECT" ||
					el.isContentEditable)
			) {
				return;
			}
			if (
				document.querySelector(
					'.scrim, [role="dialog"], [role="menu"], dialog[open], .dockwrap.open',
				) !== null
			) {
				return;
			}
			if (siblingIds.length > 1) {
				const idx = siblingIds.indexOf(lastId);
				if (idx < 0) return;
				const nextIdx = event.key === "ArrowLeft" ? idx - 1 : idx + 1;
				const targetId = siblingIds[nextIdx];
				if (targetId === undefined) return;
				event.preventDefault();
				void session.switchBranch(targetId);
				return;
			}
			const currentZero = Math.max(0, lastCandidateIndex - 1);
			const nextZero =
				event.key === "ArrowLeft" ? currentZero - 1 : currentZero + 1;
			if (nextZero < 0 || nextZero >= lastCandidateCount) return;
			event.preventDefault();
			void api
				.getNodeCandidates(lastId, {
					offset: nextZero,
					limit: 1,
					includeContent: false,
				})
				.then((view) => {
					const target = view.candidates[0]?.latestLeafId;
					if (target !== undefined) void session.switchBranch(target);
				})
				.catch(() => {});
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [
		active,
		busy,
		lastId,
		lastCandidateCount,
		lastCandidateIndex,
		session.lastAssistant?.parentId,
		tree.data,
		session.switchBranch,
	]);

	// 移动端触屏拖动手柄选词会触发 selectionchange 而非 mouseup，防抖同步划词浮条。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 nodes 查找当前选中所属楼层
	useEffect(() => {
		if (!active) return;
		let timer: number | undefined;
		const onSelectionChange = () => {
			if (timer !== undefined) window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				const sel = window.getSelection();
				if (sel === null || sel.isCollapsed) return;
				const anchor = sel.anchorNode;
				const el =
					anchor instanceof HTMLElement
						? anchor
						: (anchor?.parentElement ?? null);
				const proseEl = el?.closest<HTMLElement>(".prose[data-node-id]");
				if (proseEl === null || proseEl === undefined) return;
				const targetNodeId = proseEl.dataset.nodeId;
				if (!targetNodeId) return;
				const matched = nodes.find((item) => item.id === targetNodeId);
				if (matched === undefined) return;
				inspectProseSelection(matched.id, matched.raw, proseEl);
			}, 140);
		};
		document.addEventListener("selectionchange", onSelectionChange);
		return () => {
			document.removeEventListener("selectionchange", onSelectionChange);
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [active, nodes]);

	const tailNodeId = nodes.at(-1)?.id ?? null;
	const hasStreamError = streaming?.error != null;

	return (
		<>
			<div id="script">
				{hiddenCount > 0 || path.data?.hasMore ? (
					<div className="flr-window-bar" aria-label="加载更早楼层">
						<button
							type="button"
							className="btn ghost sm older"
							onClick={() => {
								if (hiddenCount > 0) {
									expandScrollHeightRef.current =
										document.documentElement.scrollHeight;
									const currentSize = visibleNodes.length;
									if (
										nodes.length <= FLOOR_WINDOW_MAX_DOM ||
										currentSize < FLOOR_WINDOW_MAX_DOM
									) {
										setVisibleWindowCount((count) =>
											Math.min(
												FLOOR_WINDOW_MAX_DOM,
												nodes.length,
												count + FLOOR_WINDOW_STEP,
											),
										);
										if (windowAnchorIndex !== null) {
											setWindowAnchorIndex((idx) =>
												idx === null
													? null
													: Math.max(
															0,
															idx - Math.floor(FLOOR_WINDOW_STEP / 2),
														),
											);
										}
									} else {
										const mid = Math.floor(
											(windowStartIndex + windowEndIndex) / 2,
										);
										setWindowAnchorIndex(Math.max(0, mid - FLOOR_WINDOW_STEP));
									}
									return;
								}
								setVisibleWindowCount(
									(count) => Math.max(count, nodes.length) + PAGE,
								);
								session.loadOlder();
							}}
						>
							更早的楼层
						</button>
						{hiddenCount > FLOOR_WINDOW_STEP ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									expandScrollHeightRef.current =
										document.documentElement.scrollHeight;
									if (nodes.length <= FLOOR_WINDOW_MAX_DOM) {
										setVisibleWindowCount(nodes.length);
										setWindowAnchorIndex(null);
									} else {
										setVisibleWindowCount(FLOOR_WINDOW_MAX_DOM);
										setWindowAnchorIndex(0);
									}
								}}
							>
								{nodes.length <= FLOOR_WINDOW_MAX_DOM ? "显示全部" : "跳到最早"}
							</button>
						) : null}
					</div>
				) : null}
				{path.loading && path.data === null ? (
					<p className="v4empty" style={{ padding: "24px 28px" }}>
						正在读取故事内容…
					</p>
				) : null}
				{nodes.length === 0 && path.data !== null && streaming === null ? (
					<div
						className="play-welcome"
						data-testid="play-prologue-card"
						aria-label="书页序幕态引导"
					>
						<h3>序幕 · 准备开篇</h3>
						<p className="muted">
							{session.needsModel
								? "接上写作模型后即可开始这一幕；你也可以先定好开局张力或补充世界设定。"
								: "空白书页已就绪：直接在下方输入你的开场行动，或让模型先写出第一幕。"}
						</p>
						<div className="welcome-actions">
							{session.needsModel ? (
								onQuickConnectModel ? (
									<button
										type="button"
										className="btn gold sm"
										onClick={onQuickConnectModel}
									>
										原地连接模型
									</button>
								) : (
									<TLink
										className="btn gold sm"
										to={`/settings?returnTo=${encodeURIComponent(`/stories/${encodeURIComponent(storyId)}/play`)}`}
									>
										前往配置模型 →
									</TLink>
								)
							) : (
								<button
									type="button"
									className="btn gold sm"
									disabled={busy}
									onClick={() => session.send(PUSH_TURN_TEXT, "advance")}
								>
									由模型写出开场
								</button>
							)}
							{onOpenSessionZero !== undefined ? (
								<button
									type="button"
									className="btn sm"
									onClick={onOpenSessionZero}
								>
									开局设定
								</button>
							) : null}
							{showSessionZeroSkip && onSkipSessionZero !== undefined ? (
								<button
									type="button"
									className="btn ghost sm"
									onClick={onSkipSessionZero}
								>
									跳过
								</button>
							) : null}
							<TLink
								className="btn ghost sm"
								to={`/stories/${encodeURIComponent(storyId)}/lore`}
							>
								补充世界设定
							</TLink>
						</div>
					</div>
				) : null}
				{!sandboxDismissed &&
				sandbox.data !== null &&
				!(sandbox.data.sandboxEnabled ?? sandbox.data.renderers.length > 0) &&
				(sandbox.data.hasCardFrontend ??
					(sandbox.data.renderers.length > 0 ||
						sandbox.data.detectedDomains.length > 0)) ? (
					<CardFrontendBanner
						compact
						storyId={storyId}
						sandboxEnabled={false}
						detectedDomainSuggestions={sandbox.data.detectedDomainSuggestions}
						allowedDomainGroups={sandbox.data.allowedDomainGroups}
						onApplied={() => {
							sandbox.reload();
						}}
						onDismiss={() => setSandboxDismissed(true)}
					/>
				) : null}
				{visibleNodes.map((node, index) => {
					const meta = metaById.get(node.id);
					const siblingIds =
						siblingIdsByParent.get(node.parentId) ?? EMPTY_DOMAINS;
					const menuOpen = moreActsNodeId === node.id;
					const touched = touchedNodeId === node.id;
					const checkpoint = effectiveCheckpoints[node.id];
					const isTailRegion =
						windowStartIndex + index >= nodes.length - TAIL_EAGER_COUNT;
					if (node.role === "user") {
						const isTailUser = node.id === tailNodeId;
						const showGenerateReply = isTailUser && !busy && !hasStreamError;
						return (
							<MemoUserFloorRow
								key={node.id}
								storyId={storyId}
								node={node}
								meta={meta}
								siblingIds={siblingIds}
								busy={busy}
								showGenerateReply={showGenerateReply}
								menuOpen={menuOpen}
								touched={touched}
								checkpoint={checkpoint}
								deferred={!isTailRegion && !menuOpen}
								actions={rowActions}
							/>
						);
					}
					if (node.role !== "assistant") return null;
					const frame = rendered.get(node.id);
					const floorIndex = windowStartIndex + index;
					const floorHasHtmlFrame =
						frame !== undefined &&
						typeof frame.html === "string" &&
						frame.html.includes('data-st-html="true"');
					const matchedChatSlot =
						sandboxHost.enabled &&
						!floorHasHtmlFrame &&
						!rawViewNodeIds.has(node.id)
							? sandboxHost.chatSlots.find(
									(slot) =>
										(slot.nodeId.length > 0 && slot.nodeId === node.id) ||
										slot.messageId === floorIndex,
								)
							: undefined;
					if (matchedChatSlot !== undefined) {
						return (
							<SandboxInlineFloorSlot
								key={node.id}
								nodeId={node.id}
								slot={matchedChatSlot}
								onExpand={() => sandboxHost.openHost(undefined, "modal")}
								onSplit={() => sandboxHost.openHost(undefined, "split")}
								onShowRaw={() => toggleRawView(node.id)}
							/>
						);
					}
					const isBootStub =
						index === 0 &&
						windowStartIndex === 0 &&
						!rawViewNodeIds.has(node.id) &&
						isCardBootStubFloor(
							node.raw,
							nodes.length,
							sandboxHost.enabled,
							frame !== undefined,
						);
					if (isBootStub) {
						return (
							<CardBootStubFloorCard
								key={node.id}
								hasVisibleUi={sandboxHost.hasVisibleUi}
								onOpenWizard={() => sandboxHost.openHost(undefined, "modal")}
								onShowRaw={() => toggleRawView(node.id)}
							/>
						);
					}
					const sandboxEnabledForCard =
						sandbox.data === null
							? sandboxHost.enabled
							: (sandbox.data.sandboxEnabled ??
								sandbox.data.renderers.length > 0);
					if (
						!sandboxEnabledForCard &&
						frame === undefined &&
						!rawViewNodeIds.has(node.id) &&
						isRawCardFrontendMarkup(node.raw)
					) {
						const kb = Math.max(1, Math.round(node.raw.length / 1024));
						return (
							<div
								key={node.id}
								className="sandbox-boot-card"
								data-testid="card-raw-html-collapsed"
							>
								<div className="sandbox-boot-meta">
									<strong>
										原卡前端界面待启用（已折叠约 {kb} KB 前端代码）
									</strong>
									<p className="muted">
										该楼层包含酒馆角色卡自定义
										HTML/CSS/脚本；点击上方「启用原卡前端」或「一键完整原卡玩法」即可渲染完整交互界面。
									</p>
								</div>
								<div className="sandbox-notice-actions">
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => toggleRawView(node.id)}
									>
										查看原始文本
									</button>
								</div>
							</div>
						);
					}
					const isLastAssistant = node.id === lastId;
					const isJumped = session.jumpedNodeId === node.id;
					const activeFix = fix?.nodeId === node.id ? fix : null;
					const activeUndoKey = undoFor?.startsWith(`${node.id}:`)
						? undoFor
						: null;
					const deferred =
						!isTailRegion && !isJumped && !menuOpen && activeFix === null;
					return (
						<MemoAssistantFloorRow
							key={node.id}
							storyId={storyId}
							node={node}
							meta={meta}
							parsedItems={parsed.get(node.id) ?? EMPTY_BLOCKS}
							frame={frame}
							siblingIds={siblingIds}
							busy={busy}
							isLastAssistant={isLastAssistant}
							lastRef={isLastAssistant ? lastRef : undefined}
							statusOn={statusOn}
							visualStageEnabled={session.visualStageEnabled}
							workflows={workflows}
							sandboxData={frame !== undefined ? sandbox.data : null}
							headNodeId={frame !== undefined ? session.headNodeId : null}
							headRevision={
								frame !== undefined
									? (session.headRevision ?? undefined)
									: undefined
							}
							menuOpen={menuOpen}
							touched={touched}
							isBookmarked={bookmarkIdSet.has(node.id)}
							checkpoint={checkpoint}
							isJumped={isJumped}
							isNotesOpen={openNotes.has(node.id)}
							isHiddenRevealed={revealedHidden.has(node.id)}
							isRawView={rawViewNodeIds.has(node.id)}
							isOrganizing={organizing.has(node.id)}
							imageHintText={
								imageHint?.nodeId === node.id ? imageHint.text : null
							}
							whyOpen={isLastAssistant && whyOpen}
							activeUndoKey={activeUndoKey}
							activeFix={activeFix}
							fixText={activeFix !== null ? fixText : ""}
							fixBusy={activeFix !== null ? fixBusy : false}
							ttsActive={session.ttsActive}
							ttsActiveParagraph={null}
							ttsStatus={null}
							ttsSpeakers={undefined}
							ttsStore={session.ttsActive ? effectiveTts : undefined}
							deferred={deferred}
							entityMatcher={entityMatcher}
							isIncomplete={
								isLastAssistant && traceIncompleteNodeId === node.id
							}
							continuingTruncated={continuingNodeId === node.id}
							showWorldPulse={!session.notesOn && worldPulseOn}
							actions={rowActions}
						/>
					);
				})}
				{selectionPop !== null && !busy ? (
					<SelectionRewritePopover
						storyId={storyId}
						casGuard={session.casGuard}
						selection={selectionPop}
						initialRewriteMode={selectionInitMode}
						disabled={busy}
						entities={entities}
						onInlineRewriteDone={() => {
							session.ensureTree();
							session.refresh();
						}}
						onChoose={(mode) => {
							startFix(selectionPop.nodeId, {
								quote: selectionPop.quote,
								mode,
								...(selectionPop.range === undefined
									? {}
									: { range: selectionPop.range }),
							});
						}}
						onDirectEdit={(replacement) =>
							applySelectionDirectEdit(selectionPop, replacement)
						}
						onDirectDelete={() => applySelectionDirectEdit(selectionPop, "")}
						onFactLock={(input) => handleSelectionFactLock(selectionPop, input)}
						onMarkInfoLeak={(actors) =>
							handleSelectionMarkInfoLeak(selectionPop, actors)
						}
						onIllustrate={
							session.visualStageEnabled
								? () => illustrateSelection(selectionPop)
								: undefined
						}
						illustrating={illustratingSelection}
						onViewRaw={() => {
							toggleRawView(selectionPop.nodeId);
							setSelectionPop(null);
							window.getSelection()?.removeAllRanges();
						}}
						onDismiss={() => {
							setSelectionInitMode(undefined);
							setSelectionPop(null);
						}}
					/>
				) : null}
				{active && paraMenu !== null ? (
					<ParagraphQuickMenu
						target={paraMenu}
						ttsActive={session.ttsActive}
						busy={busy}
						onRewrite={(target) => openParagraphRewrite(target, "replace")}
						onContinueFrom={(target) =>
							openParagraphRewrite(target, "truncate_continue")
						}
						onSpeak={(target) => {
							if (target.paragraphIndex !== null) {
								const snap = effectiveTts.getNodeSnapshot(target.nodeId);
								const speaker =
									snap.speakers?.get(target.paragraphIndex) ?? null;
								effectiveTts.toggleParagraph(
									target.nodeId,
									target.paragraphIndex,
									target.excerpt,
									speaker,
								);
							}
							setParaMenu(null);
						}}
						onCopy={(target) => {
							void navigator.clipboard
								?.writeText(target.excerpt)
								.then(() => toast("已复制段落"))
								.catch(() => {});
							setParaMenu(null);
						}}
						onClose={() => setParaMenu(null)}
					/>
				) : null}
				<SwipeGestureHintPill hint={swipeHint} />
				{active && quickCardTarget !== null ? (
					<EntityQuickCard
						storyId={storyId}
						headNodeId={session.headNodeId}
						target={quickCardTarget}
						dockPresent={
							session.dock.data?.present.find(
								(p) =>
									p.pageId === quickCardTarget.entity.id ||
									p.name === quickCardTarget.entity.name ||
									quickCardTarget.entity.aliases.includes(p.name),
							) ?? null
						}
						proseLinksEnabled={proseEntityLinksOn}
						onToggleProseLinks={toggleProseEntityLinks}
						onMutated={() => {
							setEntityRefreshTick((v) => v + 1);
							session.refresh();
						}}
						onClose={() => setQuickCardTarget(null)}
					/>
				) : null}
				{hiddenAfterCount > 0 ? (
					<div className="flr-window-bar" aria-label="加载后续楼层">
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => {
								const nextEnd = Math.min(
									nodes.length,
									windowEndIndex + FLOOR_WINDOW_STEP,
								);
								if (nextEnd >= nodes.length) {
									setWindowAnchorIndex(null);
								} else {
									const mid = Math.floor(
										(windowStartIndex + windowEndIndex) / 2,
									);
									setWindowAnchorIndex(
										Math.min(nodes.length - 1, mid + FLOOR_WINDOW_STEP),
									);
								}
							}}
						>
							后续楼层（余 {hiddenAfterCount} 楼）
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => {
								setWindowAnchorIndex(null);
								setVisibleWindowCount(FLOOR_WINDOW_DEFAULT);
							}}
						>
							回到末尾
						</button>
					</div>
				) : null}
				{streaming === null ? (
					session.hasMoreAfter ? (
						<div className="older">
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => void session.returnToLatest()}
							>
								正在查看历史楼层 · 回到最新
							</button>
						</div>
					) : (
						<Opening
							storyId={storyId}
							tick={dockTick}
							busy={busy}
							needsModel={session.needsModel}
							consumeInitialGreetings={session.consumeInitialGreetings}
							onChanged={session.refresh}
						/>
					)
				) : (
					<StreamingFloorSection
						nodes={nodes}
						streamingStore={session.streamingStore}
						statusOn={statusOn}
						lastRef={lastRef}
						onDismiss={() => setStreaming(null)}
						dock={session.dock.data}
						lastMeta={lastId !== null ? metaById.get(lastId) : undefined}
						reinjectCount={reinjectCount}
					/>
				)}
				<div ref={session.bottomRef} aria-hidden="true" />
			</div>
			{floorTts === undefined && session.ttsActive ? (
				<TtsMiniBar store={effectiveTts} />
			) : null}
			<ModalTrapSlot
				active={active && (checkpointDraft !== null || forkDraft !== null)}
			>
				<FloorActionDialogs
					checkpointDraft={active ? checkpointDraft : null}
					onChangeCheckpointLabel={(label) =>
						setCheckpointDraft((prev) =>
							prev === null ? null : { ...prev, label, error: null },
						)
					}
					onCloseCheckpoint={() => setCheckpointDraft(null)}
					onSubmitCheckpoint={() => void submitCheckpoint()}
					onRemoveCheckpoint={() => void removeCheckpoint()}
					forkDraft={active ? forkDraft : null}
					onChangeForkTitle={(title) =>
						setForkDraft((prev) =>
							prev === null ? null : { ...prev, title, error: null },
						)
					}
					onCloseFork={() => setForkDraft(null)}
					onConfirmFork={() => void confirmForkStory()}
					onOpenStory={onOpenStory}
				/>
			</ModalTrapSlot>
			{unallowedBlocked.length > 0 && !sandboxDismissed ? (
				<SandboxBlockedDomainsNotice
					storyId={storyId}
					unallowedBlocked={unallowedBlocked}
					allowingDomain={allowingDomain}
					trustingPublicAssets={session.trustingPublicAssets}
					onAllowDomain={session.allowBlockedDomain}
					onTrustPublicAssets={session.trustPublicSandboxAssets}
					onDismiss={() => setSandboxDismissed(true)}
				/>
			) : !sandboxDismissed &&
				sandbox.data !== null &&
				(() => {
					const sandboxEnabled =
						sandbox.data.sandboxEnabled ?? sandbox.data.renderers.length > 0;
					const hasCardFrontend =
						sandbox.data.hasCardFrontend ??
						(sandbox.data.renderers.length > 0 ||
							sandbox.data.detectedDomains.length > 0);
					if (!hasCardFrontend || !sandboxEnabled) return false;
					return (
						partitionPublicAssetSuggestions(
							sandbox.data.detectedDomainSuggestions,
							sandbox.data.allowedDomainGroups,
						).pendingPublicCount > 0
					);
				})() ? (
				<CardFrontendBanner
					compact
					storyId={storyId}
					sandboxEnabled={
						sandbox.data.sandboxEnabled ?? sandbox.data.renderers.length > 0
					}
					detectedDomainSuggestions={sandbox.data.detectedDomainSuggestions}
					allowedDomainGroups={sandbox.data.allowedDomainGroups}
					onApplied={() => {
						sandbox.reload();
					}}
					onDismiss={() => setSandboxDismissed(true)}
				/>
			) : null}
		</>
	);
}
