import { validateBlockSpanBoundary } from "@dramaticer/core/blocks";
import {
	MAX_IMAGE_PROMPT_CHARACTERS,
	MAX_IMAGE_SCENE_CHARS,
	type NodeCorrectRequest,
} from "@dramaticer/protocol";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { InlineRewritePanel } from "./InlineRewritePanel";
import {
	type MatchableEntity,
	inferFactCorrectionHint,
} from "./entity-matcher";
import { useOverlayEscape } from "./overlay-stack";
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
 * - 桌面精指针设备默认优先置于选区上方（留 10px 间距），若距楼层顶栏过近则自动翻转至选区下方避免遮挡操作栏；
 * - 触屏设备优先置于选区下方并预留 28px 水滴手柄间距，避免与系统「复制/分享」悬浮工具栏重叠。
 */
export function resolveSelectionPopoverTop(input: {
	readonly selectionTop: number;
	readonly selectionBottom: number;
	readonly popHeight: number;
	readonly safeTop: number;
	readonly safeBottom: number;
	readonly coarsePointer: boolean;
	readonly minAboveTop?: number;
}): number {
	const aboveTop = input.selectionTop - input.popHeight - FINE_POINTER_GAP;
	const belowGap = input.coarsePointer
		? COARSE_POINTER_BELOW_GAP
		: FINE_POINTER_GAP;
	const belowTop = input.selectionBottom + belowGap;
	const effectiveAboveMin =
		input.minAboveTop === undefined
			? input.safeTop
			: Math.max(input.safeTop, input.minAboveTop);
	const canPlaceAbove = aboveTop >= effectiveAboveMin;
	const canPlaceAboveRelaxed = aboveTop >= input.safeTop;
	const canPlaceBelow = belowTop + input.popHeight <= input.safeBottom;
	if (input.coarsePointer) {
		if (canPlaceBelow) return belowTop;
		if (canPlaceAbove) return aboveTop;
		if (canPlaceAboveRelaxed) return aboveTop;
		return Math.max(
			input.safeTop,
			Math.min(belowTop, input.safeBottom - input.popHeight),
		);
	}
	if (canPlaceAbove) return aboveTop;
	if (canPlaceBelow) return belowTop;
	if (canPlaceAboveRelaxed) return aboveTop;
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

export function resolveDomBoundaryOffset(
	proseEl: HTMLElement,
	container: Node,
	offset: number,
	isEnd: boolean,
): number | null {
	if (container.nodeType === 1) {
		const children = container.childNodes;
		if (!isEnd) {
			for (let i = offset; i < children.length; i += 1) {
				const child = children[i];
				if (child === undefined) continue;
				if (child.nodeType === 3) break;
				if (child.nodeType !== 1) continue;
				const el = child as Element;
				const target = el.matches("[data-raw-start][data-raw-end]")
					? el
					: el.querySelector("[data-raw-start][data-raw-end]");
				if (target !== null) {
					const rawStart = Number(target.getAttribute("data-raw-start"));
					if (Number.isInteger(rawStart)) return rawStart;
				}
			}
		} else {
			for (let i = Math.min(offset - 1, children.length - 1); i >= 0; i -= 1) {
				const child = children[i];
				if (child === undefined) continue;
				if (child.nodeType === 3) break;
				if (child.nodeType !== 1) continue;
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
		}
	}
	const baseEl =
		container.nodeType === 1 ? (container as Element) : container.parentElement;
	const marked = baseEl?.closest("[data-raw-start][data-raw-end]") ?? null;
	if (marked !== null && proseEl.contains(marked)) {
		const rawStart = Number(marked.getAttribute("data-raw-start"));
		const rawEnd = Number(marked.getAttribute("data-raw-end"));
		if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) {
			return null;
		}
		if (container === marked) {
			if (offset === 0) return rawStart;
			if (offset >= container.childNodes.length) return rawEnd;
		}
		const probe = proseEl.ownerDocument.createRange();
		probe.selectNodeContents(marked);
		probe.setEnd(container, offset);
		return Math.min(rawEnd, rawStart + probe.toString().length);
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

export interface SelectionImageSceneContext {
	readonly scene: string;
	readonly paragraphIndex: number | null;
}

const META_BLOCK_TAG_RE =
	/<(thinking|thought|status|状态栏|meta|system|ooc)[^>]*>[\s\S]*?<\/\1>/gi;
const INLINE_TAG_RE = /<[^>]+>/g;

function sanitizeSceneText(text: string): string {
	return text
		.replace(META_BLOCK_TAG_RE, " ")
		.replace(INLINE_TAG_RE, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function clipSceneText(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	if (maxChars <= 1) return text.slice(0, maxChars);
	return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * 从当前选区提取配图场景文本：
 * - 命中精确原文范围时，优先取完整自然段以保留人物与环境上下文；
 * - 超出单图场景长度上限时保留选中核心片段并安全截断至 `MAX_IMAGE_SCENE_CHARS`。
 */
export function extractSelectionImageScene(
	raw: string,
	selection: Pick<ProseSelectionTarget, "quote" | "range">,
): SelectionImageSceneContext {
	const cleanedQuote = sanitizeSceneText(selection.quote);
	const normalizedRaw = raw.replace(/\r\n?/g, "\n");
	const range = selection.range;
	if (
		range !== undefined &&
		Number.isInteger(range.start) &&
		Number.isInteger(range.end) &&
		range.start >= 0 &&
		range.end <= raw.length &&
		range.start < range.end
	) {
		const prefixLen = raw.slice(0, range.start).replace(/\r\n?/g, "\n").length;
		const endLen = raw.slice(0, range.end).replace(/\r\n?/g, "\n").length;
		const before = normalizedRaw.slice(0, prefixLen);
		const prevBreak = before.lastIndexOf("\n\n");
		const paraStart = prevBreak < 0 ? 0 : prevBreak + 2;
		const nextBreak = normalizedRaw.indexOf("\n\n", endLen);
		const paraEnd = nextBreak < 0 ? normalizedRaw.length : nextBreak;
		const priorParagraphs = normalizedRaw
			.slice(0, paraStart)
			.split(/\n{2,}/)
			.filter((part) => sanitizeSceneText(part).length > 0);
		const paragraphIndex = priorParagraphs.length + 1;
		const cleanedPara = sanitizeSceneText(
			normalizedRaw.slice(paraStart, paraEnd),
		);
		if (cleanedPara.length > 0) {
			if (cleanedPara.length <= MAX_IMAGE_SCENE_CHARS) {
				return { scene: cleanedPara, paragraphIndex };
			}
			if (cleanedQuote.length > 0) {
				return {
					scene: clipSceneText(cleanedQuote, MAX_IMAGE_SCENE_CHARS),
					paragraphIndex,
				};
			}
			return {
				scene: clipSceneText(cleanedPara, MAX_IMAGE_SCENE_CHARS),
				paragraphIndex,
			};
		}
	}
	return {
		scene: clipSceneText(cleanedQuote, MAX_IMAGE_SCENE_CHARS),
		paragraphIndex: null,
	};
}

/** 从当前楼层在场角色中筛选选段提及的人物（受 `MAX_IMAGE_PROMPT_CHARACTERS` 上限约束）。 */
export function pickSelectionImageCharacters(
	scene: string,
	present: readonly string[],
): readonly string[] {
	const picked: string[] = [];
	const seen = new Set<string>();
	for (const rawName of present) {
		const name = rawName.trim();
		if (name === "" || seen.has(name)) continue;
		if (!scene.includes(name)) continue;
		seen.add(name);
		picked.push(name);
		if (picked.length >= MAX_IMAGE_PROMPT_CHARACTERS) break;
	}
	return picked;
}

export interface SelectionFactLockInput {
	readonly entityName: string;
	readonly entityKind: string;
	readonly field: string;
	readonly value: string;
	readonly alsoRewrite: boolean;
}

const FACT_FIELD_OPTIONS: readonly {
	readonly value: string;
	readonly label: string;
}[] = [
	{ value: "location", label: "位置" },
	{ value: "outfit", label: "衣着" },
	{ value: "mood", label: "情绪" },
	{ value: "status", label: "状态" },
	{ value: "posture", label: "姿态" },
	{ value: "holder", label: "持有者" },
];

export function SelectionRewritePopover({
	storyId,
	casGuard,
	selection,
	disabled,
	entities = [],
	onChoose,
	onInlineRewriteDone,
	onDirectEdit,
	onDirectDelete,
	onFactLock,
	onMarkInfoLeak,
	onIllustrate,
	illustrating = false,
	onViewRaw,
	initialMoreOpen = false,
	initialRewriteMode,
	onDismiss,
}: {
	readonly storyId?: string;
	readonly casGuard?: () => {
		readonly expectedHeadId?: string;
		readonly expectedRevision?: number;
	};
	readonly selection: ProseSelectionTarget;
	readonly disabled: boolean;
	readonly entities?: readonly MatchableEntity[];
	readonly onChoose: (mode: NodeCorrectMode) => void;
	readonly onInlineRewriteDone?: () => void;
	readonly onDirectEdit?: (
		replacement: string,
	) => Promise<boolean> | boolean | undefined;
	readonly onDirectDelete?: () => Promise<boolean> | boolean | undefined;
	readonly onFactLock?: (
		input: SelectionFactLockInput,
	) => Promise<boolean> | boolean | undefined;
	readonly onMarkInfoLeak?: (
		detectedActors: readonly string[],
	) => Promise<boolean> | boolean | undefined;
	readonly onIllustrate?: () =>
		| Promise<boolean | undefined>
		| boolean
		| undefined;
	readonly illustrating?: boolean;
	readonly onViewRaw?: () => void;
	readonly initialMoreOpen?: boolean;
	readonly initialRewriteMode?: NodeCorrectMode;
	readonly onDismiss: () => void;
}) {
	const datalistId = useId();
	const [panelMode, setPanelMode] = useState<
		"toolbar" | "direct" | "fact_lock" | "rewrite"
	>(() =>
		initialRewriteMode !== undefined && storyId !== undefined
			? "rewrite"
			: "toolbar",
	);
	const [inlineMode, setInlineMode] = useState<NodeCorrectMode>(
		initialRewriteMode ?? "replace",
	);
	const [moreOpen, setMoreOpen] = useState(initialMoreOpen);
	const [activeToolbarKey, setActiveToolbarKey] = useState<string | null>(null);
	const [draft, setDraft] = useState(selection.quote);
	const [factEntity, setFactEntity] = useState("");
	const [factKind, setFactKind] = useState("character");
	const [factField, setFactField] = useState("location");
	const [factValue, setFactValue] = useState("");
	const [alsoRewrite, setAlsoRewrite] = useState(false);
	const [saving, setSaving] = useState(false);
	const [markingLeak, setMarkingLeak] = useState(false);
	const [illustratingLocal, setIllustratingLocal] = useState(false);
	const popRef = useRef<HTMLDivElement | null>(null);
	const [measuredSize, setMeasuredSize] = useState<{
		readonly width: number;
		readonly height: number;
	} | null>(null);
	const selKey = `${selection.nodeId}:${selection.range?.start ?? -1}:${selection.range?.end ?? -1}:${selection.quote}`;
	const disabledHint =
		selection.replaceDisabledReason ?? selection.truncateDisabledReason;
	const hasIllustrate = onIllustrate !== undefined;
	const hasSecondaryActions =
		onDirectEdit !== undefined ||
		onDirectDelete !== undefined ||
		onMarkInfoLeak !== undefined ||
		hasIllustrate ||
		onViewRaw !== undefined;
	const busyIllustrate = illustrating || illustratingLocal;
	const editing = panelMode !== "toolbar";

	// biome-ignore lint/correctness/useExhaustiveDependencies: 选区变化时重置就地修改草稿
	useEffect(() => {
		setPanelMode(
			initialRewriteMode !== undefined && storyId !== undefined
				? "rewrite"
				: "toolbar",
		);
		if (initialRewriteMode !== undefined) {
			setInlineMode(initialRewriteMode);
		}
		setMoreOpen(initialMoreOpen);
		setActiveToolbarKey(null);
		setDraft(selection.quote);
		setSaving(false);
		setMarkingLeak(false);
		setIllustratingLocal(false);
	}, [selKey, selection.quote, initialMoreOpen, initialRewriteMode, storyId]);

	// 统一注册到全局 Escape 弹栈：编辑态先回工具条，展开态先收更多菜单，最底层关闭划词浮条。
	useOverlayEscape(
		"play-selection-pop",
		true,
		() => {
			if (editing) {
				if (!saving) setPanelMode("toolbar");
				return;
			}
			if (moreOpen) {
				setMoreOpen(false);
				return;
			}
			window.getSelection()?.removeAllRanges();
			onDismiss();
		},
		"popover",
	);

	// 遵循 toolbar roving tabindex：在浏览器未支持 focusgroup 时提供左右/Home/End 键盘导航。
	const handleToolbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (editing) return;
		if (
			typeof HTMLElement !== "undefined" &&
			"focusGroup" in HTMLElement.prototype
		) {
			return;
		}
		const target = event.target as HTMLElement | null;
		if (target === null || target.closest(".sel-rewrite-more-menu") !== null) {
			return;
		}
		const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
		if (!keys.includes(event.key)) return;
		const root = popRef.current;
		if (root === null) return;
		const buttons = Array.from(
			root.querySelectorAll<HTMLButtonElement>(
				".sel-rewrite-primary > button:not(:disabled)",
			),
		);
		if (buttons.length <= 1) return;
		const curIdx = buttons.indexOf(target as HTMLButtonElement);
		if (curIdx < 0) return;
		event.preventDefault();
		let nextIdx = curIdx;
		if (event.key === "ArrowRight") nextIdx = (curIdx + 1) % buttons.length;
		else if (event.key === "ArrowLeft")
			nextIdx = (curIdx - 1 + buttons.length) % buttons.length;
		else if (event.key === "Home") nextIdx = 0;
		else if (event.key === "End") nextIdx = buttons.length - 1;
		const nextBtn = buttons[nextIdx];
		if (nextBtn !== undefined) {
			setActiveToolbarKey(nextBtn.dataset.tbKey ?? null);
			nextBtn.focus();
		}
	};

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
	}, [panelMode, disabledHint, selKey, hasIllustrate]);

	const replaceDisabled =
		disabled || saving || selection.replaceDisabledReason !== undefined;
	const directDisabled = replaceDisabled || selection.range === undefined;
	const truncateDisabled =
		disabled || saving || selection.truncateDisabledReason !== undefined;
	const effectiveToolbarKey =
		activeToolbarKey ??
		(!replaceDisabled
			? "replace"
			: !truncateDisabled
				? "truncate"
				: onFactLock !== undefined && !disabled && !saving
					? "fact"
					: "copy");
	const fallbackHeight = editing ? 148 : disabledHint === undefined ? 48 : 74;
	const popHeight =
		measuredSize !== null && measuredSize.height > 0
			? measuredSize.height
			: fallbackHeight;
	const gap = FINE_POINTER_GAP;
	const coarsePointer = isCoarsePointerDevice();
	let safeTop = 58;
	let minAboveTop: number | undefined;
	let safeBottom =
		typeof window === "undefined" ? 720 : window.innerHeight - 130;
	if (typeof document !== "undefined" && typeof window !== "undefined") {
		const headRect = document
			.querySelector(".sheet-head")
			?.getBoundingClientRect();
		if (headRect !== undefined && headRect.bottom > 0) {
			safeTop = Math.max(12, Math.round(headRect.bottom) + 6);
		}
		if (selection.nodeId.length > 0) {
			const floorBarRect = document
				.getElementById(`floor-${selection.nodeId}`)
				?.querySelector(".flr-head-bar")
				?.getBoundingClientRect();
			if (
				floorBarRect !== undefined &&
				floorBarRect.bottom > 0 &&
				floorBarRect.bottom <= selection.top + 4
			) {
				minAboveTop = Math.round(floorBarRect.bottom) + 6;
			}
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
	const targetWidth = panelMode === "rewrite" ? 410 : editing ? 360 : 420;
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
		...(minAboveTop === undefined ? {} : { minAboveTop }),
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

	const runIllustrate = async () => {
		if (onIllustrate === undefined || disabled || saving || busyIllustrate) {
			return;
		}
		setIllustratingLocal(true);
		try {
			await onIllustrate();
		} finally {
			setIllustratingLocal(false);
		}
	};

	const submitDirectEdit = async () => {
		if (onDirectEdit === undefined || directDisabled) return;
		if (draft === selection.quote) {
			setPanelMode("toolbar");
			return;
		}
		setSaving(true);
		try {
			const ok = await onDirectEdit(draft);
			if (ok !== false) {
				setPanelMode("toolbar");
			}
		} finally {
			setSaving(false);
		}
	};

	const submitFactLock = async () => {
		if (onFactLock === undefined || saving) return;
		const cleanEntity = factEntity.trim();
		const cleanVal = factValue.trim();
		if (cleanEntity === "" || cleanVal === "") return;
		const matchedEntity = entities.find((item) => item.name === cleanEntity);
		setSaving(true);
		try {
			const ok = await onFactLock({
				entityName: cleanEntity,
				entityKind: matchedEntity?.kind ?? factKind,
				field: factField,
				value: cleanVal,
				alsoRewrite:
					alsoRewrite && selection.replaceDisabledReason === undefined,
			});
			if (ok !== false) {
				setPanelMode("toolbar");
			}
		} finally {
			setSaving(false);
		}
	};

	const runMarkInfoLeak = async () => {
		if (onMarkInfoLeak === undefined || disabled || saving || markingLeak)
			return;
		const hint = inferFactCorrectionHint(selection.quote, entities);
		const actors = [
			...new Set(
				hint.matchedEntities
					.filter((m) => m.kind === "character" || m.kind === "unknown")
					.map((m) => m.entityName),
			),
		];
		setMarkingLeak(true);
		try {
			await onMarkInfoLeak(actors);
		} finally {
			setMarkingLeak(false);
		}
	};

	return (
		<div
			ref={popRef}
			className={editing ? "sel-rewrite-pop is-editing" : "sel-rewrite-pop"}
			role="toolbar"
			aria-label="选段重写操作"
			onKeyDown={handleToolbarKeyDown}
			style={{
				position: "fixed",
				top: `${resolvedTop}px`,
				left: `${clampedLeft}px`,
				zIndex: 62,
				width: editing ? `${popWidth}px` : undefined,
				maxWidth: "calc(100vw - 24px)",
			}}
		>
			{panelMode === "rewrite" && storyId !== undefined ? (
				<InlineRewritePanel
					storyId={storyId}
					nodeId={selection.nodeId}
					quote={selection.quote}
					range={selection.range}
					mode={inlineMode}
					casGuard={casGuard ?? (() => ({}))}
					onBack={() => setPanelMode("toolbar")}
					onAccepted={() => {
						window.getSelection()?.removeAllRanges();
						onDismiss();
						onInlineRewriteDone?.();
					}}
					onReverted={() => {
						setPanelMode("toolbar");
						onInlineRewriteDone?.();
					}}
				/>
			) : panelMode === "fact_lock" ? (
				<form
					className="sel-fact-form"
					onSubmit={(event) => {
						event.preventDefault();
						void submitFactLock();
					}}
				>
					<div className="sel-direct-head">
						<span className="muted">纠正事实并锁定到台账</span>
					</div>
					<div className="sel-fact-grid">
						<input
							type="text"
							className="v4in"
							list={datalistId}
							aria-label="涉及实体"
							placeholder="角色或物品名"
							value={factEntity}
							disabled={saving}
							onChange={(event) => setFactEntity(event.target.value)}
						/>
						<datalist id={datalistId}>
							{entities.map((item) => (
								<option key={item.id} value={item.name} />
							))}
						</datalist>
						<select
							className="v4in"
							aria-label="事实属性"
							value={factField}
							disabled={saving}
							onChange={(event) => setFactField(event.target.value)}
						>
							{FACT_FIELD_OPTIONS.map((opt) => (
								<option key={opt.value} value={opt.value}>
									{opt.label}
								</option>
							))}
						</select>
					</div>
					<input
						// biome-ignore lint/a11y/noAutofocus: 打开纠正事实表单后聚焦正确值输入框
						autoFocus
						type="text"
						className="v4in"
						aria-label="正确事实值"
						placeholder="输入正确的状态事实（保存即加锁）"
						value={factValue}
						disabled={saving}
						onChange={(event) => setFactValue(event.target.value)}
					/>
					{selection.replaceDisabledReason === undefined ? (
						<label className="sel-fact-check">
							<input
								type="checkbox"
								checked={alsoRewrite}
								disabled={saving}
								onChange={(event) => setAlsoRewrite(event.target.checked)}
							/>
							<span>同时按纠正后的事实改写选中句</span>
						</label>
					) : null}
					<div className="sel-direct-acts">
						<button
							type="button"
							className="btn ghost sm"
							disabled={saving}
							onClick={() => setPanelMode("toolbar")}
						>
							取消
						</button>
						<button
							type="submit"
							className="btn gold sm"
							disabled={
								saving || factEntity.trim() === "" || factValue.trim() === ""
							}
						>
							{saving ? "保存中…" : alsoRewrite ? "锁定并改写" : "保存并锁定"}
						</button>
					</div>
				</form>
			) : panelMode === "direct" ? (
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
								setPanelMode("toolbar");
							}
						}}
					/>
					<div className="sel-direct-acts">
						<button
							type="button"
							className="btn ghost sm"
							disabled={saving}
							onClick={() => setPanelMode("toolbar")}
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
				<div className="sel-rewrite-capsule">
					<div className="sel-rewrite-primary">
						<button
							type="button"
							className="btn sm"
							data-tb-key="replace"
							tabIndex={effectiveToolbarKey === "replace" ? 0 : -1}
							disabled={replaceDisabled}
							title={selection.replaceDisabledReason ?? "局部改写选中句子"}
							onClick={() => {
								if (
									storyId !== undefined &&
									onInlineRewriteDone !== undefined
								) {
									setInlineMode("replace");
									setMoreOpen(false);
									setPanelMode("rewrite");
								} else {
									onChoose("replace");
								}
							}}
						>
							改写
						</button>
						<button
							type="button"
							className="btn gold sm"
							data-tb-key="truncate"
							tabIndex={effectiveToolbarKey === "truncate" ? 0 : -1}
							disabled={truncateDisabled}
							title={selection.truncateDisabledReason ?? "从此处截断并重新续写"}
							onClick={() => {
								if (
									storyId !== undefined &&
									onInlineRewriteDone !== undefined
								) {
									setInlineMode("truncate_continue");
									setMoreOpen(false);
									setPanelMode("rewrite");
								} else {
									onChoose("truncate_continue");
								}
							}}
						>
							截断续写
						</button>
						{onFactLock === undefined ? null : (
							<button
								type="button"
								className="btn sm"
								data-tb-key="fact"
								tabIndex={effectiveToolbarKey === "fact" ? 0 : -1}
								disabled={disabled || saving}
								title="预识别实体与属性，纠正事实并锁定写入台账"
								onClick={() => {
									const hint = inferFactCorrectionHint(
										selection.quote,
										entities,
									);
									setFactEntity(hint.entityName);
									setFactKind(hint.entityKind);
									setFactField(hint.field);
									setFactValue("");
									setAlsoRewrite(selection.replaceDisabledReason === undefined);
									setMoreOpen(false);
									setPanelMode("fact_lock");
								}}
							>
								修正事实
							</button>
						)}
						<button
							type="button"
							className="btn ghost sm"
							data-tb-key="copy"
							tabIndex={effectiveToolbarKey === "copy" ? 0 : -1}
							onClick={() => {
								void navigator.clipboard?.writeText(selection.quote);
								onDismiss();
							}}
						>
							复制
						</button>
						{hasSecondaryActions ? (
							<button
								type="button"
								className="btn ghost sm"
								data-testid="sel-rewrite-more-btn"
								data-tb-key="more"
								tabIndex={effectiveToolbarKey === "more" ? 0 : -1}
								aria-label="更多选段操作"
								aria-haspopup="menu"
								aria-expanded={moreOpen}
								title="就地修改、删除、穿帮标记、配图与原文"
								onClick={() => setMoreOpen((v) => !v)}
							>
								⋯
							</button>
						) : null}
						<button
							type="button"
							className="btn ghost sm"
							data-tb-key="close"
							tabIndex={effectiveToolbarKey === "close" ? 0 : -1}
							aria-label="关闭选段操作"
							onClick={() => {
								window.getSelection()?.removeAllRanges();
								onDismiss();
							}}
						>
							×
						</button>
					</div>
					{moreOpen && hasSecondaryActions ? (
						<div
							className="sel-rewrite-more-menu"
							role="menu"
							aria-label="更多选段操作"
						>
							{onDirectEdit === undefined ? null : (
								<button
									type="button"
									role="menuitem"
									className="btn ghost sm"
									disabled={directDisabled}
									title={
										selection.replaceDisabledReason ??
										(selection.range === undefined
											? "请精确在单段正文内划选"
											: "不调用模型，直接修改选中文字并保存为新版本")
									}
									onClick={() => {
										setDraft(selection.quote);
										setMoreOpen(false);
										setPanelMode("direct");
									}}
								>
									就地修改
								</button>
							)}
							{onDirectDelete === undefined ? null : (
								<button
									type="button"
									role="menuitem"
									className="btn ghost sm"
									disabled={directDisabled}
									title={
										selection.replaceDisabledReason ??
										(selection.range === undefined
											? "请精确在单段正文内划选"
											: "不调用模型，删除选中文字并保存为新版本")
									}
									onClick={() => {
										setMoreOpen(false);
										void runDirectDelete();
									}}
								>
									删除选中
								</button>
							)}
							{onMarkInfoLeak === undefined ? null : (
								<button
									type="button"
									role="menuitem"
									className="btn ghost sm"
									disabled={disabled || saving || markingLeak}
									title="一键标记信息差穿帮并锁定认知边界与偏好"
									onClick={() => {
										setMoreOpen(false);
										void runMarkInfoLeak();
									}}
								>
									{markingLeak ? "标记中…" : "标记信息差穿帮"}
								</button>
							)}
							{onIllustrate === undefined ? null : (
								<button
									type="button"
									role="menuitem"
									className="btn ghost sm"
									disabled={disabled || saving || busyIllustrate}
									title="按当前选中段落直接排入插图生成"
									onClick={() => {
										setMoreOpen(false);
										void runIllustrate();
									}}
								>
									{busyIllustrate ? "配图中…" : "为选中段落配图"}
								</button>
							)}
							{onViewRaw === undefined ? null : (
								<button
									type="button"
									role="menuitem"
									className="btn ghost sm"
									title="查看本楼只读原文（不会修改原文）"
									onClick={() => {
										setMoreOpen(false);
										onViewRaw();
									}}
								>
									查看原文
								</button>
							)}
						</div>
					) : null}
					{disabledHint === undefined ? null : (
						<span className="muted sel-rewrite-hint">{disabledHint}</span>
					)}
				</div>
			)}
		</div>
	);
}
