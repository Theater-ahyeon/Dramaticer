import type { SceneControlRequest } from "@dramaticer/protocol";
import { useCallback, useState } from "react";
import { api } from "../api";
import { NEXT_TESTIDS } from "./testids";

/**
 * 工作台「导演」签的场面控制：结束这一场、调整节奏、跳到某个时间。
 *
 * 服务端 `POST /api/nodes/:id/scene-control`（`routes-turns.ts` 的
 * `handleSceneControl`）在写入任何东西之前拒绝非法载荷，返回 201 与生效后的场次划分。
 */
export function NextWorkbenchSceneControl(props: {
	readonly headNodeId: string | null;
	readonly onDirectorConfig?: (config: unknown) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState<string | null>(null);
	const [jumpTimeDraft, setJumpTimeDraft] = useState("三天后");

	const headNodeId = props.headNodeId;
	const onDirectorConfig = props.onDirectorConfig;
	const runSceneControl = useCallback(
		async (req: SceneControlRequest, successMsg: string) => {
			if (headNodeId === null || busy) return;
			setBusy(true);
			try {
				const res = await api.sceneControl(headNodeId, req);
				setStatus(`${successMsg}（当前 ${res.scenes.length} 场）`);
				if (res.directorConfig !== null) {
					onDirectorConfig?.(res.directorConfig);
				}
			} catch (err) {
				setStatus(err instanceof Error ? err.message : "场面控制失败");
			} finally {
				setBusy(false);
			}
		},
		[busy, headNodeId, onDirectorConfig],
	);

	return (
		<>
			<strong>场面控制</strong>
			<div className="next-row" style={{ flexWrap: "wrap", gap: "6px" }}>
				<button
					type="button"
					className="next-btn"
					disabled={busy || headNodeId === null}
					data-testid={NEXT_TESTIDS.wbSceneControlEndBtn}
					onClick={() =>
						void runSceneControl({ kind: "end-scene" }, "结束这一场")
					}
				>
					结束这一场
				</button>
				<button
					type="button"
					className="next-btn"
					disabled={busy || headNodeId === null}
					data-testid={NEXT_TESTIDS.wbSceneControlPaceBtn}
					onClick={() =>
						void runSceneControl(
							{ kind: "pace", pace: "fast" },
							"调整节奏：加快",
						)
					}
				>
					调整节奏：加快
				</button>
			</div>
			<div className="next-row" style={{ gap: "6px" }}>
				<input
					type="text"
					className="next-input"
					style={{ flex: 1 }}
					aria-label="跳到的目标时间"
					placeholder="例如：三天后"
					disabled={busy}
					value={jumpTimeDraft}
					data-testid={NEXT_TESTIDS.wbSceneControlJumpInput}
					onChange={(e) => setJumpTimeDraft(e.target.value)}
				/>
				<button
					type="button"
					className="next-btn"
					disabled={busy || headNodeId === null || !jumpTimeDraft.trim()}
					data-testid={NEXT_TESTIDS.wbSceneControlJumpBtn}
					onClick={() =>
						void runSceneControl(
							{ kind: "jump-time", time: jumpTimeDraft.trim() },
							"跳到某个时间",
						)
					}
				>
					跳到这个时间
				</button>
			</div>
			{status !== null ? (
				<p
					className="next-muted"
					data-testid={NEXT_TESTIDS.wbSceneControlStatus}
				>
					{status}
				</p>
			) : null}
		</>
	);
}
