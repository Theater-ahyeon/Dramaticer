import type { KeyboardEvent } from "react";

/**
 * 菜单与标签栏的方向键走位：到头绕回另一端，Home/End 到两头。
 * 焦点还没落在任何一项上（`current` 为负）时，往下往右落到第一项，往上往左落到最后一项。
 */
export function stepIndex(
	key: string,
	current: number,
	count: number,
	axis: "x" | "y",
): number | null {
	if (count === 0) return null;
	const forward = axis === "y" ? "ArrowDown" : "ArrowRight";
	const back = axis === "y" ? "ArrowUp" : "ArrowLeft";
	if (key === "Home") return 0;
	if (key === "End") return count - 1;
	if (key === forward) return current < 0 ? 0 : (current + 1) % count;
	if (key === back)
		return current < 0 ? count - 1 : (current - 1 + count) % count;
	return null;
}

/** 菜单展开后把焦点放到第一项，后面上下键才有起点。 */
export function focusFirstMenuItem(container: HTMLElement | null): void {
	const first = container?.querySelector<HTMLElement>(
		"[role='menuitem']:not(:disabled)",
	);
	first?.focus();
}

/** 菜单容器上的键盘：方向键在项间走，Esc 关掉菜单并把焦点交回触发按钮。 */
export function menuKeyDown(
	event: KeyboardEvent<HTMLElement>,
	onClose: () => void,
): void {
	if (event.key === "Escape") {
		event.preventDefault();
		event.stopPropagation();
		onClose();
		return;
	}
	const items = Array.from(
		event.currentTarget.querySelectorAll<HTMLElement>(
			"[role='menuitem']:not(:disabled)",
		),
	);
	const current = items.indexOf(document.activeElement as HTMLElement);
	const next = stepIndex(event.key, current, items.length, "y");
	if (next === null) return;
	event.preventDefault();
	items[next]?.focus();
}

/** 标签栏上的键盘：左右键在标签间走位，顺便切到那一页。 */
export function tabListKeyDown(event: KeyboardEvent<HTMLElement>): void {
	const tabs = Array.from(
		event.currentTarget.querySelectorAll<HTMLElement>("[role='tab']"),
	);
	const next = stepIndex(
		event.key,
		tabs.indexOf(document.activeElement as HTMLElement),
		tabs.length,
		"x",
	);
	if (next === null) return;
	event.preventDefault();
	const target = tabs[next];
	if (target === undefined) return;
	target.focus();
	target.click();
}

/** 弹窗里排得上 Tab 的元素。 */
export const FOCUSABLE =
	'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** Tab 走到弹窗两头时该回到哪一项；浏览器自己会走的顺序返回 null。 */
export function tabTarget(
	current: number,
	count: number,
	backwards: boolean,
): number | null {
	if (count === 0 || current < 0) return null;
	if (backwards) return current === 0 ? count - 1 : null;
	return current === count - 1 ? 0 : null;
}

/** 弹窗容器上的 Tab：焦点在弹窗里绕圈，不跑到背后的页面上。 */
export function trapTab(event: KeyboardEvent<HTMLElement>): void {
	if (event.key !== "Tab") return;
	const items = Array.from(
		event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE),
	).filter((item) => item.getClientRects().length > 0);
	const next = tabTarget(
		items.indexOf(document.activeElement as HTMLElement),
		items.length,
		event.shiftKey,
	);
	if (next === null) return;
	event.preventDefault();
	items[next]?.focus();
}
