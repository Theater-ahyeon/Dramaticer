import type { StoryPath } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";

export interface RemoteFloorSearchHit {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly role: StoryPath["nodes"][number]["role"];
	readonly snippet: string;
}

/**
 * 当故事存在未加载的历史楼层（`hasMore === true`）时，防抖调用服务端 FTS5 全文检索引擎
 * `GET /api/search?q=<kw>&storyId=<id>`，让故事内搜索可命中全部历史楼层并单次直跳。
 */
export function useStoryFloorSearch(input: {
	readonly enabled: boolean;
	readonly storyId: string | undefined;
	readonly query: string;
}): {
	readonly hits: readonly RemoteFloorSearchHit[];
	readonly searching: boolean;
} {
	const { enabled, storyId, query } = input;
	const [hits, setHits] = useState<readonly RemoteFloorSearchHit[]>([]);
	const [searching, setSearching] = useState(false);

	useEffect(() => {
		const trimmed = query.trim();
		if (
			!enabled ||
			!storyId ||
			trimmed.length < 2 ||
			typeof api.globalSearch !== "function"
		) {
			setHits([]);
			setSearching(false);
			return;
		}
		let cancelled = false;
		const controller = new AbortController();
		setSearching(true);
		const timer = window.setTimeout(() => {
			void api
				.globalSearch(trimmed, {
					storyId,
					limit: 30,
					signal: controller.signal,
				})
				.then((res) => {
					if (cancelled) return;
					const remote: RemoteFloorSearchHit[] = [];
					for (const group of res.groups) {
						if (group.key !== "prose") continue;
						for (const item of group.hits) {
							if (item.kind !== "prose" || item.nodeId === null) continue;
							remote.push({
								nodeId: item.nodeId,
								floorNo: item.floorNo,
								role: item.role ?? "assistant",
								snippet: item.snippet,
							});
						}
					}
					setHits(remote);
					setSearching(false);
				})
				.catch(() => {
					if (!cancelled) {
						setHits([]);
						setSearching(false);
					}
				});
		}, 220);
		return () => {
			cancelled = true;
			controller.abort();
			window.clearTimeout(timer);
		};
	}, [enabled, storyId, query]);

	return { hits, searching };
}
