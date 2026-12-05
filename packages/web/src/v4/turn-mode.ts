import { WRITING_MODE_DESCRIPTORS } from "@dramaticer/core/writing";
import type { WritingMode } from "@dramaticer/protocol";
import type { SegOption } from "./ui";

/**
 * 故事页输入台「写法」分段选项：
 * 默认只暴露「快速」与「深度（实验）」；只有玩家手动启用 `native.plan-mode` 后才显示「规划（实验）」（I6）。
 */
export function getPlayTurnModeOptions(
	planModeEnabled: boolean,
): readonly SegOption<WritingMode>[] {
	return WRITING_MODE_DESCRIPTORS.filter(
		(item) => planModeEnabled || item.value !== "plan",
	).map((item) => ({ v: item.value, label: item.label }));
}

export const PLAY_TURN_MODE_SCOPE_HINT = "本故事固定写法，仅手动切换";

/**
 * 玩家手动切换当前故事写法（I6/G8）：先乐观更新本地态并请求保存，
 * 失败时回滚到切换前的值并显式报错，绝不静默吞错。
 */
export async function switchStoryTurnMode(params: {
	readonly storyId: string;
	readonly next: WritingMode;
	readonly previous: WritingMode;
	readonly current?: WritingMode;
	readonly getRollbackMode?: () => WritingMode;
	readonly onConfirmed?: (mode: WritingMode) => void;
	readonly setMode: (mode: WritingMode) => void;
	readonly updateSettings: (
		storyId: string,
		update: { readonly turnMode: WritingMode },
	) => Promise<unknown>;
	readonly onError: (error: unknown) => void;
	readonly isLatest?: () => boolean;
}): Promise<boolean> {
	if (params.next === (params.current ?? params.previous)) return true;
	params.setMode(params.next);
	try {
		await params.updateSettings(params.storyId, { turnMode: params.next });
		params.onConfirmed?.(params.next);
		return true;
	} catch (error) {
		if (params.isLatest === undefined || params.isLatest()) {
			params.setMode(params.getRollbackMode?.() ?? params.previous);
		}
		params.onError(error);
		return false;
	}
}
