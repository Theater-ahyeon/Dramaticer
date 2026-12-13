import type {
	FloorMetaView,
	KnowledgeView,
	StoryMemoryView,
	StoryPathNode,
	StorySettings,
	WorldCodexView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { EntityTextMatch } from "../lib/entity-matcher";
import type { EntityQuickCardState } from "./NextPlayOverlays";
import {
	type CodexQuickCardDetail,
	type TopbarCacheStats,
	deriveLatestCacheStats,
	extractCodexDetails,
	normName,
} from "./next-aces-helpers";

export {
	type CodexQuickCardDetail,
	type TopbarCacheStats,
	deriveLatestCacheStats,
	extractCodexDetails,
};

export function usePlayAces(opts: {
	readonly storyId: string;
	readonly active: boolean;
	readonly headNodeId: string | null;
	readonly nodes: readonly StoryPathNode[];
	readonly floorMetaById: ReadonlyMap<string, FloorMetaView>;
	readonly settings: StorySettings | null;
	readonly capabilities?: readonly string[];
	readonly sessionStagePanelEnabled?: boolean;
	readonly quickCard: EntityQuickCardState | null;
	readonly setQuickCard: (next: EntityQuickCardState | null) => void;
}) {
	const {
		storyId,
		active,
		headNodeId,
		nodes,
		floorMetaById,
		settings,
		capabilities,
		sessionStagePanelEnabled = false,
		quickCard,
		setQuickCard,
	} = opts;
	const [codex, setCodex] = useState<WorldCodexView | null>(null);
	const [memory, setMemory] = useState<StoryMemoryView | null>(null);
	const [knowledgeByWho, setKnowledgeByWho] = useState<
		ReadonlyMap<string, KnowledgeView>
	>(() => new Map());
	const [cardLoading, setCardLoading] = useState(false);
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const loadedKeyRef = useRef<string>("");
	const scopeKey = `${storyId}::${headNodeId ?? ""}`;
	const prevScopeRef = useRef<string>(scopeKey);

	const cancelHoverClose = useCallback(() => {
		if (closeTimerRef.current !== null) {
			clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
	}, []);
	useEffect(() => {
		if (!active) cancelHoverClose();
		return cancelHoverClose;
	}, [active, cancelHoverClose]);
	useEffect(() => {
		if (prevScopeRef.current === scopeKey) return;
		prevScopeRef.current = scopeKey;
		loadedKeyRef.current = "";
		setCodex(null);
		setMemory(null);
		setKnowledgeByWho(new Map());
	}, [scopeKey]);

	const cacheStats = useMemo(
		() => deriveLatestCacheStats(nodes, floorMetaById),
		[nodes, floorMetaById],
	);
	const stagePanelEnabled = useMemo(() => {
		const override =
			settings?.pluginOverrides?.switches?.["native.stage-panel"];
		if (typeof override === "boolean") return override;
		if (capabilities?.includes("native.stage-panel") === true) return true;
		return sessionStagePanelEnabled;
	}, [capabilities, sessionStagePanelEnabled, settings]);

	useEffect(() => {
		if (!active || !storyId || quickCard === null) return;
		const who = quickCard.match.entityName;
		const needBase = loadedKeyRef.current !== scopeKey;
		const needWho = !knowledgeByWho.has(normName(who));
		if (!needBase && !needWho) return;
		let cancelled = false;
		setCardLoading(true);
		void Promise.allSettled([
			needBase ? api.getCodex(storyId) : Promise.resolve(codex),
			needBase ? api.getStoryMemory(storyId) : Promise.resolve(memory),
			needWho
				? api.getKnowledge(storyId, {
						who,
						...(headNodeId ? { nodeId: headNodeId } : {}),
					})
				: Promise.resolve(null),
		])
			.then(([codexRes, memRes, knowRes]) => {
				if (cancelled) return;
				loadedKeyRef.current = scopeKey;
				if (needBase && codexRes.status === "fulfilled" && codexRes.value)
					setCodex(codexRes.value);
				if (needBase && memRes.status === "fulfilled" && memRes.value)
					setMemory(memRes.value);
				if (knowRes.status === "fulfilled" && knowRes.value) {
					setKnowledgeByWho((prev) =>
						new Map(prev).set(normName(who), knowRes.value as KnowledgeView),
					);
				}
			})
			.finally(() => {
				if (!cancelled) setCardLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [
		active,
		codex,
		headNodeId,
		knowledgeByWho,
		memory,
		quickCard,
		scopeKey,
		storyId,
	]);

	const handleEntityHover = useCallback(
		(
			match: EntityTextMatch,
			coords: { readonly x: number; readonly y: number },
		) => {
			cancelHoverClose();
			setQuickCard({ match, x: coords.x, y: coords.y });
		},
		[cancelHoverClose, setQuickCard],
	);
	const handleEntityHoverLeave = useCallback(() => {
		cancelHoverClose();
		closeTimerRef.current = setTimeout(() => {
			closeTimerRef.current = null;
			setQuickCard(null);
		}, 180);
	}, [cancelHoverClose, setQuickCard]);

	const quickCardDetail = useMemo<CodexQuickCardDetail | null>(() => {
		if (quickCard === null) return null;
		return extractCodexDetails({
			card: quickCard,
			codex,
			memory,
			knowledge:
				knowledgeByWho.get(normName(quickCard.match.entityName)) ?? null,
			loading: cardLoading,
		});
	}, [cardLoading, codex, knowledgeByWho, memory, quickCard]);

	const codexMatchableEntities = useMemo(() => {
		if (!codex) return [];
		return codex.profiles.map((p) => ({
			id: p.entityId,
			name: p.name,
			aliases: p.aliases,
			kind: "character" as const,
		}));
	}, [codex]);

	return {
		cacheStats,
		stagePanelEnabled,
		quickCardDetail,
		codexMatchableEntities,
		handleEntityHover,
		handleEntityHoverLeave,
		cancelHoverClose,
	};
}
