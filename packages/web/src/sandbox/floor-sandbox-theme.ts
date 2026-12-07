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
	const style = getComputedStyle(root);
	const variables: Record<string, string> = {};
	for (const name of FLOOR_THEME_VARIABLES) {
		const value = style.getPropertyValue(name).trim();
		if (value.length > 0) variables[name] = value;
	}
	if (variables["--paper"] === undefined) {
		const paper = variables["--sheet"] ?? variables["--bg"];
		if (paper !== undefined) variables["--paper"] = paper;
	}
	return { dataTheme: root.dataset.theme ?? null, variables };
}

/** 沙箱 iframe 基础样式（主题色盘与正文排版基线）。 */
export const FLOOR_SANDBOX_BASE_STYLE = `html { color-scheme: light; }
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

/** 沙箱内部应用宿主主题变量的脚本片段。 */
export const FLOOR_SANDBOX_THEME_SHIM = `	function applyTheme(theme) {
		if (!theme) return;
		if (theme.dataTheme) root.setAttribute("data-theme", theme.dataTheme);
		else root.removeAttribute("data-theme");
		var variables = theme.variables || {};
		for (var name in variables) {
			root.style.setProperty(name, variables[name]);
		}
	}`;
