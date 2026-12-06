import type { BackgroundHealthView, ReplayMode } from "@dramaticer/protocol";
import { useState } from "react";

export interface DockHealthBarProps {
	readonly health: BackgroundHealthView | null;
	readonly replayBusy: boolean;
	readonly fallbackStartNodeId: string | null;
	readonly onJumpToNode: (nodeId: string) => void;
	readonly onReplay: (mode: ReplayMode, startNodeId?: string) => void;
	readonly onSwitchBranch?: (branchHeadId: string) => void;
}

function replayModeLabel(mode: ReplayMode): string {
	return mode === "deterministic" ? "确定性重算" : "模型重放";
}

function replayStatusLabel(status: "staging" | "committed" | "failed"): string {
	switch (status) {
		case "staging":
			return "暂存整理中";
		case "committed":
			return "已完成";
		case "failed":
			return "已中止";
	}
}

function headlineOf(health: BackgroundHealthView): {
	readonly light: "green" | "yellow" | "red";
	readonly text: string;
} {
	const light = health.light ?? (health.paused ? "red" : "green");
	const staleCount = health.staleBranches?.length ?? 0;
	if (light === "red") {
		if (health.paused) {
			return {
				light,
				text: `后台已暂停（连续出错 ${health.failures} 次）`,
			};
		}
		if (health.failedNodeId !== null) {
			return { light, text: "后台重放失败" };
		}
		return { light, text: "后台记录异常" };
	}
	if (light === "yellow") {
		if (health.activeReplay?.status === "staging") {
			return { light, text: "后台整理中（正在重放）" };
		}
		if (staleCount > 0) {
			return { light, text: `有待重放分支（${staleCount} 条）` };
		}
		if (health.runningCount > 0 || health.pendingCount > 0) {
			return {
				light,
				text: `后台整理中（待办 ${health.pendingCount} · 进行中 ${health.runningCount}）`,
			};
		}
		return { light, text: "后台部分延后" };
	}
	return { light: "green", text: "后台正常" };
}

export function resolveDockReplayTarget(
	health: BackgroundHealthView,
	fallbackStartNodeId: string | null,
): string | null {
	if (health.failedNodeId !== null) {
		return health.failedNodeId;
	}
	const currentStale = (health.staleBranches ?? []).find(
		(branch) => branch.onCurrentBranch === true,
	);
	if (currentStale !== undefined) {
		return currentStale.branchStartNodeId ?? currentStale.startNodeId;
	}
	return fallbackStartNodeId;
}

export interface DockHealthBarBodyProps extends DockHealthBarProps {
	readonly health: BackgroundHealthView;
	readonly expanded: boolean;
	readonly showDetails?: boolean;
	readonly onToggleExpanded: () => void;
}

function healthNeedsAttention(health: BackgroundHealthView): boolean {
	return (
		headlineOf(health).light === "red" ||
		(health.staleBranches?.length ?? 0) > 0 ||
		health.activeReplay?.status === "staging"
	);
}

export function DockHealthBarBody({
	health,
	replayBusy,
	fallbackStartNodeId,
	onJumpToNode,
	onReplay,
	onSwitchBranch,
	expanded,
	showDetails: showDetailsProp,
	onToggleExpanded,
}: DockHealthBarBodyProps) {
	const headline = headlineOf(health);
	const staleBranches = health.staleBranches ?? [];
	const showDetails =
		showDetailsProp ?? (expanded || healthNeedsAttention(health));
	const startTarget = resolveDockReplayTarget(health, fallbackStartNodeId);

	return (
		<section
			className={`dock-health is-${headline.light}`}
			aria-label="后台状态"
		>
			{showDetails ? (
				<div className="dock-health-body">
					{health.failedNodeId !== null ? (
						<div className="dock-health-row">
							<span className="dock-health-meta">
								失败位置：
								{health.failedFloorNo !== null
									? `第 ${health.failedFloorNo} 楼`
									: "更早楼层或非当前分支"}
							</span>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									if (health.failedNodeId !== null) {
										onJumpToNode(health.failedNodeId);
									}
								}}
							>
								定位失败楼层
							</button>
						</div>
					) : null}

					{health.error !== null && health.error !== "" ? (
						<p className="dock-health-err">{health.error}</p>
					) : null}

					{health.activeReplay !== null ? (
						<p className="dock-health-meta">
							最近重放：{replayModeLabel(health.activeReplay.mode)} ·{" "}
							{replayStatusLabel(health.activeReplay.status)}（第{" "}
							{health.activeReplay.replayGeneration} 轮）
						</p>
					) : null}

					{staleBranches.length > 0 ? (
						<div className="dock-health-stale">
							<span className="dock-health-meta">
								待重放分支（{staleBranches.length} 条）
							</span>
							{staleBranches.map((branch) => (
								<div className="dock-health-row" key={branch.branchHeadId}>
									<span className="dock-health-meta">
										{branch.startFloorNo !== undefined &&
										branch.startFloorNo !== null
											? `分叉自第 ${branch.startFloorNo} 楼`
											: "旁支待重新整理"}
									</span>
									{branch.onCurrentBranch === true ? (
										<span className="dock-health-meta">当前分支</span>
									) : onSwitchBranch !== undefined ? (
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => onSwitchBranch(branch.branchHeadId)}
										>
											切换查看
										</button>
									) : null}
								</div>
							))}
						</div>
					) : null}

					<div className="dock-health-actions">
						<button
							type="button"
							className="btn ghost sm"
							disabled={replayBusy || startTarget === null}
							onClick={() =>
								onReplay("deterministic", startTarget ?? undefined)
							}
						>
							确定性重算（不耗模型）
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={replayBusy || startTarget === null}
							onClick={() => onReplay("llm", startTarget ?? undefined)}
						>
							从该楼重放（重跑后台结算）
						</button>
					</div>
				</div>
			) : null}
			<div className="dock-health-head">
				<span className="dock-health-title">
					<span
						className={`health-dot is-${headline.light}`}
						aria-hidden="true"
					/>
					<span>{headline.text}</span>
				</span>
				<button
					type="button"
					className="btn ghost sm"
					aria-expanded={showDetails}
					onClick={onToggleExpanded}
				>
					{showDetails ? "收起" : "重放管理"}
				</button>
			</div>
		</section>
	);
}

/** 停靠栏顶部的常驻后台健康灯与重放入口。 */
export function DockHealthBar({
	health,
	replayBusy,
	fallbackStartNodeId,
	onJumpToNode,
	onReplay,
	onSwitchBranch,
}: DockHealthBarProps) {
	const [expandedOverride, setExpandedOverride] = useState<boolean | null>(
		null,
	);

	if (health === null) {
		return (
			<section className="dock-health is-green" aria-label="后台状态">
				<div className="dock-health-head">
					<span className="dock-health-title">
						<span className="health-dot is-green" aria-hidden="true" />
						<span>后台状态读取中</span>
					</span>
				</div>
			</section>
		);
	}

	const defaultOpen = healthNeedsAttention(health);
	const showDetails = expandedOverride ?? defaultOpen;

	return (
		<DockHealthBarBody
			health={health}
			replayBusy={replayBusy}
			fallbackStartNodeId={fallbackStartNodeId}
			onJumpToNode={onJumpToNode}
			onReplay={onReplay}
			onSwitchBranch={onSwitchBranch}
			expanded={showDetails}
			showDetails={showDetails}
			onToggleExpanded={() =>
				setExpandedOverride((prev) => !(prev ?? defaultOpen))
			}
		/>
	);
}
