import type {
	BackupMode,
	BackupStatusView,
	RestoreResult,
	RestoreSafetySnapshotResult,
	SafetySnapshotView,
	SafetySnapshotsListView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { formatBytes } from "./format-bytes";
import { exportBackupFile } from "./story-export";
import { errorText } from "./ui";

const SAFETY_REASON_LABELS: Readonly<Record<string, string>> = {
	replay: "记忆重放前",
	sandbox_clear: "清空沙箱存储前",
	archive: "归档故事前",
	batch_archive: "批量归档前",
	manual: "手动创建",
};

function formatSafetyReason(reason: string): string {
	return SAFETY_REASON_LABELS[reason] ?? reason;
}

function formatSafetyTime(iso: string): string {
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return iso;
	return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

export function BackupSection() {
	const [status, setStatus] = useState<BackupStatusView | null>(null);
	const [snapshots, setSnapshots] = useState<readonly SafetySnapshotView[]>([]);
	const [confirmRollbackName, setConfirmRollbackName] = useState<string | null>(
		null,
	);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [selectedFile, setSelectedFile] = useState<File | null>(null);
	const [confirming, setConfirming] = useState(false);
	const [confirmOverwrite, setConfirmOverwrite] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);

	const refresh = useCallback(async () => {
		setRefreshing(true);
		try {
			const next = await api.getBackupStatus();
			setStatus(next);
			setError(null);
			try {
				const list = await api.get<SafetySnapshotsListView>(
					"/api/backup/safety-snapshots",
				);
				setSnapshots(list.snapshots);
			} catch {
				// 安全点列表拉取失败不阻塞主备份面板展示
			}
		} catch (err) {
			setError(errorText(err));
		} finally {
			setRefreshing(false);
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
			await exportBackupFile(mode);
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
			setConfirmOverwrite(false);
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

	const handleRollbackSnapshot = async (snap: SafetySnapshotView) => {
		setBusy(true);
		setError(null);
		setMessage(null);
		try {
			const res = await api.call<RestoreSafetySnapshotResult>(
				"POST",
				`/api/backup/safety-snapshots/${encodeURIComponent(snap.name)}/restore`,
			);
			try {
				localStorage.removeItem("dramaticer.lastStory");
			} catch {
				// 隐私模式下忽略
			}
			setConfirmRollbackName(null);
			setMessage(
				`已回滚到安全点（${formatSafetyReason(snap.reason)}）：共 ${res.restoredStoriesCount} 个故事，结构版本 v${res.schemaVersion}。`,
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
			<div
				style={{
					display: "flex",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 8,
				}}
			>
				<h2 style={{ margin: 0 }}>备份与恢复</h2>
				<button
					type="button"
					className="btn ghost sm"
					disabled={busy || refreshing}
					onClick={() => void refresh()}
				>
					{refreshing ? "刷新中…" : "刷新状态"}
				</button>
			</div>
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
				<p className="v4err" role="alert">
					当前有正在执行的回合或助手任务，恢复备份将被拒绝，请等待完成后点击「刷新状态」再试。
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
						setConfirmOverwrite(false);
						setMessage(null);
						if (file !== null && file.size === 0) {
							setSelectedFile(null);
							setConfirming(false);
							setError("所选备份文件为空，请重新选择有效的备份文件。");
							return;
						}
						setSelectedFile(file);
						setConfirming(file !== null);
						setError(null);
					}}
				/>
			</div>

			{confirming && selectedFile !== null ? (
				<div
					style={{
						marginTop: 10,
						display: "grid",
						gap: 8,
						padding: "10px 12px",
						border: "1px solid var(--line-strong)",
						borderRadius: "var(--r-sm)",
					}}
				>
					<span className="muted">
						即将用「{selectedFile.name}」（{formatBytes(selectedFile.size)}
						）覆盖当前存档；系统会在覆盖前自动保留保护副本。
					</span>
					<label
						style={{
							display: "inline-flex",
							alignItems: "center",
							gap: 6,
							fontSize: 13,
						}}
					>
						<input
							type="checkbox"
							style={{ width: "auto" }}
							checked={confirmOverwrite}
							disabled={busy}
							onChange={(event) => setConfirmOverwrite(event.target.checked)}
						/>
						<span>我已确认覆盖当前全部数据</span>
					</label>
					<div className="backup-acts">
						<button
							type="button"
							className="btn gold sm"
							disabled={busy || hasActive || !confirmOverwrite}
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
								setConfirmOverwrite(false);
							}}
						>
							取消
						</button>
					</div>
				</div>
			) : null}

			<div
				style={{
					marginTop: 14,
					paddingTop: 12,
					borderTop: "1px solid var(--line-strong)",
				}}
				data-testid="safety-snapshots-panel"
			>
				<h3 style={{ margin: "0 0 4px", fontSize: 15 }}>自动安全点</h3>
				<p className="muted" style={{ margin: "0 0 10px" }}>
					执行记忆重放、清空沙箱存储或归档故事前会自动保存本地数据库备份，滚动保留最近
					3 份。
				</p>
				{snapshots.length === 0 ? (
					<p className="muted" style={{ margin: 0 }}>
						暂无自动安全点
					</p>
				) : (
					<div style={{ display: "grid", gap: 8 }}>
						{snapshots.map((snap) => {
							const confirmingThis = confirmRollbackName === snap.name;
							return (
								<div
									key={snap.name}
									style={{
										display: "grid",
										gap: 6,
										padding: "8px 10px",
										border: "1px solid var(--line-strong)",
										borderRadius: "var(--r-sm)",
									}}
								>
									<div
										style={{
											display: "flex",
											alignItems: "center",
											justifyContent: "space-between",
											gap: 8,
											flexWrap: "wrap",
										}}
									>
										<div style={{ display: "grid", gap: 2 }}>
											<strong style={{ fontSize: 13 }}>
												{formatSafetyReason(snap.reason)}
											</strong>
											<span className="muted" style={{ fontSize: 12 }}>
												{formatSafetyTime(snap.createdAt)} ·{" "}
												{formatBytes(snap.sizeBytes)}
												{snap.schemaVersion !== null
													? ` · v${snap.schemaVersion}`
													: ""}
											</span>
										</div>
										{!confirmingThis ? (
											<button
												type="button"
												className="btn ghost sm"
												disabled={
													busy ||
													hasActive ||
													(status !== null && !status.fileBacked)
												}
												onClick={() => {
													setConfirmRollbackName(snap.name);
													setError(null);
													setMessage(null);
												}}
											>
												回滚到此备份
											</button>
										) : null}
									</div>
									{confirmingThis ? (
										<div style={{ display: "grid", gap: 6 }}>
											<span className="muted" style={{ fontSize: 12 }}>
												确认使用「{formatSafetyReason(snap.reason)}
												」安全点覆盖当前数据库？此操作将替换当前全部故事数据。
											</span>
											<div className="backup-acts">
												<button
													type="button"
													className="btn gold sm"
													disabled={busy || hasActive}
													onClick={() => void handleRollbackSnapshot(snap)}
												>
													{busy ? "正在回滚…" : "确认回滚"}
												</button>
												<button
													type="button"
													className="btn ghost sm"
													disabled={busy}
													onClick={() => setConfirmRollbackName(null)}
												>
													取消
												</button>
											</div>
										</div>
									) : null}
								</div>
							);
						})}
					</div>
				)}
			</div>

			{message !== null ? (
				<output
					className="sp-card-now"
					style={{ display: "block", marginTop: 8 }}
				>
					{message}
				</output>
			) : null}
			{error !== null ? (
				<div
					style={{
						marginTop: 8,
						display: "flex",
						alignItems: "center",
						gap: 8,
						flexWrap: "wrap",
					}}
				>
					<p className="v4err" role="alert" style={{ margin: 0 }}>
						{error}
					</p>
					{status === null ? (
						<button
							type="button"
							className="btn ghost sm"
							disabled={refreshing}
							onClick={() => void refresh()}
						>
							重试
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
