import { validateBlockSpanBoundary } from "@dramaticer/core/blocks";
import type { NodeCorrectRequest } from "@dramaticer/protocol";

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

export function SelectionRewritePopover({
	selection,
	disabled,
	onChoose,
	onDismiss,
}: {
	readonly selection: ProseSelectionTarget;
	readonly disabled: boolean;
	readonly onChoose: (mode: NodeCorrectMode) => void;
	readonly onDismiss: () => void;
}) {
	const replaceDisabled =
		disabled || selection.replaceDisabledReason !== undefined;
	const truncateDisabled =
		disabled || selection.truncateDisabledReason !== undefined;
	const disabledHint =
		selection.replaceDisabledReason ?? selection.truncateDisabledReason;
	const popHeight = disabledHint === undefined ? 42 : 68;
	const gap = 10;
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
	const popWidth =
		typeof window === "undefined" ? 290 : Math.min(290, window.innerWidth - 24);
	const clampedLeft =
		typeof window === "undefined"
			? selection.left
			: Math.max(
					12,
					Math.min(selection.left, window.innerWidth - popWidth - 12),
				);
	const aboveTop = selection.top - popHeight - gap;
	const belowTop = selectionBottom + gap;
	const canPlaceAbove = aboveTop >= safeTop;
	const canPlaceBelow = belowTop + popHeight <= safeBottom;
	const resolvedTop = canPlaceAbove
		? aboveTop
		: canPlaceBelow
			? belowTop
			: Math.max(safeTop, Math.min(aboveTop, safeBottom - popHeight));
	return (
		<div
			className="sel-rewrite-pop"
			role="toolbar"
			aria-label="选段重写操作"
			style={{
				position: "fixed",
				top: `${resolvedTop}px`,
				left: `${clampedLeft}px`,
				zIndex: 62,
				display: "flex",
				flexWrap: disabledHint === undefined ? "nowrap" : "wrap",
				alignItems: "center",
				gap: 6,
				padding: "4px 6px",
				borderRadius: 10,
				background: "var(--sheet)",
				border: "1px solid var(--line)",
				boxShadow: "var(--lift)",
				maxWidth: "calc(100vw - 24px)",
			}}
		>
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
				onClick={onDismiss}
			>
				×
			</button>
			{disabledHint === undefined ? null : (
				<span className="muted" style={{ fontSize: "0.75rem" }}>
					{disabledHint}
				</span>
			)}
		</div>
	);
}
