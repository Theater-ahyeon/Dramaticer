import type { CanonDirectionView } from "@dramaticer/protocol";
import { memo } from "react";
import type { StageLayoutMode } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

export interface NextPlayTopbarProps {
	readonly title: string;
	readonly canonInfo: CanonDirectionView | null;
	readonly stageMode: StageLayoutMode;
	readonly zenMode: boolean;
	readonly undoCount: number;
	readonly alertMessage: string | null;
	readonly onToggleBranch: () => void;
	readonly onSetStageMode: (mode: StageLayoutMode) => void;
	readonly onToggleZen: () => void;
	readonly onToggleTypo: () => void;
	readonly onUndo: () => void;
	readonly onToggleWorkbench: () => void;
	readonly onOpenInspector: () => void;
}

/** U6 顶栏与健康告警条：单枚上下文胶囊（分支下拉 或 原著/蝴蝶轨），健康时零告警条。 */
export const NextPlayTopbar = memo(function NextPlayTopbar({
	title,
	canonInfo,
	stageMode,
	zenMode,
	undoCount,
	alertMessage,
	onToggleBranch,
	onSetStageMode,
	onToggleZen,
	onToggleTypo,
	onUndo,
	onToggleWorkbench,
	onOpenInspector,
}: NextPlayTopbarProps) {
	return (
		<>
			<header
				className="next-play-topbar"
				data-testid={NEXT_TESTIDS.playTopbar}
			>
				<div className="next-play-topbar-group">
					<strong>{title}</strong>
					<span data-testid={NEXT_TESTIDS.contextCapsule}>
						{canonInfo !== null ? (
							<span
								className="next-badge next-badge-accent"
								data-testid={NEXT_TESTIDS.canonTrackBadge}
							>
								{canonInfo.pendingAdvance > 0 ? "蝴蝶轨·已改写" : "原著轨"}
							</span>
						) : (
							<button
								type="button"
								className="next-btn"
								data-testid={NEXT_TESTIDS.branchDropdownBtn}
								onClick={onToggleBranch}
							>
								分支 ▾
							</button>
						)}
					</span>
				</div>

				<div className="next-play-topbar-group">
					<button
						type="button"
						className={
							stageMode === "book" ? "next-btn next-btn-primary" : "next-btn"
						}
						data-testid={NEXT_TESTIDS.stageToggleBook}
						onClick={() => onSetStageMode("book")}
					>
						书卷
					</button>
					<button
						type="button"
						className={
							stageMode === "theater" ? "next-btn next-btn-primary" : "next-btn"
						}
						data-testid={NEXT_TESTIDS.stageToggleTheater}
						onClick={() => onSetStageMode("theater")}
					>
						剧场排版
					</button>
					<button
						type="button"
						className={zenMode ? "next-btn next-btn-primary" : "next-btn"}
						data-testid={NEXT_TESTIDS.stageToggleZen}
						onClick={onToggleZen}
					>
						禅模式
					</button>
					<button
						type="button"
						className="next-btn"
						data-testid={NEXT_TESTIDS.typographyBtn}
						onClick={onToggleTypo}
					>
						排版
					</button>
					<button
						type="button"
						className="next-btn"
						disabled={undoCount === 0}
						data-testid={NEXT_TESTIDS.undoBtn}
						onClick={onUndo}
					>
						撤销{undoCount > 0 ? ` (${undoCount})` : ""}
					</button>
					<button
						type="button"
						className="next-btn"
						data-testid={NEXT_TESTIDS.workbenchToggleBtn}
						onClick={onToggleWorkbench}
					>
						工作台
					</button>
				</div>
			</header>

			{alertMessage !== null ? (
				<div
					role="alert"
					className="next-health-alert"
					data-testid={NEXT_TESTIDS.healthAlertBanner}
				>
					<span>{alertMessage}</span>
					<button type="button" className="next-btn" onClick={onOpenInspector}>
						查看检视器
					</button>
				</div>
			) : null}
		</>
	);
});
