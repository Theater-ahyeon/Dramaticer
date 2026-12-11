import { type RefObject, useEffect, useRef, useState } from "react";

export interface ParagraphMenuTarget {
	readonly nodeId: string;
	readonly rawStart: number;
	readonly rawEnd: number;
	readonly excerpt: string;
	readonly paragraphIndex: number | null;
	readonly rect: {
		readonly top: number;
		readonly bottom: number;
		readonly left: number;
		readonly width: number;
	};
}

export interface SwipeGestureHint {
	readonly dir: "prev" | "next" | "reroll" | "dock";
	readonly armed: boolean;
	readonly label: string;
}

export type SwipeGestureOutcome =
	| { readonly kind: "none" }
	| { readonly kind: "open_dock" }
	| { readonly kind: "prev_candidate" }
	| { readonly kind: "next_candidate" }
	| { readonly kind: "reroll_new_candidate" };

const EDGE_ZONE_PX = 28;
const SWIPE_COMMIT_PX = 56;
const REROLL_COMMIT_PX = 76;
const LONG_PRESS_MS = 480;

/** 纯函数：判定一次单手触控横滑的意图与释放结果（单测直接覆盖）。 */
export function resolveSwipeOutcome(params: {
	readonly dx: number;
	readonly dy: number;
	readonly startedAtRightEdge: boolean;
	readonly startedOnLastFloor: boolean;
	readonly candidateIndex: number;
	readonly candidateCount: number;
	readonly dockOpen: boolean;
}): SwipeGestureOutcome {
	const {
		dx,
		dy,
		startedAtRightEdge,
		startedOnLastFloor,
		candidateIndex,
		candidateCount,
		dockOpen,
	} = params;
	if (Math.abs(dx) < 28 || Math.abs(dx) < Math.abs(dy) * 1.35) {
		return { kind: "none" };
	}
	if (startedAtRightEdge && !dockOpen && dx <= -48) {
		return { kind: "open_dock" };
	}
	if (!startedOnLastFloor) return { kind: "none" };
	if (dx >= SWIPE_COMMIT_PX && candidateIndex > 0) {
		return { kind: "prev_candidate" };
	}
	if (dx <= -SWIPE_COMMIT_PX) {
		if (candidateCount > 1 && candidateIndex < candidateCount - 1) {
			return { kind: "next_candidate" };
		}
		if (dx <= -REROLL_COMMIT_PX) {
			return { kind: "reroll_new_candidate" };
		}
	}
	return { kind: "none" };
}

function buildSwipeHint(params: {
	readonly dx: number;
	readonly dy: number;
	readonly startedAtRightEdge: boolean;
	readonly startedOnLastFloor: boolean;
	readonly candidateIndex: number;
	readonly candidateCount: number;
	readonly dockOpen: boolean;
}): SwipeGestureHint | null {
	const {
		dx,
		dy,
		startedAtRightEdge,
		startedOnLastFloor,
		candidateIndex,
		candidateCount,
		dockOpen,
	} = params;
	if (Math.abs(dx) < 22 || Math.abs(dx) < Math.abs(dy) * 1.35) return null;
	if (startedAtRightEdge && !dockOpen && dx < -22) {
		const armed = dx <= -48;
		return {
			dir: "dock",
			armed,
			label: armed ? "松手打开侧栏" : "← 左扫打开世界侧栏",
		};
	}
	if (!startedOnLastFloor) return null;
	if (dx > 22 && candidateIndex > 0) {
		const armed = dx >= SWIPE_COMMIT_PX;
		return {
			dir: "prev",
			armed,
			label: armed ? "‹ 松手切上一候选" : "‹ 上一候选",
		};
	}
	if (dx < -22) {
		if (candidateCount > 1 && candidateIndex < candidateCount - 1) {
			const armed = dx <= -SWIPE_COMMIT_PX;
			return {
				dir: "next",
				armed,
				label: armed ? "松手切下一候选 ›" : "下一候选 ›",
			};
		}
		const armed = dx <= -REROLL_COMMIT_PX;
		return {
			dir: "reroll",
			armed,
			label: armed ? "✦ 松手再写一版" : "← 继续左拉再写一版",
		};
	}
	return null;
}

function extractParagraphTarget(
	el: Element | null,
): ParagraphMenuTarget | null {
	if (el === null) return null;
	if (
		el.closest("button, a, input, textarea, select, [data-non-prose='true']")
	) {
		return null;
	}
	const para = el.closest<HTMLElement>("[data-raw-start][data-raw-end]");
	const prose = el.closest<HTMLElement>(".prose[data-node-id]");
	if (para === null || prose === null) return null;
	const nodeId = prose.dataset.nodeId;
	const rawStart = Number(para.dataset.rawStart);
	const rawEnd = Number(para.dataset.rawEnd);
	if (
		!nodeId ||
		!Number.isFinite(rawStart) ||
		!Number.isFinite(rawEnd) ||
		rawEnd <= rawStart
	) {
		return null;
	}
	const excerpt = (para.textContent ?? "").trim();
	if (excerpt === "") return null;
	const ttsRow = para.closest<HTMLElement>(
		".prose-tts-row[data-paragraph-index]",
	);
	const pIdx =
		ttsRow !== null && Number.isFinite(Number(ttsRow.dataset.paragraphIndex))
			? Number(ttsRow.dataset.paragraphIndex)
			: null;
	const r = para.getBoundingClientRect();
	return {
		nodeId,
		rawStart,
		rawEnd,
		excerpt,
		paragraphIndex: pIdx,
		rect: { top: r.top, bottom: r.bottom, left: r.left, width: r.width },
	};
}

/**
 * 移动端原生级单手触控手势（全部采用被动监听，绝不阻断纵向滚动，同时保留全部可见按钮以满足 WCAG 2.5.1）：
 * 1. 末楼左右横滑切候选，末位继续左拉弹出「松手再写一版」；
 * 2. 右缘左扫拉出 SideStage 世界/导演底屉；
 * 3. 段落长按（480ms）或双击呼出段落微菜单，绕开手机选词水滴。
 */
export function usePlayTouchGestures({
	active,
	sheetRef,
	lastAssistantId,
	siblingIds,
	busy,
	dockOpen,
	onSwitchBranch,
	onReroll,
	onOpenDock,
	onOpenParagraphMenu,
}: {
	readonly active: boolean;
	readonly sheetRef: RefObject<HTMLDivElement | null>;
	readonly lastAssistantId: string | null;
	readonly siblingIds: readonly string[];
	readonly busy: boolean;
	readonly dockOpen: boolean;
	readonly onSwitchBranch: (nodeId: string) => void;
	readonly onReroll: () => void;
	readonly onOpenDock: () => void;
	readonly onOpenParagraphMenu: (target: ParagraphMenuTarget) => void;
}) {
	const [swipeHint, setSwipeHint] = useState<SwipeGestureHint | null>(null);
	const callbacksRef = useRef({
		onSwitchBranch,
		onReroll,
		onOpenDock,
		onOpenParagraphMenu,
	});
	callbacksRef.current = {
		onSwitchBranch,
		onReroll,
		onOpenDock,
		onOpenParagraphMenu,
	};

	const candidateIndex =
		lastAssistantId === null
			? 0
			: Math.max(0, siblingIds.indexOf(lastAssistantId));
	const candidateCount = Math.max(1, siblingIds.length);

	useEffect(() => {
		if (!active) {
			setSwipeHint(null);
			return;
		}
		const el = sheetRef.current;
		if (el === null) return;

		let startX = 0;
		let startY = 0;
		let startedAtRightEdge = false;
		let startedOnLastFloor = false;
		let tracking = false;
		let longPressTimer: number | null = null;
		let longPressFired = false;

		const clearLongPress = () => {
			if (longPressTimer !== null) {
				window.clearTimeout(longPressTimer);
				longPressTimer = null;
			}
		};

		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 1) return;
			const touch = event.touches[0];
			if (touch === undefined) return;
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest("input, textarea, select, pre, iframe")) return;
			startX = touch.clientX;
			startY = touch.clientY;
			startedAtRightEdge =
				typeof window !== "undefined" &&
				window.innerWidth - startX <= EDGE_ZONE_PX;
			startedOnLastFloor =
				!busy &&
				lastAssistantId !== null &&
				target?.closest(`#floor-${lastAssistantId}`) !== null;
			tracking = startedAtRightEdge || startedOnLastFloor;
			longPressFired = false;
			clearLongPress();
			const paraTarget = extractParagraphTarget(target);
			if (paraTarget !== null && !startedAtRightEdge) {
				longPressTimer = window.setTimeout(() => {
					longPressTimer = null;
					longPressFired = true;
					callbacksRef.current.onOpenParagraphMenu(paraTarget);
				}, LONG_PRESS_MS);
			}
		};

		const onTouchMove = (event: TouchEvent) => {
			const touch = event.touches[0];
			if (touch === undefined) return;
			const dx = touch.clientX - startX;
			const dy = touch.clientY - startY;
			if (Math.hypot(dx, dy) > 10) clearLongPress();
			if (!tracking || longPressFired) return;
			setSwipeHint(
				buildSwipeHint({
					dx,
					dy,
					startedAtRightEdge,
					startedOnLastFloor,
					candidateIndex,
					candidateCount,
					dockOpen,
				}),
			);
		};

		const onTouchEnd = (event: TouchEvent) => {
			clearLongPress();
			if (!tracking || longPressFired) {
				tracking = false;
				setSwipeHint(null);
				return;
			}
			const touch = event.changedTouches[0];
			tracking = false;
			setSwipeHint(null);
			if (touch === undefined) return;
			const outcome = resolveSwipeOutcome({
				dx: touch.clientX - startX,
				dy: touch.clientY - startY,
				startedAtRightEdge,
				startedOnLastFloor,
				candidateIndex,
				candidateCount,
				dockOpen,
			});
			if (outcome.kind === "open_dock") {
				callbacksRef.current.onOpenDock();
			} else if (outcome.kind === "prev_candidate") {
				const prevId = siblingIds[candidateIndex - 1];
				if (prevId !== undefined) callbacksRef.current.onSwitchBranch(prevId);
			} else if (outcome.kind === "next_candidate") {
				const nextId = siblingIds[candidateIndex + 1];
				if (nextId !== undefined) callbacksRef.current.onSwitchBranch(nextId);
			} else if (outcome.kind === "reroll_new_candidate") {
				callbacksRef.current.onReroll();
			}
		};

		const onTouchCancel = () => {
			clearLongPress();
			tracking = false;
			setSwipeHint(null);
		};

		const onDblClick = (event: MouseEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			const paraTarget = extractParagraphTarget(target);
			if (paraTarget !== null) {
				callbacksRef.current.onOpenParagraphMenu(paraTarget);
			}
		};

		el.addEventListener("touchstart", onTouchStart, { passive: true });
		el.addEventListener("touchmove", onTouchMove, { passive: true });
		el.addEventListener("touchend", onTouchEnd, { passive: true });
		el.addEventListener("touchcancel", onTouchCancel, { passive: true });
		el.addEventListener("dblclick", onDblClick);
		return () => {
			clearLongPress();
			el.removeEventListener("touchstart", onTouchStart);
			el.removeEventListener("touchmove", onTouchMove);
			el.removeEventListener("touchend", onTouchEnd);
			el.removeEventListener("touchcancel", onTouchCancel);
			el.removeEventListener("dblclick", onDblClick);
		};
	}, [
		active,
		sheetRef,
		lastAssistantId,
		siblingIds,
		candidateIndex,
		candidateCount,
		busy,
		dockOpen,
	]);

	return { swipeHint };
}
