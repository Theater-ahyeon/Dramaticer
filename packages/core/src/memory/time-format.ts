/**
 * 把楼层或故事时间差格式化为统一的相对时间标签：`距今 X 天前 · 第 Y 楼`。
 * 没有具体日期差时只靠楼层时默认 0 天（同一天），也可传入显式 `storyDaysAgo`。
 */
function parseStoryDayMs(value: string | null | undefined): number | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (trimmed.length === 0) return null;
	const parsed = Date.parse(trimmed);
	if (Number.isFinite(parsed)) return parsed;
	const dayMatch = /^第\s*(\d+)\s*[天日]/.exec(trimmed);
	if (dayMatch?.[1] !== undefined) {
		return Number(dayMatch[1]) * 86_400_000;
	}
	return null;
}

export function isParseableStoryTime(
	value: string | null | undefined,
): boolean {
	return parseStoryDayMs(value) !== null;
}

export function computeStoryDaysAgo(
	targetIso: string | null | undefined,
	nowIso: string | null | undefined,
): number {
	const targetMs = parseStoryDayMs(targetIso);
	const nowMs = parseStoryDayMs(nowIso);
	if (targetMs === null || nowMs === null) return 0;
	const diffDays = Math.floor((nowMs - targetMs) / 86_400_000);
	return diffDays > 0 ? diffDays : 0;
}

export function formatRelativeStoryTime(input: {
	readonly storyDaysAgo?: number | null;
	readonly floorNo?: number | null;
	readonly targetTime?: string | null;
	readonly nowTime?: string | null;
	readonly fallbackTargetTime?: string | null;
	readonly fallbackNowTime?: string | null;
}): string {
	let days: number;
	if (input.storyDaysAgo !== undefined && input.storyDaysAgo !== null) {
		days = Math.max(0, Math.floor(input.storyDaysAgo));
	} else if (
		isParseableStoryTime(input.targetTime) &&
		isParseableStoryTime(input.nowTime)
	) {
		days = computeStoryDaysAgo(input.targetTime, input.nowTime);
	} else {
		days = computeStoryDaysAgo(
			input.fallbackTargetTime ?? input.targetTime,
			input.fallbackNowTime ?? input.nowTime,
		);
	}
	if (
		input.floorNo !== undefined &&
		input.floorNo !== null &&
		Number.isInteger(input.floorNo) &&
		input.floorNo > 0
	) {
		return `距今 ${days} 天前 · 第 ${input.floorNo} 楼`;
	}
	return `距今 ${days} 天前`;
}
