import type {
	StoryCacheHistoryView,
	StoryCluesView,
	StoryEntitiesView,
	StoryLoreView,
	StoryPathNode,
	StoryTree,
	WorldCodexView,
} from "@dramaticer/protocol";
import { useEffect, useId, useRef } from "react";
import { api } from "../api";
import { bindModalDialogDismiss } from "./branch-tree-layout";
import { formatTokens, useLoad } from "./ui";

export interface StoryStatsSummary {
	readonly activeFloors: number;
	readonly totalNodes: number;
	readonly branchCount: number;
	readonly totalChars: number;
	readonly charsTruncated: boolean;
	readonly entityCount: number;
	readonly relationCount: number;
	readonly clueCount: number;
	readonly loreCount: number;
	readonly savedInputTokens: number;
	readonly avgCacheHitRate: number | null;
	readonly avgPrefixStabilityRate: number | null;
	readonly totalMeasuredCalls: number;
}

/** 统计路径正文非空白字符数（纯 0-LLM 本地计算）。 */
export const countStoryChars = (nodes: readonly Pick<StoryPathNode, "raw">[]) =>
	nodes.reduce((s, n) => s + n.raw.replace(/\s+/g, "").length, 0);

/** 汇总单故事 0-LLM 结构化统计与缓存节省指标。 */
export function summarizeStoryStats(i: {
	readonly tree: StoryTree | null;
	readonly pathNodes: readonly Pick<StoryPathNode, "raw">[];
	readonly charsTruncated: boolean;
	readonly entities: StoryEntitiesView | null;
	readonly codex: WorldCodexView | null;
	readonly clues: StoryCluesView | null;
	readonly lore: StoryLoreView | null;
	readonly cacheHistory: StoryCacheHistoryView | null;
	readonly fallbackFloorCount?: number;
	readonly fallbackBranchCount?: number;
}): StoryStatsSummary {
	const fbF = i.fallbackFloorCount ?? i.pathNodes.length;
	let [activeFloors, totalNodes, branchCount] = [
		fbF,
		fbF,
		i.fallbackBranchCount ?? (i.pathNodes.length ? 1 : 0),
	];
	if (i.tree) {
		const map = new Map(i.tree.nodes.map((n) => [n.id, n] as const));
		const seen = new Set<string>();
		let c = i.tree.headNodeId ? map.get(i.tree.headNodeId) : undefined;
		while (c && !seen.has(c.id)) {
			seen.add(c.id);
			c = c.parentId ? map.get(c.parentId) : undefined;
		}
		activeFloors = seen.size || fbF;
		totalNodes = i.tree.nodes.length;
		branchCount = i.tree.nodes.filter((n) => !n.childIds.length).length;
	}
	return {
		activeFloors,
		totalNodes,
		branchCount,
		totalChars: countStoryChars(i.pathNodes),
		charsTruncated: i.charsTruncated,
		entityCount: Math.max(
			i.entities?.entities.length ?? 0,
			i.codex?.profiles.length ?? 0,
		),
		relationCount: i.codex?.relations.length ?? 0,
		clueCount: i.clues?.clues.length ?? 0,
		loreCount: i.lore?.entries.length ?? 0,
		savedInputTokens: i.cacheHistory?.savedInputTokens ?? 0,
		avgCacheHitRate: i.cacheHistory?.avgCacheHitRate ?? null,
		avgPrefixStabilityRate: i.cacheHistory?.avgPrefixStabilityRate ?? null,
		totalMeasuredCalls: i.cacheHistory?.totalMeasuredCalls ?? 0,
	};
}

const pct = (v: number | null) =>
	v === null ? "暂无" : `${Math.round(v * 100)}%`;

async function fetchStats(id: string, fbF = 0, fbB = 0) {
	const ok = <T,>(r: PromiseSettledResult<T>) =>
		r.status === "fulfilled" ? r.value : null;
	const r = await Promise.allSettled([
		api.getTree(id),
		api.getPath(id, { limit: 200 }),
		api.getEntities(id),
		api.getCodex(id),
		api.getClues(id),
		api.getLore(id),
		api.getStoryCacheHistory(id, { limit: 50 }),
	]);
	if (r.every((x) => x.status === "rejected"))
		throw r.find((x) => x.status === "rejected")?.reason ?? "读取失败";
	const path = ok(r[1]);
	return summarizeStoryStats({
		tree: ok(r[0]),
		pathNodes: path?.nodes ?? [],
		charsTruncated: path?.hasMore === true,
		entities: ok(r[2]),
		codex: ok(r[3]),
		clues: ok(r[4]),
		lore: ok(r[5]),
		cacheHistory: ok(r[6]),
		fallbackFloorCount: fbF,
		fallbackBranchCount: fbB,
	});
}

const H1 = { font: "600 16px / 1.3 var(--f-ui)", margin: 0 } as const;
const SUB = { margin: "4px 0 0", fontSize: 12 } as const;
/** 原生 <dialog> 故事统计概览（纯 0-LLM 瞬开汇总：篇幅/分支/字数/记忆世界书/缓存节省）。 */
export function StoryStatsDialog(props: {
	readonly open: boolean;
	readonly storyId: string;
	readonly storyTitle: string;
	readonly fallbackFloorCount?: number;
	readonly fallbackBranchCount?: number;
	readonly initialStats?: StoryStatsSummary | null;
	readonly onClose: () => void;
}) {
	const titleId = useId();
	const ref = useRef<HTMLDialogElement | null>(null);
	const init = props.initialStats ?? null;
	const loaded = useLoad<StoryStatsSummary | null>(() => {
		if (init || !props.open || !props.storyId) return Promise.resolve(init);
		const {
			storyId: id,
			fallbackFloorCount: f,
			fallbackBranchCount: b,
		} = props;
		return fetchStats(id, f, b);
	}, [props.open, props.storyId, init]);

	useEffect(() => {
		const d = ref.current;
		if (!d) return;
		if (!props.open) return void (d.open && d.close?.());
		if (!d.open)
			typeof d.showModal === "function"
				? d.showModal()
				: d.setAttribute("open", "");
		return bindModalDialogDismiss(d, props.onClose);
	}, [props.open, props.onClose]);

	if (!props.open) return null;
	const s = init ?? loaded.data;
	const extra =
		s && s.totalNodes > s.activeFloors ? `（全树 ${s.totalNodes} 节点）` : "";
	const chars = s
		? `${s.totalChars.toLocaleString("zh-CN")}${s.charsTruncated ? "+" : ""} 字`
		: "";
	const foot = s?.totalMeasuredCalls
		? `基于近期 ${s.totalMeasuredCalls} 次实测调用${s.avgPrefixStabilityRate !== null ? ` · 平均前缀稳定 ${pct(s.avgPrefixStabilityRate)}` : ""}`
		: "开始对话后将自动汇总提示词缓存命中与节省统计。";
	const groups = s
		? ([
				[
					"篇幅与结构",
					[
						["楼层数", `${s.activeFloors}${extra}`],
						["分支数", `${s.branchCount}`],
						["总字数", chars],
						["世界书条目", `${s.loreCount} 条`],
					],
				],
				[
					"记忆与图谱",
					[
						["实体", `${s.entityCount}`],
						["关系", `${s.relationCount}`],
						["未收伏笔", `${s.clueCount}`],
					],
				],
				[
					"缓存节省汇总",
					[
						["累计节省 Token", formatTokens(s.savedInputTokens)],
						["平均命中率", pct(s.avgCacheHitRate)],
					],
					foot,
				],
			] as const)
		: [];

	return (
		<dialog
			ref={ref}
			className="shortcuts-dialog"
			data-testid="story-stats-dialog"
			aria-labelledby={titleId}
			{...({ closedby: "any" } as Record<string, string>)}
		>
			<header className="shortcuts-head">
				<div>
					<h1 id={titleId} style={H1}>
						故事统计概览
					</h1>
					<p className="muted" style={SUB}>
						{props.storyTitle}
					</p>
				</div>
				<form method="dialog">
					<button
						type="submit"
						className="btn ghost sm"
						aria-label="关闭故事统计"
						// biome-ignore lint/a11y/noAutofocus: 原生 dialog 默认聚焦安全关闭按钮
						autoFocus
					>
						关闭
					</button>
				</form>
			</header>
			<div className="shortcuts-body">
				{init === null && loaded.loading ? (
					<p className="muted">正在汇总本故事数据…</p>
				) : init === null && loaded.error ? (
					<div className="v4err" role="alert">
						<span>{loaded.error}</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={loaded.reload}
						>
							重试
						</button>
					</div>
				) : (
					groups.map(([h, r, f]) => (
						<section key={h} className="shortcuts-group" aria-label={h}>
							<h3>{h}</h3>
							<ul>
								{r.map(([k, v]) => (
									<li key={k}>
										<span>{k}</span>
										<strong className="num">{v}</strong>
									</li>
								))}
							</ul>
							{f ? (
								<p className="muted" style={SUB}>
									{f}
								</p>
							) : null}
						</section>
					))
				)}
			</div>
		</dialog>
	);
}
