import type { StoryDockView } from "@dramaticer/protocol";
import type { RefObject } from "react";
import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { ContextAwakeningStrip } from "./ContextAwakeningStrip";
import { Prose, stripUnclosedStreamingMeta } from "./FloorProse";
import type { FloorMeta, PathNode } from "./FloorRow";
import {
	formatFriendlyModelError,
	shouldRenderOptimisticSaid,
} from "./model-errors";
import { MODE_STAGES, reachedStage } from "./play-session-types";
import type { StreamingStore } from "./streamingStore";
import { TLink } from "./ui";
import type { PlayTurnStreaming } from "./usePlayTurnStream";

const NOOP_SUBSCRIBE = () => () => {};

/** 已闭合段落冻结层：流式吐字只增量解析最后一个未闭合段落，历史段落零重复解析。 */
const MemoSettledStreamingProse = memo(function SettledStreamingProse({
	text,
	hideStatus,
}: {
	readonly text: string;
	readonly hideStatus: boolean;
}) {
	if (text.length === 0) return null;
	return (
		<Prose
			items={[{ kind: "text", text }]}
			nodeId={null}
			hideStatus={hideStatus}
		/>
	);
});

export interface StreamingFloorSectionProps {
	readonly nodes: readonly PathNode[];
	readonly streaming?: PlayTurnStreaming | null;
	readonly streamingStore?: StreamingStore;
	readonly statusOn: boolean;
	readonly lastRef: RefObject<HTMLElement | null>;
	readonly onDismiss: () => void;
	readonly dock?: StoryDockView | null;
	readonly lastMeta?: FloorMeta | undefined;
	readonly reinjectCount?: number;
}

/** 独立流式楼层兄弟组件：经 RAF 合帧存储订阅逐 token 更新，与历史楼层和壳层彻底隔离。 */
export function StreamingFloorSection({
	nodes,
	streaming: propStreaming,
	streamingStore,
	statusOn,
	lastRef,
	onDismiss,
	dock = null,
	lastMeta,
	reinjectCount = 0,
}: StreamingFloorSectionProps) {
	const storeStreaming = useSyncExternalStore(
		streamingStore ? streamingStore.subscribeFine : NOOP_SUBSCRIBE,
		streamingStore ? streamingStore.getSnapshot : () => null,
		streamingStore ? streamingStore.getSnapshot : () => null,
	);
	const streaming = streamingStore ? storeStreaming : (propStreaming ?? null);
	const [elapsedSec, setElapsedSec] = useState(0);
	const isNull = streaming === null;
	const startedAt = streaming?.startedAt;
	const hasError = streaming !== null && streaming.error !== null;

	useEffect(() => {
		if (isNull || hasError || startedAt === undefined) {
			setElapsedSec(0);
			return;
		}
		const tick = () =>
			setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		tick();
		const id = window.setInterval(tick, 1000);
		return () => window.clearInterval(id);
	}, [isNull, startedAt, hasError]);

	if (streaming === null) return null;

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
							<ContextAwakeningStrip
								dock={dock}
								lastMeta={lastMeta}
								reinjectCount={reinjectCount}
								mode={streaming.mode}
								elapsedSec={elapsedSec}
							/>
						) : (
							(() => {
								const clean = stripUnclosedStreamingMeta(streaming.text);
								const splitIdx = clean.lastIndexOf("\n\n");
								const settledText =
									splitIdx >= 0 ? clean.slice(0, splitIdx) : "";
								const tailText =
									splitIdx >= 0 ? clean.slice(splitIdx + 2) : clean;
								return (
									<div className="stream-prose-wrap">
										<MemoSettledStreamingProse
											text={settledText}
											hideStatus={!statusOn}
										/>
										{tailText.length > 0 ? (
											<Prose
												items={[{ kind: "text", text: tailText }]}
												nodeId={null}
												hideStatus={!statusOn}
											/>
										) : null}
										{streaming.error === null ? (
											<span className="caret" aria-hidden="true" />
										) : null}
									</div>
								);
							})()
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
