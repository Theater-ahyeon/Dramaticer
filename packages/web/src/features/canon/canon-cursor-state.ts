import type { CanonBookView, CanonChapterRecord } from "@dramaticer/protocol";
import { reportRuntimeDiagnostic } from "../../lib/runtime-diagnostics";

export interface LocalCanonCursorState {
	readonly storyId: string;
	readonly bookId: string;
	readonly bookTitle: string;
	readonly chapterId: string;
	readonly chapterOrdinal: number;
	readonly chapterTitle: string;
	readonly totalChapters: number;
	readonly startChapterOrdinal: number;
	readonly paragraphStart: number;
	readonly paragraphEnd: number;
	readonly totalParagraphs: number;
	readonly allowFullBookSpoilers: boolean;
	readonly manualJumpCount: number;
}

export interface ButterflyDeviationInfo {
	readonly percent: number;
	readonly level: "aligned" | "ripple" | "diverged" | "storm";
	readonly label: string;
	readonly tone: "ok" | "warn" | "danger";
}

const CURSOR_PREFIX = "dramaticer.canonCursor:";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;

function defaultStorage(): StorageLike {
	return typeof localStorage !== "undefined" ? localStorage : null;
}

function cursorKey(storyId: string): string {
	return `${CURSOR_PREFIX}${storyId}`;
}

export function loadLocalCanonCursor(
	storyId: string,
	storage: StorageLike = defaultStorage(),
): LocalCanonCursorState | null {
	if (!storyId || !storage) return null;
	try {
		const raw = storage.getItem(cursorKey(storyId));
		if (!raw) return null;
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== "object" || parsed === null) return null;
		const rec = parsed as Partial<LocalCanonCursorState>;
		if (
			typeof rec.bookId !== "string" ||
			typeof rec.bookTitle !== "string" ||
			typeof rec.chapterOrdinal !== "number"
		) {
			return null;
		}
		return {
			storyId,
			bookId: rec.bookId,
			bookTitle: rec.bookTitle,
			chapterId: typeof rec.chapterId === "string" ? rec.chapterId : "",
			chapterOrdinal: rec.chapterOrdinal,
			chapterTitle:
				typeof rec.chapterTitle === "string"
					? rec.chapterTitle
					: `第 ${rec.chapterOrdinal} 章`,
			totalChapters:
				typeof rec.totalChapters === "number" ? rec.totalChapters : 1,
			startChapterOrdinal:
				typeof rec.startChapterOrdinal === "number"
					? rec.startChapterOrdinal
					: rec.chapterOrdinal,
			paragraphStart:
				typeof rec.paragraphStart === "number" ? rec.paragraphStart : 1,
			paragraphEnd: typeof rec.paragraphEnd === "number" ? rec.paragraphEnd : 1,
			totalParagraphs:
				typeof rec.totalParagraphs === "number" ? rec.totalParagraphs : 1,
			allowFullBookSpoilers: rec.allowFullBookSpoilers === true,
			manualJumpCount:
				typeof rec.manualJumpCount === "number" ? rec.manualJumpCount : 0,
		};
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "canon.cursor.read",
			fallback: "无本地阅读位置",
			error,
		});
		return null;
	}
}

export function saveLocalCanonCursor(
	storyId: string,
	state: LocalCanonCursorState,
	storage: StorageLike = defaultStorage(),
): LocalCanonCursorState {
	if (storyId && storage) {
		try {
			storage.setItem(cursorKey(storyId), JSON.stringify(state));
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "canon.cursor.write",
				fallback: "仅保留内存阅读位置",
				error,
			});
		}
	}
	return state;
}

export function hasLocalCanonCursor(
	storyId: string,
	storage: StorageLike = defaultStorage(),
): boolean {
	return loadLocalCanonCursor(storyId, storage) !== null;
}

export function computeButterflyDeviation(input: {
	readonly startChapterOrdinal: number;
	readonly currentChapterOrdinal: number;
	readonly pendingAdvance?: number;
	readonly editedEventCount?: number;
	readonly manualJumpCount?: number;
}): ButterflyDeviationInfo {
	const chapterDrift = Math.abs(
		input.currentChapterOrdinal - input.startChapterOrdinal,
	);
	const editScore = Math.max(0, input.editedEventCount ?? 0) * 18;
	const advanceScore = (input.pendingAdvance ?? 0) > 0 ? 20 : 0;
	const jumpScore = Math.max(0, input.manualJumpCount ?? 0) * 8;
	const raw = chapterDrift * 12 + editScore + advanceScore + jumpScore;
	const percent = Math.min(100, Math.max(0, Math.round(raw)));

	if (percent === 0) {
		return {
			percent,
			level: "aligned",
			label: "贴合原著",
			tone: "ok",
		};
	}
	if (percent < 35) {
		return {
			percent,
			level: "ripple",
			label: "轻度涟漪",
			tone: "ok",
		};
	}
	if (percent < 70) {
		return {
			percent,
			level: "diverged",
			label: "支线偏离",
			tone: "warn",
		};
	}
	return {
		percent,
		level: "storm",
		label: "蝴蝶风暴",
		tone: "danger",
	};
}

export function buildChapterCutInOpeningText(input: {
	readonly book: CanonBookView;
	readonly chapter: CanonChapterRecord;
	readonly paragraphStart: number;
	readonly paragraphEnd: number;
	readonly playerName: string;
}): string {
	const startIdx = Math.max(1, input.paragraphStart) - 1;
	const endIdx = Math.min(input.chapter.paragraphs.length, input.paragraphEnd);
	const excerpt = input.chapter.paragraphs.slice(startIdx, endIdx).join("\n\n");
	const volumePrefix = input.chapter.volumeTitle
		? `${input.chapter.volumeTitle} · `
		: "";
	const paraLabel =
		input.paragraphStart === input.paragraphEnd
			? `第 ${input.paragraphStart} 段`
			: `第 ${input.paragraphStart}–${input.paragraphEnd} 段`;
	const lines = [
		`【原著切入】《${input.book.title}》 · ${volumePrefix}第 ${input.chapter.ordinal} 章「${input.chapter.title}」（${paraLabel}）`,
		excerpt,
		`故事从这里切入。你扮演${input.playerName.trim() || "旅人"}。`,
	].filter((line) => line.trim().length > 0);
	return lines.join("\n\n");
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
	const chunkSize = 0x8000;
	const parts: string[] = [];
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const slice = bytes.subarray(i, i + chunkSize);
		parts.push(String.fromCharCode(...slice));
	}
	return btoa(parts.join(""));
}
