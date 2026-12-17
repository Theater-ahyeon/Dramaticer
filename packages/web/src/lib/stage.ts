import { reportRuntimeDiagnostic } from "./runtime-diagnostics";
/** 舞台：界面与三维背景之间的一条窄通道，外加主题与页面转场。背景只读这里的状态，不反过来依赖页面。 */
import {
	type DisplayTheme,
	OLED_KEY,
	READING_THEME_PACKS,
	THEMES,
	THEME_KEY,
	type Theme,
	type ThemePackId,
	WARM_PAPER_KEY,
	applyTheme,
	applyThemePack,
	clearStoredThemePack,
	onThemePackChange,
	setThemePack,
	storedDisplayTheme,
	storedOled,
	storedTheme,
	storedThemePack,
	storedWarmPaper,
} from "./theme-packs";

export {
	READING_THEME_PACKS,
	onThemePackChange,
	setThemePack,
	storedDisplayTheme,
	storedOled,
	storedTheme,
	storedThemePack,
	storedWarmPaper,
	type DisplayTheme,
	type Theme,
	type ThemePackId,
};

export type RouteName =
	| "library"
	| "worldsmith"
	| "canon"
	| "play"
	| "memory"
	| "outline"
	| "lore"
	| "prefs"
	| "settings"
	| "classic"
	| "login";

/** 导航栏里的先后顺序；转场按它决定往上还是往下滑。 */
const ORDER: readonly RouteName[] = [
	"library",
	"worldsmith",
	"canon",
	"play",
	"memory",
	"outline",
	"lore",
	"prefs",
	"settings",
];

export function routeOf(pathname: string): RouteName {
	if (pathname === "/") return "library";
	if (pathname === "/login") return "login";
	if (pathname.startsWith("/settings")) return "settings";
	if (pathname.startsWith("/worldsmith")) return "worldsmith";
	if (pathname.startsWith("/canon")) return "canon";
	const view = pathname.split("/")[3];
	return (ORDER as readonly string[]).includes(view ?? "")
		? (view as RouteName)
		: "classic";
}

type PulseListener = (strength: number) => void;

const pulseListeners = new Set<PulseListener>();

export const stage = {
	route: "library" as RouteName,
	writing: false,
	/** 海面上荡开一圈光：玩家推进、发送、换页时调用。 */
	pulse(strength = 1): void {
		for (const listener of pulseListeners) listener(strength);
	},
	onPulse(listener: PulseListener): () => void {
		pulseListeners.add(listener);
		return () => {
			pulseListeners.delete(listener);
		};
	},
	setWriting(value: boolean): void {
		stage.writing = value;
		if (typeof document === "undefined") return;
		if (value) document.documentElement.dataset.writing = "";
		else delete document.documentElement.dataset.writing;
	},
};

export function reducedMotion(): boolean {
	if (typeof document !== "undefined") {
		if (document.documentElement.dataset.lowPower === "1") return true;
	}
	if (storedLowPower()) return true;
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

// ---- 页面转场 ----

let settle: (() => void) | null = null;
let transitionSeq = 0;
let themeSeq = 0;

/** 新页面已经提交到 DOM；外壳在 layout effect 里调用。 */
export function routeCommitted(): void {
	settle?.();
	settle = null;
}

function direction(from: RouteName, to: RouteName): string {
	if (from === "library" && to !== "library") return "in";
	if (to === "library" && from !== "library") return "out";
	const fromIdx = ORDER.indexOf(from);
	const toIdx = ORDER.indexOf(to);
	if (fromIdx === -1 || toIdx === -1) return "in";
	return toIdx >= fromIdx ? "down" : "up";
}

/**
 * 带转场地换页。路由的状态更新走 React 的 transition，不会同步提交，
 * 所以回调返回一个等到新页面真正提交才结束的 promise，浏览器才能拍到新页面。
 */
export function travel(toPath: string, change: () => void): void {
	const from = routeOf(window.location.pathname);
	const to = routeOf(toPath.split("?")[0] ?? toPath);
	const samePage =
		(toPath.split("?")[0] ?? toPath) === window.location.pathname;
	if (
		samePage ||
		reducedMotion() ||
		typeof document.startViewTransition !== "function"
	) {
		change();
		return;
	}
	const seq = ++transitionSeq;
	const root = document.documentElement;
	root.dataset.dir = direction(from, to);
	stage.pulse(0.6);
	const transition = document.startViewTransition(
		() =>
			new Promise<void>((resolve) => {
				settle?.();
				settle = resolve;
				change();
				// 路由没有变化（例如被拦下）时也要放行。
				setTimeout(resolve, 400);
			}),
	);
	transition.finished.finally(() => {
		if (transitionSeq === seq) {
			delete root.dataset.dir;
		}
	});
}

// ---- 主题（含护眼暖纸与 OLED 纯黑，同时保持 Theme 三态类型兼容外壳与全局设置） ----

export const DISPLAY_THEME_OPTIONS: readonly {
	readonly v: DisplayTheme;
	readonly label: string;
}[] = [
	{ v: "auto", label: "跟随系统" },
	{ v: "light", label: "亮色" },
	{ v: "warm-paper", label: "暖纸" },
	{ v: "dark", label: "暗色" },
	{ v: "oled", label: "OLED 纯黑" },
];

const THEME_EVENT = "dramaticer:theme";

/** 导航栏的按钮和设置页的「外观」都能改主题，改了互相通知。 */
export function onThemeChange(listener: (theme: Theme) => void): () => void {
	const handle = () => listener(storedTheme());
	window.addEventListener(THEME_EVENT, handle);
	return () => window.removeEventListener(THEME_EVENT, handle);
}

/** 订阅完整视觉主题（包含护眼暖纸与 OLED 纯黑）。 */
export function onDisplayThemeChange(
	listener: (theme: DisplayTheme) => void,
): () => void {
	const handle = () => listener(storedDisplayTheme());
	window.addEventListener(THEME_EVENT, handle);
	return () => window.removeEventListener(THEME_EVENT, handle);
}

function commitVisualTheme(
	theme: Theme,
	oled: boolean,
	warmPaper: boolean,
): void {
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(THEME_EVENT));
	}
	if (typeof document === "undefined") return;
	if (reducedMotion() || typeof document.startViewTransition !== "function") {
		applyTheme(theme, oled, warmPaper);
		return;
	}
	const seq = ++themeSeq;
	const root = document.documentElement;
	root.classList.add("theme-swap");
	const transition = document.startViewTransition(() =>
		applyTheme(theme, oled, warmPaper),
	);
	transition.finished.finally(() => {
		if (themeSeq === seq) {
			root.classList.remove("theme-swap");
		}
	});
}

/** 换主题：整页淡入新主题；系统要求减少动效或省电模式时直接切换。 */
export function setTheme(theme: Theme): void {
	try {
		localStorage.setItem(THEME_KEY, theme);
		localStorage.removeItem(OLED_KEY);
		localStorage.removeItem(WARM_PAPER_KEY);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "stage.theme.oled.reset",
			fallback: "仅本次会话应用主题",
			error,
		});
	}
	clearStoredThemePack();
	commitVisualTheme(theme, false, false);
}

/** 切换包含护眼暖纸与 OLED 纯黑的视觉外观。 */
export function setDisplayTheme(theme: DisplayTheme): void {
	if (theme === "oled") {
		try {
			localStorage.setItem(THEME_KEY, "dark");
			localStorage.setItem(OLED_KEY, "1");
			localStorage.removeItem(WARM_PAPER_KEY);
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "stage.theme.oled.write",
				fallback: "仅本次会话应用主题",
				error,
			});
		}
		clearStoredThemePack();
		commitVisualTheme("dark", true, false);
		return;
	}
	if (theme === "warm-paper") {
		try {
			localStorage.setItem(THEME_KEY, "light");
			localStorage.setItem(WARM_PAPER_KEY, "1");
			localStorage.removeItem(OLED_KEY);
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "stage.theme.warm-paper.write",
				fallback: "仅本次会话应用主题",
				error,
			});
		}
		clearStoredThemePack();
		commitVisualTheme("light", false, true);
		return;
	}
	setTheme(theme);
}

export function nextTheme(theme: Theme): Theme {
	return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] ?? "auto";
}

// ---- 省电定格动效 ----

const LOW_POWER_KEY = "dramaticer.lowPower";
const LOW_POWER_EVENT = "dramaticer:lowPower";

export function storedLowPower(): boolean {
	try {
		return localStorage.getItem(LOW_POWER_KEY) === "1";
	} catch {
		return false;
	}
}

function applyLowPower(enabled: boolean): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (enabled) root.dataset.lowPower = "1";
	else delete root.dataset.lowPower;
}

export function setLowPower(enabled: boolean): boolean {
	try {
		if (enabled) localStorage.setItem(LOW_POWER_KEY, "1");
		else localStorage.removeItem(LOW_POWER_KEY);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "stage.low-power.write",
			fallback: "仅本次会话应用低功耗状态",
			error,
		});
	}
	applyLowPower(enabled);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(LOW_POWER_EVENT));
	}
	return enabled;
}

export function onLowPowerChange(
	listener: (enabled: boolean) => void,
): () => void {
	const handle = () => listener(storedLowPower());
	window.addEventListener(LOW_POWER_EVENT, handle);
	return () => window.removeEventListener(LOW_POWER_EVENT, handle);
}

// ---- 白名单强调色与即时试穿（不落盘预览，退出无损还原） ----

export type AccentPreset = "cinnabar" | "indigo" | "jade" | "amber" | "plum";

export const ACCENT_PRESETS: readonly {
	readonly v: AccentPreset;
	readonly label: string;
}[] = [
	{ v: "cinnabar", label: "朱砂" },
	{ v: "indigo", label: "青黛" },
	{ v: "jade", label: "松石" },
	{ v: "amber", label: "琥珀" },
	{ v: "plum", label: "紫棠" },
];

const ACCENT_KEY = "dramaticer.accent";
const ACCENT_EVENT = "dramaticer:accent";
const ACCENT_WHITELIST: readonly AccentPreset[] = ACCENT_PRESETS.map(
	(item) => item.v,
);

export function isAccentPreset(value: unknown): value is AccentPreset {
	return (
		typeof value === "string" &&
		ACCENT_WHITELIST.includes(value as AccentPreset)
	);
}

export function storedAccent(): AccentPreset {
	try {
		const value = localStorage.getItem(ACCENT_KEY);
		return isAccentPreset(value) ? value : "cinnabar";
	} catch {
		return "cinnabar";
	}
}

function applyAccent(accent: AccentPreset): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (accent === "cinnabar") delete root.dataset.accent;
	else root.dataset.accent = accent;
}

/** 即时试穿白名单强调色：仅写入根元素 data-accent，不写 localStorage。 */
export function previewAccent(accent: AccentPreset): AccentPreset {
	const safe: AccentPreset = isAccentPreset(accent) ? accent : "cinnabar";
	applyAccent(safe);
	return safe;
}

/** 应用并持久化白名单强调色，同时通知主题订阅者同步沙箱令牌。 */
export function commitAccent(accent: AccentPreset): AccentPreset {
	const safe: AccentPreset = isAccentPreset(accent) ? accent : "cinnabar";
	try {
		if (safe === "cinnabar") localStorage.removeItem(ACCENT_KEY);
		else localStorage.setItem(ACCENT_KEY, safe);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "stage.accent.write",
			fallback: "仅本次会话应用强调色",
			error,
		});
	}
	applyAccent(safe);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(ACCENT_EVENT));
		window.dispatchEvent(new Event(THEME_EVENT));
	}
	return safe;
}

/** 退出试穿：无损还原为已保存的强调色。 */
export function cancelAccentPreview(): AccentPreset {
	const saved = storedAccent();
	applyAccent(saved);
	return saved;
}

export function onAccentChange(
	listener: (accent: AccentPreset) => void,
): () => void {
	const handle = () => listener(storedAccent());
	window.addEventListener(ACCENT_EVENT, handle);
	return () => window.removeEventListener(ACCENT_EVENT, handle);
}

// ---- 阅读排版（字号、行距、栏宽与字体；默认现代无衬线，绝不回退 SimSun） ----

export type ProseFont = "sans" | "serif";
export type ReadingSize = "sm" | "md" | "lg" | "xl";
export type ReadingLeading = "compact" | "normal" | "relaxed";
export type ReadingWidth = "narrow" | "standard" | "wide";
export type ReadingIndent = "none" | "indent";

export interface ReadingPrefs {
	readonly font: ProseFont;
	readonly size: ReadingSize;
	readonly leading: ReadingLeading;
	readonly width: ReadingWidth;
	readonly indent: ReadingIndent;
}

export const DEFAULT_READING_PREFS: ReadingPrefs = {
	font: "serif",
	size: "md",
	leading: "normal",
	width: "standard",
	indent: "none",
};

const PROSE_FONT_KEY = "dramaticer.proseFont";
const PROSE_FONT_EVENT = "dramaticer:proseFont";
const READING_PREFS_KEY = "dramaticer.readingPrefs";
const READING_PREFS_EVENT = "dramaticer:readingPrefs";

const READING_SIZES: readonly ReadingSize[] = ["sm", "md", "lg", "xl"];
const READING_LEADINGS: readonly ReadingLeading[] = [
	"compact",
	"normal",
	"relaxed",
];
const READING_WIDTHS: readonly ReadingWidth[] = ["narrow", "standard", "wide"];
const READING_INDENTS: readonly ReadingIndent[] = ["none", "indent"];

export function storedProseFont(): ProseFont {
	try {
		const saved = localStorage.getItem(PROSE_FONT_KEY);
		return saved === "serif" || saved === "sans"
			? saved
			: DEFAULT_READING_PREFS.font;
	} catch {
		return DEFAULT_READING_PREFS.font;
	}
}

function applyProseFont(font: ProseFont): void {
	const root = document.documentElement;
	if (font === "serif") root.dataset.proseFont = "serif";
	else delete root.dataset.proseFont;
}

export function onProseFontChange(
	listener: (font: ProseFont) => void,
): () => void {
	const handle = () => listener(storedProseFont());
	window.addEventListener(PROSE_FONT_EVENT, handle);
	return () => window.removeEventListener(PROSE_FONT_EVENT, handle);
}

export function setProseFont(font: ProseFont): void {
	try {
		localStorage.setItem(PROSE_FONT_KEY, font);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "stage.prose-font.write",
			fallback: "仅本次会话应用正文字体",
			error,
		});
	}
	applyProseFont(font);
	window.dispatchEvent(new Event(PROSE_FONT_EVENT));
	window.dispatchEvent(new Event(READING_PREFS_EVENT));
}

export function storedReadingPrefs(): ReadingPrefs {
	const font = storedProseFont();
	try {
		const raw = localStorage.getItem(READING_PREFS_KEY);
		if (!raw) return { ...DEFAULT_READING_PREFS, font };
		const parsed = JSON.parse(raw) as Partial<ReadingPrefs>;
		return {
			font,
			size: READING_SIZES.includes(parsed.size as ReadingSize)
				? (parsed.size as ReadingSize)
				: DEFAULT_READING_PREFS.size,
			leading: READING_LEADINGS.includes(parsed.leading as ReadingLeading)
				? (parsed.leading as ReadingLeading)
				: DEFAULT_READING_PREFS.leading,
			width: READING_WIDTHS.includes(parsed.width as ReadingWidth)
				? (parsed.width as ReadingWidth)
				: DEFAULT_READING_PREFS.width,
			indent: READING_INDENTS.includes(parsed.indent as ReadingIndent)
				? (parsed.indent as ReadingIndent)
				: DEFAULT_READING_PREFS.indent,
		};
	} catch {
		return { ...DEFAULT_READING_PREFS, font };
	}
}

function applyReadingPrefs(prefs: ReadingPrefs): void {
	applyProseFont(prefs.font);
	const root = document.documentElement;
	if (prefs.size === DEFAULT_READING_PREFS.size) delete root.dataset.readSize;
	else root.dataset.readSize = prefs.size;
	if (prefs.leading === DEFAULT_READING_PREFS.leading)
		delete root.dataset.readLh;
	else root.dataset.readLh = prefs.leading;
	if (prefs.width === DEFAULT_READING_PREFS.width) delete root.dataset.readW;
	else root.dataset.readW = prefs.width;
	if (prefs.indent === DEFAULT_READING_PREFS.indent)
		delete root.dataset.readIndent;
	else root.dataset.readIndent = prefs.indent;
}

export function onReadingPrefsChange(
	listener: (prefs: ReadingPrefs) => void,
): () => void {
	const handle = () => listener(storedReadingPrefs());
	window.addEventListener(READING_PREFS_EVENT, handle);
	return () => window.removeEventListener(READING_PREFS_EVENT, handle);
}

export function setReadingPrefs(patch: Partial<ReadingPrefs>): ReadingPrefs {
	const next: ReadingPrefs = { ...storedReadingPrefs(), ...patch };
	try {
		localStorage.setItem(PROSE_FONT_KEY, next.font);
		localStorage.setItem(
			READING_PREFS_KEY,
			JSON.stringify({
				size: next.size,
				leading: next.leading,
				width: next.width,
				indent: next.indent,
			}),
		);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "stage.reading-prefs.write",
			fallback: "仅本次会话应用阅读偏好",
			error,
		});
	}
	applyReadingPrefs(next);
	window.dispatchEvent(new Event(PROSE_FONT_EVENT));
	window.dispatchEvent(new Event(READING_PREFS_EVENT));
	return next;
}

export function resetReadingPrefs(): ReadingPrefs {
	return setReadingPrefs(DEFAULT_READING_PREFS);
}

export {
	onProseEntityLinksChange,
	setProseEntityLinks,
	storedProseEntityLinks,
} from "./entity-matcher";

if (typeof document !== "undefined") {
	applyTheme(storedTheme(), storedOled(), storedWarmPaper());
	applyThemePack(storedThemePack());
	applyLowPower(storedLowPower());
	applyAccent(storedAccent());
	applyReadingPrefs(storedReadingPrefs());
}
