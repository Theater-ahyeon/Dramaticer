import { isCasConflictApiError } from "../api";

/**
 * 15 步 CAS 故事撤销栈（D17 + X8）：
 * - 树操作（切版本、分支、内联编楼、REPLACE）撤销 = 移动 head 指针（带 `expectedHeadRevision`）；
 * - 非树操作（台账、锁、设定、写法切换）撤销 = 追加反向 `player_edit` 或写回旧值（带 `expectedEditRevision`）；
 * - 服务端不建 Undo 表；遇到 409 CAS 冲突时优雅清空过期撤销项并引导走分支树。
 */

export const MAX_UNDO_STEPS = 15;

export interface TreeHeadUndoAction {
	readonly kind: "tree_head";
	readonly id: string;
	readonly storyId: string;
	readonly label: string;
	readonly prevHeadNodeId: string;
	readonly expectedHeadRevision?: number;
	readonly apply: (action: TreeHeadUndoAction) => Promise<void>;
}

export interface PlayerEditUndoAction {
	readonly kind: "player_edit";
	readonly id: string;
	readonly storyId: string;
	readonly label: string;
	readonly expectedEditRevision?: number;
	readonly apply: (action: PlayerEditUndoAction) => Promise<void>;
}

export type StoryUndoAction = TreeHeadUndoAction | PlayerEditUndoAction;

export type UndoOutcome =
	| { readonly ok: true; readonly action: StoryUndoAction }
	| {
			readonly ok: false;
			readonly reason: "empty" | "conflict" | "error";
			readonly message: string;
	  };

export interface StoryUndoStack {
	push(
		action: Omit<TreeHeadUndoAction, "id"> | Omit<PlayerEditUndoAction, "id">,
	): string;
	undo(storyId: string): Promise<UndoOutcome>;
	peek(storyId: string): StoryUndoAction | null;
	size(storyId?: string): number;
	clear(storyId?: string): void;
	subscribe(listener: () => void): () => void;
}

export function createStoryUndoStack(
	maxSteps = MAX_UNDO_STEPS,
): StoryUndoStack {
	const limit = Math.max(1, maxSteps);
	const items: StoryUndoAction[] = [];
	const listeners = new Set<() => void>();
	let seq = 0;

	const emit = (): void => {
		for (const listener of listeners) listener();
	};

	const findLastIndexForStory = (storyId: string): number => {
		for (let i = items.length - 1; i >= 0; i -= 1) {
			if (items[i]?.storyId === storyId) return i;
		}
		return -1;
	};

	return {
		push(raw): string {
			const id = `undo-${++seq}`;
			const entry = { ...raw, id } as StoryUndoAction;
			items.push(entry);
			// 按故事隔离上限：单一故事最多保留 15 步，超限时淘汰该故事最早的一步。
			const storyIndices: number[] = [];
			for (let i = 0; i < items.length; i += 1) {
				if (items[i]?.storyId === entry.storyId) storyIndices.push(i);
			}
			while (storyIndices.length > limit) {
				const dropAt = storyIndices.shift();
				if (dropAt !== undefined) {
					items.splice(dropAt, 1);
					for (let j = 0; j < storyIndices.length; j += 1) {
						const current = storyIndices[j];
						if (current !== undefined) storyIndices[j] = current - 1;
					}
				}
			}
			emit();
			return id;
		},

		async undo(storyId: string): Promise<UndoOutcome> {
			const idx = findLastIndexForStory(storyId);
			if (idx < 0) {
				return { ok: false, reason: "empty", message: "没有可撤销的操作" };
			}
			const action = items[idx];
			if (action === undefined) {
				return { ok: false, reason: "empty", message: "没有可撤销的操作" };
			}
			items.splice(idx, 1);
			emit();
			try {
				if (action.kind === "tree_head") {
					await action.apply(action);
				} else {
					await action.apply(action);
				}
				return { ok: true, action };
			} catch (error) {
				if (isCasConflictApiError(error)) {
					// CAS 失效：清空该故事已过期的撤销栈，引导用户通过分支树切换。
					for (let i = items.length - 1; i >= 0; i -= 1) {
						if (items[i]?.storyId === storyId) items.splice(i, 1);
					}
					emit();
					return {
						ok: false,
						reason: "conflict",
						message: "故事已在别处更新，快捷撤销已失效，请从时空分支树切换",
					};
				}
				return {
					ok: false,
					reason: "error",
					message:
						error instanceof Error
							? error.message
							: `撤销失败：${String(error)}`,
				};
			}
		},

		peek(storyId: string): StoryUndoAction | null {
			const idx = findLastIndexForStory(storyId);
			return idx >= 0 ? (items[idx] ?? null) : null;
		},

		size(storyId?: string): number {
			if (storyId === undefined) return items.length;
			let count = 0;
			for (const item of items) {
				if (item.storyId === storyId) count += 1;
			}
			return count;
		},

		clear(storyId?: string): void {
			if (storyId === undefined) {
				if (items.length === 0) return;
				items.length = 0;
				emit();
				return;
			}
			let changed = false;
			for (let i = items.length - 1; i >= 0; i -= 1) {
				if (items[i]?.storyId === storyId) {
					items.splice(i, 1);
					changed = true;
				}
			}
			if (changed) emit();
		},

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}
