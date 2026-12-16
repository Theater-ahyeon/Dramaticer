import type {
	ImportCanonBookResult,
	StArchiveImportResponse,
} from "@dramaticer/protocol";
import {
	type ChangeEvent,
	type DragEvent,
	useId,
	useRef,
	useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { ApiError, api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { useToast } from "../lib/toast";
import { chatImportSummary, withImportNotices } from "./chat-import-summary";
import { NEXT_TESTIDS } from "./testids";

export interface NextShelfImportDropzoneProps {
	readonly canonEnabled?: boolean;
	readonly activeStoryId?: string | null;
	readonly onOpenStory: (storyId: string) => void;
	readonly onImported: () => void;
	readonly onCanonImported: (result: ImportCanonBookResult) => void;
	readonly onCanonEnabled?: () => void;
}

interface PendingArchiveState {
	readonly fileName: string;
	readonly bytes: Uint8Array;
	readonly contentType: string;
	readonly preview: StArchiveImportResponse;
}

interface PendingCanonState {
	readonly fileName: string;
	readonly dataBase64: string;
}

function bytesToBase64(bytes: Uint8Array): string {
	const chunkSize = 0x8000;
	const parts: string[] = [];
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const slice = bytes.subarray(i, i + chunkSize);
		parts.push(String.fromCharCode(...slice));
	}
	return btoa(parts.join(""));
}

async function readFileBytes(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		return new Uint8Array(await file.arrayBuffer());
	}
	return new Uint8Array(await new Response(file).arrayBuffer());
}

export function NextShelfImportDropzone({
	canonEnabled = true,
	activeStoryId = null,
	onOpenStory,
	onImported,
	onCanonImported,
	onCanonEnabled,
}: NextShelfImportDropzoneProps) {
	const toast = useToast();
	const navigate = useNavigate();
	const inputId = useId();
	const inputRef = useRef<HTMLInputElement | null>(null);
	const [dragging, setDragging] = useState(false);
	const [busyLabel, setBusyLabel] = useState<string | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [pendingArchive, setPendingArchive] =
		useState<PendingArchiveState | null>(null);
	const [completedArchive, setCompletedArchive] =
		useState<StArchiveImportResponse | null>(null);
	const [pendingCanon, setPendingCanon] = useState<PendingCanonState | null>(
		null,
	);

	const importCanonPayload = async (fileName: string, dataBase64: string) => {
		const result = await api.importCanonBook({
			filename: fileName,
			dataBase64,
		});
		setPendingCanon(null);
		toast(
			`已导入原著《${result.book.title}》（共 ${result.chapters.length} 章）`,
		);
		onCanonImported(result);
	};

	const processFile = async (file: File) => {
		const lower = file.name.trim().toLowerCase();
		setError(null);
		setCompletedArchive(null);
		setPendingCanon(null);
		setBusyLabel(`正在读取「${file.name}」…`);

		try {
			const bytes = await readFileBytes(file);
			if (bytes.byteLength === 0) {
				throw new Error(`文件「${file.name}」为空`);
			}

			if (lower.endsWith(".dramaticer.zip")) {
				setBusyLabel(`正在导入故事包「${file.name}」…`);
				const res = await api.importStoryPack(bytes);
				onImported();
				toast(`已导入故事包「${res.story.title}」（${res.counts.nodes} 楼）`);
				onOpenStory(res.story.id);
				return;
			}

			if (lower.endsWith(".png")) {
				setBusyLabel(`正在导入角色卡「${file.name}」…`);
				const res = await api.createStoryFromCard({
					card: { format: "png", data: bytesToBase64(bytes) },
				});
				onImported();
				toast(`已导入角色卡「${res.story.title}」`);
				onOpenStory(res.story.id);
				return;
			}

			if (lower.endsWith(".charx")) {
				setBusyLabel(`正在导入 CharX 角色卡「${file.name}」…`);
				const res = await api.createStoryFromCard({
					card: { format: "charx", data: bytesToBase64(bytes) },
				});
				onImported();
				toast(`已导入角色卡「${res.story.title}」`);
				onOpenStory(res.story.id);
				return;
			}

			if (lower.endsWith(".json")) {
				setBusyLabel(`正在导入 JSON 角色卡「${file.name}」…`);
				const text = new TextDecoder("utf-8").decode(bytes);
				const res = await api.createStoryFromCard({
					card: { format: "json", data: text },
				});
				onImported();
				toast(`已导入角色卡「${res.story.title}」`);
				onOpenStory(res.story.id);
				return;
			}

			if (lower.endsWith(".jsonl")) {
				setBusyLabel(`正在导入对话记录「${file.name}」…`);
				const text = new TextDecoder("utf-8").decode(bytes);
				const res = await api.importChat({ content: text });
				onImported();
				toast(chatImportSummary(res));
				onOpenStory(res.story.id);
				return;
			}

			if (
				lower.endsWith(".zip") ||
				lower.endsWith(".tar.gz") ||
				lower.endsWith(".tgz")
			) {
				const contentType =
					lower.endsWith(".tar.gz") || lower.endsWith(".tgz")
						? "application/gzip"
						: "application/zip";
				setBusyLabel(`正在体检备份归档「${file.name}」…`);
				const preview = await api.importStArchive(bytes, {
					dryRun: true,
					contentType,
				});
				setPendingArchive({
					fileName: file.name,
					bytes,
					contentType,
					preview,
				});
				return;
			}

			if (lower.endsWith(".epub") || lower.endsWith(".txt")) {
				const dataBase64 = bytesToBase64(bytes);
				if (!canonEnabled) {
					setPendingCanon({ fileName: file.name, dataBase64 });
					return;
				}
				setBusyLabel(`正在导入原著小说「${file.name}」…`);
				try {
					await importCanonPayload(file.name, dataBase64);
				} catch (err) {
					if (
						err instanceof ApiError &&
						(err.status === 403 || err.status === 404 || err.status === 503)
					) {
						setPendingCanon({ fileName: file.name, dataBase64 });
						return;
					}
					throw err;
				}
				return;
			}

			throw new Error(
				`暂不支持的文件格式「${file.name}」，请导入角色卡（.png/.json/.charx）、对话（.jsonl）、故事包（.dramaticer.zip）、完整备份（.zip/.tar.gz）或原著（.epub/.txt）。`,
			);
		} catch (err) {
			setError(err);
		} finally {
			setBusyLabel(null);
		}
	};

	const handleConfirmArchive = async () => {
		if (!pendingArchive || busyLabel !== null) return;
		setError(null);
		setBusyLabel(`正在导入归档「${pendingArchive.fileName}」…`);
		try {
			const res = await api.importStArchive(pendingArchive.bytes, {
				dryRun: false,
				importBatchId: pendingArchive.preview.importBatchId,
				contentType: pendingArchive.contentType,
			});
			setPendingArchive(null);
			setCompletedArchive(res);
			onImported();
			const storyCount = res.imported?.storyIds.length ?? 0;
			const profileCount = res.imported?.characterProfileIds.length ?? 0;
			toast(
				withImportNotices(
					`已导入归档：${storyCount} 个故事、${profileCount} 份角色档案`,
					res.manifest.warnings,
				),
			);
		} catch (err) {
			setError(err);
		} finally {
			setBusyLabel(null);
		}
	};

	const handleEnableAndImportCanon = async () => {
		if (!pendingCanon || busyLabel !== null) return;
		setError(null);
		setBusyLabel(`正在启用原著能力并导入「${pendingCanon.fileName}」…`);
		try {
			await api.updateGlobalPlugins({ switches: { "native.canon": true } });
			if (activeStoryId) {
				await api.updateStoryPlugins(activeStoryId, {
					switches: { "native.canon": true },
				});
			}
			onCanonEnabled?.();
			await importCanonPayload(pendingCanon.fileName, pendingCanon.dataBase64);
		} catch (err) {
			setError(err);
		} finally {
			setBusyLabel(null);
		}
	};

	const handleDrop = (event: DragEvent<HTMLElement>) => {
		event.preventDefault();
		event.stopPropagation();
		setDragging(false);
		const file = event.dataTransfer?.files?.[0];
		if (file) {
			void processFile(file);
		}
	};

	const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (file) {
			void processFile(file);
		}
	};

	const previewManifest = pendingArchive?.preview.manifest;
	const importedSummary = completedArchive?.imported;

	return (
		<section
			className="next-shelf-dropzone"
			data-dragging={dragging ? "true" : undefined}
			data-testid={NEXT_TESTIDS.shelfDropzone}
			aria-label="拖拽或选择文件导入"
			onDragEnter={(event) => {
				event.preventDefault();
				event.stopPropagation();
				setDragging(true);
			}}
			onDragOver={(event) => {
				event.preventDefault();
				event.stopPropagation();
				if (!dragging) setDragging(true);
			}}
			onDragLeave={(event) => {
				event.preventDefault();
				event.stopPropagation();
				if (event.currentTarget === event.target) {
					setDragging(false);
				}
			}}
			onDrop={handleDrop}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-stack" style={{ gap: "2px" }}>
					<strong>拖拽或选择文件直接入架</strong>
					<span className="next-muted">
						支持角色卡（.png / .json /
						.charx）、对话记录（.jsonl）、故事包（.dramaticer.zip）、完整备份（.zip
						/ .tar.gz）与原著（.epub / .txt）
					</span>
				</div>
				<div className="next-row">
					<input
						id={inputId}
						ref={inputRef}
						type="file"
						hidden
						accept=".png,.json,.charx,.jsonl,.zip,.tar.gz,.tgz,.epub,.txt"
						data-testid={NEXT_TESTIDS.shelfImportInput}
						onChange={handleInputChange}
					/>
					<button
						type="button"
						className="next-btn"
						disabled={busyLabel !== null}
						data-testid={NEXT_TESTIDS.shelfImportPickerBtn}
						onClick={() => inputRef.current?.click()}
					>
						选择文件导入
					</button>
				</div>
			</div>

			{busyLabel ? (
				<p
					className="next-muted"
					style={{ margin: 0 }}
					data-testid={NEXT_TESTIDS.shelfImportStatus}
				>
					{busyLabel}
				</p>
			) : null}

			<ErrorNotice error={error} />

			{pendingArchive && previewManifest ? (
				<div
					className="next-archive-preview"
					data-testid={NEXT_TESTIDS.shelfArchivePreview}
				>
					<div className="next-row" style={{ justifyContent: "space-between" }}>
						<strong>备份归档预检 · {pendingArchive.fileName}</strong>
						<span className="next-badge">预检未落库</span>
					</div>
					<div className="next-muted">
						角色卡 {previewManifest.counts.characterCards} 张 · 对话{" "}
						{previewManifest.counts.chats} 段（已匹配{" "}
						{previewManifest.counts.matchedChats} / 未匹配{" "}
						{previewManifest.counts.unmatchedChats}）· 设定库{" "}
						{previewManifest.counts.worldbooks} 份 · 写作预设{" "}
						{previewManifest.counts.presets} 份 · 人设{" "}
						{previewManifest.counts.personas} 份 · 文本规则{" "}
						{previewManifest.counts.regexScripts} 条
					</div>
					<div className="next-muted">
						静态抢救预览：台账记忆 {previewManifest.tierBPreview.acuChats} 局 ·
						思考楼层 {previewManifest.tierBPreview.reasoningFloors} 层 ·
						扩展变量 {previewManifest.tierBPreview.lwbChats} 局 · 剧情脉络{" "}
						{previewManifest.tierBPreview.qrfPlotChats} 局 · 媒体记录{" "}
						{previewManifest.tierBPreview.chatu8Chats} 局
					</div>
					{Array.from(
						new Set(previewManifest.warnings.map((w) => w.message)),
					).map((message) => (
						<div className="next-muted" key={message}>
							{message}
						</div>
					))}
					{previewManifest.riskSummary.highRiskScripts.length > 0 ||
					previewManifest.riskSummary.redosRegexScripts.length > 0 ||
					previewManifest.skippedOrDowngraded.length > 0 ? (
						<div className="next-muted">
							安全提示：高风险脚本{" "}
							{previewManifest.riskSummary.highRiskScripts.length}{" "}
							处、已降级禁用规则{" "}
							{previewManifest.riskSummary.redosRegexScripts.length}{" "}
							条、跳过条目 {previewManifest.skippedOrDowngraded.length}{" "}
							项（外链域名 {previewManifest.riskSummary.externalDomains.length}{" "}
							个）。
						</div>
					) : null}
					<div className="next-row">
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busyLabel !== null}
							data-testid={NEXT_TESTIDS.shelfArchiveConfirmBtn}
							onClick={() => void handleConfirmArchive()}
						>
							确认导入归档
						</button>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={busyLabel !== null}
							data-testid={NEXT_TESTIDS.shelfArchiveCancelBtn}
							onClick={() => setPendingArchive(null)}
						>
							取消
						</button>
					</div>
				</div>
			) : null}

			{importedSummary ? (
				<div
					className="next-archive-preview"
					data-testid={NEXT_TESTIDS.shelfImportStatus}
				>
					<strong>归档导入完成</strong>
					<span className="next-muted">
						已入库 {importedSummary.storyIds.length} 个故事、
						{importedSummary.characterProfileIds.length} 份角色档案、
						{importedSummary.loreLibraryIds.length} 份设定库；抢救台账{" "}
						{importedSummary.rescuedAcuStories} 局、思考记录{" "}
						{importedSummary.preservedReasoningFloors} 层、剧情脉络{" "}
						{importedSummary.rescuedOutlineStories} 局。
					</span>
					{importedSummary.storyIds[0] ? (
						<div className="next-row">
							<button
								type="button"
								className="next-btn next-btn-primary"
								onClick={() =>
									onOpenStory(importedSummary.storyIds[0] as string)
								}
							>
								进入首个导入故事
							</button>
						</div>
					) : null}
				</div>
			) : null}

			{pendingCanon ? (
				<div
					className="next-archive-preview"
					data-testid={NEXT_TESTIDS.shelfCanonPrompt}
				>
					<strong>原著能力未启用 · {pendingCanon.fileName}</strong>
					<span className="next-muted">
						导入 .epub / .txt
						原著小说需先启用「原著」模块，启用后即可自动分章入库。
					</span>
					<div className="next-row">
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busyLabel !== null}
							onClick={() => void handleEnableAndImportCanon()}
						>
							启用原著能力并导入
						</button>
						<button
							type="button"
							className="next-btn"
							onClick={() => navigate("/settings")}
						>
							前往设置
						</button>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							onClick={() => setPendingCanon(null)}
						>
							取消
						</button>
					</div>
				</div>
			) : null}
		</section>
	);
}
