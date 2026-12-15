import type {
	DirectionView,
	FloorMetaView,
	JsonValue,
	NodeRegenerateRequest,
	StoryPath,
	StoryPathNode,
	StorySettings,
	WritingMode,
} from "@dramaticer/protocol";
import { api, isAbortError } from "../api";
import type { createPlayPathPaginator } from "../lib/play-path-paging";
import type { StreamingStore } from "../lib/streaming-store";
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
	readonly streamingStore?: StreamingStore;
	readonly onFloorMeta?: (meta: FloorMetaView) => void;
	readonly beginStreamAbort?: () => AbortSignal;
	readonly endStreamAbort?: () => void;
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
	reason?: NodeRegenerateRequest["reason"],
): Promise<void> {
	if (!ctx.storyId) return;
	if (node.parentId === null) {
		ctx.toast("开场第 0 楼无法重新生成；如需更换开场白请在开场设定中选择");
		return;
	}
	if (ctx.isStreaming()) return;
	const cur = ctx.getPath();
	const prevHead = cur?.headNodeId ?? null;
	const signal = ctx.beginStreamAbort?.();
	try {
		const completed = await regenerateFloorStream(
			ctx.storyId,
			node,
			ctx.paginator,
			{
				headNodeId: prevHead,
				headRevision: cur?.headRevision,
				signal,
				reason,
				mode: ctx.getSettings()?.turnMode ?? "fast",
				streamingStore: ctx.streamingStore,
				onFloorMeta: ctx.onFloorMeta,
			},
		);
		if (completed !== null && prevHead) {
			pushTreeHeadUndo(
				ctx,
				"重写楼层",
				prevHead,
				completed.headRevision ?? ctx.getPath()?.headRevision,
			);
		}
	} catch (err) {
		if (!isAbortError(err)) {
			ctx.toast(err instanceof Error ? err.message : "重写失败");
		}
	} finally {
		ctx.endStreamAbort?.();
	}
}

export async function addFloorCandidateAction(
	ctx: PlayActionContext,
	node: StoryPathNode,
): Promise<void> {
	if (!ctx.storyId) return;
	if (node.parentId === null) {
		ctx.toast("开场第 0 楼无法新增版本；如需更换开场白请在开场设定中选择");
		return;
	}
	if (ctx.isStreaming()) return;
	const cur = ctx.getPath();
	const prevHead = cur?.headNodeId ?? null;
	const signal = ctx.beginStreamAbort?.();
	try {
		const completed = await regenerateFloorStream(
			ctx.storyId,
			node,
			ctx.paginator,
			{
				headNodeId: prevHead,
				headRevision: cur?.headRevision,
				signal,
				mode: ctx.getSettings()?.turnMode ?? "fast",
				streamingStore: ctx.streamingStore,
				onFloorMeta: ctx.onFloorMeta,
			},
		);
		if (completed !== null) {
			if (prevHead) {
				pushTreeHeadUndo(
					ctx,
					"新增楼层版本",
					prevHead,
					completed.headRevision ?? ctx.getPath()?.headRevision,
				);
			}
			ctx.toast("已生成新版本（原版本已保留）");
		}
	} catch (err) {
		if (!isAbortError(err)) {
			ctx.toast(err instanceof Error ? err.message : "新增版本失败");
		}
	} finally {
		ctx.endStreamAbort?.();
	}
}

/** 聚焦楼层优先，缺省取末楼。 */
export function resolveFocusTarget(
	nodes: readonly StoryPathNode[] | undefined,
	focusedNodeId: string | null,
): StoryPathNode | null {
	const id = focusedNodeId ?? nodes?.at(-1)?.id;
	return nodes?.find((item) => item.id === id) ?? null;
}

/** 切换已解析楼层的候选版本。 */
export function swipeCandidate(
	ctx: PlayActionContext,
	node: StoryPathNode | null,
	delta: -1 | 1,
): void {
	if (node !== null) void switchFloorCandidateAction(ctx, node, delta);
}

export async function switchFloorCandidateAction(
	ctx: PlayActionContext,
	node: StoryPathNode,
	delta: -1 | 1,
): Promise<void> {
	if (!ctx.storyId) return;
	const total = node.candidateCount ?? 1;
	const current = node.candidateIndex ?? 1;
	const target = current + delta;
	if (total <= 1 || target < 1 || target > total) return;
	try {
		const res = await api.getNodeCandidates(node.id, {
			offset: target - 1,
			limit: 1,
		});
		const cand = res.candidates[0];
		if (!cand) return;
		await switchStoryHeadAction(ctx, cand.latestLeafId || cand.id);
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "切换楼层版本失败");
	}
}

export async function retractLastFloorAction(
	ctx: PlayActionContext,
	node: StoryPathNode,
): Promise<void> {
	if (!ctx.storyId || ctx.isStreaming()) return;
	const cur = ctx.getPath();
	const prevHead = cur?.headNodeId ?? null;
	try {
		const res = await api.retractNode(ctx.storyId, node.id, {
			...(prevHead === null ? {} : { expectedHeadId: prevHead }),
			...(cur?.headRevision === undefined
				? {}
				: { expectedHeadRevision: cur.headRevision }),
		});
		if (prevHead) {
			pushTreeHeadUndo(ctx, "撤回本楼", prevHead, res.headRevision);
		}
		await ctx.paginator.reload();
		ctx.toast("已撤回本楼（原文仍保留在分支历史）");
	} catch (err) {
		ctx.toast(err instanceof Error ? err.message : "撤回本楼失败");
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

export function executeLongPressAction(
	node: StoryPathNode,
	action: "entities" | "replace" | "lock" | "fork" | "copy" | "continue",
	deps: {
		readonly openTab: (tab: "memory" | "timeline") => void;
		readonly toast: ToastTrigger;
		readonly setReplaceSession: (next: ReplaceSessionState) => void;
	},
): void {
	if (action === "copy") {
		void navigator.clipboard?.writeText(node.raw);
		deps.toast("已复制本楼正文");
	} else if (action === "entities" || action === "lock") {
		deps.openTab("memory");
	} else if (action === "fork") {
		deps.openTab("timeline");
	} else {
		// 未划选时取整段原文：`quote` 必须与 `range` 覆盖的字符区间一致，
		// 否则 `locateCorrectionSpan` 会按 400 拒绝（`correction.ts:41-77`）。
		const span =
			action === "continue"
				? {
						start: Math.max(0, node.raw.length - 80),
						end: node.raw.length,
						quote: node.raw.slice(-80),
					}
				: { start: 0, end: node.raw.length, quote: node.raw };
		deps.setReplaceSession(
			buildReplaceSession(node, span, {
				instruction: action === "continue" ? "从此处自然续写" : "",
				truncated: action === "continue",
			}),
		);
	}
}
