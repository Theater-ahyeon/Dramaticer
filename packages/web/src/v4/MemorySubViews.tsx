import {
	SCENE_INFORMED_VIA_LABELS,
	type SceneBoundary,
	type SceneInformedVia,
} from "@dramaticer/protocol";
import "./MemoryTimeline.css";
import { TLink } from "./ui";

const BOUNDARY_LABELS: Readonly<Record<SceneBoundary, string>> = {
	"scene-ends": "自然切场",
	"max-floors": "达到场次上限",
	"player-ends": "玩家结束本场",
};

/** 记忆子视图切换条：将零 LLM 派生视图收纳到对应核心分页内，避免顶层分页膨胀。 */
export function MemorySubSwitch<T extends string>({
	label,
	value,
	options,
	onChange,
}: {
	readonly label: string;
	readonly value: T;
	readonly options: readonly (readonly [T, string])[];
	readonly onChange: (next: T) => void;
}) {
	return (
		// biome-ignore lint/a11y/useSemanticElements: 内联分段切换控件组
		<div className="mem-subswitch" role="group" aria-label={label}>
			{options.map(([id, text]) => (
				<button
					key={id}
					type="button"
					aria-pressed={value === id}
					onClick={() => onChange(id)}
				>
					{text}
				</button>
			))}
		</div>
	);
}

/** 场次脊柱增量展示：切场边界、场首/场尾直跳、本场开闭伏笔与本场知情。 */
export function TimelineSceneExtras({
	storyId,
	sceneId,
	startNodeId,
	boundary,
	cluesOpened,
	cluesClosed,
	informed,
}: {
	readonly storyId?: string;
	readonly sceneId: string;
	readonly startNodeId?: string | null;
	readonly boundary?: SceneBoundary | null;
	readonly cluesOpened?: readonly string[];
	readonly cluesClosed?: readonly string[];
	readonly informed?: readonly {
		readonly who: string;
		readonly fact: string;
		readonly via: SceneInformedVia;
	}[];
}) {
	const hasStartLink =
		storyId !== undefined &&
		storyId.length > 0 &&
		startNodeId !== undefined &&
		startNodeId !== null &&
		startNodeId.length > 0;
	const hasEndLink =
		storyId !== undefined && storyId.length > 0 && sceneId.length > 0;
	const opened = cluesOpened ?? [];
	const closed = cluesClosed ?? [];
	const infos = informed ?? [];
	if (
		!hasStartLink &&
		!hasEndLink &&
		!boundary &&
		opened.length === 0 &&
		closed.length === 0 &&
		infos.length === 0
	) {
		return null;
	}
	return (
		<>
			{boundary || hasStartLink || hasEndLink ? (
				<div className="timeline-nav">
					{boundary ? (
						<span className="timeline-boundary">
							切场：{BOUNDARY_LABELS[boundary] ?? boundary}
						</span>
					) : null}
					{hasStartLink && storyId && startNodeId ? (
						<TLink
							to={`/stories/${encodeURIComponent(storyId)}/play?node=${encodeURIComponent(startNodeId)}`}
						>
							从场首读
						</TLink>
					) : null}
					{hasEndLink && storyId ? (
						<TLink
							to={`/stories/${encodeURIComponent(storyId)}/play?node=${encodeURIComponent(sceneId)}`}
						>
							从场尾读
						</TLink>
					) : null}
				</div>
			) : null}
			{opened.length > 0 ? (
				<div className="timeline-clues">
					<h3>本场埋下</h3>
					<ul>
						{opened.map((clue) => (
							<li key={`open-${clue}`}>
								<span className="timeline-chip">{clue}</span>
							</li>
						))}
					</ul>
				</div>
			) : null}
			{closed.length > 0 ? (
				<div className="timeline-clues">
					<h3>本场收回</h3>
					<ul>
						{closed.map((clue) => (
							<li key={`close-${clue}`}>
								<span className="timeline-chip">{clue}</span>
							</li>
						))}
					</ul>
				</div>
			) : null}
			{infos.length > 0 ? (
				<details className="timeline-informed">
					<summary>本场知情 · {infos.length}</summary>
					<ul>
						{infos.map((item, index) => (
							<li key={`${item.who}-${item.fact}-${index}`}>
								<strong>{item.who}</strong>
								<span className="timeline-via">
									{SCENE_INFORMED_VIA_LABELS[item.via] ?? item.via}
								</span>
								<span>{item.fact}</span>
							</li>
						))}
					</ul>
				</details>
			) : null}
		</>
	);
}
