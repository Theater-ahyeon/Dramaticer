import type { MemoryView } from "./memory-types";

const DEFAULT_CHAPTER_FLOOR_SPAN = 20;
const posNum = (v: unknown): v is number => typeof v === "number" && v > 0;

interface FloorSpan {
	readonly startFloorNo: number | null;
	readonly endFloorNo: number | null;
}

export interface TimelineSceneEntry extends FloorSpan {
	readonly scene: MemoryView["timeline"][number];
}

export interface TimelineChapterGroup extends FloorSpan {
	readonly chapterNo: number;
	readonly totalFloors: number;
	readonly scenes: readonly TimelineSceneEntry[];
}

export interface ChapterTocScene extends FloorSpan {
	readonly id: string;
	readonly title: string;
	readonly rangeLabel: string;
	readonly summary: string;
}

export interface ChapterTocGroup extends FloorSpan {
	readonly chapterNo: number;
	readonly title: string;
	readonly rangeLabel: string;
	readonly scenes: readonly ChapterTocScene[];
}

/** 格式化场次或章节的起止楼层号标签（如「第 1–4 楼」）。 */
export function formatFloorSpanLabel(
	start: number | null,
	end: number | null,
): string {
	if (start === null && end === null) return "";
	if (start === end || end === null) return `第 ${start} 楼`;
	return start === null ? `第 ${end} 楼` : `第 ${start}–${end} 楼`;
}

/** 将时间线场次按章节分组，并为每场补齐起止楼层号（记忆时间线与游玩页目录共用）。 */
export function groupTimelineChapters(
	timeline: MemoryView["timeline"],
): readonly TimelineChapterGroup[] {
	if (timeline.length === 0) return [];
	let cursor = 0;
	const entries: TimelineSceneEntry[] = timeline.map((scene) => {
		const start = posNum(scene.startFloorNo) ? scene.startFloorNo : cursor + 1;
		const end = posNum(scene.endFloorNo)
			? scene.endFloorNo
			: start + Math.max(1, scene.floors) - 1;
		cursor = Math.max(cursor, end);
		return { scene, startFloorNo: start, endFloorNo: end };
	});
	const useExplicit =
		new Set(
			timeline
				.map((s) => s.chapterNo)
				.filter((n): n is number => posNum(n) && n >= 1),
		).size > 1;
	const groups: { ch: number; total: number; scenes: TimelineSceneEntry[] }[] =
		[];
	for (const entry of entries) {
		const last = groups.at(-1);
		const ch = useExplicit
			? posNum(entry.scene.chapterNo) && entry.scene.chapterNo >= 1
				? entry.scene.chapterNo
				: (last?.ch ?? 1)
			: last === undefined || last.total >= DEFAULT_CHAPTER_FLOOR_SPAN
				? (last?.ch ?? 0) + 1
				: last.ch;
		if (last !== undefined && last.ch === ch) {
			last.scenes.push(entry);
			last.total += entry.scene.floors;
		} else {
			groups.push({ ch, total: entry.scene.floors, scenes: [entry] });
		}
	}
	return groups.map((g) => ({
		chapterNo: g.ch,
		startFloorNo: g.scenes[0]?.startFloorNo ?? null,
		endFloorNo: g.scenes.at(-1)?.endFloorNo ?? null,
		totalFloors: g.total,
		scenes: g.scenes,
	}));
}

/** 提炼单行一句话摘要，避免长段在目录项里溢出。 */
export function formatTocSummary(
	summary: string,
	present: readonly string[],
	maxLen = 56,
): string {
	const flat = summary.replace(/\s+/g, " ").trim();
	if (flat.length === 0) {
		return present.length > 0 ? `在场：${present.join("、")}` : "暂无场次摘要";
	}
	if (flat.length <= maxLen) return flat;
	const end = flat.search(/[。！？!?]/);
	return end >= 8 && end + 1 <= maxLen
		? flat.slice(0, end + 1)
		: `${flat.slice(0, maxLen).trimEnd()}…`;
}

/** 将故事时间线聚合为游玩页「目录」章节与场次快跳条目。 */
export function buildChapterToc(
	timeline: MemoryView["timeline"],
): readonly ChapterTocGroup[] {
	return groupTimelineChapters(timeline).map((ch) => ({
		chapterNo: ch.chapterNo,
		title: `第 ${ch.chapterNo} 章`,
		startFloorNo: ch.startFloorNo,
		endFloorNo: ch.endFloorNo,
		rangeLabel: formatFloorSpanLabel(ch.startFloorNo, ch.endFloorNo),
		scenes: ch.scenes.map(({ scene, startFloorNo, endFloorNo }) => ({
			id: scene.id,
			title: scene.title,
			startFloorNo,
			endFloorNo,
			rangeLabel: formatFloorSpanLabel(startFloorNo, endFloorNo),
			summary: formatTocSummary(scene.summary, scene.present),
		})),
	}));
}

/** 在当前已加载楼层中按起始楼号解析对应的节点 ID，用于直跳 `jumpToNode`。 */
export function resolveTocStartNodeId(
	nodes: readonly { readonly id: string }[],
	metaById: ReadonlyMap<string, { readonly no: number }>,
	startFloorNo: number | null,
): string | null {
	if (!posNum(startFloorNo) || !Number.isInteger(startFloorNo)) return null;
	return nodes.find((n) => metaById.get(n.id)?.no === startFloorNo)?.id ?? null;
}
