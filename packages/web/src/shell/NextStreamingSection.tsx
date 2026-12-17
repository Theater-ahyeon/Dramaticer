import { type RefObject, memo, useMemo, useSyncExternalStore } from "react";
import type { StreamingStore } from "../lib/streaming-store";
import {
	renderMarkdownText,
	splitStreamingMarkdownBlocks,
	stabilizeStreamingBlock,
} from "./rich-markdown";
import { NEXT_TESTIDS } from "./testids";

const identityLeaf = (text: string) => text;

const StreamingMarkdownBlock = memo(function StreamingMarkdownBlock({
	text,
	isTail,
}: {
	readonly text: string;
	readonly isTail: boolean;
}) {
	const rendered = useMemo(() => {
		const normalized = isTail ? stabilizeStreamingBlock(text) : text;
		return renderMarkdownText(normalized, identityLeaf, {
			wrapSingleParagraph: true,
		});
	}, [text, isTail]);

	return <>{rendered}</>;
});

export interface NextStreamingSectionProps {
	readonly streamingStore: StreamingStore;
	readonly lastPersistedUserText: string | null;
	readonly outputLimitReached?: boolean;
	readonly onAdjustLimit?: RefObject<(() => void) | null>;
}

/**
 * 细粒度流式正文区（U9）：
 * - 只订阅 `streamingStore.subscribeFine`，吐字期间整页与历史楼层零重绘；
 * - 玩家楼 0ms 落盘展示；回复区先挂等高呼吸占位，首字到达原位替换为增量 Markdown 块（`marked` + `DOMPurify`），消除裸露源码与落定重排闪烁；
 * - 首字等待区不放缓存率、字数计数或秒表。
 */
export const NextStreamingSection = memo(function NextStreamingSection({
	streamingStore,
	lastPersistedUserText,
	outputLimitReached,
	onAdjustLimit,
}: NextStreamingSectionProps) {
	const streaming = useSyncExternalStore(
		streamingStore.subscribeFine,
		streamingStore.getSnapshot,
		streamingStore.getSnapshot,
	);

	const streamingText = streaming?.text ?? "";
	const streamingThinking = streaming?.thinking ?? "";
	const blocks = useMemo(
		() => splitStreamingMarkdownBlocks(streamingText),
		[streamingText],
	);

	if (streaming === null)
		return outputLimitReached && onAdjustLimit ? (
			<div className="next-row next-limit-note" data-non-prose="true">
				<output>这条回复达到了输出上限，可能没写完。</output>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					onClick={() => onAdjustLimit.current?.()}
				>
					调整输出上限
				</button>
			</div>
		) : null;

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
				<summary>{blocks.length === 0 ? "正在思考…" : "思考过程"}</summary>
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
								data-testid={NEXT_TESTIDS.streamingRetryBtn}
								onClick={streaming.retry}
							>
								重试
							</button>
						) : null}
					</div>
				) : null}
				{streaming.error !== null && streamingText.length > 0 ? (
					<div
						className="next-floor-body"
						data-testid={NEXT_TESTIDS.streamingPartialText}
					>
						{streamingText}
					</div>
				) : streaming.error ? null : blocks.length === 0 ? (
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
						<div className="next-floor-rich">
							{blocks.map((block, idx) => (
								<StreamingMarkdownBlock
									key={`${idx}-${idx < blocks.length - 1 ? block.slice(0, 16) : "tail"}`}
									text={block}
									isTail={idx === blocks.length - 1}
								/>
							))}
						</div>
					</div>
				)}
			</article>
		</div>
	);
});
