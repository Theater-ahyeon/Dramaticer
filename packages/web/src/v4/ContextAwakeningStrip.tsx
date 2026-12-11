import type { StoryDockView } from "@dramaticer/protocol";
import type { FloorMeta } from "./FloorRow";
import type { Mode } from "./play-session-types";

export interface ContextAwakeningInput {
	readonly dock: StoryDockView | null;
	readonly lastMeta: FloorMeta | undefined;
	readonly reinjectCount: number;
	readonly mode: Mode;
	readonly elapsedSec: number;
}

export interface ContextAwakeningPill {
	readonly key: string;
	readonly icon: string;
	readonly text: string;
	readonly tone?: "accent" | "ok" | "plain";
}

function compact(text: string, maxLen: number): string {
	const clean = text.replace(/\s+/g, " ").trim();
	return clean.length <= maxLen
		? clean
		: `${clean.slice(0, maxLen).trimEnd()}…`;
}

/**
 * 基于当前已就绪的舞台与台账快照（零额外 LLM 开销），在等待首字期间构造「入戏脉动」摘要胶囊，
 * 让玩家在 5–15 秒 TTFT 期间直观看到本轮唤起的在场人物、秘密、场景目标与前缀缓存状态。
 */
export function buildContextAwakeningPills({
	dock,
	lastMeta,
	reinjectCount,
}: Pick<
	ContextAwakeningInput,
	"dock" | "lastMeta" | "reinjectCount"
>): ContextAwakeningPill[] {
	const pills: ContextAwakeningPill[] = [];

	const presentNames =
		dock !== null && dock.present.length > 0
			? dock.present.map((actor) => actor.name)
			: (lastMeta?.slate?.present ?? []);
	if (presentNames.length > 0) {
		const shown = presentNames.slice(0, 3).join("、");
		const more = presentNames.length > 3 ? ` 等 ${presentNames.length} 人` : "";
		const secretCount =
			dock !== null
				? dock.secrets.length ||
					dock.present.reduce((sum, a) => sum + a.hides.length, 0)
				: 0;
		const secretTag = secretCount > 0 ? `（${secretCount} 条秘密）` : "";
		pills.push({
			key: "cast",
			icon: "◎",
			text: `唤起 ${shown}${more}${secretTag}`,
			tone: "accent",
		});
	}

	const sceneHint =
		dock?.sceneGoal?.change?.trim() || lastMeta?.slate?.change?.trim() || "";
	if (sceneHint.length > 0) {
		pills.push({
			key: "scene",
			icon: "✦",
			text: compact(sceneHint, 22),
			tone: "plain",
		});
	}

	if (reinjectCount > 0) {
		pills.push({
			key: "reinject",
			icon: "📌",
			text: `本轮强注 ${reinjectCount} 项记忆`,
			tone: "accent",
		});
	}

	const cacheRate =
		lastMeta?.cost?.cachedTokensRate ??
		lastMeta?.cost?.prefixStabilityRate ??
		null;
	if (cacheRate !== null && Number.isFinite(cacheRate) && cacheRate > 0) {
		const pct = Math.round(Math.max(0, Math.min(1, cacheRate)) * 100);
		if (pct >= 10) {
			pills.push({
				key: "cache",
				icon: "⚡",
				text: `前缀缓存 ${pct}%`,
				tone: pct >= 70 ? "ok" : "plain",
			});
		}
	}

	return pills.slice(0, 4);
}

const MODE_BADGE: Readonly<Record<Mode, string>> = {
	fast: "快速",
	plan: "规划",
	deep: "深度",
};

/** 回合首字前「正在入戏」上下文唤醒脉动条：替代干等秒表，让引擎可见可感。 */
export function ContextAwakeningStrip({
	dock,
	lastMeta,
	reinjectCount,
	mode,
	elapsedSec,
}: ContextAwakeningInput) {
	const pills = buildContextAwakeningPills({ dock, lastMeta, reinjectCount });
	if (pills.length === 0) {
		return (
			<p className="muted caret">
				{elapsedSec >= 3
					? `正在构思中（已等待 ${elapsedSec} 秒）…`
					: "正在构思…"}
			</p>
		);
	}
	return (
		<output
			className="awake-strip"
			data-testid="context-awakening-strip"
			aria-live="polite"
		>
			<span className="awake-head">
				<span className="awake-dot" aria-hidden="true" />
				<strong>正在入戏</strong>
				<span className="muted num">
					{MODE_BADGE[mode]}
					{elapsedSec >= 1 ? ` · ${elapsedSec}s` : ""}
				</span>
			</span>
			<span className="awake-pills">
				{pills.map((pill) => (
					<span
						key={pill.key}
						className={
							pill.tone === "accent"
								? "awake-pill is-accent"
								: pill.tone === "ok"
									? "awake-pill is-ok"
									: "awake-pill"
						}
					>
						<span aria-hidden="true">{pill.icon}</span>
						<span>{pill.text}</span>
					</span>
				))}
			</span>
		</output>
	);
}
