import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SandboxScriptButtonsBar } from "../sandbox/StorySandboxChrome";
import "./w0-wiring.css";
import {
	PlayComposerQuickBar,
	PlayComposerSlashMenu,
	type SlashMenuItem,
	buildBuiltinSlashItems,
} from "./PlayComposerCommands";
import {
	InlineOocPreviewBar,
	PlayComposerMentionMenu,
	PlayComposerReinjectBar,
	extractInlineOoc,
	useComposerMentions,
} from "./PlayComposerMentions";
import { PlayComposerMorePanel } from "./PlayComposerMorePanel";
import {
	PlayComposerPushSplit,
	PlayComposerSuggestions,
} from "./PlayComposerPushBar";
import type { PlaySearchMode } from "./PlaySearchBar";
import { TtsMiniBar } from "./TtsMiniBar";
import { useOverlayEscape } from "./overlay-stack";
import {
	type QuickCommand,
	TURN_MODE_GUIDE,
	composerPlaceholder,
	isTouchPrimary,
	loadQuickCommands,
	loadQuickCommandsOpen,
	loadTurnModeGuideHidden,
	saveQuickCommands,
	saveQuickCommandsOpen,
	saveTurnModeGuideHidden,
} from "./play-composer-model";
import { type Mode, STEP_LABEL } from "./play-session-types";
import { formatTokens, isImeComposing, useToast } from "./ui";
import type { FloorTtsStore } from "./useFloorTts";
import type { PlaySession } from "./usePlaySession";

export {
	DEFAULT_QUICK_COMMANDS,
	ESCAPE_ABORT_OVERLAY_SELECTOR,
	QUICK_COMMANDS_KEY,
	QUICK_COMMANDS_OPEN_KEY,
	TURN_MODE_GUIDE,
	TURN_MODE_GUIDE_HIDDEN_KEY,
	type QuickCommand,
	composerPlaceholder,
	loadQuickCommands,
	loadTurnModeGuideHidden,
	saveQuickCommands,
	saveTurnModeGuideHidden,
	shouldAbortOnEscape,
	turnModeGuideHiddenKey,
} from "./play-composer-model";

export function PlayComposer({
	storyId,
	session,
	active = true,
	ttsStore,
	onOpenSearch,
	onOpenReadPrefs,
	onToggleZen,
	onQuickConnectModel,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
	readonly active?: boolean;
	readonly ttsStore?: FloorTtsStore;
	readonly onOpenSearch?: (mode: PlaySearchMode) => void;
	readonly onOpenReadPrefs?: () => void;
	readonly onToggleZen?: () => void;
	readonly onQuickConnectModel?: () => void;
}) {
	const toast = useToast();
	const [moreOpen, setMoreOpen] = useState(false);
	const [pushMenu, setPushMenu] = useState(false);
	const [optsCollapsed, setOptsCollapsed] = useState(false);
	const [jumpTo, setJumpTo] = useState("");
	const [fromHere, setFromHere] = useState("");
	const [slashIdx, setSlashIdx] = useState(0);
	const [slashDismissed, setSlashDismissed] = useState(false);
	const [cursorPos, setCursorPos] = useState(0);
	const [tallEditor, setTallEditor] = useState(false);
	const [quickOpen, setQuickOpen] = useState<boolean>(loadQuickCommandsOpen);
	const [quickCommands, setQuickCommands] =
		useState<readonly QuickCommand[]>(loadQuickCommands);
	const [quickManage, setQuickManage] = useState(false);
	const [editingQcId, setEditingQcId] = useState<string | null>(null);
	const [qcLabel, setQcLabel] = useState("");
	const [qcText, setQcText] = useState("");
	const [qcMode, setQcMode] = useState<"ic" | "ooc">("ooc");
	const [qcAutoSend, setQcAutoSend] = useState(false);
	const [modeGuideHiddenByMode, setModeGuideHiddenByMode] = useState<
		Partial<Record<Mode, boolean>>
	>(() => ({
		plan: loadTurnModeGuideHidden("plan"),
		deep: loadTurnModeGuideHidden("deep"),
	}));
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const composingRef = useRef(false);
	const compositionEndAtRef = useRef(0);

	const isGuardComposing = (
		event: Parameters<typeof isImeComposing>[0],
	): boolean =>
		isImeComposing(event) ||
		composingRef.current ||
		(event.key === "Enter" && Date.now() - compositionEndAtRef.current < 40);

	const toggleModeGuide = useCallback((targetMode: Mode, hidden: boolean) => {
		setModeGuideHiddenByMode((prev) => ({ ...prev, [targetMode]: hidden }));
		saveTurnModeGuideHidden(targetMode, hidden);
	}, []);

	const toggleQuickOpen = useCallback((forced?: boolean) => {
		setQuickOpen((prev) => {
			const next = forced ?? !prev;
			saveQuickCommandsOpen(next);
			if (!next) {
				setQuickManage(false);
				setEditingQcId(null);
			}
			return next;
		});
	}, []);

	const updateQuickCommands = (next: readonly QuickCommand[]) => {
		setQuickCommands(next);
		saveQuickCommands(next);
	};

	const resetQuickDraft = () => {
		setEditingQcId(null);
		setQcLabel("");
		setQcText("");
		setQcMode("ooc");
		setQcAutoSend(false);
	};

	const startEditQuickCommand = (cmd: QuickCommand) => {
		setEditingQcId(cmd.id);
		setQcLabel(cmd.label);
		setQcText(cmd.text);
		setQcMode(cmd.mode);
		setQcAutoSend(cmd.autoSend);
	};

	const {
		actions,
		busy,
		text,
		setText,
		sendKind,
		setSendKind,
		oocNote,
		setOocNote,
		lastId,
		lastAssistant,
		streaming,
		abort,
		step,
		setStep,
		directions,
		loadDirections,
		canon,
		mode,
		notesOn,
		setNotesOn,
		switchView,
		once,
		setOnce,
		cmpRef,
	} = session;

	const replaceMentionRange = useCallback(
		(start: number, end: number) => {
			setText((prev) => `${prev.slice(0, start)}${prev.slice(end)}`);
			setCursorPos(start);
			requestAnimationFrame(() => {
				const el = textareaRef.current;
				if (el !== null) {
					el.focus();
					el.setSelectionRange(start, start);
				}
			});
		},
		[setText],
	);

	const mentions = useComposerMentions({
		storyId,
		dock: session.dock.data,
		dockTick: session.dockTick,
		nodes: session.nodes,
		metaById: session.metaById,
		busy,
		text,
		cursorPos,
		onReplaceRange: replaceMentionRange,
	});

	const contextBreakdown = session.context.data?.breakdown;
	const contextTotal = contextBreakdown?.totalTokens;
	const contextBudget = contextBreakdown?.budgetTokens;

	const inlineOoc = useMemo(
		() => (sendKind === "ooc" ? null : extractInlineOoc(text)),
		[sendKind, text],
	);

	const runQuickCommand = useCallback(
		(cmd: QuickCommand, opts?: { readonly replaceText?: boolean }) => {
			if (cmd.autoSend && !busy) {
				if (opts?.replaceText === true) setText("");
				if (cmd.mode === "ooc") {
					session.send(cmd.text, null, {
						turnKind: "director_cue",
						oocDirective: cmd.text,
					});
				} else {
					session.send(cmd.text, null);
				}
				return;
			}
			setSendKind(cmd.mode);
			setText((prev) =>
				opts?.replaceText === true || prev.trim() === ""
					? cmd.text
					: `${prev.trimEnd()}\n${cmd.text}`,
			);
			textareaRef.current?.focus();
		},
		[busy, session, setSendKind, setText],
	);

	const saveQuickCommand = () => {
		const label = qcLabel.trim();
		const body = qcText.trim();
		if (label === "" || body === "") return;
		if (editingQcId !== null) {
			updateQuickCommands(
				quickCommands.map((item) =>
					item.id === editingQcId
						? {
								...item,
								label,
								text: body,
								mode: qcMode,
								autoSend: qcAutoSend,
							}
						: item,
				),
			);
			resetQuickDraft();
			toast(`已更新快捷指令「${label}」`);
			return;
		}
		const next: QuickCommand = {
			id: `qc-${Date.now().toString(36)}`,
			label,
			text: body,
			mode: qcMode,
			autoSend: qcAutoSend,
		};
		updateQuickCommands([...quickCommands, next]);
		resetQuickDraft();
		toast(`已添加快捷指令「${label}」`);
	};

	const slashNeedle =
		!busy && !slashDismissed && /^\/[^\s/]*$/.test(text)
			? text.slice(1).toLowerCase()
			: null;

	const slashItems = useMemo<readonly SlashMenuItem[]>(() => {
		if (slashNeedle === null) return [];
		const all: SlashMenuItem[] = [
			...buildBuiltinSlashItems({
				hasLastAssistant: lastAssistant !== undefined,
				step,
				setSendKind,
				setText,
				focusTextarea: () => textareaRef.current?.focus(),
				sendPush: (content, nextStep) => session.send(content, nextStep),
				openWhy: () => session.setWhyOpen(true),
				sceneControl: session.sceneControl,
				toggleQuickOpen,
				openTree: () => session.setTreeOpen(true),
				onOpenSearch,
				onToggleZen,
				onOpenReadPrefs,
			}),
			...quickCommands.map((cmd) => ({
				key: `quick:${cmd.id}`,
				cmd: `/${cmd.label}`,
				label: cmd.mode === "ooc" ? "快捷 · OOC" : "快捷 · 对话",
				hint: cmd.text.length > 36 ? `${cmd.text.slice(0, 36)}…` : cmd.text,
				searchText: `${cmd.label} ${cmd.text}`.toLowerCase(),
				run: () => runQuickCommand(cmd, { replaceText: true }),
			})),
		];
		return slashNeedle === ""
			? all
			: all.filter(
					(item) =>
						item.cmd.slice(1).toLowerCase().includes(slashNeedle) ||
						item.label.toLowerCase().includes(slashNeedle) ||
						(item.searchText?.includes(slashNeedle) ?? false),
				);
	}, [
		slashNeedle,
		setSendKind,
		setText,
		session,
		step,
		lastAssistant,
		onOpenSearch,
		onToggleZen,
		onOpenReadPrefs,
		toggleQuickOpen,
		quickCommands,
		runQuickCommand,
	]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 输入变化时重置斜杠菜单高亮项
	useEffect(() => {
		setSlashIdx(0);
	}, [slashNeedle]);

	const sendWithKind = () => {
		if (!busy && session.needsModel && onQuickConnectModel !== undefined) {
			onQuickConnectModel();
			return;
		}
		if (busy) {
			session.submit();
			return;
		}
		if (text.trim() === "") {
			session.submit();
			return;
		}
		if (sendKind === "ooc") {
			const sent = session.submit({
				turnKind: "director_cue",
				oocDirective: text.trim(),
			});
			if (sent) setSendKind("ic");
			return;
		}
		if (sendKind === "note") {
			const mergedOoc = [oocNote.trim(), inlineOoc?.ooc ?? ""]
				.filter(Boolean)
				.join("；");
			if (inlineOoc?.hasInlineOoc) {
				const rawText = text;
				setText("");
				setOocNote("");
				setSendKind("ic");
				session.send(inlineOoc.isPureOoc ? mergedOoc : inlineOoc.prose, null, {
					turnKind: inlineOoc.isPureOoc ? "director_cue" : "normal",
					oocDirective: mergedOoc,
					restoreText: rawText,
				});
				return;
			}
			const note = oocNote.trim();
			const sent = session.submit(
				note === "" ? undefined : { turnKind: "normal", oocDirective: note },
			);
			if (sent) {
				setOocNote("");
				setSendKind("ic");
			}
			return;
		}
		if (inlineOoc?.hasInlineOoc) {
			const rawText = text;
			setText("");
			session.send(
				inlineOoc.isPureOoc ? inlineOoc.ooc : inlineOoc.prose,
				null,
				{
					turnKind: inlineOoc.isPureOoc ? "director_cue" : "normal",
					oocDirective: inlineOoc.ooc,
					restoreText: rawText,
				},
			);
			return;
		}
		session.submit();
	};

	// 为不支持 CSS field-sizing: content 的浏览器（如 Firefox / 旧 Safari）同步输入框高度。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 输入文本或展开态变化时同步高度
	useEffect(() => {
		const el = textareaRef.current;
		if (el === null) return;
		el.style.height = "auto";
		const maxH = tallEditor
			? Math.min(460, Math.round(window.innerHeight * 0.56))
			: Math.min(200, Math.round(window.innerHeight * 0.32));
		el.style.height = `${Math.min(el.scrollHeight, maxH)}px`;
	}, [text, tallEditor]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部菜单态
	useEffect(() => {
		setPushMenu(false);
		setMoreOpen(false);
		setJumpTo("");
		setFromHere("");
	}, [storyId]);

	useEffect(() => {
		if (busy) setPushMenu(false);
	}, [busy]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 楼层推进或切换故事后预加载推进方向建议
	useEffect(() => {
		return loadDirections();
	}, [loadDirections, lastId]);

	useEffect(() => {
		if (!pushMenu) return;
		return loadDirections();
	}, [pushMenu, loadDirections]);

	useEffect(() => {
		if (!active) {
			setPushMenu(false);
			setMoreOpen(false);
		}
	}, [active]);

	useOverlayEscape(
		"play-composer-popovers",
		active && (pushMenu || moreOpen),
		() => {
			if (pushMenu) setPushMenu(false);
			else setMoreOpen(false);
		},
		"popover",
	);

	useOverlayEscape(
		"play-composer-abort",
		active && busy && !pushMenu && !moreOpen,
		() => {
			if (composingRef.current) return;
			const activeEl = document.activeElement;
			if (
				activeEl instanceof HTMLElement &&
				(activeEl.matches("input, select") || activeEl.isContentEditable)
			) {
				return;
			}
			abort.current?.abort();
		},
		"stream",
	);

	useEffect(() => {
		if (!active || (!pushMenu && !moreOpen)) return;
		const onOutsideClick = (event: MouseEvent) => {
			const target = event.target instanceof HTMLElement ? event.target : null;
			if (target === null) return;
			const path =
				typeof event.composedPath === "function" ? event.composedPath() : [];
			if (
				pushMenu &&
				target.closest(".pushsplit") === null &&
				!path.some(
					(node) =>
						node instanceof HTMLElement && node.classList.contains("pushsplit"),
				)
			) {
				setPushMenu(false);
			}
			if (
				moreOpen &&
				target.closest(".cmp") === null &&
				!path.some(
					(node) =>
						node instanceof HTMLElement && node.classList.contains("cmp"),
				)
			) {
				setMoreOpen(false);
			}
		};
		window.addEventListener("click", onOutsideClick);
		return () => {
			window.removeEventListener("click", onOutsideClick);
		};
	}, [active, pushMenu, moreOpen]);

	return (
		/* 输入台里的按钮不抢走输入框的焦点：手机键盘不收起，打字时收起的导航也不会
		   在按下与松开之间弹回来，让点击落空。键盘的 Tab 照常能聚焦按钮。 */
		<div
			className="cmp"
			ref={cmpRef}
			data-busy={busy ? "" : undefined}
			data-more-open={moreOpen ? "true" : undefined}
			onMouseDown={(event) => {
				if (
					event.target instanceof HTMLElement &&
					event.target.closest("button") !== null
				) {
					const active = document.activeElement;
					if (active instanceof HTMLElement && active.isContentEditable) {
						active.blur();
					}
					event.preventDefault();
				}
			}}
		>
			{session.showJumpBottom ? (
				<button
					type="button"
					className="btn sm jump-bottom"
					onClick={session.scrollToBottom}
				>
					↓ 回到最新
				</button>
			) : null}
			<div className="cmp-inner">
				{contextTotal !== undefined &&
				contextBudget !== undefined &&
				contextBudget > 0 ? (
					<div
						className="w0-inline-status w0-composer-budget"
						title="上一楼实际编译的上下文用量"
					>
						<span>上下文 {formatTokens(contextTotal)}</span>
						<span>/ {formatTokens(contextBudget)}</span>
						<meter
							min={0}
							max={contextBudget}
							value={Math.min(contextTotal, contextBudget)}
							aria-label="上下文预算用量"
						/>
					</div>
				) : null}
				{session.replayNotice !== null ? (
					<output className="w0-replay-notice">
						<span>{session.replayNotice.message}</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => {
								session.dismissReplayNotice();
								void session.refresh();
								session.setDockTick((value) => value + 1);
							}}
						>
							等待并刷新
						</button>
						{session.replayNotice.kind === "conflict" && busy ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => abort.current?.abort()}
							>
								停下当前回复
							</button>
						) : null}
						{session.replayNotice.kind === "no-client" &&
						onQuickConnectModel !== undefined ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={onQuickConnectModel}
							>
								配置模型
							</button>
						) : null}
						<button
							type="button"
							className="btn ghost sm"
							aria-label="关闭提示"
							onClick={session.dismissReplayNotice}
						>
							×
						</button>
					</output>
				) : null}
				{ttsStore !== undefined ? <TtsMiniBar store={ttsStore} /> : null}
				{!busy &&
				(actions.length > 0 ||
					(text.trim() === "" && directions.length > 0)) ? (
					<PlayComposerSuggestions
						text={text}
						actions={actions}
						directions={directions}
						lastId={lastId}
						step={step}
						collapsed={optsCollapsed}
						onToggleCollapsed={() => setOptsCollapsed((v) => !v)}
						onSendDirection={(content, nextStep) =>
							session.send(content, nextStep)
						}
						onSendAction={(action) => session.send(action, null)}
						onEditText={(value) => {
							setText(value);
							textareaRef.current?.focus();
						}}
					/>
				) : null}
				{quickOpen ? (
					<PlayComposerQuickBar
						quickCommands={quickCommands}
						quickManage={quickManage}
						editingQcId={editingQcId}
						qcLabel={qcLabel}
						qcText={qcText}
						qcMode={qcMode}
						qcAutoSend={qcAutoSend}
						onRunCommand={runQuickCommand}
						onStartEdit={startEditQuickCommand}
						onDeleteCommand={(cmd) => {
							if (editingQcId === cmd.id) resetQuickDraft();
							updateQuickCommands(quickCommands.filter((c) => c.id !== cmd.id));
						}}
						onToggleManage={() =>
							setQuickManage((v) => {
								if (v) resetQuickDraft();
								return !v;
							})
						}
						onQcLabelChange={setQcLabel}
						onQcTextChange={setQcText}
						onQcModeChange={setQcMode}
						onQcAutoSendChange={setQcAutoSend}
						onSaveCommand={saveQuickCommand}
						onResetDraft={resetQuickDraft}
						onCloseManage={() => {
							resetQuickDraft();
							setQuickManage(false);
						}}
						onRestoreDefaults={(defaults) => {
							resetQuickDraft();
							updateQuickCommands(defaults);
							toast("已恢复默认快捷指令");
						}}
					/>
				) : null}
				<SandboxScriptButtonsBar />
				<div
					className="cmp-card"
					data-more={moreOpen ? "true" : undefined}
					data-tall={tallEditor ? "true" : undefined}
				>
					<PlayComposerSlashMenu
						items={slashItems}
						activeIndex={slashIdx}
						onHoverIndex={setSlashIdx}
					/>
					<PlayComposerMentionMenu
						items={mentions.items}
						activeIndex={mentions.activeIdx}
						onHoverIndex={mentions.setActiveIdx}
						onPick={(item) => void mentions.pickCandidate(item)}
					/>
					<PlayComposerReinjectBar
						items={mentions.reinjects}
						onRemove={(id) => void mentions.removeReinject(id)}
					/>
					{inlineOoc !== null ? (
						<InlineOocPreviewBar parsed={inlineOoc} />
					) : null}
					{TURN_MODE_GUIDE[mode] !== undefined &&
					modeGuideHiddenByMode[mode] !== true ? (
						<div className="cmp-mode-hint" data-testid="turn-mode-hint">
							<span>{TURN_MODE_GUIDE[mode]}</span>
							<button
								type="button"
								className="btn ghost sm"
								aria-label="收起写法说明"
								onClick={() => toggleModeGuide(mode, true)}
							>
								收起
							</button>
						</div>
					) : null}
					{sendKind === "ooc" ? (
						<output className="cmp-ooc-badge">
							<span>OOC 模式（仅向模型补充说明，不写入剧情历史）</span>
							<button
								type="button"
								className="btn ghost sm"
								aria-label="切回对话模式"
								onClick={() => setSendKind("ic")}
							>
								切回对话 ×
							</button>
						</output>
					) : null}
					{sendKind === "note" ? (
						<div className="cmp-note-row">
							<input
								className="v4in"
								aria-label="本轮 OOC 说明"
								placeholder="本轮 OOC 说明（不写入剧情历史，可选）"
								value={oocNote}
								onChange={(event) => setOocNote(event.target.value)}
								onCompositionStart={() => {
									composingRef.current = true;
								}}
								onCompositionEnd={() => {
									composingRef.current = false;
									compositionEndAtRef.current = Date.now();
								}}
								onKeyDown={(event) => {
									if (event.key === "Enter" && !isGuardComposing(event)) {
										event.preventDefault();
										textareaRef.current?.focus();
									}
								}}
							/>
						</div>
					) : null}
					<div className="say">
						<button
							type="button"
							className="btn ghost cmp-plus-btn"
							aria-label="本轮选项"
							title="本轮开关、场景切换与批注工具"
							aria-expanded={moreOpen}
							data-has-active={
								Object.keys(once).length > 0 || notesOn || quickOpen
									? "true"
									: undefined
							}
							onClick={() => setMoreOpen((value) => !value)}
						>
							＋
						</button>
						<textarea
							ref={textareaRef}
							rows={1}
							aria-label="输入行动或对话"
							title="Enter 发送，Shift+Enter 换行"
							value={text}
							placeholder={composerPlaceholder({
								busy,
								streamingMode: streaming?.mode ?? null,
								hasRunId: streaming?.runId != null,
								sendKind,
							})}
							onCompositionStart={() => {
								composingRef.current = true;
							}}
							onCompositionEnd={() => {
								composingRef.current = false;
								compositionEndAtRef.current = Date.now();
							}}
							onChange={(event) => {
								setSlashDismissed(false);
								setText(event.target.value);
								setCursorPos(
									event.target.selectionStart ?? event.target.value.length,
								);
							}}
							onClick={(event) => {
								setCursorPos(
									event.currentTarget.selectionStart ??
										event.currentTarget.value.length,
								);
							}}
							onKeyUp={(event) => {
								setCursorPos(
									event.currentTarget.selectionStart ??
										event.currentTarget.value.length,
								);
							}}
							onKeyDown={(event) => {
								if (isGuardComposing(event)) return;
								if (mentions.items.length > 0) {
									if (event.key === "ArrowDown") {
										event.preventDefault();
										mentions.setActiveIdx(
											(value) => (value + 1) % mentions.items.length,
										);
										return;
									}
									if (event.key === "ArrowUp") {
										event.preventDefault();
										mentions.setActiveIdx(
											(value) =>
												(value - 1 + mentions.items.length) %
												mentions.items.length,
										);
										return;
									}
									if (event.key === "Enter" || event.key === "Tab") {
										event.preventDefault();
										const picked = mentions.items[mentions.activeIdx];
										if (picked !== undefined) {
											void mentions.pickCandidate(picked);
										}
										return;
									}
									if (event.key === "Escape") {
										event.preventDefault();
										event.stopPropagation();
										mentions.dismiss();
										return;
									}
								}
								if (slashItems.length > 0) {
									if (event.key === "ArrowDown") {
										event.preventDefault();
										setSlashIdx((value) => (value + 1) % slashItems.length);
										return;
									}
									if (event.key === "ArrowUp") {
										event.preventDefault();
										setSlashIdx(
											(value) =>
												(value - 1 + slashItems.length) % slashItems.length,
										);
										return;
									}
									if (event.key === "Enter" || event.key === "Tab") {
										event.preventDefault();
										slashItems[slashIdx]?.run();
										return;
									}
									if (event.key === "Escape") {
										event.preventDefault();
										event.stopPropagation();
										setSlashDismissed(true);
										return;
									}
								}
								if (
									(event.ctrlKey || event.metaKey) &&
									!event.altKey &&
									(event.key.toLowerCase() === "b" ||
										event.key.toLowerCase() === "i")
								) {
									const el = textareaRef.current;
									if (el !== null) {
										event.preventDefault();
										const wrap = event.key.toLowerCase() === "b" ? "**" : "*";
										const start = el.selectionStart;
										const end = el.selectionEnd;
										const selected = text.slice(start, end);
										const next = `${text.slice(0, start)}${wrap}${selected}${wrap}${text.slice(end)}`;
										setText(next);
										requestAnimationFrame(() => {
											el.focus();
											el.setSelectionRange(
												start + wrap.length,
												end + wrap.length,
											);
										});
										return;
									}
								}
								if (
									event.key === "ArrowUp" &&
									text === "" &&
									!event.shiftKey &&
									!event.ctrlKey &&
									!event.metaKey
								) {
									const lastUser = [...session.nodes]
										.reverse()
										.find((item) => item.role === "user");
									if (lastUser !== undefined && lastUser.raw.trim() !== "") {
										event.preventDefault();
										setText(lastUser.raw);
										return;
									}
								}
								if (
									event.key === "Enter" &&
									!event.shiftKey &&
									!isTouchPrimary()
								) {
									event.preventDefault();
									if (text.trim() !== "") sendWithKind();
								}
							}}
						/>
					</div>
					<div className="cmp-bar-left">
						<fieldset className="send-kind" aria-label="输入模式">
							{(
								[
									["ic", "对话", "对话", "发送角色行动与对话，写入剧情历史"],
									["ooc", "OOC", "OOC", "向模型发送场外说明，不写入剧情历史"],
									[
										"note",
										"附注",
										"对话 + OOC",
										"发送对话的同时附带本轮场外说明",
									],
								] as const
							).map(([value, label, ariaLabel, hint]) => (
								<button
									key={value}
									type="button"
									className={
										sendKind === value ? "cmp-pill active" : "cmp-pill"
									}
									aria-label={ariaLabel}
									aria-pressed={sendKind === value}
									title={hint}
									onClick={() => setSendKind(value)}
								>
									{label}
								</button>
							))}
						</fieldset>
						{TURN_MODE_GUIDE[mode] !== undefined &&
						modeGuideHiddenByMode[mode] === true ? (
							<button
								type="button"
								className="btn ghost sm"
								aria-label="展开写法说明"
								title="查看当前写法说明"
								onClick={() => toggleModeGuide(mode, false)}
							>
								说明
							</button>
						) : null}
						{notesOn ? (
							<button
								type="button"
								className="cmp-pill active"
								aria-label="关闭侧边记录"
								title="侧边记录已开启（点击隐藏）"
								onClick={() => {
									setNotesOn(false);
									toast("已隐藏侧边记录");
								}}
							>
								侧注 · 开
							</button>
						) : null}
						{Object.keys(once).length > 0 ? (
							<button
								type="button"
								className="cmp-pill active"
								aria-label="查看本轮临时开关"
								onClick={() => setMoreOpen(true)}
							>
								本轮开关 · {Object.keys(once).length}
							</button>
						) : null}
					</div>
					<div className="cmp-cta">
						{text.length >= 120 ? (
							<span className="cmp-char-count num" aria-live="off">
								{text.length} 字
							</span>
						) : null}
						{text.length > 0 || tallEditor ? (
							<button
								type="button"
								className="btn ghost sm cmp-tall-btn"
								aria-label={tallEditor ? "收起长文编辑框" : "展开长文编辑框"}
								aria-pressed={tallEditor}
								title={tallEditor ? "收起编辑框" : "展开大编辑框"}
								onClick={() => setTallEditor((v) => !v)}
							>
								{tallEditor ? "⤡" : "⤢"}
							</button>
						) : null}
						{busy && text.trim() !== "" && streaming?.runId != null ? (
							<button
								type="button"
								className="btn gold sm"
								onClick={() => void session.steer()}
							>
								追加
							</button>
						) : null}
						{busy ? (
							<button
								type="button"
								className="btn stopbtn sm"
								aria-label="停下"
								aria-keyshortcuts="Escape"
								title="停下（Esc）"
								onClick={() => abort.current?.abort()}
							>
								停下
								<span className="kbd" aria-hidden="true">
									Esc
								</span>
							</button>
						) : text.trim() !== "" ? (
							<button
								type="button"
								className="btn gold sm"
								onClick={sendWithKind}
							>
								发送
							</button>
						) : streaming?.error != null ||
							session.nodes.at(-1)?.role === "user" ? (
							<button
								type="button"
								className="btn gold sm"
								title={
									streaming?.error != null
										? "重新为上一条消息生成回复，不会重复插入系统提示"
										: "为上一条发言生成回复"
								}
								onClick={() => {
									const tail = session.nodes.at(-1);
									if (tail?.role === "user") {
										session.setStreaming(null);
										session.retryNode(tail.id);
									} else if (streaming?.retry !== undefined) {
										streaming.retry();
									} else {
										session.setStreaming(null);
									}
								}}
							>
								{streaming?.error != null ? "重试上一轮" : "生成回复"}
							</button>
						) : (
							<PlayComposerPushSplit
								step={step}
								pushMenu={pushMenu}
								directions={directions}
								showDirectionsInMenu={optsCollapsed || text.trim() !== ""}
								canonBound={canon.data?.bound}
								onTogglePushMenu={() => setPushMenu((value) => !value)}
								onClosePushMenu={() => setPushMenu(false)}
								onSendPush={(content, nextStep) =>
									session.send(content, nextStep)
								}
								onAdvanceCanon={(count) => void session.advanceCanon(count)}
								onSelectStep={(value) => {
									setStep(value);
									setPushMenu(false);
									toast(`步长已切换为「${STEP_LABEL[value]}」`);
								}}
							/>
						)}
					</div>
					{moreOpen ? (
						<PlayComposerMorePanel
							switchView={switchView}
							once={once}
							onOnceChange={setOnce}
							hasLastAssistant={lastAssistant !== undefined}
							canonBound={canon.data?.bound}
							busy={busy}
							jumpTo={jumpTo}
							onJumpToChange={setJumpTo}
							fromHere={fromHere}
							onFromHereChange={setFromHere}
							onSceneControl={session.sceneControl}
							onJumpCanon={session.jumpCanon}
							notesOn={notesOn}
							onToggleNotes={() => {
								const next = !notesOn;
								setNotesOn(next);
								toast(next ? "已显示侧边记录" : "已隐藏侧边记录");
							}}
							quickOpen={quickOpen}
							onToggleQuick={() => toggleQuickOpen()}
						/>
					) : null}
				</div>
			</div>
		</div>
	);
}
