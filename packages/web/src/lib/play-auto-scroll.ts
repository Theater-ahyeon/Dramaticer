export interface AutoScrollMetrics {
	readonly scrollHeight: number;
	readonly scrollY: number;
	readonly viewportHeight: number;
	readonly nowMs?: number;
}

export interface AutoScrollTracker {
	readonly pinned: boolean;
	readonly userUnpinned: boolean;
	onWheel(deltaY: number): { readonly unpinnedNow: boolean };
	onTouchStart(clientY: number): void;
	onTouchMove(clientY: number): { readonly unpinnedNow: boolean };
	onTouchEnd(): void;
	onViewportResize(
		nextHeight: number,
		nowMs?: number,
	): { readonly keepPinned: boolean };
	onScroll(metrics: AutoScrollMetrics): {
		readonly pinned: boolean;
		readonly showJumpBottom: boolean;
	};
	pinToBottom(): void;
	reset(scrollY?: number, viewportHeight?: number): void;
}

const NEAR_BOTTOM_PX = 110;
const REPIN_SCROLL_DOWN_PX = 80;
const REPIN_ABSOLUTE_BOTTOM_PX = 16;
const JUMP_BOTTOM_THRESHOLD_PX = 260;
const TOUCH_DIRECTION_THRESHOLD_PX = 6;
const VIEWPORT_SHRINK_THRESHOLD_PX = 40;
const KEYBOARD_RESIZE_GRACE_MS = 400;

/**
 * 流式贴底滚动状态机：
 * - 监听向上滚轮（`deltaY < 0`）与触屏下拉翻阅旧内容（`clientY` 增大）立即解除贴底锁，防止高速吐字抢滚；
 * - 结合 `visualViewport` 高度骤减保护窗口，防止移动软键盘弹起被误判为用户上滑；
 * - 内容块撑高而 `scrollY` 未上移时维持贴底锁，不误断跟。
 */
export function createAutoScrollTracker(
	initialScrollY = 0,
	initialViewportHeight = 0,
): AutoScrollTracker {
	let pinned = true;
	let userUnpinned = false;
	let lastScrollY = initialScrollY;
	let lastScrollHeight: number | undefined;
	let lastViewportHeight = initialViewportHeight;
	let touchLastY: number | null = null;
	let keyboardGraceUntil = 0;

	return {
		get pinned(): boolean {
			return pinned;
		},

		get userUnpinned(): boolean {
			return userUnpinned;
		},

		onWheel(deltaY: number): { readonly unpinnedNow: boolean } {
			if (deltaY < 0) {
				pinned = false;
				userUnpinned = true;
				return { unpinnedNow: true };
			}
			if (deltaY > 0) {
				userUnpinned = false;
			}
			return { unpinnedNow: false };
		},

		onTouchStart(clientY: number): void {
			touchLastY = clientY;
		},

		onTouchMove(clientY: number): { readonly unpinnedNow: boolean } {
			if (touchLastY === null) {
				touchLastY = clientY;
				return { unpinnedNow: false };
			}
			const dy = clientY - touchLastY;
			// 触屏上向下拖动手指（clientY 增大）表示向上翻阅更早楼层。
			if (dy > TOUCH_DIRECTION_THRESHOLD_PX) {
				touchLastY = clientY;
				pinned = false;
				userUnpinned = true;
				return { unpinnedNow: true };
			}
			if (dy < -TOUCH_DIRECTION_THRESHOLD_PX) {
				touchLastY = clientY;
				userUnpinned = false;
			}
			return { unpinnedNow: false };
		},

		onTouchEnd(): void {
			touchLastY = null;
		},

		onViewportResize(
			nextHeight: number,
			nowMs: number = Date.now(),
		): { readonly keepPinned: boolean } {
			const shrunk =
				lastViewportHeight > 0 &&
				nextHeight > 0 &&
				nextHeight < lastViewportHeight - VIEWPORT_SHRINK_THRESHOLD_PX;
			if (nextHeight > 0) {
				lastViewportHeight = nextHeight;
			}
			if (shrunk && pinned && !userUnpinned) {
				keyboardGraceUntil = nowMs + KEYBOARD_RESIZE_GRACE_MS;
				return { keepPinned: true };
			}
			return { keepPinned: false };
		},

		onScroll(metrics: AutoScrollMetrics): {
			readonly pinned: boolean;
			readonly showJumpBottom: boolean;
		} {
			const nowMs = metrics.nowMs ?? Date.now();
			const viewportShrank =
				lastViewportHeight > 0 &&
				metrics.viewportHeight > 0 &&
				metrics.viewportHeight <
					lastViewportHeight - VIEWPORT_SHRINK_THRESHOLD_PX;
			if (viewportShrank && pinned && !userUnpinned) {
				keyboardGraceUntil = Math.max(
					keyboardGraceUntil,
					nowMs + KEYBOARD_RESIZE_GRACE_MS,
				);
			}
			const dist = Math.max(
				0,
				metrics.scrollHeight - (metrics.scrollY + metrics.viewportHeight),
			);
			const movedUp = metrics.scrollY < lastScrollY - 2;
			const movedDown = metrics.scrollY > lastScrollY + 2;
			const previousHeight = lastScrollHeight ?? metrics.scrollHeight;
			lastScrollHeight = metrics.scrollHeight;
			lastScrollY = metrics.scrollY;
			if (metrics.viewportHeight > 0) {
				lastViewportHeight = metrics.viewportHeight;
			}

			// 沙箱收缩可使锚点上移，内容增高时的上移则来自键盘或滚动条。
			if (
				pinned &&
				!userUnpinned &&
				previousHeight !== metrics.scrollHeight &&
				(!movedUp || metrics.scrollHeight < previousHeight)
			) {
				return { pinned: true, showJumpBottom: false };
			}
			if (movedUp && dist > REPIN_ABSOLUTE_BOTTOM_PX) {
				pinned = false;
				userUnpinned = true;
			} else if (nowMs <= keyboardGraceUntil && pinned && !userUnpinned) {
				pinned = true;
			} else if (userUnpinned) {
				if (
					(movedDown && dist < REPIN_SCROLL_DOWN_PX) ||
					(touchLastY === null && dist <= REPIN_ABSOLUTE_BOTTOM_PX)
				) {
					pinned = true;
					userUnpinned = false;
				}
			} else if (dist < NEAR_BOTTOM_PX) {
				pinned = true;
			} else if (movedDown) {
				pinned = false;
			}

			return {
				pinned,
				showJumpBottom: !pinned && dist > JUMP_BOTTOM_THRESHOLD_PX,
			};
		},

		pinToBottom(): void {
			pinned = true;
			userUnpinned = false;
		},

		reset(scrollY = 0, viewportHeight = 0): void {
			pinned = true;
			userUnpinned = false;
			lastScrollY = scrollY;
			lastScrollHeight = undefined;
			if (viewportHeight > 0) {
				lastViewportHeight = viewportHeight;
			}
			touchLastY = null;
			keyboardGraceUntil = 0;
		},
	};
}
