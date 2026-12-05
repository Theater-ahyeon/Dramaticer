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
import { errorText, useToast } from "./ui";

const STATUS_LABEL: Readonly<Record<WorldsmithSessionStatus, string>> = {
	idle: "待命中",
	running: "构思中",
	interrupted: "已中断",
	error: "异常",
};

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

	const abortRef = useRef<AbortController | null>(null);
	const chatLogRef = useRef<HTMLDivElement | null>(null);
	const dirtyRef = useRef(false);
	dirtyRef.current = dirty;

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

	const handleSend = async (promptOverride?: string) => {
		if (!session || stream.active || busy) return;
		const text = (promptOverride ?? input).trim();
		if (text.length === 0) return;

		setError(null);
		if (!promptOverride) setInput("");

		let activeSession = session;
		try {
			const synced = await persistDraftIfDirty();
			if (synced) activeSession = synced;
		} catch (err) {
			setError(errorText(err));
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

		try {
			for await (const ev of api.streamWorldsmithTurn(
				activeSession.id,
				{ text, modelAlias: modelAlias || null, thinking },
				controller.signal,
			)) {
				switch (ev.event) {
					case "token":
						setStream((prev) => ({ ...prev, text: prev.text + ev.data.delta }));
						break;
					case "thinking":
						setStream((prev) => ({
							...prev,
							thinking: prev.thinking + ev.data.delta,
						}));
						break;
					case "tool_start":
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
						if (dirtyRef.current) {
							setSession(ev.data.session);
						} else {
							applyLoadedSession(ev.data.session);
						}
						void refreshList();
						break;
					case "error":
						setError(ev.data.message);
						break;
				}
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				setError(errorText(err));
			}
		} finally {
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
			const { bytes, filename } = await api.exportWorldsmithPack(target.id);
			const blob = new Blob([new Uint8Array(bytes)], {
				type: "application/zip",
			});
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download =
				filename ?? `${target.draft.title || "worldsmith"}.dramaticer.zip`;
			document.body.appendChild(anchor);
			anchor.click();
			anchor.remove();
			URL.revokeObjectURL(url);
			toast("已导出故事包 (.dramaticer.zip)");
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleFinalize = async () => {
		if (!session || !draft) return;
		setBusy(true);
		setError(null);
		try {
			const synced = await persistDraftIfDirty();
			const target = synced ?? session;
			const result = await api.finalizeWorldsmithSession(target.id, {
				title: draft.title,
				personaId: draft.personaId,
				personaText: draft.personaText,
			});
			applyLoadedSession(result.session);
			await refreshList();
			toast(`已生成故事《${result.story.title}》`);
			navigate(`/stories/${encodeURIComponent(result.story.id)}/play`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const isRunning = stream.active || session?.status === "running";

	return (
		<section className="ws-studio" data-view="worldsmith">
			<header className="ws-topbar">
				<div className="ws-topbar-left">
					<div className="ws-title-group">
						<h1>创世工坊</h1>
						<span className="ws-subtitle">
							对话共创世界观、角色花名册、写作与审计技能，确认后一键生成活体故事
						</span>
					</div>
					<select
						aria-label="切换构思会话"
						className="ws-session-select"
						value={session?.id ?? ""}
						disabled={busy || isRunning || sessions.length === 0}
						onChange={(e) => {
							const id = e.target.value;
							if (id) navigate(`/worldsmith/${encodeURIComponent(id)}`);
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
				</div>

				<div className="ws-topbar-actions">
					<button
						type="button"
						className="btn ghost"
						disabled={busy || isRunning}
						onClick={() => void handleCreateSession()}
					>
						＋ 新建构思
					</button>
					<button
						type="button"
						className="btn ghost"
						disabled={busy || isRunning || !session}
						onClick={() => void handleDeleteSession()}
					>
						删除
					</button>
					<button
						type="button"
						className="btn ghost"
						disabled={busy || isRunning || !session || !dirty}
						onClick={() => void handleSaveDraft()}
					>
						{dirty ? "保存草案 *" : "已保存"}
					</button>
					<button
						type="button"
						className="btn ghost"
						disabled={busy || isRunning || !session}
						onClick={() => void handleExportPack()}
					>
						导出故事包
					</button>
					{session?.finalizedStoryId && !session.finalizedStoryArchived ? (
						<Link
							className="btn gold"
							to={`/stories/${encodeURIComponent(session.finalizedStoryId)}/play`}
						>
							继续游玩
						</Link>
					) : (
						<button
							type="button"
							className="btn gold"
							disabled={busy || isRunning || !session}
							onClick={() => void handleFinalize()}
						>
							生成故事并开始游玩
						</button>
					)}
				</div>
			</header>

			{session?.finalizedStoryArchived ? (
				<p className="ws-note">原定稿已移出书架，可重新生成新故事。</p>
			) : null}

			{error ? <p className="v4err">{error}</p> : null}

			{loading || !session || !draft ? (
				<div className="ws-pane">
					<div className="ws-chat-log">正在载入创世工坊…</div>
				</div>
			) : (
				<div className="ws-grid">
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
			)}
		</section>
	);
}
