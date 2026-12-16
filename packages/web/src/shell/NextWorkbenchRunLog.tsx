import type { NodeRunView } from "@dramaticer/protocol";
import { memo, useEffect, useState } from "react";
import { api } from "../api";
import { ApiError } from "../api/http";
import { NextPromptInspector } from "./NextPromptInspector";
import { NEXT_TESTIDS } from "./testids";

/** W1-M3 / Stage 2 检视器 `CompiledTurnIR` Prompt 与一键记忆手术刀槽位。 */
export function NextWorkbenchInspectorSlot(props: {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly onRerolled?: (newNodeId: string) => void;
}) {
	if (!props.storyId) return null;
	return (
		<>
			<NextPromptInspector
				storyId={props.storyId}
				nodeId={props.headNodeId}
				onRerolled={props.onRerolled}
			/>
			<NextWorkbenchRunLog nodeId={props.headNodeId} />
		</>
	);
}

/**
 * 运行记录：该楼层的回合运行状态与按 `seq` 递增的事件流（模型请求、草稿提交等）。
 *
 * `turn_runs` 只记录深回合（`turn-lifecycle.ts` 的 `setupDeepTurnControllers`），
 * 快回合与后台生成的楼层没有运行行，`GET /api/nodes/:id/run` 会返回 404。
 */
export const NextWorkbenchRunLog = memo(function NextWorkbenchRunLog(props: {
	readonly nodeId: string | null;
}) {
	const [view, setView] = useState<NodeRunView | null>(null);
	const [errorText, setErrorText] = useState<string | null>(null);

	const nodeId = props.nodeId;
	useEffect(() => {
		if (nodeId === null) {
			setView(null);
			setErrorText(null);
			return;
		}
		let cancelled = false;
		setErrorText(null);
		void api.getNodeRun(nodeId).then(
			(next) => {
				if (!cancelled) setView(next);
			},
			(err: unknown) => {
				if (cancelled) return;
				setView(null);
				// 没有运行行是正常状态（快回合与后台生成的楼层都不写 `turn_runs`），
				// 服务端因此返回 404；把它当错误会在每次打开检视器时刷一条资源 404。
				if (err instanceof ApiError && err.status === 404) {
					setErrorText(null);
					return;
				}
				setErrorText(err instanceof Error ? err.message : "读取运行记录失败");
			},
		);
		return () => {
			cancelled = true;
		};
	}, [nodeId]);

	return (
		<div
			className="next-stack"
			data-testid={NEXT_TESTIDS.wbInspectorRunSection}
		>
			<strong>运行记录</strong>
			{errorText !== null ? (
				<p className="next-muted">{errorText}</p>
			) : view === null ? (
				<p className="next-muted">暂无运行记录</p>
			) : (
				<>
					<p
						className="next-muted"
						data-testid={NEXT_TESTIDS.wbInspectorRunStatus}
					>
						{view.run.status} · {view.events.length} 条事件
					</p>
					{view.events.map((event) => (
						<div
							key={event.seq}
							className="next-card"
							style={{ padding: "6px 8px" }}
							data-testid={`${NEXT_TESTIDS.wbInspectorRunEventPrefix}${event.seq}`}
							data-event-kind={event.kind}
						>
							<div>
								#{event.seq} · {event.kind}
							</div>
						</div>
					))}
				</>
			)}
		</div>
	);
});
