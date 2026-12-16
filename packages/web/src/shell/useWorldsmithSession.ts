import type {
	ChannelsView,
	WorldsmithDraftView,
	WorldsmithMessageView,
	WorldsmithSessionSummaryView,
	WorldsmithSessionView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import {
	downloadBinaryFile,
	sanitizeExportFileStem,
	tryNativeDownloadUrl,
} from "../lib/story-export";
import { errorText } from "../lib/ui-helpers";
import { EMPTY_STREAM, type StreamingTurnState } from "./worldsmith-chat-pane";

export type WorldsmithThinking = "off" | "low" | "high";

export interface WorldsmithSessionState {
	readonly sessions: readonly WorldsmithSessionSummaryView[];
	readonly session: WorldsmithSessionView | null;
	readonly draft: WorldsmithDraftView | null;
	readonly dirty: boolean;
	readonly channels: ChannelsView | null;
	readonly modelAlias: string;
	readonly thinking: WorldsmithThinking;
	readonly input: string;
	readonly loading: boolean;
	readonly busy: boolean;
	readonly stream: StreamingTurnState;
	readonly error: string | null;
	readonly saveError: string | null;
	readonly isRunning: boolean;
	readonly setInput: (value: string) => void;
	readonly setDraft: (next: WorldsmithDraftView) => void;
	readonly setModelAlias: (value: string) => void;
	readonly setThinking: (value: WorldsmithThinking) => void;
	readonly clearError: () => void;
	readonly clearSaveError: () => void;
	readonly createSession: () => Promise<void>;
	readonly saveDraft: () => Promise<boolean>;
	readonly send: () => Promise<void>;
	readonly cancel: () => Promise<void>;
	readonly exportPack: () => Promise<void>;
	readonly finalize: () => Promise<{ readonly storyId: string } | null>;
}

/**
 * 创世工坊的会话状态机：加载、共创流、保存草案、导出与定稿。
 * 界面只读它给出的状态并调用动作，错误一律留在这里等界面展示。
 */
export function useWorldsmithSession(
	sessionId: string | undefined,
): WorldsmithSessionState {
	const navigate = useNavigate();
	const [sessions, setSessions] = useState<
		readonly WorldsmithSessionSummaryView[]
	>([]);
	const [session, setSession] = useState<WorldsmithSessionView | null>(null);
	const [draft, setDraftState] = useState<WorldsmithDraftView | null>(null);
	const [dirty, setDirty] = useState(false);
	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [modelAlias, setModelAlias] = useState("");
	const [thinking, setThinking] = useState<WorldsmithThinking>("low");
	const [input, setInput] = useState("");
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [stream, setStream] = useState<StreamingTurnState>(EMPTY_STREAM);
	const [error, setError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);

	const sendingRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const dirtyRef = useRef(false);
	dirtyRef.current = dirty;

	const applyLoadedSession = useCallback((loaded: WorldsmithSessionView) => {
		setSession(loaded);
		setDraftState(loaded.draft);
		setDirty(false);
		setModelAlias(loaded.modelAlias ?? "");
		setThinking(loaded.thinking);
	}, []);

	const refreshList = useCallback(async () => {
		const res = await api.listWorldsmithSessions();
		setSessions(res.sessions);
	}, []);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		const channelsRequest = api.getChannels().then(
			(value) => value,
			() => null,
		);
		void Promise.all([api.listWorldsmithSessions(), channelsRequest])
			.then(async ([listRes, ch]) => {
				if (cancelled) return;
				setSessions(listRes.sessions);
				setChannels(ch);
				if (sessionId !== undefined) {
					const loaded = await api.getWorldsmithSession(sessionId);
					if (cancelled) return;
					applyLoadedSession(loaded);
					return;
				}
				const target = listRes.sessions[0];
				const loaded =
					target === undefined
						? await api.createWorldsmithSession()
						: await api.getWorldsmithSession(target.id);
				if (cancelled) return;
				if (target === undefined) setSessions([loaded]);
				applyLoadedSession(loaded);
				navigate(`/worldsmith/${encodeURIComponent(loaded.id)}`, {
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

	const persistDraftIfDirty = useCallback(async () => {
		if (session === null || draft === null) return session;
		if (
			!dirty &&
			modelAlias === (session.modelAlias ?? "") &&
			thinking === session.thinking
		) {
			return session;
		}
		const updated = await api.updateWorldsmithSession(session.id, {
			title: draft.title,
			modelAlias: modelAlias.length === 0 ? null : modelAlias,
			thinking,
			draft,
		});
		applyLoadedSession(updated);
		await refreshList();
		return updated;
	}, [
		session,
		draft,
		dirty,
		modelAlias,
		thinking,
		applyLoadedSession,
		refreshList,
	]);

	const createSession = useCallback(async () => {
		setBusy(true);
		setError(null);
		try {
			const created = await api.createWorldsmithSession();
			await refreshList();
			applyLoadedSession(created);
			navigate(`/worldsmith/${encodeURIComponent(created.id)}`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}, [navigate, applyLoadedSession, refreshList]);

	const saveDraft = useCallback(async (): Promise<boolean> => {
		if (session === null) return false;
		setBusy(true);
		setSaveError(null);
		try {
			await persistDraftIfDirty();
			return true;
		} catch (err) {
			setSaveError(errorText(err));
			return false;
		} finally {
			setBusy(false);
		}
	}, [session, persistDraftIfDirty]);

	const send = useCallback(async () => {
		if (session === null || stream.active || busy || sendingRef.current) return;
		const text = input.trim();
		if (text.length === 0) return;

		sendingRef.current = true;
		setError(null);
		setInput("");

		let activeSession = session;
		try {
			const synced = await persistDraftIfDirty();
			if (synced !== null) activeSession = synced;
		} catch (err) {
			setInput(text);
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
				{
					text,
					modelAlias: modelAlias.length === 0 ? null : modelAlias,
					thinking,
				},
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
							for (let idx = nextTools.length - 1; idx >= 0; idx -= 1) {
								const current = nextTools[idx];
								if (current === undefined) continue;
								if (current.name === ev.data.name && !current.done) {
									nextTools[idx] = { ...current, done: true, ok: ev.data.ok };
									break;
								}
							}
							return { ...prev, tools: nextTools };
						});
						break;
					case "draft_updated":
						if (!dirtyRef.current) setDraftState(ev.data.draft);
						break;
					case "status":
						setSession((prev) =>
							prev === null ? prev : { ...prev, status: ev.data.status },
						);
						break;
					case "done":
						receivedDone = true;
						if (dirtyRef.current) setSession(ev.data.session);
						else applyLoadedSession(ev.data.session);
						void refreshList();
						break;
					case "error":
						setError(ev.data.message);
						setSession((prev) =>
							prev === null ? prev : { ...prev, status: "error" },
						);
						if (!receivedAnyOutput) setInput(text);
						break;
				}
			}
			if (!receivedDone && !controller.signal.aborted) {
				setSession((prev) =>
					prev !== null && prev.status === "running"
						? { ...prev, status: "error" }
						: prev,
				);
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				setError(errorText(err));
				if (!receivedAnyOutput) setInput(text);
				setSession((prev) =>
					prev === null
						? prev
						: {
								...prev,
								status: "error",
								messages: receivedAnyOutput
									? prev.messages
									: activeSession.messages,
							},
				);
			}
		} finally {
			sendingRef.current = false;
			abortRef.current = null;
			setStream(EMPTY_STREAM);
		}
	}, [
		session,
		stream.active,
		busy,
		input,
		modelAlias,
		thinking,
		persistDraftIfDirty,
		applyLoadedSession,
		refreshList,
	]);

	const cancel = useCallback(async () => {
		if (session === null) return;
		abortRef.current?.abort();
		setStream(EMPTY_STREAM);
		setBusy(true);
		try {
			const res = await api.cancelWorldsmithTurn(session.id);
			applyLoadedSession(res.session);
			await refreshList();
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}, [session, applyLoadedSession, refreshList]);

	const exportPack = useCallback(async () => {
		if (session === null) return;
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
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	}, [session, persistDraftIfDirty]);

	const finalize = useCallback(async () => {
		if (session === null || draft === null) return null;
		setBusy(true);
		setSaveError(null);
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
			return { storyId: result.story.id };
		} catch (err) {
			setSaveError(errorText(err));
			return null;
		} finally {
			setBusy(false);
		}
	}, [session, draft, persistDraftIfDirty, applyLoadedSession, refreshList]);

	const setDraft = useCallback((next: WorldsmithDraftView) => {
		setDraftState(next);
		setDirty(true);
	}, []);

	return {
		sessions,
		session,
		draft,
		dirty,
		channels,
		modelAlias,
		thinking,
		input,
		loading,
		busy,
		stream,
		error,
		saveError,
		isRunning: stream.active || session?.status === "running",
		setInput,
		setDraft,
		setModelAlias: (value: string) => {
			setModelAlias(value);
			setDirty(true);
		},
		setThinking: (value: WorldsmithThinking) => {
			setThinking(value);
			setDirty(true);
		},
		clearError: () => setError(null),
		clearSaveError: () => setSaveError(null),
		createSession,
		saveDraft,
		send,
		cancel,
		exportPack,
		finalize,
	};
}
