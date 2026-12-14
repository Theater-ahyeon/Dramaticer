import type {
	CanonDirectionView,
	TurnRequest,
	WritingMode,
} from "@dramaticer/protocol";
import {
	type ChangeEvent,
	type ClipboardEvent,
	type KeyboardEvent,
	Suspense,
	lazy,
	memo,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { isAbortError } from "../api/http";
import { hasLocalCanonCursor } from "../features/canon/canon-cursor-state";
import type { ComposerSendKind, ComposerStore } from "../lib/composer-store";
import type { StreamingStore } from "../lib/streaming-store";
import { useToast } from "../lib/toast";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { NextQuickReplyBar } from "./NextQuickReplyBar";
import { readFileAsDataUrl } from "./appearance";
import {
	type SpeechRecognitionLike,
	getSpeechRecognitionCtor,
	streamImpersonateDraft,
} from "./impersonate-stream";
import { NEXT_TESTIDS } from "./testids";
import { useComposerCommand } from "./use-composer-command";

export { streamImpersonateDraft } from "./impersonate-stream";

type TurnPushKind = NonNullable<TurnRequest["push"]>;

const PUSH_OPTIONS: readonly (readonly [TurnPushKind, string])[] = [
	["advance", "单段"],
	["quick", "本场"],
	["jump", "跳转"],
];

const LazySandboxScriptButtonsBar = lazy(() =>
	import("../sandbox/StorySandboxLaunchers").then((m) => ({
		default: m.SandboxScriptButtonsBar,
	})),
);
const LazyCanonCursorBar = lazy(() =>
	import("../features/canon/CanonCursorBar").then((m) => ({
		default: m.CanonCursorBar,
	})),
);

export interface ComposerAttachment {
	readonly id: string;
	readonly name: string;
	readonly mimeType: string;
	readonly dataUrl: string;
}

export interface QueuedTurnMessage {
	readonly id: string;
	readonly text: string;
	readonly sendKind: ComposerSendKind;
	readonly oocNote: string;
}

export interface NextPlayComposerProps {
	readonly storyId?: string;
	readonly cardId?: string | null;
	readonly active?: boolean;
	readonly canonEnabled?: boolean;
	readonly canonInfo?: CanonDirectionView | null;
	readonly headNodeId?: string | null;
	readonly onCanonUpdated?: () => void;
	readonly quickRepliesVersion?: number;
	readonly composerStore: ComposerStore;
	readonly streamingStore: StreamingStore;
	readonly turnMode: WritingMode;
	readonly isMobile: boolean;
	readonly queuedMessage: QueuedTurnMessage | null;
	readonly onSend: (payload: {
		readonly text: string;
		readonly sendKind: ComposerSendKind;
		readonly oocNote: string;
		readonly attachments: readonly ComposerAttachment[];
	}) => void;
	readonly onQueue: (payload: QueuedTurnMessage) => void;
	readonly onCancelQueue: () => void;
	readonly onSteer: (text: string) => void;
	readonly onStop: () => void;
	readonly onPush: (push: TurnPushKind) => void;
	readonly onChangeMode: (mode: WritingMode) => void;
	readonly onOpenWorkbench: () => void;
	readonly onOpenAssistant?: (prompt?: string) => void;
	readonly impersonateFetch?: typeof fetch;
}

/**
 * 隔离写作台组件（D4 / U4 / U10）：
 * 仅订阅 `composerStore` 与粗粒度流式状态；支持 Queue、规划/深度 Steer、语音听写、多模态附件与「替我写一句」Impersonate 流式代笔。
 */
export const NextPlayComposer = memo(function NextPlayComposer({
	storyId = "",
	cardId = null,
	active = true,
	canonEnabled = false,
	canonInfo = null,
	headNodeId = null,
	onCanonUpdated,
	quickRepliesVersion = 0,
	composerStore,
	streamingStore,
	turnMode,
	isMobile,
	queuedMessage,
	onSend,
	onQueue,
	onCancelQueue,
	onSteer,
	onStop,
	onPush,
	onChangeMode,
	onOpenWorkbench,
	onOpenAssistant,
	impersonateFetch,
}: NextPlayComposerProps) {
	const toast = useToast();
	const sandboxHost = useStorySandboxHost();
	const draft = useSyncExternalStore(
		composerStore.subscribe,
		composerStore.getSnapshot,
		composerStore.getSnapshot,
	);
	const coarse = useSyncExternalStore(
		streamingStore.subscribeCoarse,
		streamingStore.getCoarseSnapshot,
		streamingStore.getCoarseSnapshot,
	);
	const generating = coarse !== null && coarse.error === null;
	const canSteer =
		generating &&
		(turnMode === "plan" || turnMode === "deep") &&
		coarse?.runId !== null;

	const [attachments, setAttachments] = useState<readonly ComposerAttachment[]>(
		[],
	);
	const [pushMenuOpen, setPushMenuOpen] = useState(false);
	const [listening, setListening] = useState(false);
	const [impersonating, setImpersonating] = useState(false);
	const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
	const impersonateAbortRef = useRef<AbortController | null>(null);
	const attachSeqRef = useRef(0);
	const { routeCommand, submitText } = useComposerCommand({
		...draft,
		storyId,
		composerStore,
		generating,
		attachments,
		onSend,
		onQueue,
		onPush,
		onOpenAssistant,
		onCommandSent: () => setAttachments([]),
		onDraftSent: () => {
			composerStore.clear();
			setAttachments([]);
		},
	});

	useEffect(() => {
		return () => {
			impersonateAbortRef.current?.abort();
			impersonateAbortRef.current = null;
		};
	}, []);

	const appendFiles = useCallback(
		async (files: readonly File[]) => {
			const next: ComposerAttachment[] = [];
			for (const file of files) {
				if (next.length + attachments.length >= 4) break;
				try {
					const dataUrl = await readFileAsDataUrl(file);
					next.push({
						id: `att-${++attachSeqRef.current}`,
						name: file.name || "剪贴板附件",
						mimeType: file.type || "application/octet-stream",
						dataUrl,
					});
				} catch {
					toast(`无法读取附件「${file.name}」`);
				}
			}
			if (next.length > 0) setAttachments((prev) => [...prev, ...next]);
		},
		[attachments.length, toast],
	);

	const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
		const list = event.target.files ? [...event.target.files] : [];
		event.target.value = "";
		if (list.length > 0) void appendFiles(list);
	};

	const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const files: File[] = [];
		for (const item of event.clipboardData.items) {
			if (item.kind === "file") {
				const file = item.getAsFile();
				if (file) files.push(file);
			}
		}
		if (files.length > 0) void appendFiles(files);
	};

	const handleToggleVoice = () => {
		if (listening && recognitionRef.current !== null) {
			recognitionRef.current.stop();
			setListening(false);
			return;
		}
		const Ctor = getSpeechRecognitionCtor();
		if (Ctor === null) {
			toast("当前浏览器不支持语音听写（SpeechRecognition）");
			return;
		}
		const rec = new Ctor();
		rec.lang = "zh-CN";
		rec.interimResults = false;
		rec.maxAlternatives = 1;
		rec.onresult = (event) => {
			const transcript = event.results[0]?.[0]?.transcript?.trim() ?? "";
			if (transcript) {
				const current = composerStore.getSnapshot().text;
				composerStore.setText(
					current ? `${current} ${transcript}` : transcript,
				);
			}
		};
		rec.onerror = () => setListening(false);
		rec.onend = () => setListening(false);
		recognitionRef.current = rec;
		setListening(true);
		rec.start();
	};

	const handleImpersonate = async () => {
		if (impersonating) {
			impersonateAbortRef.current?.abort();
			impersonateAbortRef.current = null;
			setImpersonating(false);
			return;
		}
		if (!storyId || generating) return;
		const controller = new AbortController();
		impersonateAbortRef.current = controller;
		setImpersonating(true);
		const hint = composerStore.getSnapshot().text.trim();
		try {
			await streamImpersonateDraft(
				storyId,
				{ anchorNodeId: headNodeId, draftHint: hint.length > 0 ? hint : null },
				{
					signal: controller.signal,
					fetchImpl: impersonateFetch,
					onDelta: (text) => composerStore.setText(text),
				},
			);
		} catch (err) {
			if (!isAbortError(err)) {
				toast(err instanceof Error ? err.message : "替我写一句失败");
			}
		} finally {
			if (impersonateAbortRef.current === controller) {
				impersonateAbortRef.current = null;
			}
			setImpersonating(false);
		}
	};

	const submitOrQueue = () => {
		const text = draft.text.trim();
		if (!text && attachments.length === 0) return;
		void submitText(text);
	};

	const submitSteer = async () => {
		const text = draft.text.trim();
		if (!canSteer || !text || (await routeCommand(text))) return;
		onSteer(text);
		composerStore.clear();
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
			event.preventDefault();
			if (canSteer) void submitSteer();
			else void submitOrQueue();
			return;
		}
		if (event.key === "Enter" && !event.shiftKey && !isMobile) {
			event.preventDefault();
			void submitOrQueue();
		}
	};

	const hasCanonBinding =
		canonInfo !== null || (Boolean(storyId) && hasLocalCanonCursor(storyId));

	return (
		<section
			className="next-composer-wrap"
			aria-label="写作台"
			data-testid={NEXT_TESTIDS.composer}
		>
			<div className="next-composer-inner">
				{canonEnabled && hasCanonBinding && storyId ? (
					<Suspense fallback={null}>
						<LazyCanonCursorBar
							storyId={storyId}
							headNodeId={headNodeId}
							canonInfo={canonInfo}
							active={active}
							onCanonUpdated={onCanonUpdated}
						/>
					</Suspense>
				) : null}
				<NextQuickReplyBar
					storyId={storyId}
					cardId={cardId}
					active={active}
					refreshKey={quickRepliesVersion}
					generating={generating}
					composerStore={composerStore}
					onSend={(text) =>
						onSend({
							text,
							sendKind: draft.sendKind,
							oocNote: draft.oocNote.trim(),
							attachments: [],
						})
					}
					onQueue={(text) =>
						onQueue({
							id: `q-${Date.now()}`,
							text,
							sendKind: draft.sendKind,
							oocNote: draft.oocNote.trim(),
						})
					}
					onPush={onPush}
					onOpenAssistant={onOpenAssistant}
				/>
				{sandboxHost.enabled && sandboxHost.scriptButtons.length > 0 ? (
					<Suspense fallback={null}>
						<LazySandboxScriptButtonsBar />
					</Suspense>
				) : null}

				{queuedMessage !== null ? (
					<div className="next-row">
						<span
							className="next-queue-chip"
							data-testid={NEXT_TESTIDS.composerQueueChip}
						>
							<span>待发墨签：{queuedMessage.text.slice(0, 36)}</span>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								style={{ minHeight: "24px", padding: "0 6px" }}
								aria-label="取消待发墨签"
								data-testid={NEXT_TESTIDS.composerQueueCancelBtn}
								onClick={onCancelQueue}
							>
								×
							</button>
						</span>
					</div>
				) : null}

				{attachments.length > 0 ? (
					<div
						className="next-row"
						data-testid={NEXT_TESTIDS.composerAttachList}
					>
						{attachments.map((att) => (
							<span key={att.id} className="next-badge">
								{att.name}
								<button
									type="button"
									className="next-btn next-btn-ghost"
									style={{ minHeight: "20px", padding: "0 4px" }}
									aria-label={`移除附件 ${att.name}`}
									onClick={() =>
										setAttachments((prev) =>
											prev.filter((item) => item.id !== att.id),
										)
									}
								>
									×
								</button>
							</span>
						))}
					</div>
				) : null}

				{draft.sendKind === "note" ? (
					<input
						type="text"
						className="next-input"
						placeholder="附带本轮 OOC 导演说明（不写入楼层原文）"
						value={draft.oocNote}
						onChange={(event) => composerStore.setOocNote(event.target.value)}
					/>
				) : null}

				<div className="next-composer-row">
					<button
						type="button"
						className="next-btn next-btn-touch"
						aria-label="打开世界工作台"
						data-testid={NEXT_TESTIDS.composerWorldBtn}
						onClick={onOpenWorkbench}
					>
						世界
					</button>

					<textarea
						className="next-textarea"
						rows={2}
						placeholder={
							generating
								? canSteer
									? "Enter 排入下一轮，Ctrl+Enter 即时引导当前规划…"
									: "正在落笔… Enter 可将下句排入待发队列"
								: "写下你的行动、对白或场外说明…"
						}
						value={draft.text}
						onChange={(event) => composerStore.setText(event.target.value)}
						onKeyDown={handleKeyDown}
						onPaste={handlePaste}
						data-testid={NEXT_TESTIDS.composerTextarea}
					/>

					{generating ? (
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.composerStopBtn}
							onClick={onStop}
						>
							停下
						</button>
					) : null}

					{canSteer ? (
						<button
							type="button"
							className="next-btn"
							disabled={!draft.text.trim()}
							data-testid={NEXT_TESTIDS.composerSteerBtn}
							onClick={submitSteer}
						>
							引导
						</button>
					) : null}

					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={!draft.text.trim() && attachments.length === 0}
						data-testid={NEXT_TESTIDS.composerSendBtn}
						onClick={submitOrQueue}
					>
						{generating ? "排队" : "发送"}
					</button>
				</div>

				<div className="next-composer-bar">
					<div className="next-composer-tools">
						<select
							aria-label="写法"
							className="next-select"
							style={{ width: "auto" }}
							value={turnMode}
							data-testid={NEXT_TESTIDS.composerModeSelect}
							onChange={(e) => onChangeMode(e.target.value as WritingMode)}
						>
							<option value="fast">快速</option>
							<option value="plan">规划</option>
							<option value="deep">深度</option>
						</select>

						<select
							aria-label="发言类型"
							className="next-select"
							style={{ width: "auto" }}
							value={draft.sendKind}
							data-testid={NEXT_TESTIDS.composerSendKindSelect}
							onChange={(e) =>
								composerStore.setSendKind(e.target.value as ComposerSendKind)
							}
						>
							<option value="ic">对话</option>
							<option value="ooc">OOC</option>
							<option value="note">对话 + OOC</option>
						</select>

						<div style={{ position: "relative" }}>
							<button
								type="button"
								className="next-btn"
								disabled={generating}
								data-testid={NEXT_TESTIDS.composerContinueBtn}
								onClick={() => setPushMenuOpen((prev) => !prev)}
							>
								继续生成 ▾
							</button>
							{pushMenuOpen ? (
								<div
									className="next-popover"
									style={{ bottom: "42px", left: 0, position: "absolute" }}
								>
									<div className="next-stack">
										{PUSH_OPTIONS.map(([kind, label]) => (
											<button
												key={kind}
												type="button"
												className="next-btn next-btn-ghost"
												onClick={() => {
													setPushMenuOpen(false);
													onPush(kind);
												}}
											>
												{label}
											</button>
										))}
									</div>
								</div>
							) : null}
						</div>

						<button
							type="button"
							className={
								impersonating ? "next-btn next-btn-primary" : "next-btn"
							}
							disabled={generating || !storyId}
							aria-busy={impersonating}
							data-testid={NEXT_TESTIDS.composerImpersonateBtn}
							onClick={() => void handleImpersonate()}
						>
							{impersonating ? "停止代笔" : "替我写一句"}
						</button>
					</div>

					<div className="next-composer-tools">
						<button
							type="button"
							className={listening ? "next-btn next-btn-primary" : "next-btn"}
							aria-pressed={listening}
							aria-label="语音输入"
							data-testid={NEXT_TESTIDS.composerVoiceBtn}
							onClick={handleToggleVoice}
						>
							{listening ? "停止听写" : "语音"}
						</button>
						<label className="next-btn">
							附件
							<input
								type="file"
								accept="image/*,text/*"
								multiple
								hidden
								data-testid={NEXT_TESTIDS.composerAttachInput}
								onChange={handleFileChange}
							/>
						</label>
					</div>
				</div>
			</div>
		</section>
	);
});
