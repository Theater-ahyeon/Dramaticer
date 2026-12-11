/**
 * 双轨外观运行时（Paper & Ink 默认 + 用户可选头像/壁纸/字体/自定义 CSS）：
 * - 通过 Data URL 持久化小型本地媒体（零 `URL.createObjectURL`，合规 Android 下载门禁）；
 * - 自定义 CSS 挂载到 `<style id="dramaticer-user-css">`；
 * - 检测到 `?safe_css=1` 时立即跳过并移除自定义样式，作为应急逃生舱。
 */

export const USER_CSS_STYLE_ID = "dramaticer-user-css";
const APPEARANCE_STORAGE_KEY = "dramaticer.next.appearance";

export interface UserAppearanceConfig {
	readonly avatarDataUrl: string | null;
	readonly wallpaperDataUrl: string | null;
	readonly customFontDataUrl: string | null;
	readonly customFontName: string | null;
	readonly customCss: string;
}

export const DEFAULT_USER_APPEARANCE: UserAppearanceConfig = Object.freeze({
	avatarDataUrl: null,
	wallpaperDataUrl: null,
	customFontDataUrl: null,
	customFontName: null,
	customCss: "",
});

export function isSafeCssMode(
	search: string = typeof window !== "undefined" ? window.location.search : "",
): boolean {
	if (!search) return false;
	const params = new URLSearchParams(
		search.startsWith("?") ? search : `?${search}`,
	);
	return params.get("safe_css") === "1";
}

export function loadUserAppearance(): UserAppearanceConfig {
	try {
		const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
		if (!raw) return DEFAULT_USER_APPEARANCE;
		const parsed = JSON.parse(raw) as Partial<UserAppearanceConfig>;
		return {
			avatarDataUrl:
				typeof parsed.avatarDataUrl === "string" ? parsed.avatarDataUrl : null,
			wallpaperDataUrl:
				typeof parsed.wallpaperDataUrl === "string"
					? parsed.wallpaperDataUrl
					: null,
			customFontDataUrl:
				typeof parsed.customFontDataUrl === "string"
					? parsed.customFontDataUrl
					: null,
			customFontName:
				typeof parsed.customFontName === "string"
					? parsed.customFontName
					: null,
			customCss: typeof parsed.customCss === "string" ? parsed.customCss : "",
		};
	} catch {
		return DEFAULT_USER_APPEARANCE;
	}
}

export function saveUserAppearance(
	patch: Partial<UserAppearanceConfig>,
	search?: string,
): UserAppearanceConfig {
	const next: UserAppearanceConfig = {
		...loadUserAppearance(),
		...patch,
	};
	try {
		localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// 隐私模式或超额时仍就地生效。
	}
	applyUserAppearance(next, search);
	return next;
}

export function applyUserAppearance(
	config: UserAppearanceConfig,
	search?: string,
): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (config.wallpaperDataUrl) {
		root.style.setProperty(
			"--next-user-wallpaper",
			`url("${config.wallpaperDataUrl.replace(/"/g, '\\"')}")`,
		);
		root.dataset.hasWallpaper = "1";
	} else {
		root.style.removeProperty("--next-user-wallpaper");
		delete root.dataset.hasWallpaper;
	}

	const existing = document.getElementById(USER_CSS_STYLE_ID);
	if (isSafeCssMode(search)) {
		existing?.remove();
		return;
	}

	const fontRule =
		config.customFontDataUrl && config.customFontName
			? `@font-face { font-family: "${config.customFontName.replace(/"/g, "")}"; src: url("${config.customFontDataUrl}"); font-display: swap; }\n.next-shell { --f-prose: "${config.customFontName.replace(/"/g, "")}", var(--f-ui); }\n`
			: "";
	const combinedCss = `${fontRule}${config.customCss}`.trim();
	if (!combinedCss) {
		existing?.remove();
		return;
	}
	const styleEl =
		existing instanceof HTMLStyleElement
			? existing
			: document.createElement("style");
	styleEl.id = USER_CSS_STYLE_ID;
	styleEl.textContent = combinedCss;
	if (!styleEl.isConnected) {
		document.head.appendChild(styleEl);
	}
}

export function readFileAsDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") resolve(reader.result);
			else reject(new Error("无法读取文件内容"));
		};
		reader.onerror = () => reject(new Error("文件读取失败"));
		reader.readAsDataURL(file);
	});
}
