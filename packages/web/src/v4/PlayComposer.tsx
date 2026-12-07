import type { StoryFeatureSwitchView } from "@dramaticer/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { PlaySearchMode } from "./PlaySearchBar";
import { TtsMiniBar } from "./TtsMiniBar";
import {
	ONCE_SWITCH_IDS,
	type OnceOverrides,
	onceValue,
	toggleOnce,
} from "./once";
import { type Mode, STEP_HINT, STEP_LABEL } from "./play-session-types";
import { PUSH_TURN_TEXT, pushDirectionText } from "./push";
import { getPlayTurnModeOptions } from "./turn-mode";
import { Seg, Tog, isImeComposing, useToast } from "./ui";
import type { FloorTtsStore } from "./useFloorTts";
import type { PlaySession } from "./usePlaySession";

function isTouchPrimary(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(pointer: coarse)").matches
	);
}

/** 输入台的本轮临时开关：直接平铺在「本轮选项」内，只随下一次发送生效。 */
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
		<div className="once">
			<span className="label metatitle once-title">
				{count === 0 ? "本轮开关" : `本轮开关 · 改了 ${count} 项`}
			</span>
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
		</div>
	);
}

export interface QuickCommand {
	readonly id: string;
	readonly label: string;
	readonly text: string;
	readonly mode: "ic" | "ooc";
	readonly autoSend: boolean;
}

export const QUICK_COMMANDS_KEY = "dramaticer.quickCommands.v1";
export const QUICK_COMMANDS_OPEN_KEY = "dramaticer.quickCommandsOpen";
export const TURN_MODE_GUIDE_HIDDEN_KEY = "dramaticer.turnModeGuideHidden";

export const TURN_MODE_GUIDE: Readonly<Partial<Record<Mode, string>>> = {
	plan: "规划写法：先按固定阶段梳理记忆、角色意图与本轮计划再写正文，耗时高于快速写法（仅手动切换）。",
	deep: "深度写法：在草稿区自主查证记忆、自检并修改后提交正文，耗时较长，生成中可随时输入补充要求（仅手动切换）。",
};

export function composerPlaceholder(options: {
	readonly busy: boolean;
	readonly streamingMode?: Mode | null;
	readonly hasRunId: boolean;
	readonly sendKind: "ic" | "ooc" | "note";
}): string {
	if (options.busy && (options.streamingMode === "deep" || options.hasRunId)) {
		return "生成中可输入补充要求，发送即追加指引…";
	}
	if (options.sendKind === "ooc") {
		return "输入 OOC 说明或指令（不写入剧情历史）…";
	}
	return "输入行动或对话…（键入 / 使用快捷指令）";
}

export function turnModeGuideHiddenKey(mode: Mode): string {
	return `${TURN_MODE_GUIDE_HIDDEN_KEY}.${mode}`;
}

export function loadTurnModeGuideHidden(mode: Mode): boolean {
	try {
		return localStorage.getItem(turnModeGuideHiddenKey(mode)) === "1";
	} catch {
		return false;
	}
}

export function saveTurnModeGuideHidden(mode: Mode, hidden: boolean): void {
	try {
		const key = turnModeGuideHiddenKey(mode);
		if (hidden) localStorage.setItem(key, "1");
		else localStorage.removeItem(key);
	} catch {
		// 隐私模式下仅当次生效。
	}
}

export const DEFAULT_QUICK_COMMANDS: readonly QuickCommand[] = [
	{
		id: "qc-slow",
		label: "放慢节奏",
		text: "放慢当前节奏，多写心理活动与环境细节。",
		mode: "ooc",
		autoSend: false,
	},
	{
		id: "qc-morning",
		label: "次日清晨",
		text: "自然过渡到次日清晨。",
		mode: "ooc",
		autoSend: false,
	},
	{
		id: "qc-stance",
		label: "保持立场",
		text: "请保持角色既有立场与性格，不要刻意迎合。",
		mode: "ooc",
		autoSend: false,
	},
];

export function loadQuickCommands(): QuickCommand[] {
	try {
		const raw = localStorage.getItem(QUICK_COMMANDS_KEY);
		if (raw === null) return [...DEFAULT_QUICK_COMMANDS];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [...DEFAULT_QUICK_COMMANDS];
		const valid: QuickCommand[] = [];
		for (const item of parsed) {
			if (
				typeof item === "object" &&
				item !== null &&
				typeof item.id === "string" &&
				item.id.trim() !== "" &&
				typeof item.label === "string" &&
				item.label.trim() !== "" &&
				typeof item.text === "string" &&
				item.text.trim() !== "" &&
				(item.mode === "ic" || item.mode === "ooc")
			) {
				valid.push({
					id: item.id.trim(),
					label: item.label.trim(),
					text: item.text.trim(),
					mode: item.mode,
					autoSend: item.autoSend === true,
				});
			}
		}
		return valid;
	} catch {
		return [...DEFAULT_QUICK_COMMANDS];
	}
}

export function saveQuickCommands(items: readonly QuickCommand[]): void {
	try {
		localStorage.setItem(QUICK_COMMANDS_KEY, JSON.stringify(items));
	} catch {
		// 隐私模式下仅当次生效。
	}
}

function loadQuickCommandsOpen(): boolean {
	try {
		return localStorage.getItem(QUICK_COMMANDS_OPEN_KEY) === "1";
	} catch {
		return false;
	}
}

function saveQuickCommandsOpen(open: boolean): void {
	try {
		localStorage.setItem(QUICK_COMMANDS_OPEN_KEY, open ? "1" : "0");
	} catch {
		// 隐私模式下仅当次生效。
	}
}

export const ESCAPE_ABORT_OVERLAY_SELECTOR =
	'.scrim, [role="dialog"], [role="menu"], dialog[open], .image-zoom, .story-sandbox-portal.open, .dockwrap.open, .inspector, .assistant-drawer:not([hidden]), .sel-rewrite-pop, .flr-more-menu, .fixbox, .why, .rename-bar, .once[open], .readprefs-pop, .model-quick-pop, .play-searchbar, .slash-menu';

export function shouldAbortOnEscape(options: {
	readonly key: string;
	readonly defaultPrevented: boolean;
	readonly isComposing?: boolean;
	readonly pushMenu: boolean;
	readonly moreOpen: boolean;
	readonly activeElement: Element | null;
	readonly querySelector: (selector: string) => Element | null;
}): boolean {
	if (options.isComposing === true) return false;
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

	const slashItems = useMemo(() => {
		if (slashNeedle === null) return [];
		const all: {
			readonly key: string;
			readonly cmd: string;
			readonly label: string;
			readonly hint: string;
			readonly searchText?: string;
			readonly run: () => void;
		}[] = [
			{
				key: "builtin:ooc",
				cmd: "/ooc",
				label: "OOC",
				hint: "切到 OOC 模式（不写入剧情历史）",
				run: () => {
					setSendKind("ooc");
					setText("");
					textareaRef.current?.focus();
				},
			},
			{
				key: "builtin:note",
				cmd: "/note",
				label: "对话 + OOC",
				hint: "发送对话并附带本轮 OOC 说明",
				run: () => {
					setSendKind("note");
					setText("");
					textareaRef.current?.focus();
				},
			},
			{
				key: "builtin:ic",
				cmd: "/ic",
				label: "对话",
				hint: "切回普通对话模式",
				run: () => {
					setSendKind("ic");
					setText("");
					textareaRef.current?.focus();
				},
			},
			{
				key: "builtin:push",
				cmd: "/push",
				label: "继续生成",
				hint: "按当前步长生成下一段剧情",
				run: () => {
					setText("");
					session.send(PUSH_TURN_TEXT, step);
				},
			},
			...(lastAssistant !== undefined
				? [
						{
							key: "builtin:reroll",
							cmd: "/reroll",
							label: "重写末楼",
							hint: "打开重写原因菜单重新生成最后回复",
							run: () => {
								setText("");
								session.setWhyOpen(true);
							},
						},
						{
							key: "builtin:scene",
							cmd: "/scene",
							label: "切入新场景",
							hint: "直接切换至新场景，不触发场末整理",
							run: () => {
								setText("");
								void session.sceneControl(
									{ kind: "scene-cut" },
									"已切入新场景",
								);
							},
						},
						{
							key: "builtin:end",
							cmd: "/end",
							label: "结束当前场",
							hint: "结束当前场景并触发场末记忆整理",
							run: () => {
								setText("");
								void session.sceneControl(
									{ kind: "end-scene" },
									"当前场已结束，正在整理记忆",
								);
							},
						},
					]
				: []),
			{
				key: "builtin:quick",
				cmd: "/quick",
				label: "快捷指令",
				hint: "展开或收起常用快捷指令栏",
				run: () => {
					setText("");
					toggleQuickOpen();
				},
			},
			{
				key: "builtin:tree",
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
							key: "builtin:search",
							cmd: "/search",
							label: "搜楼 / 跳楼",
							hint: "打开楼层搜索与跳楼条",
							run: () => {
								setText("");
								onOpenSearch("search");
							},
						},
						{
							key: "builtin:bookmarks",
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
							key: "builtin:zen",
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
							key: "builtin:type",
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
				{ttsStore !== undefined ? <TtsMiniBar store={ttsStore} /> : null}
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
				{quickOpen ? (
					<div
						id="quick-cmd-bar"
						className="quick-cmd-bar"
						aria-label="快捷指令栏"
					>
						<div className="quick-cmd-list">
							{quickCommands.length === 0 ? (
								<span className="muted">
									暂无快捷指令，点击「管理」添加常用短语
								</span>
							) : (
								quickCommands.map((cmd) => (
									<span key={cmd.id} className="quick-cmd-item">
										<button
											type="button"
											className="chip quick-cmd-chip"
											title={`${cmd.mode === "ooc" ? "[OOC] " : ""}${cmd.text}${cmd.autoSend ? "（直接发送）" : "（填入输入框）"}`}
											onClick={() => runQuickCommand(cmd)}
										>
											{cmd.mode === "ooc" ? (
												<span className="quick-cmd-tag">OOC</span>
											) : null}
											<span>{cmd.label}</span>
										</button>
										{quickManage ? (
											<>
												<button
													type="button"
													className="quick-cmd-del"
													aria-label={`编辑快捷指令：${cmd.label}`}
													aria-pressed={editingQcId === cmd.id}
													title="编辑"
													onClick={() => startEditQuickCommand(cmd)}
												>
													✎
												</button>
												<button
													type="button"
													className="quick-cmd-del"
													aria-label={`删除快捷指令：${cmd.label}`}
													onClick={() => {
														if (editingQcId === cmd.id) resetQuickDraft();
														updateQuickCommands(
															quickCommands.filter((c) => c.id !== cmd.id),
														);
													}}
												>
													×
												</button>
											</>
										) : null}
									</span>
								))
							)}
							<button
								type="button"
								className="btn ghost sm quick-cmd-manage"
								aria-pressed={quickManage}
								onClick={() =>
									setQuickManage((v) => {
										if (v) resetQuickDraft();
										return !v;
									})
								}
							>
								{quickManage ? "完成" : "管理"}
							</button>
						</div>
						{quickManage ? (
							<form
								className="quick-cmd-form"
								onSubmit={(event) => {
									event.preventDefault();
									saveQuickCommand();
								}}
								onKeyDown={(event) => {
									if (isImeComposing(event)) return;
									if (event.key === "Escape") {
										event.preventDefault();
										event.stopPropagation();
										if (editingQcId !== null) {
											resetQuickDraft();
										} else {
											resetQuickDraft();
											setQuickManage(false);
										}
									}
								}}
							>
								<input
									type="text"
									className="v4in quick-cmd-name"
									aria-label="快捷指令名称"
									placeholder="按钮名"
									value={qcLabel}
									onChange={(event) => setQcLabel(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter" && isImeComposing(event)) {
											event.preventDefault();
										}
									}}
								/>
								<input
									type="text"
									className="v4in quick-cmd-text"
									aria-label="快捷指令内容"
									placeholder="点击后填入或发送的指令内容…"
									value={qcText}
									onChange={(event) => setQcText(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter" && isImeComposing(event)) {
											event.preventDefault();
										}
									}}
								/>
								<select
									className="v4in quick-cmd-mode"
									aria-label="快捷指令模式"
									value={qcMode}
									onChange={(event) =>
										setQcMode(event.target.value === "ic" ? "ic" : "ooc")
									}
								>
									<option value="ooc">OOC</option>
									<option value="ic">对话</option>
								</select>
								<label className="quick-cmd-auto">
									<input
										type="checkbox"
										checked={qcAutoSend}
										onChange={(event) => setQcAutoSend(event.target.checked)}
									/>
									<span>直接发送</span>
								</label>
								<button
									type="submit"
									className="btn gold sm"
									disabled={qcLabel.trim() === "" || qcText.trim() === ""}
								>
									{editingQcId === null ? "添加" : "保存"}
								</button>
								{editingQcId !== null ? (
									<button
										type="button"
										className="btn ghost sm"
										onClick={resetQuickDraft}
									>
										取消
									</button>
								) : null}
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => {
										resetQuickDraft();
										updateQuickCommands([...DEFAULT_QUICK_COMMANDS]);
										toast("已恢复默认快捷指令");
									}}
								>
									恢复默认
								</button>
							</form>
						) : null}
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
									key={item.key}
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
							<div className="pushsplit">
								<button
									type="button"
									className="btn gold sm"
									title={`按「${STEP_LABEL[step]}」继续生成剧情`}
									onClick={() => {
										setPushMenu(false);
										session.send(PUSH_TURN_TEXT, step);
									}}
								>
									继续生成<span className="steplbl"> · {STEP_LABEL[step]}</span>
								</button>
								<button
									type="button"
									className="btn gold caret sm"
									aria-label="选择生成步长与方向"
									title="切换生成步长或选择剧情方向"
									aria-haspopup="menu"
									aria-expanded={pushMenu}
									onClick={() => setPushMenu((value) => !value)}
								>
									▾
								</button>
								{pushMenu ? (
									<div
										className="pushmenu"
										role="menu"
										aria-label="继续生成选项"
									>
										{directions.length === 0 ? null : (
											<>
												<small className="menuhead">
													剧情方向（点击直接生成）
												</small>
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
												<small className="menuhead">原著进度</small>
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
										<small className="menuhead">生成步长（仅切换档位）</small>
										{(["advance", "quick", "jump"] as const).map((value) => (
											<button
												type="button"
												role="menuitemradio"
												key={value}
												aria-checked={step === value}
												onClick={() => {
													setStep(value);
													setPushMenu(false);
													toast(`步长已切换为「${STEP_LABEL[value]}」`);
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
								<OncePanel
									switches={switchView}
									once={once}
									onChange={setOnce}
								/>
							</div>
							{lastAssistant !== undefined ||
							(canon.data?.bound !== null &&
								canon.data?.bound !== undefined) ? (
								<div className="metagroup" aria-label="场景控制">
									<span className="label metatitle">场景控制</span>
									{lastAssistant === undefined ? null : (
										<>
											<div className="scenectl">
												<button
													type="button"
													className="btn sm"
													disabled={busy}
													title="直接切换至下一场景，不触发场末记忆整理"
													onClick={() => {
														const time = jumpTo.trim();
														if (time !== "") setJumpTo("");
														void session.sceneControl(
															{
																kind: "scene-cut",
																...(time === "" ? {} : { time }),
															},
															"已切入新场景",
														);
													}}
												>
													切入新场景
												</button>
												<button
													type="button"
													className="btn sm"
													disabled={busy}
													title="收束当前场景并触发场末记忆整理"
													onClick={() =>
														void session.sceneControl(
															{ kind: "end-scene" },
															"当前场已结束，正在整理记忆",
														)
													}
												>
													结束当前场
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
														onKeyDown={(event) => {
															if (
																event.key === "Enter" &&
																isImeComposing(event)
															) {
																event.preventDefault();
															}
														}}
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
											<span className="metahint">
												「切入新场景」仅换场；「结束当前场」会同时触发场末记忆整理。
											</span>
										</>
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
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}
