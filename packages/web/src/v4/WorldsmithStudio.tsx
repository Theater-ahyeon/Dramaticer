import type {
	ChannelsView,
	WorldsmithDraftView,
	WorldsmithMessageView,
	WorldsmithSessionStatus,
	WorldsmithSessionSummaryView,
	WorldsmithSessionView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import {
	EMPTY_STREAM,
	type StreamingTurnState,
	type ThinkingOption,
	WorldsmithChatPane,
} from "./WorldsmithChatPane";
import { WorldsmithDraftPanel } from "./WorldsmithDraftPanel";
import "./WorldsmithStudio.css";
import { formatFriendlyModelError } from "./model-errors";
import {
	type StoryExportCardFormat,
	downloadBinaryFile,
	exportWorldsmithCardFile,
	sanitizeExportFileStem,
	tryNativeDownloadUrl,
} from "./story-export";
import { errorText, useHorizontalScrollAffordance, useToast } from "./ui";

const STATUS_LABEL: Readonly<Record<WorldsmithSessionStatus, string>> = {
	idle: "待命中",
	running: "构思中",
	interrupted: "已中断",
	error: "异常",
};

export interface WorldsmithReadinessItem {
	readonly id: "title" | "world" | "characters" | "opening";
	readonly label: string;
	readonly done: boolean;
}

export function computeWorldsmithReadiness(
	draft: WorldsmithDraftView | null,
): readonly WorldsmithReadinessItem[] {
	const hasTitle =
		draft !== null &&
		draft.title.trim().length > 0 &&
		draft.title.trim() !== "未命名故事";
	const hasWorld =
		draft !== null &&
		(draft.summary.trim().length > 0 ||
			draft.worldAxioms.some(
				(item) =>
					item.title.trim().length > 0 && item.content.trim().length > 0,
			));
	const hasCharacters = Boolean(
		draft?.entities.some((item) => item.name.trim().length > 0),
	);
	const hasOpening = draft !== null && draft.openingGreeting.trim().length > 0;
	return [
		{ id: "title", label: "标题", done: hasTitle },
		{ id: "world", label: "世界观", done: hasWorld },
		{ id: "characters", label: "角色", done: hasCharacters },
		{ id: "opening", label: "开场白", done: hasOpening },
	];
}

function hasIncompleteDraftItems(value: WorldsmithDraftView): boolean {
	return (
		value.worldAxioms.some(
			(item) =>
				item.title.trim().length === 0 || item.content.trim().length === 0,
		) ||
		value.entities.some((item) => item.name.trim().length === 0) ||
		value.relations.some(
			(item) =>
				item.sourceKey.trim().length === 0 ||
				item.targetKey.trim().length === 0 ||
				item.relationType.trim().length === 0,
		) ||
		value.openThreads.some((item) => item.title.trim().length === 0) ||
		value.styleExemplars.some((item) => item.trim().length === 0) ||
		value.skills.some(
			(item) =>
				item.name.trim().length === 0 || item.content.trim().length === 0,
		)
	);
}

export function WorldsmithStudio() {
	const { sessionId } = useParams<{ sessionId?: string }>();
	const navigate = useNavigate();
	const toast = useToast();

	const [sessions, setSessions] = useState<
		readonly WorldsmithSessionSummaryView[]
	>([]);
	const [session, setSession] = useState<WorldsmithSessionView | null>(null);
	const [draft, setDraft] = useState<WorldsmithDraftView | null>(null);
	const [dirty, setDirty] = useState(false);
	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [modelAlias, setModelAlias] = useState<string>("");
	const [thinking, setThinking] = useState<ThinkingOption>("low");
	const [input, setInput] = useState("");
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [stream, setStream] = useState<StreamingTurnState>(EMPTY_STREAM);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [moreMenuOpen, setMoreMenuOpen] = useState(false);
	const [mobileTab, setMobileTab] = useState<"chat" | "draft">("chat");

	const sendingRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const chatLogRef = useRef<HTMLDivElement | null>(null);
	const moreMenuRef = useRef<HTMLDivElement | null>(null);
	const dirtyRef = useRef(false);
	dirtyRef.current = dirty;
	const actionsBarRef = useHorizontalScrollAffordance<HTMLDivElement>(
		`${dirty}:${confirmDelete}:${Boolean(session?.finalizedStoryId)}`,
	);

	useEffect(() => {
		if (!moreMenuOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				setMoreMenuOpen(false);
				setConfirmDelete(false);
			}
		};
		const onPointerDown = (event: MouseEvent) => {
			if (
				moreMenuRef.current !== null &&
				!moreMenuRef.current.contains(event.target as Node)
			) {
				setMoreMenuOpen(false);
				setConfirmDelete(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("mousedown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("mousedown", onPointerDown);
		};
	}, [moreMenuOpen]);

	useEffect(() => {
		if (!dirty) return;
		const onBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
			event.returnValue = "";
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => window.removeEventListener("beforeunload", onBeforeUnload);
	}, [dirty]);

	const applyLoadedSession = useCallback((loaded: WorldsmithSessionView) => {
		setSession(loaded);
		setDraft(loaded.draft);
		setDirty(false);
		setModelAlias(loaded.modelAlias ?? "");
		setThinking(loaded.thinking);
	}, []);

	const refreshList = useCallback(async () => {
		const res = await api.listWorldsmithSessions();
		setSessions(res.sessions);
		return res.sessions;
	}, []);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		void Promise.all([
			api.listWorldsmithSessions(),
			api.getChannels().catch(() => null),
		])
			.then(async ([listRes, ch]) => {
				if (cancelled) return;
				setSessions(listRes.sessions);
				setChannels(ch);
				if (sessionId) {
					const loaded = await api.getWorldsmithSession(sessionId);
					if (cancelled) return;
					applyLoadedSession(loaded);
					return;
				}
				if (listRes.sessions.length > 0) {
					const target = listRes.sessions[0];
					const loaded = await api.getWorldsmithSession(target.id);
					if (cancelled) return;
					applyLoadedSession(loaded);
					navigate(`/worldsmith/${encodeURIComponent(target.id)}`, {
						replace: true,
					});
					return;
				}
				const created = await api.createWorldsmithSession();
				if (cancelled) return;
				setSessions([created]);
				applyLoadedSession(created);
				navigate(`/worldsmith/${encodeURIComponent(created.id)}`, {
					replace: true,
				});
			})
			.catch((err: unknown) => {
				if (!cancelled) setError(errorText(err));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
			abortRef.current?.abort();
		};
	}, [sessionId, navigate, applyLoadedSession]);

	const handleCreateSession = async () => {
		setBusy(true);
		setError(null);
		try {
			const created = await api.createWorldsmithSession();
			await refreshList();
			applyLoadedSession(created);
			navigate(`/worldsmith/${encodeURIComponent(created.id)}`);
			toast("已新建创世构思");
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleDeleteSession = async () => {
		if (!session) return;
		setBusy(true);
		setError(null);
		try {
			await api.deleteWorldsmithSession(session.id);
			const remaining = await refreshList();
			if (remaining.length > 0) {
				navigate(`/worldsmith/${encodeURIComponent(remaining[0].id)}`, {
					replace: true,
				});
			} else {
				const created = await api.createWorldsmithSession();
				await refreshList();
				applyLoadedSession(created);
				navigate(`/worldsmith/${encodeURIComponent(created.id)}`, {
					replace: true,
				});
			}
			toast("已删除构思会话");
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const persistDraftIfDirty =
		async (): Promise<WorldsmithSessionView | null> => {
			if (!session || !draft) return session;
			if (
				!dirty &&
				modelAlias === (session.modelAlias ?? "") &&
				thinking === session.thinking
			) {
				return session;
			}
			const updated = await api.updateWorldsmithSession(session.id, {
				title: draft.title,
				modelAlias: modelAlias || null,
				thinking,
				draft,
			});
			applyLoadedSession(updated);
			await refreshList();
			return updated;
		};

	const handleSaveDraft = async () => {
		if (!session || !draft) return;
		const hadIncomplete = hasIncompleteDraftItems(draft);
		setBusy(true);
		setError(null);
		try {
			await persistDraftIfDirty();
			toast(
				hadIncomplete ? "草案已保存（已忽略未填完整的空白条目）" : "草案已保存",
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleRevertDraft = () => {
		if (!session || !dirty) return;
		applyLoadedSession(session);
		setError(null);
		toast("已撤销未保存修改");
	};

	const handleSend = async (promptOverride?: string) => {
		if (!session || stream.active || busy || sendingRef.current) return;
		const text = (promptOverride ?? input).trim();
		if (text.length === 0) return;

		sendingRef.current = true;
		setError(null);
		if (!promptOverride) setInput("");

		let activeSession = session;
		try {
			const synced = await persistDraftIfDirty();
			if (synced) activeSession = synced;
		} catch (err) {
			if (!promptOverride) setInput(text);
			setError(errorText(err));
			sendingRef.current = false;
			return;
		}

		const optimisticUser: WorldsmithMessageView = {
			id: `local-${Date.now()}`,
			role: "user",
			text,
			createdAt: new Date().toISOString(),
		};
		setSession({
			...activeSession,
			status: "running",
			messages: [...activeSession.messages, optimisticUser],
		});
		setStream({ active: true, text: "", thinking: "", tools: [] });

		const controller = new AbortController();
		abortRef.current = controller;
		let toolCounter = 0;
		let receivedDone = false;
		let receivedAnyOutput = false;

		try {
			for await (const ev of api.streamWorldsmithTurn(
				activeSession.id,
				{ text, modelAlias: modelAlias || null, thinking },
				controller.signal,
			)) {
				switch (ev.event) {
					case "token":
						receivedAnyOutput = true;
						setStream((prev) => ({ ...prev, text: prev.text + ev.data.delta }));
						break;
					case "thinking":
						receivedAnyOutput = true;
						setStream((prev) => ({
							...prev,
							thinking: prev.thinking + ev.data.delta,
						}));
						break;
					case "tool_start":
						receivedAnyOutput = true;
						toolCounter += 1;
						setStream((prev) => ({
							...prev,
							tools: [
								...prev.tools,
								{
									id: `tc-${toolCounter}-${ev.data.name}`,
									name: ev.data.name,
									detail: ev.data.detail,
									done: false,
								},
							],
						}));
						break;
					case "tool_done":
						setStream((prev) => {
							const nextTools = [...prev.tools];
							for (let idx = nextTools.length - 1; idx >= 0; idx--) {
								if (
									nextTools[idx].name === ev.data.name &&
									!nextTools[idx].done
								) {
									nextTools[idx] = {
										...nextTools[idx],
										done: true,
										ok: ev.data.ok,
									};
									break;
								}
							}
							return { ...prev, tools: nextTools };
						});
						break;
					case "draft_updated":
						if (!dirtyRef.current) {
							setDraft(ev.data.draft);
						}
						break;
					case "status":
						setSession((prev) =>
							prev ? { ...prev, status: ev.data.status } : prev,
						);
						break;
					case "done":
						receivedDone = true;
						if (dirtyRef.current) {
							setSession(ev.data.session);
						} else {
							applyLoadedSession(ev.data.session);
						}
						void refreshList();
						break;
					case "error":
						setError(ev.data.message);
						setSession((prev) => (prev ? { ...prev, status: "error" } : prev));
						if (!receivedAnyOutput && !promptOverride) {
							setInput(text);
						}
						break;
				}
			}
			if (!receivedDone && !controller.signal.aborted) {
				setSession((prev) =>
					prev && prev.status === "running"
						? { ...prev, status: "error" }
						: prev,
				);
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				setError(errorText(err));
				if (!receivedAnyOutput && !promptOverride) {
					setInput(text);
				}
				setSession((prev) =>
					prev
						? {
								...prev,
								status: "error",
								messages: receivedAnyOutput
									? prev.messages
									: activeSession.messages,
							}
						: prev,
				);
			}
		} finally {
			sendingRef.current = false;
			abortRef.current = null;
			setStream(EMPTY_STREAM);
		}
	};

	const handleCancel = async () => {
		if (!session) return;
		abortRef.current?.abort();
		setStream(EMPTY_STREAM);
		setBusy(true);
		try {
			const res = await api.cancelWorldsmithTurn(session.id);
			applyLoadedSession(res.session);
			await refreshList();
			toast("已停止当前构思");
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleExportPack = async () => {
		if (!session) return;
		setBusy(true);
		setError(null);
		try {
			const synced = await persistDraftIfDirty();
			const target = synced ?? session;
			const fallbackName = `${sanitizeExportFileStem(target.draft.title || "worldsmith", "worldsmith")}.dramaticer.zip`;
			const packUrl = `/api/worldsmith/sessions/${encodeURIComponent(target.id)}/export-pack`;
			if (!tryNativeDownloadUrl(packUrl, fallbackName)) {
				const { bytes, filename } = await api.exportWorldsmithPack(target.id);
				downloadBinaryFile(filename ?? fallbackName, bytes, "application/zip");
			}
			toast("已导出故事包 (.dramaticer.zip)");
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleExportCard = async (format: StoryExportCardFormat) => {
		if (!session) return;
		setBusy(true);
		setError(null);
		try {
			const synced = await persistDraftIfDirty();
			const target = synced ?? session;
			await exportWorldsmithCardFile(target.id, format, {
				fallbackTitle: target.draft.title || "worldsmith",
			});
			toast(
				format === "charx" ? "已导出角色卡 (.charx)" : "已导出角色卡 (.png)",
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleFinalize = async (forceNew = false) => {
		if (!session || !draft) return;
		const hadIncomplete = hasIncompleteDraftItems(draft);
		setBusy(true);
		setError(null);
		try {
			const synced = await persistDraftIfDirty();
			const target = synced ?? session;
			const result = await api.finalizeWorldsmithSession(target.id, {
				title: draft.title,
				personaId: draft.personaId,
				personaText: draft.personaText,
				...(forceNew ? { forceNew: true } : {}),
			});
			applyLoadedSession(result.session);
			await refreshList();
			toast(
				hadIncomplete
					? `已生成故事《${result.story.title}》（已忽略未填完整的空白条目）`
					: `已生成故事《${result.story.title}》`,
			);
			navigate(`/stories/${encodeURIComponent(result.story.id)}/play`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const isRunning = stream.active || session?.status === "running";
	const needsModel = channels !== null && channels.roles.writer === null;
	const hasIncomplete = draft !== null && hasIncompleteDraftItems(draft);
	const friendlyError = error === null ? null : formatFriendlyModelError(error);

	const switchSessionSafely = async (id: string) => {
		if (!id || id === session?.id) return;
		if (dirty) {
			try {
				await persistDraftIfDirty();
			} catch (err) {
				setError(errorText(err));
				return;
			}
		}
		setConfirmDelete(false);
		setMoreMenuOpen(false);
		navigate(`/worldsmith/${encodeURIComponent(id)}`);
	};

	const draftCount =
		draft === null
			? 0
			: draft.worldAxioms.length + draft.entities.length + draft.skills.length;
	const readiness = computeWorldsmithReadiness(draft);
	const readinessDoneCount = readiness.filter((item) => item.done).length;
	const canFinalizeDraft = readinessDoneCount > 0;

	return (
		<section className="ws-studio" data-view="worldsmith">
			<header className="ws-topbar">
				<div className="ws-topbar-left">
					<h1 className="ws-title">创世工坊</h1>
					<select
						aria-label="切换构思会话"
						className="ws-session-select"
						value={session?.id ?? ""}
						disabled={busy || isRunning || sessions.length === 0}
						onChange={(e) => {
							void switchSessionSafely(e.target.value);
						}}
					>
						{sessions.map((item) => (
							<option key={item.id} value={item.id}>
								{item.title}
								{item.finalizedStoryId
									? item.finalizedStoryArchived
										? "（原定稿已归档）"
										: "（已定稿）"
									: ""}
							</option>
						))}
					</select>
					{session ? (
						<span
							className="ws-status-badge"
							data-status={session.status}
							data-finalized={
								session.finalizedStoryId !== null &&
								!session.finalizedStoryArchived
							}
						>
							{session.finalizedStoryId && !session.finalizedStoryArchived
								? "已生成故事"
								: session.finalizedStoryArchived
									? "原定稿已移出书架"
									: STATUS_LABEL[session.status]}
						</span>
					) : null}
					{draft !== null ? (
						<div
							className="ws-readiness"
							aria-label={`世界草案完成度：${readinessDoneCount}/${readiness.length}`}
						>
							{readiness.map((item) => (
								<span
									key={item.id}
									className="ws-readiness-item"
									data-done={item.done}
								>
									{item.done ? "✓ " : ""}
									{item.label}
								</span>
							))}
						</div>
					) : null}
				</div>

				<div
					ref={actionsBarRef}
					className="ws-topbar-actions"
					aria-label="构思操作"
				>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy || isRunning}
						onClick={async () => {
							if (dirty) {
								try {
									await persistDraftIfDirty();
								} catch (err) {
									setError(errorText(err));
									return;
								}
							}
							setConfirmDelete(false);
							await handleCreateSession();
						}}
					>
						＋ 新建构思
					</button>
					{confirmDelete ? (
						<>
							<button
								type="button"
								className="btn sm danger-text ws-desktop-only"
								disabled={busy || isRunning || !session}
								onClick={() => {
									setConfirmDelete(false);
									void handleDeleteSession();
								}}
							>
								确认删除
							</button>
							<button
								type="button"
								className="btn ghost sm ws-desktop-only"
								onClick={() => setConfirmDelete(false)}
							>
								取消
							</button>
						</>
					) : (
						<button
							type="button"
							className="btn ghost sm ws-desktop-only"
							disabled={busy || isRunning || !session}
							onClick={() => setConfirmDelete(true)}
						>
							删除
						</button>
					)}
					{dirty && session ? (
						<button
							type="button"
							className="btn ghost sm"
							disabled={busy || isRunning}
							onClick={handleRevertDraft}
						>
							撤销改动
						</button>
					) : null}
					<button
						type="button"
						className={
							dirty ? "btn sm ws-save-btn is-dirty" : "btn ghost sm ws-save-btn"
						}
						disabled={busy || isRunning || !session || !dirty}
						onClick={() => void handleSaveDraft()}
					>
						{dirty ? "保存草案 *" : "已保存"}
					</button>
					<button
						type="button"
						className="btn ghost sm ws-desktop-only"
						disabled={busy || isRunning || !session}
						onClick={() => void handleExportPack()}
					>
						导出故事包
					</button>
					<button
						type="button"
						className="btn ghost sm ws-desktop-only"
						disabled={busy || isRunning || !session}
						onClick={() => void handleExportCard("png")}
					>
						导出角色卡 PNG
					</button>
					<button
						type="button"
						className="btn ghost sm ws-desktop-only"
						disabled={busy || isRunning || !session}
						onClick={() => void handleExportCard("charx")}
					>
						导出角色卡 .charx
					</button>
					{session?.finalizedStoryId && !session.finalizedStoryArchived ? (
						<>
							<Link
								className="btn gold sm"
								to={`/stories/${encodeURIComponent(session.finalizedStoryId)}/play`}
							>
								继续游玩
							</Link>
							<button
								type="button"
								className="btn ghost sm ws-desktop-only"
								disabled={busy || isRunning || !session || !canFinalizeDraft}
								title={
									canFinalizeDraft
										? "保留原故事，按当前世界草案再生成一个新故事"
										: "请先补充标题、世界观、角色或开场白"
								}
								onClick={() => void handleFinalize(true)}
							>
								按当前草案新建故事
							</button>
						</>
					) : (
						<button
							type="button"
							className="btn gold sm"
							disabled={busy || isRunning || !session || !canFinalizeDraft}
							title={
								canFinalizeDraft
									? undefined
									: "请先在对话或草案中补充标题、世界观、角色或开场白"
							}
							onClick={() => void handleFinalize(false)}
						>
							生成故事并开始游玩
						</button>
					)}
					<div ref={moreMenuRef} className="headmenu ws-mobile-more">
						<button
							type="button"
							className="btn ghost sm"
							aria-label="更多构思操作"
							title="导出与更多构思操作"
							aria-haspopup="menu"
							aria-expanded={moreMenuOpen}
							disabled={busy || isRunning || !session}
							onClick={() => setMoreMenuOpen((value) => !value)}
						>
							⋯
						</button>
						{moreMenuOpen ? (
							<div className="pushmenu" role="menu" aria-label="更多构思操作">
								<button
									type="button"
									role="menuitem"
									disabled={busy || isRunning || !session}
									onClick={() => {
										setMoreMenuOpen(false);
										void handleExportPack();
									}}
								>
									导出故事包
								</button>
								<button
									type="button"
									role="menuitem"
									disabled={busy || isRunning || !session}
									onClick={() => {
										setMoreMenuOpen(false);
										void handleExportCard("png");
									}}
								>
									导出角色卡 PNG
								</button>
								<button
									type="button"
									role="menuitem"
									disabled={busy || isRunning || !session}
									onClick={() => {
										setMoreMenuOpen(false);
										void handleExportCard("charx");
									}}
								>
									导出角色卡 .charx
								</button>
								{session?.finalizedStoryId &&
								!session.finalizedStoryArchived ? (
									<button
										type="button"
										role="menuitem"
										disabled={
											busy || isRunning || !session || !canFinalizeDraft
										}
										onClick={() => {
											setMoreMenuOpen(false);
											void handleFinalize(true);
										}}
									>
										按当前草案新建故事
									</button>
								) : null}
								{confirmDelete ? (
									<div className="headmenu-confirm" aria-label="确认删除构思">
										<button
											type="button"
											role="menuitem"
											onClick={() => setConfirmDelete(false)}
										>
											取消
										</button>
										<button
											type="button"
											role="menuitem"
											className="danger"
											disabled={busy || isRunning || !session}
											onClick={() => {
												setConfirmDelete(false);
												setMoreMenuOpen(false);
												void handleDeleteSession();
											}}
										>
											确认删除
										</button>
									</div>
								) : (
									<button
										type="button"
										role="menuitem"
										className="danger"
										disabled={busy || isRunning || !session}
										onClick={() => setConfirmDelete(true)}
									>
										删除构思
									</button>
								)}
							</div>
						) : null}
					</div>
				</div>
			</header>

			{needsModel ? (
				<output className="setup-banner">
					<span>尚未连接写作模型；连接模型后即可与创世向导对话共创世界。</span>
					<Link className="btn gold sm" to="/settings">
						去连接模型 →
					</Link>
				</output>
			) : null}

			{session?.finalizedStoryId && !session.finalizedStoryArchived ? (
				<p className="ws-note">
					该构思已定稿生成故事；此处继续修改仅保存在当前草案中，不会改写已生成的故事，可点击「按当前草案新建故事」另建一局。
				</p>
			) : null}

			{session?.finalizedStoryArchived ? (
				<p className="ws-note">原定稿已移出书架，可重新生成新故事。</p>
			) : null}

			{!isRunning && hasIncomplete ? (
				<p className="ws-warn-hint">
					草案中存在未填完整的空白条目，保存或生成故事时会自动忽略。
				</p>
			) : null}

			{friendlyError !== null ? (
				<div className="ws-error-banner" role="alert">
					<div className="ws-error-banner-row">
						<span>{friendlyError.summary}</span>
						<div style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
							{friendlyError.needsModelConfig ? (
								<Link className="btn ghost sm" to="/settings">
									前往模型设置
								</Link>
							) : null}
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setError(null)}
							>
								关闭
							</button>
						</div>
					</div>
					{friendlyError.detail !== null ? (
						<details className="ws-error-detail">
							<summary>查看原始错误</summary>
							<pre>{friendlyError.detail}</pre>
						</details>
					) : null}
				</div>
			) : null}

			{loading || !session || !draft ? (
				<div
					className="ws-grid ws-skeleton-grid"
					aria-busy="true"
					aria-label="正在载入创世工坊"
				>
					<div className="ws-pane ws-skeleton-pane">
						<div className="ws-pane-head">
							<h2>共创对话</h2>
						</div>
						<div className="ws-skeleton-body">
							<span className="ws-skel-line" style={{ width: "68%" }} />
							<span className="ws-skel-line" style={{ width: "92%" }} />
							<span className="ws-skel-line" style={{ width: "78%" }} />
						</div>
					</div>
					<div className="ws-pane ws-skeleton-pane">
						<div className="ws-pane-head">
							<h2>世界草案</h2>
						</div>
						<div className="ws-skeleton-body">
							<span className="ws-skel-line" style={{ width: "44%" }} />
							<span
								className="ws-skel-line"
								style={{ width: "100%", height: 34 }}
							/>
							<span
								className="ws-skel-line"
								style={{ width: "100%", height: 74 }}
							/>
						</div>
					</div>
				</div>
			) : (
				<>
					<div
						className="ws-mobile-tabs"
						role="tablist"
						aria-label="切换创世面板"
					>
						<button
							type="button"
							role="tab"
							className="ws-mob-tab"
							aria-selected={mobileTab === "chat"}
							onClick={() => setMobileTab("chat")}
						>
							共创对话
						</button>
						<button
							type="button"
							role="tab"
							className="ws-mob-tab"
							aria-selected={mobileTab === "draft"}
							onClick={() => setMobileTab("draft")}
						>
							世界草案{draftCount > 0 ? ` (${draftCount})` : ""}
						</button>
					</div>
					<div className="ws-grid" data-mobile-tab={mobileTab}>
						<WorldsmithChatPane
							session={session}
							channels={channels}
							stream={stream}
							input={input}
							modelAlias={modelAlias}
							thinking={thinking}
							busy={busy}
							isRunning={isRunning}
							chatLogRef={chatLogRef}
							onInputChange={setInput}
							onModelChange={(val) => {
								setModelAlias(val);
								setDirty(true);
							}}
							onThinkingChange={(val) => {
								setThinking(val);
								setDirty(true);
							}}
							onSend={(override) => void handleSend(override)}
							onCancel={() => void handleCancel()}
						/>
						<WorldsmithDraftPanel
							key={session.id}
							draft={draft}
							disabled={busy || isRunning}
							onChange={(next) => {
								setDraft(next);
								setDirty(true);
							}}
							onSkillImported={(skill) => {
								toast(`已导入技能「${skill.name}」`);
							}}
						/>
					</div>
				</>
			)}
		</section>
	);
}
