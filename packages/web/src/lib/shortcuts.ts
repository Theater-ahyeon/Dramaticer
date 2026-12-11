/**
 * 全仓唯一快捷键注册表（D16 + §一）：
 * - 按 `event.code` 绑定，兼容中文输入法与 macOS Option 符号输入；
 * - `isComposing` 期间一律不响应；
 * - 可编辑区内绝不劫持方向键、数字键、方括号、单字母或原生撤销键；
 * - 写法切换（快速 / 规划 / 深度）不绑定任何组合键（I6 / §一）。
 */

export type ShortcutId =
	| "workbench.tab.1"
	| "workbench.tab.2"
	| "workbench.tab.3"
	| "workbench.tab.4"
	| "workbench.inspector"
	| "palette.open"
	| "floor.swipe.prev"
	| "floor.swipe.next"
	| "scene.prev"
	| "scene.next"
	| "floor.edit.inline"
	| "story.undo"
	| "direction.fill.1"
	| "direction.fill.2"
	| "direction.fill.3";

export type ShortcutScope = "push-directions-visible";

export interface ShortcutBinding {
	readonly id: ShortcutId;
	readonly code: string;
	readonly mod?: boolean;
	readonly alt?: boolean;
	readonly shift?: boolean;
	readonly allowInEditable: boolean;
	readonly desktopOnly?: boolean;
	readonly when?: ShortcutScope;
	readonly label: string;
	readonly description: string;
}

export const SHORTCUT_REGISTRY: readonly ShortcutBinding[] = Object.freeze([
	Object.freeze({
		id: "workbench.tab.1",
		code: "Digit1",
		alt: true,
		allowInEditable: true,
		label: "Alt+1",
		description: "切换工作台第 1 签（记忆）",
	}),
	Object.freeze({
		id: "workbench.tab.2",
		code: "Digit2",
		alt: true,
		allowInEditable: true,
		label: "Alt+2",
		description: "切换工作台第 2 签（导演）",
	}),
	Object.freeze({
		id: "workbench.tab.3",
		code: "Digit3",
		alt: true,
		allowInEditable: true,
		label: "Alt+3",
		description: "切换工作台第 3 签（时空）",
	}),
	Object.freeze({
		id: "workbench.tab.4",
		code: "Digit4",
		alt: true,
		allowInEditable: true,
		label: "Alt+4",
		description: "切换工作台第 4 签（设定与写作）",
	}),
	Object.freeze({
		id: "workbench.inspector",
		code: "KeyI",
		alt: true,
		allowInEditable: true,
		label: "Alt+I",
		description: "打开或收起检视器",
	}),
	Object.freeze({
		id: "palette.open",
		code: "KeyK",
		mod: true,
		allowInEditable: true,
		label: "Ctrl+K",
		description: "打开命令面板",
	}),
	Object.freeze({
		id: "floor.swipe.prev",
		code: "ArrowLeft",
		allowInEditable: false,
		label: "←",
		description: "切换聚焦楼层的上一版本",
	}),
	Object.freeze({
		id: "floor.swipe.next",
		code: "ArrowRight",
		allowInEditable: false,
		label: "→",
		description: "切换聚焦楼层的下一版本",
	}),
	Object.freeze({
		id: "scene.prev",
		code: "BracketLeft",
		allowInEditable: false,
		label: "[",
		description: "跳转到上一场景",
	}),
	Object.freeze({
		id: "scene.next",
		code: "BracketRight",
		allowInEditable: false,
		label: "]",
		description: "跳转到下一场景",
	}),
	Object.freeze({
		id: "floor.edit.inline",
		code: "KeyE",
		allowInEditable: false,
		desktopOnly: true,
		label: "E",
		description: "桌面端内联编辑聚焦楼层",
	}),
	Object.freeze({
		id: "story.undo",
		code: "KeyZ",
		mod: true,
		shift: false,
		allowInEditable: false,
		label: "Ctrl+Z",
		description: "故事 15 步撤销（可编辑区内保留原生文本撤销）",
	}),
	Object.freeze({
		id: "direction.fill.1",
		code: "Digit1",
		allowInEditable: false,
		when: "push-directions-visible",
		label: "1",
		description: "将第 1 条推进方向填入写作台（按 Enter 才发送）",
	}),
	Object.freeze({
		id: "direction.fill.2",
		code: "Digit2",
		allowInEditable: false,
		when: "push-directions-visible",
		label: "2",
		description: "将第 2 条推进方向填入写作台（按 Enter 才发送）",
	}),
	Object.freeze({
		id: "direction.fill.3",
		code: "Digit3",
		allowInEditable: false,
		when: "push-directions-visible",
		label: "3",
		description: "将第 3 条推进方向填入写作台（按 Enter 才发送）",
	}),
]);

export interface ShortcutEventLike {
	readonly code: string;
	readonly key?: string;
	readonly ctrlKey?: boolean;
	readonly metaKey?: boolean;
	readonly altKey?: boolean;
	readonly shiftKey?: boolean;
	readonly isComposing?: boolean;
	readonly keyCode?: number;
	readonly target?: EventTarget | null;
	readonly preventDefault?: () => void;
}

export interface ShortcutMatchOptions {
	readonly isMobile?: boolean;
	readonly activeScopes?: ReadonlySet<ShortcutScope>;
}

/** 唯一键位签名，用于单测断言全表零重复绑定。 */
export function shortcutSignature(
	binding: Pick<ShortcutBinding, "code" | "mod" | "alt" | "shift" | "when">,
): string {
	const parts: string[] = [];
	if (binding.mod) parts.push("mod");
	if (binding.alt) parts.push("alt");
	if (binding.shift) parts.push("shift");
	parts.push(binding.code);
	if (binding.when) parts.push(`@${binding.when}`);
	return parts.join("+");
}

/** 物理键位签名（不含作用域），用于校验不同快捷键不争抢同一按键。 */
export function shortcutChordKey(
	binding: Pick<ShortcutBinding, "code" | "mod" | "alt" | "shift">,
): string {
	const parts: string[] = [];
	if (binding.mod) parts.push("mod");
	if (binding.alt) parts.push("alt");
	if (binding.shift) parts.push("shift");
	parts.push(binding.code);
	return parts.join("+");
}

export function isComposingEvent(event: ShortcutEventLike): boolean {
	return (
		event.isComposing === true ||
		event.keyCode === 229 ||
		event.key === "Process"
	);
}

interface EditableElementLike {
	readonly tagName?: string;
	readonly isContentEditable?: boolean;
	readonly getAttribute?: (name: string) => string | null;
	readonly closest?: (selector: string) => unknown;
}

export function isEditableTarget(
	target: EventTarget | null | undefined,
): boolean {
	if (target === null || target === undefined || typeof target !== "object") {
		return false;
	}
	const el = target as EditableElementLike;
	const tag = el.tagName?.toUpperCase();
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
		return true;
	}
	if (el.isContentEditable === true) {
		return true;
	}
	const ce = el.getAttribute?.("contenteditable");
	if (ce === "" || ce === "true" || ce === "plaintext-only") {
		return true;
	}
	if (el.getAttribute?.("role") === "textbox") {
		return true;
	}
	if (
		typeof el.closest === "function" &&
		el.closest(
			'[contenteditable=""], [contenteditable="true"], [role="textbox"]',
		) !== null
	) {
		return true;
	}
	return false;
}

export function matchShortcut(
	event: ShortcutEventLike,
	options: ShortcutMatchOptions = {},
): ShortcutBinding | null {
	if (isComposingEvent(event)) return null;
	const hasMod = Boolean(event.ctrlKey || event.metaKey);
	const hasAlt = Boolean(event.altKey);
	const hasShift = Boolean(event.shiftKey);
	const inEditable = isEditableTarget(event.target);

	for (const binding of SHORTCUT_REGISTRY) {
		if (binding.code !== event.code) continue;
		if (Boolean(binding.mod) !== hasMod) continue;
		if (Boolean(binding.alt) !== hasAlt) continue;
		if (Boolean(binding.shift) !== hasShift) continue;
		if (inEditable && !binding.allowInEditable) return null;
		if (binding.desktopOnly && options.isMobile) return null;
		if (
			binding.when !== undefined &&
			!options.activeScopes?.has(binding.when)
		) {
			return null;
		}
		return binding;
	}
	return null;
}

export type ShortcutHandlers = Partial<
	Record<ShortcutId, (event: ShortcutEventLike) => void>
>;

export function dispatchShortcut(
	event: ShortcutEventLike,
	handlers: ShortcutHandlers,
	options: ShortcutMatchOptions = {},
): ShortcutId | null {
	const matched = matchShortcut(event, options);
	if (matched === null) return null;
	const handler = handlers[matched.id];
	if (handler === undefined) return null;
	event.preventDefault?.();
	handler(event);
	return matched.id;
}
