import type {
	BackgroundReplaySseEvent,
	ReplayMode,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, isAbortError } from "../api";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";

export interface ReplayUiState {
	readonly phase:
		| "idle"
		| "running"
		| "completed"
		| "aborted"
		| "conflict"
		| "error";
	readonly runId: string | null;
	readonly message: string | null;
}

const IDLE_REPLAY: ReplayUiState = {
	phase: "idle",
	runId: null,
	message: null,
};

function isConflictErr(err: unknown): boolean {
	return (
		err instanceof ApiError &&
		(err.status === 409 || err.body.code === "conflict")
	);
}

export function replayStatusClass(phase: ReplayUiState["phase"]): string {
	if (phase === "conflict" || phase === "error") return "next-dag-alert";
	return phase === "completed" ? "next-dag-ok" : "next-muted";
}

/** 管理「从此楼重新提取」的 SSE 流式进度、断点续接、中止与 409 冲突处理。 */
export function useBranchReplay(options: {
	readonly storyId: string;
	readonly open: boolean;
	readonly headRevision?: number;
	readonly onCompleted?: () => void;
}) {
	const { storyId, open, headRevision, onCompleted } = options;
	const [replayMode, setReplayMode] = useState<ReplayMode>("llm");
	const [replayState, setReplayState] = useState<ReplayUiState>(IDLE_REPLAY);
	const abortRef = useRef<AbortController | null>(null);

	const applyEvent = useCallback(
		(ev: BackgroundReplaySseEvent) => {
			if (ev.event === "replay.started") {
				setReplayState({
					phase: "running",
					runId: ev.data.runId,
					message: "已启动后台重提取，正在逐楼解析…",
				});
			} else if (ev.event === "replay.progress") {
				setReplayState((prev) => ({
					phase: "running",
					runId: prev.runId,
					message: `${ev.data.phase}：${ev.data.detail}`,
				}));
			} else if (ev.event === "replay.completed") {
				const count = ev.data.recomputedNodes;
				setReplayState({
					phase: "completed",
					runId: null,
					message: `重新提取完成（共处理 ${count} 楼）`,
				});
				api.invalidateTreeCache(storyId);
				onCompleted?.();
			} else if (ev.event === "replay.error") {
				setReplayState({
					phase: ev.data.code === "conflict" ? "conflict" : "error",
					runId: null,
					message: ev.data.message,
				});
			}
		},
		[onCompleted, storyId],
	);

	useEffect(() => {
		if (!open || !storyId) return;
		let cancelled = false;
		api
			.getActiveReplay(storyId)
			.then(async (status) => {
				if (cancelled || !status.active || status.status !== "running") return;
				const controller = new AbortController();
				abortRef.current = controller;
				setReplayState({
					phase: "running",
					runId: status.runId,
					message: "检测到正在进行的重提取任务，已续接进度…",
				});
				try {
					for await (const ev of api.streamActiveReplay(
						storyId,
						0,
						controller.signal,
					)) {
						if (cancelled) break;
						applyEvent(ev);
					}
				} catch (err) {
					if (!cancelled && !isAbortError(err)) {
						setReplayState({
							phase: isConflictErr(err) ? "conflict" : "error",
							runId: null,
							message: err instanceof Error ? err.message : "续接重提取流失败",
						});
					}
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
			abortRef.current?.abort();
			abortRef.current = null;
		};
	}, [open, storyId, applyEvent]);

	const startReplay = useCallback(
		async (startNodeId: string) => {
			if (!storyId || !startNodeId || replayState.phase === "running") return;
			abortRef.current?.abort();
			const controller = new AbortController();
			abortRef.current = controller;
			const cas =
				headRevision === undefined ? {} : { expectedRevision: headRevision };
			setReplayState({
				phase: "running",
				runId: null,
				message:
					replayMode === "deterministic"
						? "正在重新计算状态…"
						: "正在发起重新提取…",
			});
			try {
				if (replayMode === "deterministic") {
					const res = await api.replayBackground(storyId, {
						startNodeId,
						mode: "deterministic",
						...cas,
					});
					setReplayState({
						phase: "completed",
						runId: null,
						message: `重新计算完成（共重算 ${res.recomputedNodes} 楼）`,
					});
					onCompleted?.();
					return;
				}
				for await (const ev of api.streamReplayBackground(
					storyId,
					{ startNodeId, mode: "llm", ...cas },
					controller.signal,
				)) {
					applyEvent(ev);
				}
			} catch (err) {
				if (isAbortError(err)) {
					setReplayState({
						phase: "aborted",
						runId: null,
						message: "已中止重新提取",
					});
				} else if (isConflictErr(err)) {
					setReplayState({
						phase: "conflict",
						runId: null,
						message:
							err instanceof Error
								? err.message
								: "当前有进行中的生成或重放，请稍后再试",
					});
				} else {
					setReplayState({
						phase: "error",
						runId: null,
						message: err instanceof Error ? err.message : "重新提取失败",
					});
				}
			} finally {
				if (abortRef.current === controller) abortRef.current = null;
			}
		},
		[
			applyEvent,
			headRevision,
			onCompleted,
			replayMode,
			replayState.phase,
			storyId,
		],
	);

	const abortReplay = useCallback(async () => {
		const targetRun = replayState.runId ?? "active";
		abortRef.current?.abort();
		try {
			await api.abortReplay(storyId, targetRun);
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "replay.abort",
				fallback: "将会话标记为已中止",
				error,
			});
		}
		setReplayState({
			phase: "aborted",
			runId: null,
			message: "已中止重新提取",
		});
	}, [replayState.runId, storyId]);

	return {
		replayMode,
		setReplayMode,
		replayState,
		startReplay,
		abortReplay,
	};
}
