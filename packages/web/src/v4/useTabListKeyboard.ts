import { useEffect } from "react";

/**
 * 全局标签页键盘语义：任何 [role=tablist] 内方向键 / Home / End 在标签间
 * 移动并激活（自动激活模式），单点挂载覆盖停靠栏、记忆分页与各面板，
 * 避免逐个 tablist 接线漏掉。面板自有的 roving tabindex 不受影响。
 */
export function useTabListKeyboard(): void {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (
				event.key !== "ArrowLeft" &&
				event.key !== "ArrowRight" &&
				event.key !== "Home" &&
				event.key !== "End"
			) {
				return;
			}
			const active = document.activeElement;
			if (!(active instanceof HTMLElement)) return;
			const tablist = active.closest<HTMLElement>('[role="tablist"]');
			if (tablist === null) return;
			const tabs = [
				...tablist.querySelectorAll<HTMLElement>('[role="tab"]'),
			].filter((tab) => tab.getClientRects().length > 0);
			if (tabs.length === 0) return;
			const index = tabs.indexOf(active);
			if (index < 0) return;
			let next = index;
			if (event.key === "ArrowLeft") next = Math.max(0, index - 1);
			else if (event.key === "ArrowRight")
				next = Math.min(tabs.length - 1, index + 1);
			else if (event.key === "Home") next = 0;
			else next = tabs.length - 1;
			if (next === index) return;
			const target = tabs[next];
			if (target === undefined) return;
			event.preventDefault();
			target.focus();
			target.click();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, []);
}
