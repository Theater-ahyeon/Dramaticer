import type { CanonDirectionView } from "@dramaticer/protocol";
import { memo, useEffect, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { useCanonCursor } from "./useCanonCursor";
import "./canon.css";

export interface CanonCursorBarProps {
	readonly storyId: string;
	readonly headNodeId?: string | null;
	readonly canonInfo?: CanonDirectionView | null;
	readonly active?: boolean;
	readonly onCanonUpdated?: () => void;
}

/**
 * 原著游标与蝴蝶效应偏离条（Wave 3 懒加载分包，D2 零 shell 导入）：
 * 仅在 `native.canon` 启用且当前故事绑定了原著/游标时挂载。
 */
export const CanonCursorBar = memo(function CanonCursorBar({
	storyId,
	headNodeId = null,
	canonInfo = null,
	active = true,
	onCanonUpdated,
}: CanonCursorBarProps) {
	const cursor = useCanonCursor({
		storyId,
		headNodeId,
		canonInfo,
		active,
		onCanonUpdated,
	});
	const [jumpChapter, setJumpChapter] = useState(cursor.currentChapterOrdinal);

	useEffect(() => {
		setJumpChapter(cursor.currentChapterOrdinal);
	}, [cursor.currentChapterOrdinal]);

	return (
		<div
			className="canon-cursor-bar"
			data-testid={NEXT_TESTIDS.canonCursorBar}
			aria-label="原著游标与蝴蝶效应栏"
		>
			<div className="canon-cursor-group">
				<span className="next-badge next-badge-accent">原著游标</span>
				<span data-testid={NEXT_TESTIDS.canonCursorWindow}>
					《{cursor.bookTitle}》 第 {cursor.currentChapterOrdinal}/
					{cursor.totalChapters} 章{cursor.paraText}
					{cursor.subtitle ? ` · ${cursor.subtitle}` : ""}
				</span>
			</div>

			<div className="canon-cursor-group">
				<button
					type="button"
					className="next-btn"
					disabled={cursor.busy || cursor.currentChapterOrdinal <= 1}
					data-testid={NEXT_TESTIDS.canonCursorPrevBtn}
					onClick={() =>
						void cursor.moveToChapter(cursor.currentChapterOrdinal - 1, false)
					}
				>
					上一章
				</button>
				<button
					type="button"
					className="next-btn"
					disabled={
						cursor.busy || cursor.currentChapterOrdinal >= cursor.totalChapters
					}
					data-testid={NEXT_TESTIDS.canonCursorNextBtn}
					onClick={() =>
						void cursor.moveToChapter(cursor.currentChapterOrdinal + 1, false)
					}
				>
					下一章
				</button>
				<select
					aria-label="跳转原著章节"
					className="next-select"
					style={{ width: "auto", padding: "2px 8px" }}
					value={jumpChapter}
					disabled={cursor.busy}
					data-testid={NEXT_TESTIDS.canonCursorJumpSelect}
					onChange={(e) =>
						setJumpChapter(Number.parseInt(e.target.value, 10) || 1)
					}
				>
					{cursor.chapterOptions.map((opt) => (
						<option key={opt.ordinal} value={opt.ordinal}>
							{opt.label}
						</option>
					))}
				</select>
				<button
					type="button"
					className="next-btn"
					disabled={cursor.busy}
					data-testid={NEXT_TESTIDS.canonCursorJumpBtn}
					onClick={() => void cursor.moveToChapter(jumpChapter, true)}
				>
					跳章
				</button>
				<button
					type="button"
					className={
						cursor.antiSpoilerOn ? "next-btn next-btn-primary" : "next-btn"
					}
					aria-pressed={cursor.antiSpoilerOn}
					disabled={cursor.busy}
					data-testid={NEXT_TESTIDS.canonAntiSpoilerToggle}
					onClick={() => void cursor.toggleAntiSpoiler()}
				>
					{cursor.antiSpoilerOn ? "防剧透：开启" : "防剧透：关闭"}
				</button>
				<span
					className="canon-deviation-meter"
					data-testid={NEXT_TESTIDS.canonButterflyDeviation}
					data-deviation={cursor.deviation.percent}
				>
					<span className="canon-deviation-track" aria-hidden="true">
						<span
							className="canon-deviation-fill"
							data-tone={cursor.deviation.tone}
							style={{
								display: "block",
								width: `${cursor.deviation.percent}%`,
							}}
						/>
					</span>
					<span>
						蝴蝶效应偏离度：{cursor.deviation.percent}% ·{" "}
						{cursor.deviation.label}
					</span>
				</span>
			</div>
		</div>
	);
});
