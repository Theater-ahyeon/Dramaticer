import {
	DIRECTOR_LINE_DIFF_ACTIONS,
	DIRECTOR_LINE_KINDS,
	DIRECTOR_LINE_KIND_LABELS,
	DIRECTOR_PUSH_KINDS,
	DIRECTOR_PUSH_LABELS,
	type DirectorLine,
	type DirectorLineDiff,
	type DirectorLineDiffAction,
	type DirectorLineKind,
	type DirectorLineRecord,
	type DirectorLineState,
	type DirectorPush,
	MAX_DIRECTOR_LINE_DIFFS_PER_FLOOR,
	MAX_DIRECTOR_LINE_ID_CHARS,
	MAX_DIRECTOR_LINE_PREPARATIONS,
	MAX_DIRECTOR_LINE_TEXT_CHARS,
	type NewDirectorLineRecordInput,
	applyDirectorLineDiffs,
	assertDirectorLine,
	assertDirectorLineDiff,
	assertDirectorLineDiffs,
	assertDirectorPush,
	assertPromiseBudget,
	collectDirectorLineHistoryIds,
	countOpenPromises,
	directorLineRemaining,
	isDirectorLineKind,
	isDirectorPush,
} from "../domain/director-lines.js";
import type { StoryStore } from "../store/story-store.js";

export {
	DIRECTOR_LINE_DIFF_ACTIONS,
	DIRECTOR_LINE_KINDS,
	DIRECTOR_LINE_KIND_LABELS,
	DIRECTOR_PUSH_KINDS,
	DIRECTOR_PUSH_LABELS,
	type DirectorLine,
	type DirectorLineDiff,
	type DirectorLineDiffAction,
	type DirectorLineKind,
	type DirectorLineRecord,
	type DirectorLineState,
	type DirectorPush,
	MAX_DIRECTOR_LINE_DIFFS_PER_FLOOR,
	MAX_DIRECTOR_LINE_ID_CHARS,
	MAX_DIRECTOR_LINE_PREPARATIONS,
	MAX_DIRECTOR_LINE_TEXT_CHARS,
	type NewDirectorLineRecordInput,
	applyDirectorLineDiffs,
	assertDirectorLine,
	assertDirectorLineDiff,
	assertDirectorLineDiffs,
	assertDirectorPush,
	assertPromiseBudget,
	collectDirectorLineHistoryIds,
	countOpenPromises,
	directorLineRemaining,
	isDirectorLineKind,
	isDirectorPush,
};

/** 线在写作模型眼里的简短写法：谁想要什么，阻碍是什么。 */
export function formatDirectorLine(line: DirectorLine): string {
	return `${line.who}想要${line.want}，阻碍是${line.obstacle}`;
}

export type DirectorIntentKind = "push" | "free" | "none";

export interface DirectorIntent {
	readonly kind: DirectorIntentKind;
	/** 交出方向时的推进档位；其余为 null。 */
	readonly push: DirectorPush | null;
	/** 判断依据，写进决策记录。 */
	readonly basis: string;
}

/** 推进类说法去掉空白与标点后的最长字数；更长的一律当作玩家自己的行动。 */
export const PUSH_PHRASE_MAX_CHARS = 10;

const PUSH_PHRASES: readonly (readonly [DirectorPush, RegExp])[] = [
	["jump", /^(大幅度?|大大)(推进|推动)(剧情)?(发展)?$/u],
	["quick", /^(快速|加快|快点|快进)(推进|推动)?(剧情)?(发展)?$/u],
	[
		"advance",
		/^(继续|接着|然后呢?|往下|下一步|推进|推动)(吧|写|剧情|推进|发展|剧情发展)?$|^(goon|continue|next)$/iu,
	],
];

/**
 * 看内容不看字数：按了推进按钮，或消息是「继续、推进剧情」这类固定说法，
 * 才算把方向交出来；其余自由输入不论长短都是玩家自己的决定。
 */
export function readPlayerIntent(
	playerMessage: string | null,
	push: DirectorPush | null,
): DirectorIntent {
	if (push !== null) {
		return {
			kind: "push",
			push,
			basis: `玩家按了「${DIRECTOR_PUSH_LABELS[push]}」`,
		};
	}
	if (playerMessage === null) {
		return { kind: "none", push: null, basis: "这一轮没有玩家消息" };
	}
	if (playerMessage.trim().length === 0) {
		return { kind: "none", push: null, basis: "这一轮没有玩家消息" };
	}
	const bare = playerMessage.replace(/[\s\p{P}\p{S}]+/gu, "");
	if (bare.length === 0) {
		return { kind: "push", push: "advance", basis: "玩家只发了标点" };
	}
	if (bare.length <= PUSH_PHRASE_MAX_CHARS) {
		for (const [kind, pattern] of PUSH_PHRASES) {
			if (pattern.test(bare)) {
				return {
					kind: "push",
					push: kind,
					basis: `玩家说的是「${DIRECTOR_PUSH_LABELS[kind]}」这类说法`,
				};
			}
		}
	}
	return { kind: "free", push: null, basis: "玩家写了自己的行动" };
}

/** 玩家置顶的线，存在故事级的小配置里。 */
export function readPinnedLineIds(
	store: StoryStore,
	storyId: string,
): string[] {
	const value = store.getStoryValue(storyId, "pinnedLines");
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}
