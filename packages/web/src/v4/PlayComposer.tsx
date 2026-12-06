import type { StoryFeatureSwitchView } from "@dramaticer/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { PlaySearchMode } from "./PlaySearchBar";
import {
	ONCE_SWITCH_IDS,
	type OnceOverrides,
	onceValue,
	toggleOnce,
} from "./once";
import { type Mode, STEP_HINT, STEP_LABEL } from "./play-session-types";
import { PUSH_TURN_TEXT, pushDirectionText } from "./push";
import { useShellActions } from "./shell-actions";
import { PLAY_TURN_MODE_SCOPE_HINT, getPlayTurnModeOptions } from "./turn-mode";
import { Seg, Tog, isImeComposing } from "./ui";
import type { PlaySession } from "./usePlaySession";

function isTouchPrimary(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(pointer: coarse)").matches
	);
}

/** 输入台的「本轮」：几个影响这一轮怎么写的开关，只随下一次发送生效。 */
function OncePanel({
	switches,
	once,
	onChange,
}: {
	readonly switches: ReadonlyMap<string, StoryFeatureSwitchView>;
	readonly once: OnceOverrides;
	readonly onChange: (next: OnceOverrides) => void;
}) {
	const items = ONCE_SWITCH_IDS.flatMap((id) => {
		const view = switches.get(id);
		return view !== undefined && view.kind === "toggle" && view.wired
			? [{ id, view, story: view.value === true }]
			: [];
	});
	if (items.length === 0) return null;
	const count = Object.keys(once).length;
	return (
		<details className="once">
			<summary>{count === 0 ? "本轮" : `本轮 · 改了 ${count} 项`}</summary>
			<div className="once-list">
				{items.map(({ id, view, story }) => (
					<button
						type="button"
						key={id}
						className="tog"
						aria-pressed={onceValue(once, id, story)}
						data-changed={once[id] === undefined ? undefined : ""}
						title={view.description}
						onClick={() => onChange(toggleOnce(once, id, story))}
					>
						{view.label}
					</button>
				))}
			</div>
		</details>
	);
}

export const ESCAPE_ABORT_OVERLAY_SELECTOR =
	'.scrim, [role="dialog"], [role="menu"], dialog[open], .image-zoom, .story-sandbox-portal.open, .dockwrap.open, .inspector, .assistant-drawer:not([hidden]), .sel-rewrite-pop, .flr-more-menu, .fixbox, .why, .rename-bar, .once[open], .readprefs-pop, .play-searchbar, .slash-menu';

export function shouldAbortOnEscape(options: {
	readonly key: string;
	readonly defaultPrevented: boolean;
	readonly pushMenu: boolean;
	readonly moreOpen: boolean;
	readonly activeElement: Element | null;
	readonly querySelector: (selector: string) => Element | null;
}): boolean {
	if (options.key !== "Escape" || options.defaultPrevented) return false;
	if (options.pushMenu || options.moreOpen) return false;
	const active = options.activeElement;
	if (
		typeof HTMLElement !== "undefined" &&
		active instanceof HTMLElement &&
		active.isContentEditable
	) {
		return false;
	}
	if (
		active !== null &&
		"isContentEditable" in active &&
		(active as { readonly isContentEditable?: unknown }).isContentEditable ===
			true
	) {
		return false;
	}
	return options.querySelector(ESCAPE_ABORT_OVERLAY_SELECTOR) === null;
}

export function PlayComposer({
	storyId,
	session,
	onOpenSearch,
	onOpenReadPrefs,
	onToggleZen,
}: {
	readonly storyId: string;
	readonly session: PlaySession;
	readonly onOpenSearch?: (mode: PlaySearchMode) => void;
	readonly onOpenReadPrefs?: () => void;
	readonly onToggleZen?: () => void;
}) {
	const shell = useShellActions();
	const [moreOpen, setMoreOpen] = useState(false);
	const [pushMenu, setPushMenu] = useState(false);
	const [optsCollapsed, setOptsCollapsed] = useState(false);
	const [jumpTo, setJumpTo] = useState("");
	const [fromHere, setFromHere] = useState("");
	const [slashIdx, setSlashIdx] = useState(0);
	const [tallEditor, setTallEditor] = useState(false);
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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

	const slashNeedle =
		!busy && /^\/[^\s/]*$/.test(text) ? text.slice(1).toLowerCase() : null;

	const slashItems = useMemo(() => {
		if (slashNeedle === null) return [];
		const all: {
			readonly cmd: string;
			readonly label: string;
			readonly hint: string;
			readonly run: () => void;
		}[] = [
			{
				cmd: "/ooc",
				label: "导演提示",
				hint: "切到导演提示模式（不入剧情历史）",
				run: () => {
					setSendKind("ooc");
					setText("");
					textareaRef.current?.focus();
				},
			},
			{
				cmd: "/note",
				label: "附带批注",
				hint: "写正文并附带本轮导演批注",
				run: () => {
					setSendKind("note");
					setText("");
					textareaRef.current?.focus();
				},
			},
			{
				cmd: "/ic",
				label: "正文输入",
				hint: "切回普通正文输入",
				run: () => {
					setSendKind("ic");
					setText("");
					textareaRef.current?.focus();
				},
			},
			{
				cmd: "/push",
				label: "推进一步",
				hint: "把方向交给系统继续写",
				run: () => {
					setText("");
					session.send(PUSH_TURN_TEXT, step);
				},
			},
			...(lastAssistant !== undefined
				? [
						{
							cmd: "/reroll",
							label: "重写末楼",
							hint: "打开重写原因菜单重新生成最后回复",
							run: () => {
								setText("");
								session.setWhyOpen(true);
							},
						},
						{
							cmd: "/scene",
							label: "切场",
							hint: "切入下一场新场景",
							run: () => {
								setText("");
								void session.sceneControl({ kind: "scene-cut" }, "已切场");
							},
						},
						{
							cmd: "/end",
							label: "结束这一场",
							hint: "收束当前场面并触发场末整理",
							run: () => {
								setText("");
								void session.sceneControl(
									{ kind: "end-scene" },
									"这一场已结束",
								);
							},
						},
					]
				: []),
			{
				cmd: "/tree",
				label: "分支树",
				hint: "打开本故事分支树导航",
				run: () => {
					setText("");
					session.setTreeOpen(true);
				},
			},
			...(onOpenSearch !== undefined
				? [
						{
							cmd: "/search",
							label: "搜楼 / 跳楼",
							hint: "打开楼层搜索与跳楼条",
							run: () => {
								setText("");
								onOpenSearch("search");
							},
						},
						{
							cmd: "/bookmarks",
							label: "查看书签",
							hint: "查看本故事收藏的精彩楼层",
							run: () => {
								setText("");
								onOpenSearch("bookmarks");
							},
						},
					]
				: []),
			...(onToggleZen !== undefined
				? [
						{
							cmd: "/zen",
							label: "沉浸阅读",
							hint: "收起或展开右侧停靠栏",
							run: () => {
								setText("");
								onToggleZen();
							},
						},
					]
				: []),
			...(onOpenReadPrefs !== undefined
				? [
						{
							cmd: "/type",
							label: "阅读排版",
							hint: "调整字号、行距、栏宽与字体",
							run: () => {
								setText("");
								onOpenReadPrefs();
							},
						},
					]
				: []),
		];
		return slashNeedle === ""
			? all
			: all.filter(
					(item) =>
						item.cmd.slice(1).includes(slashNeedle) ||
						item.label.includes(slashNeedle),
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
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			setPushMenu(false);
			setMoreOpen(false);
		};
		const onOutsideClick = (event: MouseEvent) => {
			const target = event.target as HTMLElement | null;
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
				if ((event.target as HTMLElement).closest("button") !== null) {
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
				{!busy &&
				(actions.length > 0 ||
					(text.trim() === "" && directions.length > 0)) ? (
					<div className="opts-wrap">
						{optsCollapsed ? null : (
							<div className="opts" aria-label="建议方向与行动">
								{text.trim() === ""
									? directions.slice(0, 3).map((direction) => (
											<span
												key={`dir:${direction.id}`}
												className="suggest-item"
											>
												<button
													type="button"
													className="chip suggest-pill"
													title={direction.detail ?? direction.text}
													onClick={() =>
														session.send(
															pushDirectionText(direction.text),
															step,
														)
													}
												>
													<span
														className="suggest-dot dir"
														aria-hidden="true"
													/>
													<span className="suggest-text">{direction.text}</span>
												</button>
												<button
													type="button"
													className="suggest-edit"
													aria-label={`改一改再发：${direction.text}`}
													title="填入输入框改一改再发"
													onClick={() => {
														setText(direction.text);
														textareaRef.current?.focus();
													}}
												>
													✎
												</button>
											</span>
										))
									: null}
								{actions.slice(0, 4).map((action) => (
									<span key={action} className="suggest-item">
										<button
											type="button"
											className="chip suggest-pill"
											onClick={() => {
												if (lastId !== null) {
													api
														.recordChoice(lastId, { text: action })
														.catch(() => {});
												}
												session.send(action, null);
											}}
										>
											<span className="suggest-dot act" aria-hidden="true" />
											<span className="suggest-text">{action}</span>
										</button>
										<button
											type="button"
											className="suggest-edit"
											aria-label={`改一改再发：${action}`}
											title="填入输入框改一改再发"
											onClick={() => {
												setText(action);
												textareaRef.current?.focus();
											}}
										>
											✎
										</button>
									</span>
								))}
							</div>
						)}
						<button
							type="button"
							className="btn ghost sm opts-toggle"
							aria-expanded={!optsCollapsed}
							onClick={() => setOptsCollapsed((v) => !v)}
						>
							{optsCollapsed ? "展开建议" : "收起"}
						</button>
					</div>
				) : null}
				<div
					className="cmp-card"
					data-more={moreOpen ? "true" : undefined}
					data-tall={tallEditor ? "true" : undefined}
				>
					{slashItems.length > 0 ? (
						<div className="slash-menu" role="menu" aria-label="斜杠快捷指令">
							{slashItems.map((item, idx) => (
								<button
									key={item.cmd}
									type="button"
									role="menuitem"
									data-active={idx === slashIdx ? "true" : undefined}
									className="slash-item"
									onMouseEnter={() => setSlashIdx(idx)}
									onClick={item.run}
								>
									<span className="slash-cmd">{item.cmd}</span>
									<span className="slash-label">{item.label}</span>
									<small className="slash-hint">{item.hint}</small>
								</button>
							))}
						</div>
					) : null}
					{sendKind === "ooc" ? (
						<output className="cmp-ooc-badge">
							<span>导演提示（仅告知导演，不写入剧情历史）</span>
							<button
								type="button"
								className="btn ghost sm"
								aria-label="切回正文输入"
								onClick={() => setSendKind("ic")}
							>
								切回正文 ×
							</button>
						</output>
					) : null}
					{sendKind === "note" ? (
						<div className="cmp-note-row">
							<input
								className="v4in"
								aria-label="附带导演批注"
								placeholder="附带批注：只作用于本轮导演，不记入剧情历史（可选）"
								value={oocNote}
								onChange={(event) => setOocNote(event.target.value)}
							/>
						</div>
					) : null}
					<div className="say">
						<button
							type="button"
							className="btn ghost cmp-plus-btn"
							aria-label="写法与本轮设置"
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
							placeholder={
								sendKind === "ooc"
									? "输入纯导演提示（不写入剧情历史）…"
									: "输入行动或对话…（键入 / 使用快捷指令）"
							}
							onChange={(event) => setText(event.target.value)}
							onKeyDown={(event) => {
								if (isImeComposing(event)) return;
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
										setText("");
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
						<fieldset className="send-kind" aria-label="输入类型">
							{(
								[
									["ic", "正文"],
									["ooc", "导演提示"],
									["note", "附带批注"],
								] as const
							).map(([value, label]) => (
								<button
									key={value}
									type="button"
									className={
										sendKind === value ? "cmp-pill active" : "cmp-pill"
									}
									aria-pressed={sendKind === value}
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
						<Tog pressed={notesOn} onChange={setNotesOn}>
							批注
						</Tog>
						<button
							type="button"
							className="btn ghost sm cmp-more-btn"
							aria-label="写法与本轮设置"
							aria-expanded={moreOpen}
							onClick={() => setMoreOpen((value) => !value)}
						>
							本轮 ▾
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
								title="重新为上一条消息生成回复，不会重复插入系统提示"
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
								重试上一轮
							</button>
						) : (
							<div className="pushsplit">
								<button
									type="button"
									className="btn gold sm"
									onClick={() => {
										setPushMenu(false);
										session.send(PUSH_TURN_TEXT, step);
									}}
								>
									推进<span className="steplbl"> · {STEP_LABEL[step]}</span>
								</button>
								<button
									type="button"
									className="btn gold caret sm"
									aria-label="选择推进多少"
									aria-haspopup="menu"
									aria-expanded={pushMenu}
									onClick={() => setPushMenu((value) => !value)}
								>
									▾
								</button>
								{pushMenu ? (
									<div className="pushmenu" role="menu" aria-label="推进">
										{directions.length === 0 ? null : (
											<>
												<small className="menuhead">往哪走</small>
												{directions.map((direction) => (
													<button
														type="button"
														role="menuitem"
														key={direction.id}
														data-direction={direction.id}
														onClick={() => {
															setPushMenu(false);
															session.send(
																pushDirectionText(direction.text),
																step,
															);
														}}
													>
														<span>{direction.text}</span>
														{direction.detail === null ? null : (
															<small>{direction.detail}</small>
														)}
													</button>
												))}
											</>
										)}
										{canon.data?.bound === null ||
										canon.data?.bound === undefined ? null : (
											<>
												<small className="menuhead">原著</small>
												<button
													type="button"
													role="menuitem"
													data-canon-advance="1"
													onClick={() => {
														setPushMenu(false);
														void session.advanceCanon(1);
													}}
												>
													推进到下一件
												</button>
												{([2, 3] as const).map((count) => (
													<button
														type="button"
														role="menuitem"
														key={count}
														data-canon-advance={count}
														onClick={() => {
															setPushMenu(false);
															void session.advanceCanon(count);
														}}
													>
														推进 {count} 件
													</button>
												))}
											</>
										)}
										<small className="menuhead">走多远（点选立即推进）</small>
										{(["advance", "quick", "jump"] as const).map((value) => (
											<button
												type="button"
												role="menuitem"
												key={value}
												aria-current={step === value ? "true" : undefined}
												onClick={() => {
													setStep(value);
													setPushMenu(false);
													session.send(PUSH_TURN_TEXT, value);
												}}
											>
												<span>
													{STEP_LABEL[value]}
													{step === value ? (
														<span className="stepmark" aria-hidden="true">
															{" "}
															✓
														</span>
													) : null}
												</span>
												<small>{STEP_HINT[value]}</small>
											</button>
										))}
									</div>
								) : null}
							</div>
						)}
					</div>
					{moreOpen ? (
						<div className="meta">
							<div className="metagroup" aria-label="本轮开关">
								<span className="metahint">{PLAY_TURN_MODE_SCOPE_HINT}</span>
								<OncePanel
									switches={switchView}
									once={once}
									onChange={setOnce}
								/>
							</div>
							{lastAssistant !== undefined ||
							(canon.data?.bound !== null &&
								canon.data?.bound !== undefined) ? (
								<div className="metagroup" aria-label="场景跳转">
									<span className="label metatitle">场景跳转</span>
									{lastAssistant === undefined ? null : (
										<div className="scenectl">
											<button
												type="button"
												className="btn sm"
												disabled={busy}
												onClick={() =>
													void session.sceneControl(
														{ kind: "end-scene" },
														"这一场已结束",
													)
												}
											>
												结束这一场
											</button>
											<button
												type="button"
												className="btn sm"
												disabled={busy}
												onClick={() => {
													const time = jumpTo.trim();
													if (time !== "") setJumpTo("");
													void session.sceneControl(
														{
															kind: "scene-cut",
															...(time === "" ? {} : { time }),
														},
														"已切场",
													);
												}}
											>
												切场
											</button>
											<form
												className="jumpto"
												onSubmit={(event) => {
													event.preventDefault();
													const time = jumpTo.trim();
													if (time === "") return;
													setJumpTo("");
													void session.sceneControl(
														{ kind: "jump-time", time },
														`已跳到${time}`,
													);
												}}
											>
												<span className="jumpto-label">跳到</span>
												<input
													className="v4in"
													aria-label="跳到的时间"
													placeholder="某个时间"
													value={jumpTo}
													onChange={(event) => setJumpTo(event.target.value)}
												/>
												<button
													type="submit"
													className="btn sm"
													disabled={busy || jumpTo.trim() === ""}
												>
													跳转
												</button>
											</form>
										</div>
									)}
									{canon.data?.bound === null ||
									canon.data?.bound === undefined ? null : (
										<div className="canonctl" aria-label="原著">
											<span>
												原著 · {canon.data.bound.currentEvent?.title ?? "—"}
												{canon.data.bound.pendingAdvance > 0
													? ` · 待推进 ${canon.data.bound.pendingAdvance} 件`
													: ""}
											</span>
											<select
												className="v4in"
												aria-label="从这里开始"
												value={fromHere}
												onChange={(event) => setFromHere(event.target.value)}
											>
												<option value="">从这里开始…</option>
												{canon.data.bound.timeline.map((event) => (
													<option key={event.id} value={event.id}>
														{event.eventOrdinal}. {event.title}
													</option>
												))}
											</select>
											<button
												type="button"
												className="btn sm"
												disabled={fromHere === "" || busy}
												onClick={() =>
													void session.jumpCanon(fromHere).then((ok) => {
														if (ok) setFromHere("");
													})
												}
											>
												跳到这里
											</button>
										</div>
									)}
								</div>
							) : null}
							<div className="metagroup metatools" aria-label="工具">
								<button
									type="button"
									className="btn sm meta-tool"
									onClick={() => {
										setMoreOpen(false);
										shell.openInspector();
									}}
								>
									检视器
								</button>
								<button
									type="button"
									className="btn sm meta-tool"
									onClick={() => {
										setMoreOpen(false);
										shell.openAssistant();
									}}
								>
									助手
								</button>
							</div>
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}
