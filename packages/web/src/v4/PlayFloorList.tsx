import type { RerollReason } from "@dramaticer/core";
import type { SandboxDomainGroup } from "@dramaticer/core/sandbox";
import type { TtsAttributedParagraph } from "@dramaticer/protocol";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { api, isCasConflictApiError } from "../api";
import { FloorSwipeControl } from "../components/chat/FloorSwipeControl";
import {
	CardFrontendBanner,
	partitionPublicAssetSuggestions,
} from "../sandbox/CardFrontendBanner";
import { FloorImageList } from "./FloorImages";
import {
	Prose,
	type ProseTtsProps,
	stripUnclosedStreamingMeta,
} from "./FloorProse";
import { Opening } from "./Opening";

const FloorFrame = lazy(() =>
	import("../components/chat/FloorFrame").then((m) => ({
		default: m.FloorFrame,
	})),
);
import {
	type NodeCorrectMode,
	type ProseSelectionTarget,
	SelectionRewritePopover,
	extractProseSelection,
	resolveUniqueSelectionRange,
} from "./SelectionRewritePopover";
import { collectSiblingIds } from "./branch-tree";
import {
	formatFriendlyModelError,
	shouldRenderOptimisticSaid,
} from "./model-errors";
import { extractCleanProse } from "./play-bookmarks";
import { MODE_STAGES, WHY, reachedStage } from "./play-session-types";
import { isDialogueLine } from "./prose";
import type { TtsPlaybackController, TtsPlaybackState } from "./tts-player";
import { TLink, errorText, sp, useToast } from "./ui";
import type { PlaySession } from "./usePlaySession";

export function PlayFloorList({
	storyId,
	session,
	onOpenSessionZero,
	onSkipSessionZero,
	showSessionZeroSkip = false,
	onOpenBookmarks,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
	readonly onOpenSessionZero?: () => void;
	readonly onSkipSessionZero?: () => void;
	readonly showSessionZeroSkip?: boolean;
	readonly onOpenBookmarks?: () => void;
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
	const [touchedNodeId, setTouchedNodeId] = useState<string | null>(null);
	const [elapsedSec, setElapsedSec] = useState(0);
	const blockedKey = session.unallowedBlocked.join(",");
	// 新增未放行域名时自动重新展示拦截提示条，避免「忽略」后永久静默。
	useEffect(() => {
		if (blockedKey !== "") setSandboxDismissed(false);
	}, [blockedKey]);
	const capturedSelRef = useRef<{
		readonly nodeId: string;
		readonly quote: string;
		readonly range?: { readonly start: number; readonly end: number };
	} | null>(null);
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
		setTouchedNodeId(null);
		setSelectedSandboxPerms({});
		ttsControllerRef.current?.stop();
		setTtsPlayback(null);
		setTtsAttributions(new Map());
		ttsFetchedRef.current.clear();
	}, [storyId]);

	useEffect(() => {
		const startedAt = session.streaming?.startedAt;
		if (
			session.streaming === null ||
			session.streaming.error !== null ||
			startedAt === undefined
		) {
			setElapsedSec(0);
			return;
		}
		const tick = () =>
			setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		tick();
		const id = window.setInterval(tick, 1000);
		return () => window.clearInterval(id);
	}, [
		session.streaming?.startedAt,
		session.streaming?.error,
		session.streaming,
	]);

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
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setSelectionPop(null);
			}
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
		const onScrollOrResize = () => setSelectionPop(null);
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("scroll", onScrollOrResize, {
			passive: true,
			capture: true,
		});
		window.addEventListener("resize", onScrollOrResize, { passive: true });
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("scroll", onScrollOrResize, true);
			window.removeEventListener("resize", onScrollOrResize);
		};
	}, [selectionPop]);

	useEffect(() => {
		if (moreActsNodeId === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setMoreActsNodeId(null);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(".flr-acts, .said-acts") !== null
			) {
				return;
			}
			setMoreActsNodeId(null);
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [moreActsNodeId]);

	useEffect(() => {
		if (fix === null && !session.whyOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			if (fix !== null && !fixBusy) {
				setFix(null);
			} else if (session.whyOpen) {
				session.setWhyOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [fix, fixBusy, session.whyOpen, session.setWhyOpen]);

	useEffect(() => {
		if (touchedNodeId === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(`[data-touched="true"]`) !== null
			) {
				return;
			}
			setTouchedNodeId(null);
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [touchedNodeId]);

	const copyFloorText = async (raw: string) => {
		try {
			await navigator.clipboard.writeText(raw);
			toast("已复制本楼正文");
		} catch {
			toast("浏览器不允许自动复制，请手动选中文本复制");
		}
	};

	const captureSelectionBeforeClick = (nodeId: string, nodeRaw: string) => {
		const proseEl = document.querySelector(
			`#floor-${CSS.escape(nodeId)} .prose`,
		);
		if (!(proseEl instanceof HTMLElement)) {
			capturedSelRef.current = null;
			return;
		}
		const extracted = extractProseSelection(
			proseEl,
			nodeRaw,
			window.getSelection(),
		);
		if (extracted !== null && !("error" in extracted)) {
			capturedSelRef.current = {
				nodeId,
				quote: extracted.quote,
				...(extracted.range === undefined ? {} : { range: extracted.range }),
			};
		} else {
			capturedSelRef.current = null;
		}
	};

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
			if (capturedSelRef.current?.nodeId === nodeId) {
				selected = capturedSelRef.current.quote;
				range = capturedSelRef.current.range;
				capturedSelRef.current = null;
			} else {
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
		if (extracted === null || "error" in extracted) {
			// 被动框选用于复制时，不弹出报错打扰玩家。
			setSelectionPop(null);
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

	// 键盘 ← / → 在末楼多候选间切换；忽略输入框与弹层开启态。
	useEffect(() => {
		if (busy || lastId === null) return;
		const siblingIds = collectSiblingIds(tree.data, lastId);
		if (siblingIds.length <= 1) return;
		const onKey = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey ||
				(event.key !== "ArrowLeft" && event.key !== "ArrowRight")
			) {
				return;
			}
			const active = document.activeElement;
			if (
				active instanceof HTMLElement &&
				(active.tagName === "INPUT" ||
					active.tagName === "TEXTAREA" ||
					active.tagName === "SELECT" ||
					active.isContentEditable)
			) {
				return;
			}
			if (
				document.querySelector(
					'.scrim, [role="dialog"], [role="menu"], dialog[open], .dockwrap.open',
				) !== null
			) {
				return;
			}
			const idx = siblingIds.indexOf(lastId);
			if (idx < 0) return;
			const nextIdx = event.key === "ArrowLeft" ? idx - 1 : idx + 1;
			const targetId = siblingIds[nextIdx];
			if (targetId === undefined) return;
			event.preventDefault();
			void session.switchBranch(targetId);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [busy, lastId, tree.data, session.switchBranch]);

	// 移动端触屏拖动手柄选词会触发 selectionchange 而非 mouseup，防抖同步划词浮条。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 nodes 查找当前选中所属楼层
	useEffect(() => {
		let timer: number | undefined;
		const onSelectionChange = () => {
			if (timer !== undefined) window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				const sel = window.getSelection();
				if (sel === null || sel.isCollapsed) return;
				const anchor = sel.anchorNode;
				const el =
					anchor instanceof HTMLElement
						? anchor
						: (anchor?.parentElement ?? null);
				const proseEl = el?.closest<HTMLElement>(".prose[data-node-id]");
				if (proseEl === null || proseEl === undefined) return;
				const targetNodeId = proseEl.dataset.nodeId;
				if (!targetNodeId) return;
				const matched = nodes.find((item) => item.id === targetNodeId);
				if (matched === undefined) return;
				inspectProseSelection(matched.id, matched.raw, proseEl);
			}, 140);
		};
		document.addEventListener("selectionchange", onSelectionChange);
		return () => {
			document.removeEventListener("selectionchange", onSelectionChange);
			if (timer !== undefined) window.clearTimeout(timer);
		};
	}, [nodes]);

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
				{path.loading && path.data === null ? (
					<p className="v4empty" style={{ padding: "24px 28px" }}>
						正在读取故事内容…
					</p>
				) : null}
				{nodes.length === 0 && path.data !== null && streaming === null ? (
					<div className="play-welcome" aria-label="空白故事引导">
						<h3>故事尚未开篇</h3>
						<p className="muted">
							{session.needsModel
								? "请先前往「全局设置」连接写作模型；连接完成后，你可以直接在下方输入行动，或点击右下角「继续生成」由模型写出开场。"
								: "直接在下方输入你的行动或对话，或点击右下角「继续生成」由模型写出开场。"}
						</p>
						<div className="welcome-actions">
							{session.needsModel ? (
								<TLink className="btn gold sm" to="/settings">
									前往配置模型 →
								</TLink>
							) : null}
							{onOpenSessionZero !== undefined ? (
								<button
									type="button"
									className={session.needsModel ? "btn sm" : "btn gold sm"}
									onClick={onOpenSessionZero}
								>
									开局设定
								</button>
							) : null}
							{showSessionZeroSkip && onSkipSessionZero !== undefined ? (
								<button
									type="button"
									className="btn ghost sm"
									onClick={onSkipSessionZero}
								>
									跳过
								</button>
							) : null}
							<TLink
								className="btn ghost sm"
								to={`/stories/${encodeURIComponent(storyId)}/lore`}
							>
								补充世界设定
							</TLink>
						</div>
					</div>
				) : null}
				{nodes.map((node) => {
					const meta = metaById.get(node.id);
					const candidateCount = node.candidateCount ?? 1;
					const candidateIndex = node.candidateIndex ?? 1;
					const siblingIds = collectSiblingIds(tree.data, node.parentId);
					if (node.role === "user") {
						const isDirectorCue = node.turnKind === "director_cue";
						const oocText = node.oocDirective?.trim() ?? "";
						const menuOpen = moreActsNodeId === node.id;
						return (
							<div
								className={isDirectorCue ? "said director-cue" : "said"}
								id={`floor-${node.id}`}
								key={node.id}
								data-touched={touchedNodeId === node.id ? "true" : undefined}
								data-menu-open={menuOpen ? "true" : undefined}
								onPointerDown={(event) => {
									if (event.pointerType === "touch") setTouchedNodeId(node.id);
								}}
							>
								<div className="said-bubble">
									{isDirectorCue ? (
										<details className="director-cue-badge">
											<summary>
												<span className="pill gold">OOC</span>
											</summary>
											<p>{oocText !== "" ? oocText : node.raw}</p>
										</details>
									) : (
										<>
											<p>{node.raw}</p>
											{oocText !== "" ? (
												<details className="ooc-note-pill">
													<summary className="pill mute">附带 OOC</summary>
													<p>{oocText}</p>
												</details>
											) : null}
										</>
									)}
								</div>
								<div
									className="said-acts"
									data-node-id={node.id}
									data-candidates={candidateCount > 1 ? "" : undefined}
									aria-label="这一句的操作"
								>
									<FloorSwipeControl
										nodeId={node.id}
										storyId={storyId}
										currentRaw={node.raw}
										candidateCount={candidateCount}
										candidateIndex={candidateIndex}
										siblingIds={siblingIds}
										busy={busy}
										onSelectCandidate={session.switchBranch}
										onCreateCandidate={session.createSwipeCandidate}
										onEditCandidate={session.editNodeCandidate}
										renderTriggers={({ swipeNav, openCreate, openEdit }) => (
											<>
												{swipeNav}
												{node.id === nodes.at(-1)?.id &&
												!busy &&
												streaming?.error == null ? (
													<button
														type="button"
														className="btn sm"
														title="为这条发言生成回复"
														onClick={() => session.retryNode(node.id)}
													>
														生成回复
													</button>
												) : null}
												<span className="flr-hover-tools">
													{openEdit === undefined ? null : (
														<button
															type="button"
															className="btn ghost sm"
															aria-label="整楼编辑"
															title="修改整楼内容并保存为新版本"
															disabled={busy}
															onClick={openEdit}
														>
															整楼编辑
														</button>
													)}
													<button
														type="button"
														className="btn ghost sm"
														aria-label="复制本楼内容"
														title="复制本楼正文"
														onClick={() => void copyFloorText(node.raw)}
													>
														复制
													</button>
													<span className="flr-more-wrap">
														<button
															type="button"
															className="btn ghost sm flr-more-btn"
															aria-label="更多楼层操作"
															title="更多楼层操作"
															aria-expanded={menuOpen}
															onClick={(event) => {
																event.stopPropagation();
																setMoreActsNodeId((current) =>
																	current === node.id ? null : node.id,
																);
															}}
														>
															⋯
														</button>
														{menuOpen ? (
															<div
																className="flr-more-menu"
																aria-label="更多操作"
															>
																<button
																	type="button"
																	disabled={busy}
																	title="在当前位置新增一个可选版本，保留原版本"
																	onClick={() => {
																		setMoreActsNodeId(null);
																		openCreate();
																	}}
																>
																	新增版本
																</button>
																{node.parentId !== null ? (
																	<button
																		type="button"
																		disabled={busy}
																		title="回退到此楼层并从这里继续分支"
																		onClick={() => {
																			setMoreActsNodeId(null);
																			void session.branchHere(
																				node.id,
																				meta?.no,
																			);
																		}}
																	>
																		停在此处
																	</button>
																) : null}
															</div>
														) : null}
													</span>
												</span>
											</>
										)}
									/>
								</div>
							</div>
						);
					}
					if (node.role !== "assistant") return null;
					const frame = rendered.get(node.id);
					const menuOpen = moreActsNodeId === node.id;
					const isBookmarked = session.bookmarks.some(
						(item) => item.nodeId === node.id,
					);
					const cleanProse = extractCleanProse(node.raw);
					const hasRawDiff = cleanProse !== node.raw.trim();
					return (
						<div
							key={node.id}
							className="flr-block"
							data-touched={touchedNodeId === node.id ? "true" : undefined}
							data-menu-open={menuOpen ? "true" : undefined}
							onPointerDown={(event) => {
								if (event.pointerType === "touch") setTouchedNodeId(node.id);
							}}
						>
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
								className={
									session.jumpedNodeId === node.id ? "flr is-jumped" : "flr"
								}
								id={`floor-${node.id}`}
								ref={node.id === lastId ? lastRef : undefined}
							>
								<div className="prose-col">
									<div
										className="flr-acts flr-head-bar"
										data-node-id={node.id}
										data-candidates={candidateCount > 1 ? "" : undefined}
										aria-label={`第 ${meta?.no ?? "?"} 楼的操作`}
									>
										<FloorSwipeControl
											nodeId={node.id}
											storyId={storyId}
											currentRaw={node.raw}
											candidateCount={candidateCount}
											candidateIndex={candidateIndex}
											siblingIds={siblingIds}
											busy={busy}
											onSelectCandidate={session.switchBranch}
											onCreateCandidate={session.createSwipeCandidate}
											onEditCandidate={session.editNodeCandidate}
											renderTriggers={({ swipeNav, openCreate, openEdit }) => (
												<>
													<span className="flr-head-left">
														{meta !== undefined ? (
															<span className="flr-no-pill">
																第 {meta.no} 楼
															</span>
														) : null}
														{swipeNav}
														{isBookmarked ? (
															<button
																type="button"
																className="flr-bookmark-pill"
																aria-label="查看故事书签"
																title="查看已收藏书签"
																onClick={onOpenBookmarks}
															>
																★ 书签
															</button>
														) : null}
														{meta?.notes.some(
															(n) => n.hintAction !== undefined,
														) ? (
															<button
																type="button"
																className="flr-inline-alert"
																title="打开侧边记录查看一致性提醒"
																onClick={() => session.setNotesOn(true)}
															>
																⚠ 检出一致性提醒
															</button>
														) : null}
													</span>
													<span className="flr-hover-tools">
														{node.id === lastId ? (
															<button
																type="button"
																className="btn ghost sm"
																aria-label="重写"
																title="重新生成本楼回复"
																disabled={busy}
																aria-expanded={whyOpen}
																onClick={() => setWhyOpen((value) => !value)}
															>
																重写
															</button>
														) : null}
														{openEdit === undefined ? null : (
															<button
																type="button"
																className="btn ghost sm"
																aria-label="整楼编辑"
																title="修改整楼内容并保存为新版本"
																disabled={busy}
																onClick={openEdit}
															>
																整楼编辑
															</button>
														)}
														<button
															type="button"
															className="btn ghost sm"
															aria-label="复制本楼正文"
															title="复制本楼正文"
															onClick={() => void copyFloorText(cleanProse)}
														>
															复制
														</button>
														<span className="flr-more-wrap">
															<button
																type="button"
																className="btn ghost sm flr-more-btn"
																aria-label="更多楼层操作"
																title="更多楼层操作"
																aria-expanded={menuOpen}
																onClick={(event) => {
																	event.stopPropagation();
																	setMoreActsNodeId((current) =>
																		current === node.id ? null : node.id,
																	);
																}}
															>
																⋯
															</button>
															{menuOpen ? (
																<div
																	className="flr-more-menu"
																	aria-label="更多楼层操作"
																>
																	<button
																		type="button"
																		title={
																			isBookmarked
																				? "从故事书签移除本楼"
																				: "将本楼加入故事书签"
																		}
																		onClick={() => {
																			setMoreActsNodeId(null);
																			session.toggleFloorBookmark(
																				node.id,
																				meta?.no ?? null,
																				node.raw,
																			);
																		}}
																	>
																		{isBookmarked ? "取消书签" : "收藏书签"}
																	</button>
																	{hasRawDiff ? (
																		<button
																			type="button"
																			title="复制包含原始标签的完整原文"
																			onClick={() => {
																				setMoreActsNodeId(null);
																				void copyFloorText(node.raw);
																			}}
																		>
																			复制原文
																		</button>
																	) : null}
																	<button
																		type="button"
																		disabled={busy}
																		title="在当前楼层新增一个可选版本，保留原版本"
																		onClick={() => {
																			setMoreActsNodeId(null);
																			openCreate();
																		}}
																	>
																		新增版本
																	</button>
																	<button
																		type="button"
																		disabled={busy}
																		title="先在正文中划选文字，再按要求局部改写"
																		onMouseDown={() =>
																			captureSelectionBeforeClick(
																				node.id,
																				node.raw,
																			)
																		}
																		onClick={() => {
																			setMoreActsNodeId(null);
																			startFix(node.id);
																		}}
																	>
																		划选改写
																	</button>
																	{node.id === lastId ? null : (
																		<button
																			type="button"
																			disabled={busy}
																			title="从本楼开启新分支，原后续保留在分支树中"
																			onClick={() => {
																				setMoreActsNodeId(null);
																				void session.branchHere(
																					node.id,
																					meta?.no,
																				);
																			}}
																		>
																			从这里分支
																		</button>
																	)}
																	{session.visualStageEnabled ? (
																		<button
																			type="button"
																			disabled={busy || organizing.has(node.id)}
																			title="为当前楼层生成场景插图"
																			onClick={() => {
																				setMoreActsNodeId(null);
																				session.organizeImages(node.id);
																			}}
																		>
																			{organizing.has(node.id)
																				? "整理中…"
																				: "画这一幕"}
																		</button>
																	) : null}
																	<button
																		type="button"
																		disabled={busy}
																		title="查看这一楼发送给模型的完整上下文"
																		onClick={() => {
																			setMoreActsNodeId(null);
																			session.openContextFull(node.id);
																		}}
																	>
																		上下文
																	</button>
																</div>
															) : null}
														</span>
													</span>
												</>
											)}
										/>
									</div>
									<div
										className="prose"
										data-node-id={node.id}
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
													onChooseOption={(choice) =>
														session.send(choice, null)
													}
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
												<Suspense fallback={null}>
													<FloorFrame
														storyId={storyId}
														render={frame}
														allowedDomainGroups={
															sandbox.data?.allowedDomainGroups
														}
														allowedDomains={sandbox.data?.allowedDomains ?? []}
														allowDynamicEval={
															sandbox.data?.allowDynamicEval === true
														}
														grantedCapabilities={
															sandbox.data?.grantedCapabilities ?? []
														}
														headNodeId={session.headNodeId}
														headRevision={session.headRevision ?? undefined}
														onSendMessage={(message) =>
															session.send(message, null)
														}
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
												</Suspense>
												{node.images.length > 0 ? (
													<FloorImageList
														images={node.images}
														workflows={imageWorkflows.data?.workflows ?? []}
														onChanged={session.reloadPath}
													/>
												) : null}
											</>
										)}
									</div>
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
											title="展开或收起本楼侧边记录"
											onClick={() => session.toggleNotes(node.id)}
										>
											侧边记录 {meta?.notes.length}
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
													{undoFor === `${node.id}:${index}` ? (
														<span className="undo-choice">
															<button
																type="button"
																disabled={busy}
																onClick={() => void undo(node.id, false)}
															>
																仅撤回
															</button>
															{node.id === lastId ? (
																<button
																	type="button"
																	disabled={busy}
																	onClick={() => void undo(node.id, true)}
																>
																	撤回并重写
																</button>
															) : null}
															<button
																type="button"
																disabled={busy}
																onClick={() => setUndoFor(null)}
															>
																取消
															</button>
														</span>
													) : (
														<button
															type="button"
															disabled={busy}
															onClick={() => setUndoFor(`${node.id}:${index}`)}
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
															局部改写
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
										disabled={busy}
										onClick={() => reroll(null, "")}
									>
										直接重写
									</button>
									{WHY.map((item) => (
										<button
											type="button"
											className="chip"
											key={item.reason}
											disabled={busy}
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
											: "划选改写"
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
												: "要改写的原文（可先划选正文自动填入）"}
										</span>
										<textarea
											rows={2}
											value={fix.quote}
											placeholder="请先在正文中划选文字，或在此粘贴原句"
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
										<span>将这次改写要求设为持久偏好</span>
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
						needsModel={session.needsModel}
						onChanged={session.refresh}
					/>
				) : null}
				{streaming === null ? null : (
					<>
						{streaming.pushLabel === null ? null : (
							<div className="pushmark">▸ {streaming.pushLabel}</div>
						)}
						{shouldRenderOptimisticSaid(nodes, streaming) ? (
							<div className="said">
								<div className="said-bubble">
									<p>{streaming.said}</p>
								</div>
							</div>
						) : null}
						<article className="flr" ref={lastRef}>
							<div className="prose-col">
								<div className="flr-head-bar">
									<span className="flr-no-pill">
										{streaming.error ? "生成中断" : "正在写"}
									</span>
								</div>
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
									{streaming.thinking && streaming.thinking.trim() !== "" ? (
										<details className="stream-thinking" data-non-prose="true">
											<summary>
												{streaming.text.trim() === "" &&
												streaming.blocks === null &&
												streaming.error === null
													? `正在构思（已用 ${elapsedSec} 秒 · 已思考 ${streaming.thinking.length} 字）`
													: `查看本轮思考（${streaming.thinking.length} 字）`}
											</summary>
											<p>{streaming.thinking}</p>
										</details>
									) : null}
									{streaming.blocks !== null ? (
										<Prose
											items={streaming.blocks}
											nodeId={null}
											hideStatus={!statusOn}
										/>
									) : streaming.text.trim() === "" &&
										streaming.error === null ? (
										<p className="muted caret">
											{elapsedSec >= 3
												? `正在构思中（已等待 ${elapsedSec} 秒）…`
												: "正在构思…"}
										</p>
									) : (
										<div className="stream-prose-wrap">
											<Prose
												items={[
													{
														kind: "text",
														text: stripUnclosedStreamingMeta(streaming.text),
													},
												]}
												nodeId={null}
												hideStatus={!statusOn}
											/>
											{streaming.error === null ? (
												<span className="caret" aria-hidden="true" />
											) : null}
										</div>
									)}
									{streaming.error === null
										? null
										: (() => {
												const friendly = formatFriendlyModelError(
													streaming.error,
												);
												const showConfigLink =
													streaming.noChannel === true ||
													friendly.needsModelConfig;
												return (
													<div className="v4err err-card" role="alert">
														<div className="err-card-head">
															<span>{friendly.summary}</span>
															<div className="err-card-acts">
																{showConfigLink ? (
																	<TLink className="btn gold sm" to="/settings">
																		前往配置模型 →
																	</TLink>
																) : null}
																{streaming.retry !== undefined ? (
																	<button
																		type="button"
																		className={
																			showConfigLink ? "btn sm" : "btn gold sm"
																		}
																		onClick={streaming.retry}
																	>
																		重试上一轮
																	</button>
																) : null}
																<button
																	type="button"
																	className="btn ghost sm"
																	onClick={() => setStreaming(null)}
																>
																	知道了
																</button>
															</div>
														</div>
														{friendly.detail !== null ? (
															<details className="err-detail">
																<summary>查看原始错误</summary>
																<code>{friendly.detail}</code>
															</details>
														) : null}
													</div>
												);
											})()}
								</div>
							</div>
							<aside className="notes">
								<span className="fno">正在写</span>
							</aside>
						</article>
					</>
				)}
				<div ref={session.bottomRef} aria-hidden="true" />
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
									"图片与媒体",
									"仅允许加载图片、音视频与字体，禁止脚本与网络请求",
								],
								[
									"cdn",
									"脚本与样式",
									"仅允许 HTTPS 加载外部脚本与样式，禁止向该域名发网络请求",
								],
								[
									"api",
									"网络请求（高风险）",
									"允许卡片向该域名发起网络通信，始终禁止内网地址",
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
						<button
							type="button"
							className="btn sm"
							disabled={
								session.trustingPublicAssets ||
								applyingSandboxPerms ||
								allowingDomain !== null
							}
							onClick={() =>
								void session.trustPublicSandboxAssets(unallowedBlocked)
							}
						>
							{session.trustingPublicAssets ? "处理中…" : "允许图片与脚本资源"}
						</button>
						<TLink
							className="btn ghost sm"
							to={`/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`}
						>
							管理权限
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
			) : !sandboxDismissed &&
				sandbox.data !== null &&
				sandbox.data.renderers.length > 0 &&
				partitionPublicAssetSuggestions(
					sandbox.data.detectedDomainSuggestions,
					sandbox.data.allowedDomainGroups,
				).pendingPublicCount > 0 ? (
				<CardFrontendBanner
					compact
					storyId={storyId}
					sandboxEnabled
					detectedDomainSuggestions={sandbox.data.detectedDomainSuggestions}
					allowedDomainGroups={sandbox.data.allowedDomainGroups}
					onApplied={() => {
						sandbox.reload();
					}}
					onDismiss={() => setSandboxDismissed(true)}
				/>
			) : null}
		</>
	);
}
