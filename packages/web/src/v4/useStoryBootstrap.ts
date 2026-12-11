import type {
	DirectionView,
	StoryAssistantSummaryView,
	StoryBootstrapView,
	StoryPath,
} from "@dramaticer/protocol";
import { useCallback, useMemo, useRef } from "react";
import { api } from "../api";
import { PAGE } from "./play-session-types";
import type { PlayTurnStreamApi } from "./usePlayTurnStream";

export type BootstrapField =
	| "story"
	| "path"
	| "floors"
	| "activeTurn"
	| "settings"
	| "features"
	| "plugins"
	| "dock"
	| "greetings"
	| "direction"
	| "backgroundHealth";

interface SharedBootstrapEntry {
	readonly storyId: string;
	readonly createdAt: number;
	readonly promise: Promise<StoryBootstrapView | null>;
}

interface BootstrapTicket {
	readonly storyId: string;
	readonly promise: Promise<StoryBootstrapView | null>;
	readonly consumed: Set<BootstrapField>;
}

const BOOTSTRAP_SINGLE_FLIGHT_TTL_MS = 2_000;
const sharedBootstrapTickets = new Map<string, SharedBootstrapEntry>();

function getOrCreateBootstrapTicket(
	storyId: string,
	now = Date.now(),
): BootstrapTicket {
	const existing = sharedBootstrapTickets.get(storyId);
	if (
		existing !== undefined &&
		now - existing.createdAt < BOOTSTRAP_SINGLE_FLIGHT_TTL_MS
	) {
		return {
			storyId,
			promise: existing.promise,
			consumed: new Set(),
		};
	}
	const promise =
		storyId !== "" && typeof api.getStoryBootstrap === "function"
			? api.getStoryBootstrap(storyId, { limit: PAGE }).catch(() => null)
			: Promise.resolve(null);
	if (storyId !== "") {
		sharedBootstrapTickets.set(storyId, { storyId, createdAt: now, promise });
	}
	return {
		storyId,
		promise,
		consumed: new Set(),
	};
}

/** 强制失效该故事的 bootstrap 单飞缓存（如整页刷新时），确保后续重载拿到最新数据。 */
export function invalidateStoryBootstrap(storyId: string): void {
	sharedBootstrapTickets.delete(storyId);
}

/** 供同路由内附属面板（如 Dock 内 DirectionPanel）首屏复用仍在期内的 bootstrap 走向视图，避免重复发 `/direction`。 */
export async function consumeInitialDirectionFromBootstrap(
	storyId: string,
	fallback: () => Promise<DirectionView>,
): Promise<DirectionView> {
	const existing = sharedBootstrapTickets.get(storyId);
	if (
		existing !== undefined &&
		Date.now() - existing.createdAt < BOOTSTRAP_SINGLE_FLIGHT_TTL_MS
	) {
		const boot = await existing.promise;
		if (boot !== null) return boot.direction;
	}
	return fallback();
}

/** 供 Shell 首屏同步读取共享 bootstrap 中的助手摘要，不额外发 `/bootstrap` 请求。 */
export async function peekBootstrapAssistantSummary(
	storyId: string,
): Promise<StoryAssistantSummaryView | null> {
	if (storyId === "") return null;
	const boot = await getOrCreateBootstrapTicket(storyId).promise;
	return boot?.assistantSummary ?? null;
}

/**
 * 单次聚合 `/api/stories/:id/bootstrap` 分发器：
 * 首屏进入或切换故事时只发 1 次请求同时喂给 story / path / floors / activeTurn /
 * settings / features / plugins / dock / greetings / direction / backgroundHealth，
 * 后续各自的 reload 自动回退到对应轻量单接口；单测未 mock `getStoryBootstrap` 时也透明降级。
 */
export function useStoryBootstrap(storyId: string) {
	const ticketRef = useRef<BootstrapTicket | null>(null);
	if (ticketRef.current?.storyId !== storyId) {
		ticketRef.current = getOrCreateBootstrapTicket(storyId);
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

	const consumeOptional = useCallback(
		async <K extends BootstrapField>(
			targetStoryId: string,
			field: K,
		): Promise<StoryBootstrapView[K] | null> => {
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
			return null;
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

	return { consume, consumeOptional, consumePath, turnApi };
}
