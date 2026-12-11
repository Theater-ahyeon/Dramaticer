import {
	type ReactNode,
	type RefObject,
	createElement,
	useEffect,
	useRef,
} from "react";

export const MODAL_SELECTOR =
	'dialog[open], [role="dialog"], [role="alertdialog"]';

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

interface ModalStackEntry {
	readonly element: HTMLElement;
	readonly restore: HTMLElement | null;
}

const modalStack: ModalStackEntry[] = [];

function activeDocumentElement(): HTMLElement | null {
	if (typeof document === "undefined" || typeof HTMLElement === "undefined") {
		return null;
	}
	return document.activeElement instanceof HTMLElement
		? document.activeElement
		: null;
}

function topRegisteredModal(): HTMLElement | null {
	for (let i = modalStack.length - 1; i >= 0; i -= 1) {
		const candidate = modalStack[i]?.element;
		if (candidate?.isConnected && isVisible(candidate)) {
			return candidate;
		}
	}
	return null;
}

function topFallbackModal(): HTMLElement | null {
	if (typeof document === "undefined") return null;
	const list = [...document.querySelectorAll<HTMLElement>(MODAL_SELECTOR)];
	for (let i = list.length - 1; i >= 0; i -= 1) {
		const candidate = list[i];
		if (candidate !== undefined && isVisible(candidate)) {
			return candidate;
		}
	}
	return null;
}

function focusIntoModal(modal: HTMLElement): void {
	if (typeof document === "undefined") return;
	if (modal.contains(document.activeElement)) return;
	const list = focusables(modal);
	const target = list[0] ?? modal;
	if (typeof target.focus === "function") {
		target.focus();
	}
}

/**
 * 显式模态栈登记：打开时记录先前焦点并收拢焦点，关闭时按栈序归还焦点。
 * 零全局 DOM 观察器，避免正文流式吐字期间触发全树扫描与强制回流。
 */
export function registerModal(element: HTMLElement): () => void {
	const existingIdx = modalStack.findIndex(
		(entry) => entry.element === element,
	);
	const restore =
		existingIdx >= 0
			? (modalStack[existingIdx]?.restore ?? null)
			: activeDocumentElement();
	if (existingIdx >= 0) {
		modalStack.splice(existingIdx, 1);
	}
	const entry: ModalStackEntry = { element, restore };
	modalStack.push(entry);
	focusIntoModal(element);

	let released = false;
	return () => {
		if (released) return;
		released = true;
		const idx = modalStack.indexOf(entry);
		if (idx < 0) return;
		const wasTop = idx === modalStack.length - 1;
		modalStack.splice(idx, 1);
		if (!wasTop) return;
		const nextTop = topRegisteredModal();
		if (nextTop !== null) {
			focusIntoModal(nextTop);
			return;
		}
		if (
			entry.restore?.isConnected &&
			typeof entry.restore.focus === "function"
		) {
			entry.restore.focus();
		}
	};
}

/** 测试或诊断用：返回当前显式模态栈中登记的节点数量。 */
export function getRegisteredModalCount(): number {
	return modalStack.length;
}

/** 将一个直接持有模态 DOM 引用的容器接入显式模态栈。 */
export function useModalFocusTrapRef(
	ref: RefObject<HTMLElement | null>,
	active = true,
): void {
	useEffect(() => {
		if (!active || ref.current === null) return;
		return registerModal(ref.current);
	}, [ref, active]);
}

/** 放置在 `<Suspense>` 内部或弹窗旁的轻量信号组件，仅在容器内存在模态节点时登记焦点约束。 */
export function ModalTrapSignal({
	containerRef,
	active = true,
}: {
	readonly containerRef: RefObject<HTMLElement | null>;
	readonly active?: boolean;
}) {
	useEffect(() => {
		if (!active || containerRef.current === null) return;
		const modal = containerRef.current.querySelector<HTMLElement>(
			'dialog, [role="dialog"], [role="alertdialog"]',
		);
		if (modal === null) return;
		return registerModal(modal);
	}, [containerRef, active]);
	return null;
}

/** 轻量模态槽位包装器：挂载到真实模态元素后将其纳入显式模态栈，零全局 DOM 观察。 */
export function ModalTrapSlot({
	active = true,
	children,
}: {
	readonly active?: boolean;
	readonly children: ReactNode;
}) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	return createElement(
		"div",
		{ ref: containerRef, style: { display: "contents" } },
		children,
		createElement(ModalTrapSignal, { containerRef, active }),
	);
}

/**
 * 全局模态 Tab 焦点约束：仅在用户按下 Tab 且存在已打开模态框时工作；
 * 后台流式输出与日常页面变更零 DOM 观察、零 getClientRects 回流。
 */
export function useModalFocusTrap(): void {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Tab") return;
			const current = topRegisteredModal() ?? topFallbackModal();
			if (current === null) return;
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
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, []);
}
