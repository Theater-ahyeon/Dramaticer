import type {
	BackupMode,
	BackupStatusView,
	RestoreResult,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { downloadBinaryFile } from "./story-export";
import { errorText } from "./ui";

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupSection() {
	const [status, setStatus] = useState<BackupStatusView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [selectedFile, setSelectedFile] = useState<File | null>(null);
	const [confirming, setConfirming] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);

	const refresh = useCallback(async () => {
		try {
			const next = await api.getBackupStatus();
			setStatus(next);
			setError(null);
		} catch (err) {
			setError(errorText(err));
		}
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	const handleExport = async (mode: BackupMode) => {
		setBusy(true);
		setError(null);
		setMessage(null);
		try {
			const downloaded = await api.downloadBackup(mode);
			const fallbackName =
				mode === "full"
					? "dramaticer-backup-full.zip"
					: "dramaticer-backup.sqlite";
			downloadBinaryFile(
				downloaded.filename ?? fallbackName,
				downloaded.bytes,
				mode === "full" ? "application/zip" : "application/octet-stream",
			);
			setMessage(
				mode === "full"
					? "已开始下载完整备份（含数据库与插图）"
					: "已开始下载轻量备份（仅数据库）",
			);
			await refresh();
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const handleRestore = async () => {
		if (selectedFile === null) return;
		setBusy(true);
		setError(null);
		setMessage(null);
		try {
			const bytes = new Uint8Array(await selectedFile.arrayBuffer());
			const res: RestoreResult = await api.restoreBackup(bytes);
			try {
				localStorage.removeItem("dramaticer.lastStory");
			} catch {
				// 隐私模式下忽略
			}
			setSelectedFile(null);
			setConfirming(false);
			setMessage(
				`恢复完成（${res.kind === "full" ? "完整备份" : "轻量备份"}）：共 ${res.restoredStoriesCount} 个故事，${res.restoredMediaFiles} 个媒体文件，结构版本 v${res.schemaVersion}。`,
			);
			await refresh();
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const hasActive =
		status !== null &&
		(status.activeTurnCount > 0 || status.activeAssistantCount > 0);

	return (
		<div className="card-block" data-testid="backup-restore-section">
			<h2>备份与恢复</h2>
			<p className="muted">
				轻量备份导出在线快照（SQLite），完整备份额外打包所有插图与媒体文件；恢复前请确认没有正在进行的回合。
			</p>
			{status !== null ? (
				<div className="backup-meta">
					<div className="backup-stat">
						<small>数据库</small>
						<strong>
							{status.fileBacked ? formatBytes(status.dbSizeBytes) : "内存模式"}
						</strong>
					</div>
					<div className="backup-stat">
						<small>结构版本</small>
						<strong>v{status.schemaVersion}</strong>
					</div>
					<div className="backup-stat">
						<small>媒体缓存</small>
						<strong>
							{status.mediaFileCount} 项（{formatBytes(status.mediaSizeBytes)}）
						</strong>
					</div>
					<div className="backup-stat">
						<small>进行中任务</small>
						<strong>
							{status.activeTurnCount + status.activeAssistantCount}
						</strong>
					</div>
				</div>
			) : null}

			{hasActive ? (
				<p className="v4err">
					当前有正在执行的回合或助手任务，恢复备份将被拒绝，请稍候再试。
				</p>
			) : null}

			<div className="backup-acts">
				<button
					type="button"
					className="btn sm"
					disabled={busy || (status !== null && !status.fileBacked)}
					onClick={() => void handleExport("light")}
				>
					导出轻量备份（.sqlite）
				</button>
				<button
					type="button"
					className="btn sm"
					disabled={busy || (status !== null && !status.fileBacked)}
					onClick={() => void handleExport("full")}
				>
					导出完整备份（.zip）
				</button>
				<button
					type="button"
					className="btn ghost sm"
					disabled={busy}
					onClick={() => fileInput.current?.click()}
				>
					{selectedFile === null
						? "选择备份文件恢复"
						: `已选：${selectedFile.name}`}
				</button>
				<input
					ref={fileInput}
					type="file"
					accept=".sqlite,.db,.zip,application/zip,application/octet-stream"
					hidden
					aria-label="备份文件"
					onChange={(event) => {
						const file = event.target.files?.[0] ?? null;
						event.target.value = "";
						setSelectedFile(file);
						setConfirming(file !== null);
						setError(null);
						setMessage(null);
					}}
				/>
			</div>

			{confirming && selectedFile !== null ? (
				<div className="backup-acts" style={{ marginTop: 10 }}>
					<span className="muted">
						即将用「{selectedFile.name}
						」覆盖当前存档（自动保留恢复前保护副本）：
					</span>
					<button
						type="button"
						className="btn gold sm"
						disabled={busy || hasActive}
						onClick={() => void handleRestore()}
					>
						{busy ? "正在恢复…" : "确认覆盖恢复"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() => {
							setSelectedFile(null);
							setConfirming(false);
						}}
					>
						取消
					</button>
				</div>
			) : null}

			{message !== null ? (
				<p className="sp-card-now" style={{ marginTop: 8 }}>
					{message}
				</p>
			) : null}
			{error !== null ? (
				<p className="v4err" style={{ marginTop: 8 }}>
					{error}
				</p>
			) : null}
		</div>
	);
}
