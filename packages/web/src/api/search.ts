import type {
	CloneStoryWorldRequest,
	CloneStoryWorldResponse,
	GlobalSearchHitView,
	GlobalSearchResponse,
} from "@dramaticer/protocol";
import { type HttpTransport, queryText, storyPath } from "./http";

export interface GlobalSearchOptions {
	readonly limit?: number;
	readonly storyId?: string;
	readonly signal?: AbortSignal;
}

/** 将全局检索命中条目解析为对应的站内直达路由。 */
export function resolveGlobalSearchHitPath(hit: GlobalSearchHitView): string {
	const base = `/stories/${encodeURIComponent(hit.storyId)}`;
	if (hit.kind === "prose" && hit.nodeId !== null) {
		return `${base}/play?node=${encodeURIComponent(hit.nodeId)}`;
	}
	if (hit.kind === "entity" && hit.entityId !== null) {
		return `${base}/memory?tab=wiki&page=${encodeURIComponent(hit.entityId)}`;
	}
	if (hit.kind === "world_axiom" && hit.entryId !== null) {
		return `${base}/lore?codex=axioms&focus=${encodeURIComponent(hit.entryId)}`;
	}
	if (hit.kind === "lore" && hit.entryId !== null) {
		return `${base}/lore?entry=${encodeURIComponent(hit.entryId)}`;
	}
	return `${base}/play`;
}

/** 将文本按查询词切分为 `[片段, 是否高亮]` 元组，供检索结果高亮渲染（大小写不敏感）。 */
export function splitSearchHighlight(
	text: string,
	query: string,
): readonly (readonly [string, boolean])[] {
	if (text.length === 0) return [];
	const terms = [
		...new Set(
			query
				.trim()
				.split(/\s+/)
				.filter((term) => term.length > 0),
		),
	].sort((a, b) => b.length - a.length);
	if (terms.length === 0) return [[text, false]];
	const escaped = terms.map((term) =>
		term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
	);
	const pattern = new RegExp(`(${escaped.join("|")})`, "gi");
	const out: [string, boolean][] = [];
	let lastIndex = 0;
	for (const match of text.matchAll(pattern)) {
		const index = match.index ?? 0;
		const matched = match[0] ?? "";
		if (matched.length === 0) continue;
		if (index > lastIndex) {
			out.push([text.slice(lastIndex, index), false]);
		}
		out.push([matched, true]);
		lastIndex = index + matched.length;
	}
	if (lastIndex < text.length) {
		out.push([text.slice(lastIndex), false]);
	}
	return out.length > 0 ? out : [[text, false]];
}

export function createSearchApi(http: HttpTransport) {
	return {
		globalSearch: async (
			query: string,
			options: GlobalSearchOptions = {},
		): Promise<GlobalSearchResponse> => {
			const params = new URLSearchParams();
			params.set("q", query);
			if (options.limit !== undefined) {
				params.set("limit", String(options.limit));
			}
			if (options.storyId !== undefined && options.storyId.trim().length > 0) {
				params.set("storyId", options.storyId.trim());
			}
			const response = await http.send(
				"GET",
				`/api/search${queryText(params)}`,
				undefined,
				options.signal,
			);
			return (await response.json()) as GlobalSearchResponse;
		},

		cloneStoryWorld: async (
			storyId: string,
			request: CloneStoryWorldRequest = {},
		): Promise<CloneStoryWorldResponse> => {
			return http.json<CloneStoryWorldResponse>(
				"POST",
				`${storyPath(storyId)}/clone-world`,
				request,
			);
		},
	};
}

export type SearchApi = ReturnType<typeof createSearchApi>;
