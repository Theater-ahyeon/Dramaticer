import { useCallback, useEffect } from "react";
import {
	STUDIO_RESOURCE_KEYS,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

export interface ScopeOption {
	readonly value: string;
	readonly label: string;
}

export interface StoryBindBarProps {
	readonly selectedStoryId: string;
	readonly onSelectStoryId: (storyId: string) => void;
	readonly scopeFilter?: string;
	readonly scopeOptions?: readonly ScopeOption[];
	readonly onScopeFilterChange?: (next: string) => void;
	readonly canBind: boolean;
	readonly isBound?: boolean;
	readonly busy: boolean;
	readonly bindLabel?: string;
	readonly onBindToStory: () => void;
	readonly onUnbindFromStory?: () => void;
}

/** 资产库工作室共用的目标故事选择、作用域筛选与「绑定并应用到当前故事」工具条。 */
export function StoryBindBar({
	selectedStoryId,
	onSelectStoryId,
	scopeFilter,
	scopeOptions,
	onScopeFilterChange,
	canBind,
	isBound = false,
	busy,
	bindLabel = "绑定并应用到当前故事",
	onBindToStory,
	onUnbindFromStory,
}: StoryBindBarProps) {
	const { api, store } = useStudioDeps();
	const fetcher = useCallback(() => api.listStories(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.stories, fetcher);
	const stories = res.data ?? [];
	const ready = res.status === "ready" && !res.fetching && !res.stale;
	const valid = ready && stories.some((s) => s.id === selectedStoryId);

	useEffect(() => {
		if (!ready) return;
		if (!valid && selectedStoryId) onSelectStoryId("");
		else if (!selectedStoryId && stories[0]?.id) onSelectStoryId(stories[0].id);
	}, [ready, valid, selectedStoryId, stories, onSelectStoryId]);

	return (
		<div className="studio-bar" data-testid="studio-story-bind-bar">
			<select
				className="studio-select"
				aria-label="目标故事"
				data-testid="studio-story-select"
				disabled={busy || !ready}
				value={valid ? selectedStoryId : ""}
				onChange={(e) => onSelectStoryId(e.target.value)}
			>
				{!ready ? (
					<option value="">
						{res.error ? "无法读取目标故事" : "正在读取故事…"}
					</option>
				) : stories.length === 0 ? (
					<option value="">暂无故事</option>
				) : (
					stories.map((s) => (
						<option key={s.id} value={s.id}>
							{s.title}
						</option>
					))
				)}
			</select>
			{res.error && !res.fetching ? (
				<button
					type="button"
					className="studio-btn"
					onClick={() => store.invalidate(STUDIO_RESOURCE_KEYS.stories)}
				>
					重新读取故事
				</button>
			) : null}

			{scopeOptions && scopeFilter !== undefined && onScopeFilterChange ? (
				<select
					className="studio-select"
					aria-label="作用域筛选"
					data-testid="studio-scope-filter"
					value={scopeFilter}
					onChange={(e) => onScopeFilterChange(e.target.value)}
				>
					{scopeOptions.map((opt) => (
						<option key={opt.value} value={opt.value}>
							{opt.label}
						</option>
					))}
				</select>
			) : null}

			<button
				type="button"
				className="studio-btn studio-btn-primary"
				disabled={busy || !valid || !canBind}
				data-testid="studio-bind-story-btn"
				onClick={onBindToStory}
			>
				{bindLabel}
			</button>

			{isBound && onUnbindFromStory ? (
				<button
					type="button"
					className="studio-btn"
					disabled={busy || !valid}
					data-testid="studio-unbind-story-btn"
					onClick={onUnbindFromStory}
				>
					解除故事绑定
				</button>
			) : null}
		</div>
	);
}
