import type {
	LivingWorldStateView,
	PendingWorldBeatView,
} from "@dramaticer/protocol";
import { NEXT_TESTIDS } from "../../lib/testids";

const VISIBILITY_LABELS: Readonly<
	Record<PendingWorldBeatView["visibility"], string>
> = {
	offscreen: "纯幕后",
	rumor: "传闻风声",
	approach: "临近登场",
};

const BEAT_STATUS_LABELS: Readonly<
	Record<PendingWorldBeatView["status"], string>
> = {
	pending: "待审批",
	queued: "已排入引入",
	surfaced: "已浮现",
	dismissed: "已忽略",
	expired: "已过期",
};

const RHYTHM_PHASE_LABELS: Readonly<Record<string, string>> = {
	setup: "铺陈期",
	escalate: "升温期",
	climax: "高潮期",
	breathe: "喘息期",
	intimacy: "亲密期",
};

export interface LivingWorldProposalsTabProps {
	readonly livingWorld: LivingWorldStateView | null;
	readonly loading: boolean;
	readonly busy: boolean;
	readonly onBeatAction: (
		beatId: string,
		action: "surface" | "dismiss",
	) => void;
	readonly onTogglePause: () => void;
}

/** 活体世界「幕后提案」与离场议程子视图（D2 零 shell 导入）。 */
export function LivingWorldProposalsTab({
	livingWorld,
	loading,
	busy,
	onBeatAction,
	onTogglePause,
}: LivingWorldProposalsTabProps) {
	const beats = livingWorld?.beats ?? [];
	const pendingBeats = beats.filter((b) => b.status === "pending");
	const decidedBeats = beats.filter((b) => b.status !== "pending");
	const agendas = livingWorld?.agendas ?? [];

	return (
		<div className="next-stack">
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-row">
					<span className="next-badge">
						节奏：
						{livingWorld
							? (RHYTHM_PHASE_LABELS[livingWorld.rhythm.phase] ??
								livingWorld.rhythm.phase)
							: "读取中"}
					</span>
					{livingWorld?.rhythm.throttled ? (
						<span className="next-badge next-badge-accent">
							节流中：{livingWorld.rhythm.reason}
						</span>
					) : null}
				</div>
				<button
					type="button"
					className="next-btn"
					disabled={busy || !livingWorld}
					data-testid={NEXT_TESTIDS.livingWorldPauseBtn}
					onClick={onTogglePause}
				>
					{livingWorld?.paused ? "恢复幕后推演" : "暂停幕后推演"}
				</button>
			</div>

			{loading ? (
				<p className="next-muted">正在读取幕后世界动向…</p>
			) : pendingBeats.length === 0 ? (
				<p className="next-muted">暂无待审批的幕后提案</p>
			) : (
				pendingBeats.map((beat) => (
					<div
						key={beat.id}
						className="next-card next-stack"
						style={{ padding: "10px", gap: "6px" }}
					>
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>{beat.title}</strong>
							<span className="next-badge">
								{VISIBILITY_LABELS[beat.visibility]}
							</span>
						</div>
						<div>{beat.summary}</div>
						{beat.suggestedHook ? (
							<div className="next-muted">引入切口：{beat.suggestedHook}</div>
						) : null}
						<div className="next-row">
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={busy}
								data-testid={`${NEXT_TESTIDS.livingWorldApprovePrefix}${beat.id}`}
								onClick={() => onBeatAction(beat.id, "surface")}
							>
								批准引入
							</button>
							<button
								type="button"
								className="next-btn"
								disabled={busy}
								data-testid={`${NEXT_TESTIDS.livingWorldDismissPrefix}${beat.id}`}
								onClick={() => onBeatAction(beat.id, "dismiss")}
							>
								忽略
							</button>
						</div>
					</div>
				))
			)}

			{decidedBeats.length > 0 ? (
				<div className="next-stack" style={{ gap: "4px" }}>
					<strong className="next-muted">近期已处理提案</strong>
					{decidedBeats.slice(0, 6).map((beat) => (
						<div
							key={beat.id}
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<span>{beat.title}</span>
							<span className="next-badge">
								{BEAT_STATUS_LABELS[beat.status]}
							</span>
						</div>
					))}
				</div>
			) : null}

			{agendas.length > 0 ? (
				<div className="next-stack" style={{ gap: "4px" }}>
					<strong>离场人物议程（{agendas.length}）</strong>
					{agendas.map((ag) => (
						<div
							key={ag.entityId}
							className="next-card"
							style={{ padding: "8px 10px" }}
						>
							<div>
								<strong>{ag.entityName}</strong> · {ag.goal}
							</div>
							{ag.progress ? (
								<div className="next-muted">进展：{ag.progress}</div>
							) : null}
						</div>
					))}
				</div>
			) : null}
		</div>
	);
}
