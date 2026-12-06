import { useEffect, useRef, useState } from "react";
import {
	DEFAULT_READING_PREFS,
	type ProseFont,
	type ReadingLeading,
	type ReadingPrefs,
	type ReadingSize,
	type ReadingWidth,
	onReadingPrefsChange,
	resetReadingPrefs,
	setReadingPrefs,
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

/** 阅读排版浮层：即时调节字号、行距、栏宽与字体，不加载额外字体文件。 */
export function ReadingPrefsPopover({
	open,
	onClose,
}: {
	readonly open: boolean;
	readonly onClose: () => void;
}) {
	const [prefs, setPrefs] = useState<ReadingPrefs>(storedReadingPrefs);
	const boxRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => onReadingPrefsChange(setPrefs), []);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			onClose();
		};
		const onPointer = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target === null) return;
			const path =
				typeof event.composedPath === "function" ? event.composedPath() : [];
			if (
				boxRef.current !== null &&
				!path.includes(boxRef.current) &&
				target.closest(".readprefs-trigger") === null
			) {
				onClose();
			}
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("pointerdown", onPointer);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("pointerdown", onPointer);
		};
	}, [open, onClose]);

	if (!open) return null;

	const isDefault =
		prefs.font === DEFAULT_READING_PREFS.font &&
		prefs.size === DEFAULT_READING_PREFS.size &&
		prefs.leading === DEFAULT_READING_PREFS.leading &&
		prefs.width === DEFAULT_READING_PREFS.width;

	return (
		<section ref={boxRef} className="readprefs-pop" aria-label="阅读排版设置">
			<div className="readprefs-head">
				<strong>阅读排版</strong>
				{isDefault ? null : (
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setPrefs(resetReadingPrefs())}
					>
						恢复默认
					</button>
				)}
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
		</section>
	);
}
