/** 阅读排版：正文字号与行距。和主题一样是显示偏好，存在本地，不写进故事。 */

export type ReadingSize = "m" | "l" | "xl";
export type ReadingLeading = "tight" | "normal" | "loose";

export interface Reading {
	readonly size: ReadingSize;
	readonly leading: ReadingLeading;
}

interface SizeOption {
	readonly v: ReadingSize;
	readonly label: string;
	readonly scale: number;
}

interface LeadingOption {
	readonly v: ReadingLeading;
	readonly label: string;
	readonly line: number;
}

/** 标准档就是样式表里的原值：正文与原著都是 18px 为基准。 */
export const READING_SIZES: readonly SizeOption[] = [
	{ v: "m", label: "标准", scale: 1 },
	{ v: "l", label: "大", scale: 1.11 },
	{ v: "xl", label: "特大", scale: 1.22 },
];

export const READING_LEADINGS: readonly LeadingOption[] = [
	{ v: "tight", label: "紧", line: 1.7 },
	{ v: "normal", label: "标准", line: 1.9 },
	{ v: "loose", label: "松", line: 2.1 },
];

export const DEFAULT_READING: Reading = { size: "m", leading: "normal" };

const READING_KEY = "dramaticer.reading";

/** 存的东西可能被手改过或是旧版本，认不出来的部分退回默认值。 */
export function parseReading(text: string | null): Reading {
	if (text === null || text === "") return DEFAULT_READING;
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return DEFAULT_READING;
	}
	if (typeof value !== "object" || value === null) return DEFAULT_READING;
	const record = value as {
		readonly size?: unknown;
		readonly leading?: unknown;
	};
	const size = READING_SIZES.find((option) => option.v === record.size);
	const leading = READING_LEADINGS.find(
		(option) => option.v === record.leading,
	);
	return {
		size: size?.v ?? DEFAULT_READING.size,
		leading: leading?.v ?? DEFAULT_READING.leading,
	};
}

/** 样式表只认这两个变量：字号乘在基准上，行距直接换掉。 */
export function readingVars(
	reading: Reading,
): Readonly<Record<string, string>> {
	const size =
		READING_SIZES.find((option) => option.v === reading.size) ??
		READING_SIZES[0];
	const leading =
		READING_LEADINGS.find((option) => option.v === reading.leading) ??
		READING_LEADINGS[1];
	return {
		"--prose-scale": String(size?.scale ?? 1),
		"--lh-prose": String(leading?.line ?? 1.9),
	};
}

function applyReading(reading: Reading): void {
	const root = document.documentElement;
	for (const [name, value] of Object.entries(readingVars(reading))) {
		root.style.setProperty(name, value);
	}
}

export function storedReading(): Reading {
	try {
		return parseReading(localStorage.getItem(READING_KEY));
	} catch {
		return DEFAULT_READING;
	}
}

const READING_EVENT = "dramaticer:reading";

/** 全局设置和故事设置都能改排版，改了互相通知。 */
export function onReadingChange(
	listener: (reading: Reading) => void,
): () => void {
	const handle = () => listener(storedReading());
	window.addEventListener(READING_EVENT, handle);
	return () => window.removeEventListener(READING_EVENT, handle);
}

export function setReading(reading: Reading): void {
	try {
		localStorage.setItem(READING_KEY, JSON.stringify(reading));
	} catch {
		// 存不了就只在这一次生效。
	}
	applyReading(reading);
	window.dispatchEvent(new Event(READING_EVENT));
}

if (typeof document !== "undefined") applyReading(storedReading());
