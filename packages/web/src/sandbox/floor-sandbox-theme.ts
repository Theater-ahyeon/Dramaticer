/** 同步到楼层沙箱内的宿主主题变量清单。 */
export const FLOOR_THEME_VARIABLES = [
	"--bg",
	"--bg2",
	"--sheet",
	"--paper",
	"--raise",
	"--field",
	"--ink",
	"--muted",
	"--slate",
	"--line",
	"--line-strong",
	"--soft",
	"--cinnabar",
	"--cinnabar-ink",
	"--cinnabar-wash",
	"--ok",
	"--bad",
	"--gold",
	"--gold-ink",
	"--teal",
	"--accent",
	"--accent-soft",
	"--f-display",
	"--f-prose",
	"--f-ui",
	"--f-data",
	"--lh-prose",
	"--t-base",
] as const;

export interface FloorSandboxTheme {
	/** 父页面的 `data-theme`；跟随系统时为空，由 iframe 的媒体查询决定。 */
	readonly dataTheme: string | null;
	readonly variables: Readonly<Record<string, string>>;
}

/** 把主界面的 CSS 变量抄进沙箱；主题切换时父页面再推一次。 */
export function readFloorSandboxTheme(): FloorSandboxTheme {
	const root = document.documentElement;
	const style =
		typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
	const variables: Record<string, string> = {};
	if (style !== null) {
		for (const name of FLOOR_THEME_VARIABLES) {
			const value = style.getPropertyValue(name).trim();
			if (value.length > 0) variables[name] = value;
		}
	}
	if (variables["--paper"] === undefined) {
		const paper = variables["--sheet"] ?? variables["--bg"];
		if (paper !== undefined) variables["--paper"] = paper;
	}
	return { dataTheme: root.dataset.theme ?? null, variables };
}

/** 沙箱 iframe 基础样式（主题色盘、酒馆兼容语义变量与正文排版基线）。 */
export const FLOOR_SANDBOX_BASE_STYLE = `:root {
	--TH-viewport-height: 8.6px;
	--SmartThemeBodyColor: var(--ink, #e2e8f0);
	--SmartThemeEmColor: var(--muted, #94a3b8);
	--SmartThemeQuoteColor: var(--gold, #e18a24);
	--SmartThemeUnderlineColor: var(--teal, #6ee7b7);
	--SmartThemeBlurTintColor: var(--sheet, #171717);
	--SmartThemeChatTintColor: var(--bg, #171717);
	--SmartThemeUserMesBlurTintColor: var(--raise, rgba(30, 30, 30, 0.9));
	--SmartThemeBotMesBlurTintColor: var(--raise, rgba(30, 30, 30, 0.9));
	--SmartThemeBorderColor: var(--line, rgba(148, 163, 184, 0.25));
	--SmartThemeShadowColor: rgba(0, 0, 0, 0.55);
}
html { color-scheme: light; }
html[data-theme="dark"] { color-scheme: dark; }
@media (prefers-color-scheme: dark) {
	html:not([data-theme="light"]) { color-scheme: dark; }
}
html, body { margin: 0; padding: 0; background: transparent; }
body {
	color: var(--ink, #211d18);
	font: 18px / var(--lh-prose, 1.9) var(--f-prose, "Source Han Serif SC", serif);
}
img { max-width: 100%; height: auto; }`;

/** 沙箱内部应用宿主主题变量与视口高度变量的脚本片段。 */
export const FLOOR_SANDBOX_THEME_SHIM = `	function applyTheme(theme) {
		if (!theme) return;
		if (theme.dataTheme) root.setAttribute("data-theme", theme.dataTheme);
		else root.removeAttribute("data-theme");
		var variables = theme.variables || {};
		for (var name in variables) {
			root.style.setProperty(name, variables[name]);
		}
	}
	function applyViewportHeight(vhPx) {
		if (typeof vhPx === "number" && isFinite(vhPx) && vhPx >= 3 && vhPx <= 30) {
			root.style.setProperty("--TH-viewport-height", vhPx.toFixed(3) + "px");
		}
	}`;
