import type {
	JsonValue,
	StoryDockView,
	StoryLoreView,
	StoryMemoryView,
	WorldCodexView,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	Suspense,
	lazy,
	useEffect,
	useMemo,
	useState,
} from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { localizeDisplayValue, localizeFieldName } from "./memory-localize";
import { Editable, showValue, useLoad } from "./ui";

const StagePanelView = lazy(() =>
	import("./StagePanelView").then((m) => ({ default: m.StagePanelView })),
);

export type WorldSubTab = "now" | "cast" | "lore";

const ROLE_LABELS: Readonly<Record<string, string>> = {
	protagonist: "主角",
	main: "主要角色",
	supporting: "配角",
	background: "背景人物",
};

export function SideStageWorldPanel({
	storyId,
	tick,
	visible,
	memory,
	initialSub = "now",
	contextSection,
	onCommitState,
	onReloadMemory,
}: {
	readonly storyId: string;
	readonly tick: number;
	readonly visible: boolean;
	readonly memory: {
		readonly data: StoryDockView | null;
		readonly loading: boolean;
		readonly error: string | null;
		readonly reload: () => void;
	};
	readonly initialSub?: WorldSubTab;
	readonly contextSection?: ReactNode;
	readonly onCommitState: (
		path: readonly string[],
		prevValue: JsonValue,
		nextText: string,
	) => Promise<void>;
	readonly onReloadMemory: () => void;
}) {
	const [sub, setSub] = useState<WorldSubTab>(initialSub);
	const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
	const [castQuery, setCastQuery] = useState("");

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时清空实体选择与筛选词
	useEffect(() => {
		setSelectedEntityId(null);
		setCastQuery("");
	}, [storyId]);

	const fullMemory = useLoad<StoryMemoryView | null>(
		() =>
			visible && sub === "cast"
				? api.getStoryMemory(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, tick, visible, sub],
	);
	const codex = useLoad<WorldCodexView | null>(
		() =>
			visible && (sub === "cast" || sub === "lore")
				? api.getCodex(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, tick, visible, sub],
	);
	const lore = useLoad<StoryLoreView | null>(
		() =>
			visible && sub === "lore"
				? api.getLore(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, tick, visible, sub],
	);

	const base = `/stories/${encodeURIComponent(storyId)}`;

	const openUnifiedEntity = (entityIdOrName: string | null) => {
		setSelectedEntityId(entityIdOrName);
		setSub("cast");
	};

	const pages = fullMemory.data?.pages ?? [];
	const filteredPages = useMemo(() => {
		const q = castQuery.trim().toLowerCase();
		if (q === "") return pages;
		return pages.filter(
			(p) =>
				p.name.toLowerCase().includes(q) ||
				p.aliases.some((a) => a.toLowerCase().includes(q)),
		);
	}, [pages, castQuery]);

	const activePage = useMemo(() => {
		if (pages.length === 0) return null;
		if (selectedEntityId !== null) {
			const match = pages.find(
				(p) =>
					p.id === selectedEntityId ||
					p.name === selectedEntityId ||
					p.aliases.includes(selectedEntityId),
			);
			if (match !== undefined) return match;
		}
		return filteredPages[0] ?? pages[0] ?? null;
	}, [pages, filteredPages, selectedEntityId]);

	const activeProfile = useMemo(() => {
		if (activePage === null || codex.data === null) return null;
		return (
			codex.data.profiles.find(
				(pr) => pr.entityId === activePage.id || pr.name === activePage.name,
			) ?? null
		);
	}, [activePage, codex.data]);

	const activeStates = useMemo(() => {
		if (activePage === null || fullMemory.data === null) return [];
		const names = new Set([
			activePage.id,
			activePage.name,
			...activePage.aliases,
		]);
		return fullMemory.data.state.filter(
			(item) =>
				names.has(item.owner) ||
				(item.ownerLabel !== undefined && names.has(item.ownerLabel)),
		);
	}, [activePage, fullMemory.data]);

	const activeSecrets = useMemo(() => {
		if (activePage === null) return [];
		const names = new Set([activePage.name, ...activePage.aliases]);
		const memSecrets = (fullMemory.data?.secrets ?? []).filter(
			(s) =>
				s.knowers.some((k) => names.has(k)) ||
				s.text.includes(activePage.name) ||
				Object.keys(s.mistakenBeliefs).some((k) => names.has(k)),
		);
		const codexSecrets = activeProfile?.secrets ?? [];
		return [
			...memSecrets.map((s) => ({
				id: s.id,
				text: s.text,
				meta:
					s.knowers.length > 0
						? `仅 ${s.knowers.join("、")} 知情`
						: "尚无人知晓",
			})),
			...codexSecrets
				.filter((cs) => !memSecrets.some((ms) => ms.text === cs.fact))
				.map((cs) => ({
					id: cs.id,
					text: cs.fact,
					meta:
						cs.knownBy.length > 0
							? `${cs.knownBy.join("、")} 知情`
							: "私密设定",
				})),
		];
	}, [activePage, fullMemory.data, activeProfile]);

	const activeRelations = useMemo(() => {
		if (activePage === null || codex.data === null) return [];
		return codex.data.relations.filter(
			(r) =>
				r.sourceEntityId === activePage.id ||
				r.targetEntityId === activePage.id ||
				r.sourceName === activePage.name ||
				r.targetName === activePage.name,
		);
	}, [activePage, codex.data]);

	return (
		<div className="sec">
			<div className="mem-subswitch" role="tablist" aria-label="世界子视图">
				{(
					[
						["now", "此刻"],
						["cast", "人物档案"],
						["lore", "世界设定"],
					] as const
				).map(([id, label]) => (
					<button
						key={id}
						type="button"
						role="tab"
						aria-selected={sub === id}
						aria-pressed={sub === id}
						onClick={() => setSub(id)}
					>
						{label}
					</button>
				))}
			</div>

			{sub === "now" ? (
				<>
					<Suspense fallback={null}>
						<StagePanelView storyId={storyId} tick={tick} hideWhenEmpty />
					</Suspense>
					{memory.error !== null ? (
						<div className="v4err">
							<span>{memory.error}</span>
							<button
								type="button"
								className="btn ghost sm"
								onClick={memory.reload}
							>
								重试
							</button>
						</div>
					) : memory.loading && memory.data === null ? (
						<p className="muted" style={{ fontSize: 13 }}>
							正在读取此刻状态…
						</p>
					) : null}
					<div className="label">
						<span>在场</span>
						<Link
							to={`${base}/memory`}
							className="btn ghost sm"
							style={{ textDecoration: "none" }}
						>
							打开完整记忆 ›
						</Link>
					</div>
					{(memory.data?.present ?? []).map((person) => (
						<div className="card who-card" key={person.name}>
							<div
								style={{
									display: "flex",
									justifyContent: "space-between",
									alignItems: "center",
									gap: 6,
								}}
							>
								<h3>{person.name}</h3>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() =>
										openUnifiedEntity(person.pageId ?? person.name)
									}
								>
									档案 ›
								</button>
							</div>
							<dl>
								{person.want === null ? null : (
									<>
										<dt>想要</dt>
										<dd>{person.want}</dd>
									</>
								)}
								{person.hides.length === 0 ? null : (
									<>
										<dt>瞒着</dt>
										<dd>{person.hides.join("；")}</dd>
									</>
								)}
								{person.now.map((item) => (
									<span key={item.target} style={{ display: "contents" }}>
										<dt>{localizeFieldName(item.item)}</dt>
										<Editable
											as="dd"
											value={showValue(localizeDisplayValue(item.value))}
											onCommit={(text) => {
												void onCommitState(item.path, item.value, text).then(
													onReloadMemory,
												);
											}}
										/>
									</span>
								))}
							</dl>
						</div>
					))}
					{memory.data !== null && memory.data.present.length === 0 ? (
						<p className="v4empty" style={{ padding: 0 }}>
							自动记录还没有记下这一场谁在场。
						</p>
					) : null}
					<div className="label">
						<span>秘密</span>
						<Link
							to={`${base}/memory?tab=secret`}
							className="btn ghost sm"
							style={{ textDecoration: "none" }}
						>
							管理 ›
						</Link>
					</div>
					<div className="rows">
						{(memory.data?.secrets ?? []).length === 0 &&
						memory.data !== null ? (
							<p className="muted" style={{ fontSize: 13 }}>
								暂无
							</p>
						) : (
							(memory.data?.secrets ?? []).map((secret) => (
								<Link
									key={secret.id}
									to={`${base}/memory?tab=secret`}
									className="dock-row-link"
								>
									<span>{secret.text}</span>
									<span>
										{secret.knowers.length > 0
											? `仅 ${secret.knowers.join("、")} 知情`
											: "尚无人知晓"}
									</span>
								</Link>
							))
						)}
					</div>
					<div className="label">
						<span>即将涉及</span>
					</div>
					<div className="rows">
						{(memory.data?.soon ?? []).length === 0 && memory.data !== null ? (
							<p className="muted" style={{ fontSize: 13 }}>
								暂无
							</p>
						) : (
							(memory.data?.soon ?? []).map((person) => (
								<button
									key={person.pageId}
									type="button"
									className="dock-row-link"
									style={{ width: "100%", textAlign: "left" }}
									onClick={() => openUnifiedEntity(person.pageId)}
								>
									<span>{person.name}</span>
									<span>{person.floorsAgo} 楼没出场 ›</span>
								</button>
							))
						)}
					</div>
					{contextSection}
				</>
			) : sub === "cast" ? (
				<div data-testid="sidestage-entity-card">
					{fullMemory.loading && fullMemory.data === null ? (
						<p className="muted" style={{ fontSize: 13 }}>
							正在聚合人物与实体档案…
						</p>
					) : pages.length === 0 ? (
						<p className="v4empty" style={{ padding: 0 }}>
							暂无人物或实体记录，推进故事或导入设定后会在此聚合。
						</p>
					) : (
						<>
							{pages.length > 4 ? (
								<input
									type="search"
									className="v4in"
									style={{ width: "100%", marginBottom: 8 }}
									aria-label="筛选人物与实体"
									placeholder={`筛选 ${pages.length} 个实体…`}
									value={castQuery}
									onChange={(ev) => setCastQuery(ev.target.value)}
								/>
							) : null}
							<div className="branchtree-filter">
								{filteredPages.slice(0, 24).map((p) => (
									<button
										key={p.id}
										type="button"
										className="chip"
										aria-pressed={activePage?.id === p.id}
										onClick={() => setSelectedEntityId(p.id)}
									>
										{p.name}
									</button>
								))}
							</div>
							{activePage !== null ? (
								<div className="card who-card">
									<div className="label">
										<h3>
											{activePage.name}
											{activeProfile ? (
												<span className="pill mute" style={{ marginLeft: 6 }}>
													{ROLE_LABELS[activeProfile.roleInStory] ??
														activeProfile.roleInStory}
												</span>
											) : null}
										</h3>
										<Link
											to={`${base}/memory?tab=wiki&page=${encodeURIComponent(activePage.id)}`}
											className="btn ghost sm"
											style={{ textDecoration: "none" }}
										>
											完整编辑 ›
										</Link>
									</div>
									{activeProfile?.summary ||
									activeProfile?.publicProfile ||
									activePage.lead ? (
										<p className="muted" style={{ fontSize: 12.5 }}>
											{(
												activeProfile?.summary ||
												activeProfile?.publicProfile ||
												activePage.lead
											).slice(0, 220)}
										</p>
									) : null}
									{activeProfile && activeProfile.habits.length > 0 ? (
										<div className="dirtags">
											{activeProfile.habits.map((habit) => (
												<span className="pill mute" key={habit}>
													{habit}
												</span>
											))}
										</div>
									) : null}
									{activeStates.length > 0 ? (
										<>
											<div className="label">
												<span>此刻台账状态</span>
											</div>
											<dl>
												{activeStates.slice(0, 8).map((item) => (
													<span
														key={item.target}
														style={{ display: "contents" }}
													>
														<dt>
															{localizeFieldName(item.itemLabel ?? item.item)}
															{item.locked ? " 🔒" : ""}
														</dt>
														<Editable
															as="dd"
															value={showValue(
																localizeDisplayValue(
																	item.valueLabel ?? item.value,
																),
															)}
															onCommit={(text) => {
																void onCommitState(
																	item.path,
																	item.value,
																	text,
																).then(() => {
																	fullMemory.reload();
																	onReloadMemory();
																});
															}}
														/>
													</span>
												))}
											</dl>
										</>
									) : null}
									{activeSecrets.length > 0 ? (
										<>
											<div className="label">
												<span>知情与秘密</span>
											</div>
											<div className="rows">
												{activeSecrets.slice(0, 5).map((sec) => (
													<div key={sec.id}>
														<span>{sec.text}</span>
														<span className="muted">{sec.meta}</span>
													</div>
												))}
											</div>
										</>
									) : null}
									{activeRelations.length > 0 ? (
										<>
											<div className="label">
												<span>人物关系</span>
											</div>
											<div className="rows">
												{activeRelations.slice(0, 5).map((rel) => (
													<div key={rel.id}>
														<span>
															{rel.sourceName} → {rel.targetName}
														</span>
														<span className="pill mute">
															{rel.relationType}
														</span>
													</div>
												))}
											</div>
										</>
									) : null}
								</div>
							) : null}
						</>
					)}
				</div>
			) : (
				<div>
					<div className="label">
						<span>世界法则</span>
						<Link
							to={`${base}/lore`}
							className="btn ghost sm"
							style={{ textDecoration: "none" }}
						>
							打开完整设定 ›
						</Link>
					</div>
					{codex.loading && codex.data === null ? (
						<p className="muted" style={{ fontSize: 13 }}>
							正在读取世界设定…
						</p>
					) : (codex.data?.axioms.length ?? 0) === 0 ? (
						<p className="muted" style={{ fontSize: 13 }}>
							暂无世界法则条目。
						</p>
					) : (
						<div className="rows">
							{(codex.data?.axioms ?? []).slice(0, 8).map((ax) => (
								<div key={ax.id}>
									<span>
										<strong>{ax.title}</strong>
										{ax.content ? ` · ${ax.content.slice(0, 64)}` : ""}
									</span>
								</div>
							))}
						</div>
					)}
					{(lore.data?.entries.length ?? 0) > 0 ? (
						<>
							<div className="label" style={{ marginTop: 12 }}>
								<span>导入世界书（{lore.data?.entries.length}）</span>
								<Link
									to={`${base}/lore`}
									className="btn ghost sm"
									style={{ textDecoration: "none" }}
								>
									管理 ›
								</Link>
							</div>
							<div className="rows">
								{(lore.data?.entries ?? []).slice(0, 6).map((entry) => (
									<div key={entry.id}>
										<span>{entry.name}</span>
										<span className="muted">
											{entry.constant ? "常驻" : "关键词"}
										</span>
									</div>
								))}
							</div>
						</>
					) : null}
					<div className="label" style={{ marginTop: 12 }}>
						<span>时间线与原著</span>
						<Link
							to={`${base}/memory?tab=line`}
							className="btn ghost sm"
							style={{ textDecoration: "none" }}
						>
							查看时间线 ›
						</Link>
					</div>
				</div>
			)}
		</div>
	);
}
