/**
 * 正文派生显示清洗与折叠切分（纯派生视图，严禁修改原文 I4/I8）：
 * - 折叠未消费的 `<UpdateVariable>` / `<JSONPatch>` / `<thinking>` 等元信息标签；
 * - 折叠裸 fenced JSON Patch 变量更新块（仅严格匹配 RFC6902/MVU 补丁数组，绝不误伤普通代码块）；
 * - 折叠 `image###...###` 生图提示标记；
 * - 解析 `@bubble:角色名|情绪|[对白]|服装|动作` 气泡对白行用于自然对话排版与朗读。
 */

export const FOLDABLE_RAW_BLOCK_RE =
	/<(UpdateVariable|JSONPatch|analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|选择|[\w-]*planning[\w~-]*)[^>]*>([\s\S]*?)<\/\1>|<StatusPlaceHolderImpl\s*\/?>|<IMG\b[^>]*>[\s\S]*?<\/IMG>/gi;

export const FOLDABLE_OPEN_TAIL_RE =
	/<(UpdateVariable|JSONPatch|analysis|progress|tucao|advice|thinking|think|reasoning|thought|bbs_end|current_event|status_block|选择|[\w-]*planning[\w~-]*)[^>]*>[\s\S]*$/i;

const FENCED_JSON_BLOCK_RE =
	/```(?:json|jsonpatch)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gi;
const OPEN_MVU_JSON_TAIL_RE =
	/```(?:json|jsonpatch)?[ \t]*\r?\n\s*\[\s*\{[\s\S]*"op"\s*:[\s\S]*$/i;
const IMAGE_MARKER_BLOCK_RE = /^[ \t]*image###([\s\S]*?)###[ \t]*$/gm;
const BUBBLE_LINE_RE =
	/^@bubble:([^|\n]+)\|([^|\n]*)\|\[?([\s\S]*?)\]?(?:\|[^|\n]*){0,2}$/;
const IGS_SCENE_LINE_RE = /^\[igs-scene:([^\]]+)\]$/i;
const IGS_CHAR_LINE_RE = /^\[igs-(char|thought):([^\]]+)\]$/i;
const NON_PROSE_STAGE_TAG_RE =
	/^(?:\[igs-(?:img|bgm|sfx|cg|bg|vfx):[^\]]*\]|<IMG>[^<\n]*<\/IMG>)$/i;

const MVU_PATCH_OPS = new Set([
	"add",
	"replace",
	"remove",
	"insert",
	"move",
	"copy",
	"test",
	"delta",
]);

export function isMvuJsonPatchArray(rawJson: string): boolean {
	const trimmed = rawJson.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return false;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (!Array.isArray(parsed) || parsed.length === 0) return false;
		return parsed.every(
			(item) =>
				typeof item === "object" &&
				item !== null &&
				!Array.isArray(item) &&
				typeof (item as Record<string, unknown>).op === "string" &&
				MVU_PATCH_OPS.has((item as Record<string, unknown>).op as string) &&
				typeof (item as Record<string, unknown>).path === "string" &&
				((item as Record<string, unknown>).path as string).startsWith("/"),
		);
	} catch {
		return false;
	}
}

export interface ParsedBubbleDialogue {
	readonly speaker: string;
	readonly mood: string;
	readonly dialogue: string;
	readonly dialogueOffsetInLine: number;
	readonly kind?: "dialogue" | "thought";
}

/** 解析 `@bubble:角色名|情绪|[对白]|服装|动作` 或 `[igs-char:角色名|表情|服装|台词]` 行，仅提取自然可读的对白。 */
export function parseBubbleDialogueLine(
	trimmedLine: string,
): ParsedBubbleDialogue | null {
	if (trimmedLine.startsWith("@bubble:")) {
		const match = BUBBLE_LINE_RE.exec(trimmedLine);
		if (match === null) return null;
		const speaker = (match[1] ?? "").trim();
		const mood = (match[2] ?? "").trim();
		const rawDialogue = (match[3] ?? "").trim();
		if (speaker.length === 0 || rawDialogue.length === 0) return null;
		const secondPipe = trimmedLine.indexOf("|", trimmedLine.indexOf("|") + 1);
		const afterSecondPipe = secondPipe >= 0 ? secondPipe + 1 : 0;
		const idxInTail = trimmedLine.indexOf(rawDialogue, afterSecondPipe);
		return {
			speaker,
			mood,
			dialogue: rawDialogue,
			dialogueOffsetInLine: idxInTail >= 0 ? idxInTail : afterSecondPipe,
		};
	}
	const igsMatch = IGS_CHAR_LINE_RE.exec(trimmedLine);
	if (igsMatch?.[1] !== undefined && igsMatch[2] !== undefined) {
		const isThought = igsMatch[1].toLowerCase() === "thought";
		const parts = igsMatch[2].split("|").map((p) => p.trim());
		const speaker = parts[0] ?? "";
		if (speaker.length === 0 || parts.length < 2) return null;
		const mood = parts[1] ?? "";
		const rawTail = (
			parts.length >= 4 ? parts.slice(3).join("|") : (parts[2] ?? "")
		)
			.replace(/^[「『"“(（]+|[」』"”)）]+$/g, "")
			.trim();
		if (rawTail.length === 0) return null;
		const idx = trimmedLine.lastIndexOf(rawTail);
		return {
			speaker,
			mood,
			dialogue: rawTail,
			dialogueOffsetInLine: idx >= 0 ? idx : 0,
			kind: isThought ? "thought" : "dialogue",
		};
	}
	return null;
}

/** 解析 `[igs-scene:地点|时刻|天气|...]` 场景演出分隔标记，派生展示用（不改原文 I4/I8）。 */
export function parseSceneMarkerLine(trimmedLine: string): string | null {
	const match = IGS_SCENE_LINE_RE.exec(trimmedLine);
	if (match?.[1] === undefined) return null;
	const parts = match[1]
		.split("|")
		.map((part) => part.trim())
		.filter((part) => part.length > 0 && !/^(?:none|null|-)$/i.test(part));
	return parts.length > 0 ? parts.join(" · ") : null;
}

export const LONE_META_TAG_RE =
	/^<\/?(?:UpdateVariable|JSONPatch|analysis|progress|tucao|advice|bbs_end|current_event|status_block|StatusPlaceHolderImpl|选择|[\w-]*planning[\w~-]*)\s*\/?>$/i;
export const PROSE_HR_RE = /^(?:---+|\*\*\*+|___+)$/;

/** 识别孤立演出资源索引行（`[igs-img:...]` / `<IMG>...</IMG>` / `[igs-bgm:...]`），朗读与正文视图跳过。 */
export function isMachineStageMarkerLine(trimmedLine: string): boolean {
	return NON_PROSE_STAGE_TAG_RE.test(trimmedLine);
}

export function shouldSkipProseLine(trimmedLine: string): boolean {
	return (
		LONE_META_TAG_RE.test(trimmedLine) || isMachineStageMarkerLine(trimmedLine)
	);
}

/** 流式生成中途：隐藏尚未闭合的末尾元信息/思考标签或 MVU JSON Patch 围栏，避免原始机器块闪屏。 */
export function stripUnclosedStreamingMeta(text: string): string {
	FOLDABLE_RAW_BLOCK_RE.lastIndex = 0;
	let cursor = 0;
	for (const match of text.matchAll(FOLDABLE_RAW_BLOCK_RE)) {
		cursor = (match.index ?? 0) + match[0].length;
	}
	let result = text;
	const tail = result.slice(cursor);
	const unclosed = FOLDABLE_OPEN_TAIL_RE.exec(tail);
	if (unclosed !== null) {
		result = result.slice(0, cursor + unclosed.index);
	}
	FENCED_JSON_BLOCK_RE.lastIndex = 0;
	let fenceCursor = 0;
	for (const match of result.matchAll(FENCED_JSON_BLOCK_RE)) {
		fenceCursor = (match.index ?? 0) + match[0].length;
	}
	const fenceTail = result.slice(fenceCursor);
	const unclosedPatch = OPEN_MVU_JSON_TAIL_RE.exec(fenceTail);
	if (unclosedPatch !== null) {
		result = result.slice(0, fenceCursor + unclosedPatch.index);
	}
	return result;
}

export function foldedTagLabel(tag: string): string {
	const low = tag.toLowerCase();
	if (low === "updatevariable" || low === "jsonpatch") return "状态更新记录";
	if (low === "image_marker") return "画面提示词";
	if (low === "progress") return "本轮进度摘要";
	if (
		low === "analysis" ||
		low.includes("planning") ||
		low === "thinking" ||
		low === "think" ||
		low === "reasoning" ||
		low === "thought"
	) {
		return "思考与规划";
	}
	if (low === "tucao") return "作者附注";
	if (low === "advice") return "剧情建议";
	if (low === "bbs_end") return "时间戳记";
	if (low === "current_event" || low === "status_block") return "当前事件状态";
	return tag;
}

export interface TextSlice {
	readonly kind: "plain" | "fold" | "choices" | "skip";
	readonly text: string;
	readonly rawStart: number;
	readonly tag?: string;
}

function splitPlainSliceForPatchAndImage(
	text: string,
	baseOffset: number,
): TextSlice[] {
	type SpecialMatch = {
		readonly start: number;
		readonly end: number;
		readonly tag: string;
		readonly body: string;
	};
	const matches: SpecialMatch[] = [];
	FENCED_JSON_BLOCK_RE.lastIndex = 0;
	for (const match of text.matchAll(FENCED_JSON_BLOCK_RE)) {
		const body = match[1] ?? "";
		if (!isMvuJsonPatchArray(body)) continue;
		const start = match.index ?? 0;
		matches.push({
			start,
			end: start + match[0].length,
			tag: "JSONPatch",
			body: body.trim(),
		});
	}
	IMAGE_MARKER_BLOCK_RE.lastIndex = 0;
	for (const match of text.matchAll(IMAGE_MARKER_BLOCK_RE)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		if (matches.some((m) => start < m.end && end > m.start)) continue;
		matches.push({
			start,
			end,
			tag: "image_marker",
			body: (match[1] ?? "").trim(),
		});
	}
	if (matches.length === 0) {
		return [{ kind: "plain", text, rawStart: baseOffset }];
	}
	matches.sort((a, b) => a.start - b.start);
	const out: TextSlice[] = [];
	let cursor = 0;
	for (const item of matches) {
		if (item.start > cursor) {
			out.push({
				kind: "plain",
				text: text.slice(cursor, item.start),
				rawStart: baseOffset + cursor,
			});
		}
		out.push({
			kind: "fold",
			text: item.body,
			rawStart: baseOffset + item.start,
			tag: item.tag,
		});
		cursor = item.end;
	}
	if (cursor < text.length) {
		out.push({
			kind: "plain",
			text: text.slice(cursor),
			rawStart: baseOffset + cursor,
		});
	}
	return out;
}

export function splitUnparsedMetaTags(
	text: string,
	baseOffset: number,
): TextSlice[] {
	FOLDABLE_RAW_BLOCK_RE.lastIndex = 0;
	if (!FOLDABLE_RAW_BLOCK_RE.test(text)) {
		return splitPlainSliceForPatchAndImage(text, baseOffset);
	}
	FOLDABLE_RAW_BLOCK_RE.lastIndex = 0;
	const out: TextSlice[] = [];
	let cursor = 0;
	for (const match of text.matchAll(FOLDABLE_RAW_BLOCK_RE)) {
		const idx = match.index ?? 0;
		if (idx > cursor) {
			out.push(
				...splitPlainSliceForPatchAndImage(
					text.slice(cursor, idx),
					baseOffset + cursor,
				),
			);
		}
		const tag = match[1];
		const inner = match[2] ?? "";
		if (tag === undefined) {
			out.push({ kind: "skip", text: "", rawStart: baseOffset + idx });
		} else if (tag === "选择") {
			out.push({
				kind: "choices",
				text: inner,
				rawStart: baseOffset + idx,
				tag,
			});
		} else {
			out.push({
				kind: "fold",
				text: inner.trim(),
				rawStart: baseOffset + idx,
				tag,
			});
		}
		cursor = idx + match[0].length;
	}
	if (cursor < text.length) {
		out.push(
			...splitPlainSliceForPatchAndImage(
				text.slice(cursor),
				baseOffset + cursor,
			),
		);
	}
	return out;
}
