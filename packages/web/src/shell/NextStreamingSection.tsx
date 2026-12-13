import { memo, useMemo, useSyncExternalStore } from "react";
import type { StreamingStore } from "../lib/streaming-store";
import { NEXT_TESTIDS } from "./testids";

const StreamingParagraph = memo(function StreamingParagraph({
	text,
}: {
	readonly text: string;
}) {
	return <p>{text}</p>;
});

export interface NextStreamingSectionProps {
	readonly streamingStore: StreamingStore;
	readonly lastPersistedUserText: string | null;
}

/**
 * 细粒度流式正文区（U9）：
 * - 只订阅 `streamingStore.subscribeFine`，吐字期间整页与历史楼层零重绘；
 * - 玩家楼 0ms 落盘展示；回复区先挂等高呼吸占位，首字到达原位替换为 O(P) 不可变段落数组；
 * - 首字等待区不放缓存率、字数计数或秒表。
 */
export const NextStreamingSection = memo(function NextStreamingSection({
	streamingStore,
	lastPersistedUserText,
}: NextStreamingSectionProps) {
	const streaming = useSyncExternalStore(
		streamingStore.subscribeFine,
		streamingStore.getSnapshot,
		streamingStore.getSnapshot,
	);

	const streamingText = streaming?.text ?? "";
	const streamingThinking = streaming?.thinking ?? "";
	const paragraphs = useMemo(() => {
		if (streamingText.length === 0) return [];
		return streamingText
			.split(/\n{2,}/)
			.map((item) => item.trim())
			.filter((item) => item.length > 0);
	}, [streamingText]);

	if (streaming === null) return null;

	const showOptimisticUser =
		streaming.said !== null &&
		streaming.said.trim().length > 0 &&
		streaming.rawSaid !== lastPersistedUserText;

	const thinkingBlock =
		streamingThinking.length > 0 ? (
			<details
				className="block block-thinking next-streaming-thinking"
				data-non-prose="true"
				data-testid={NEXT_TESTIDS.streamingThinking}
			>
				<summary>{paragraphs.length === 0 ? "正在思考…" : "思考过程"}</summary>
				<div className="block-body">{streamingThinking}</div>
			</details>
		) : null;

	return (
		<div
			data-testid={NEXT_TESTIDS.streamingSection}
			aria-live="polite"
			aria-busy={streaming.error === null}
		>
			{showOptimisticUser ? (
				<article className="next-floor" data-role="user">
					<div className="next-floor-body">
						<p>{streaming.said}</p>
					</div>
				</article>
			) : null}

			<article className="next-floor" data-role="assistant">
				{streaming.error ? (
					<div role="alert" className="next-health-alert">
						<span>{streaming.error}</span>
						{streaming.retry ? (
							<button
								type="button"
								className="next-btn"
								onClick={streaming.retry}
							>
								重试
							</button>
						) : null}
					</div>
				) : paragraphs.length === 0 ? (
					<div className="next-floor-body">
						{thinkingBlock}
						<div
							className="next-breathing-placeholder"
							data-testid={NEXT_TESTIDS.breathingPlaceholder}
						>
							<span className="next-breathing-dot" aria-hidden="true" />
							<span>
								{streaming.stages.at(-1) ??
									(streaming.pushLabel
										? `正在${streaming.pushLabel}…`
										: "正在落笔…")}
							</span>
						</div>
					</div>
				) : (
					<div className="next-floor-body">
						{thinkingBlock}
						{paragraphs.map((para, idx) => (
							<StreamingParagraph
								key={`${idx}-${para.slice(0, 16)}`}
								text={para}
							/>
						))}
					</div>
				)}
			</article>
		</div>
	);
});
