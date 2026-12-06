import type { StoryFeatureSwitchView } from "@dramaticer/core";
import { useEffect, useState } from "react";
import { api } from "../api";
import {
	ONCE_SWITCH_IDS,
	type OnceOverrides,
	onceValue,
	toggleOnce,
} from "./once";
import {
	type Mode,
	STEP_HINT,
	STEP_LABEL,
	narrowScreen,
} from "./play-session-types";
import { PUSH_TURN_TEXT, pushDirectionText } from "./push";
import { useShellActions } from "./shell-actions";
import { PLAY_TURN_MODE_SCOPE_HINT, getPlayTurnModeOptions } from "./turn-mode";
import { Seg, Tog } from "./ui";
import type { PlaySession } from "./usePlaySession";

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
	'.scrim, [role="dialog"], [role="menu"], dialog[open], .image-zoom, .story-sandbox-portal.open, .dockwrap.open, .inspector, .assistant-drawer:not([hidden]), .sel-rewrite-pop';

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
}: {
	readonly storyId: string;
	readonly session: PlaySession;
}) {
	const shell = useShellActions();
	const [moreOpen, setMoreOpen] = useState(false);
	const [pushMenu, setPushMenu] = useState(false);
	const [jumpTo, setJumpTo] = useState("");
	const [fromHere, setFromHere] = useState("");
	const [sendKind, setSendKind] = useState<"ic" | "ooc" | "note">("ic");
	const [oocNote, setOocNote] = useState("");

	const {
		actions,
		busy,
		text,
		setText,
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

	const sendWithKind = () => {
		if (busy) {
			session.submit();
			return;
		}
		if (sendKind === "ooc") {
			session.submit({
				turnKind: "director_cue",
				oocDirective: text.trim(),
			});
			return;
		}
		if (sendKind === "note") {
			const note = oocNote.trim();
			setOocNote("");
			session.submit(
				note === "" ? undefined : { turnKind: "normal", oocDirective: note },
			);
			return;
		}
		session.submit();
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部菜单态
	useEffect(() => {
		setPushMenu(false);
		setMoreOpen(false);
		setJumpTo("");
		setFromHere("");
		setSendKind("ic");
		setOocNote("");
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
			if (event.key !== "Escape") return;
			setPushMenu(false);
			setMoreOpen(false);
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target === null) return;
			if (pushMenu && target.closest(".pushsplit") === null) {
				setPushMenu(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [pushMenu, moreOpen]);

	return (
		/* 输入台里的按钮不抢走输入框的焦点：手机键盘不收起，打字时收起的导航也不会
		   在按下与松开之间弹回来，让点击落空。键盘的 Tab 照常能聚焦按钮。 */
		<div
			className="cmp"
			ref={cmpRef}
			data-busy={busy ? "" : undefined}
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
			{!busy &&
			(actions.length > 0 || (text.trim() === "" && directions.length > 0)) ? (
				<div className="opts">
					{text.trim() === ""
						? directions.slice(0, 2).map((direction) => (
								<span className="opt" key={`dir:${direction.id}`}>
									<button
										type="button"
										className="chip dir-chip"
										title={direction.detail ?? direction.text}
										onClick={() =>
											session.send(pushDirectionText(direction.text), step)
										}
									>
										{direction.text}
									</button>
								</span>
							))
						: null}
					{actions.slice(0, 4).map((action) => (
						<span className="opt" key={action}>
							<button
								type="button"
								className="chip"
								onClick={() => {
									// 选了哪个选项是偏好信号；记录失败不影响发送。
									if (lastId !== null) {
										api.recordChoice(lastId, { text: action }).catch(() => {});
									}
									session.send(action, null);
								}}
							>
								{action}
							</button>
							<button
								type="button"
								className="chip-edit"
								aria-label={`改一改再发：${action}`}
								title="改后再发"
								onClick={() => setText(action)}
							>
								✎
							</button>
						</span>
					))}
				</div>
			) : null}
			<fieldset
				className="send-kind"
				aria-label="输入类型"
				style={{
					border: 0,
					padding: 0,
					margin: "0 0 6px",
					display: "flex",
					gap: 6,
					flexWrap: "wrap",
					alignItems: "center",
				}}
			>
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
						className={`btn sm${sendKind === value ? " gold" : " ghost"}`}
						aria-pressed={sendKind === value}
						onClick={() => setSendKind(value)}
					>
						{label}
					</button>
				))}
				{sendKind === "note" ? (
					<input
						className="v4in"
						style={{ flex: 1, minWidth: 180 }}
						aria-label="附带导演批注"
						placeholder="只作用于本轮导演，不记入剧情历史（可选）"
						value={oocNote}
						onChange={(event) => setOocNote(event.target.value)}
					/>
				) : null}
			</fieldset>
			<div className="say">
				<button
					type="button"
					className="btn ghost cmp-more-btn"
					aria-label="写法与本轮设置"
					aria-expanded={moreOpen}
					onClick={() => setMoreOpen((value) => !value)}
				>
					⋯
				</button>
				<textarea
					rows={1}
					aria-label="输入行动或对话"
					value={text}
					placeholder={
						sendKind === "ooc"
							? "输入纯导演提示（不会写入剧情历史）"
							: "输入行动或对话"
					}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={(event) => {
						if (
							event.key === "Enter" &&
							!event.shiftKey &&
							!event.nativeEvent.isComposing &&
							!narrowScreen()
						) {
							event.preventDefault();
							if (text.trim() !== "") sendWithKind();
						}
					}}
				/>
				{busy && text.trim() !== "" && streaming?.runId != null ? (
					<button
						type="button"
						className="btn gold"
						onClick={() => void session.steer()}
					>
						追加
					</button>
				) : null}
				{busy ? (
					<button
						type="button"
						className="btn stopbtn"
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
					<button type="button" className="btn gold" onClick={sendWithKind}>
						发送
					</button>
				) : (
					<div className="pushsplit">
						<button
							type="button"
							className="btn gold"
							onClick={() => {
								setPushMenu(false);
								session.send(PUSH_TURN_TEXT, step);
							}}
						>
							推进<span className="steplbl"> · {STEP_LABEL[step]}</span>
						</button>
						<button
							type="button"
							className="btn gold caret"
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
													session.send(pushDirectionText(direction.text), step);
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
								<small className="menuhead">走多远</small>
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
					<div className="metagroup" aria-label="写法与开关">
						<span className="label metatitle">写法与开关</span>
						<Seg<Mode>
							small
							label="写法"
							value={mode}
							onChange={(value) => void session.changeMode(value)}
							options={getPlayTurnModeOptions(planModeEnabled)}
						/>
						<span className="metahint">{PLAY_TURN_MODE_SCOPE_HINT}</span>
						<Tog pressed={notesOn} onChange={setNotesOn}>
							批注
						</Tog>
						<OncePanel switches={switchView} once={once} onChange={setOnce} />
					</div>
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
					<div className="metagroup metatools" aria-label="工具">
						<button
							type="button"
							className="btn ghost sm meta-tool"
							onClick={shell.openInspector}
						>
							检视器
						</button>
						<button
							type="button"
							className="btn ghost sm meta-tool"
							onClick={shell.openAssistant}
						>
							助手
						</button>
					</div>
				</div>
			) : null}
		</div>
	);
}
