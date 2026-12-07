import type {
	CanonEstimateView,
	CanonExtractionRecord,
} from "@dramaticer/protocol";
import { EXTRACTION_STATUS_LABELS } from "./canon-book-search";
import { formatChars } from "./canon-labels";
import { formatTokens } from "./ui";

function formatCost(value: number): string {
	return `¥${value.toFixed(4)}`;
}

export interface CanonExtractSectionProps {
	readonly hasText: boolean;
	readonly estimateView: CanonEstimateView | null;
	readonly extractionState: CanonExtractionRecord | null;
	readonly extractionStatus: string;
	readonly compilationStatus: string;
	readonly failedChaptersCount: number;
	readonly canStart: boolean;
	readonly busy: boolean;
	readonly onStart: () => void;
	readonly onPause: () => void;
	readonly onRerunAllFailed: () => void;
}

/** 原著处理第 2 步：预估成本与后台抽取进度控制区。 */
export function CanonExtractSection({
	hasText,
	estimateView,
	extractionState,
	extractionStatus,
	compilationStatus,
	failedChaptersCount,
	canStart,
	busy,
	onStart,
	onPause,
	onRerunAllFailed,
}: CanonExtractSectionProps) {
	return (
		<section className="page canon-extract" aria-label="抽取预估与进度">
			{hasText ? (
				<div className="canon-extract-stats">
					<dl>
						<div>
							<dt>章数</dt>
							<dd className="num">{estimateView?.chapterCount ?? "—"}</dd>
						</div>
						<div>
							<dt>字数</dt>
							<dd className="num">
								{estimateView === null
									? "—"
									: formatChars(estimateView.charCount)}
							</dd>
						</div>
						<div>
							<dt>块数</dt>
							<dd className="num">{estimateView?.chunkCount ?? "—"}</dd>
						</div>
						<div>
							<dt>预计输入</dt>
							<dd className="num">
								{formatTokens(estimateView?.inputTokens ?? null)}
							</dd>
						</div>
						<div>
							<dt>预计输出</dt>
							<dd className="num">
								{formatTokens(estimateView?.outputTokens ?? null)}
							</dd>
						</div>
						<div>
							<dt>预计费用</dt>
							<dd className="num">
								{estimateView === null
									? "—"
									: formatCost(estimateView.estimatedCost)}
							</dd>
						</div>
					</dl>
					{estimateView === null ? null : (
						<p className="muted">{estimateView.note}</p>
					)}
				</div>
			) : (
				<p className="muted">这本原著包不含原文。</p>
			)}
			<div className="canon-extract-controls">
				<div className="canon-extract-state">
					<span
						className="canon-status"
						data-status={extractionStatus}
						aria-live="polite"
					>
						{EXTRACTION_STATUS_LABELS[extractionStatus] ?? extractionStatus}
					</span>
					{extractionState === null ? null : (
						<span className="num">
							{extractionState.doneChapters}/{extractionState.totalChapters} 章
							{extractionState.failedChapters === 0
								? ""
								: ` · 失败 ${extractionState.failedChapters} 章`}
						</span>
					)}
					{extractionState === null ? null : (
						<span className="label">
							模型字量 {formatTokens(extractionState.llmTokens)} ·{" "}
							{extractionState.llmCalls} 次调用
						</span>
					)}
				</div>
				{hasText ? (
					<div className="canon-extract-buttons">
						<button
							type="button"
							className="btn gold sm"
							disabled={busy || !canStart}
							onClick={onStart}
						>
							{extractionStatus === "idle"
								? "开始抽取"
								: extractionStatus === "done"
									? "已完成"
									: "继续抽取"}
						</button>
						<button
							type="button"
							className="btn sm"
							disabled={busy || extractionStatus !== "running"}
							onClick={onPause}
						>
							暂停
						</button>
						{failedChaptersCount > 0 &&
						extractionStatus !== "running" &&
						compilationStatus !== "running" ? (
							<button
								type="button"
								className="btn sm"
								disabled={busy}
								onClick={onRerunAllFailed}
							>
								重跑全部失败章（{failedChaptersCount}）
							</button>
						) : null}
					</div>
				) : null}
			</div>
			{extractionState?.lastError === null ||
			extractionState?.lastError === undefined ? null : (
				<div className="v4err">{extractionState.lastError}</div>
			)}
		</section>
	);
}
