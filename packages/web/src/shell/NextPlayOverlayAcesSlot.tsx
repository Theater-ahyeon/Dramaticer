import { type ReactNode, memo } from "react";
import { useOverlay } from "../lib/overlay-stack";
import type { CodexQuickCardDetail } from "./next-play-aces";
import { NEXT_TESTIDS } from "./testids";

export interface NextPlayOverlayAcesSlotProps {
	readonly quickCardDetail?: CodexQuickCardDetail | null;
	readonly onCloseQuickCard?: () => void;
	readonly onOpenMemory?: () => void;
	readonly onMouseEnterCard?: () => void;
	readonly onMouseLeaveCard?: () => void;
	readonly children?: ReactNode;
}

/** W1-M3 原生王牌浮层槽位：正文实体认知悬浮卡（档案、人物关系网、秘密、错信认知）。 */
export const NextPlayOverlayAcesSlot = memo(function NextPlayOverlayAcesSlot({
	quickCardDetail = null,
	onCloseQuickCard,
	onOpenMemory,
	onMouseEnterCard,
	onMouseLeaveCard,
	children,
}: NextPlayOverlayAcesSlotProps) {
	const noopClose = onCloseQuickCard ?? (() => {});
	useOverlay({
		id: "next-entity-quick-card",
		open: quickCardDetail !== null,
		onClose: noopClose,
		kind: "popover",
	});

	if (quickCardDetail === null && !children) return null;

	const left = quickCardDetail
		? Math.max(12, Math.min(quickCardDetail.x, 820))
		: 12;
	const top = quickCardDetail
		? Math.max(56, Math.min(quickCardDetail.y + 12, 460))
		: 56;

	return (
		<div data-testid={NEXT_TESTIDS.overlayAcesSlot}>
			{quickCardDetail !== null ? (
				<dialog
					open
					aria-label={`实体认知速览：${quickCardDetail.match.entityName}`}
					className="next-popover next-codex-card"
					style={{ left: `${left}px`, top: `${top}px` }}
					data-overlay-open="1"
					data-testid={NEXT_TESTIDS.entityQuickCard}
					onMouseEnter={onMouseEnterCard}
					onMouseLeave={onMouseLeaveCard}
				>
					<div className="next-stack" style={{ gap: "8px" }}>
						<div
							className="next-row"
							style={{ justifyContent: "space-between", alignItems: "center" }}
						>
							<div className="next-row" style={{ gap: "6px" }}>
								<strong>{quickCardDetail.match.entityName}</strong>
								{quickCardDetail.roleLabel ? (
									<span className="next-badge next-badge-accent">
										{quickCardDetail.roleLabel}
									</span>
								) : null}
							</div>
							<span className="next-badge">{quickCardDetail.match.kind}</span>
						</div>

						<div
							className="next-stack"
							style={{ gap: "4px" }}
							data-testid={NEXT_TESTIDS.entityQuickCardProfile}
						>
							{quickCardDetail.summary ? (
								<p style={{ margin: 0, fontSize: "var(--t-sm)" }}>
									{quickCardDetail.summary}
								</p>
							) : null}
							{quickCardDetail.publicProfile &&
							quickCardDetail.publicProfile !== quickCardDetail.summary ? (
								<p className="next-muted" style={{ margin: 0 }}>
									{quickCardDetail.publicProfile}
								</p>
							) : null}
							{!quickCardDetail.summary && !quickCardDetail.publicProfile ? (
								<p className="next-muted" style={{ margin: 0 }}>
									{quickCardDetail.loading
										? "正在读取人物档案…"
										: `命中正文：「${quickCardDetail.match.matchedText}」`}
								</p>
							) : null}
							{quickCardDetail.habits.length > 0 ? (
								<div className="next-muted">
									习惯：{quickCardDetail.habits.join("；")}
								</div>
							) : null}
						</div>

						<div
							className="next-codex-section"
							data-testid={NEXT_TESTIDS.entityQuickCardRelations}
						>
							<strong className="next-codex-heading">人物关系网</strong>
							{quickCardDetail.relations.length > 0 ? (
								<ul className="next-codex-list">
									{quickCardDetail.relations.slice(0, 6).map((rel) => (
										<li key={rel.id}>
											{rel.direction === "outgoing"
												? `→ ${rel.otherName}（${rel.relationType}）`
												: `← ${rel.otherName}（${rel.relationType}）`}
											{rel.note ? `：${rel.note}` : ""}
										</li>
									))}
								</ul>
							) : (
								<span className="next-muted">暂无已记录人物关系</span>
							)}
						</div>

						<div
							className="next-codex-section"
							data-testid={NEXT_TESTIDS.entityQuickCardSecrets}
						>
							<strong className="next-codex-heading">TA 知道的秘密</strong>
							{quickCardDetail.secrets.length > 0 ? (
								<ul className="next-codex-list">
									{quickCardDetail.secrets.slice(0, 5).map((secret, idx) => (
										<li key={`${idx}-${secret.slice(0, 12)}`}>{secret}</li>
									))}
								</ul>
							) : (
								<span className="next-muted">暂无已知秘密</span>
							)}
						</div>

						<div
							className="next-codex-section next-codex-beliefs"
							data-testid={NEXT_TESTIDS.entityQuickCardFalseBeliefs}
						>
							<strong className="next-codex-heading">
								TA 此刻信以为真的错误认知
							</strong>
							{quickCardDetail.falseBeliefs.length > 0 ? (
								<ul className="next-codex-list">
									{quickCardDetail.falseBeliefs.slice(0, 5).map((item, idx) => (
										<li key={`${idx}-${item.belief.slice(0, 12)}`}>
											<span>「{item.belief}」</span>
											{item.secretText ? (
												<span className="next-muted">
													（实情：{item.secretText}）
												</span>
											) : null}
										</li>
									))}
								</ul>
							) : (
								<span className="next-muted">暂无错信认知</span>
							)}
						</div>

						<div className="next-row">
							{onOpenMemory ? (
								<button
									type="button"
									className="next-btn next-btn-primary"
									onClick={() => {
										onOpenMemory();
										onCloseQuickCard?.();
									}}
								>
									在工作台查看档案
								</button>
							) : null}
							<button
								type="button"
								className="next-btn next-btn-ghost"
								data-testid={NEXT_TESTIDS.entityQuickCardClose}
								onClick={noopClose}
							>
								关闭
							</button>
						</div>
					</div>
				</dialog>
			) : null}
			{children}
		</div>
	);
});
