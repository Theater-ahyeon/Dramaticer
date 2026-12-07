import type {
	GlobalSearchHitView,
	GlobalSearchResponse,
	StoryView,
} from "@dramaticer/protocol";
import type { KeyboardEvent, ReactNode } from "react";
import {
	resolveGlobalSearchHitPath,
	splitSearchHighlight,
} from "../api/search";
import { storyAgo } from "./LibraryStoryViews";
import type {
	BatchImportProgress,
	ShelfSourceFilter,
} from "./library-batch-import";
import { TLink, isImeComposing } from "./ui";

const SOURCE_OPTIONS: readonly {
	readonly value: ShelfSourceFilter;
	readonly label: string;
}[] = [
	{ value: "all", label: "全部" },
	{ value: "card", label: "角色卡" },
	{ value: "canon", label: "原著" },
	{ value: "worldsmith", label: "创世" },
	{ value: "blank", label: "空白" },
];

function renderLibraryHighlight(text: string, query: string): ReactNode {
	const parts = splitSearchHighlight(text, query);
	return parts.map(([segment, matched], idx) =>
		matched ? (
			<mark
				key={`${idx}-${segment}`}
				style={{
					background: "var(--cinnabar-wash)",
					color: "var(--cinnabar-ink)",
					borderRadius: 3,
					padding: "0 2px",
				}}
			>
				{segment}
			</mark>
		) : (
			<span key={`${idx}-${segment}`}>{segment}</span>
		),
	);
}

/** 书架来源与标签筛选条。 */
export function LibraryFilterBar({
	sourceFilter,
	sourceCounts,
	allTags,
	selectedTag,
	onSourceFilterChange,
	onSelectedTagChange,
}: {
	readonly sourceFilter: ShelfSourceFilter;
	readonly sourceCounts: Readonly<Record<ShelfSourceFilter, number>>;
	readonly allTags: readonly { readonly tag: string; readonly count: number }[];
	readonly selectedTag: string | null;
	readonly onSourceFilterChange: (value: ShelfSourceFilter) => void;
	readonly onSelectedTagChange: (value: string | null) => void;
}) {
	return (
		<div className="lib-filters" aria-label="筛选条">
			<fieldset className="lib-chip-row" aria-label="按来源筛选">
				{SOURCE_OPTIONS.map((opt) => (
					<button
						key={opt.value}
						type="button"
						className="lib-chip"
						aria-pressed={sourceFilter === opt.value}
						onClick={() => onSourceFilterChange(opt.value)}
					>
						{opt.label}
						<span className="lib-chip-n">{sourceCounts[opt.value]}</span>
					</button>
				))}
			</fieldset>
			{allTags.length > 0 ? (
				<fieldset className="lib-chip-row" aria-label="按标签筛选">
					<button
						type="button"
						className="lib-chip"
						aria-pressed={selectedTag === null}
						onClick={() => onSelectedTagChange(null)}
					>
						全部标签
					</button>
					{allTags.map((item) => (
						<button
							key={item.tag}
							type="button"
							className="lib-chip"
							aria-pressed={
								selectedTag?.toLowerCase() === item.tag.toLowerCase()
							}
							onClick={() =>
								onSelectedTagChange(
									selectedTag?.toLowerCase() === item.tag.toLowerCase()
										? null
										: item.tag,
								)
							}
						>
							#{item.tag}
							<span className="lib-chip-n">{item.count}</span>
						</button>
					))}
				</fieldset>
			) : null}
		</div>
	);
}

/** 跨故事全文检索分组命中列表（含关键词高亮与键盘焦点）。 */
export function LibraryGlobalSearchGroups({
	result,
	activeIndex,
	onHoverIndex,
}: {
	readonly result: GlobalSearchResponse;
	readonly activeIndex: number;
	readonly onHoverIndex: (index: number) => void;
}) {
	let flatIdx = 0;
	return (
		<>
			{result.groups.map((group) => (
				<div key={group.key} style={{ display: "grid", gap: 6 }}>
					<div
						style={{
							display: "flex",
							alignItems: "center",
							justifyContent: "space-between",
							fontSize: "var(--t-xs)",
							color: "var(--muted)",
							fontWeight: 600,
						}}
					>
						<span>{group.label}</span>
						<span>{group.hits.length} 条</span>
					</div>
					<ul className="archived-list">
						{group.hits.map((hit) => {
							const itemIndex = flatIdx;
							flatIdx += 1;
							const active = itemIndex === activeIndex;
							return (
								<li key={hit.id}>
									<TLink
										className="archived-item"
										to={resolveGlobalSearchHitPath(hit)}
										aria-selected={active}
										style={{
											textDecoration: "none",
											color: "inherit",
											...(active
												? {
														background: "var(--cinnabar-wash)",
														borderColor: "var(--cinnabar)",
													}
												: {}),
										}}
										onMouseEnter={() => onHoverIndex(itemIndex)}
									>
										<div
											className="archived-meta"
											style={{
												flex: 1,
												minWidth: 0,
												display: "grid",
												gap: 4,
											}}
										>
											<div
												style={{
													display: "flex",
													alignItems: "center",
													gap: 6,
													flexWrap: "wrap",
												}}
											>
												<span className="lib-badge">{hit.storyTitle}</span>
												{hit.floorNo !== null ? (
													<span className="pill">第 {hit.floorNo} 楼</span>
												) : null}
												<strong>
													{renderLibraryHighlight(hit.title, result.query)}
												</strong>
											</div>
											{hit.snippet.length > 0 ? (
												<span className="muted">
													{renderLibraryHighlight(hit.snippet, result.query)}
												</span>
											) : null}
										</div>
										<span className="muted">前往 →</span>
									</TLink>
								</li>
							);
						})}
					</ul>
				</div>
			))}
		</>
	);
}

/** 批量导入进度队列面板。 */
export function LibraryBatchImportQueue({
	batchImport,
	onClose,
}: {
	readonly batchImport: BatchImportProgress;
	readonly onClose: () => void;
}) {
	return (
		<section
			className="lib-import-queue"
			aria-label="批量导入进度"
			aria-live="polite"
		>
			<div className="lib-import-head">
				<strong>
					{batchImport.running
						? `正在导入 (${batchImport.completed}/${batchImport.total})：${batchImport.currentFileName ?? ""}`
						: `批量导入完成：成功 ${batchImport.succeeded}，失败 ${batchImport.failed}`}
				</strong>
				{!batchImport.running ? (
					<button type="button" className="btn ghost sm" onClick={onClose}>
						关闭
					</button>
				) : null}
			</div>
			<ul className="lib-import-list">
				{batchImport.items.map((item, idx) => (
					<li key={`${item.fileName}-${idx}`} data-status={item.status}>
						<span className="lib-import-name">{item.fileName}</span>
						<span className="lib-import-state">
							{item.status === "pending" ? (
								"排队中"
							) : item.status === "importing" ? (
								"导入中…"
							) : item.status === "done" && item.storyId !== undefined ? (
								<TLink to={`/stories/${encodeURIComponent(item.storyId)}/play`}>
									✓ {item.storyTitle ?? "已入库"}
								</TLink>
							) : (
								`✕ ${item.error ?? "导入失败"}`
							)}
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}

/** 书架搜索框键盘导航（Escape 清空、上下方向键切换命中、Enter 跳转）。 */
export function handleLibrarySearchKeyDown(
	event: KeyboardEvent<HTMLInputElement>,
	input: {
		readonly searchQuery: string;
		readonly flatHits: readonly GlobalSearchHitView[];
		readonly activeIndex: number;
		readonly onClear: () => void;
		readonly onChangeIndex: (updater: (prev: number) => number) => void;
		readonly onNavigate: (path: string) => void;
	},
): void {
	if (isImeComposing(event)) return;
	if (event.key === "Escape" && input.searchQuery !== "") {
		event.preventDefault();
		input.onClear();
		return;
	}
	if (input.flatHits.length === 0) return;
	if (event.key === "ArrowDown") {
		event.preventDefault();
		input.onChangeIndex((prev) =>
			Math.min(prev + 1, input.flatHits.length - 1),
		);
	} else if (event.key === "ArrowUp") {
		event.preventDefault();
		input.onChangeIndex((prev) => Math.max(prev - 1, 0));
	} else if (event.key === "Enter") {
		const hit = input.flatHits[input.activeIndex];
		if (hit !== undefined) {
			event.preventDefault();
			input.onNavigate(resolveGlobalSearchHitPath(hit));
		}
	}
}

/** 未连接模型提示与空筛选回退提示。 */
export function LibraryEmptyFilterNotice({
	hasActiveFilter,
	onReset,
}: {
	readonly hasActiveFilter: boolean;
	readonly onReset: () => void;
}) {
	return (
		<p className="v4empty">
			没有找到符合条件的故事。
			{hasActiveFilter ? (
				<>
					{" "}
					<button type="button" className="btn ghost sm" onClick={onReset}>
						重置筛选
					</button>
				</>
			) : null}
		</p>
	);
}

/** 已移出书架列表面板。 */
export function LibraryArchivedShelf({
	archivedStories,
	archivedLoading,
	archivedError,
	restoringId,
	onRetry,
	onRestore,
}: {
	readonly archivedStories: readonly StoryView[] | null;
	readonly archivedLoading: boolean;
	readonly archivedError: string | null;
	readonly restoringId: string | null;
	readonly onRetry: () => void;
	readonly onRestore: (story: StoryView) => void;
}) {
	return (
		<section className="archived-shelf" aria-label="已移出书架">
			<div className="archived-head">
				<h2>已移出书架</h2>
				<span className="muted">
					移出的故事保留全部楼层与状态，随时可恢复。
				</span>
			</div>
			{archivedError !== null ? (
				<div className="v4err" role="alert">
					<span>{archivedError}</span>
					<button
						type="button"
						className="btn ghost sm"
						style={{ marginInlineStart: 8 }}
						onClick={onRetry}
					>
						重试
					</button>
				</div>
			) : archivedLoading && archivedStories === null ? (
				<p className="muted">正在读取…</p>
			) : archivedStories === null || archivedStories.length === 0 ? (
				<p className="muted">没有移出书架的故事。</p>
			) : (
				<ul className="archived-list">
					{archivedStories.map((story) => (
						<li className="archived-item" key={story.id}>
							<div className="archived-meta">
								<strong>{story.title}</strong>
								<span className="muted">
									移出于{" "}
									{story.archivedAt
										? story.archivedAt.slice(0, 10)
										: storyAgo(story.createdAt)}
								</span>
							</div>
							<button
								type="button"
								className="btn sm gold"
								disabled={restoringId === story.id}
								onClick={() => onRestore(story)}
							>
								{restoringId === story.id ? "恢复中…" : "恢复到书架"}
							</button>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
