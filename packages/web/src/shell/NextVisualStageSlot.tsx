import type {
	FloorRenderView,
	StageModeStateView,
	StoryPathNode,
	StorySettings,
} from "@dramaticer/protocol";
import { Suspense, lazy, memo, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { AvatarPoseState } from "../features/companion/avatar-renderer";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

const CompanionStage = lazy(() =>
	import("../features/companion/CompanionStage").then((m) => ({
		default: m.CompanionStage,
	})),
);
const LazyVisualStageWorkbench = lazy(() =>
	import("../features/visual-stage/VisualStageWorkbench").then((m) => ({
		default: m.VisualStageWorkbench,
	})),
);

export const NextCompanionStageSlot = memo(function NextCompanionStageSlot({
	open,
	visualStageEnabled = false,
	serverVisualStageEnabled = true,
	storyId = "",
	headNodeId = null,
	nodes = [],
	settings = null,
	sceneTitle,
	sceneMood = "calm",
	backgroundUrl = null,
	cast,
	hasVisualAssets,
	lastFloorRaw,
	onSettingsUpdated,
	onFloorsMutated,
	onStageUpdated,
}: {
	readonly open: boolean;
	readonly visualStageEnabled?: boolean;
	readonly serverVisualStageEnabled?: boolean;
	readonly storyId?: string;
	readonly headNodeId?: string | null;
	readonly nodes?: readonly StoryPathNode[];
	readonly settings?: StorySettings | null;
	readonly sceneTitle: string;
	readonly sceneMood?: string;
	readonly backgroundUrl?: string | null;
	readonly cast: readonly AvatarPoseState[];
	readonly hasVisualAssets: boolean;
	readonly lastFloorRaw: string | null;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onFloorsMutated?: () => void;
	readonly onStageUpdated?: (next: StageModeStateView) => void;
}) {
	const toast = useToast();
	const [workbenchOpen, setWorkbenchOpen] = useState(false);
	const [serverSynced, setServerSynced] = useState(serverVisualStageEnabled);
	const [syncingServer, setSyncingServer] = useState(false);

	useEffect(() => {
		if (serverVisualStageEnabled) setServerSynced(true);
	}, [serverVisualStageEnabled]);

	const handleToggleWorkbench = async () => {
		if (workbenchOpen) {
			setWorkbenchOpen(false);
			return;
		}
		if (!serverSynced && storyId) {
			setSyncingServer(true);
			try {
				await api.updateStoryPlugins(storyId, {
					switches: { "native.visual-stage": true },
				});
				setServerSynced(true);
			} catch (err) {
				toast(err instanceof Error ? err.message : "同步视觉舞台开关失败");
				return;
			} finally {
				setSyncingServer(false);
			}
		}
		setWorkbenchOpen(true);
	};

	if (!open || !visualStageEnabled) return null;
	const showCompanion = cast.length > 0 || backgroundUrl !== null;

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.visualStageDrawer}>
			{showCompanion ? (
				<Suspense fallback={null}>
					<CompanionStage
						sceneTitle={sceneTitle}
						sceneMood={sceneMood}
						backgroundUrl={backgroundUrl}
						cast={cast}
						hasVisualAssets={hasVisualAssets}
						dialogue={
							lastFloorRaw ? { text: lastFloorRaw.slice(0, 200) } : null
						}
					/>
				</Suspense>
			) : null}
			{storyId ? (
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<span className="next-muted">
						{showCompanion
							? "视觉舞台已同步当前场景表情与背景"
							: "当前场景暂无出场立绘，可打开视觉工坊导入表情或生成插图"}
					</span>
					<button
						type="button"
						className={workbenchOpen ? "next-btn next-btn-primary" : "next-btn"}
						disabled={syncingServer}
						data-testid={NEXT_TESTIDS.visualStageOpenBtn}
						onClick={() => void handleToggleWorkbench()}
					>
						{workbenchOpen
							? "收起视觉工坊"
							: "视觉工坊（DNA / 生图 / 表情 / 配音）"}
					</button>
				</div>
			) : null}
			{workbenchOpen && storyId ? (
				<Suspense fallback={<p className="next-muted">加载视觉工坊…</p>}>
					<LazyVisualStageWorkbench
						storyId={storyId}
						headNodeId={headNodeId}
						nodes={nodes}
						settings={settings}
						onSettingsUpdated={onSettingsUpdated}
						onFloorsMutated={onFloorsMutated}
						onStageUpdated={onStageUpdated}
						onClose={() => setWorkbenchOpen(false)}
					/>
				</Suspense>
			) : null}
		</div>
	);
});

/** 按需同步视觉舞台实时状态（`native.visual-stage` 关闭时零请求）。 */
export function useVisualStageRuntime(input: {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly active: boolean;
	readonly visualStageEnabled: boolean;
	readonly nodes: readonly StoryPathNode[];
	readonly present: readonly {
		readonly name: string;
		readonly pageId: string | null;
	}[];
}) {
	const { storyId, headNodeId, active, visualStageEnabled, nodes, present } =
		input;
	const [stageState, setStageState] = useState<StageModeStateView | null>(null);

	useEffect(() => {
		if (!visualStageEnabled || !active || !storyId) {
			setStageState(null);
			return;
		}
		let cancelled = false;
		api
			.getStoryStage(storyId, headNodeId ?? undefined)
			.then((view) => {
				if (!cancelled) setStageState(view);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [visualStageEnabled, active, storyId, headNodeId]);

	const props = useMemo(
		() =>
			deriveCompanionStageProps(nodes, present, visualStageEnabled, stageState),
		[nodes, present, visualStageEnabled, stageState],
	);

	return { ...props, stageState, setStageState };
}

export function deriveCompanionStageProps(
	nodes: readonly StoryPathNode[],
	present: readonly { readonly name: string; readonly pageId: string | null }[],
	visualStageEnabled: boolean,
	stageState: StageModeStateView | null = null,
): {
	readonly cast: readonly AvatarPoseState[];
	readonly hasVisualAssets: boolean;
	readonly hasVisualStage: boolean;
	readonly backgroundUrl: string | null;
	readonly sceneMood: string;
} {
	if (!visualStageEnabled) {
		return {
			cast: [],
			hasVisualAssets: false,
			hasVisualStage: false,
			backgroundUrl: null,
			sceneMood: "calm",
		};
	}
	const cast: AvatarPoseState[] =
		stageState?.enabled && stageState.characters.length > 0
			? stageState.characters.slice(0, 4).map((ch, idx) => ({
					characterId: ch.entityId ?? `stage-${idx}-${ch.name}`,
					name: ch.name,
					expression: ch.mood ?? "neutral",
					spriteUrl: ch.portraitUrl,
				}))
			: present.slice(0, 4).map((actor, idx) => ({
					characterId: actor.pageId ?? `actor-${idx}`,
					name: actor.name,
					expression: "neutral",
					spriteUrl: null,
				}));
	const backgroundUrl = stageState?.activeBackground?.mediaUrl ?? null;
	const sceneMood = stageState?.moodTag ?? "calm";
	const hasVisualAssets =
		Boolean(backgroundUrl) ||
		cast.some((actor) => Boolean(actor.spriteUrl)) ||
		nodes.some((n) => n.images.length > 0);
	return {
		cast,
		hasVisualAssets,
		hasVisualStage: true,
		backgroundUrl,
		sceneMood,
	};
}

export type UnusedFloorRenderAnchor = FloorRenderView;
