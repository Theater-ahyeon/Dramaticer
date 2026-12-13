import type { StoryPathNode } from "@dramaticer/protocol";
import { useCallback, useRef, useState } from "react";
import type {
	AssistantSummary,
	PendingAssistantPrompt,
} from "../assistant/AssistantDrawer";
import type { EntityTextMatch } from "../lib/entity-matcher";
import type { ReplaceSessionState } from "./NextFloorList";
import type {
	BranchComparePairState,
	DagDrawerState,
	EntityQuickCardState,
} from "./NextPlayOverlays";
import {
	type PlayActionContext,
	runReplacePreviewAction,
} from "./play-actions";

/** 故事页浮层、助手抽屉与局部编辑状态。 */
export function usePlayCockpitState() {
	const [branchOpen, setBranchOpen] = useState(false);
	const [comparePair, setComparePair] = useState<BranchComparePairState | null>(
		null,
	);
	const [dagDrawer, setDagDrawer] = useState<DagDrawerState>({
		open: false,
		initialNodeId: null,
		initialMode: "inspect",
	});
	const [typoOpen, setTypoOpen] = useState(false);
	const [heavyCardOpen, setHeavyCardOpen] = useState(false);
	const [companionOpen, setCompanionOpen] = useState(false);
	const [quickCard, setQuickCard] = useState<EntityQuickCardState | null>(null);
	const [versionNode, setVersionNode] = useState<StoryPathNode | null>(null);
	const [assistantOpen, setAssistantOpen] = useState(false);
	const [assistantBadgeCount, setAssistantBadgeCount] = useState(0);
	const [pendingAssistantPrompt, setPendingAssistantPrompt] =
		useState<PendingAssistantPrompt | null>(null);
	const [quickRepliesVersion, setQuickRepliesVersion] = useState(0);
	const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
	const [inlineEditNodeId, setInlineEditNodeId] = useState<string | null>(null);
	const [replaceSession, setReplaceSession] =
		useState<ReplaceSessionState | null>(null);
	const focusedNodeIdRef = useRef(focusedNodeId);
	focusedNodeIdRef.current = focusedNodeId;
	const promptSeqRef = useRef(0);

	const openAssistant = useCallback((prompt?: string) => {
		if (prompt?.trim()) {
			setPendingAssistantPrompt({
				seq: ++promptSeqRef.current,
				text: prompt.trim(),
			});
		}
		setAssistantOpen(true);
	}, []);
	const closeAssistant = useCallback(() => setAssistantOpen(false), []);
	const toggleAssistant = useCallback(() => setAssistantOpen((v) => !v), []);
	const handleAssistantSummary = useCallback((summary: AssistantSummary) => {
		setAssistantBadgeCount(summary.pendingActions);
	}, []);
	const handleConsumedPrompt = useCallback((seq: number) => {
		setPendingAssistantPrompt((prev) => (prev?.seq === seq ? null : prev));
	}, []);
	const bumpQuickRepliesVersion = useCallback(
		() => setQuickRepliesVersion((v) => v + 1),
		[],
	);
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
	const handleUpdateReplaceInstruction = useCallback(
		(instruction: string) =>
			setReplaceSession((prev) => (prev ? { ...prev, instruction } : null)),
		[],
	);
	const handleCancelReplace = useCallback(() => setReplaceSession(null), []);
	const runReplacePreview = useCallback(
		async (ctx: PlayActionContext) => {
			if (!replaceSession) return;
			setReplaceSession((prev) => (prev ? { ...prev, pending: true } : null));
			const replacement = await runReplacePreviewAction(ctx, replaceSession);
			setReplaceSession((prev) =>
				prev
					? {
							...prev,
							previewNew: replacement ?? prev.previewNew,
							pending: false,
						}
					: null,
			);
		},
		[replaceSession],
	);
	const adoptReplace = useCallback(
		async (ctx: PlayActionContext) => {
			if (!replaceSession) return;
			if (replaceSession.previewNew === null) {
				await runReplacePreview(ctx);
			}
			setReplaceSession(null);
			ctx.toast("已采纳局部改写新版本");
		},
		[replaceSession, runReplacePreview],
	);
	const handleOpenCompare = useCallback(
		(leftNodeId: string, rightNodeId: string) =>
			setComparePair({ leftNodeId, rightNodeId }),
		[],
	);
	const openDag = useCallback(
		(
			nodeId: string | null = null,
			mode: "inspect" | "compare" | "replay" = "inspect",
		) =>
			setDagDrawer({
				open: true,
				initialNodeId: nodeId,
				initialMode: mode,
			}),
		[],
	);
	const closeDag = useCallback(
		() => setDagDrawer((prev) => (prev.open ? { ...prev, open: false } : prev)),
		[],
	);
	const handleOpenDagAtNode = useCallback(
		(
			node: StoryPathNode,
			intent: "inspect" | "compare" | "replay" = "inspect",
		) =>
			setDagDrawer({
				open: true,
				initialNodeId: node.id,
				initialMode: intent,
			}),
		[],
	);

	return {
		branchOpen,
		setBranchOpen,
		comparePair,
		setComparePair,
		dagDrawer,
		openDag,
		closeDag,
		handleOpenDagAtNode,
		typoOpen,
		setTypoOpen,
		heavyCardOpen,
		setHeavyCardOpen,
		companionOpen,
		setCompanionOpen,
		quickCard,
		setQuickCard,
		versionNode,
		setVersionNode,
		assistantOpen,
		assistantBadgeCount,
		pendingAssistantPrompt,
		quickRepliesVersion,
		focusedNodeId,
		setFocusedNodeId,
		focusedNodeIdRef,
		inlineEditNodeId,
		setInlineEditNodeId,
		replaceSession,
		setReplaceSession,
		openAssistant,
		closeAssistant,
		toggleAssistant,
		handleAssistantSummary,
		handleConsumedPrompt,
		bumpQuickRepliesVersion,
		handleEntityClick,
		handleStartInlineEdit,
		handleCancelInlineEdit,
		handleUpdateReplaceInstruction,
		handleCancelReplace,
		runReplacePreview,
		adoptReplace,
		handleOpenCompare,
	};
}
