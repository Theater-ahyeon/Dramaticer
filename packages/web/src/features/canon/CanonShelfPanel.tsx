import type {
	CanonBookDetailView,
	CanonBookView,
	CanonChapterRecord,
	CanonChapterView,
	CanonCompiledView,
} from "@dramaticer/protocol";
import {
	type ChangeEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../../api";
import { ErrorNotice } from "../../components/ErrorNotice";
import { NEXT_TESTIDS } from "../../lib/testids";
import { useToast } from "../../lib/toast";
import { CanonChapterPreview } from "./CanonChapterPreview";
import { encodeBytesToBase64 } from "./canon-cursor-state";
import "./canon.css";

export interface CanonShelfPanelProps {
	readonly refreshKey?: number;
	readonly initialSelectedBookId?: string | null;
	readonly onOpenStory: (storyId: string) => void;
}

const BOOK_STATUS_LABELS: Readonly<Record<CanonBookView["status"], string>> = {
	ready: "已分章",
	extracting: "抽取中",
	extracted: "已抽取",
	failed: "抽取失败",
};

async function readFileBytes(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		return new Uint8Array(await file.arrayBuffer());
	}
	return new Uint8Array(await new Response(file).arrayBuffer());
}

/**
 * 原著库面板（Wave 3 懒加载分包，D2 零 shell 导入）：
 * - 支持 .epub / .txt 原著导入、分卷分章与段落窗口预览；
 * - 支持「从此处切入开始故事」。
 */
export function CanonShelfPanel({
	refreshKey = 0,
	initialSelectedBookId = null,
	onOpenStory,
}: CanonShelfPanelProps) {
	const toast = useToast();
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const [books, setBooks] = useState<readonly CanonBookView[]>([]);
	const [loadingBooks, setLoadingBooks] = useState(true);
	const [importing, setImporting] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const [selectedBookId, setSelectedBookId] = useState<string | null>(
		initialSelectedBookId,
	);
	const [chapters, setChapters] = useState<readonly CanonChapterView[]>([]);
	const [compiled, setCompiled] = useState<CanonCompiledView | null>(null);
	const [selectedChapterId, setSelectedChapterId] = useState<string | null>(
		null,
	);
	const [chapterDetail, setChapterDetail] = useState<CanonChapterRecord | null>(
		null,
	);
	const [loadingChapters, setLoadingChapters] = useState(false);
	const [loadingChapterDetail, setLoadingChapterDetail] = useState(false);

	const loadBooks = useCallback(async () => {
		setLoadingBooks(true);
		setError(null);
		try {
			const list = await api.listCanonBooks();
			setBooks(list);
			setSelectedBookId((prev) => {
				if (prev && list.some((b) => b.id === prev)) return prev;
				if (
					initialSelectedBookId &&
					list.some((b) => b.id === initialSelectedBookId)
				) {
					return initialSelectedBookId;
				}
				return list[0]?.id ?? null;
			});
		} catch (err) {
			setError(err);
		} finally {
			setLoadingBooks(false);
		}
	}, [initialSelectedBookId]);

	useEffect(() => {
		if (refreshKey >= 0) void loadBooks();
	}, [loadBooks, refreshKey]);

	useEffect(() => {
		if (initialSelectedBookId) setSelectedBookId(initialSelectedBookId);
	}, [initialSelectedBookId]);

	useEffect(() => {
		if (!selectedBookId) {
			setChapters([]);
			setCompiled(null);
			setSelectedChapterId(null);
			setChapterDetail(null);
			return;
		}
		let cancelled = false;
		setLoadingChapters(true);
		setError(null);
		api
			.getCanonBook(selectedBookId)
			.then(async (detail) => {
				if (cancelled) return;
				setChapters(detail.chapters);
				setSelectedChapterId((prev) =>
					prev && detail.chapters.some((c) => c.id === prev)
						? prev
						: (detail.chapters[0]?.id ?? null),
				);
				if (detail.book.status === "extracted" || !detail.book.hasText) {
					const comp = await api
						.getCanonCompiled(selectedBookId)
						.catch(() => null);
					if (!cancelled) setCompiled(comp);
				} else {
					setCompiled(null);
				}
			})
			.catch((err) => {
				if (!cancelled) setError(err);
			})
			.finally(() => {
				if (!cancelled) setLoadingChapters(false);
			});
		return () => {
			cancelled = true;
		};
	}, [selectedBookId]);

	useEffect(() => {
		if (!selectedBookId || !selectedChapterId) {
			setChapterDetail(null);
			return;
		}
		let cancelled = false;
		setLoadingChapterDetail(true);
		api
			.getCanonChapter(selectedBookId, selectedChapterId)
			.then((record) => {
				if (!cancelled) setChapterDetail(record);
			})
			.catch((err) => {
				if (!cancelled) setError(err);
			})
			.finally(() => {
				if (!cancelled) setLoadingChapterDetail(false);
			});
		return () => {
			cancelled = true;
		};
	}, [selectedBookId, selectedChapterId]);

	const selectedBook = useMemo(
		() => books.find((b) => b.id === selectedBookId) ?? null,
		[books, selectedBookId],
	);
	const selectedChapter = useMemo(
		() => chapters.find((c) => c.id === selectedChapterId) ?? null,
		[chapters, selectedChapterId],
	);

	const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		setImporting(true);
		setError(null);
		try {
			const bytes = await readFileBytes(file);
			if (bytes.byteLength === 0) throw new Error(`文件「${file.name}」为空`);
			const result = await api.importCanonBook({
				filename: file.name,
				dataBase64: encodeBytesToBase64(bytes),
			});
			setBooks((prev) => [
				result.book,
				...prev.filter((b) => b.id !== result.book.id),
			]);
			setSelectedBookId(result.book.id);
			setChapters(result.chapters);
			setSelectedChapterId(result.chapters[0]?.id ?? null);
			toast(
				`已导入原著《${result.book.title}》（共 ${result.chapters.length} 章）`,
			);
		} catch (err) {
			setError(err);
		} finally {
			setImporting(false);
		}
	};

	const handleDeleteBook = async (book: CanonBookView) => {
		setError(null);
		try {
			await api.deleteCanonBook(book.id);
			setBooks((prev) => prev.filter((item) => item.id !== book.id));
			if (selectedBookId === book.id) setSelectedBookId(null);
			toast(`已移除原著《${book.title}》`);
		} catch (err) {
			setError(err);
		}
	};

	const handleBookDetail = useCallback(
		(detail: CanonBookDetailView, chapterId: string) => {
			setBooks((prev) =>
				prev.map((book) => (book.id === detail.book.id ? detail.book : book)),
			);
			setChapters(detail.chapters);
			setSelectedChapterId((prev) => {
				if (detail.chapters.some((chapter) => chapter.id === chapterId)) {
					return chapterId;
				}
				if (prev && detail.chapters.some((chapter) => chapter.id === prev)) {
					return prev;
				}
				return detail.chapters[0]?.id ?? null;
			});
			api
				.getCanonChapter(detail.book.id, chapterId)
				.then((record) => setChapterDetail(record))
				.catch((err) => setError(err));
		},
		[],
	);

	const handleChapterUpdated = useCallback((updated: CanonChapterRecord) => {
		setChapters((prev) =>
			prev.map((chapter) =>
				chapter.id === updated.id
					? {
							...chapter,
							title: updated.title,
							kind: updated.kind,
							volumeTitle: updated.volumeTitle,
							paragraphCount: updated.paragraphCount,
							charCount: updated.charCount,
						}
					: chapter,
			),
		);
		setChapterDetail(updated);
	}, []);

	return (
		<section
			className="next-card canon-shelf-panel"
			aria-label="原著库管理与切入开局"
			data-testid={NEXT_TESTIDS.canonShelfPanel}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-stack" style={{ gap: "2px" }}>
					<strong>原著小说库（按需同人引擎）</strong>
					<span className="next-muted">
						导入 .epub / .txt 后按卷章预览原文段落，并从任意章节直接切入开始故事
					</span>
				</div>
				<div className="next-row">
					<input
						ref={fileInputRef}
						type="file"
						accept=".epub,.txt"
						hidden
						data-testid={NEXT_TESTIDS.canonImportInput}
						onChange={(event) => void handleImportFile(event)}
					/>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={importing}
						data-testid={NEXT_TESTIDS.canonImportBtn}
						onClick={() => fileInputRef.current?.click()}
					>
						{importing ? "正在解析入库…" : "导入 EPUB / TXT 原著"}
					</button>
				</div>
			</div>

			<ErrorNotice error={error} />

			{loadingBooks ? (
				<p className="next-muted">正在读取原著目录…</p>
			) : books.length === 0 ? (
				<p className="next-muted" data-testid={NEXT_TESTIDS.shelfCanonList}>
					原著库暂无已导入书籍，点击右上角导入 .epub 或 .txt 小说即可开始。
				</p>
			) : (
				<div className="canon-shelf-split">
					<div className="next-stack">
						<strong>已入库书籍（{books.length}）</strong>
						<div
							className="canon-list"
							data-testid={NEXT_TESTIDS.shelfCanonList}
						>
							{books.map((book) => (
								<div
									key={book.id}
									className="next-stack"
									style={{ gap: "4px" }}
								>
									<button
										type="button"
										className="canon-item-btn"
										data-selected={
											selectedBookId === book.id ? "true" : undefined
										}
										data-testid={`${NEXT_TESTIDS.canonBookItemPrefix}${book.id}`}
										onClick={() => setSelectedBookId(book.id)}
									>
										<strong>{book.title}</strong>
										<span className="next-muted">
											{book.chapterCount} 章 · {book.charCount} 字 ·{" "}
											{BOOK_STATUS_LABELS[book.status]}
										</span>
									</button>
									{selectedBookId === book.id ? (
										<button
											type="button"
											className="next-btn next-btn-ghost"
											data-testid={`${NEXT_TESTIDS.canonBookDeletePrefix}${book.id}`}
											onClick={() => void handleDeleteBook(book)}
										>
											移除这本原著
										</button>
									) : null}
								</div>
							))}
						</div>
					</div>

					<div className="next-stack">
						{selectedBook ? (
							<>
								<div
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<strong>分卷与分章目录 · 《{selectedBook.title}》</strong>
									<span className="next-badge">{chapters.length} 章</span>
								</div>
								{loadingChapters ? (
									<p className="next-muted">正在读取分章目录…</p>
								) : (
									<div
										className="canon-list"
										data-testid={NEXT_TESTIDS.canonChaptersList}
									>
										{chapters.map((chapter) => (
											<button
												key={chapter.id}
												type="button"
												className="canon-item-btn"
												data-selected={
													selectedChapterId === chapter.id ? "true" : undefined
												}
												data-testid={`${NEXT_TESTIDS.canonChapterItemPrefix}${chapter.ordinal}`}
												onClick={() => setSelectedChapterId(chapter.id)}
											>
												{chapter.volumeTitle ? (
													<span className="next-badge">
														{chapter.volumeTitle}
													</span>
												) : null}
												<span>
													第 {chapter.ordinal} 章 · {chapter.title}
												</span>
												<span className="next-muted">
													{chapter.paragraphCount} 段 · {chapter.charCount} 字
												</span>
											</button>
										))}
									</div>
								)}
								{selectedChapter ? (
									<CanonChapterPreview
										key={selectedChapter.id}
										book={selectedBook}
										chapter={selectedChapter}
										chapterDetail={chapterDetail}
										loadingDetail={loadingChapterDetail}
										totalChapters={chapters.length}
										compiled={compiled}
										onError={setError}
										onOpenStory={onOpenStory}
										onChapterUpdated={handleChapterUpdated}
										onBookDetail={handleBookDetail}
									/>
								) : null}
							</>
						) : null}
					</div>
				</div>
			)}
		</section>
	);
}
