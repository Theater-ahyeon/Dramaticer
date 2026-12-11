import {
	type CodexRoleInStory,
	type EntityProfileView,
	SCENE_INFORMED_VIA_LABELS,
	type SceneBoundary,
	type SceneInformedVia,
	type StoryTree,
} from "@dramaticer/protocol";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import "./MemoryTimeline.css";
import { api } from "../api";
import { buildBranchOptions } from "./branch-tree";
import { TLink, useAct, useToast } from "./ui";

const LazyStructuralComparePanel = lazy(
	() => import("./StructuralComparePanel"),
);

const CODEX_ROLE_LABELS: Readonly<Record<CodexRoleInStory, string>> = {
	protagonist: "主角",
	main: "主要角色",
	supporting: "配角",
	background: "背景人物",
};

function splitHabitList(raw: string): string[] {
	return raw
		.split(/[、,，\n]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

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

/** 嵌入「人物与实体 -> 静态设定」的世界图谱静态档案卡片（不随剧情覆写，支持就地编辑）。 */
export function MemoryCodexStaticProfileCard({
	storyId,
	entityName,
	entityKind,
	profile,
	codexEnabled,
	onReloadCodex,
}: {
	readonly storyId: string;
	readonly entityName: string;
	readonly entityKind: string;
	readonly profile: EntityProfileView | null;
	readonly codexEnabled: boolean;
	readonly onReloadCodex?: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const [editing, setEditing] = useState(false);
	const [roleInStory, setRoleInStory] = useState<CodexRoleInStory>(
		profile?.roleInStory ?? "supporting",
	);
	const [summary, setSummary] = useState(profile?.summary ?? "");
	const [publicProfile, setPublicProfile] = useState(
		profile?.publicProfile ?? "",
	);
	const [deepProfile, setDeepProfile] = useState(profile?.deepProfile ?? "");
	const [habits, setHabits] = useState(profile?.habits.join("、") ?? "");

	useEffect(() => {
		setEditing(false);
		setRoleInStory(profile?.roleInStory ?? "supporting");
		setSummary(profile?.summary ?? "");
		setPublicProfile(profile?.publicProfile ?? "");
		setDeepProfile(profile?.deepProfile ?? "");
		setHabits(profile?.habits.join("、") ?? "");
	}, [profile]);

	if (profile === null && !codexEnabled) return null;

	const save = () => {
		if (profile !== null) {
			act(
				() =>
					api.updateCodexEntityProfile(storyId, profile.entityId, {
						roleInStory,
						summary: summary.trim(),
						publicProfile: publicProfile.trim(),
						deepProfile: deepProfile.trim(),
						secrets: profile.secrets,
						habits: splitHabitList(habits),
					}),
				() => {
					setEditing(false);
					onReloadCodex?.();
					toast(`已保存「${profile.name}」的静态设定`);
				},
			);
			return;
		}
		const mappedKind =
			entityKind === "地点" || entityKind === "location"
				? "location"
				: entityKind === "物品" || entityKind === "item"
					? "item"
					: entityKind === "势力" || entityKind === "faction"
						? "faction"
						: "character";
		act(
			() =>
				api.createCodexEntity(storyId, {
					name: entityName,
					kind: mappedKind,
					roleInStory,
					summary: summary.trim(),
					publicProfile: publicProfile.trim(),
					deepProfile: deepProfile.trim(),
					habits: splitHabitList(habits),
				}),
			() => {
				setEditing(false);
				onReloadCodex?.();
				toast(`已将「${entityName}」纳入静态设定档案`);
			},
		);
	};

	return (
		<div
			className="mem-box mem-col"
			data-testid="wiki-codex-static-card"
			style={{ marginTop: 10 }}
		>
			<div className="mem-between">
				<div className="mem-row">
					<strong>世界图谱档案</strong>
					{profile !== null ? (
						<span className="pill gold">
							{CODEX_ROLE_LABELS[profile.roleInStory]}
						</span>
					) : (
						<span className="pill mute">未建静态档案</span>
					)}
					{profile?.isFallback ? (
						<span className="pill mute">沿用原卡</span>
					) : null}
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-expanded={editing}
					onClick={() => setEditing((v) => !v)}
				>
					{editing
						? "收起"
						: profile === null
							? "补充静态设定"
							: "编辑静态设定"}
				</button>
			</div>
			{!editing && profile !== null ? (
				<div className="mem-col mem-xs">
					{profile.summary.trim() !== "" ? (
						<p style={{ margin: 0 }}>
							<span className="muted">定位摘要：</span>
							{profile.summary}
						</p>
					) : null}
					{profile.publicProfile.trim() !== "" ? (
						<p style={{ margin: 0 }}>
							<span className="muted">公开底色：</span>
							{profile.publicProfile}
						</p>
					) : null}
					{profile.deepProfile.trim() !== "" ? (
						<p style={{ margin: 0 }}>
							<span className="muted">深层设定：</span>
							{profile.deepProfile}
						</p>
					) : null}
					{profile.habits.length > 0 ? (
						<p style={{ margin: 0 }}>
							<span className="muted">习惯与口癖：</span>
							{profile.habits.join("、")}
						</p>
					) : null}
					{profile.summary.trim() === "" &&
					profile.publicProfile.trim() === "" &&
					profile.deepProfile.trim() === "" &&
					profile.habits.length === 0 ? (
						<p className="muted" style={{ margin: 0 }}>
							暂无静态档案字段，点击「编辑静态设定」补充后不会被剧情归档覆写。
						</p>
					) : null}
				</div>
			) : null}
			{editing ? (
				<form
					className="mem-col"
					onSubmit={(event) => {
						event.preventDefault();
						save();
					}}
				>
					<label className="mem-row mem-xs">
						<span>故事定位</span>
						<select
							aria-label={`${entityName} 静态角色定位`}
							value={roleInStory}
							onChange={(event) =>
								setRoleInStory(event.target.value as CodexRoleInStory)
							}
						>
							{(Object.keys(CODEX_ROLE_LABELS) as CodexRoleInStory[]).map(
								(role) => (
									<option key={role} value={role}>
										{CODEX_ROLE_LABELS[role]}
									</option>
								),
							)}
						</select>
					</label>
					<input
						type="text"
						className="v4in"
						aria-label={`${entityName} 一句话简介`}
						placeholder="一句话简介（用于全局名录）"
						value={summary}
						onChange={(event) => setSummary(event.target.value)}
					/>
					<textarea
						rows={2}
						className="v4in"
						aria-label={`${entityName} 公开底色`}
						placeholder="公开外观与常识底色（不随剧情归档覆写）"
						value={publicProfile}
						onChange={(event) => setPublicProfile(event.target.value)}
					/>
					<textarea
						rows={2}
						className="v4in"
						aria-label={`${entityName} 深层设定`}
						placeholder="深层来历与动机（不随剧情归档覆写）"
						value={deepProfile}
						onChange={(event) => setDeepProfile(event.target.value)}
					/>
					<input
						type="text"
						className="v4in"
						aria-label={`${entityName} 日常习惯`}
						placeholder="日常习惯或口癖，用顿号隔开"
						value={habits}
						onChange={(event) => setHabits(event.target.value)}
					/>
					<div className="mem-row">
						<button type="submit" className="btn gold sm">
							保存静态设定
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setEditing(false)}
						>
							取消
						</button>
					</div>
				</form>
			) : null}
		</div>
	);
}

/** 偏好守则页嵌入的多分支结构差异对照（懒加载 StructuralComparePanel）。 */
export function MemoryBranchCompareCard({
	storyId,
	tree,
	onApplied,
}: {
	readonly storyId: string;
	readonly tree: StoryTree | null;
	readonly onApplied: () => void;
}) {
	const options = useMemo(() => buildBranchOptions(tree), [tree]);
	const [aId, setAId] = useState<string>("");
	const [bId, setBId] = useState<string>("");

	useEffect(() => {
		if (options.length < 2) return;
		if (!options.some((opt) => opt.id === aId)) {
			setAId(options[0]?.id ?? "");
		}
		if (!options.some((opt) => opt.id === bId) || bId === aId) {
			const alt = options.find((opt) => opt.id !== (aId || options[0]?.id));
			setBId(alt?.id ?? options[1]?.id ?? "");
		}
	}, [options, aId, bId]);

	if (tree === null) return null;
	if (options.length < 2) {
		return (
			<section
				className="mem-box mem-col"
				style={{ marginTop: 18 }}
				aria-label="分支结构对比"
			>
				<strong>分支结构对比</strong>
				<p className="muted mem-xs" style={{ margin: 0 }}>
					当前故事只有一条主线；存在多条分支或候选分叉时，可在此直接对比状态、剧情线与知情差异并就地锁定。
				</p>
			</section>
		);
	}

	const ready = aId !== "" && bId !== "" && aId !== bId;
	return (
		<section
			className="mem-box mem-col"
			style={{ marginTop: 18 }}
			aria-label="分支结构对比"
			data-testid="memory-branch-compare"
		>
			<div className="mem-between">
				<strong>分支结构对比</strong>
				<span className="muted mem-xs">共 {options.length} 条分支末端</span>
			</div>
			<div className="mem-row">
				<label className="mem-row mem-xs">
					<span>左分支</span>
					<select
						aria-label="选择对比左分支"
						value={aId}
						onChange={(event) => setAId(event.target.value)}
					>
						{options.map((opt) => (
							<option key={opt.id} value={opt.id}>
								{opt.label}
							</option>
						))}
					</select>
				</label>
				<label className="mem-row mem-xs">
					<span>右分支</span>
					<select
						aria-label="选择对比右分支"
						value={bId}
						onChange={(event) => setBId(event.target.value)}
					>
						{options.map((opt) => (
							<option key={opt.id} value={opt.id}>
								{opt.label}
							</option>
						))}
					</select>
				</label>
			</div>
			{ready ? (
				<Suspense fallback={<p className="v4empty">正在加载分支结构对比…</p>}>
					<LazyStructuralComparePanel
						storyId={storyId}
						aNodeId={aId}
						bNodeId={bId}
						onApplied={onApplied}
					/>
				</Suspense>
			) : (
				<p className="muted mem-xs">请选择两条不同的分支进行结构对比。</p>
			)}
		</section>
	);
}
