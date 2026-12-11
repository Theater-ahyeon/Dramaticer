import type { CharacterVisualProfileRecord } from "@dramaticer/protocol";
import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { MemoryCanonBoard } from "./MemoryCanonBoard";
import {
	MemoryRulesTab,
	MemorySecretTab,
	MemoryStateTab,
	MemoryTimelineTab,
} from "./MemoryLedgerTabs";
import { MemoryRelationGraph } from "./MemoryRelationGraph";
import { MemorySubSwitch } from "./MemorySubViews";
import { MemoryWikiPanel } from "./MemoryWikiPanel";
import { usePaletteCommands } from "./Shell";
import {
	type MemoryView,
	WORKBENCH_TABS,
	type WorkbenchTabId,
	type WriteMemoryFn,
	resolveMemoryRoute,
} from "./memory-types";
import {
	TLink,
	errorText,
	onStoryMutated,
	sp,
	useHorizontalScrollAffordance,
	useLoad,
	useToast,
} from "./ui";

const LazyKnowledgePanel = lazy(() => import("./KnowledgePanel"));
const LazyEvidencePanel = lazy(() => import("./EvidencePanel"));
const LazyRelationPanel = lazy(() => import("./RelationPanel"));

/** 根据记忆写入负载生成贴合操作语义的提示文案。 */
export function formatMemoryWriteToast(body: Record<string, unknown>): string {
	if (body.locked === false) return "已解锁，后台可继续更新";
	const isEntry = body.kind === "wiki" || body.kind === "secret";
	if (body.disabled === true) {
		return isEntry ? "已删除" : "已停用该偏好";
	}
	if (body.disabled === false) {
		return isEntry ? "已恢复" : "已恢复该偏好";
	}
	if (body.reset === true) return "已恢复默认";
	return "已保存并锁定，下一轮生效";
}

/** 记忆页：百科、状态、秘密、时间线、偏好，全部可以就地修改。 */
export function Memory() {
	const { storyId = "" } = useParams();
	const [search, setSearch] = useSearchParams();
	const toast = useToast();
	const memory = useLoad<MemoryView>(
		() => api.get(sp(storyId, "/memory")),
		[storyId],
	);
	const { tab, stateSub, graphSub, lineSub, explicitCanon } =
		resolveMemoryRoute(search.get("tab"), search.get("sub"));
	const evidenceTarget = search.get("target") ?? undefined;
	const knowledgeWho = search.get("who") ?? undefined;
	const relationFrom = search.get("from") ?? undefined;
	const relationTo = search.get("to") ?? undefined;
	// 原著分页只在需要时拉完整内容；其他分页只查绑定，决定要不要显示「原著游标」。
	const canonBinding = useLoad(() => api.getStoryCanon(storyId), [storyId]);
	const canon = useLoad(
		() =>
			tab === "line" && lineSub === "canon"
				? api.getStoryCanonPage(storyId)
				: Promise.resolve(null),
		[storyId, tab, lineSub],
	);
	const codex = useLoad(
		() =>
			tab === "wiki" || (tab === "graph" && graphSub === "overview")
				? api.getCodex(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, tab, graphSub],
	);
	const plugins = useLoad(
		() =>
			tab === "wiki"
				? api.getStoryPlugins(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, tab],
	);
	const visualStageOn =
		plugins.data?.plugins.some(
			(item) => item.id === "native.visual-stage" && item.enabled,
		) === true;
	const visualProfiles = useLoad<
		readonly CharacterVisualProfileRecord[] | null
	>(
		() =>
			tab === "wiki" && visualStageOn
				? api
						.getVisualProfiles(storyId)
						.then((res) => res.profiles)
						.catch(() => null)
				: Promise.resolve(null),
		[storyId, tab, visualStageOn],
	);
	const evidence = useLoad(
		() =>
			tab === "state" && stateSub === "evidence"
				? api.getEvidence(storyId, { target: evidenceTarget })
				: Promise.resolve(null),
		[storyId, tab, stateSub, evidenceTarget],
	);
	const knowledge = useLoad(
		() =>
			tab === "graph" && graphSub === "knowledge"
				? api.getKnowledge(storyId, { who: knowledgeWho })
				: Promise.resolve(null),
		[storyId, tab, graphSub, knowledgeWho],
	);
	const relationHistory = useLoad(
		() =>
			tab === "graph" && graphSub === "history"
				? api.getRelationHistory(storyId, {
						from: relationFrom,
						to: relationTo,
					})
				: Promise.resolve(null),
		[storyId, tab, graphSub, relationFrom, relationTo],
	);
	const pageParam = search.get("page");
	const focus = search.get("focus");
	const eventParam = search.get("event");
	const focusEventId =
		eventParam !== null && /^\d+$/.test(eventParam) ? Number(eventParam) : null;
	const [pageId, setPageId] = useState<string | null>(pageParam);
	const [fieldError, setFieldError] = useState<{
		key: string;
		text: string;
	} | null>(null);

	const goTab = useCallback(
		(id: WorkbenchTabId, extra?: Readonly<Record<string, string>>) =>
			setSearch(extra === undefined ? { tab: id } : { tab: id, ...extra }),
		[setSearch],
	);
	const openEvidenceFor = useCallback(
		(target: string) => setSearch({ tab: "state", sub: "evidence", target }),
		[setSearch],
	);
	usePaletteCommands(
		useCallback(
			() => [
				{ label: "记忆 · 人物与实体", run: () => goTab("wiki") },
				{ label: "记忆 · 局面与台账", run: () => goTab("state") },
				{
					label: "记忆 · 状态事证核对",
					run: () => goTab("state", { sub: "evidence" }),
				},
				{ label: "记忆 · 关系与秘密", run: () => goTab("graph") },
				{
					label: "记忆 · 关系演变时间线",
					run: () => goTab("graph", { sub: "history" }),
				},
				{
					label: "记忆 · 人物知情范围",
					run: () => goTab("graph", { sub: "knowledge" }),
				},
				{ label: "记忆 · 时间线与原著", run: () => goTab("line") },
				{
					label: "记忆 · 原著游标",
					run: () => goTab("line", { sub: "canon" }),
				},
				{ label: "记忆 · 偏好守则", run: () => goTab("rule") },
			],
			[goTab],
		),
	);

	const data = memory.data;
	const subtabsRef = useHorizontalScrollAffordance<HTMLDivElement>(
		`${data !== null}:${tab}:${canonBinding.data?.bound != null}`,
	);
	useEffect(
		() => onStoryMutated(storyId, memory.reload),
		[storyId, memory.reload],
	);

	useEffect(() => {
		if (data === null) return;
		if (pageId === null || !data.pages.some((page) => page.id === pageId)) {
			setPageId(data.pages[0]?.id ?? null);
		}
	}, [data, pageId]);
	useEffect(() => {
		if (pageParam === null) return;
		setPageId(pageParam);
	}, [pageParam]);
	const selectPage = useCallback(
		(id: string) => {
			setPageId(id);
			setSearch(
				(prev) => {
					const next = new URLSearchParams(prev);
					next.set("tab", "wiki");
					next.set("page", id);
					return next;
				},
				{ replace: true },
			);
		},
		[setSearch],
	);
	// 从上下文跳过来时，翻到这一条对应的行、百科页或原著事件。
	const focusReady = data !== null;
	useEffect(() => {
		if (!focusReady) return;
		const target = focus ?? (tab === "wiki" ? pageParam : null);
		if (target === null) return;
		document
			.querySelector(`[data-focus="${CSS.escape(target)}"]`)
			?.scrollIntoView({ block: "center" });
	}, [focus, pageParam, tab, focusReady]);

	/** 写一次修改；失败的原因显示在被改的那一处。 */
	const write: WriteMemoryFn = async (key, path, body, undo) => {
		try {
			await api.call("POST", sp(storyId, path), body);
		} catch (error) {
			setFieldError({ key, text: errorText(error) });
			memory.reload();
			return false;
		}
		setFieldError(null);
		memory.reload();
		const msg = formatMemoryWriteToast(body);
		toast(
			msg,
			undo === undefined
				? undefined
				: () => {
						api
							.call("POST", sp(storyId, undo.path), undo.body)
							.then(() => memory.reload())
							.catch((error: unknown) => toast(errorText(error)));
					},
		);
		return true;
	};

	const problem = (key: string) =>
		fieldError?.key === key ? (
			<div className="v4err">{fieldError.text}</div>
		) : null;

	const handleSaveVisualProfile = async (
		character: string,
		base: readonly string[],
		defaultOutfit: string,
	) => {
		const list = visualProfiles.data ?? [];
		const nextProfiles = list.map((record) =>
			record.character === character
				? { ...record.profile, base, defaultOutfit, locked: true }
				: record.profile,
		);
		await api.saveVisualProfiles(storyId, nextProfiles);
		visualProfiles.reload();
	};

	if (memory.error !== null) {
		return (
			<section data-view="memory">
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
			</section>
		);
	}
	if (data === null) return <p className="v4empty">正在读取记忆…</p>;
	const page = data.pages.find((item) => item.id === pageId) ?? null;
	const hasCanonBound = canonBinding.data?.bound != null;

	return (
		<section data-view="memory">
			<div className="vh">
				<div>
					<h1>记忆</h1>
					<p>
						世界与记忆工作台：静态底色、局面台账、关系秘密、时间线与偏好守则，支持就地编辑与锁定。
					</p>
				</div>
			</div>
			<div
				className="subtabs"
				role="tablist"
				aria-label="记忆分页"
				ref={subtabsRef}
			>
				{WORKBENCH_TABS.map((item) => (
					<button
						type="button"
						role="tab"
						key={item.id}
						aria-label={item.accessibleLabel}
						aria-selected={tab === item.id}
						onClick={() => setSearch({ tab: item.id })}
					>
						{item.label}
					</button>
				))}
			</div>

			{tab === "wiki" ? (
				<MemoryWikiPanel
					storyId={storyId}
					data={data}
					page={page}
					pageId={pageId}
					pageParam={pageParam}
					codex={codex.data}
					visualProfiles={visualProfiles.data}
					onSelectPage={selectPage}
					onReload={memory.reload}
					onReloadCodex={codex.reload}
					onSaveVisualProfile={handleSaveVisualProfile}
					onWrite={write}
					problem={problem}
				/>
			) : null}

			{tab === "graph" ? (
				<>
					<MemorySubSwitch
						label="关系与秘密视图"
						value={graphSub}
						options={[
							["overview", "图谱与秘密"],
							["history", "关系演变"],
							["knowledge", "人物知情范围"],
						]}
						onChange={(next) =>
							setSearch(
								next === "overview"
									? { tab: "graph" }
									: { tab: "graph", sub: next },
							)
						}
					/>
					{graphSub === "history" ? (
						<Suspense fallback={<p className="v4empty">正在加载关系演变…</p>}>
							<LazyRelationPanel
								storyId={storyId}
								data={relationHistory.data}
								error={relationHistory.error}
								loading={relationHistory.loading}
								onReload={relationHistory.reload}
								onSelect={(pair) =>
									setSearch({
										tab: "graph",
										sub: "history",
										from: pair.from,
										to: pair.to,
									})
								}
							/>
						</Suspense>
					) : graphSub === "knowledge" ? (
						<Suspense fallback={<p className="v4empty">正在加载知情范围…</p>}>
							<LazyKnowledgePanel
								storyId={storyId}
								data={knowledge.data}
								error={knowledge.error}
								loading={knowledge.loading}
								onReload={knowledge.reload}
								onSelect={(who) =>
									setSearch(
										who === null
											? { tab: "graph", sub: "knowledge" }
											: { tab: "graph", sub: "knowledge", who },
									)
								}
							/>
						</Suspense>
					) : (
						<div className="mem-col" style={{ gap: 22 }}>
							<MemoryRelationGraph
								storyId={storyId}
								data={data}
								codexProfiles={codex.data?.profiles}
								codexRelations={codex.data?.relations}
								onOpenPage={selectPage}
							/>
							<section aria-label="秘密与知情清单">
								<div className="mem-between mem-mb">
									<h3 style={{ margin: 0 }}>秘密与知情清单</h3>
									{codex.data?.worldCodexEnabled ? (
										<TLink
											className="btn ghost sm"
											to={`/stories/${encodeURIComponent(storyId)}/lore?codex=relations`}
										>
											在世界图谱管理关系 ›
										</TLink>
									) : null}
								</div>
								<MemorySecretTab
									storyId={storyId}
									data={data}
									fieldErrorKey={fieldError?.key ?? null}
									onWrite={write}
									problem={problem}
								/>
							</section>
						</div>
					)}
				</>
			) : null}

			{tab === "state" ? (
				<>
					<MemorySubSwitch
						label="局面视图"
						value={stateSub}
						options={[
							["table", "局面表格"],
							["evidence", "事证核对"],
						]}
						onChange={(next) =>
							setSearch(
								next === "evidence"
									? { tab: "state", sub: "evidence" }
									: { tab: "state" },
							)
						}
					/>
					{stateSub === "evidence" ? (
						<Suspense fallback={<p className="v4empty">正在加载事证面板…</p>}>
							<LazyEvidencePanel
								storyId={storyId}
								data={evidence.data}
								error={evidence.error}
								loading={evidence.loading}
								onReload={evidence.reload}
								onSelect={(target) =>
									setSearch({ tab: "state", sub: "evidence", target })
								}
							/>
						</Suspense>
					) : (
						<MemoryStateTab
							storyId={storyId}
							data={data}
							focus={focus}
							fieldErrorKey={fieldError?.key ?? null}
							onInspectEvidence={openEvidenceFor}
							onWrite={write}
							problem={problem}
						/>
					)}
				</>
			) : null}

			{tab === "line" ? (
				<>
					{hasCanonBound || explicitCanon ? (
						<MemorySubSwitch
							label="时间线与原著视图"
							value={lineSub}
							options={[
								["timeline", "时间线"],
								["canon", "原著游标"],
							]}
							onChange={(next) =>
								setSearch(
									next === "canon"
										? { tab: "line", sub: "canon" }
										: { tab: "line" },
								)
							}
						/>
					) : null}
					{lineSub === "canon" && (hasCanonBound || explicitCanon) ? (
						canon.error !== null ? (
							<div className="v4err">
								<span>{canon.error}</span>
								<button
									type="button"
									className="btn ghost sm"
									onClick={canon.reload}
								>
									重试
								</button>
							</div>
						) : canon.data === null ? (
							<p className="v4empty">正在读取原著…</p>
						) : canon.data.bound === null ? (
							<p className="v4empty">
								这个故事还没有绑定原著。去 <TLink to="/canon">原著书架</TLink>{" "}
								挑一本，或者从原著开头新建故事。
							</p>
						) : (
							<MemoryCanonBoard
								storyId={storyId}
								binding={canon.data.bound}
								focusEventId={focusEventId}
								onChanged={canon.reload}
							/>
						)
					) : (
						<>
							{hasCanonBound && canonBinding.data?.bound ? (
								<div
									className="card"
									data-testid="timeline-canon-coaxial"
									style={{
										display: "flex",
										alignItems: "center",
										justifyContent: "space-between",
										gap: 10,
										marginBottom: 12,
										padding: "10px 14px",
									}}
								>
									<span className="muted" style={{ fontSize: 13 }}>
										已绑定原著《{canonBinding.data.bound.bookTitle}》 ·
										时间线与原著进程同轴对照
									</span>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setSearch({ tab: "line", sub: "canon" })}
									>
										切换原著游标 ›
									</button>
								</div>
							) : null}
							<MemoryTimelineTab
								storyId={storyId}
								data={data}
								focus={focus}
								onWrite={write}
								problem={problem}
							/>
						</>
					)}
				</>
			) : null}

			{tab === "rule" ? (
				<MemoryRulesTab
					data={data}
					focus={focus}
					onWrite={write}
					problem={problem}
				/>
			) : null}
		</section>
	);
}
