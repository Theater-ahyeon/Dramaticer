import type {
	CanonChapterView,
	CanonDirectionView,
	StoryCanonBindingView,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useToast } from "../../lib/toast";
import {
	type LocalCanonCursorState,
	computeButterflyDeviation,
	loadLocalCanonCursor,
	saveLocalCanonCursor,
} from "./canon-cursor-state";

export function useCanonCursor(input: {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly canonInfo: CanonDirectionView | null;
	readonly active: boolean;
	readonly onCanonUpdated?: () => void;
}) {
	const { storyId, headNodeId, canonInfo, active, onCanonUpdated } = input;
	const toast = useToast();
	const [binding, setBinding] = useState<StoryCanonBindingView | null>(null);
	const [editedCount, setEditedCount] = useState(0);
	const [chapters, setChapters] = useState<readonly CanonChapterView[]>([]);
	const [localCursor, setLocalCursor] = useState<LocalCanonCursorState | null>(
		() => loadLocalCanonCursor(storyId),
	);
	const [manualJumps, setManualJumps] = useState(0);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setLocalCursor(loadLocalCanonCursor(storyId));
	}, [storyId]);

	const bookId =
		canonInfo?.bookId ?? binding?.bookId ?? localCursor?.bookId ?? "";

	useEffect(() => {
		if (!active || !storyId || !canonInfo) {
			setBinding(null);
			setEditedCount(0);
			return;
		}
		let cancelled = false;
		void Promise.allSettled([
			api.getStoryCanon(storyId),
			api.getStoryCanonPage(storyId),
		]).then(([canonRes, pageRes]) => {
			if (cancelled) return;
			if (canonRes.status === "fulfilled") setBinding(canonRes.value.bound);
			if (pageRes.status === "fulfilled" && pageRes.value.bound) {
				setEditedCount(
					pageRes.value.bound.events.filter((ev) => ev.editedFields.length > 0)
						.length,
				);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [active, storyId, canonInfo]);

	useEffect(() => {
		if (!active || !bookId) {
			setChapters([]);
			return;
		}
		let cancelled = false;
		api
			.getCanonBook(bookId)
			.then((detail) => {
				if (!cancelled) setChapters(detail.chapters);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [active, bookId]);

	const currentChapterOrdinal =
		binding?.cursor?.chapterOrdinal ??
		canonInfo?.chapterOrdinal ??
		localCursor?.chapterOrdinal ??
		1;
	const startChapterOrdinal =
		binding?.startChapterOrdinal ?? localCursor?.startChapterOrdinal ?? 1;
	const totalChapters =
		chapters.length > 0
			? chapters.length
			: (localCursor?.totalChapters ?? currentChapterOrdinal);
	const allowFullBookSpoilers =
		binding?.allowFullBookSpoilers ??
		canonInfo?.allowFullBookSpoilers ??
		localCursor?.allowFullBookSpoilers ??
		false;
	const bookTitle =
		binding?.bookTitle ??
		canonInfo?.bookTitle ??
		localCursor?.bookTitle ??
		"原著";

	const chapterOptions = useMemo(() => {
		if (chapters.length > 0) {
			return chapters.map((ch) => ({
				ordinal: ch.ordinal,
				label: `第 ${ch.ordinal} 章 · ${ch.title}`,
			}));
		}
		if (binding && binding.timeline.length > 0) {
			const seen = new Set<number>();
			const out: { readonly ordinal: number; readonly label: string }[] = [];
			for (const entry of binding.timeline) {
				if (seen.has(entry.chapterOrdinal)) continue;
				seen.add(entry.chapterOrdinal);
				out.push({
					ordinal: entry.chapterOrdinal,
					label: `第 ${entry.chapterOrdinal} 章 · ${entry.title}`,
				});
			}
			return out;
		}
		return [
			{
				ordinal: currentChapterOrdinal,
				label: `第 ${currentChapterOrdinal} 章`,
			},
		];
	}, [chapters, binding, currentChapterOrdinal]);

	const deviation = useMemo(
		() =>
			computeButterflyDeviation({
				startChapterOrdinal,
				currentChapterOrdinal,
				pendingAdvance:
					binding?.pendingAdvance ?? canonInfo?.pendingAdvance ?? 0,
				editedEventCount: editedCount,
				manualJumpCount: manualJumps + (localCursor?.manualJumpCount ?? 0),
			}),
		[
			startChapterOrdinal,
			currentChapterOrdinal,
			canonInfo?.pendingAdvance,
			binding?.pendingAdvance,
			editedCount,
			manualJumps,
			localCursor?.manualJumpCount,
		],
	);

	const moveToChapter = async (targetOrdinal: number, isJump: boolean) => {
		if (!storyId || busy || targetOrdinal < 1) return;
		setBusy(true);
		try {
			if (canonInfo !== null) {
				const storyCanon = binding ?? (await api.getStoryCanon(storyId)).bound;
				if (storyCanon) {
					const targetEvent =
						storyCanon.timeline.find(
							(ev) => ev.chapterOrdinal === targetOrdinal,
						) ??
						(targetOrdinal > currentChapterOrdinal
							? storyCanon.timeline.find(
									(ev) => ev.chapterOrdinal >= targetOrdinal,
								)
							: [...storyCanon.timeline]
									.reverse()
									.find((ev) => ev.chapterOrdinal <= targetOrdinal));
					if (targetEvent) {
						const res = await api.startCanonFromHere(storyId, {
							eventId: targetEvent.id,
							...(headNodeId ? { nodeId: headNodeId } : {}),
						});
						setBinding(res.canon.bound);
						if (isJump) setManualJumps((n) => n + 1);
						onCanonUpdated?.();
						toast(`原著游标已移至第 ${targetEvent.chapterOrdinal} 章`);
						return;
					}
				}
			}
			if (localCursor) {
				const bookChapters =
					chapters.length > 0
						? chapters
						: (await api.getCanonBook(localCursor.bookId)).chapters;
				if (chapters.length === 0) setChapters(bookChapters);
				const targetChapter =
					bookChapters.find((c) => c.ordinal === targetOrdinal) ??
					bookChapters[targetOrdinal - 1];
				if (!targetChapter) {
					toast(`未找到第 ${targetOrdinal} 章`);
					return;
				}
				const record = await api.getCanonChapter(
					localCursor.bookId,
					targetChapter.id,
				);
				const nextCursor = saveLocalCanonCursor(storyId, {
					...localCursor,
					chapterId: record.id,
					chapterOrdinal: record.ordinal,
					chapterTitle: record.title,
					totalChapters: bookChapters.length,
					paragraphStart: 1,
					paragraphEnd: Math.min(5, Math.max(1, record.paragraphs.length)),
					totalParagraphs: record.paragraphs.length,
					manualJumpCount: localCursor.manualJumpCount + (isJump ? 1 : 0),
				});
				setLocalCursor(nextCursor);
				onCanonUpdated?.();
				toast(`原著游标已切换至第 ${record.ordinal} 章「${record.title}」`);
			}
		} catch (err) {
			toast(err instanceof Error ? err.message : "切换原著游标失败");
		} finally {
			setBusy(false);
		}
	};

	const toggleAntiSpoiler = async () => {
		if (!storyId || busy) return;
		const nextAllowSpoilers = !allowFullBookSpoilers;
		setBusy(true);
		try {
			if (canonInfo !== null) {
				const res = await api.updateStoryCanonSettings(storyId, {
					allowFullBookSpoilers: nextAllowSpoilers,
				});
				setBinding(res.bound);
				onCanonUpdated?.();
			} else if (localCursor) {
				setLocalCursor(
					saveLocalCanonCursor(storyId, {
						...localCursor,
						allowFullBookSpoilers: nextAllowSpoilers,
					}),
				);
			}
			toast(
				nextAllowSpoilers ? "已关闭防剧透（允许全书视野）" : "已开启防剧透",
			);
		} catch (err) {
			toast(err instanceof Error ? err.message : "切换防剧透失败");
		} finally {
			setBusy(false);
		}
	};

	const paraText =
		localCursor && localCursor.chapterOrdinal === currentChapterOrdinal
			? ` · 第 ${localCursor.paragraphStart}–${localCursor.paragraphEnd} 段`
			: "";
	const subtitle =
		binding?.currentEvent?.title ??
		canonInfo?.title ??
		localCursor?.chapterTitle ??
		"";

	return {
		bookTitle,
		currentChapterOrdinal,
		totalChapters,
		paraText,
		subtitle,
		antiSpoilerOn: !allowFullBookSpoilers,
		chapterOptions,
		deviation,
		busy,
		moveToChapter,
		toggleAntiSpoiler,
	};
}
