import type { FloorNoteView, NodeLedgerView } from "@dramaticer/protocol";
import { localizeDisplayValue, localizeSegmentName } from "./memory-localize";
import { showValue } from "./ui";

export type StateDiff = NodeLedgerView["diffs"][number];

export type WorldPulseCategory =
	| "alert"
	| "director"
	| "location"
	| "relation"
	| "clue"
	| "secret"
	| "state";

export interface WorldPulseItem {
	readonly key: string;
	readonly category: WorldPulseCategory;
	readonly icon: string;
	readonly title: string;
	readonly label: string;
	readonly fullText: string;
	readonly note: FloorNoteView;
	readonly stateOrdinal: number | null;
}

const WORLD_PULSE_STORAGE_KEY = "dramaticer.worldPulse";
const WORLD_PULSE_EVENT = "dramaticer:world-pulse-change";
export const MAX_COLLAPSED_PILLS = 4;
export const NODE_LEDGER_CACHE = new Map<string, NodeLedgerView>();

export function clearWorldPulseLedgerCache(nodeId?: string): void {
	if (nodeId === undefined) {
		NODE_LEDGER_CACHE.clear();
		return;
	}
	NODE_LEDGER_CACHE.delete(nodeId);
}

/** 读取「世界脉搏」微胶囊开关（默认开启，可由玩家在阅读排版或条末静默隐藏）。 */
export function storedWorldPulseEnabled(): boolean {
	try {
		return localStorage.getItem(WORLD_PULSE_STORAGE_KEY) !== "0";
	} catch {
		return true;
	}
}

export function setWorldPulseEnabled(enabled: boolean): boolean {
	try {
		localStorage.setItem(WORLD_PULSE_STORAGE_KEY, enabled ? "1" : "0");
	} catch {
		// 隐私模式忽略
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(
			new CustomEvent<boolean>(WORLD_PULSE_EVENT, { detail: enabled }),
		);
	}
	return enabled;
}

export function onWorldPulseEnabledChange(
	listener: (enabled: boolean) => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const handler = (event: Event) => {
		const detail = (event as CustomEvent<boolean>).detail;
		listener(typeof detail === "boolean" ? detail : storedWorldPulseEnabled());
	};
	window.addEventListener(WORLD_PULSE_EVENT, handler);
	return () => window.removeEventListener(WORLD_PULSE_EVENT, handler);
}

function classifyStateCategory(title: string): {
	readonly category: WorldPulseCategory;
	readonly icon: string;
} {
	if (
		title.includes("地点") ||
		title.includes("场景") ||
		title.includes("时间")
	) {
		return { category: "location", icon: "◎" };
	}
	if (title.includes("关系")) return { category: "relation", icon: "◈" };
	if (title.includes("线索") || title.includes("伏笔")) {
		return { category: "clue", icon: "◇" };
	}
	if (title.includes("秘密")) return { category: "secret", icon: "◉" };
	return { category: "state", icon: "·" };
}

function humanizePulseText(title: string, raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "") return title;
	const colonMatch = /^([A-Za-z_][A-Za-z0-9_]*)([：:])\s*(.+)$/.exec(trimmed);
	if (colonMatch !== null) {
		const mapped = localizeSegmentName(colonMatch[1] ?? "");
		const prefix = mapped === "当前" && title !== "" ? title : mapped;
		return `${prefix}：${colonMatch[3] ?? ""}`;
	}
	const deMatch = /^([A-Za-z_][A-Za-z0-9_]*)的(.+)$/.exec(trimmed);
	if (deMatch !== null) {
		const mapped = localizeSegmentName(deMatch[1] ?? "");
		if (mapped !== (deMatch[1] ?? "")) {
			return `${mapped}${deMatch[2] ?? ""}`;
		}
	}
	return trimmed;
}

function compactPulseLabel(text: string, maxLen = 28): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= maxLen) return flat;
	return `${flat.slice(0, maxLen).trimEnd()}…`;
}

const PRIORITY: Readonly<Record<WorldPulseCategory, number>> = {
	alert: 0,
	director: 1,
	location: 2,
	relation: 3,
	clue: 4,
	secret: 5,
	state: 6,
};

/**
 * 从楼层既有 `meta.notes` 提炼高信号「世界脉搏」微胶囊：
 * 过滤无操作的「导演 · 不干预」「导演 · 已撤回」，避免平静楼层出现噪音；
 * 按告警 > 导演安排 > 地点/关系/伏笔/秘密 > 一般状态排序。
 */
export function deriveWorldPulseItems(
	notes: readonly FloorNoteView[] | undefined,
): WorldPulseItem[] {
	if (notes === undefined || notes.length === 0) return [];
	const items: WorldPulseItem[] = [];
	let stateOrdinal = 0;

	notes.forEach((note, index) => {
		const title = note.title.trim();
		const text = note.text.trim();
		if (title === "导演 · 不干预" || title === "导演 · 已撤回") {
			return;
		}
		if (note.hintAction !== undefined) {
			items.push({
				key: `alert:${index}`,
				category: "alert",
				icon: "⚠",
				title,
				label: compactPulseLabel(
					text.length > 0 ? `${title} · ${text}` : title,
					30,
				),
				fullText: text || title,
				note,
				stateOrdinal: null,
			});
			return;
		}
		if (note.undoLineId !== undefined || title.startsWith("导演")) {
			items.push({
				key: `dir:${index}`,
				category: "director",
				icon: "✦",
				title,
				label: compactPulseLabel(text || title, 28),
				fullText: text || title,
				note,
				stateOrdinal: null,
			});
			return;
		}
		const { category, icon } = classifyStateCategory(title);
		const currentOrdinal = stateOrdinal;
		stateOrdinal += 1;
		const display = humanizePulseText(title, text);
		items.push({
			key: `st:${currentOrdinal}:${index}`,
			category,
			icon,
			title,
			label: compactPulseLabel(display, 28),
			fullText: display,
			note,
			stateOrdinal: currentOrdinal,
		});
	});

	return items.sort((a, b) => PRIORITY[a.category] - PRIORITY[b.category]);
}

/** 将脉搏状态胶囊匹配回 `NodeLedgerView.diffs` 中的精确路径与值。 */
export function matchPulseDiff(
	item: WorldPulseItem,
	diffs: readonly StateDiff[],
): StateDiff | null {
	if (item.stateOrdinal === null || diffs.length === 0) return null;
	const byIndex = diffs[item.stateOrdinal];
	if (byIndex !== undefined) return byIndex;
	const needle = item.fullText;
	for (const diff of diffs) {
		const val = showValue(localizeDisplayValue(diff.value));
		if (val !== "" && needle.includes(val)) return diff;
	}
	return diffs[0] ?? null;
}
