import { type RefObject, useEffect, useState } from "react";

/**
 * 视口邻近挂载守卫：进入视口 ±rootMargin 时挂载重型沙箱 iframe，
 * 滚远离开后卸载释放 JS/DOM 堆，同时保留最后测量高度消除布局跳动（CLS=0）。
 * 无 IntersectionObserver 的测试/SSR 环境默认直接挂载。
 */
export function useNearViewport(
	ref: RefObject<HTMLElement | null>,
	rootMargin = "900px 0px",
): boolean {
	const [near, setNear] = useState(
		() => typeof IntersectionObserver === "undefined",
	);

	useEffect(() => {
		if (typeof IntersectionObserver === "undefined") {
			setNear(true);
			return;
		}
		const el = ref.current;
		if (el === null) return;
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[0];
				if (entry !== undefined) {
					setNear(entry.isIntersecting);
				}
			},
			{ rootMargin },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, [ref, rootMargin]);

	return near;
}
