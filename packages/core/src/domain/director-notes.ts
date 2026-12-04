import { assertPlainObject, rejectUnknownKeys } from "../json.js";

/** 手记修改动作：写入或删除一个键。 */
export const DIRECTOR_NOTE_ACTIONS = ["set", "delete"] as const;

export type DirectorNoteAction = (typeof DIRECTOR_NOTE_ACTIONS)[number];

/** 单条手记正文的最大长度。 */
export const MAX_DIRECTOR_NOTE_TEXT_CHARS = 2_000;

/** 一个楼层最多保存的手记修改条数。 */
export const MAX_DIRECTOR_NOTE_DIFFS_PER_FLOOR = 50;

/** 楼层上的一条手记修改；`set` 必须带正文，`delete` 不带正文。 */
export interface DirectorNoteDiff {
	readonly action: DirectorNoteAction;
	readonly key: string;
	readonly text?: string;
}

/** 一个楼层保存的手记修改集合。 */
export interface DirectorNoteRecord {
	readonly nodeId: string;
	readonly storyId: string;
	readonly diffs: readonly DirectorNoteDiff[];
	readonly createdAt: string;
}

export interface NewDirectorNoteInput {
	readonly nodeId: string;
	readonly storyId: string;
	readonly diffs: readonly DirectorNoteDiff[];
	readonly createdAt?: string;
}

/** 沿路径累加后的一条手记。 */
export interface DirectorNoteEntry {
	readonly key: string;
	readonly text: string;
}

/** 校验一条手记修改；字段路径写进错误信息。 */
export function assertDirectorNoteDiff(
	value: unknown,
	label: string,
): DirectorNoteDiff {
	const args = assertPlainObject(value, label);
	if (
		!(DIRECTOR_NOTE_ACTIONS as readonly string[]).includes(
			args.action as string,
		)
	) {
		throw new Error(
			`${label}.action 只能是 set 或 delete，收到 ${JSON.stringify(args.action)}`,
		);
	}
	if (typeof args.key !== "string" || args.key.trim().length === 0) {
		throw new Error(`${label}.key 必须是非空字符串`);
	}
	const key = args.key.trim();
	if (args.action === "delete") {
		rejectUnknownKeys(args, ["action", "key"], label);
		return { action: "delete", key };
	}
	rejectUnknownKeys(args, ["action", "key", "text"], label);
	if (typeof args.text !== "string") {
		throw new Error(`${label}.text 必须是字符串`);
	}
	if (args.text.length > MAX_DIRECTOR_NOTE_TEXT_CHARS) {
		throw new Error(
			`${label}.text 不能超过 ${MAX_DIRECTOR_NOTE_TEXT_CHARS} 字`,
		);
	}
	return { action: "set", key, text: args.text };
}

/** 校验一个楼层的手记修改数组；最多 50 条。 */
export function assertDirectorNoteDiffs(
	value: unknown,
	label: string,
): DirectorNoteDiff[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	if (value.length > MAX_DIRECTOR_NOTE_DIFFS_PER_FLOOR) {
		throw new Error(`${label} 最多 ${MAX_DIRECTOR_NOTE_DIFFS_PER_FLOOR} 条`);
	}
	return value.map((diff, index) =>
		assertDirectorNoteDiff(diff, `${label}[${index}]`),
	);
}

/**
 * 依次应用手记修改：`set` 覆盖同名键，`delete` 移除键；
 * 后写的楼层覆盖先前同名键。返回按键排序的条目。
 */
export function applyDirectorNoteDiffs(
	entries: readonly DirectorNoteEntry[],
	diffs: readonly DirectorNoteDiff[],
): DirectorNoteEntry[] {
	const map = new Map(entries.map((entry) => [entry.key, entry.text]));
	for (const diff of diffs) {
		if (diff.action === "set") {
			map.set(diff.key, diff.text ?? "");
		} else {
			map.delete(diff.key);
		}
	}
	return [...map.entries()]
		.map(([key, text]) => ({ key, text }))
		.sort((left, right) =>
			left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
		);
}

/** 深回合开始时注入的手记系统消息。 */
export function formatDirectorNotes(
	entries: readonly DirectorNoteEntry[],
): string {
	const lines = entries.map((entry) => `- ${entry.key}：${entry.text}`);
	return ["导演手记（跨回合的工作笔记；事实以台账为准）：", ...lines].join(
		"\n",
	);
}

/** 后台任务类型：在间隙里为下一轮准备候选行动与场景变化。 */
export const CANDIDATE_ACTIONS_JOB_KIND = "candidate_actions";

/** 一次调用必须产出的行动条数；场景变化另算一条。 */
export const CANDIDATE_ACTION_COUNT = 4;

/** 候选行动输入的楼层窗口：最近 3 楼原文。 */
export const CANDIDATE_WINDOW_FLOORS = 3;

export const DIRECTOR_CANDIDATE_KINDS = ["action", "scene_change"] as const;

export type DirectorCandidateKind = (typeof DIRECTOR_CANDIDATE_KINDS)[number];

export function isDirectorCandidateKind(
	value: unknown,
): value is DirectorCandidateKind {
	return (
		typeof value === "string" &&
		(DIRECTOR_CANDIDATE_KINDS as readonly string[]).includes(value)
	);
}

/** 某个楼层读出的一条候选；顺序按 `ordinal`。 */
export interface DirectorCandidateAction {
	readonly id: string;
	readonly storyId: string;
	readonly nodeId: string;
	readonly ordinal: number;
	readonly kind: DirectorCandidateKind;
	readonly text: string;
	readonly createdAt: string;
}

export interface NewDirectorCandidateActionInput {
	readonly kind: DirectorCandidateKind;
	readonly text: string;
}

export interface ReplaceDirectorCandidateActionsOptions {
	readonly storyId: string;
	readonly nodeId: string;
	readonly actions: readonly NewDirectorCandidateActionInput[];
	readonly createdAt?: string;
}

/** 模型输出：4 条行动加 1 条场景变化，顺序固定为行动在前。 */
export interface CandidateActions {
	readonly actions: readonly string[];
	readonly sceneChange: string;
}

/**
 * 运行内的导演手记修改：`note_write` 逐次追加，提交楼层时才写入
 * `director_notes`。提交前不落库，其他楼层与其他分支都读不到。
 */
export class TurnNoteController {
	#diffs: DirectorNoteDiff[] = [];

	get pending(): readonly DirectorNoteDiff[] {
		return this.#diffs;
	}

	/** 校验并追加一批修改；超过每楼上限时整批拒绝。 */
	apply(value: unknown): readonly DirectorNoteDiff[] {
		const diffs = assertDirectorNoteDiffs(value, "note_write.diffs");
		if (diffs.length === 0) {
			throw new Error("note_write.diffs 至少要有一条");
		}
		if (this.#diffs.length + diffs.length > MAX_DIRECTOR_NOTE_DIFFS_PER_FLOOR) {
			throw new Error(
				`note_write.diffs 每楼最多 ${MAX_DIRECTOR_NOTE_DIFFS_PER_FLOOR} 条，本轮已有 ${this.#diffs.length} 条`,
			);
		}
		this.#diffs.push(...diffs);
		return diffs;
	}
}
