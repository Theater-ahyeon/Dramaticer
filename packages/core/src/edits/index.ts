import {
	PLAYER_EDIT_KINDS,
	type PlayerEdit,
	type PlayerEditKind,
	type PlayerEditSource,
	isPlayerEditKind,
} from "../domain/edits.js";
import type { LoreEntry } from "../domain/memory.js";
import { ReplayConflictError } from "../domain/replay.js";
import {
	compileExcludedLoreMatchers,
	matchesExcludedLore,
} from "../domain/story-settings.js";
import { type JsonValue, isJsonObject } from "../json.js";
import { isLedgerNamespace, validateLedgerDiff } from "../ledger/schema.js";
import type { StoryStore } from "../store/story-store.js";

export {
	PLAYER_EDIT_KINDS,
	type NewPlayerEdit,
	type PlayerEdit,
	type PlayerEditKind,
	type PlayerEditSource,
	isPlayerEditKind,
} from "../domain/edits.js";

export type EditReadStore = Pick<
	StoryStore,
	"getHead" | "getPathToNode" | "listPlayerEdits"
>;

export type GuardBackgroundStore = EditReadStore &
	Pick<StoryStore, "savePlayerEdit">;

/** 根到给定楼层（不给时是当前 head）的楼层 id；分支隔离靠它。 */
export function editPathIds(
	store: Pick<StoryStore, "getHead" | "getPathToNode">,
	storyId: string,
	nodeId: string | null,
): ReadonlySet<string> {
	const anchor = nodeId ?? store.getHead(storyId)?.id ?? null;
	if (anchor === null) return new Set();
	return new Set(store.getPathToNode(anchor).map((node) => node.id));
}

/** 某一类对象在当前路径上生效的修改；每个对象只留最后一条。 */
export function readEffectiveEdits(
	store: EditReadStore,
	storyId: string,
	nodeId: string | null,
	kind: PlayerEditKind,
): Map<string, PlayerEdit> {
	const edits = store.listPlayerEdits(storyId, { kind });
	const result = new Map<string, PlayerEdit>();
	if (edits.length === 0) return result;
	let ids: ReadonlySet<string> | null = null;
	for (const edit of edits) {
		if (edit.source === "rejected") continue;
		if (edit.nodeId !== null) {
			if (ids === null) ids = editPathIds(store, storyId, nodeId);
			if (!ids.has(edit.nodeId)) continue;
		}
		result.set(edit.target, edit);
	}
	return result;
}

/** 一个对象在当前路径上的修改历史，从旧到新；被挡下的后台写入也列出。 */
export function readEditHistory(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	kind: PlayerEditKind,
	target: string,
): PlayerEdit[] {
	const edits = store.listPlayerEdits(storyId, { kind, target });
	if (edits.length === 0) return [];
	let ids: ReadonlySet<string> | null = null;
	return edits.filter((edit) => {
		if (edit.nodeId === null) return true;
		if (ids === null) ids = editPathIds(store, storyId, nodeId);
		return ids.has(edit.nodeId);
	});
}

/**
 * 后台或 AI 想改一个对象：锁定时拒绝并留痕，返回 false；
 * 调用方拿到 false 只能把内容当作建议。
 */
export function guardBackgroundWrite(
	store: GuardBackgroundStore,
	storyId: string,
	nodeId: string | null,
	kind: PlayerEditKind,
	target: string,
	attempted: JsonValue | null,
	writer: string,
): boolean {
	const current = readEffectiveEdits(store, storyId, nodeId, kind).get(target);
	if (current === undefined) return true;
	if (!current.locked) {
		// 没锁的对象交还给后台：撤掉玩家的覆盖，后台这次写的内容才看得见。
		if (current.value !== null || current.disabled) {
			store.savePlayerEdit({
				storyId,
				nodeId,
				kind,
				target,
				value: null,
				source: "ai",
				note: `${writer} 更新了这一项`,
			});
		}
		return true;
	}
	store.savePlayerEdit({
		storyId,
		nodeId,
		kind,
		target,
		value: attempted,
		locked: true,
		source: "rejected",
		note: `${writer} 的写入被锁定挡下`,
	});
	return false;
}

/** 回滚到历史里的某一条：追加一条内容相同的修改。 */
export function rollbackPlayerEdit(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	editId: number,
): PlayerEdit {
	const source = store
		.listPlayerEdits(storyId)
		.find((edit) => edit.id === editId);
	if (source === undefined) throw new Error(`修改记录不存在：${editId}`);
	if (source.source === "rejected") {
		throw new Error(`被拒绝的写入不能回滚：#${editId}`);
	}
	const anchor = nodeId ?? store.getHead(storyId)?.id ?? null;
	if (
		source.nodeId !== null &&
		!editPathIds(store, storyId, anchor).has(source.nodeId)
	) {
		throw new Error(`修改记录 #${editId} 不在这条分支上`);
	}
	if (source.kind === "state" || source.kind === "pref") {
		const path =
			source.kind === "state"
				? (JSON.parse(source.target) as string[])
				: ["userWill", source.target];
		const val = source.kind === "pref" && source.disabled ? null : source.value;
		applyPlayerDiffEdit(store, storyId, anchor, path, val, source.kind);
	}
	return store.savePlayerEdit({
		storyId,
		nodeId: anchor,
		kind: source.kind,
		target: source.target,
		value: source.value,
		locked: true,
		disabled: source.disabled,
		source: "player",
		note: `回滚到 #${editId}`,
	});
}

export function stateTargetOf(path: readonly string[]): string {
	return JSON.stringify(path);
}

function applyPlayerDiffEdit(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	path: readonly string[],
	value: JsonValue | null,
	mode: "state" | "pref",
): void {
	if (
		mode === "state" &&
		typeof store.getActiveStagingReplay === "function" &&
		store.getActiveStagingReplay(storyId) !== null
	) {
		throw new ReplayConflictError(
			"后台重放正在进行中，暂不能修改或锁定台账状态，请等待重放完成或先中止重放",
		);
	}
	const anchor = nodeId ?? store.getHead(storyId)?.id ?? null;
	if (anchor === null) {
		throw new Error(
			mode === "pref"
				? "故事还没有楼层，无法修改偏好"
				: "故事还没有楼层，无法修改状态",
		);
	}
	const diff =
		value === null
			? ({ path, op: "delete", source: "player" } as const)
			: ({ path, op: "set", value, source: "player" } as const);
	// 玩家的修改走与后台相同的格式校验（I12）。
	if (mode === "pref" || isLedgerNamespace(path[0] ?? "")) {
		validateLedgerDiff(diff);
	}
	store.appendStateDiffs([
		{
			...diff,
			storyId,
			nodeId: anchor,
			reason: mode === "pref" ? "玩家回滚偏好" : "玩家直接修改",
		},
	]);
}

/** 玩家直接改一个状态值：校验、写入台账、记一条修改并锁定。 */
export function editState(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	path: readonly string[],
	value: JsonValue | null,
): PlayerEdit {
	if (path.length === 0) throw new Error("状态路径不能为空");
	const target = stateTargetOf(path);
	applyPlayerDiffEdit(store, storyId, nodeId, path, value, "state");
	return store.savePlayerEdit({
		storyId,
		nodeId: nodeId ?? store.getHead(storyId)?.id ?? null,
		kind: "state",
		target,
		value,
		locked: true,
		source: "player",
	});
}

/** 设定条目在这个故事里的样子：卡里的原样、玩家的修改、是否停用。 */
export interface LoreCopyEntry {
	readonly entry: LoreEntry;
	readonly original: LoreEntry;
	readonly edited: boolean;
	readonly disabled: boolean;
	readonly locked: boolean;
}

/**
 * 故事自己的设定副本：导入时每个故事已经各有一份条目，玩家的修改叠在上面，
 * 原条目不动，所以恢复原卡就是追加一条「回到原样」。
 */
export function readLoreCopy(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): LoreCopyEntry[] {
	const edits = readEffectiveEdits(store, storyId, nodeId, "lore");
	return store.listLoreEntries(storyId).map((original) => {
		const edit = edits.get(original.id);
		const value = isJsonObject(edit?.value) ? edit.value : null;
		const entry: LoreEntry =
			value === null
				? original
				: {
						...original,
						name: typeof value.name === "string" ? value.name : original.name,
						content:
							typeof value.content === "string"
								? value.content
								: original.content,
						constant:
							typeof value.constant === "boolean"
								? value.constant
								: original.constant,
						keywords: Array.isArray(value.keywords)
							? value.keywords.filter(
									(item): item is string => typeof item === "string",
								)
							: original.keywords,
					};
		return {
			entry,
			original,
			edited: value !== null,
			disabled: edit?.disabled === true,
			locked: edit?.locked === true,
		};
	});
}

/** 上下文组装用的设定：带上玩家的修改，去掉停用的条目与故事排除规则命中的条目。 */
export function readEffectiveLore(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): LoreEntry[] {
	const excluded =
		typeof store.getStorySettings === "function"
			? compileExcludedLoreMatchers(
					store.getStorySettings(storyId).excludedLorePatterns,
				)
			: [];
	const entries =
		store.listPlayerEdits(storyId, { kind: "lore" }).length === 0
			? store.listLoreEntries(storyId)
			: readLoreCopy(store, storyId, nodeId)
					.filter((item) => !item.disabled)
					.map((item) => item.entry);
	if (excluded.length === 0) return entries;
	return entries.filter(
		(e) => !matchesExcludedLore(excluded, [e.name, e.content, ...e.keywords]),
	);
}
