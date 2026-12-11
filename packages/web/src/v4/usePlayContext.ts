import type { ContextBreakdownResponse } from "@dramaticer/protocol";
import { api } from "../api";
import { sp, useLoad } from "./ui";

export function usePlayContext(
	storyId: string,
	lastId: string | null,
	dockTick: number,
) {
	return useLoad<ContextBreakdownResponse>(
		() => api.get<ContextBreakdownResponse>(sp(storyId, "/context")),
		[storyId, lastId, dockTick],
		{ resetKey: storyId },
	);
}
