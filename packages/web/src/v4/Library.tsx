import type { StoryView } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { NewStoryDialog } from "./NewStoryDialog";
import {
	LIBRARY_SORTS,
	type LibrarySort,
	filterStories,
	formatAgo,
	sortStories,
} from "./library-filter";
import { Cover, Num, TLink, sp, useLoad } from "./ui";

interface Overview {
	readonly storyId: string;
	readonly floors: number;
	readonly chapter: number;
	readonly lines: number;
	readonly openPromises: number;
	readonly recap: string;
	readonly updatedAt: string | null;
}

/** 书架：最近写过的故事放在最上面，其余排成书脊；卡面图来自卡片本身。 */
export function Library() {
	const stories = useLoad(() => api.listStories(), []);
	const channels = useLoad(() => api.getChannels(), []);
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;
	const [creating, setCreating] = useState(false);
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<LibrarySort>("recent");
	const [overviews, setOverviews] = useState<ReadonlyMap<
		string,
		Overview | null
	> | null>(null);

	useEffect(() => {
		if (stories.data === null) return;
		let active = true;
		const ids = stories.data.map((story) => story.id);
		setOverviews(null);
		Promise.all(
			ids.map((id) =>
				api.get<Overview>(sp(id, "/overview")).then(
					(value) => value,
					() => null,
				),
			),
		).then((list) => {
			if (!active) return;
			// 每本书都占一个位置：拿不到概要的书跟还在读的区分开。
			const map = new Map<string, Overview | null>();
			for (const [index, item] of list.entries()) {
				const id = ids[index];
				if (id !== undefined) map.set(id, item);
			}
			setOverviews(map);
		});
		return () => {
			active = false;
		};
	}, [stories.data]);

	if (stories.error !== null) {
		return (
			<section data-view="library">
				<div className="v4err">{stories.error}</div>
				<p className="v4empty">
					请先 <Link to="/login">登录</Link>。
				</p>
			</section>
		);
	}
	if (stories.data === null) {
		return <p className="v4empty">正在读取书架…</p>;
	}

	const sorted = sortStories(stories.data, sort, (story) => ({
		updatedAt: overviews?.get(story.id)?.updatedAt ?? null,
		floors: overviews?.get(story.id)?.floors ?? 0,
	}));
	// 搜索或改排序时书架变成一套平铺的书，不再拿一本当主推。
	const browsing = query.trim() !== "" || sort !== "recent";
	const latest = browsing ? undefined : sorted[0];
	const rest = browsing ? filterStories(sorted, query) : sorted.slice(1);
	const link = (story: StoryView) =>
		`/stories/${encodeURIComponent(story.id)}/play`;
	// undefined 是还没读到，null 是读不到，两者在界面上分开写。
	const overviewOf = (story: StoryView): Overview | null | undefined =>
		overviews === null ? undefined : (overviews.get(story.id) ?? null);
	const latestOverview = latest === undefined ? undefined : overviewOf(latest);

	return (
		<section data-view="library">
			<div className="lib-bar">
				<input
					className="search"
					type="search"
					value={query}
					placeholder="搜索标题"
					aria-label="搜索故事"
					onChange={(event) => setQuery(event.target.value)}
				/>
				<select
					className="libsort"
					aria-label="排序"
					value={sort}
					onChange={(event) => setSort(event.target.value as LibrarySort)}
				>
					{LIBRARY_SORTS.map((option) => (
						<option key={option.v} value={option.v}>
							{option.label}
						</option>
					))}
				</select>
				<TLink className="btn" to="/canon">
					原著
				</TLink>
				<button
					type="button"
					className="btn gold"
					onClick={() => setCreating(true)}
				>
					＋ 新建故事
				</button>
			</div>
			{creating ? <NewStoryDialog onClose={() => setCreating(false)} /> : null}
			{needsModel ? (
				<output className="setup-banner">
					<span>还没有连接模型，连接后才能开始写。</span>
					<TLink className="btn gold sm" to="/settings">
						连接模型
					</TLink>
				</output>
			) : null}
			{latest === undefined ? null : (
				<div className="hero">
					<TLink
						className="hero-cover"
						to={link(latest)}
						aria-label={`打开${latest.title}`}
						tabIndex={-1}
					>
						<Cover storyId={latest.id} title={latest.title} />
					</TLink>
					<div className="hero-body">
						<span className="label">
							{latestOverview === undefined || latestOverview === null
								? "继续上次"
								: `继续上次 · 第 ${latestOverview.chapter} 章`}
						</span>
						<h1>{latest.title}</h1>
						<p className="recap">
							{latestOverview === undefined
								? "正在读取概要…"
								: latestOverview === null
									? "暂无概要"
									: latestOverview.recap === ""
										? "暂无内容"
										: latestOverview.recap}
						</p>
						<div className="stats">
							<span>
								<b>
									<StatValue
										overview={latestOverview}
										pick={(view) => view.floors}
									/>
								</b>
								楼
							</span>
							<span>
								<b>
									<StatValue
										overview={latestOverview}
										pick={(view) => view.lines}
									/>
								</b>
								剧情线
							</span>
							<span>
								<b>
									<StatValue
										overview={latestOverview}
										pick={(view) => view.openPromises}
									/>
								</b>
								未收的线
							</span>
							<span>
								<b className="stat-text">
									{latestOverview === undefined
										? "…"
										: latestOverview === null
											? "暂无"
											: formatAgo(latestOverview.updatedAt, Date.now())}
								</b>
								最近更新
							</span>
						</div>
						<TLink className="btn gold lg" to={link(latest)}>
							接着写 ▸
						</TLink>
					</div>
				</div>
			)}
			{browsing && rest.length === 0 ? <p className="v4empty">无匹配</p> : null}
			<div className="shelf">
				{rest.map((story, index) => {
					const overview = overviewOf(story);
					return (
						<TLink
							className="book"
							to={link(story)}
							key={story.id}
							style={{ "--n": Math.min(index, 10) } as React.CSSProperties}
						>
							<Cover storyId={story.id} title={story.title} />
							<div>
								<span className="label">
									{overview === undefined
										? "…"
										: overview === null
											? "暂无"
											: `第 ${overview.chapter} 章 · ${overview.floors} 楼`}
								</span>
								<h2>{story.title}</h2>
								<p>{overview?.recap ?? ""}</p>
							</div>
						</TLink>
					);
				})}
				{browsing ? null : <NewStoryCard onOpen={() => setCreating(true)} />}
			</div>
		</section>
	);
}

function StatValue({
	overview,
	pick,
}: {
	readonly overview: Overview | null | undefined;
	readonly pick: (view: Overview) => number;
}): ReactNode {
	if (overview === undefined) return "…";
	if (overview === null) return "暂无";
	return <Num value={pick(overview)} />;
}

function NewStoryCard({ onOpen }: { readonly onOpen: () => void }) {
	return (
		<button type="button" className="book add" onClick={onOpen}>
			<span className="plus" aria-hidden="true">
				＋
			</span>
			<h2>新建故事</h2>
			<p>
				导入角色卡
				<br />
				或空白开局
			</p>
		</button>
	);
}
