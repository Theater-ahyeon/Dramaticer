import type { StoryBootstrapView, StoryPath } from "@dramaticer/protocol";
import { useCallback, useMemo, useRef } from "react";
import { api } from "../api";
import { PAGE } from "./play-session-types";
import type { PlayTurnStreamApi } from "./usePlayTurnStream";

export type BootstrapField =
	| "story"
	| "path"
	| "activeTurn"
	| "settings"
	| "features"
	| "dock";

interface BootstrapTicket {
	readonly storyId: string;
	readonly promise: Promise<StoryBootstrapView | null>;
	readonly consumed: Set<BootstrapField>;
}

/**
 * 单次聚合 `/api/stories/:id/bootstrap` 分发器：
 * 首屏进入或切换故事时只发 1 次请求同时喂给 story / path / activeTurn / settings / features / dock，
 * 后续各自的 reload 自动回退到对应轻量单接口；单测未 mock `getStoryBootstrap` 时也透明降级。
 */
export function useStoryBootstrap(storyId: string) {
	const ticketRef = useRef<BootstrapTicket | null>(null);
	if (ticketRef.current?.storyId !== storyId) {
		const promise =
			storyId !== "" && typeof api.getStoryBootstrap === "function"
				? api.getStoryBootstrap(storyId, { limit: PAGE }).catch(() => null)
				: Promise.resolve(null);
		ticketRef.current = {
			storyId,
			promise,
			consumed: new Set(),
		};
	}

	const consume = useCallback(
		async <K extends BootstrapField>(
			targetStoryId: string,
			field: K,
			fallback: () => Promise<StoryBootstrapView[K]>,
		): Promise<StoryBootstrapView[K]> => {
			const ticket = ticketRef.current;
			if (
				ticket !== null &&
				ticket.storyId === targetStoryId &&
				!ticket.consumed.has(field)
			) {
				ticket.consumed.add(field);
				const boot = await ticket.promise;
				if (boot !== null) return boot[field];
			}
			return fallback();
		},
		[],
	);

	const consumePath = useCallback(
		(targetStoryId: string): Promise<StoryPath | null> | null => {
			const ticket = ticketRef.current;
			if (
				targetStoryId === "" ||
				ticket === null ||
				ticket.storyId !== targetStoryId ||
				ticket.consumed.has("path")
			) {
				return null;
			}
			ticket.consumed.add("path");
			return ticket.promise.then((boot) => boot?.path ?? null);
		},
		[],
	);

	const turnApi = useMemo<PlayTurnStreamApi>(
		() => ({
			streamTurn: api.streamTurn.bind(api),
			streamRegenerate: api.streamRegenerate.bind(api),
			streamRetry: api.streamRetry.bind(api),
			getActiveTurn: (targetStoryId: string) =>
				consume(targetStoryId, "activeTurn", () =>
					api.getActiveTurn(targetStoryId),
				),
			streamActiveTurn: api.streamActiveTurn.bind(api),
			abortTurn: api.abortTurn.bind(api),
			steerTurn: api.steerTurn.bind(api),
		}),
		[consume],
	);

	return { consume, consumePath, turnApi };
}
