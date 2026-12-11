import type { StoryPathNode, WritingMode } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useParams } from "react-router-dom";
import { ErrorNotice } from "../components/ErrorNotice";
import {
	type EntityTextMatch,
	compileEntityMatcher,
} from "../lib/entity-matcher";
import type { WorkbenchTab } from "../lib/shell-store";
import { useToast } from "../lib/toast";
import { NextFloorList, type ReplaceSessionState } from "./NextFloorList";
import { NextPlayComposer } from "./NextPlayComposer";
import {
	type BranchComparePairState,
	type EntityQuickCardState,
	NextPlayModals,
	NextPushDirectionsTail,
} from "./NextPlayOverlays";
import {
	NextCompanionStageSlot,
	NextHeavyCardSlot,
} from "./NextPlayStageExtras";
import { NextPlayTopbar } from "./NextPlayTopbar";
import { NextStreamingSection } from "./NextStreamingSection";
import { useNextShell, useShellSnapshot } from "./next-context";
import {
	type PlayActionContext,
	addFloorCandidateAction,
	buildReplaceSession,
	changeTurnModeAction,
	extractPushDirections,
	rerollLastFloorAction,
	runReplacePreviewAction,
	saveInlineEditAction,
	switchStoryHeadAction,
	toggleMemoryStateLockAction,
} from "./play-actions";
import { type TurnPushKind, deriveHealthAlertText } from "./play-controller";
import { NEXT_TESTIDS } from "./testids";
import { usePlaySession } from "./usePlaySession";

const NextWorkbench = lazy(() =>
	import("./NextWorkbench").then((m) => ({ default: m.NextWorkbench })),
);

export interface NextPlayViewProps {
	readonly storyId?: string;
	readonly active?: boolean;
	readonly initialWorkbenchTab?: WorkbenchTab;
}

export function NextPlayView({
	storyId: propStoryId,
	active = true,
	initialWorkbenchTab,
}: NextPlayViewProps = {}) {
	const params = useParams();
	const storyId = propStoryId ?? params.storyId ?? "";
	const toast = useToast();
	const {
		shellStore,
		composerStore,
		undoStack,
		setActiveStoryId,
		isMobile,
		isDesktop,
		stageMode,
		setStageMode,
		zenMode,
		setZenMode,
		entityUnderlines,
		setEntityUnderlines,
		appearance,
		playActionsRef,
	} = useNextShell();
	const shellSnap = useShellSnapshot();

	const session = usePlaySession({
		storyId,
		active,
		onActivateStory: setActiveStoryId,
	});

	const [branchOpen, setBranchOpen] = useState(false);
	const [comparePair, setComparePair] = useState<BranchComparePairState | null>(
		null,
	);
	const [typoOpen, setTypoOpen] = useState(false);
	const [heavyCardOpen, setHeavyCardOpen] = useState(false);
	const [companionOpen, setCompanionOpen] = useState(false);
	const [quickCard, setQuickCard] = useState<EntityQuickCardState | null>(null);
	const [versionNode, setVersionNode] = useState<StoryPathNode | null>(null);
	const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
	const [inlineEditNodeId, setInlineEditNodeId] = useState<string | null>(null);
	const [replaceSession, setReplaceSession] =
		useState<ReplaceSessionState | null>(null);
	const focusedNodeIdRef = useRef(focusedNodeId);
	focusedNodeIdRef.current = focusedNodeId;

	useEffect(() => {
		if (initialWorkbenchTab !== undefined) {
			shellStore.setWorkbenchTab(initialWorkbenchTab, true);
		}
	}, [initialWorkbenchTab, shellStore]);

	const actionCtx = useMemo<PlayActionContext>(
		() => ({
			storyId,
			paginator: session.paginator,
			undoStack,
			toast,
			getPath: () => session.pathDataRef.current,
			getSettings: () => session.settingsRef.current,
			setSettings: session.setSettings,
			isStreaming: () => session.isStreamingRef.current,
		}),
		[
			session.isStreamingRef,
			session.paginator,
			session.pathDataRef,
			session.setSettings,
			session.settingsRef,
			storyId,
			toast,
			undoStack,
		],
	);

	const entityMatcher = useMemo(
		() => compileEntityMatcher(session.entities, { minLength: 2 }),
		[session.entities],
	);
	const turnMode: WritingMode = session.settings?.turnMode ?? "fast";
	const nodes = session.pathState.data?.nodes ?? [];
	const headNodeId = session.pathState.data?.headNodeId ?? null;
	const lastPersistedUserText = useMemo(() => {
		for (let i = nodes.length - 1; i >= 0; i -= 1) {
			if (nodes[i]?.role === "user") return nodes[i]?.raw ?? null;
		}
		return null;
	}, [nodes]);
	const getUndoCount = () => undoStack.size(storyId);
	const undoCount = useSyncExternalStore(
		undoStack.subscribe,
		getUndoCount,
		getUndoCount,
	);

	const handleUndo = useCallback(async () => {
		const outcome = await undoStack.undo(storyId);
		if (outcome.ok) toast(`已撤销：${outcome.action.label}`);
		else if (outcome.reason !== "empty") toast(outcome.message);
	}, [storyId, toast, undoStack]);

	const handleSwitchHead = useCallback(
		(targetNodeId: string) =>
			void switchStoryHeadAction(actionCtx, targetNodeId),
		[actionCtx],
	);
	const handleChangeMode = useCallback(
		(nextMode: WritingMode) => void changeTurnModeAction(actionCtx, nextMode),
		[actionCtx],
	);
	const handleSaveInlineEdit = useCallback(
		async (node: StoryPathNode, nextText: string) => {
			const ok = await saveInlineEditAction(actionCtx, node, nextText);
			if (ok) setInlineEditNodeId(null);
		},
		[actionCtx],
	);
	const handleRunReplacePreview = useCallback(async () => {
		if (!replaceSession) return;
		setReplaceSession((prev) => (prev ? { ...prev, pending: true } : null));
		const replacement = await runReplacePreviewAction(
			actionCtx,
			replaceSession,
		);
		setReplaceSession((prev) =>
			prev
				? {
						...prev,
						previewNew: replacement ?? prev.previewNew,
						pending: false,
					}
				: null,
		);
	}, [actionCtx, replaceSession]);
	const handleAdoptReplace = useCallback(async () => {
		if (!replaceSession) return;
		if (replaceSession.previewNew === null) await handleRunReplacePreview();
		setReplaceSession(null);
		toast("已采纳局部改写新版本");
	}, [handleRunReplacePreview, replaceSession, toast]);
	const handleRerollLast = useCallback(
		(node: StoryPathNode) => void rerollLastFloorAction(actionCtx, node),
		[actionCtx],
	);
	const handleAddCandidate = useCallback(
		(node: StoryPathNode) => void addFloorCandidateAction(actionCtx, node),
		[actionCtx],
	);
	const handleToggleStateLock = useCallback(
		(item: {
			readonly path: readonly string[];
			readonly value: unknown;
			readonly nextLocked: boolean;
			readonly editRevision?: number;
		}) => toggleMemoryStateLockAction(actionCtx, item),
		[actionCtx],
	);

	const handleLongPressAction = useCallback(
		(
			node: StoryPathNode,
			action: "entities" | "replace" | "lock" | "fork" | "copy" | "continue",
		) => {
			if (action === "copy") {
				void navigator.clipboard?.writeText(node.raw);
				toast("已复制本楼正文");
			} else if (action === "entities" || action === "lock") {
				shellStore.setWorkbenchTab("memory", true);
			} else if (action === "fork") {
				shellStore.setWorkbenchTab("timeline", true);
			} else {
				setReplaceSession(
					buildReplaceSession(
						node,
						{ start: 0, end: node.raw.length, quote: node.raw.slice(0, 80) },
						{
							instruction: action === "continue" ? "从此处自然续写" : "",
							truncated: action === "continue",
						},
					),
				);
			}
		},
		[shellStore, toast],
	);

	const pushDirections = useMemo(
		() => extractPushDirections(session.direction),
		[session.direction],
	);

	useEffect(() => {
		playActionsRef.current = {
			setTurnMode: handleChangeMode,
			undo: () => void handleUndo(),
			stopGeneration: session.handleStop,
			editFocusedInline: () => {
				const target =
					focusedNodeIdRef.current ??
					session.pathDataRef.current?.nodes.at(-1)?.id ??
					null;
				if (target) setInlineEditNodeId(target);
			},
			fillDirection: (idx) => {
				const dir = session.directionRef.current?.pushDirections[idx];
				if (dir) composerStore.setText(dir.text);
			},
			isPushDirectionsVisible: () =>
				!session.isStreamingRef.current &&
				(session.directionRef.current?.pushDirections.length ?? 0) > 0,
		};
		return () => {
			playActionsRef.current = {};
		};
	}, [
		composerStore,
		handleChangeMode,
		handleUndo,
		playActionsRef,
		session.directionRef,
		session.handleStop,
		session.isStreamingRef,
		session.pathDataRef,
	]);

	const handleEntityClick = useCallback(
		(
			match: EntityTextMatch,
			coords: { readonly x: number; readonly y: number },
		) => setQuickCard({ match, x: coords.x, y: coords.y }),
		[],
	);
	const handleStartInlineEdit = useCallback(
		(node: StoryPathNode) => setInlineEditNodeId(node.id),
		[],
	);
	const handleCancelInlineEdit = useCallback(
		() => setInlineEditNodeId(null),
		[],
	);
	const handleStartReplace = useCallback(
		(
			node: StoryPathNode,
			range: {
				readonly start: number;
				readonly end: number;
				readonly quote: string;
			},
			truncated = false,
		) => setReplaceSession(buildReplaceSession(node, range, { truncated })),
		[],
	);
	const handleUpdateReplaceInstruction = useCallback(
		(instruction: string) =>
			setReplaceSession((prev) => (prev ? { ...prev, instruction } : null)),
		[],
	);
	const handleCancelReplace = useCallback(() => setReplaceSession(null), []);
	const handleOpenWorkbench = useCallback(
		() => shellStore.toggleWorkbench(),
		[shellStore],
	);
	const handleCloseWorkbench = useCallback(
		() => shellStore.setWorkbenchOpen(false),
		[shellStore],
	);
	const handleSelectWorkbenchTab = useCallback(
		(tab: Parameters<typeof shellStore.setWorkbenchTab>[0]) =>
			shellStore.setWorkbenchTab(tab, true),
		[shellStore],
	);
	const handleDirectPushDirection = useCallback(
		(text: string) => void session.runTurnStream({ text }),
		[session.runTurnStream],
	);
	const handlePush = useCallback(
		(push: TurnPushKind) => void session.runTurnStream({ text: "", push }),
		[session.runTurnStream],
	);
	const handleCancelQueue = useCallback(
		() => session.setQueuedMessage(null),
		[session.setQueuedMessage],
	);
	const handleToggleBranch = useCallback(() => setBranchOpen((v) => !v), []);
	const handleOpenCompare = useCallback(
		(leftNodeId: string, rightNodeId: string) =>
			setComparePair({ leftNodeId, rightNodeId }),
		[],
	);
	const handleCloseCompare = useCallback(() => setComparePair(null), []);
	const handleToggleHeavyCard = useCallback(
		() => setHeavyCardOpen((v) => !v),
		[],
	);
	const handleToggleCompanion = useCallback(
		() => setCompanionOpen((v) => !v),
		[],
	);
	const handleToggleTypo = useCallback(() => setTypoOpen((v) => !v), []);
	const handleToggleZen = useCallback(
		() => setZenMode(!zenMode),
		[setZenMode, zenMode],
	);
	const handleOpenInspector = useCallback(
		() => shellStore.setWorkbenchTab("inspector", true),
		[shellStore],
	);
	const handleOpenMemory = useCallback(
		() => shellStore.setWorkbenchTab("memory", true),
		[shellStore],
	);
	const handleCloseBranch = useCallback(() => setBranchOpen(false), []);
	const handleCloseTypo = useCallback(() => setTypoOpen(false), []);
	const handleCloseQuickCard = useCallback(() => setQuickCard(null), []);
	const handleCloseVersion = useCallback(() => setVersionNode(null), []);
	const handleLoadOlder = useCallback(
		() => void session.paginator.loadOlder(),
		[session.paginator],
	);
	const handleUndoClick = useCallback(() => void handleUndo(), [handleUndo]);

	const companionCast = useMemo(
		() =>
			(session.dock?.present ?? []).slice(0, 4).map((actor, idx) => ({
				characterId: actor.pageId ?? `actor-${idx}`,
				name: actor.name,
				expression: "neutral",
			})),
		[session.dock?.present],
	);
	const hasVisualAssets = useMemo(
		() => nodes.some((n) => n.images.length > 0),
		[nodes],
	);
	const hasVisualStage = hasVisualAssets || companionCast.length > 0;
	const lastFloor = nodes.at(-1) ?? null;

	return (
		<div
			className="next-play-layout"
			data-wb-open={isDesktop && shellSnap.workbenchOpen ? "true" : "false"}
			data-testid={NEXT_TESTIDS.playView}
		>
			<div className="next-play-column">
				<NextPlayTopbar
					title={session.title}
					canonInfo={session.direction?.canon ?? null}
					stageMode={stageMode}
					zenMode={zenMode}
					undoCount={undoCount}
					alertMessage={deriveHealthAlertText(session.health)}
					hasCardFrontend={session.hasCardFrontend}
					heavyCardOpen={heavyCardOpen}
					hasVisualStage={hasVisualStage}
					companionOpen={companionOpen}
					onToggleBranch={handleToggleBranch}
					onSetStageMode={setStageMode}
					onToggleZen={handleToggleZen}
					onToggleHeavyCard={handleToggleHeavyCard}
					onToggleCompanion={handleToggleCompanion}
					onToggleTypo={handleToggleTypo}
					onUndo={handleUndoClick}
					onToggleWorkbench={handleOpenWorkbench}
					onOpenInspector={handleOpenInspector}
				/>

				<main className="next-prose-stage" data-stage={stageMode}>
					<NextCompanionStageSlot
						open={companionOpen && hasVisualStage}
						sceneTitle={session.title}
						cast={companionCast}
						hasVisualAssets={hasVisualAssets}
						lastFloorRaw={lastFloor?.raw ?? null}
					/>
					<ErrorNotice error={session.loadError ?? session.pathState.error} />
					{session.pathState.data?.hasMore ? (
						<div className="next-row" style={{ justifyContent: "center" }}>
							<button
								type="button"
								className="next-btn"
								disabled={session.pathState.loadingOlder}
								onClick={handleLoadOlder}
							>
								{session.pathState.loadingOlder
									? "加载更早楼层…"
									: "加载更早楼层"}
							</button>
						</div>
					) : null}

					<NextFloorList
						nodes={nodes}
						floorMetaById={session.floorMetaById}
						entityMatcher={entityMatcher}
						entityUnderlines={entityUnderlines}
						stageMode={stageMode}
						userAvatarUrl={appearance.avatarDataUrl}
						isMobile={isMobile}
						focusedNodeId={focusedNodeId}
						inlineEditNodeId={inlineEditNodeId}
						replaceSession={replaceSession}
						onFocusNode={setFocusedNodeId}
						onEntityClick={handleEntityClick}
						onOpenVersions={setVersionNode}
						onRerollLast={handleRerollLast}
						onAddCandidate={handleAddCandidate}
						onStartInlineEdit={handleStartInlineEdit}
						onSaveInlineEdit={handleSaveInlineEdit}
						onCancelInlineEdit={handleCancelInlineEdit}
						onStartReplace={handleStartReplace}
						onUpdateReplaceInstruction={handleUpdateReplaceInstruction}
						onRunReplacePreview={handleRunReplacePreview}
						onAdoptReplace={handleAdoptReplace}
						onCancelReplace={handleCancelReplace}
						onLongPressAction={handleLongPressAction}
					/>

					<NextStreamingSection
						streamingStore={session.streamingStore}
						lastPersistedUserText={lastPersistedUserText}
					/>

					<NextPushDirectionsTail
						composerStore={composerStore}
						items={pushDirections}
						visible={!session.isStreaming}
						onDirectSend={handleDirectPushDirection}
					/>
				</main>

				{session.showScrollPill ? (
					<button
						type="button"
						className="next-scroll-pill"
						data-testid={NEXT_TESTIDS.scrollLockPill}
						onClick={session.handleJumpBottom}
					>
						↓ 正在落笔
					</button>
				) : null}

				<NextPlayComposer
					composerStore={composerStore}
					streamingStore={session.streamingStore}
					turnMode={turnMode}
					isMobile={isMobile}
					queuedMessage={session.queuedMessage}
					onSend={session.runTurnStream}
					onQueue={session.setQueuedMessage}
					onCancelQueue={handleCancelQueue}
					onSteer={session.handleSteer}
					onStop={session.handleStop}
					onPush={handlePush}
					onChangeMode={handleChangeMode}
					onOpenWorkbench={handleOpenWorkbench}
				/>
			</div>

			<Suspense fallback={null}>
				<NextWorkbench
					storyId={storyId}
					storyTitle={session.title}
					headNodeId={headNodeId}
					open={shellSnap.workbenchOpen}
					activeTab={shellSnap.workbenchTab}
					isDesktop={isDesktop}
					isStreaming={session.isStreaming}
					settings={session.settings}
					direction={session.direction}
					onClose={handleCloseWorkbench}
					onSelectTab={handleSelectWorkbenchTab}
					onSwitchHead={handleSwitchHead}
					onChangeMode={handleChangeMode}
					onToggleStateLock={handleToggleStateLock}
				/>
			</Suspense>

			<NextHeavyCardSlot
				storyId={storyId}
				title={session.title}
				active={active}
				open={heavyCardOpen}
				rawProseText={lastFloor?.raw ?? ""}
				onClose={() => setHeavyCardOpen(false)}
			/>

			<NextPlayModals
				storyId={storyId}
				branchOpen={branchOpen}
				comparePair={comparePair}
				typoOpen={typoOpen}
				entityUnderlines={entityUnderlines}
				quickCard={quickCard}
				versionNode={versionNode}
				onCloseBranch={handleCloseBranch}
				onOpenCompare={handleOpenCompare}
				onCloseCompare={handleCloseCompare}
				onCloseTypo={handleCloseTypo}
				onToggleEntityUnderlines={setEntityUnderlines}
				onCloseQuickCard={handleCloseQuickCard}
				onOpenMemory={handleOpenMemory}
				onCloseVersion={handleCloseVersion}
				onSelectHead={handleSwitchHead}
			/>
		</div>
	);
}
