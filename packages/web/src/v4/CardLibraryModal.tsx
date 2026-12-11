import type { StoryView } from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { useOverlayEscape } from "./overlay-stack";
import { Cover, TLink } from "./ui";
import "./panels.css";

export interface ReusableCardAsset {
	readonly key: string;
	readonly story: StoryView;
	readonly playCount: number;
	readonly summary: string;
}

function cleanRecap(raw: string | null | undefined): string {
	return (raw ?? "")
		.replace(/\[igs-[a-z-]+:[^\]]*\]/gi, "")
		.replace(/<IMG\b[^>]*>[\s\S]*?<\/IMG>/gi, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** 从书架故事自动汇总可复用的角色卡资产（同卡按最近游玩排序并聚合局数）。 */
export function deriveReusableCardAssets(
	stories: readonly StoryView[],
): ReusableCardAsset[] {
	const cards = stories.filter((s) => s.sourceKind === "card");
	const byKey = new Map<
		string,
		{ readonly latest: StoryView; count: number }
	>();
	for (const story of cards) {
		const key = story.title.trim().toLowerCase() || story.id;
		const existing = byKey.get(key);
		if (existing === undefined) {
			byKey.set(key, { latest: story, count: 1 });
		} else {
			existing.count += 1;
			const prevTime = new Date(
				existing.latest.updatedAt ?? existing.latest.createdAt,
			).getTime();
			const curTime = new Date(story.updatedAt ?? story.createdAt).getTime();
			if (curTime > prevTime) {
				byKey.set(key, { latest: story, count: existing.count });
			}
		}
	}
	return [...byKey.entries()]
		.map(([key, entry]) => ({
			key,
			story: entry.latest,
			playCount: entry.count,
			summary:
				cleanRecap(entry.latest.recap) ||
				"已导入的角色卡设定，可随时换人设或换开场再开一局。",
		}))
		.sort((a, b) => {
			if ((a.story.pinned === true) !== (b.story.pinned === true)) {
				return a.story.pinned === true ? -1 : 1;
			}
			const ta = new Date(a.story.updatedAt ?? a.story.createdAt).getTime();
			const tb = new Date(b.story.updatedAt ?? b.story.createdAt).getTime();
			return tb - ta;
		});
}

export interface CardLibraryModalProps {
	readonly open: boolean;
	readonly stories: readonly StoryView[];
	readonly onClose: () => void;
	readonly onImportNewCard: () => void;
	readonly onStartFreshRun: (story: StoryView) => void;
}

/** 可复用「角色卡库」弹窗：浏览全部已导入角色卡，一键「换人设/换开场再开一局」或继续游玩。 */
export function CardLibraryModal({
	open,
	stories,
	onClose,
	onImportNewCard,
	onStartFreshRun,
}: CardLibraryModalProps) {
	const [query, setQuery] = useState("");
	useOverlayEscape("card-library-modal", open, onClose, "modal");

	const assets = useMemo(() => deriveReusableCardAssets(stories), [stories]);
	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (needle === "") return assets;
		return assets.filter((item) => {
			if (item.story.title.toLowerCase().includes(needle)) return true;
			if (item.summary.toLowerCase().includes(needle)) return true;
			return (item.story.tags ?? []).some((tag) =>
				tag.toLowerCase().includes(needle),
			);
		});
	}, [assets, query]);

	if (!open) return null;

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 已由 useOverlayEscape 统一处理
		<div
			className="scrim"
			role="presentation"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<dialog
				open
				className="dialog candidate-dialog card-lib-modal"
				aria-modal="true"
				aria-label="角色卡库"
				data-testid="card-library-modal"
			>
				<div className="candidate-head">
					<strong>角色卡库 · 共 {assets.length} 张</strong>
					<div className="candidate-head-acts">
						<button
							type="button"
							className="btn gold sm"
							onClick={() => {
								onClose();
								onImportNewCard();
							}}
						>
							＋ 导入角色卡
						</button>
						<button type="button" className="btn ghost sm" onClick={onClose}>
							关闭
						</button>
					</div>
				</div>
				{assets.length > 0 ? (
					<div className="card-lib-filter">
						<input
							type="search"
							className="v4in"
							aria-label="筛选角色卡"
							placeholder="按角色卡名、简介或标签筛选…"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
					</div>
				) : null}
				{filtered.length === 0 ? (
					<div className="card-lib-empty">
						<p className="muted">
							{assets.length === 0
								? "还没有导入过角色卡。导入 PNG / JSON 角色卡后会自动沉淀到这里，随时可换人设或换开场再开新局。"
								: `没有匹配「${query.trim()}」的角色卡。`}
						</p>
						{assets.length === 0 ? (
							<button
								type="button"
								className="btn gold sm"
								onClick={() => {
									onClose();
									onImportNewCard();
								}}
							>
								立即导入角色卡
							</button>
						) : null}
					</div>
				) : (
					<ul className="card-lib-grid" aria-label="可复用角色卡列表">
						{filtered.map((asset) => {
							const { story } = asset;
							return (
								<li key={asset.key} className="card-lib-item">
									<div className="card-lib-cover">
										<Cover storyId={story.id} title={story.title} />
									</div>
									<div className="card-lib-body">
										<div className="card-lib-top">
											<strong title={story.title}>{story.title}</strong>
											{asset.playCount > 1 ? (
												<span className="pill mute">
													已开 {asset.playCount} 局
												</span>
											) : null}
										</div>
										<p className="card-lib-desc">{asset.summary}</p>
										<div className="card-lib-acts">
											<button
												type="button"
												className="btn gold sm"
												onClick={() => {
													onClose();
													onStartFreshRun(story);
												}}
											>
												换人设/开场再开一局
											</button>
											<TLink
												className="btn ghost sm"
												to={`/stories/${encodeURIComponent(story.id)}/play`}
												onClick={onClose}
											>
												继续游玩
											</TLink>
										</div>
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</dialog>
		</div>
	);
}
