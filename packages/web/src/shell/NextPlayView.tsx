import type { StoryPathNode, WritingMode } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useMemo,
	useSyncExternalStore,
} from "react";
import { useParams } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { compileEntityMatcher } from "../lib/entity-matcher";
import {
	resolvePlayModuleState,
	resolveServerModuleState,
} from "../lib/on-demand-modules";
import type { WorkbenchTab } from "../lib/shell-store";
import { useToast } from "../lib/toast";
import { StorySandboxContextProvider } from "../sandbox/story-sandbox-context";
import { NextFloorList } from "./NextFloorList";
import { NextOpeningCandidates } from "./NextOpeningCandidates";
import { NextPlayComposer } from "./NextPlayComposer";
import { NextPlayModals, NextPushDirectionsTail } from "./NextPlayOverlays";
import {
	NextCompanionStageSlot,
	NextHeavyCardSlot,
	NextStagePanelHudSlot,
	useStoryFloorRenders,
	useVisualStageRuntime,
} from "./NextPlayStageExtras";
import { NextPlayTopbar } from "./NextPlayTopbar";
import { NextStreamingSection } from "./NextStreamingSection";
import { useNextShell, useShellSnapshot } from "./next-context";
import { usePlayAces } from "./next-play-aces";
import {
	type PlayActionContext,
	addFloorCandidateAction,
	buildReplaceSession,
	changeTurnModeAction,
	executeLongPressAction,
	extractPushDirections,
	resolveFocusTarget,
	retractLastFloorAction,
	saveInlineEditAction,
	swipeCandidate,
	switchFloorCandidateAction,
	switchStoryHeadAction,
	toggleMemoryStateLockAction,
} from "./play-actions";
import { type TurnPushKind, deriveHealthAlertText } from "./play-controller";
import { NEXT_TESTIDS } from "./testids";
import { usePlayCockpitState } from "./usePlayCockpitState";
import { usePlayRpExtensions } from "./usePlayRpExtensions";
import { usePlaySession } from "./usePlaySession";

const NextWorkbench = lazy(() =>
	import("./NextWorkbench").then((m) => ({ default: m.NextWorkbench })),
);

export interface NextPlayViewProps {
	readonly storyId?: string;
	readonly active?: boolean;
	readonly initialWorkbenchTab?: WorkbenchTab;
	readonly capabilities?: readonly string[];
}

export function NextPlayView({
	storyId: propStoryId,
	active = true,
	initialWorkbenchTab,
	capabilities,
}: NextPlayViewProps = {}) {
	const params = useParams();
	const storyId = propStoryId ?? params.storyId ?? "";
	const toast = useToast();
	const shell = useNextShell();
	const { shellStore, composerStore, undoStack, playActionsRef } = shell;
	const shellSnap = useShellSnapshot();

	const session = usePlaySession({
		storyId,
		active,
		onActivateStory: shell.setActiveStoryId,
	});
	const cockpit = usePlayCockpitState();
	const { setInlineEditNodeId, setReplaceSession, openAssistant } = cockpit;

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
			getPath: session.getPath,
			getSettings: session.getSettings,
			setSettings: session.setSettings,
			isStreaming: session.getIsStreaming,
			streamingStore: session.streamingStore,
			onFloorMeta: session.onFloorMeta,
			beginStreamAbort: session.beginStreamAbort,
			endStreamAbort: session.endStreamAbort,
		}),
		[storyId, toast, undoStack, session],
	);

	const turnMode: WritingMode = session.settings?.turnMode ?? "fast";
	const nodes = session.pathState.data?.nodes ?? [];
	const headNodeId = session.pathState.data?.headNodeId ?? null;
	const aces = usePlayAces({
		storyId,
		active,
		headNodeId,
		nodes,
		floorMetaById: session.floorMetaById,
		settings: session.settings,
		capabilities,
		sessionStagePanelEnabled: session.stagePanelEnabled,
		quickCard: cockpit.quickCard,
		setQuickCard: cockpit.setQuickCard,
	});
	const entityMatcher = useMemo(
		() =>
			compileEntityMatcher(
				[...session.entities, ...aces.codexMatchableEntities],
				{ minLength: 2 },
			),
		[session.entities, aces.codexMatchableEntities],
	);
	const lastPersistedUserText = useMemo(
		() => [...nodes].reverse().find((n) => n.role === "user")?.raw ?? null,
		[nodes],
	);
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
			if (await saveInlineEditAction(actionCtx, node, nextText)) {
				setInlineEditNodeId(null);
			}
		},
		[actionCtx, setInlineEditNodeId],
	);
	const handleRunReplacePreview = useCallback(
		() => void cockpit.runReplacePreview(actionCtx),
		[actionCtx, cockpit],
	);
	const handleAdoptReplace = useCallback(
		() => void cockpit.adoptReplace(actionCtx),
		[actionCtx, cockpit],
	);
	const handleAddCandidate = useCallback(
		(node: StoryPathNode) => void addFloorCandidateAction(actionCtx, node),
		[actionCtx],
	);
	const handleRetractLast = useCallback(
		(node: StoryPathNode) => void retractLastFloorAction(actionCtx, node),
		[actionCtx],
	);
	const handleToggleStateLock = useCallback(
		(item: Parameters<typeof toggleMemoryStateLockAction>[1]) =>
			toggleMemoryStateLockAction(actionCtx, item),
		[actionCtx],
	);
	const handleLongPressAction = (
		node: StoryPathNode,
		action: "entities" | "replace" | "lock" | "fork" | "copy" | "continue",
	) =>
		executeLongPressAction(node, action, {
			openTab: (tab) => shellStore.setWorkbenchTab(tab, true),
			toast,
			setReplaceSession,
		});
	const pushDirections = useMemo(
		() => extractPushDirections(session.direction),
		[session.direction],
	);

	const focusTarget = () =>
		resolveFocusTarget(
			session.pathDataRef.current?.nodes,
			cockpit.focusedNodeIdRef.current,
		);
	// biome-ignore lint/correctness/useExhaustiveDependencies: 动作表每次渲染重建，只读 ref 与稳定句柄
	useEffect(() => {
		playActionsRef.current = {
			setTurnMode: handleChangeMode,
			undo: () => void handleUndo(),
			stopGeneration: session.handleStop,
			editFocusedInline: () => {
				const target = focusTarget();
				if (target) setInlineEditNodeId(target.id);
			},
			swipeFocused: (delta) => swipeCandidate(actionCtx, focusTarget(), delta),
			fillDirection: (idx) => {
				const dir = session.directionRef.current?.pushDirections[idx];
				if (dir) composerStore.setText(dir.text);
			},
			isPushDirectionsVisible: () =>
				!session.isStreamingRef.current &&
				(session.directionRef.current?.pushDirections.length ?? 0) > 0,
			openAssistant,
		};
		return () => {
			playActionsRef.current = {};
		};
	}, [
		actionCtx,
		composerStore,
		cockpit.focusedNodeIdRef,
		handleChangeMode,
		handleUndo,
		openAssistant,
		playActionsRef,
		session,
		setInlineEditNodeId,
	]);

	const handleStartReplace = useCallback(
		(
			node: StoryPathNode,
			range: Parameters<typeof buildReplaceSession>[1],
			truncated = false,
		) => setReplaceSession(buildReplaceSession(node, range, { truncated })),
		[setReplaceSession],
	);
	const handleOpenWorkbench = useCallback(
		() => shellStore.toggleWorkbench(),
		[shellStore],
	);
	const handleDirectPushDirection = useCallback(
		(text: string) => void session.runTurnStream({ text }),
		[session.runTurnStream],
	);
	const handleChooseOption = useCallback(
		(nodeId: string, text: string) => {
			void api.recordChoice(nodeId, { text }).catch((err: unknown) => {
				toast(err instanceof Error ? err.message : "记录选项失败");
			});
			void session.runTurnStream({ text });
		},
		[session.runTurnStream, toast],
	);
	const handleFloorsMutated = useCallback(
		() => void session.paginator.reload(),
		[session.paginator],
	);
	const handlePush = useCallback(
		(push: TurnPushKind) => void session.runTurnStream({ text: "", push }),
		[session.runTurnStream],
	);

	const stageModInput = {
		capabilities,
		settings: session.settings,
		plugins: session.plugins,
		storyId,
	};
	const visualStageEnabled =
		resolvePlayModuleState("native.visual-stage", stageModInput) === "enabled";
	const serverVisualStageEnabled =
		resolveServerModuleState("native.visual-stage", session.plugins) ===
		"enabled";
	const canonEnabled =
		resolvePlayModuleState("native.canon", {
			...stageModInput,
			hasServerCanonBinding: (session.direction?.canon ?? null) !== null,
		}) === "enabled";
	const visibleCanonInfo = canonEnabled
		? (session.direction?.canon ?? null)
		: null;
	const visualStage = useVisualStageRuntime({
		storyId,
		headNodeId,
		active,
		visualStageEnabled,
		nodes,
		present: session.dock?.present ?? [],
	});
	const { floorRendersById, sandboxPolicy } = useStoryFloorRenders(
		storyId,
		active,
		session.hasCardFrontend,
		nodes,
	);
	const rp = usePlayRpExtensions({
		storyId,
		active,
		nodes,
		title: session.title,
		settings: session.settings,
		dock: session.dock,
		cast: visualStage.cast,
		actionCtx,
		getPath: session.getPath,
		getIsStreaming: session.getIsStreaming,
		seedPath: session.paginator.seed,
		toast,
	});

	return (
		<StorySandboxContextProvider storyId={storyId}>
			<div
				className="next-play-layout"
				data-wb-open={
					shell.isDesktop && shellSnap.workbenchOpen ? "true" : "false"
				}
				data-testid={NEXT_TESTIDS.playView}
			>
				<div className="next-play-column">
					<NextPlayTopbar
						storyId={storyId}
						settings={session.settings}
						title={session.title}
						canonInfo={visibleCanonInfo}
						stageMode={shell.stageMode}
						zenMode={shell.zenMode}
						undoCount={undoCount}
						alertMessage={deriveHealthAlertText(session.health)}
						isMobile={shell.isMobile}
						active={active}
						hasCardFrontend={session.hasCardFrontend}
						heavyCardOpen={cockpit.heavyCardOpen}
						hasVisualStage={visualStage.hasVisualStage}
						companionOpen={cockpit.companionOpen}
						assistantOpen={cockpit.assistantOpen}
						assistantBadgeCount={cockpit.assistantBadgeCount}
						cacheStats={aces.cacheStats}
						onToggleBranch={() => cockpit.setBranchOpen((v) => !v)}
						onSetStageMode={shell.setStageMode}
						onToggleZen={() => shell.setZenMode(!shell.zenMode)}
						onToggleHeavyCard={() => cockpit.setHeavyCardOpen((v) => !v)}
						onToggleCompanion={() => cockpit.setCompanionOpen((v) => !v)}
						onToggleTypo={() => cockpit.setTypoOpen((v) => !v)}
						onUndo={() => void handleUndo()}
						onToggleWorkbench={handleOpenWorkbench}
						onOpenInspector={() =>
							shellStore.setWorkbenchTab("inspector", true)
						}
						onOpenAssistant={() => openAssistant()}
						onSettingsUpdated={session.setSettings}
					/>
					<NextStagePanelHudSlot
						storyId={storyId}
						headNodeId={headNodeId}
						enabled={aces.stagePanelEnabled}
						active={active}
					/>

					<main className="next-prose-stage" data-stage={shell.stageMode}>
						<NextCompanionStageSlot
							open={cockpit.companionOpen && visualStage.hasVisualStage}
							visualStageEnabled={visualStageEnabled}
							serverVisualStageEnabled={serverVisualStageEnabled}
							storyId={storyId}
							headNodeId={headNodeId}
							nodes={nodes}
							settings={session.settings}
							sceneTitle={session.title}
							sceneMood={visualStage.sceneMood}
							backgroundUrl={visualStage.backgroundUrl}
							cast={visualStage.cast}
							hasVisualAssets={visualStage.hasVisualAssets}
							lastFloorRaw={nodes.at(-1)?.raw ?? null}
							onSettingsUpdated={session.setSettings}
							onFloorsMutated={handleFloorsMutated}
							onStageUpdated={visualStage.setStageState}
						/>
						<ErrorNotice error={session.loadError ?? session.pathState.error} />
						{session.pathState.data?.hasMore ? (
							<div className="next-row" style={{ justifyContent: "center" }}>
								<button
									type="button"
									className="next-btn"
									data-testid={NEXT_TESTIDS.floorWindowLoadOlderBtn}
									disabled={session.pathState.loadingOlder}
									onClick={() => void session.paginator.loadOlder()}
								>
									{session.pathState.loadingOlder
										? "加载更早楼层…"
										: "加载更早楼层"}
								</button>
							</div>
						) : null}

						{rp.greetings?.atOpening ? (
							<NextOpeningCandidates
								storyId={storyId}
								active={active}
								onPicked={(path) => session.paginator.seed(storyId, path)}
							/>
						) : null}
						<NextFloorList
							nodes={nodes}
							floorMetaById={session.floorMetaById}
							entityMatcher={entityMatcher}
							entityUnderlines={shell.entityUnderlines}
							stageMode={shell.stageMode}
							userAvatarUrl={shell.appearance.avatarDataUrl}
							assistantName={rp.assistantName}
							assistantAvatarUrl={rp.assistantAvatarUrl}
							speakerAvatars={rp.speakerAvatars}
							greetings={rp.greetings}
							greetingBusy={rp.greetingBusy}
							onChooseGreeting={(idx) => void rp.handleChooseGreeting(idx)}
							isMobile={shell.isMobile}
							focusedNodeId={cockpit.focusedNodeId}
							inlineEditNodeId={cockpit.inlineEditNodeId}
							replaceSession={cockpit.replaceSession}
							storyId={storyId}
							active={active}
							headNodeId={headNodeId}
							headRevision={session.pathState.data?.headRevision}
							isStreaming={session.isStreaming}
							floorRendersById={floorRendersById}
							sandboxPolicy={sandboxPolicy}
							onFocusNode={cockpit.setFocusedNodeId}
							onEntityClick={cockpit.handleEntityClick}
							onEntityHover={aces.handleEntityHover}
							onEntityHoverLeave={aces.handleEntityHoverLeave}
							onOpenVersions={cockpit.setVersionNode}
							onSwitchCandidate={(node, delta) =>
								void switchFloorCandidateAction(actionCtx, node, delta)
							}
							onOpenDagAtNode={cockpit.handleOpenDagAtNode}
							onSendMessage={handleDirectPushDirection}
							onChooseOption={handleChooseOption}
							onFillInput={(text) => composerStore.setText(text)}
							onFloorsMutated={handleFloorsMutated}
							onRerollLast={(n, r, c) => void rp.handleRerollLast(n, r, c)}
							onAddCandidate={handleAddCandidate}
							onRetractLast={handleRetractLast}
							onStartInlineEdit={cockpit.handleStartInlineEdit}
							onSaveInlineEdit={handleSaveInlineEdit}
							onCancelInlineEdit={cockpit.handleCancelInlineEdit}
							onStartReplace={handleStartReplace}
							onUpdateReplaceInstruction={
								cockpit.handleUpdateReplaceInstruction
							}
							onRunReplacePreview={handleRunReplacePreview}
							onAdoptReplace={handleAdoptReplace}
							onCancelReplace={cockpit.handleCancelReplace}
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
						storyId={storyId}
						cardId={session.cardId}
						active={active}
						canonEnabled={canonEnabled}
						canonInfo={visibleCanonInfo}
						headNodeId={headNodeId}
						onCanonUpdated={handleFloorsMutated}
						quickRepliesVersion={cockpit.quickRepliesVersion}
						composerStore={composerStore}
						streamingStore={session.streamingStore}
						turnMode={turnMode}
						isMobile={shell.isMobile}
						queuedMessage={session.queuedMessage}
						onSend={session.runTurnStream}
						onQueue={session.setQueuedMessage}
						onCancelQueue={() => session.setQueuedMessage(null)}
						onSteer={session.handleSteer}
						onStop={session.handleStop}
						onPush={handlePush}
						onChangeMode={handleChangeMode}
						onOpenWorkbench={handleOpenWorkbench}
						onOpenAssistant={openAssistant}
					/>
				</div>

				<Suspense fallback={null}>
					<NextWorkbench
						storyId={storyId}
						storyTitle={session.title}
						headNodeId={headNodeId}
						open={shellSnap.workbenchOpen}
						activeTab={shellSnap.workbenchTab}
						isDesktop={shell.isDesktop}
						isStreaming={session.isStreaming}
						settings={session.settings}
						direction={session.direction}
						plugins={session.plugins}
						serverVisualStageEnabled={serverVisualStageEnabled}
						onClose={() => shellStore.setWorkbenchOpen(false)}
						onSelectTab={(tab) => shellStore.setWorkbenchTab(tab, true)}
						onSwitchHead={handleSwitchHead}
						onChangeMode={handleChangeMode}
						onToggleStateLock={handleToggleStateLock}
						onOpenAssistant={() => openAssistant()}
						onOpenDag={cockpit.openDag}
						onSettingsUpdated={session.setSettings}
						onQuickRepliesMutated={cockpit.bumpQuickRepliesVersion}
					/>
				</Suspense>
				<NextHeavyCardSlot
					storyId={storyId}
					title={session.title}
					active={active}
					open={cockpit.heavyCardOpen}
					hasCardFrontend={session.hasCardFrontend}
					firstFloorRaw={nodes[0]?.raw ?? ""}
					totalFloors={nodes.length}
					hasFirstFloorFrame={Boolean(
						nodes[0] && floorRendersById.get(nodes[0].id)?.html,
					)}
					onClose={() => cockpit.setHeavyCardOpen(false)}
					onSendMessage={handleDirectPushDirection}
					onFillInput={composerStore.setText}
				/>
				<NextPlayModals
					storyId={storyId}
					active={active}
					branchOpen={cockpit.branchOpen}
					comparePair={cockpit.comparePair}
					dagDrawer={cockpit.dagDrawer}
					headRevision={session.pathState.data?.headRevision}
					typoOpen={cockpit.typoOpen}
					entityUnderlines={shell.entityUnderlines}
					quickCard={cockpit.quickCard}
					quickCardDetail={aces.quickCardDetail}
					versionNode={cockpit.versionNode}
					assistantOpen={cockpit.assistantOpen}
					pendingAssistantPrompt={cockpit.pendingAssistantPrompt}
					onCloseBranch={() => cockpit.setBranchOpen(false)}
					onOpenCompare={cockpit.handleOpenCompare}
					onCloseCompare={() => cockpit.setComparePair(null)}
					onOpenDag={cockpit.openDag}
					onCloseDag={cockpit.closeDag}
					onRefreshStory={handleFloorsMutated}
					onCloseTypo={() => cockpit.setTypoOpen(false)}
					onToggleEntityUnderlines={shell.setEntityUnderlines}
					onCloseQuickCard={() => cockpit.setQuickCard(null)}
					onMouseEnterQuickCard={aces.cancelHoverClose}
					onMouseLeaveQuickCard={aces.handleEntityHoverLeave}
					onOpenMemory={() => shellStore.setWorkbenchTab("memory", true)}
					onCloseVersion={() => cockpit.setVersionNode(null)}
					onSelectHead={handleSwitchHead}
					onToggleAssistant={cockpit.toggleAssistant}
					onCloseAssistant={cockpit.closeAssistant}
					onAssistantSummaryChange={cockpit.handleAssistantSummary}
					onPendingAssistantPromptConsumed={cockpit.handleConsumedPrompt}
					onAssistantApplied={handleFloorsMutated}
				/>
			</div>
		</StorySandboxContextProvider>
	);
}
