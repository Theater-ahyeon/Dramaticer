import { type RefObject, useEffect } from "react";

export interface InlineSlotRect {
	readonly top: number;
	readonly left: number;
	readonly width: number;
	readonly height: number;
	readonly bottom: number;
	readonly right: number;
}

export interface InlineSlotViewportLayout {
	readonly visible: boolean;
	readonly top: number;
	readonly left: number;
	readonly width: number;
	readonly height: number;
	readonly clipTop: number;
	readonly clipBottom: number;
}

/**
 * 计算停靠在楼层槽位内的常驻宿主 iframe 的视口绝对几何与裁剪边界：
 * 保证滚动时始终严丝合缝贴合楼层区域，且不会越界遮挡顶部 PlayHeader 或底部 PlayComposer。
 */
export function computeInlineSlotViewportLayout(
	slotRect: InlineSlotRect,
	clipRect: InlineSlotRect,
): InlineSlotViewportLayout {
	const width = Math.max(0, Math.round(slotRect.width));
	const height = Math.max(0, Math.round(slotRect.height));
	if (width < 40 || height < 40) {
		return {
			visible: false,
			top: 0,
			left: 0,
			width: 0,
			height: 0,
			clipTop: 0,
			clipBottom: 0,
		};
	}
	const visibleTop = Math.max(slotRect.top, clipRect.top);
	const visibleBottom = Math.min(slotRect.bottom, clipRect.bottom);
	if (visibleBottom - visibleTop < 8) {
		return {
			visible: false,
			top: Math.round(slotRect.top),
			left: Math.round(slotRect.left),
			width,
			height,
			clipTop: height,
			clipBottom: 0,
		};
	}
	const clipTop = Math.max(0, Math.round(clipRect.top - slotRect.top));
	const clipBottom = Math.max(0, Math.round(slotRect.bottom - clipRect.bottom));
	return {
		visible: true,
		top: Math.round(slotRect.top),
		left: Math.round(slotRect.left),
		width,
		height,
		clipTop,
		clipBottom,
	};
}

function findScrollContainer(el: HTMLElement): HTMLElement | null {
	let current: HTMLElement | null = el.parentElement;
	while (current !== null && current !== document.body) {
		const style = window.getComputedStyle(current);
		if (
			/(?:auto|scroll)/.test(style.overflowY) ||
			current.classList.contains("stream") ||
			current.classList.contains("play-main")
		) {
			return current;
		}
		current = current.parentElement;
	}
	return null;
}

/**
 * 以 rAF 节流将楼层槽位 DOMRect 实时写入常驻宿主 portal 的 CSS 自定义属性（零 React 重渲），
 * 实现不移动/不重载 iframe 的 60fps 楼层内嵌停靠。
 */
export function useInlineSlotPortalSync(
	portalRef: RefObject<HTMLDivElement | null>,
	slotEl: HTMLElement | null,
	active: boolean,
): void {
	useEffect(() => {
		const portal = portalRef.current;
		if (!active || portal === null || slotEl === null) {
			if (portal !== null) {
				delete portal.dataset.slotOffscreen;
			}
			return;
		}

		let rafId = 0;
		const scrollContainer = findScrollContainer(slotEl);

		const sync = () => {
			rafId = 0;
			if (!slotEl.isConnected) {
				portal.dataset.slotOffscreen = "1";
				return;
			}
			const slotRect = slotEl.getBoundingClientRect();
			const clipRect: InlineSlotRect =
				scrollContainer !== null
					? scrollContainer.getBoundingClientRect()
					: {
							top: 0,
							left: 0,
							right: window.innerWidth,
							bottom: window.innerHeight,
							width: window.innerWidth,
							height: window.innerHeight,
						};
			const layout = computeInlineSlotViewportLayout(slotRect, clipRect);
			if (!layout.visible) {
				portal.dataset.slotOffscreen = "1";
				return;
			}
			delete portal.dataset.slotOffscreen;
			portal.style.setProperty("--slot-top", `${layout.top}px`);
			portal.style.setProperty("--slot-left", `${layout.left}px`);
			portal.style.setProperty("--slot-width", `${layout.width}px`);
			portal.style.setProperty("--slot-height", `${layout.height}px`);
			portal.style.setProperty("--slot-clip-top", `${layout.clipTop}px`);
			portal.style.setProperty("--slot-clip-bottom", `${layout.clipBottom}px`);
		};

		const schedule = () => {
			if (rafId !== 0) return;
			rafId = window.requestAnimationFrame(sync);
		};

		sync();
		const ro =
			typeof ResizeObserver === "function"
				? new ResizeObserver(schedule)
				: null;
		ro?.observe(slotEl);
		if (scrollContainer !== null) {
			ro?.observe(scrollContainer);
			scrollContainer.addEventListener("scroll", schedule, { passive: true });
		}
		window.addEventListener("scroll", schedule, {
			passive: true,
			capture: true,
		});
		window.addEventListener("resize", schedule, { passive: true });

		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			ro?.disconnect();
			if (scrollContainer !== null) {
				scrollContainer.removeEventListener("scroll", schedule);
			}
			window.removeEventListener("scroll", schedule, true);
			window.removeEventListener("resize", schedule);
			delete portal.dataset.slotOffscreen;
		};
	}, [portalRef, slotEl, active]);
}
