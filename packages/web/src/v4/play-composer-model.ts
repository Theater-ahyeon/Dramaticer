import type { Mode } from "./play-session-types";

export function isTouchPrimary(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(pointer: coarse)").matches
	);
}

export interface QuickCommand {
	readonly id: string;
	readonly label: string;
	readonly text: string;
	readonly mode: "ic" | "ooc";
	readonly autoSend: boolean;
}

export const QUICK_COMMANDS_KEY = "dramaticer.quickCommands.v1";
export const QUICK_COMMANDS_OPEN_KEY = "dramaticer.quickCommandsOpen";
export const TURN_MODE_GUIDE_HIDDEN_KEY = "dramaticer.turnModeGuideHidden";

export const TURN_MODE_GUIDE: Readonly<Partial<Record<Mode, string>>> = {
	plan: "规划写法：先按固定阶段梳理记忆、角色意图与本轮计划再写正文，耗时高于快速写法（仅手动切换）。",
	deep: "深度写法：在草稿区自主查证记忆、自检并修改后提交正文，耗时较长，生成中可随时输入补充要求（仅手动切换）。",
};

export function composerPlaceholder(options: {
	readonly busy: boolean;
	readonly streamingMode?: Mode | null;
	readonly hasRunId: boolean;
	readonly sendKind: "ic" | "ooc" | "note";
}): string {
	if (options.busy && (options.streamingMode === "deep" || options.hasRunId)) {
		return "生成中可输入补充要求，发送即追加指引…";
	}
	if (options.sendKind === "ooc") {
		return "输入 OOC 说明或指令（不写入剧情历史）…";
	}
	return "输入行动或对话…（键入 / 使用快捷指令）";
}

export function turnModeGuideHiddenKey(mode: Mode): string {
	return `${TURN_MODE_GUIDE_HIDDEN_KEY}.${mode}`;
}

export function loadTurnModeGuideHidden(mode: Mode): boolean {
	try {
		return localStorage.getItem(turnModeGuideHiddenKey(mode)) === "1";
	} catch {
		return false;
	}
}

export function saveTurnModeGuideHidden(mode: Mode, hidden: boolean): void {
	try {
		const key = turnModeGuideHiddenKey(mode);
		if (hidden) localStorage.setItem(key, "1");
		else localStorage.removeItem(key);
	} catch {
		// 隐私模式下仅当次生效。
	}
}

export const DEFAULT_QUICK_COMMANDS: readonly QuickCommand[] = [
	{
		id: "qc-slow",
		label: "放慢节奏",
		text: "放慢当前节奏，多写心理活动与环境细节。",
		mode: "ooc",
		autoSend: false,
	},
	{
		id: "qc-morning",
		label: "次日清晨",
		text: "自然过渡到次日清晨。",
		mode: "ooc",
		autoSend: false,
	},
	{
		id: "qc-stance",
		label: "保持立场",
		text: "请保持角色既有立场与性格，不要刻意迎合。",
		mode: "ooc",
		autoSend: false,
	},
];

function isValidQuickCommandRaw(item: unknown): item is {
	readonly id: string;
	readonly label: string;
	readonly text: string;
	readonly mode: "ic" | "ooc";
	readonly autoSend?: unknown;
} {
	if (typeof item !== "object" || item === null) return false;
	return (
		"id" in item &&
		typeof item.id === "string" &&
		item.id.trim() !== "" &&
		"label" in item &&
		typeof item.label === "string" &&
		item.label.trim() !== "" &&
		"text" in item &&
		typeof item.text === "string" &&
		item.text.trim() !== "" &&
		"mode" in item &&
		(item.mode === "ic" || item.mode === "ooc")
	);
}

export function loadQuickCommands(): QuickCommand[] {
	try {
		const raw = localStorage.getItem(QUICK_COMMANDS_KEY);
		if (raw === null) return [...DEFAULT_QUICK_COMMANDS];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [...DEFAULT_QUICK_COMMANDS];
		const valid: QuickCommand[] = [];
		for (const item of parsed) {
			if (isValidQuickCommandRaw(item)) {
				valid.push({
					id: item.id.trim(),
					label: item.label.trim(),
					text: item.text.trim(),
					mode: item.mode,
					autoSend: item.autoSend === true,
				});
			}
		}
		return valid;
	} catch {
		return [...DEFAULT_QUICK_COMMANDS];
	}
}

export function saveQuickCommands(items: readonly QuickCommand[]): void {
	try {
		localStorage.setItem(QUICK_COMMANDS_KEY, JSON.stringify(items));
	} catch {
		// 隐私模式下仅当次生效。
	}
}

export function loadQuickCommandsOpen(): boolean {
	try {
		return localStorage.getItem(QUICK_COMMANDS_OPEN_KEY) === "1";
	} catch {
		return false;
	}
}

export function saveQuickCommandsOpen(open: boolean): void {
	try {
		localStorage.setItem(QUICK_COMMANDS_OPEN_KEY, open ? "1" : "0");
	} catch {
		// 隐私模式下仅当次生效。
	}
}

export const ESCAPE_ABORT_OVERLAY_SELECTOR =
	'.scrim, [role="dialog"], [role="menu"], dialog[open], .image-zoom, .story-sandbox-portal.open, .dockwrap.open, .inspector, .assistant-drawer:not([hidden]), .sel-rewrite-pop, .flr-more-menu, .fixbox, .why, .rename-bar, .once[open], .readprefs-pop, .model-quick-pop, .play-searchbar, .slash-menu';

export function shouldAbortOnEscape(options: {
	readonly key: string;
	readonly defaultPrevented: boolean;
	readonly isComposing?: boolean;
	readonly pushMenu: boolean;
	readonly moreOpen: boolean;
	readonly activeElement: Element | null;
	readonly querySelector: (selector: string) => Element | null;
}): boolean {
	if (options.isComposing === true) return false;
	if (options.key !== "Escape" || options.defaultPrevented) return false;
	if (options.pushMenu || options.moreOpen) return false;
	const active = options.activeElement;
	if (
		typeof HTMLElement !== "undefined" &&
		active instanceof HTMLElement &&
		active.isContentEditable
	) {
		return false;
	}
	if (
		active !== null &&
		"isContentEditable" in active &&
		Reflect.get(active, "isContentEditable") === true
	) {
		return false;
	}
	return options.querySelector(ESCAPE_ABORT_OVERLAY_SELECTOR) === null;
}
