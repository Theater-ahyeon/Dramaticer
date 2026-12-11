import type {
	CanonBookView,
	GlobalSearchHitView,
	StoryView,
} from "@dramaticer/protocol";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { resolveGlobalSearchHitPath } from "../api/search";
import { ErrorNotice } from "../components/ErrorNotice";
import { useToast } from "../lib/toast";
import { useNextShell } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

type ShelfTab = "stories" | "canon";

interface OnboardingPreset {
	readonly id: string;
	readonly title: string;
	readonly tag: string;
	readonly floorZero: string;
}

/** R4 首 3 分钟开局流：纯本地第 0 楼预览样本，零 LLM 与零回合请求（I14）。 */
const ONBOARDING_PRESETS: readonly OnboardingPreset[] = [
	{
		id: "rainy-teahouse",
		title: "雨夜茶馆旧账",
		tag: "悬疑 · 纸墨慢燃",
		floorZero:
			"子时将过，茶馆檐角的雨水顺着铜铃滴进青石槽里。柜台后只留着一盏昏黄油灯，掌柜把半枚带编号的青铜徽记推过桌面，轻声问你：「这东西，你是从哪扇暗门后带出来的？」",
	},
	{
		id: "frontier-relay",
		title: "雾港电报站",
		tag: "群像 · 蒸汽孤城",
		floorZero:
			"雾笛响了第三遍，码头的钟楼指针停在十一点四十分。电报机吐出半截没署名的纸带，守夜员抬头看了一眼窗外靠岸的黑壳汽船，反手把门闩推死。",
	},
	{
		id: "starlit-archive",
		title: "星图司值夜录",
		tag: "奇幻 · 考据冒险",
		floorZero:
			"观星台地下三层的羊皮卷突然自己翻过两页，墨迹在烛火下渗出淡红。值夜学徒攥着黄铜钥匙停在石阶口，走廊尽头的旧锁正传来缓慢的转动声。",
	},
];

export function NextShelfView() {
	const navigate = useNavigate();
	const toast = useToast();
	const { resourceStore, setActiveStoryId } = useNextShell();
	const [tab, setTab] = useState<ShelfTab>("stories");
	const [stories, setStories] = useState<readonly StoryView[]>([]);
	const [canonBooks, setCanonBooks] = useState<readonly CanonBookView[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<unknown>(null);
	const [newTitle, setNewTitle] = useState("");
	const [creating, setCreating] = useState(false);
	const [demoPending, setDemoPending] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<readonly GlobalSearchHitView[]>(
		[],
	);
	const [searching, setSearching] = useState(false);
	const [selectedPresetId, setSelectedPresetId] = useState(
		ONBOARDING_PRESETS[0]?.id ?? "rainy-teahouse",
	);

	const loadShelf = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const list = await resourceStore.fetch(
				"shelf:stories",
				() => api.listStories({ archived: "active" }),
				{ force: true },
			);
			setStories(list);
		} catch (err) {
			setError(err);
		} finally {
			setLoading(false);
		}
	}, [resourceStore]);

	const loadCanon = useCallback(async () => {
		try {
			const books = await resourceStore.fetch(
				"shelf:canon",
				() => api.listCanonBooks(),
				{ staleTimeMs: 10_000 },
			);
			setCanonBooks(books);
		} catch (err) {
			setError(err);
		}
	}, [resourceStore]);

	useEffect(() => {
		const unbindStory = resourceStore.bindChannel(
			"story.updated",
			(key) => key === "shelf:stories",
		);
		const unbindCanon = resourceStore.bindChannel(
			"canon.updated",
			(key) => key === "shelf:canon",
		);
		void loadShelf();
		return () => {
			unbindStory();
			unbindCanon();
		};
	}, [loadShelf, resourceStore]);

	useEffect(() => {
		if (tab === "canon") {
			void loadCanon();
		}
	}, [tab, loadCanon]);

	const selectedPreset =
		ONBOARDING_PRESETS.find((item) => item.id === selectedPresetId) ??
		ONBOARDING_PRESETS[0];

	const openStory = (storyId: string) => {
		setActiveStoryId(storyId);
		navigate(`/stories/${encodeURIComponent(storyId)}/play?ui=next`);
	};

	const handleCreateStory = async (event: FormEvent) => {
		event.preventDefault();
		const title = newTitle.trim();
		if (!title || creating) return;
		setCreating(true);
		setError(null);
		try {
			const story = await api.createStory({ title });
			setNewTitle("");
			toast(`已新建故事「${story.title}」`);
			openStory(story.id);
		} catch (err) {
			setError(err);
		} finally {
			setCreating(false);
		}
	};

	const handleStartOnboardingStory = async () => {
		if (creating || !selectedPreset) return;
		setCreating(true);
		setError(null);
		try {
			const title = newTitle.trim() || selectedPreset.title;
			const story = await api.createStory({ title });
			toast(`已创建「${story.title}」，进入第 0 楼舞台`);
			openStory(story.id);
		} catch (err) {
			setError(err);
		} finally {
			setCreating(false);
		}
	};

	const handleCreateDemo = async () => {
		if (demoPending) return;
		setDemoPending(true);
		setError(null);
		try {
			const res = await api.createDemoStory();
			toast(`已就绪示例故事「${res.story.title}」（0-LLM 本地生成）`);
			openStory(res.story.id);
		} catch (err) {
			setError(err);
		} finally {
			setDemoPending(false);
		}
	};

	const handleSearch = async (event: FormEvent) => {
		event.preventDefault();
		const q = searchQuery.trim();
		if (!q) {
			setSearchHits([]);
			return;
		}
		setSearching(true);
		try {
			const res = await api.globalSearch(q, { limit: 12 });
			setSearchHits(res.groups.flatMap((group) => group.hits));
		} catch (err) {
			setError(err);
		} finally {
			setSearching(false);
		}
	};

	return (
		<main className="next-page" data-testid={NEXT_TESTIDS.shelfView}>
			<header className="next-page-head">
				<div>
					<h1 className="next-page-title">书架</h1>
					<p className="next-muted">
						程序管事实与调度，模型管文笔与意图；记忆管过去，导演管未来
					</p>
				</div>
				<div className="next-row">
					<button
						type="button"
						className="next-btn next-btn-primary"
						data-testid={NEXT_TESTIDS.shelfDemoBtn}
						disabled={demoPending}
						onClick={() => void handleCreateDemo()}
					>
						{demoPending ? "准备示例故事…" : "一键体验示例故事"}
					</button>
				</div>
			</header>

			<ErrorNotice error={error} />

			{/* R4 首 3 分钟开局流：纯本地第 0 楼实时预览，零 LLM 调用 */}
			<section
				className="next-card next-stack"
				aria-label="开局预览"
				data-testid={NEXT_TESTIDS.onboardingPreviewCard}
			>
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<strong>3 分钟开局 · 第 0 楼本地预览</strong>
					<span className="next-badge next-badge-accent">零模型调用</span>
				</div>
				<div className="next-row">
					{ONBOARDING_PRESETS.map((preset) => (
						<button
							key={preset.id}
							type="button"
							className={
								preset.id === selectedPresetId
									? "next-btn next-btn-primary"
									: "next-btn"
							}
							data-testid={`${NEXT_TESTIDS.onboardingPresetPrefix}${preset.id}`}
							onClick={() => setSelectedPresetId(preset.id)}
						>
							{preset.title}
						</button>
					))}
				</div>
				{selectedPreset ? (
					<div
						className="next-onboarding-preview"
						data-testid={NEXT_TESTIDS.onboardingFloorZero}
					>
						<div className="next-muted" style={{ marginBottom: "6px" }}>
							第 0 楼 · {newTitle.trim() || selectedPreset.title} ·{" "}
							{selectedPreset.tag}
						</div>
						<p style={{ margin: 0 }}>{selectedPreset.floorZero}</p>
					</div>
				) : null}
				<div className="next-row">
					<form
						onSubmit={(event) => void handleCreateStory(event)}
						className="next-row"
						style={{ flex: 1 }}
					>
						<input
							type="text"
							className="next-input"
							style={{ flex: "1 1 220px" }}
							placeholder="输入新故事书名（留空则使用当前预览书名）"
							value={newTitle}
							onChange={(event) => setNewTitle(event.target.value)}
							data-testid={NEXT_TESTIDS.shelfNewStoryTitle}
						/>
						<button
							type="submit"
							className="next-btn"
							disabled={creating || !newTitle.trim()}
							data-testid={NEXT_TESTIDS.shelfNewStorySubmit}
						>
							新建空白故事
						</button>
					</form>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={creating}
						data-testid={NEXT_TESTIDS.onboardingStartBtn}
						onClick={() => void handleStartOnboardingStory()}
					>
						开始这个故事
					</button>
				</div>
			</section>

			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-tabs" role="tablist" aria-label="书架分类">
					<button
						type="button"
						role="tab"
						className="next-tab"
						aria-selected={tab === "stories"}
						data-testid={NEXT_TESTIDS.shelfTabStories}
						onClick={() => setTab("stories")}
					>
						故事 ({stories.length})
					</button>
					<button
						type="button"
						role="tab"
						className="next-tab"
						aria-selected={tab === "canon"}
						data-testid={NEXT_TESTIDS.shelfTabCanon}
						onClick={() => setTab("canon")}
					>
						原著库 ({canonBooks.length})
					</button>
				</div>

				<form
					onSubmit={(event) => void handleSearch(event)}
					className="next-row"
				>
					<input
						type="search"
						className="next-input"
						style={{ flex: "1 1 180px", maxWidth: "240px" }}
						placeholder="跨故事检索正文、人物或设定"
						value={searchQuery}
						onChange={(event) => setSearchQuery(event.target.value)}
						data-testid={NEXT_TESTIDS.shelfSearchInput}
					/>
					<button type="submit" className="next-btn" disabled={searching}>
						{searching ? "检索中…" : "检索"}
					</button>
				</form>
			</div>

			{searchHits.length > 0 ? (
				<section
					className="next-card next-stack"
					aria-label="跨故事检索结果"
					data-testid={NEXT_TESTIDS.shelfSearchResults}
				>
					<div className="next-row" style={{ justifyContent: "space-between" }}>
						<strong>检索命中（{searchHits.length}）</strong>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							onClick={() => setSearchHits([])}
						>
							收起
						</button>
					</div>
					{searchHits.map((hit, idx) => (
						<button
							key={`${hit.storyId}-${hit.nodeId ?? hit.entryId ?? idx}`}
							type="button"
							className="next-push-item"
							onClick={() => {
								const rawPath = resolveGlobalSearchHitPath(hit);
								const sep = rawPath.includes("?") ? "&" : "?";
								setActiveStoryId(hit.storyId);
								navigate(`${rawPath}${sep}ui=next`);
							}}
						>
							<span className="next-badge">{hit.storyTitle}</span>
							<span>{hit.snippet}</span>
						</button>
					))}
				</section>
			) : null}

			{tab === "stories" ? (
				loading ? (
					<p className="next-muted">正在翻阅书架…</p>
				) : stories.length === 0 ? (
					<p className="next-muted">
						书架还没有故事，可以从上方本地预览开一局，或一键体验示例故事。
					</p>
				) : (
					<div className="next-shelf-grid">
						{stories.map((story) => (
							<article
								key={story.id}
								className="next-story-card"
								data-testid={`${NEXT_TESTIDS.shelfStoryCardPrefix}${story.id}`}
							>
								<div
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<strong>{story.title}</strong>
									{story.pinned ? (
										<span className="next-badge next-badge-accent">置顶</span>
									) : null}
								</div>
								<div className="next-muted">
									{story.floors ?? 0} 楼 · {story.lines ?? 0} 条剧情线 ·{" "}
									{story.openPromises ?? 0} 未收的线
								</div>
								{story.recap ? (
									<p className="next-muted" style={{ margin: 0 }}>
										{story.recap.slice(0, 88)}
									</p>
								) : null}
								<div className="next-row" style={{ marginTop: "auto" }}>
									<button
										type="button"
										className="next-btn next-btn-primary"
										onClick={() => openStory(story.id)}
									>
										继续
									</button>
								</div>
							</article>
						))}
					</div>
				)
			) : (
				<section
					className="next-shelf-grid"
					data-testid={NEXT_TESTIDS.shelfCanonList}
				>
					{canonBooks.length === 0 ? (
						<p className="next-muted">
							原著库暂无已导入书籍，可在导入小说后从任意章节切入游玩。
						</p>
					) : (
						canonBooks.map((book) => (
							<article key={book.id} className="next-story-card">
								<strong>{book.title}</strong>
								<span className="next-muted">
									{book.chapterCount} 章 · {book.charCount} 字
								</span>
							</article>
						))
					)}
				</section>
			)}
		</main>
	);
}
