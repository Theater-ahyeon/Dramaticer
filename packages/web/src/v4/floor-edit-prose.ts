import { extractCleanProse } from "./play-bookmarks";

const META_BLOCK_RE =
	/<(UpdateVariable|JSONPatch|analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|options|选择|[\w-]*planning[\w~-]*)[^>]*>[\s\S]*?<\/\1>|<StatusPlaceHolderImpl\s*\/?>/gi;

export interface PreservedMetaSplit {
	readonly leadingMeta: string;
	readonly prose: string;
	readonly trailingMeta: string;
	readonly hiddenBlockCount: number;
	readonly hasPreservedMeta: boolean;
}

/**
 * 将楼层原文拆分为「前导隐藏标签块 + 纯净正文 + 尾随隐藏标签块」，
 * 用于「整楼编辑」默认只展示纯净正文，保存时无损还原未触及的隐藏块（严守 I4 新建兄弟节点）。
 */
export function splitPreservedMeta(raw: string): PreservedMetaSplit {
	const normalized = raw.replace(/\r\n/g, "\n");
	META_BLOCK_RE.lastIndex = 0;
	const matches: {
		readonly start: number;
		readonly end: number;
		readonly text: string;
	}[] = [];
	for (const match of normalized.matchAll(META_BLOCK_RE)) {
		if (match.index === undefined) continue;
		matches.push({
			start: match.index,
			end: match.index + match[0].length,
			text: match[0],
		});
	}
	if (matches.length === 0) {
		return {
			leadingMeta: "",
			prose: normalized,
			trailingMeta: "",
			hiddenBlockCount: 0,
			hasPreservedMeta: false,
		};
	}

	let cursor = 0;
	const leadingParts: string[] = [];
	let firstNonLeading = 0;
	while (firstNonLeading < matches.length) {
		const m = matches[firstNonLeading];
		if (m === undefined) break;
		if (normalized.slice(cursor, m.start).trim() !== "") break;
		leadingParts.push(m.text);
		cursor = m.end;
		firstNonLeading += 1;
	}

	let endCursor = normalized.length;
	const trailingParts: string[] = [];
	let lastNonTrailing = matches.length - 1;
	while (lastNonTrailing >= firstNonLeading) {
		const m = matches[lastNonTrailing];
		if (m === undefined) break;
		if (normalized.slice(m.end, endCursor).trim() !== "") break;
		trailingParts.unshift(m.text);
		endCursor = m.start;
		lastNonTrailing -= 1;
	}

	// 中间还夹杂隐藏块时一并收集到尾部保留，保证纯净正文视图里不出现裸标签。
	const middleHidden: string[] = [];
	let middleBody = "";
	let innerCursor = cursor;
	for (let i = firstNonLeading; i <= lastNonTrailing; i += 1) {
		const m = matches[i];
		if (m === undefined) continue;
		middleBody += normalized.slice(innerCursor, m.start);
		middleHidden.push(m.text);
		innerCursor = m.end;
	}
	middleBody += normalized.slice(innerCursor, endCursor);

	const prose = middleBody.replace(/\n{3,}/g, "\n\n").trim();
	const leadingMeta = leadingParts.join("\n");
	const trailingMeta = [...middleHidden, ...trailingParts].join("\n");

	return {
		leadingMeta,
		prose,
		trailingMeta,
		hiddenBlockCount: matches.length,
		hasPreservedMeta: true,
	};
}

/** 将玩家编辑后的纯净正文与保留的前后隐藏标签块无损拼合。 */
export function rejoinPreservedMeta(
	parts: PreservedMetaSplit,
	editedProse: string,
): string {
	const segments: string[] = [];
	if (parts.leadingMeta.trim() !== "") segments.push(parts.leadingMeta.trim());
	if (editedProse.trim() !== "") segments.push(editedProse.trim());
	if (parts.trailingMeta.trim() !== "")
		segments.push(parts.trailingMeta.trim());
	return segments.join("\n\n");
}

export type RemixSlotChoice = "a" | "b" | "both" | "skip";

export interface RemixParagraphSlot {
	readonly index: number;
	readonly aText: string | null;
	readonly bText: string | null;
	readonly same: boolean;
}

function splitParagraphs(text: string): string[] {
	return extractCleanProse(text)
		.split(/\n{2,}/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

/** 按自然段对齐两版候选正文，供「黄金拼稿」逐段择优。 */
export function alignRemixParagraphs(
	baseRaw: string,
	targetRaw: string,
): RemixParagraphSlot[] {
	const aList = splitParagraphs(baseRaw);
	const bList = splitParagraphs(targetRaw);
	const count = Math.max(aList.length, bList.length);
	const slots: RemixParagraphSlot[] = [];
	for (let i = 0; i < count; i += 1) {
		const aText = aList[i] ?? null;
		const bText = bList[i] ?? null;
		slots.push({
			index: i,
			aText,
			bText,
			same: aText !== null && bText !== null && aText === bText,
		});
	}
	return slots;
}

/** 按逐段选择拼合成新的候选正文，并保留基础版本的隐藏标签块。 */
export function buildRemixedRaw(
	baseRaw: string,
	slots: readonly RemixParagraphSlot[],
	choices: readonly RemixSlotChoice[],
): string {
	const picked: string[] = [];
	slots.forEach((slot, i) => {
		const choice = choices[i] ?? (slot.aText !== null ? "a" : "b");
		if (choice === "skip") return;
		if (choice === "a") {
			if (slot.aText !== null) picked.push(slot.aText);
			return;
		}
		if (choice === "b") {
			if (slot.bText !== null) picked.push(slot.bText);
			return;
		}
		if (slot.aText !== null) picked.push(slot.aText);
		if (slot.bText !== null && slot.bText !== slot.aText)
			picked.push(slot.bText);
	});
	const mergedProse = picked.join("\n\n");
	const split = splitPreservedMeta(baseRaw);
	if (!split.hasPreservedMeta) return mergedProse;
	return rejoinPreservedMeta(split, mergedProse);
}
