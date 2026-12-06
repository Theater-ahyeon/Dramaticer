/** 舞台：界面与三维背景之间的一条窄通道，外加主题与页面转场。背景只读这里的状态，不反过来依赖页面。 */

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
	return (
		typeof window !== "undefined" &&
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

// ---- 主题 ----

export type Theme = "auto" | "light" | "dark";

const THEME_KEY = "dramaticer.theme";
const THEMES: readonly Theme[] = ["auto", "dark", "light"];

export function storedTheme(): Theme {
	try {
		const value = localStorage.getItem(THEME_KEY);
		return THEMES.includes(value as Theme) ? (value as Theme) : "auto";
	} catch {
		return "auto";
	}
}

function applyTheme(theme: Theme): void {
	const root = document.documentElement;
	if (theme === "auto") delete root.dataset.theme;
	else root.dataset.theme = theme;
}

const THEME_EVENT = "dramaticer:theme";

/** 导航栏的按钮和设置页的「外观」都能改主题，改了互相通知。 */
export function onThemeChange(listener: (theme: Theme) => void): () => void {
	const handle = () => listener(storedTheme());
	window.addEventListener(THEME_EVENT, handle);
	return () => window.removeEventListener(THEME_EVENT, handle);
}

/** 换主题：整页淡入新主题；系统要求减少动效时直接切换。 */
export function setTheme(theme: Theme): void {
	try {
		localStorage.setItem(THEME_KEY, theme);
	} catch {
		// 存不了就只在这一次生效。
	}
	window.dispatchEvent(new Event(THEME_EVENT));
	if (reducedMotion() || typeof document.startViewTransition !== "function") {
		applyTheme(theme);
		return;
	}
	const seq = ++themeSeq;
	const root = document.documentElement;
	root.classList.add("theme-swap");
	const transition = document.startViewTransition(() => applyTheme(theme));
	transition.finished.finally(() => {
		if (themeSeq === seq) {
			root.classList.remove("theme-swap");
		}
	});
}

export function nextTheme(theme: Theme): Theme {
	return THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length] ?? "auto";
}

// ---- 阅读排版（字号、行距、栏宽与字体；默认现代无衬线，绝不回退 SimSun） ----

export type ProseFont = "sans" | "serif";
export type ReadingSize = "sm" | "md" | "lg" | "xl";
export type ReadingLeading = "compact" | "normal" | "relaxed";
export type ReadingWidth = "narrow" | "standard" | "wide";

export interface ReadingPrefs {
	readonly font: ProseFont;
	readonly size: ReadingSize;
	readonly leading: ReadingLeading;
	readonly width: ReadingWidth;
}

export const DEFAULT_READING_PREFS: ReadingPrefs = {
	font: "sans",
	size: "md",
	leading: "normal",
	width: "standard",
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

export function storedProseFont(): ProseFont {
	try {
		return localStorage.getItem(PROSE_FONT_KEY) === "serif" ? "serif" : "sans";
	} catch {
		return "sans";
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
	} catch {
		// 隐私模式下仅当次生效。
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
			}),
		);
	} catch {
		// 隐私模式下仅当次生效。
	}
	applyReadingPrefs(next);
	window.dispatchEvent(new Event(PROSE_FONT_EVENT));
	window.dispatchEvent(new Event(READING_PREFS_EVENT));
	return next;
}

export function resetReadingPrefs(): ReadingPrefs {
	return setReadingPrefs(DEFAULT_READING_PREFS);
}

if (typeof document !== "undefined") {
	applyTheme(storedTheme());
	applyReadingPrefs(storedReadingPrefs());
}
