/** 阅读样式（书卷 / 剧场群像 / 经典气泡）与阅读自动隐壳偏好（独立小模块，零额外依赖）。 */
export type ReadingStyle = "book" | "theater" | "bubble";

export const READING_STYLE_OPTIONS: readonly {
	readonly v: ReadingStyle;
	readonly label: string;
	readonly hint: string;
}[] = [
	{
		v: "book",
		label: "书卷",
		hint: "玩家行动融入纸感竖线引文，幕标居中留白",
	},
	{
		v: "theater",
		label: "剧场",
		hint: "群像对话带角色印章色标，一眼辨人",
	},
	{
		v: "bubble",
		label: "气泡",
		hint: "经典聊天右对齐对话气泡",
	},
];

const READING_STYLE_KEY = "dramaticer.readingStyle";
const READING_STYLE_EVENT = "dramaticer:readingStyle";
const AUTO_HIDE_HEADER_KEY = "dramaticer.autoHideHeader";
const AUTO_HIDE_HEADER_EVENT = "dramaticer:autoHideHeader";

const VALID_STYLES: readonly ReadingStyle[] = ["book", "theater", "bubble"];

export function storedReadingStyle(): ReadingStyle {
	try {
		const raw = localStorage.getItem(READING_STYLE_KEY);
		return VALID_STYLES.includes(raw as ReadingStyle)
			? (raw as ReadingStyle)
			: "book";
	} catch {
		return "book";
	}
}

export function applyReadingStyle(style: ReadingStyle): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (style === "book") delete root.dataset.readStyle;
	else root.dataset.readStyle = style;
}

export function setReadingStyle(style: ReadingStyle): ReadingStyle {
	const safe: ReadingStyle = VALID_STYLES.includes(style) ? style : "book";
	try {
		if (safe === "book") localStorage.removeItem(READING_STYLE_KEY);
		else localStorage.setItem(READING_STYLE_KEY, safe);
	} catch {
		// 隐私模式仅当次生效
	}
	applyReadingStyle(safe);
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(READING_STYLE_EVENT));
	}
	return safe;
}

export function onReadingStyleChange(
	listener: (style: ReadingStyle) => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const handle = () => listener(storedReadingStyle());
	window.addEventListener(READING_STYLE_EVENT, handle);
	return () => window.removeEventListener(READING_STYLE_EVENT, handle);
}

export function storedAutoHideHeader(): boolean {
	try {
		return localStorage.getItem(AUTO_HIDE_HEADER_KEY) !== "0";
	} catch {
		return true;
	}
}

export function setAutoHideHeader(enabled: boolean): boolean {
	try {
		localStorage.setItem(AUTO_HIDE_HEADER_KEY, enabled ? "1" : "0");
	} catch {
		// 隐私模式仅当次生效
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new Event(AUTO_HIDE_HEADER_EVENT));
	}
	return enabled;
}

export function onAutoHideHeaderChange(
	listener: (enabled: boolean) => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const handle = () => listener(storedAutoHideHeader());
	window.addEventListener(AUTO_HIDE_HEADER_EVENT, handle);
	return () => window.removeEventListener(AUTO_HIDE_HEADER_EVENT, handle);
}

/** 为剧场模式中的说话人分配确定性低饱和印章色槽（0..4），不硬编码任何色值。 */
export function speakerHueIndex(speaker: string): 0 | 1 | 2 | 3 | 4 {
	let hash = 0;
	const clean = speaker.trim();
	for (let i = 0; i < clean.length; i += 1) {
		hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;
	}
	return (hash % 5) as 0 | 1 | 2 | 3 | 4;
}

/** 提取角色姓名的首字印章文字。 */
export function speakerInitial(speaker: string): string {
	const clean = speaker.trim();
	if (clean === "") return "·";
	return Array.from(clean)[0] ?? "·";
}

if (typeof document !== "undefined") {
	applyReadingStyle(storedReadingStyle());
}
