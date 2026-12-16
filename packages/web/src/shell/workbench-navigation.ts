import { useCallback, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { WorkbenchTab } from "../lib/shell-store";
import { useNextShell } from "./next-context";

export const WORKBENCH_TAB_ROUTES: readonly {
	readonly tab: WorkbenchTab;
	readonly segment: string;
}[] = [
	{ tab: "memory", segment: "memory" },
	{ tab: "director", segment: "outline" },
	{ tab: "timeline", segment: "timeline" },
	{ tab: "lore", segment: "lore" },
	{ tab: "inspector", segment: "inspector" },
];

export function resolveStoryIdFromPlayRoute(pathname: string): string | null {
	const match = /^\/stories\/([^/]+)(?:\/|$)/.exec(pathname);
	if (match?.[1] === undefined) return null;
	const remainder = pathname.slice(match[0].length);
	const section = remainder.split("/")[0];
	if (section === "prefs") return null;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return match[1];
	}
}

export function workbenchPathForTab(
	storyId: string,
	tab: WorkbenchTab,
): string | null {
	if (storyId.length === 0) return null;
	const route = WORKBENCH_TAB_ROUTES.find((entry) => entry.tab === tab);
	if (route === undefined) return null;
	return `/stories/${encodeURIComponent(storyId)}/${route.segment}`;
}

export function storyPlayPath(storyId: string): string | null {
	if (storyId.length === 0) return null;
	return `/stories/${encodeURIComponent(storyId)}/play`;
}

export interface StoryWorkbenchNavigation {
	readonly storyId: string | null;
	readonly openTab: (tab: WorkbenchTab) => void;
	readonly toggle: () => void;
	readonly close: () => void;
}

export function useStoryWorkbenchNavigation(
	storyIdOverride?: string,
	routeTab?: WorkbenchTab | null,
): StoryWorkbenchNavigation {
	const location = useLocation();
	const navigate = useNavigate();
	const { shellStore } = useNextShell();
	const routeStoryId = resolveStoryIdFromPlayRoute(location.pathname);
	const storyId =
		storyIdOverride !== undefined && storyIdOverride.length > 0
			? storyIdOverride
			: routeStoryId;

	useEffect(() => {
		if (routeTab === undefined) return;
		if (routeTab === null) {
			shellStore.setWorkbenchOpen(false);
			return;
		}
		shellStore.setWorkbenchTab(routeTab, true);
	}, [routeTab, shellStore]);

	const openTab = useCallback(
		(tab: WorkbenchTab) => {
			if (storyId === null) return;
			shellStore.setWorkbenchTab(tab, true);
			const target = workbenchPathForTab(storyId, tab);
			if (target !== null && target !== location.pathname) {
				navigate(target);
			}
		},
		[location.pathname, navigate, shellStore, storyId],
	);

	const close = useCallback(() => {
		shellStore.setWorkbenchOpen(false);
		if (storyId === null) return;
		const target = storyPlayPath(storyId);
		if (target !== null && target !== location.pathname) {
			navigate(target, { replace: true });
		}
	}, [location.pathname, navigate, shellStore, storyId]);

	const toggle = useCallback(() => {
		const snapshot = shellStore.getSnapshot();
		if (snapshot.workbenchOpen) {
			close();
			return;
		}
		openTab(snapshot.workbenchTab);
	}, [close, openTab, shellStore]);

	return { storyId, openTab, toggle, close };
}
