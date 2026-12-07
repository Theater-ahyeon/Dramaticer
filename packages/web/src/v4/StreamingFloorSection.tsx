import type { RefObject } from "react";
import { useEffect, useState } from "react";
import { Prose, stripUnclosedStreamingMeta } from "./FloorProse";
import type { PathNode } from "./FloorRow";
import {
	formatFriendlyModelError,
	shouldRenderOptimisticSaid,
} from "./model-errors";
import { MODE_STAGES, reachedStage } from "./play-session-types";
import { TLink } from "./ui";
import type { PlaySession } from "./usePlaySession";

export interface StreamingFloorSectionProps {
	readonly nodes: readonly PathNode[];
	readonly streaming: NonNullable<PlaySession["streaming"]>;
	readonly statusOn: boolean;
	readonly lastRef: RefObject<HTMLElement | null>;
	readonly onDismiss: () => void;
}

/** 独立流式楼层兄弟组件：把秒表计数与逐 token 渲染局限在末尾，不触发任何历史楼层重绘。 */
export function StreamingFloorSection({
	nodes,
	streaming,
	statusOn,
	lastRef,
	onDismiss,
}: StreamingFloorSectionProps) {
	const [elapsedSec, setElapsedSec] = useState(0);
	const startedAt = streaming.startedAt;
	const hasError = streaming.error !== null;

	useEffect(() => {
		if (hasError || startedAt === undefined) {
			setElapsedSec(0);
			return;
		}
		const tick = () =>
			setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		tick();
		const id = window.setInterval(tick, 1000);
		return () => window.clearInterval(id);
	}, [startedAt, hasError]);

	const stageNames = MODE_STAGES[streaming.mode];
	const stageReached = reachedStage(
		streaming.mode,
		streaming.stages,
		streaming.text !== "" || streaming.blocks !== null,
	);
	const currentStageStep = streaming.stages.at(-1) ?? null;

	return (
		<>
			{streaming.pushLabel === null ? null : (
				<div className="pushmark">▸ {streaming.pushLabel}</div>
			)}
			{shouldRenderOptimisticSaid(nodes, streaming) ? (
				<div className="said">
					<div className="said-bubble">
						<p>{streaming.said}</p>
					</div>
				</div>
			) : null}
			<article className="flr" ref={lastRef}>
				<div className="prose-col">
					<div className="flr-head-bar">
						<span className="flr-no-pill">
							{streaming.error ? "生成中断" : "正在写"}
						</span>
					</div>
					<div className="prose">
						{stageNames.length > 0 ? (
							<div className="stages">
								{stageNames.map((name, index) => (
									<span
										key={name}
										className={index <= stageReached ? "on" : undefined}
									>
										{name}
									</span>
								))}
								{!hasError &&
								(currentStageStep !== null || startedAt !== undefined) ? (
									<span
										className="stages-meta num"
										data-testid="streaming-stage-meta"
									>
										{currentStageStep !== null
											? `当前：${currentStageStep}`
											: null}
										{currentStageStep !== null && startedAt !== undefined
											? " · "
											: null}
										{startedAt !== undefined ? `已用 ${elapsedSec} 秒` : null}
									</span>
								) : null}
							</div>
						) : null}
						{streaming.checks.length > 0 ? (
							<div className="checks">
								{streaming.checks.map((check) => (
									<span key={check}>{check}</span>
								))}
							</div>
						) : null}
						{streaming.thinking && streaming.thinking.trim() !== "" ? (
							<details className="stream-thinking" data-non-prose="true">
								<summary>
									{streaming.text.trim() === "" &&
									streaming.blocks === null &&
									streaming.error === null
										? `正在构思（已用 ${elapsedSec} 秒 · 已思考 ${streaming.thinking.length} 字）`
										: `查看本轮思考（${streaming.thinking.length} 字）`}
								</summary>
								<p>{streaming.thinking}</p>
							</details>
						) : null}
						{streaming.blocks !== null ? (
							<Prose
								items={streaming.blocks}
								nodeId={null}
								hideStatus={!statusOn}
							/>
						) : streaming.text.trim() === "" && streaming.error === null ? (
							<p className="muted caret">
								{elapsedSec >= 3
									? `正在构思中（已等待 ${elapsedSec} 秒）…`
									: "正在构思…"}
							</p>
						) : (
							<div className="stream-prose-wrap">
								<Prose
									items={[
										{
											kind: "text",
											text: stripUnclosedStreamingMeta(streaming.text),
										},
									]}
									nodeId={null}
									hideStatus={!statusOn}
								/>
								{streaming.error === null ? (
									<span className="caret" aria-hidden="true" />
								) : null}
							</div>
						)}
						{streaming.error === null
							? null
							: (() => {
									const friendly = formatFriendlyModelError(streaming.error);
									const showConfigLink =
										streaming.noChannel === true || friendly.needsModelConfig;
									return (
										<div className="v4err err-card" role="alert">
											<div className="err-card-head">
												<span>{friendly.summary}</span>
												<div className="err-card-acts">
													{showConfigLink ? (
														<TLink className="btn gold sm" to="/settings">
															前往配置模型 →
														</TLink>
													) : null}
													{streaming.retry !== undefined ? (
														<button
															type="button"
															className={
																showConfigLink ? "btn sm" : "btn gold sm"
															}
															onClick={streaming.retry}
														>
															重试上一轮
														</button>
													) : null}
													<button
														type="button"
														className="btn ghost sm"
														onClick={onDismiss}
													>
														知道了
													</button>
												</div>
											</div>
											{friendly.detail !== null ? (
												<details className="err-detail">
													<summary>查看原始错误</summary>
													<code>{friendly.detail}</code>
												</details>
											) : null}
										</div>
									);
								})()}
					</div>
				</div>
				<aside className="notes">
					<span className="fno">正在写</span>
				</aside>
			</article>
		</>
	);
}
