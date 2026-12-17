import type { FloorRenderView, StoryPathNode } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	memo,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { selectWindowedFloorRenderIds } from "../sandbox/surface-lru-pool";
import type { FloorSandboxPolicy } from "./NextFloorRichContent";
import { NextStagePanelHud } from "./NextStagePanelHud";
import { NEXT_TESTIDS } from "./testids";

export {
	NextCompanionStageSlot,
	deriveCompanionStageProps,
	useVisualStageRuntime,
} from "./NextVisualStageSlot";

const LazyStorySandboxHost = lazy(() =>
	import("../sandbox/StorySandboxHost").then((m) => ({
		default: m.StorySandboxHost,
	})),
);
const LazyCardBootLauncher = lazy(() =>
	import("../sandbox/StorySandboxLaunchers").then((m) => ({
		default: m.CardBootLauncher,
	})),
);
const LazyBranchComparePanel = lazy(() =>
	import("../features/compare/BranchComparePanel").then((m) => ({
		default: m.BranchComparePanel,
	})),
);

const EMPTY_FLOOR_RENDERS: ReadonlyMap<string, FloorRenderView> = new Map();

export interface BranchComparePairState {
	readonly leftNodeId: string;
	readonly rightNodeId: string;
}

export const NextBranchCompareModal = memo(function NextBranchCompareModal({
	storyId,
	pair,
	onClose,
	onSelectHead,
}: {
	readonly storyId: string;
	readonly pair: BranchComparePairState | null;
	readonly onClose: () => void;
	readonly onSelectHead: (nodeId: string) => void;
}) {
	useOverlay({
		id: "next-branch-compare-modal",
		open: pair !== null,
		onClose,
		kind: "modal",
	});

	if (pair === null) return null;

	return (
		<div
			className="next-modal-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") onClose();
			}}
		>
			<dialog
				open
				aria-modal="true"
				aria-label="分支并排结构化对比"
				className="next-modal"
				style={{ maxWidth: "780px", maxHeight: "82dvh", overflowY: "auto" }}
				data-testid={NEXT_TESTIDS.branchCompareDialog}
			>
				<Suspense fallback={<p className="next-muted">加载分支对比…</p>}>
					<LazyBranchComparePanel
						storyId={storyId}
						leftNodeId={pair.leftNodeId}
						rightNodeId={pair.rightNodeId}
						onSwitchHead={(nodeId) => {
							onSelectHead(nodeId);
							onClose();
						}}
						onClose={onClose}
					/>
				</Suspense>
			</dialog>
		</div>
	);
});

export const NextHeavyCardSlot = memo(function NextHeavyCardSlot({
	storyId,
	active,
	open,
	hasCardFrontend = false,
	firstFloorRaw = "",
	totalFloors = 0,
	hasFirstFloorFrame = false,
	onClose,
	onSendMessage,
	onFillInput,
}: {
	readonly storyId: string;
	readonly title?: string;
	readonly active: boolean;
	readonly open: boolean;
	readonly hasCardFrontend?: boolean;
	readonly firstFloorRaw?: string;
	readonly totalFloors?: number;
	readonly hasFirstFloorFrame?: boolean;
	readonly onClose: () => void;
	readonly onSendMessage?: (text: string) => void;
	readonly onFillInput?: (text: string) => void;
}) {
	const sandboxHost = useStorySandboxHost();
	const prevOpenPropRef = useRef(open);
	const prevHostModeRef = useRef(sandboxHost.openMode);

	useEffect(() => {
		const prevOpen = prevOpenPropRef.current;
		prevOpenPropRef.current = open;
		if (!hasCardFrontend || open === prevOpen) return;
		if (open && sandboxHost.openMode === "closed") {
			sandboxHost.openHost();
		} else if (!open && sandboxHost.openMode !== "closed") {
			sandboxHost.closeHost();
		}
	}, [hasCardFrontend, open, sandboxHost]);

	useEffect(() => {
		const prevMode = prevHostModeRef.current;
		prevHostModeRef.current = sandboxHost.openMode;
		if (prevMode !== "closed" && sandboxHost.openMode === "closed" && open) {
			onClose();
		}
	}, [sandboxHost.openMode, open, onClose]);

	// 切回原生模式时不能让旧宿主的 enabled 或面板的展开状态反向保活 iframe。
	useEffect(() => {
		if (hasCardFrontend) return;
		if (open) onClose();
		if (sandboxHost.enabled || sandboxHost.openMode !== "closed")
			sandboxHost.resetHost();
	}, [hasCardFrontend, open, onClose, sandboxHost]);

	if (!active || !storyId || !hasCardFrontend) return null;

	return (
		<Suspense fallback={null}>
			<LazyStorySandboxHost
				key={storyId}
				storyId={storyId}
				onSendMessage={onSendMessage}
				onFillInput={onFillInput}
			/>
			<LazyCardBootLauncher
				storyId={storyId}
				active={active}
				firstFloorRaw={firstFloorRaw}
				totalFloors={totalFloors}
				hasFirstFloorFrame={hasFirstFloorFrame}
			/>
		</Suspense>
	);
});

/** 按需批量调用 `api.renderFloors` 并同步沙箱策略（仅启用原卡前端时触发）。 */
export function useStoryFloorRenders(
	storyId: string,
	active: boolean,
	enabled: boolean,
	nodes: readonly StoryPathNode[],
): {
	readonly floorRendersById: ReadonlyMap<string, FloorRenderView>;
	readonly sandboxPolicy: FloorSandboxPolicy | undefined;
} {
	const [renders, setRenders] =
		useState<ReadonlyMap<string, FloorRenderView>>(EMPTY_FLOOR_RENDERS);
	const [policy, setPolicy] = useState<FloorSandboxPolicy | undefined>(
		undefined,
	);
	const [refreshTick, setRefreshTick] = useState(0);
	const rendersRef = useRef(renders);
	rendersRef.current = renders;

	const renderStoryId = enabled ? storyId : null;
	const lastRenderStory = useRef(renderStoryId);
	useEffect(() => {
		if (lastRenderStory.current === renderStoryId) return;
		lastRenderStory.current = renderStoryId;
		rendersRef.current = EMPTY_FLOOR_RENDERS;
		setRenders(EMPTY_FLOOR_RENDERS);
		setPolicy(undefined);
	}, [renderStoryId]);

	useEffect(() => {
		if (!active || !enabled || !storyId || typeof window === "undefined") {
			return;
		}
		const onRefresh = (event: Event) => {
			const detail = (event as CustomEvent<{ readonly storyId?: string }>)
				.detail;
			if (!detail?.storyId || detail.storyId === storyId) {
				setPolicy(undefined);
				setRenders(EMPTY_FLOOR_RENDERS);
				setRefreshTick((t) => t + 1);
			}
		};
		window.addEventListener("dramaticer:sandbox-refresh", onRefresh);
		return () => {
			window.removeEventListener("dramaticer:sandbox-refresh", onRefresh);
		};
	}, [active, enabled, storyId]);

	useEffect(() => {
		if (!active || !enabled || !storyId || refreshTick < 0) return;
		let cancelled = false;
		api
			.getStorySandbox(storyId)
			.then((view) => {
				if (cancelled) return;
				setPolicy({
					allowedDomainGroups: view.allowedDomainGroups,
					allowDynamicEval: view.allowDynamicEval === true,
					grantedCapabilities: view.grantedCapabilities,
				});
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [active, enabled, storyId, refreshTick]);

	const assistantIdsKey = useMemo(
		() =>
			enabled
				? nodes
						.filter((n) => n.role === "assistant")
						.map((n) => n.id)
						.join(",")
				: "",
		[enabled, nodes],
	);

	useEffect(() => {
		if (!active || !enabled || !storyId || !assistantIdsKey || refreshTick < 0)
			return;
		const allAssistantIds = assistantIdsKey
			.split(",")
			.filter((id) => id.length > 0);
		const ids = selectWindowedFloorRenderIds(allAssistantIds, {
			cachedIds: new Set(rendersRef.current.keys()),
			batchSize: 60,
		});
		if (ids.length === 0) return;
		let cancelled = false;
		api
			.renderFloors(storyId, ids)
			.then((res) => {
				if (cancelled) return;
				setRenders((prev) => {
					const next = new Map(prev);
					for (const floor of res.floors) {
						next.set(floor.nodeId, floor);
					}
					return next;
				});
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [active, enabled, storyId, assistantIdsKey, refreshTick]);

	return {
		floorRendersById: enabled ? renders : EMPTY_FLOOR_RENDERS,
		sandboxPolicy: enabled ? policy : undefined,
	};
}

export function NextStagePanelHudSlot({
	storyId,
	headNodeId,
	enabled,
	active,
}: {
	readonly storyId: string;
	readonly headNodeId?: string | null;
	readonly enabled: boolean;
	readonly active: boolean;
}) {
	if (!enabled || !storyId) return null;
	return (
		<NextStagePanelHud
			storyId={storyId}
			headNodeId={headNodeId}
			enabled={enabled}
			active={active}
		/>
	);
}
