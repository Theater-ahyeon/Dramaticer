import { validateBlockSpanBoundary } from "@dramaticer/core/blocks";
import type { NodeCorrectRequest } from "@dramaticer/protocol";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isImeComposing } from "./ui";

const useIsomorphicLayoutEffect =
	typeof window !== "undefined" ? useLayoutEffect : useEffect;

export const FINE_POINTER_GAP = 10;
export const COARSE_POINTER_BELOW_GAP = 28;

/** 检测是否为粗指针触屏设备（Android / iOS 手机与平板）。 */
export function isCoarsePointerDevice(): boolean {
	return (
		typeof window !== "undefined" &&
		window.matchMedia?.("(pointer: coarse)")?.matches === true
	);
}

/**
 * 计算划词浮条纵向位置：
 * - 桌面精指针设备默认优先置于选区上方（留 10px 间距）；
 * - 触屏设备优先置于选区下方并预留 28px 水滴手柄间距，避免与系统「复制/分享」悬浮工具栏重叠。
 */
export function resolveSelectionPopoverTop(input: {
	readonly selectionTop: number;
	readonly selectionBottom: number;
	readonly popHeight: number;
	readonly safeTop: number;
	readonly safeBottom: number;
	readonly coarsePointer: boolean;
}): number {
	const aboveTop = input.selectionTop - input.popHeight - FINE_POINTER_GAP;
	const belowGap = input.coarsePointer
		? COARSE_POINTER_BELOW_GAP
		: FINE_POINTER_GAP;
	const belowTop = input.selectionBottom + belowGap;
	const canPlaceAbove = aboveTop >= input.safeTop;
	const canPlaceBelow = belowTop + input.popHeight <= input.safeBottom;
	if (input.coarsePointer) {
		if (canPlaceBelow) return belowTop;
		if (canPlaceAbove) return aboveTop;
		return Math.max(
			input.safeTop,
			Math.min(belowTop, input.safeBottom - input.popHeight),
		);
	}
	if (canPlaceAbove) return aboveTop;
	if (canPlaceBelow) return belowTop;
	return Math.max(
		input.safeTop,
		Math.min(aboveTop, input.safeBottom - input.popHeight),
	);
}

export type NodeCorrectMode = NonNullable<NodeCorrectRequest["mode"]>;

export interface ProseSelectionTarget {
	readonly nodeId: string;
	readonly quote: string;
	readonly range?: { readonly start: number; readonly end: number };
	readonly replaceDisabledReason?: string;
	readonly truncateDisabledReason?: string;
	readonly top: number;
	readonly bottom?: number;
	readonly left: number;
}

export interface ResolvedRawSelection {
	readonly quote: string;
	readonly range: { readonly start: number; readonly end: number };
	readonly replaceDisabledReason?: string;
	readonly truncateDisabledReason?: string;
}

/** 根据选区在原文中的唯一匹配计算可选字符范围；不唯一时回退只传 quote。 */
export function resolveUniqueSelectionRange(
	raw: string,
	quote: string,
): { readonly start: number; readonly end: number } | undefined {
	const trimmed = quote.trim();
	if (trimmed === "") return undefined;
	const first = raw.indexOf(trimmed);
	if (first < 0) return undefined;
	if (raw.indexOf(trimmed, first + 1) >= 0) return undefined;
	return { start: first, end: first + trimmed.length };
}

/** 基于 DOM 记录的精确 `[start, end]` 校验块标签与段落边界，生成重写按钮禁用原因。 */
export function resolveSelectionFromRawOffsets(
	raw: string,
	start: number,
	end: number,
): ResolvedRawSelection | null {
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end > raw.length ||
		start >= end
	) {
		return null;
	}
	const slice = raw.slice(start, end);
	const leadingWs = slice.length - slice.trimStart().length;
	const trailingWs = slice.length - slice.trimEnd().length;
	const trimmedStart = start + leadingWs;
	const trimmedEnd = end - trailingWs;
	if (trimmedStart >= trimmedEnd) return null;
	const quote = raw.slice(trimmedStart, trimmedEnd);
	if (quote.length < 2) return null;

	let replaceDisabledReason: string | undefined;
	try {
		validateBlockSpanBoundary(raw, trimmedStart, trimmedEnd, "replace");
	} catch (error) {
		replaceDisabledReason =
			error instanceof Error ? error.message : String(error);
	}

	let truncateDisabledReason: string | undefined;
	try {
		validateBlockSpanBoundary(
			raw,
			trimmedStart,
			trimmedEnd,
			"truncate_continue",
		);
	} catch (error) {
		truncateDisabledReason =
			error instanceof Error ? error.message : String(error);
	}

	return {
		quote,
		range: { start: trimmedStart, end: trimmedEnd },
		...(replaceDisabledReason === undefined ? {} : { replaceDisabledReason }),
		...(truncateDisabledReason === undefined ? {} : { truncateDisabledReason }),
	};
}

function nonProseAncestor(proseEl: HTMLElement, node: Node): Element | null {
	const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
	const hit = el?.closest('[data-non-prose="true"]') ?? null;
	return hit !== null && proseEl.contains(hit) ? hit : null;
}

function rangeActuallyTouchesNonProse(
	proseEl: HTMLElement,
	range: Range,
	el: Element,
): boolean {
	if (!range.intersectsNode(el)) return false;
	if (
		(range.endContainer === el && range.endOffset === 0) ||
		(range.startContainer === el && range.startOffset === el.childNodes.length)
	) {
		return false;
	}
	const doc = proseEl.ownerDocument;
	if (el.contains(range.endContainer)) {
		const beforeEnd = doc.createRange();
		beforeEnd.selectNodeContents(el);
		beforeEnd.setEnd(range.endContainer, range.endOffset);
		if (
			beforeEnd.toString().length === 0 &&
			beforeEnd.cloneContents().querySelector("img, iframe") === null
		) {
			return false;
		}
	}
	if (el.contains(range.startContainer)) {
		const afterStart = doc.createRange();
		afterStart.selectNodeContents(el);
		afterStart.setStart(range.startContainer, range.startOffset);
		if (
			afterStart.toString().length === 0 &&
			afterStart.cloneContents().querySelector("img, iframe") === null
		) {
			return false;
		}
	}
	return true;
}

function resolveDomBoundaryOffset(
	proseEl: HTMLElement,
	container: Node,
	offset: number,
	isEnd: boolean,
): number | null {
	const baseEl =
		container.nodeType === 1 ? (container as Element) : container.parentElement;
	const marked = baseEl?.closest("[data-raw-start][data-raw-end]") ?? null;
	if (marked !== null && proseEl.contains(marked)) {
		const rawStart = Number(marked.getAttribute("data-raw-start"));
		const rawEnd = Number(marked.getAttribute("data-raw-end"));
		if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) {
			return null;
		}
		const probe = proseEl.ownerDocument.createRange();
		probe.selectNodeContents(marked);
		probe.setEnd(container, offset);
		return Math.min(rawEnd, rawStart + probe.toString().length);
	}
	if (container.nodeType !== 1) return null;
	const children = container.childNodes;
	if (!isEnd) {
		for (let i = offset; i < children.length; i += 1) {
			const child = children[i];
			if (child === undefined || child.nodeType !== 1) continue;
			const el = child as Element;
			const target = el.matches("[data-raw-start][data-raw-end]")
				? el
				: el.querySelector("[data-raw-start][data-raw-end]");
			if (target !== null) {
				const rawStart = Number(target.getAttribute("data-raw-start"));
				if (Number.isInteger(rawStart)) return rawStart;
			}
		}
		return null;
	}
	for (let i = Math.min(offset - 1, children.length - 1); i >= 0; i -= 1) {
		const child = children[i];
		if (child === undefined || child.nodeType !== 1) continue;
		const el = child as Element;
		if (el.matches("[data-raw-start][data-raw-end]")) {
			const rawEnd = Number(el.getAttribute("data-raw-end"));
			if (Number.isInteger(rawEnd)) return rawEnd;
		}
		const nested = el.querySelectorAll("[data-raw-start][data-raw-end]");
		const lastNested = nested.item(nested.length - 1);
		if (lastNested !== null) {
			const rawEnd = Number(lastNested.getAttribute("data-raw-end"));
			if (Number.isInteger(rawEnd)) return rawEnd;
		}
	}
	return null;
}

export function extractProseSelection(
	proseEl: HTMLElement,
	raw: string,
	selection: Selection | null,
): Omit<ProseSelectionTarget, "nodeId"> | { readonly error: string } | null {
	if (
		selection === null ||
		selection.isCollapsed ||
		selection.rangeCount === 0
	) {
		return null;
	}
	const range = selection.getRangeAt(0);
	if (
		!proseEl.contains(range.startContainer) ||
		!proseEl.contains(range.endContainer)
	) {
		return null;
	}
	const startNonProse = nonProseAncestor(proseEl, range.startContainer);
	if (
		startNonProse !== null &&
		rangeActuallyTouchesNonProse(proseEl, range, startNonProse)
	) {
		return { error: "不能在状态栏、思考、幕后卡片或插图内框选" };
	}
	const endNonProse = nonProseAncestor(proseEl, range.endContainer);
	if (
		endNonProse !== null &&
		rangeActuallyTouchesNonProse(proseEl, range, endNonProse)
	) {
		return { error: "不能在状态栏、思考、幕后卡片或插图内框选" };
	}
	for (const el of proseEl.querySelectorAll('[data-non-prose="true"]')) {
		if (rangeActuallyTouchesNonProse(proseEl, range, el)) {
			return { error: "不能跨状态栏、思考、幕后卡片或插图框选" };
		}
	}

	const startRaw = resolveDomBoundaryOffset(
		proseEl,
		range.startContainer,
		range.startOffset,
		false,
	);
	const endRaw = resolveDomBoundaryOffset(
		proseEl,
		range.endContainer,
		range.endOffset,
		true,
	);
	const rect = range.getBoundingClientRect();
	const top = Math.round(rect.top);
	const bottom = Math.round(rect.bottom);
	const left = Math.max(12, Math.round(rect.left));

	if (startRaw !== null && endRaw !== null) {
		const resolved = resolveSelectionFromRawOffsets(raw, startRaw, endRaw);
		if (resolved === null) return null;
		return { ...resolved, top, bottom, left };
	}

	const quote = selection.toString().trim();
	if (quote.length < 2) return null;
	const unique = resolveUniqueSelectionRange(raw, quote);
	if (unique === undefined) {
		return { error: "跨段落或重复片段请精确在正文段落内框选" };
	}
	const resolved = resolveSelectionFromRawOffsets(
		raw,
		unique.start,
		unique.end,
	);
	if (resolved === null) return null;
	return { ...resolved, top, bottom, left };
}

/** 基于精确 `[start, end]` 生成 0-LLM 微编辑后的新楼层原文（严守 I4，仅返回新字符串，不修改原文）。 */
export function applyRawRangeEdit(
	raw: string,
	range: { readonly start: number; readonly end: number },
	replacement: string,
): { readonly nextRaw: string } | { readonly error: string } {
	if (
		!Number.isInteger(range.start) ||
		!Number.isInteger(range.end) ||
		range.start < 0 ||
		range.end > raw.length ||
		range.start >= range.end
	) {
		return { error: "选区范围无效，请重新划选" };
	}
	try {
		validateBlockSpanBoundary(raw, range.start, range.end, "replace");
	} catch (error) {
		return {
			error: error instanceof Error ? error.message : String(error),
		};
	}
	const nextRaw =
		raw.slice(0, range.start) + replacement + raw.slice(range.end);
	if (nextRaw.trim() === "") {
		return { error: "不能把整楼正文删空" };
	}
	return { nextRaw };
}

export function SelectionRewritePopover({
	selection,
	disabled,
	onChoose,
	onDirectEdit,
	onDirectDelete,
	onViewRaw,
	onDismiss,
}: {
	readonly selection: ProseSelectionTarget;
	readonly disabled: boolean;
	readonly onChoose: (mode: NodeCorrectMode) => void;
	readonly onDirectEdit?: (
		replacement: string,
	) => Promise<boolean> | boolean | undefined;
	readonly onDirectDelete?: () => Promise<boolean> | boolean | undefined;
	readonly onViewRaw?: () => void;
	readonly onDismiss: () => void;
}) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(selection.quote);
	const [saving, setSaving] = useState(false);
	const popRef = useRef<HTMLDivElement | null>(null);
	const [measuredSize, setMeasuredSize] = useState<{
		readonly width: number;
		readonly height: number;
	} | null>(null);
	const selKey = `${selection.nodeId}:${selection.range?.start ?? -1}:${selection.range?.end ?? -1}:${selection.quote}`;
	const disabledHint =
		selection.replaceDisabledReason ?? selection.truncateDisabledReason;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 选区变化时重置就地修改草稿
	useEffect(() => {
		setEditing(false);
		setDraft(selection.quote);
		setSaving(false);
	}, [selKey, selection.quote]);

	// 非编辑态按 Esc 关闭浮条；编辑态按 Esc 先退出编辑态。
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event) || event.defaultPrevented) return;
			if (event.key !== "Escape") return;
			if (editing) {
				if (!saving) {
					event.preventDefault();
					setEditing(false);
				}
				return;
			}
			event.preventDefault();
			window.getSelection()?.removeAllRanges();
			onDismiss();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [editing, saving, onDismiss]);

	// 实测浮条真实宽高（兼容 390px 折行两行），替代硬编码高度避免遮挡被选正文。
	useIsomorphicLayoutEffect(() => {
		const el = popRef.current;
		if (el === null) return;
		const measure = () => {
			const rect = el.getBoundingClientRect();
			const nextW = Math.ceil(rect.width);
			const nextH = Math.ceil(rect.height);
			if (nextH <= 0) return;
			setMeasuredSize((prev) =>
				prev !== null && prev.width === nextW && prev.height === nextH
					? prev
					: { width: nextW, height: nextH },
			);
		};
		measure();
		if (typeof ResizeObserver === "function") {
			const observer = new ResizeObserver(measure);
			observer.observe(el);
			return () => observer.disconnect();
		}
		window.addEventListener("resize", measure);
		return () => window.removeEventListener("resize", measure);
	}, [editing, disabledHint, selKey]);

	const replaceDisabled =
		disabled || saving || selection.replaceDisabledReason !== undefined;
	const directDisabled = replaceDisabled || selection.range === undefined;
	const truncateDisabled =
		disabled || saving || selection.truncateDisabledReason !== undefined;
	const fallbackHeight = editing ? 148 : disabledHint === undefined ? 48 : 74;
	const popHeight =
		measuredSize !== null && measuredSize.height > 0
			? measuredSize.height
			: fallbackHeight;
	const gap = FINE_POINTER_GAP;
	const coarsePointer = isCoarsePointerDevice();
	let safeTop = 58;
	let safeBottom =
		typeof window === "undefined" ? 720 : window.innerHeight - 130;
	if (typeof document !== "undefined" && typeof window !== "undefined") {
		const headRect = document
			.querySelector(".sheet-head")
			?.getBoundingClientRect();
		if (headRect !== undefined && headRect.bottom > 0) {
			safeTop = Math.max(12, Math.round(headRect.bottom) + 6);
		}
		const cmpRect = document.querySelector(".cmp")?.getBoundingClientRect();
		if (cmpRect !== undefined && cmpRect.top > 0) {
			safeBottom = Math.min(
				window.innerHeight - 12,
				Math.round(cmpRect.top) - gap,
			);
		}
		const railRect = document
			.querySelector("nav.rail")
			?.getBoundingClientRect();
		if (
			railRect !== undefined &&
			window.innerWidth <= 768 &&
			railRect.top > 0
		) {
			safeBottom = Math.min(safeBottom, Math.round(railRect.top) - gap);
		}
	}
	const selectionBottom = selection.bottom ?? selection.top + 24;
	// 安全阅读带被软键盘等压得不足以容纳浮条，或选区完全滚出阅读区时自动隐藏。
	if (
		typeof window !== "undefined" &&
		(safeBottom - safeTop < popHeight ||
			selectionBottom < safeTop ||
			selection.top > safeBottom)
	) {
		return null;
	}
	const targetWidth = editing ? 360 : 460;
	const maxPopWidth =
		typeof window === "undefined"
			? targetWidth
			: Math.min(targetWidth, window.innerWidth - 24);
	const popWidth =
		!editing && measuredSize !== null && measuredSize.width > 0
			? Math.min(measuredSize.width, maxPopWidth)
			: maxPopWidth;
	const clampedLeft =
		typeof window === "undefined"
			? selection.left
			: Math.max(
					12,
					Math.min(selection.left, window.innerWidth - popWidth - 12),
				);
	const resolvedTop = resolveSelectionPopoverTop({
		selectionTop: selection.top,
		selectionBottom,
		popHeight,
		safeTop,
		safeBottom,
		coarsePointer,
	});

	const runDirectDelete = async () => {
		if (onDirectDelete === undefined || directDisabled) return;
		setSaving(true);
		try {
			await onDirectDelete();
		} finally {
			setSaving(false);
		}
	};

	const submitDirectEdit = async () => {
		if (onDirectEdit === undefined || directDisabled) return;
		if (draft === selection.quote) {
			setEditing(false);
			return;
		}
		setSaving(true);
		try {
			const ok = await onDirectEdit(draft);
			if (ok !== false) {
				setEditing(false);
			}
		} finally {
			setSaving(false);
		}
	};

	return (
		<div
			ref={popRef}
			className={editing ? "sel-rewrite-pop is-editing" : "sel-rewrite-pop"}
			role="toolbar"
			aria-label="选段重写操作"
			style={{
				position: "fixed",
				top: `${resolvedTop}px`,
				left: `${clampedLeft}px`,
				zIndex: 62,
				width: editing ? `${popWidth}px` : undefined,
				maxWidth: "calc(100vw - 24px)",
			}}
		>
			{editing ? (
				<form
					className="sel-direct-form"
					onSubmit={(event) => {
						event.preventDefault();
						void submitDirectEdit();
					}}
				>
					<div className="sel-direct-head">
						<span className="muted">就地修改（不调用模型，保存为新版本）</span>
					</div>
					<textarea
						// biome-ignore lint/a11y/noAutofocus: 点击就地修改后直接聚焦输入框
						autoFocus
						className="v4in sel-direct-input"
						rows={3}
						aria-label="就地修改选中文字"
						value={draft}
						disabled={saving}
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (isImeComposing(event)) return;
							if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
								event.preventDefault();
								void submitDirectEdit();
							} else if (event.key === "Escape" && !saving) {
								event.preventDefault();
								event.stopPropagation();
								setEditing(false);
							}
						}}
					/>
					<div className="sel-direct-acts">
						<button
							type="button"
							className="btn ghost sm"
							disabled={saving}
							onClick={() => setEditing(false)}
						>
							取消
						</button>
						<button
							type="submit"
							className="btn gold sm"
							disabled={saving || draft === selection.quote}
						>
							{saving ? "保存中…" : "保存修改"}
						</button>
					</div>
				</form>
			) : (
				<>
					<button
						type="button"
						className="btn sm"
						disabled={replaceDisabled}
						title={selection.replaceDisabledReason}
						onClick={() => onChoose("replace")}
					>
						改这句
					</button>
					<button
						type="button"
						className="btn gold sm"
						disabled={truncateDisabled}
						title={selection.truncateDisabledReason}
						onClick={() => onChoose("truncate_continue")}
					>
						从此处截断续写
					</button>
					{onDirectEdit === undefined ? null : (
						<button
							type="button"
							className="btn sm"
							disabled={directDisabled}
							title={
								selection.replaceDisabledReason ??
								(selection.range === undefined
									? "请精确在单段正文内划选"
									: "不调用模型，直接修改选中文字并保存为新版本")
							}
							onClick={() => {
								setDraft(selection.quote);
								setEditing(true);
							}}
						>
							就地修改
						</button>
					)}
					{onDirectDelete === undefined ? null : (
						<button
							type="button"
							className="btn ghost sm"
							disabled={directDisabled}
							title={
								selection.replaceDisabledReason ??
								(selection.range === undefined
									? "请精确在单段正文内划选"
									: "不调用模型，删除选中文字并保存为新版本")
							}
							onClick={() => void runDirectDelete()}
						>
							删除选中
						</button>
					)}
					{onViewRaw === undefined ? null : (
						<button
							type="button"
							className="btn ghost sm"
							title="查看本楼只读原文（不会修改原文）"
							onClick={onViewRaw}
						>
							查看原文
						</button>
					)}
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							void navigator.clipboard?.writeText(selection.quote);
							onDismiss();
						}}
					>
						复制
					</button>
					<button
						type="button"
						className="btn ghost sm"
						aria-label="关闭选段操作"
						onClick={() => {
							window.getSelection()?.removeAllRanges();
							onDismiss();
						}}
					>
						×
					</button>
					{disabledHint === undefined ? null : (
						<span className="muted" style={{ fontSize: "0.75rem" }}>
							{disabledHint}
						</span>
					)}
				</>
			)}
		</div>
	);
}
