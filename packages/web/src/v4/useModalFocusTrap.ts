import { useEffect } from "react";

const MODAL_SELECTOR = 'dialog[open], [role="dialog"], [role="alertdialog"]';

function isVisible(element: HTMLElement): boolean {
	return element.getClientRects().length > 0;
}

function focusables(root: HTMLElement): HTMLElement[] {
	return [
		...root.querySelectorAll<HTMLElement>(
			'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
		),
	].filter(isVisible);
}

/**
 * 全局模态焦点约束：任何打开的可见 dialog / role=dialog 内循环 Tab，
 * 打开时把焦点收进模态（若尚未在其中），关闭后归还焦点。
 * 单点挂载即可覆盖所有模态，避免逐个接线漏掉。
 */
export function useModalFocusTrap(): void {
	useEffect(() => {
		let current: HTMLElement | null = null;
		let restore: HTMLElement | null = null;
		const topModal = (): HTMLElement | null => {
			const list = [
				...document.querySelectorAll<HTMLElement>(MODAL_SELECTOR),
			].filter(isVisible);
			return list.length === 0 ? null : (list[list.length - 1] ?? null);
		};
		const sync = () => {
			const modal = topModal();
			if (modal === current) return;
			if (current === null && modal !== null) {
				restore = document.activeElement as HTMLElement | null;
			}
			current = modal;
			if (modal !== null) {
				if (!modal.contains(document.activeElement)) {
					const list = focusables(modal);
					(list[0] ?? modal).focus();
				}
			} else if (restore !== null) {
				restore.focus();
				restore = null;
			}
		};
		const observer = new MutationObserver(sync);
		observer.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["open", "hidden", "class"],
		});
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Tab" || current === null) return;
			const list = focusables(current);
			if (list.length === 0) {
				event.preventDefault();
				return;
			}
			const first = list[0];
			const last = list[list.length - 1];
			if (first === undefined || last === undefined) return;
			const active = document.activeElement;
			const outside = !current.contains(active);
			if (event.shiftKey && (active === first || outside)) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && (active === last || outside)) {
				event.preventDefault();
				first.focus();
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		sync();
		return () => {
			observer.disconnect();
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, []);
}
