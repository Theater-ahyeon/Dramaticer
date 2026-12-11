import type { ServerEventPayload } from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { assistantApi } from "../api/assistant";
import type { AssistantSummary } from "../assistant/AssistantDrawer";
import { useServerEvents } from "./useServerEvents";
import { peekBootstrapAssistantSummary } from "./useStoryBootstrap";

const EMPTY: AssistantSummary = {
	running: false,
	failed: false,
	pendingActions: 0,
	conversationId: null,
};

async function fetchSummary(storyId: string): Promise<AssistantSummary> {
	const [convs, actions, proposals] = await Promise.all([
		assistantApi.listConversations({ storyId, limit: 20 }),
		assistantApi.listActions({ storyId, status: "pending", limit: 100 }),
		assistantApi.listProposals(storyId, "pending"),
	]);
	const run = convs.conversations.find((c) => c.status === "running") ?? null;
	const latest = run ?? convs.conversations[0] ?? null;
	return {
		running: run !== null,
		failed: run === null && latest?.status === "failed",
		pendingActions: actions.actions.length + proposals.proposals.length,
		conversationId: latest?.id ?? null,
	};
}

export function useShellAssistantSync(
	storyId: string | null,
	isPlayRoute: boolean,
	assistantOpen: boolean,
): readonly [AssistantSummary, (next: AssistantSummary) => void] {
	const [summary, setSummary] = useState<AssistantSummary>(EMPTY);
	const [hydrated, setHydrated] = useState(false);
	const hydratedRef = useRef(false);
	const seededRef = useRef<string | null>(null);
	const refreshRef = useRef<() => void>(() => {});
	if (assistantOpen) hydratedRef.current = true;
	useEffect(() => {
		hydratedRef.current = false;
		setHydrated(false);
		setSummary(EMPTY);
		if (storyId === null) seededRef.current = null;
	}, [storyId]);
	useEffect(() => {
		if (assistantOpen) setHydrated(true);
	}, [assistantOpen]);
	useEffect(() => {
		if (storyId === null || assistantOpen) return;
		let cancelled = false;
		const refresh = () =>
			void fetchSummary(storyId).then(
				(n) => !cancelled && setSummary(n),
				() => {},
			);
		refreshRef.current = refresh;
		if (!hydrated && seededRef.current !== storyId) {
			seededRef.current = storyId;
			if (isPlayRoute) {
				void peekBootstrapAssistantSummary(storyId).then(
					(b) => !cancelled && b !== null && setSummary(b),
				);
			} else refresh();
		}
		return () => {
			cancelled = true;
		};
	}, [storyId, isPlayRoute, assistantOpen, hydrated]);
	useEffect(() => {
		if (storyId === null || assistantOpen || hydrated || !summary.running)
			return;
		const id = window.setInterval(() => refreshRef.current(), 2_500);
		return () => window.clearInterval(id);
	}, [storyId, assistantOpen, hydrated, summary.running]);
	const onEvent = useCallback(
		(e: ServerEventPayload) => {
			if (
				e.kind === "assistant.updated" &&
				(e.storyId == null || e.storyId === storyId)
			)
				refreshRef.current();
		},
		[storyId],
	);
	useServerEvents(storyId, onEvent, storyId !== null && !assistantOpen);
	const onDrawer = useCallback((next: AssistantSummary) => {
		if (hydratedRef.current) setSummary(next);
	}, []);
	return [summary, onDrawer] as const;
}
