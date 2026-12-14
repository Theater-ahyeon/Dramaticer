import { reportRuntimeDiagnostic } from "./runtime-diagnostics";

export type Theme = "auto" | "light" | "dark";
export type DisplayTheme = Theme | "warm-paper" | "oled";

export const THEME_KEY = "dramaticer.theme";
export const OLED_KEY = "dramaticer.oled";
export const WARM_PAPER_KEY = "dramaticer.warmPaper";
export const THEMES: readonly Theme[] = ["auto", "dark", "light"];

export function storedTheme(): Theme {
	try {
		const value = localStorage.getItem(THEME_KEY);
		return THEMES.includes(value as Theme) ? (value as Theme) : "auto";
	} catch {
		return "auto";
	}
}

export function storedOled(): boolean {
	try {
		return localStorage.getItem(OLED_KEY) === "1";
	} catch {
		return false;
	}
}

export function storedWarmPaper(): boolean {
	try {
		return localStorage.getItem(WARM_PAPER_KEY) === "1";
	} catch {
		return false;
	}
}

export function storedDisplayTheme(): DisplayTheme {
	if (storedOled()) return "oled";
	if (storedWarmPaper()) return "warm-paper";
	return storedTheme();
}

export function applyTheme(
	theme: Theme,
	oled = false,
	warmPaper = false,
): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (oled) {
		root.dataset.theme = "dark";
		root.dataset.oled = "1";
		delete root.dataset.warmPaper;
		return;
	}
	delete root.dataset.oled;
	if (warmPaper) {
		root.dataset.theme = "light";
		root.dataset.warmPaper = "1";
		return;
	}
	delete root.dataset.warmPaper;
	if (theme === "auto") delete root.dataset.theme;
	else root.dataset.theme = theme;
}

export type ThemePackId =
	| "default"
	| "mist-paper"
	| "warm-apricot"
	| "cyan-ink-night"
	| "pine-soot-care";

export const READING_THEME_PACKS: readonly {
	readonly id: ThemePackId;
	readonly label: string;
	readonly baseTheme: "light" | "dark" | null;
}[] = [
	{ id: "default", label: "素纸默认", baseTheme: null },
	{ id: "mist-paper", label: "晨雾宣纸", baseTheme: "light" },
	{ id: "warm-apricot", label: "暖杏旧书", baseTheme: "light" },
	{ id: "cyan-ink-night", label: "青墨夜间", baseTheme: "dark" },
	{ id: "pine-soot-care", label: "松烟护眼", baseTheme: "dark" },
];

const THEME_PACK_KEY = "dramaticer.themePack";
const THEME_PACK_EVENT = "dramaticer:themePack";
const THEME_EVENT = "dramaticer:theme";
const THEME_PACK_IDS: readonly ThemePackId[] = READING_THEME_PACKS.map(
	(item) => item.id,
);

export function storedThemePack(): ThemePackId {
	try {
		const value = localStorage.getItem(THEME_PACK_KEY);
		return value !== null && THEME_PACK_IDS.includes(value as ThemePackId)
			? (value as ThemePackId)
			: "default";
	} catch {
		return "default";
	}
}

export function clearStoredThemePack(): void {
	try {
		localStorage.removeItem(THEME_PACK_KEY);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "theme-pack.reset",
			fallback: "仅本次会话恢复默认主题包",
			error,
		});
	}
	applyThemePack("default");
}

export function applyThemePack(pack: ThemePackId): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (pack === "default") {
		delete root.dataset.themePack;
		applyTheme(storedTheme(), storedOled(), storedWarmPaper());
		return;
	}
	root.dataset.themePack = pack;
	const meta = READING_THEME_PACKS.find((item) => item.id === pack);
	if (meta?.baseTheme) {
		delete root.dataset.oled;
		delete root.dataset.warmPaper;
		root.dataset.theme = meta.baseTheme;
	}
}

export function setThemePack(pack: ThemePackId): ThemePackId {
	const safe = THEME_PACK_IDS.includes(pack) ? pack : "default";
	try {
		if (safe === "default") localStorage.removeItem(THEME_PACK_KEY);
		else localStorage.setItem(THEME_PACK_KEY, safe);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "theme-pack.write",
			fallback: "仅本次会话应用主题包",
			error,
		});
	}
	applyThemePack(safe);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(THEME_PACK_EVENT));
		window.dispatchEvent(new Event(THEME_EVENT));
	}
	return safe;
}

export function onThemePackChange(
	listener: (pack: ThemePackId) => void,
): () => void {
	const handle = () => listener(storedThemePack());
	window.addEventListener(THEME_PACK_EVENT, handle);
	return () => window.removeEventListener(THEME_PACK_EVENT, handle);
}
