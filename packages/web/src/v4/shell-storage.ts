import type { DisplayTheme, Theme } from "./stage";

const LAST_STORY_KEY = "dramaticer.lastStory";
const RAIL_COLLAPSED_KEY = "dramaticer.railCollapsed";

export function storedRailCollapsed(): boolean {
	try {
		return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1";
	} catch {
		return false;
	}
}

export function saveRailCollapsed(collapsed: boolean): void {
	try {
		localStorage.setItem(RAIL_COLLAPSED_KEY, collapsed ? "1" : "0");
	} catch {
		// 隐私模式下仅本次生效。
	}
}

export function rememberStory(storyId: string): void {
	try {
		localStorage.setItem(LAST_STORY_KEY, storyId);
	} catch {
		// 隐私模式下存不了也不影响使用。
	}
}

export function lastStory(): string | null {
	try {
		return localStorage.getItem(LAST_STORY_KEY);
	} catch {
		return null;
	}
}

export const DISPLAY_THEME_CYCLE: readonly DisplayTheme[] = [
	"auto",
	"dark",
	"oled",
	"light",
	"warm-paper",
];

export function nextDisplayTheme(current: DisplayTheme): DisplayTheme {
	const index = DISPLAY_THEME_CYCLE.indexOf(current);
	return (
		DISPLAY_THEME_CYCLE[(index + 1) % DISPLAY_THEME_CYCLE.length] ?? "auto"
	);
}

export function toShellNavTheme(displayTheme: DisplayTheme): Theme {
	if (displayTheme === "oled") return "dark";
	if (displayTheme === "warm-paper") return "light";
	return displayTheme;
}

export function forgetStory(): void {
	try {
		localStorage.removeItem(LAST_STORY_KEY);
	} catch {
		// 隐私模式下忽略即可。
	}
}
