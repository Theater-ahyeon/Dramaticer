import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	PlayComposerQuickBar,
	PlayComposerSlashMenu,
	type SlashMenuItem,
	buildBuiltinSlashItems,
} from "./PlayComposerCommands";
import { PlayComposerMorePanel } from "./PlayComposerMorePanel";
import {
	PlayComposerPushSplit,
	PlayComposerSuggestions,
} from "./PlayComposerPushBar";
import type { PlaySearchMode } from "./PlaySearchBar";
import { TtsMiniBar } from "./TtsMiniBar";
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
	shouldAbortOnEscape,
} from "./play-composer-model";
import { type Mode, STEP_LABEL } from "./play-session-types";
import { getPlayTurnModeOptions } from "./turn-mode";
import { Seg, Tog, isImeComposing, useToast } from "./ui";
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
	ttsStore,
	onOpenSearch,
	onOpenReadPrefs,
	onToggleZen,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
	readonly ttsStore?: FloorTtsStore;
	readonly onOpenSearch?: (mode: PlaySearchMode) => void;
	readonly onOpenReadPrefs?: () => void;
	readonly onToggleZen?: () => void;
}) {
	const toast = useToast();
	const [moreOpen, setMoreOpen] = useState(false);
	const [pushMenu, setPushMenu] = useState(false);
	const [optsCollapsed, setOptsCollapsed] = useState(false);
	const [jumpTo, setJumpTo] = useState("");
	const [fromHere, setFromHere] = useState("");
	const [slashIdx, setSlashIdx] = useState(0);
	const [slashDismissed, setSlashDismissed] = useState(false);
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
		planModeEnabled,
		notesOn,
		setNotesOn,
		switchView,
		once,
		setOnce,
		cmpRef,
	} = session;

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
		if (!busy) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				!shouldAbortOnEscape({
					key: event.key,
					defaultPrevented: event.defaultPrevented,
					isComposing: isImeComposing(event) || composingRef.current,
					pushMenu,
					moreOpen,
					activeElement: document.activeElement,
					querySelector: (selector) => document.querySelector(selector),
				})
			) {
				return;
			}
			event.preventDefault();
			abort.current?.abort();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [busy, pushMenu, moreOpen, abort]);

	useEffect(() => {
		if (!pushMenu && !moreOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event) || composingRef.current) return;
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			setPushMenu(false);
			setMoreOpen(false);
		};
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
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("click", onOutsideClick);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("click", onOutsideClick);
		};
	}, [pushMenu, moreOpen]);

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
							title="写法、场景与本轮开关"
							aria-expanded={moreOpen}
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
							}}
							onKeyDown={(event) => {
								if (isGuardComposing(event)) return;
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
									["ic", "对话", "发送角色行动与对话，写入剧情历史"],
									["ooc", "OOC", "向模型发送场外说明，不写入剧情历史"],
									["note", "对话 + OOC", "发送对话的同时附带本轮场外说明"],
								] as const
							).map(([value, label, hint]) => (
								<button
									key={value}
									type="button"
									className={
										sendKind === value ? "cmp-pill active" : "cmp-pill"
									}
									aria-pressed={sendKind === value}
									title={hint}
									onClick={() => setSendKind(value)}
								>
									{label}
								</button>
							))}
						</fieldset>
						<Seg<Mode>
							small
							label="写法"
							value={mode}
							onChange={(value) => void session.changeMode(value)}
							options={getPlayTurnModeOptions(planModeEnabled)}
						/>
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
						<Tog
							pressed={notesOn}
							onChange={(next) => {
								setNotesOn(next);
								toast(next ? "已显示侧边记录" : "已隐藏侧边记录");
							}}
						>
							侧边记录
						</Tog>
						<button
							type="button"
							className={quickOpen ? "cmp-pill active" : "cmp-pill"}
							aria-expanded={quickOpen}
							aria-controls="quick-cmd-bar"
							title="展开或收起自定义常用快捷指令"
							onClick={() => toggleQuickOpen()}
						>
							快捷指令
						</button>
						<button
							type="button"
							className="btn ghost sm cmp-more-btn"
							aria-label="本轮选项"
							title="写法、场景与本轮开关"
							aria-expanded={moreOpen}
							onClick={() => setMoreOpen((value) => !value)}
						>
							本轮选项 ▾
						</button>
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
						/>
					) : null}
				</div>
			</div>
		</div>
	);
}
