import type {
	DirectionView,
	JsonValue,
	StoryPath,
	StoryPathNode,
	StorySettings,
	WritingMode,
} from "@dramaticer/protocol";
import { api } from "../api";
import type { createPlayPathPaginator } from "../lib/play-path-paging";
import type { ToastTrigger } from "../lib/toast";
import type { ReplaceSessionState } from "./NextFloorList";
import { WRITING_MODE_LABELS, regenerateFloorStream } from "./play-controller";
import type { StoryUndoStack } from "./undo-stack";

export interface PlayActionContext {
	readonly storyId: string;
	readonly paginator: ReturnType<typeof createPlayPathPaginator>;
	readonly undoStack: StoryUndoStack;
	readonly toast: ToastTrigger;
	readonly getPath: () => StoryPath | null;
	readonly getSettings: () => StorySettings | null;
	readonly setSettings: (next: StorySettings) => void;
	readonly isStreaming: () => boolean;
}

export function pushTreeHeadUndo(
	ctx: PlayActionContext,
	label: string,
	prevHeadNodeId: string,
	expectedHeadRevision?: number,
): void {
	ctx.undoStack.push({
		kind: "tree_head",
		storyId: ctx.storyId,
		label,
		prevHeadNodeId,
		expectedHeadRevision,
		apply: async (action) => {
			const reverted = await api.setHead(
				action.storyId,
				action.prevHeadNodeId,
				action.expectedHeadRevision === undefined
					? undefined
					: { expectedRevision: action.expectedHeadRevision },
			);
			ctx.paginator.seed(action.storyId, reverted);
		},
	});
}

export async function switchStoryHeadAction(
	ctx: PlayActionContext,
	targetNodeId: string,
	recordUndo = true,
): Promise<void> {
	const prev = ctx.getPath();
	const prevHead = prev?.headNodeId ?? null;
	const prevRev = prev?.headRevision;
	try {
		const nextPath = await api.setHead(ctx.storyId, targetNodeId, {
			...(prevRev === undefined ? {} : { expectedRevision: prevRev }),
		});
		ctx.paginator.seed(ctx.storyId, nextPath);
		if (recordUndo && prevHead && prevHead !== targetNodeId) {
			pushTreeHeadUndo(ctx, "切换分支/版本", prevHead, nextPath.headRevision);
		}
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "切换节点失败");
	}
}

export async function changeTurnModeAction(
	ctx: PlayActionContext,
	nextMode: WritingMode,
	recordUndo = true,
): Promise<void> {
	const prevMode = ctx.getSettings()?.turnMode ?? "fast";
	if (prevMode === nextMode || !ctx.storyId) return;
	try {
		const updated = await api.updateSettings(ctx.storyId, {
			turnMode: nextMode,
		});
		ctx.setSettings(updated);
		if (recordUndo) {
			ctx.undoStack.push({
				kind: "player_edit",
				storyId: ctx.storyId,
				label: `切换写法为「${WRITING_MODE_LABELS[nextMode]}」`,
				apply: async () => {
					const reverted = await api.updateSettings(ctx.storyId, {
						turnMode: prevMode,
					});
					ctx.setSettings(reverted);
				},
			});
			ctx.toast(
				`本故事写法已切换为「${WRITING_MODE_LABELS[nextMode]}」`,
				() => {
					void changeTurnModeAction(ctx, prevMode, false);
				},
			);
		}
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "切换写法失败");
	}
}

export async function saveInlineEditAction(
	ctx: PlayActionContext,
	node: StoryPathNode,
	nextText: string,
): Promise<boolean> {
	const prev = ctx.getPath();
	const prevHead = prev?.headNodeId ?? null;
	try {
		const res = await api.editNode(node.id, {
			text: nextText,
			...(prev?.headRevision === undefined
				? {}
				: { expectedRevision: prev.headRevision }),
		});
		ctx.paginator.seed(ctx.storyId, res.path);
		if (prevHead) {
			pushTreeHeadUndo(ctx, "内联编辑楼层", prevHead, res.path.headRevision);
		}
		ctx.toast("已保存为新版本（原文完整保留）");
		return true;
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "保存编辑失败");
		return false;
	}
}

export async function runReplacePreviewAction(
	ctx: PlayActionContext,
	session: ReplaceSessionState,
): Promise<string | null> {
	try {
		const res = await api.correctNode(session.nodeId, {
			quote: session.oldQuote,
			instruction: session.instruction || "润色这一句",
			mode: session.truncatedPending ? "truncate_continue" : "replace",
			range: { start: session.start, end: session.end },
		});
		ctx.paginator.seed(ctx.storyId, res.path);
		return res.replacement;
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "局部改写失败");
		return null;
	}
}

export async function rerollLastFloorAction(
	ctx: PlayActionContext,
	node: StoryPathNode,
): Promise<void> {
	if (!ctx.storyId) return;
	const cur = ctx.getPath();
	try {
		await regenerateFloorStream(ctx.storyId, node, ctx.paginator, {
			headNodeId: cur?.headNodeId ?? null,
			headRevision: cur?.headRevision,
		});
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "重写失败");
	}
}

export async function addFloorCandidateAction(
	ctx: PlayActionContext,
	node: StoryPathNode,
): Promise<void> {
	const prevHead = ctx.getPath()?.headNodeId ?? null;
	try {
		const res = await api.swipeNode(node.id, { text: node.raw });
		ctx.paginator.seed(ctx.storyId, res.path);
		if (prevHead) {
			pushTreeHeadUndo(ctx, "新增楼层版本", prevHead, res.path.headRevision);
		}
		ctx.toast("已新增一个可选版本");
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "新增版本失败");
	}
}

export async function toggleMemoryStateLockAction(
	ctx: PlayActionContext,
	item: {
		readonly path: readonly string[];
		readonly value: unknown;
		readonly nextLocked: boolean;
		readonly editRevision?: number;
	},
): Promise<void> {
	await api.updateMemoryState(ctx.storyId, {
		path: item.path,
		value: item.value as JsonValue,
		locked: item.nextLocked,
		...(item.editRevision === undefined
			? {}
			: { expectedEditRevision: item.editRevision }),
	});
	// D17/X8：非树操作撤销 = 追加反向 player_edit，永不 UPDATE/DELETE。
	ctx.undoStack.push({
		kind: "player_edit",
		storyId: ctx.storyId,
		label: item.nextLocked ? "锁定状态事实" : "解锁状态事实",
		expectedEditRevision:
			item.editRevision === undefined ? undefined : item.editRevision + 1,
		apply: async (action) => {
			await api.updateMemoryState(action.storyId, {
				path: item.path,
				value: item.value as JsonValue,
				locked: !item.nextLocked,
				...(action.expectedEditRevision === undefined
					? {}
					: { expectedEditRevision: action.expectedEditRevision }),
			});
		},
	});
	ctx.toast(
		ctx.isStreaming()
			? "锁定已更新（本轮落定后生效）"
			: item.nextLocked
				? "已锁定为事实"
				: "已解除锁定",
	);
}

export function extractPushDirections(
	direction: DirectionView | null,
): readonly { readonly id: string; readonly text: string }[] {
	return (direction?.pushDirections ?? []).slice(0, 3).map((item) => ({
		id: item.id,
		text: item.text,
	}));
}

export function extractBootstrapEntities(boot: {
	readonly dock: {
		readonly present: readonly {
			readonly name: string;
			readonly pageId: string | null;
		}[];
		readonly soon: readonly {
			readonly name: string;
			readonly pageId: string;
		}[];
	};
}): readonly {
	readonly id: string;
	readonly name: string;
	readonly kind: string;
}[] {
	return [
		...boot.dock.present.map((actor) => ({
			id: actor.pageId ?? actor.name,
			name: actor.name,
			kind: "character",
		})),
		...boot.dock.soon.map((actor) => ({
			id: actor.pageId,
			name: actor.name,
			kind: "character",
		})),
	];
}

export function buildReplaceSession(
	node: StoryPathNode,
	range: {
		readonly start: number;
		readonly end: number;
		readonly quote: string;
	},
	options?: { readonly instruction?: string; readonly truncated?: boolean },
): ReplaceSessionState {
	return {
		nodeId: node.id,
		start: range.start,
		end: range.end,
		oldQuote: range.quote,
		instruction: options?.instruction ?? "",
		previewNew: null,
		pending: false,
		truncatedPending: options?.truncated ?? false,
	};
}
