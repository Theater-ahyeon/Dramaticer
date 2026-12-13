import type { StoryPathNode } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	memo,
	useEffect,
	useRef,
	useSyncExternalStore,
} from "react";
import type {
	AssistantSummary,
	PendingAssistantPrompt,
} from "../assistant/AssistantDrawer";
import type { ComposerStore } from "../lib/composer-store";
import { useOverlay } from "../lib/overlay-stack";
import { isComposingEvent } from "../lib/shortcuts";
import { onStoryMutated } from "../lib/ui-helpers";
import {
	type EntityQuickCardState,
	NextBranchDropdown,
	NextEntityQuickCard,
	NextTypographyPopover,
	NextVersionDrawer,
} from "./NextPlayMenus";
import { NextPlayOverlayAcesSlot } from "./NextPlayOverlayAcesSlot";
import {
	type BranchComparePairState,
	NextBranchCompareModal,
} from "./NextPlayStageExtras";
import type { CodexQuickCardDetail } from "./next-play-aces";
import { NEXT_TESTIDS } from "./testids";

export { NextPlayOverlayAcesSlot };

export type { BranchComparePairState, EntityQuickCardState };
export {
	type BranchSummaryItem,
	NextBranchDropdown,
	NextEntityQuickCard,
	NextTypographyPopover,
	NextVersionDrawer,
	summarizeBranches,
} from "./NextPlayMenus";

const LazyAssistantDrawer = lazy(async () => {
	await import("../assistant/assistant-drawer.css");
	const m = await import("../assistant/AssistantDrawer");
	return { default: m.AssistantDrawer };
});
const LazyBranchDagDrawer = lazy(() =>
	import("./NextBranchDagDrawer").then((m) => ({
		default: m.NextBranchDagDrawer,
	})),
);

export interface PushDirectionItemView {
	readonly id: string;
	readonly text: string;
}

/**
 * 推进方向流尾区（§一 / I9）：
 * - 独立订阅 `composerStore` 是否有字（布尔值），打字第 2..50 字零重绘，更不会牵连正文楼层列表；
 * - 单击直接发送；焦点不在可编辑区时按裸键 1/2/3 填入写作台而不自动发送。
 */
export const NextPushDirectionsTail = memo(function NextPushDirectionsTail({
	composerStore,
	items,
	visible,
	onDirectSend,
}: {
	readonly composerStore: ComposerStore;
	readonly items: readonly PushDirectionItemView[];
	readonly visible: boolean;
	readonly onDirectSend: (text: string) => void;
}) {
	const getHasDraft = () => composerStore.getSnapshot().text.trim().length > 0;
	const hasDraft = useSyncExternalStore(
		composerStore.subscribe,
		getHasDraft,
		getHasDraft,
	);

	if (!visible || items.length === 0) return null;

	return (
		<section
			className="next-push-tail"
			data-faded={hasDraft ? "true" : undefined}
			aria-label="推进方向"
			data-testid={NEXT_TESTIDS.pushDirectionsTail}
		>
			<span className="next-muted">
				推进方向（单击直接发送，或按数字键 1–{items.length} 填入写作台）
			</span>
			{items.slice(0, 3).map((item, idx) => (
				<button
					key={item.id}
					type="button"
					className="next-push-item"
					data-testid={`${NEXT_TESTIDS.pushDirectionItemPrefix}${idx}`}
					onClick={() => onDirectSend(item.text)}
				>
					<span className="next-badge">{idx + 1}</span>
					<span>{item.text}</span>
				</button>
			))}
		</section>
	);
});

export interface DagDrawerState {
	readonly open: boolean;
	readonly initialNodeId: string | null;
	readonly initialMode: "inspect" | "compare" | "replay";
}

export interface NextPlayModalsProps {
	readonly storyId: string;
	readonly active?: boolean;
	readonly branchOpen: boolean;
	readonly comparePair?: BranchComparePairState | null;
	readonly dagDrawer?: DagDrawerState | null;
	readonly headRevision?: number;
	readonly typoOpen: boolean;
	readonly entityUnderlines: boolean;
	readonly quickCard: EntityQuickCardState | null;
	readonly quickCardDetail?: CodexQuickCardDetail | null;
	readonly versionNode: StoryPathNode | null;
	readonly assistantOpen?: boolean;
	readonly pendingAssistantPrompt?: PendingAssistantPrompt | null;
	readonly onCloseBranch: () => void;
	readonly onOpenCompare?: (leftNodeId: string, rightNodeId: string) => void;
	readonly onCloseCompare?: () => void;
	readonly onOpenDag?: (
		nodeId?: string | null,
		mode?: "inspect" | "compare" | "replay",
	) => void;
	readonly onCloseDag?: () => void;
	readonly onRefreshStory?: () => void;
	readonly onCloseTypo: () => void;
	readonly onToggleEntityUnderlines: (enabled: boolean) => void;
	readonly onCloseQuickCard: () => void;
	readonly onMouseEnterQuickCard?: () => void;
	readonly onMouseLeaveQuickCard?: () => void;
	readonly onOpenMemory: () => void;
	readonly onCloseVersion: () => void;
	readonly onSelectHead: (nodeId: string) => void;
	readonly onToggleAssistant?: () => void;
	readonly onCloseAssistant?: () => void;
	readonly onAssistantSummaryChange?: (summary: AssistantSummary) => void;
	readonly onPendingAssistantPromptConsumed?: (seq: number) => void;
	readonly onAssistantApplied?: () => void;
}

const NOOP_SUMMARY = (_summary: AssistantSummary) => {};
const NOOP_CLOSE = () => {};

export const NextPlayModals = memo(function NextPlayModals(
	props: NextPlayModalsProps,
) {
	const active = props.active ?? true;
	const assistantOpen = props.assistantOpen ?? false;
	const dagOpen = props.dagDrawer?.open ?? false;
	const hasOpenedAssistantRef = useRef(false);
	const hasOpenedDagRef = useRef(false);
	if (assistantOpen) hasOpenedAssistantRef.current = true;
	if (dagOpen) hasOpenedDagRef.current = true;

	useOverlay({
		id: "next-assistant-drawer",
		open: active && assistantOpen,
		onClose: props.onCloseAssistant ?? NOOP_CLOSE,
		kind: "drawer",
	});

	// G7：全局快捷键监听必须受 active 守卫。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (isComposingEvent(event)) return;
			if (
				(event.ctrlKey || event.metaKey) &&
				event.shiftKey &&
				event.code === "KeyA"
			) {
				event.preventDefault();
				props.onToggleAssistant?.();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [active, props.onToggleAssistant]);

	useEffect(() => {
		if (!active || !props.storyId) return;
		return onStoryMutated(props.storyId, () => {
			props.onAssistantApplied?.();
		});
	}, [active, props.storyId, props.onAssistantApplied]);

	return (
		<>
			<NextBranchDropdown
				storyId={props.storyId}
				open={props.branchOpen}
				onClose={props.onCloseBranch}
				onSelectHead={props.onSelectHead}
				onOpenCompare={props.onOpenCompare}
				onOpenDag={
					props.onOpenDag ? () => props.onOpenDag?.(null, "inspect") : undefined
				}
			/>
			<NextBranchCompareModal
				storyId={props.storyId}
				pair={props.comparePair ?? null}
				onClose={props.onCloseCompare ?? props.onCloseBranch}
				onSelectHead={props.onSelectHead}
			/>
			{hasOpenedDagRef.current && props.storyId ? (
				<Suspense fallback={null}>
					<LazyBranchDagDrawer
						storyId={props.storyId}
						open={active && dagOpen}
						active={active}
						initialNodeId={props.dagDrawer?.initialNodeId ?? null}
						initialMode={props.dagDrawer?.initialMode ?? "inspect"}
						headRevision={props.headRevision}
						onClose={props.onCloseDag ?? NOOP_CLOSE}
						onSelectHead={props.onSelectHead}
						onRefreshStory={props.onRefreshStory}
					/>
				</Suspense>
			) : null}
			<NextTypographyPopover
				open={props.typoOpen}
				entityUnderlines={props.entityUnderlines}
				onToggleEntityUnderlines={props.onToggleEntityUnderlines}
				onClose={props.onCloseTypo}
			/>
			{props.quickCardDetail === undefined ? (
				<NextEntityQuickCard
					card={props.quickCard}
					onClose={props.onCloseQuickCard}
					onOpenMemory={props.onOpenMemory}
				/>
			) : null}
			<NextVersionDrawer
				node={props.versionNode}
				onClose={props.onCloseVersion}
				onSelectCandidate={props.onSelectHead}
			/>
			{hasOpenedAssistantRef.current && props.storyId ? (
				<Suspense fallback={null}>
					<LazyAssistantDrawer
						storyId={props.storyId}
						open={active && assistantOpen}
						onClose={props.onCloseAssistant ?? NOOP_CLOSE}
						onSummaryChange={props.onAssistantSummaryChange ?? NOOP_SUMMARY}
						pendingPrompt={props.pendingAssistantPrompt ?? null}
						onPendingPromptConsumed={props.onPendingAssistantPromptConsumed}
					/>
				</Suspense>
			) : null}
			<NextPlayOverlayAcesSlot
				quickCardDetail={props.quickCardDetail ?? null}
				onCloseQuickCard={props.onCloseQuickCard}
				onOpenMemory={props.onOpenMemory}
				onMouseEnterCard={props.onMouseEnterQuickCard}
				onMouseLeaveCard={props.onMouseLeaveQuickCard}
			/>
		</>
	);
});
