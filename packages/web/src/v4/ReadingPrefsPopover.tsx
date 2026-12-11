import { useCallback, useEffect, useRef, useState } from "react";
import {
	onWorldPulseEnabledChange,
	setWorldPulseEnabled,
	storedWorldPulseEnabled,
} from "./WorldPulseStrip";
import { useOverlayEscape } from "./overlay-stack";
import {
	READING_STYLE_OPTIONS,
	type ReadingStyle,
	onAutoHideHeaderChange,
	onReadingStyleChange,
	setAutoHideHeader,
	setReadingStyle,
	storedAutoHideHeader,
	storedReadingStyle,
} from "./reading-style";
import {
	ACCENT_PRESETS,
	type AccentPreset,
	DEFAULT_READING_PREFS,
	DISPLAY_THEME_OPTIONS,
	type DisplayTheme,
	type ProseFont,
	type ReadingIndent,
	type ReadingLeading,
	type ReadingPrefs,
	type ReadingSize,
	type ReadingWidth,
	commitAccent,
	onAccentChange,
	onDisplayThemeChange,
	onLowPowerChange,
	onProseEntityLinksChange,
	onReadingPrefsChange,
	resetReadingPrefs,
	setDisplayTheme,
	setLowPower,
	setProseEntityLinks,
	setReadingPrefs,
	storedAccent,
	storedDisplayTheme,
	storedLowPower,
	storedProseEntityLinks,
	storedReadingPrefs,
} from "./stage";

const FONT_OPTIONS: readonly {
	readonly v: ProseFont;
	readonly label: string;
}[] = [
	{ v: "sans", label: "无衬线" },
	{ v: "serif", label: "书卷衬线" },
];

const SIZE_OPTIONS: readonly {
	readonly v: ReadingSize;
	readonly label: string;
}[] = [
	{ v: "sm", label: "小" },
	{ v: "md", label: "中" },
	{ v: "lg", label: "大" },
	{ v: "xl", label: "特大" },
];

const LEADING_OPTIONS: readonly {
	readonly v: ReadingLeading;
	readonly label: string;
}[] = [
	{ v: "compact", label: "紧凑" },
	{ v: "normal", label: "舒适" },
	{ v: "relaxed", label: "宽松" },
];

const WIDTH_OPTIONS: readonly {
	readonly v: ReadingWidth;
	readonly label: string;
}[] = [
	{ v: "narrow", label: "窄" },
	{ v: "standard", label: "标准" },
	{ v: "wide", label: "宽" },
];

const INDENT_OPTIONS: readonly {
	readonly v: ReadingIndent;
	readonly label: string;
}[] = [
	{ v: "none", label: "顶格" },
	{ v: "indent", label: "缩进两字" },
];

/** 阅读排版与外观浮层：字号/行距/栏宽/字体、护眼暖纸、OLED 纯黑、省电定格动效与白名单强调色即时试穿（零新增字体）。 */
export function ReadingPrefsPopover({
	open,
	onClose,
}: {
	readonly open: boolean;
	readonly onClose: () => void;
}) {
	const [prefs, setPrefs] = useState<ReadingPrefs>(storedReadingPrefs);
	const [displayTheme, setDisplayThemeState] =
		useState<DisplayTheme>(storedDisplayTheme);
	const [lowPower, setLowPowerState] = useState<boolean>(storedLowPower);
	const [proseEntityLinks, setProseEntityLinksState] = useState<boolean>(
		storedProseEntityLinks,
	);
	const [worldPulseOn, setWorldPulseOnState] = useState<boolean>(
		storedWorldPulseEnabled,
	);
	const [readingStyle, setReadingStyleState] =
		useState<ReadingStyle>(storedReadingStyle);
	const [autoHideHeader, setAutoHideHeaderState] =
		useState<boolean>(storedAutoHideHeader);
	const [activeAccent, setActiveAccent] = useState<AccentPreset>(storedAccent);
	const boxRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => onReadingPrefsChange(setPrefs), []);
	useEffect(() => onDisplayThemeChange(setDisplayThemeState), []);
	useEffect(() => onLowPowerChange(setLowPowerState), []);
	useEffect(() => onProseEntityLinksChange(setProseEntityLinksState), []);
	useEffect(() => onWorldPulseEnabledChange(setWorldPulseOnState), []);
	useEffect(() => onReadingStyleChange(setReadingStyleState), []);
	useEffect(() => onAutoHideHeaderChange(setAutoHideHeaderState), []);
	useEffect(() => onAccentChange(setActiveAccent), []);

	const dismissPopover = useCallback(() => {
		onClose();
	}, [onClose]);

	useOverlayEscape("play-read-prefs", open, dismissPopover, "popover");

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target === null) return;
			const path =
				typeof event.composedPath === "function" ? event.composedPath() : [];
			if (
				boxRef.current !== null &&
				!path.includes(boxRef.current) &&
				target.closest(".readprefs-trigger, .headmenu") === null
			) {
				dismissPopover();
			}
		};
		window.addEventListener("pointerdown", onPointer);
		return () => {
			window.removeEventListener("pointerdown", onPointer);
		};
	}, [open, dismissPopover]);

	if (!open) return null;

	const isDefault =
		prefs.font === DEFAULT_READING_PREFS.font &&
		prefs.size === DEFAULT_READING_PREFS.size &&
		prefs.leading === DEFAULT_READING_PREFS.leading &&
		prefs.width === DEFAULT_READING_PREFS.width &&
		prefs.indent === DEFAULT_READING_PREFS.indent &&
		!lowPower &&
		proseEntityLinks &&
		worldPulseOn &&
		readingStyle === "book" &&
		autoHideHeader &&
		activeAccent === "cinnabar" &&
		displayTheme !== "oled" &&
		displayTheme !== "warm-paper";

	return (
		<section ref={boxRef} className="readprefs-pop" aria-label="阅读排版设置">
			<div className="readprefs-head">
				<strong>阅读排版与外观</strong>
				{isDefault ? null : (
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							setPrefs(resetReadingPrefs());
							setLowPowerState(setLowPower(false));
							setProseEntityLinksState(setProseEntityLinks(true));
							setWorldPulseOnState(setWorldPulseEnabled(true));
							setReadingStyleState(setReadingStyle("book"));
							setAutoHideHeaderState(setAutoHideHeader(true));
							setActiveAccent(commitAccent("cinnabar"));
							if (displayTheme === "oled" || displayTheme === "warm-paper") {
								setDisplayTheme("auto");
								setDisplayThemeState("auto");
							}
						}}
					>
						恢复默认
					</button>
				)}
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">外观</span>
				<fieldset className="readprefs-opts" aria-label="界面外观">
					{DISPLAY_THEME_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							aria-pressed={displayTheme === opt.v}
							onClick={() => {
								setDisplayTheme(opt.v);
								setDisplayThemeState(opt.v);
							}}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">强调色</span>
				<div className="readprefs-accent-col">
					<fieldset className="readprefs-opts" aria-label="白名单强调色">
						{ACCENT_PRESETS.map((opt) => (
							<button
								key={opt.v}
								type="button"
								className="btn sm readprefs-swatch"
								aria-pressed={activeAccent === opt.v}
								title={`点击立即应用「${opt.label}」强调色`}
								onClick={() => setActiveAccent(commitAccent(opt.v))}
							>
								<span
									className="readprefs-dot"
									data-swatch={opt.v}
									aria-hidden="true"
								/>
								<span>{opt.label}</span>
							</button>
						))}
					</fieldset>
				</div>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">阅读风格</span>
				<fieldset className="readprefs-opts" aria-label="阅读排版风格">
					{READING_STYLE_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							title={opt.hint}
							aria-pressed={readingStyle === opt.v}
							onClick={() => setReadingStyleState(setReadingStyle(opt.v))}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">字体</span>
				<fieldset className="readprefs-opts" aria-label="正文字体">
					{FONT_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							aria-pressed={prefs.font === opt.v}
							onClick={() => setPrefs(setReadingPrefs({ font: opt.v }))}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">字号</span>
				<fieldset className="readprefs-opts" aria-label="正文字号">
					{SIZE_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							aria-pressed={prefs.size === opt.v}
							onClick={() => setPrefs(setReadingPrefs({ size: opt.v }))}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">行距</span>
				<fieldset className="readprefs-opts" aria-label="正文行距">
					{LEADING_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							aria-pressed={prefs.leading === opt.v}
							onClick={() => setPrefs(setReadingPrefs({ leading: opt.v }))}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">栏宽</span>
				<fieldset className="readprefs-opts" aria-label="正文栏宽">
					{WIDTH_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							aria-pressed={prefs.width === opt.v}
							onClick={() => setPrefs(setReadingPrefs({ width: opt.v }))}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">首行缩进</span>
				<fieldset className="readprefs-opts" aria-label="首行缩进">
					{INDENT_OPTIONS.map((opt) => (
						<button
							key={opt.v}
							type="button"
							className="btn sm"
							aria-pressed={prefs.indent === opt.v}
							onClick={() => setPrefs(setReadingPrefs({ indent: opt.v }))}
						>
							{opt.label}
						</button>
					))}
				</fieldset>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">正文实体</span>
				<div className="readprefs-switch-row">
					<button
						type="button"
						className="btn sm"
						role="switch"
						aria-checked={proseEntityLinks}
						aria-label="正文实体速览高亮"
						title="点击正文中的人物与地点名可弹出速览卡片"
						onClick={() =>
							setProseEntityLinksState(setProseEntityLinks(!proseEntityLinks))
						}
					>
						实体速览 · {proseEntityLinks ? "已开启" : "关闭"}
					</button>
				</div>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">世界脉搏</span>
				<div className="readprefs-switch-row">
					<button
						type="button"
						className="btn sm"
						role="switch"
						aria-checked={worldPulseOn}
						aria-label="楼底世界脉搏微胶囊"
						title="每楼落定后在正文下方轻盈展示状态变化、秘密与提醒，点开即改即锁"
						onClick={() =>
							setWorldPulseOnState(setWorldPulseEnabled(!worldPulseOn))
						}
					>
						世界脉搏 · {worldPulseOn ? "已开启" : "关闭"}
					</button>
				</div>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">自动隐壳</span>
				<div className="readprefs-switch-row">
					<button
						type="button"
						className="btn sm"
						role="switch"
						aria-checked={autoHideHeader}
						aria-label="滚读时自动隐藏顶栏"
						title="持续向下阅读时柔和退隐顶栏，向上轻滚或悬停顶部即刻唤回"
						onClick={() =>
							setAutoHideHeaderState(setAutoHideHeader(!autoHideHeader))
						}
					>
						自动隐壳 · {autoHideHeader ? "已开启" : "关闭"}
					</button>
				</div>
			</div>
			<div className="readprefs-row">
				<span className="readprefs-lbl">省电</span>
				<div className="readprefs-switch-row">
					<button
						type="button"
						className="btn sm"
						role="switch"
						aria-checked={lowPower}
						aria-label="省电定格动效"
						title="关闭页面转场与非必要动画，降低手机与轻薄本耗电"
						onClick={() => setLowPowerState(setLowPower(!lowPower))}
					>
						定格动效 · {lowPower ? "已开启" : "关闭"}
					</button>
				</div>
			</div>
		</section>
	);
}
