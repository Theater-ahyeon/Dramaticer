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
	TABS,
	type Tab,
	type WriteMemoryFn,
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

function resolveMemoryTab(rawTab: string | null): {
	readonly tab: Tab;
	readonly impliedSub: string | null;
} {
	if (rawTab === "evidence") return { tab: "state", impliedSub: "evidence" };
	if (rawTab === "knowledge") return { tab: "secret", impliedSub: "knowledge" };
	if (rawTab === "relations") return { tab: "graph", impliedSub: "history" };
	if (rawTab !== null && TABS.some(([id]) => id === rawTab)) {
		return { tab: rawTab as Tab, impliedSub: null };
	}
	return { tab: "wiki", impliedSub: null };
}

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
	const { tab, impliedSub } = resolveMemoryTab(search.get("tab"));
	const rawSub = search.get("sub") ?? impliedSub;
	const stateSub: "table" | "evidence" =
		rawSub === "evidence" ? "evidence" : "table";
	const secretSub: "list" | "knowledge" =
		rawSub === "knowledge" ? "knowledge" : "list";
	const graphSub: "graph" | "history" =
		rawSub === "history" ? "history" : "graph";
	const evidenceTarget = search.get("target") ?? undefined;
	const knowledgeWho = search.get("who") ?? undefined;
	const relationFrom = search.get("from") ?? undefined;
	const relationTo = search.get("to") ?? undefined;
	// 原著分页只在需要时拉完整内容；其他分页只查绑定，决定要不要显示「原著」。
	const canonBinding = useLoad(() => api.getStoryCanon(storyId), [storyId]);
	const canon = useLoad(
		() =>
			tab === "canon" ? api.getStoryCanonPage(storyId) : Promise.resolve(null),
		[storyId, tab],
	);
	const codex = useLoad(
		() =>
			tab === "graph" && graphSub === "graph"
				? api.getCodex(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, tab, graphSub],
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
			tab === "secret" && secretSub === "knowledge"
				? api.getKnowledge(storyId, { who: knowledgeWho })
				: Promise.resolve(null),
		[storyId, tab, secretSub, knowledgeWho],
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
		(id: Tab, extra?: Readonly<Record<string, string>>) =>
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
				{ label: "记忆 · 故事记事", run: () => goTab("wiki") },
				{ label: "记忆 · 关系图谱", run: () => goTab("graph") },
				{
					label: "记忆 · 关系演变时间线",
					run: () => goTab("graph", { sub: "history" }),
				},
				{ label: "记忆 · 原著", run: () => goTab("canon") },
				{ label: "记忆 · 此刻局面", run: () => goTab("state") },
				{
					label: "记忆 · 状态事证核对",
					run: () => goTab("state", { sub: "evidence" }),
				},
				{ label: "记忆 · 秘密", run: () => goTab("secret") },
				{
					label: "记忆 · 人物知情范围",
					run: () => goTab("secret", { sub: "knowledge" }),
				},
				{ label: "记忆 · 时间线", run: () => goTab("line") },
				{ label: "记忆 · 偏好", run: () => goTab("rule") },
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

	return (
		<section data-view="memory">
			<div className="vh">
				<div>
					<h1>记忆</h1>
				</div>
			</div>
			<div
				className="subtabs"
				role="tablist"
				aria-label="记忆分页"
				ref={subtabsRef}
			>
				{TABS.filter(
					([id]) =>
						id !== "canon" ||
						canonBinding.data?.bound != null ||
						tab === "canon",
				).map(([id, label]) => (
					<button
						type="button"
						role="tab"
						key={id}
						aria-selected={tab === id}
						onClick={() => setSearch({ tab: id })}
					>
						{label}
					</button>
				))}
			</div>

			{tab === "canon" ? (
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
			) : null}

			{tab === "wiki" ? (
				<MemoryWikiPanel
					storyId={storyId}
					data={data}
					page={page}
					pageId={pageId}
					pageParam={pageParam}
					onSelectPage={selectPage}
					onReload={memory.reload}
					onWrite={write}
					problem={problem}
				/>
			) : null}

			{tab === "graph" ? (
				<>
					<MemorySubSwitch
						label="关系视图"
						value={graphSub}
						options={[
							["graph", "关系图谱"],
							["history", "演变时间线"],
						]}
						onChange={(next) =>
							setSearch(
								next === "history"
									? { tab: "graph", sub: "history" }
									: { tab: "graph" },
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
					) : (
						<MemoryRelationGraph
							storyId={storyId}
							data={data}
							codexProfiles={codex.data?.profiles}
							codexRelations={codex.data?.relations}
							onOpenPage={selectPage}
						/>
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

			{tab === "secret" ? (
				<>
					<MemorySubSwitch
						label="秘密视图"
						value={secretSub}
						options={[
							["list", "秘密清单"],
							["knowledge", "人物知情范围"],
						]}
						onChange={(next) =>
							setSearch(
								next === "knowledge"
									? { tab: "secret", sub: "knowledge" }
									: { tab: "secret" },
							)
						}
					/>
					{secretSub === "knowledge" ? (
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
											? { tab: "secret", sub: "knowledge" }
											: { tab: "secret", sub: "knowledge", who },
									)
								}
							/>
						</Suspense>
					) : (
						<MemorySecretTab
							storyId={storyId}
							data={data}
							fieldErrorKey={fieldError?.key ?? null}
							onWrite={write}
							problem={problem}
						/>
					)}
				</>
			) : null}

			{tab === "line" ? (
				<MemoryTimelineTab
					storyId={storyId}
					data={data}
					focus={focus}
					onWrite={write}
					problem={problem}
				/>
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
