import type { StoryView } from "@dramaticer/protocol";

/** 书架上的排序方式。 */
export type LibrarySort = "recent" | "title" | "floors";

export const LIBRARY_SORTS: readonly {
	readonly v: LibrarySort;
	readonly label: string;
}[] = [
	{ v: "recent", label: "最近更新" },
	{ v: "title", label: "标题" },
	{ v: "floors", label: "楼数" },
];

/** 排一本书需要的信息：最近更新时间与楼层数，来自概要接口。 */
export interface LibraryOrder {
	readonly updatedAt: string | null;
	readonly floors: number;
}

export function filterStories(
	stories: readonly StoryView[],
	query: string,
): readonly StoryView[] {
	const needle = query.trim().toLowerCase();
	if (needle === "") return stories;
	return stories.filter((story) => story.title.toLowerCase().includes(needle));
}

/** 楼数相同的书按最近更新先后排，避免顺序随接口返回变化。 */
export function sortStories(
	stories: readonly StoryView[],
	sort: LibrarySort,
	order: (story: StoryView) => LibraryOrder,
): readonly StoryView[] {
	const recent = (story: StoryView): string => {
		const value = order(story).updatedAt;
		return value === null ? story.createdAt : value;
	};
	return [...stories].sort((left, right) => {
		if (sort === "title") {
			return left.title.localeCompare(right.title, "zh-Hans-CN");
		}
		if (sort === "floors") {
			const gap = order(right).floors - order(left).floors;
			if (gap !== 0) return gap;
		}
		const a = recent(left);
		const b = recent(right);
		return a < b ? 1 : a > b ? -1 : 0;
	});
}
