import type { RerollReason } from "@dramaticer/core";
import type { SandboxDomainGroup } from "@dramaticer/core/sandbox";
import type { TtsAttributedParagraph } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api, isCasConflictApiError } from "../api";
import { FloorFrame } from "../components/chat/FloorFrame";
import { FloorSwipeControl } from "../components/chat/FloorSwipeControl";
import { FloorImageList } from "./FloorImages";
import { Prose, type ProseTtsProps } from "./FloorProse";
import { Opening } from "./Opening";
import {
	type NodeCorrectMode,
	type ProseSelectionTarget,
	SelectionRewritePopover,
	extractProseSelection,
	resolveUniqueSelectionRange,
} from "./SelectionRewritePopover";
import { collectSiblingIds } from "./branch-tree";
import { MODE_STAGES, WHY, reachedStage } from "./play-session-types";
import { isDialogueLine } from "./prose";
import type { TtsPlaybackController, TtsPlaybackState } from "./tts-player";
import { TLink, errorText, sp, useToast } from "./ui";
import type { PlaySession } from "./usePlaySession";

export function PlayFloorList({
	storyId,
	session,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
}) {
	const toast = useToast();
	const [sandboxDismissed, setSandboxDismissed] = useState(false);
	const [fix, setFix] = useState<{
		readonly nodeId: string;
		readonly quote: string;
		readonly mode: NodeCorrectMode;
		readonly range?: { readonly start: number; readonly end: number };
		readonly persistWill: boolean;
	} | null>(null);
	const [selectionPop, setSelectionPop] = useState<ProseSelectionTarget | null>(
		null,
	);
	const [fixText, setFixText] = useState("");
	const [fixBusy, setFixBusy] = useState(false);
	const [undoFor, setUndoFor] = useState<string | null>(null);
	const [revealedHidden, setRevealedHidden] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [moreActsNodeId, setMoreActsNodeId] = useState<string | null>(null);
	const [selectedSandboxPerms, setSelectedSandboxPerms] = useState<
		Readonly<Record<string, Partial<Record<SandboxDomainGroup, boolean>>>>
	>({});
	const [applyingSandboxPerms, setApplyingSandboxPerms] = useState(false);
	const [ttsPlayback, setTtsPlayback] = useState<TtsPlaybackState | null>(null);
	const [ttsAttributions, setTtsAttributions] = useState<
		ReadonlyMap<string, ReadonlyMap<number, TtsAttributedParagraph>>
	>(() => new Map());
	const ttsControllerRef = useRef<TtsPlaybackController | null>(null);
	const ttsSettingsRef = useRef(session.ttsSettings);
	ttsSettingsRef.current = session.ttsSettings;
	const ttsFetchedRef = useRef<Set<string>>(new Set());

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部沙箱与朗读状态
	useEffect(() => {
		setSandboxDismissed(false);
		setFix(null);
		setSelectionPop(null);
		setUndoFor(null);
		setRevealedHidden(new Set());
		setMoreActsNodeId(null);
		setSelectedSandboxPerms({});
		ttsControllerRef.current?.stop();
		setTtsPlayback(null);
		setTtsAttributions(new Map());
		ttsFetchedRef.current.clear();
	}, [storyId]);

	useEffect(() => {
		if (!session.ttsActive) {
			ttsControllerRef.current?.stop();
			ttsControllerRef.current = null;
			setTtsPlayback(null);
			return;
		}
		let cancelled = false;
		void import("./tts-player").then(({ createTtsPlaybackController }) => {
			if (cancelled) return;
			ttsControllerRef.current = createTtsPlaybackController({
				storyId,
				getSettings: () => ttsSettingsRef.current,
				onStateChange: setTtsPlayback,
				onError: (msg) => toast(msg),
			});
		});
		return () => {
			cancelled = true;
			ttsControllerRef.current?.stop();
			ttsControllerRef.current = null;
		};
	}, [session.ttsActive, storyId, toast]);

	useEffect(() => {
		if (!session.ttsActive) return;
		const assistantNodes = session.nodes.filter(
			(item) =>
				item.role === "assistant" && !ttsFetchedRef.current.has(item.id),
		);
		if (assistantNodes.length === 0) return;
		let active = true;
		for (const node of assistantNodes) {
			ttsFetchedRef.current.add(node.id);
			void api
				.attributeStoryTts(storyId, { nodeId: node.id })
				.then((result) => {
					if (!active) return;
					const byPara = new Map<number, TtsAttributedParagraph>();
					for (const p of result.paragraphs) {
						byPara.set(p.paragraphIndex, p);
					}
					setTtsAttributions((prev) => {
						const next = new Map(prev);
						next.set(node.id, byPara);
						return next;
					});
				})
				.catch(() => {
					ttsFetchedRef.current.delete(node.id);
				});
		}
		return () => {
			active = false;
		};
	}, [session.ttsActive, session.nodes, storyId]);

	useEffect(() => {
		if (selectionPop === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") setSelectionPop(null);
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(".sel-rewrite-pop") !== null
			) {
				return;
			}
			setSelectionPop(null);
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [selectionPop]);

	const startFix = (
		nodeId: string,
		override?: {
			readonly quote?: string;
			readonly mode?: NodeCorrectMode;
			readonly range?: { readonly start: number; readonly end: number };
		},
	) => {
		const nodeRaw = session.nodes.find((item) => item.id === nodeId)?.raw ?? "";
		let selected = override?.quote ?? "";
		let range = override?.range;
		if (override === undefined) {
			const proseEl = document.querySelector(
				`#floor-${CSS.escape(nodeId)} .prose`,
			);
			if (proseEl instanceof HTMLElement) {
				const extracted = extractProseSelection(
					proseEl,
					nodeRaw,
					window.getSelection(),
				);
				if (extracted !== null && !("error" in extracted)) {
					selected = extracted.quote;
					range = extracted.range;
				}
			}
		} else if (range === undefined && selected.trim() !== "") {
			range = resolveUniqueSelectionRange(nodeRaw, selected);
		}
		setSelectionPop(null);
		setFix({
			nodeId,
			quote: selected,
			mode: override?.mode ?? "replace",
			...(range === undefined ? {} : { range }),
			persistWill: false,
		});
		setFixText("");
	};

	const inspectProseSelection = (
		nodeId: string,
		raw: string,
		proseEl: HTMLElement,
	) => {
		if (session.busy) return;
		const extracted = extractProseSelection(
			proseEl,
			raw,
			window.getSelection(),
		);
		if (extracted === null) {
			setSelectionPop(null);
			return;
		}
		if ("error" in extracted) {
			setSelectionPop(null);
			toast(extracted.error);
			return;
		}
		setSelectionPop({
			nodeId,
			...extracted,
		});
	};

	const submitFix = async () => {
		if (fix === null) return;
		setFixBusy(true);
		try {
			await api.correctNode(fix.nodeId, {
				quote: fix.quote.trim(),
				instruction:
					fixText.trim() ||
					(fix.mode === "truncate_continue" ? "从此处继续重写后续发展" : ""),
				mode: fix.mode,
				...(fix.range === undefined ? {} : { range: fix.range }),
				...(fix.persistWill ? { persistWill: true } : {}),
				...session.casGuard(),
			});
			setFix(null);
			toast(fix.mode === "truncate_continue" ? "已从选段续写" : "已改写");
			session.refresh();
		} catch (error) {
			if (isCasConflictApiError(error)) {
				setFix(null);
				toast("分支版本已变化，已自动刷新最新分支");
				session.refresh();
				return;
			}
			toast(errorText(error));
		} finally {
			setFixBusy(false);
		}
	};

	const undo = async (nodeId: string, rewrite: boolean) => {
		setUndoFor(null);
		try {
			await api.call("POST", sp(storyId, "/director/undo"), { nodeId });
			if (rewrite && nodeId === session.lastAssistant?.id) {
				session.reroll("avoid-line", "别推这条线");
			} else {
				toast("已撤回");
				session.refresh();
			}
		} catch (error) {
			toast(errorText(error));
		}
	};

	const {
		path,
		nodes,
		metaById,
		lastId,
		parsed,
		sandbox,
		rendered,
		imageWorkflows,
		statusOn,
		tree,
		streaming,
		setStreaming,
		busy,
		dockTick,
		openNotes,
		organizing,
		imageHint,
		lastRef,
		whyOpen,
		setWhyOpen,
		unallowedBlocked,
		allowingDomain,
	} = session;

	const stageNames = streaming === null ? [] : MODE_STAGES[streaming.mode];
	const stageReached =
		streaming === null
			? -1
			: reachedStage(
					streaming.mode,
					streaming.stages,
					streaming.text !== "" || streaming.blocks !== null,
				);

	const reroll = (reason: RerollReason | null, label: string) => {
		session.reroll(reason, label);
	};

	return (
		<>
			<div id="script">
				{path.data?.hasMore ? (
					<button
						type="button"
						className="btn ghost sm older"
						onClick={session.loadOlder}
					>
						更早的楼层
					</button>
				) : null}
				{nodes.length === 0 && path.data !== null ? (
					<p className="v4empty" style={{ padding: "24px 28px" }}>
						暂无内容
					</p>
				) : null}
				{nodes.map((node) => {
					const meta = metaById.get(node.id);
					const candidateCount = node.candidateCount ?? 1;
					const candidateIndex = node.candidateIndex ?? 1;
					const siblingIds = collectSiblingIds(tree.data, node.parentId);
					if (node.role === "user") {
						const isDirectorCue = node.turnKind === "director_cue";
						const oocText = node.oocDirective?.trim() ?? "";
						return (
							<div
								className={isDirectorCue ? "said director-cue" : "said"}
								id={`floor-${node.id}`}
								key={node.id}
							>
								{isDirectorCue ? (
									<details className="director-cue-badge">
										<summary>
											<span className="pill gold">导演提示</span>
										</summary>
										<p>{oocText !== "" ? oocText : node.raw}</p>
									</details>
								) : (
									<>
										<span className="label">你</span>
										<p>{node.raw}</p>
										{oocText !== "" ? (
											<details className="ooc-note-pill">
												<summary className="pill">附带批注</summary>
												<p>{oocText}</p>
											</details>
										) : null}
									</>
								)}
								{candidateCount > 1 ? (
									<div
										className="flr-acts"
										data-candidates=""
										aria-label="这一句的候选"
									>
										<FloorSwipeControl
											nodeId={node.id}
											storyId={storyId}
											candidateCount={candidateCount}
											candidateIndex={candidateIndex}
											siblingIds={siblingIds}
											busy={busy}
											onSelectCandidate={session.switchBranch}
											onCreateCandidate={session.createSwipeCandidate}
											onEditCandidate={session.editNodeCandidate}
										/>
									</div>
								) : null}
							</div>
						);
					}
					if (node.role !== "assistant") return null;
					const frame = rendered.get(node.id);
					return (
						<div key={node.id}>
							{meta?.slate ? (
								<div className="slate">
									<i />
									<span>第 {meta.slate.scene} 场</span>
									{meta.slate.change ? <span>{meta.slate.change}</span> : null}
									<span className="who">
										在场：{meta.slate.present.join("、") || "—"}
									</span>
								</div>
							) : null}
							<article
								className="flr"
								id={`floor-${node.id}`}
								ref={node.id === lastId ? lastRef : undefined}
							>
								<div
									className="prose"
									onMouseUp={(event) =>
										inspectProseSelection(
											node.id,
											node.raw,
											event.currentTarget,
										)
									}
									onKeyUp={(event) =>
										inspectProseSelection(
											node.id,
											node.raw,
											event.currentTarget,
										)
									}
								>
									{frame === undefined ? (
										<>
											<Prose
												items={parsed.get(node.id) ?? []}
												nodeId={node.id}
												hideStatus={!statusOn}
												images={node.images}
												workflows={imageWorkflows.data?.workflows ?? []}
												onImagesChanged={session.reloadPath}
												tts={
													session.ttsActive
														? ({
																activeParagraph:
																	ttsPlayback?.nodeId === node.id
																		? ttsPlayback.paragraphIndex
																		: null,
																status:
																	ttsPlayback?.nodeId === node.id
																		? ttsPlayback.status
																		: null,
																speakers: ttsAttributions.get(node.id),
																onToggleParagraph: (
																	paragraphIndex,
																	text,
																	speaker,
																) =>
																	ttsControllerRef.current?.toggleParagraph(
																		node.id,
																		paragraphIndex,
																		text,
																		speaker,
																	),
															} satisfies ProseTtsProps)
														: undefined
												}
											/>
											{meta?.no === 1 &&
											(parsed.get(node.id) ?? []).length === 0 ? (
												<p className="flr-empty">
													这一楼没有可显示的正文：开场白是空白或只含卡片脚本。直接输入行动就能开始。
												</p>
											) : null}
										</>
									) : frame.isHidden && !revealedHidden.has(node.id) ? (
										<div className="flr-hidden">
											<span>该楼层已被卡片脚本设为隐藏（原文未修改）</span>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() =>
													setRevealedHidden((previous) => {
														const next = new Set(previous);
														next.add(node.id);
														return next;
													})
												}
											>
												显示原文
											</button>
										</div>
									) : (
										<>
											{frame.isHidden ? (
												<div className="flr-hidden">
													<span>当前为隐藏楼层的展开视图</span>
													<button
														type="button"
														className="btn ghost sm"
														onClick={() =>
															setRevealedHidden((previous) => {
																const next = new Set(previous);
																next.delete(node.id);
																return next;
															})
														}
													>
														收起
													</button>
												</div>
											) : null}
											<FloorFrame
												storyId={storyId}
												render={frame}
												allowedDomainGroups={sandbox.data?.allowedDomainGroups}
												allowedDomains={sandbox.data?.allowedDomains ?? []}
												grantedCapabilities={
													sandbox.data?.grantedCapabilities ?? []
												}
												headNodeId={session.headNodeId}
												headRevision={session.headRevision ?? undefined}
												onSendMessage={(message) => session.send(message, null)}
												onFillInput={session.setText}
												onFloorsMutated={session.refresh}
												onRejected={(rejection) => {
													if (rejection.kind === "network") {
														try {
															const targetUrl = new URL(rejection.target);
															const host = (
																targetUrl.port
																	? targetUrl.host
																	: targetUrl.hostname
															).toLowerCase();
															if (host !== "") {
																session.addBlockedDomain(host);
															}
														} catch {
															// 忽略非 URL 目标。
														}
													}
													api
														.recordSandboxRejection(storyId, {
															nodeId: rejection.nodeId,
															renderer: rejection.renderer,
															kind: rejection.kind,
															target: rejection.target,
															reason: rejection.reason,
														})
														.catch(() => {});
												}}
											/>
											<FloorImageList
												images={node.images}
												workflows={imageWorkflows.data?.workflows ?? []}
												onChanged={session.reloadPath}
											/>
										</>
									)}
								</div>
								<aside
									className={openNotes.has(node.id) ? "notes open" : "notes"}
								>
									<span className="fno">第 {meta?.no ?? "?"} 楼</span>
									{(meta?.notes ?? []).length > 0 ? (
										<button
											type="button"
											className="nmark"
											aria-expanded={openNotes.has(node.id)}
											onClick={() => session.toggleNotes(node.id)}
										>
											批注 {meta?.notes.length}
										</button>
									) : null}
									{(meta?.notes ?? []).map((note, index) => (
										<div
											// biome-ignore lint/suspicious/noArrayIndexKey: 批注没有稳定的 id
											key={index}
											className={note.tone === "gold" ? "note gold" : "note"}
										>
											<b>{note.title}</b>
											{note.text}
											{note.undoLineId === undefined ? null : (
												<>
													<br />
													{undoFor === node.id ? (
														<span className="undo-choice">
															<button
																type="button"
																onClick={() => void undo(node.id, false)}
															>
																仅撤回
															</button>
															{node.id === lastId ? (
																<button
																	type="button"
																	onClick={() => void undo(node.id, true)}
																>
																	撤回并重写
																</button>
															) : null}
														</span>
													) : (
														<button
															type="button"
															onClick={() => setUndoFor(node.id)}
														>
															撤回
														</button>
													)}
												</>
											)}
											{note.hintAction === undefined ? null : (
												<>
													<br />
													<span className="undo-choice">
														<button
															type="button"
															disabled={busy}
															onClick={() => startFix(node.id)}
														>
															一键改这句
														</button>
														{node.id === lastId ? (
															<button
																type="button"
																disabled={busy}
																onClick={() =>
																	reroll(
																		note.hintAction?.kind === "suspectedOoc"
																			? "off-character"
																			: "ignored-instruction",
																		note.hintAction?.reason ?? "修改本楼问题",
																	)
																}
															>
																按此原因重写
															</button>
														) : null}
													</span>
												</>
											)}
										</div>
									))}
								</aside>
							</article>
							<div
								className="flr-acts"
								data-node-id={node.id}
								data-candidates={candidateCount > 1 ? "" : undefined}
								aria-label={`第 ${meta?.no ?? "?"} 楼的操作`}
							>
								<FloorSwipeControl
									nodeId={node.id}
									storyId={storyId}
									candidateCount={candidateCount}
									candidateIndex={candidateIndex}
									siblingIds={siblingIds}
									busy={busy}
									onSelectCandidate={session.switchBranch}
									onCreateCandidate={session.createSwipeCandidate}
									onEditCandidate={session.editNodeCandidate}
								/>
								{node.id === lastId ? (
									<button
										type="button"
										disabled={busy}
										aria-expanded={whyOpen}
										onClick={() => setWhyOpen((value) => !value)}
									>
										重写
									</button>
								) : null}
								<button
									type="button"
									disabled={busy}
									onClick={() => startFix(node.id)}
								>
									改这句
								</button>
								{node.id === lastId ? null : (
									<button
										type="button"
										disabled={busy}
										onClick={() => void session.branchHere(node.id, meta?.no)}
									>
										从这里分支
									</button>
								)}
								<span
									className={
										moreActsNodeId === node.id
											? "flr-acts-extra open"
											: "flr-acts-extra"
									}
								>
									{session.visualStageEnabled ? (
										<button
											type="button"
											disabled={busy || organizing.has(node.id)}
											onClick={() => {
												setMoreActsNodeId(null);
												session.organizeImages(node.id);
											}}
										>
											{organizing.has(node.id) ? "整理中…" : "画这一幕"}
										</button>
									) : null}
									<button
										type="button"
										disabled={busy}
										onClick={() => {
											setMoreActsNodeId(null);
											session.openContextFull(node.id);
										}}
									>
										上下文
									</button>
								</span>
								<button
									type="button"
									className="flr-more-btn"
									aria-label="更多楼层操作"
									aria-expanded={moreActsNodeId === node.id}
									onClick={() =>
										setMoreActsNodeId((current) =>
											current === node.id ? null : node.id,
										)
									}
								>
									⋯
								</button>
							</div>
							{imageHint?.nodeId === node.id ? (
								<output className="image-hint">
									{imageHint.text}{" "}
									<TLink
										to={`/stories/${encodeURIComponent(storyId)}/prefs?tab=feat`}
									>
										去故事设置
									</TLink>
								</output>
							) : null}
							{node.id === lastId && whyOpen ? (
								<div className="why">
									<span>重写原因（可选）</span>
									<button
										type="button"
										className="chip"
										onClick={() => reroll(null, "")}
									>
										直接重写
									</button>
									{WHY.map((item) => (
										<button
											type="button"
											className="chip"
											key={item.reason}
											onClick={() => reroll(item.reason, item.label)}
										>
											{item.label}
										</button>
									))}
								</div>
							) : null}
							{fix?.nodeId === node.id ? (
								<form
									className="fixbox"
									aria-label={
										fix.mode === "truncate_continue"
											? "从此处截断续写"
											: "改这句"
									}
									onSubmit={(event) => {
										event.preventDefault();
										void submitFix();
									}}
								>
									<label>
										<span>
											{fix.mode === "truncate_continue"
												? "截断锚点（将保留此处之前并从头续写之后）"
												: "要改的原文"}
										</span>
										<textarea
											rows={2}
											value={fix.quote}
											placeholder="原句"
											onChange={(event) => {
												const nextQuote = event.target.value;
												const nextRange = resolveUniqueSelectionRange(
													node.raw,
													nextQuote,
												);
												const { range: _prevRange, ...rest } = fix;
												setFix({
													...rest,
													quote: nextQuote,
													...(nextRange === undefined
														? {}
														: { range: nextRange }),
												});
											}}
										/>
									</label>
									<label>
										<span>
											{fix.mode === "truncate_continue"
												? "续写要求（可选）"
												: "改成什么样"}
										</span>
										<textarea
											rows={2}
											value={fixText}
											placeholder={
												fix.mode === "truncate_continue"
													? "从此处往后怎么展开（留空则按当前剧情自然续写）"
													: "改成…"
											}
											onChange={(event) => setFixText(event.target.value)}
										/>
									</label>
									<label
										style={{
											display: "flex",
											alignItems: "center",
											gap: 6,
											fontSize: "0.85rem",
										}}
									>
										<input
											type="checkbox"
											checked={fix.persistWill}
											onChange={(event) =>
												setFix({
													...fix,
													persistWill: event.target.checked,
												})
											}
										/>
										<span>将这次改写要求设为持久约束（Writer Will）</span>
									</label>
									<div className="fixbox-acts">
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => setFix(null)}
											disabled={fixBusy}
										>
											取消
										</button>
										<button
											type="submit"
											className="btn gold sm"
											disabled={
												fixBusy ||
												fix.quote.trim() === "" ||
												(fix.mode === "replace" && fixText.trim() === "")
											}
										>
											{fixBusy
												? "改写中…"
												: fix.mode === "truncate_continue"
													? "截断并续写"
													: "只改这一段"}
										</button>
									</div>
								</form>
							) : null}
						</div>
					);
				})}
				{selectionPop !== null && !busy ? (
					<SelectionRewritePopover
						selection={selectionPop}
						disabled={busy}
						onChoose={(mode) => {
							startFix(selectionPop.nodeId, {
								quote: selectionPop.quote,
								mode,
								...(selectionPop.range === undefined
									? {}
									: { range: selectionPop.range }),
							});
						}}
						onDismiss={() => setSelectionPop(null)}
					/>
				) : null}
				{streaming === null ? (
					<Opening
						storyId={storyId}
						tick={dockTick}
						busy={busy}
						onChanged={session.refresh}
					/>
				) : null}
				{streaming === null ? null : (
					<>
						{streaming.pushLabel === null ? null : (
							<div className="pushmark">▸ {streaming.pushLabel}</div>
						)}
						{streaming.said === null ? null : (
							<div className="said">
								<span className="label">你</span>
								<p>{streaming.said}</p>
							</div>
						)}
						<article className="flr" ref={lastRef}>
							<div className="prose">
								{stageNames.length > 0 ? (
									<div className="stages">
										{stageNames.map((name, index) => (
											<span
												key={name}
												className={index <= stageReached ? "on" : undefined}
											>
												{name}
											</span>
										))}
									</div>
								) : null}
								{streaming.checks.length > 0 ? (
									<div className="checks">
										{streaming.checks.map((check) => (
											<span key={check}>{check}</span>
										))}
									</div>
								) : null}
								{streaming.blocks !== null ? (
									<Prose
										items={streaming.blocks}
										nodeId={null}
										hideStatus={!statusOn}
									/>
								) : (
									streaming.text
										.split(/\n+/)
										.filter((line) => line.trim() !== "")
										.map((line, index, all) => (
											<p
												// biome-ignore lint/suspicious/noArrayIndexKey: 流式段落
												key={index}
												className={
													[
														isDialogueLine(line) ? "dlg" : "",
														index === all.length - 1 ? "caret" : "",
													]
														.join(" ")
														.trim() || undefined
												}
											>
												{line}
											</p>
										))
								)}
								{streaming.error === null ? null : (
									<div className="v4err">
										{streaming.error}{" "}
										<button
											type="button"
											className="btn sm"
											onClick={() => setStreaming(null)}
										>
											知道了
										</button>
									</div>
								)}
							</div>
							<aside className="notes">
								<span className="fno">正在写</span>
							</aside>
						</article>
					</>
				)}
			</div>
			{unallowedBlocked.length > 0 && !sandboxDismissed ? (
				<output className="sandbox-notice">
					<div className="sandbox-notice-head">
						<strong>
							{unallowedBlocked.length === 1
								? `卡片请求加载外部域名（${unallowedBlocked[0]}），已按安全沙箱拦截`
								: `卡片请求了 ${unallowedBlocked.length} 个外部域名，已按安全沙箱拦截`}
						</strong>
						<span>请按分组逐项勾选确认需要放行的权限（默认全部拦截）：</span>
					</div>
					<div className="sandbox-notice-checklist">
						{(
							[
								[
									"media",
									"图床与静态媒体",
									"仅允许图片、音视频与字体，禁止脚本与联网请求",
								],
								[
									"cdn",
									"公开前端 CDN",
									"仅允许 HTTPS 加载脚本与样式，禁止请求该域名接口",
								],
								[
									"api",
									"自定义 API",
									"允许卡片通过 fetch/XHR/WebSocket 通信（禁止内网 IP）",
								],
							] as const
						).map(([group, title, desc]) => (
							<div key={group} className="sandbox-notice-group">
								<div className="sandbox-notice-group-meta">
									<strong>{title}</strong>
									<span className="muted">{desc}</span>
								</div>
								<div className="sandbox-notice-domains">
									{unallowedBlocked.map((domain) => {
										const checked =
											selectedSandboxPerms[domain]?.[group] === true;
										return (
											<label
												key={`${group}:${domain}`}
												className="sandbox-notice-check"
											>
												<input
													type="checkbox"
													checked={checked}
													disabled={
														applyingSandboxPerms || allowingDomain !== null
													}
													onChange={(event) => {
														const nextChecked = event.target.checked;
														setSelectedSandboxPerms((prev) => ({
															...prev,
															[domain]: {
																...(prev[domain] ?? {}),
																[group]: nextChecked,
															},
														}));
													}}
												/>
												<span>{domain}</span>
											</label>
										);
									})}
								</div>
							</div>
						))}
					</div>
					<div className="sandbox-notice-actions">
						<button
							type="button"
							className="btn sm gold"
							disabled={
								applyingSandboxPerms ||
								allowingDomain !== null ||
								!unallowedBlocked.some((domain) => {
									const groups = selectedSandboxPerms[domain];
									return (
										groups !== undefined &&
										(groups.media === true ||
											groups.cdn === true ||
											groups.api === true)
									);
								})
							}
							onClick={() => {
								const tasks: { domain: string; group: SandboxDomainGroup }[] =
									[];
								for (const domain of unallowedBlocked) {
									const groups = selectedSandboxPerms[domain];
									if (groups === undefined) continue;
									for (const group of ["media", "cdn", "api"] as const) {
										if (groups[group] === true) {
											tasks.push({ domain, group });
										}
									}
								}
								if (tasks.length === 0) return;
								setApplyingSandboxPerms(true);
								void (async () => {
									try {
										for (const item of tasks) {
											await session.allowBlockedDomain(item.domain, item.group);
										}
										setSelectedSandboxPerms({});
									} finally {
										setApplyingSandboxPerms(false);
									}
								})();
							}}
						>
							{applyingSandboxPerms || allowingDomain !== null
								? "放行中…"
								: "确认放行所选权限"}
						</button>
						<TLink
							className="btn ghost sm"
							to={`/stories/${encodeURIComponent(storyId)}/lore`}
						>
							管理设定
						</TLink>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setSandboxDismissed(true)}
						>
							忽略
						</button>
					</div>
				</output>
			) : null}
		</>
	);
}
