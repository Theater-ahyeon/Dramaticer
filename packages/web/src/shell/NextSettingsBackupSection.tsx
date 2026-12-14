import type { BackupStatusView, RestoreResult } from "@dramaticer/protocol";
import { type ChangeEvent, useRef, useState } from "react";
import { api } from "../api";
import {
	exportBackupFile,
	exportDiagnosticsBundleFile,
	exportLightHotBackupFile,
} from "../lib/story-export";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

async function readFileBytes(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		return new Uint8Array(await file.arrayBuffer());
	}
	return new Promise<Uint8Array>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (reader.result instanceof ArrayBuffer) {
				resolve(new Uint8Array(reader.result));
			} else {
				reject(new Error("无法读取备份文件字节流"));
			}
		};
		reader.onerror = () => reject(new Error("读取备份文件失败"));
		reader.readAsArrayBuffer(file);
	});
}

export interface NextSettingsBackupSectionProps {
	readonly backup: BackupStatusView | null;
	readonly onRestored: (result: RestoreResult) => Promise<void> | void;
	readonly onError: (error: unknown) => void;
}

/**
 * 设置页「数据备份与恢复」分区：
 * - 支持轻量热备、脱敏诊断包与数据库备份导出；
 * - 接通 `api.restoreBackup`：选择备份文件后进入显式二次确认，确认后写入并刷新设置状态。
 */
export function NextSettingsBackupSection({
	backup,
	onRestored,
	onError,
}: NextSettingsBackupSectionProps) {
	const toast = useToast();
	const [pendingFile, setPendingFile] = useState<File | null>(null);
	const [restoring, setRestoring] = useState(false);
	const restoringRef = useRef(false);
	const [restoreFeedback, setRestoreFeedback] = useState<{
		readonly message: string;
		readonly failed: boolean;
	} | null>(null);

	const handleSelectBackupFile = (event: ChangeEvent<HTMLInputElement>) => {
		if (restoringRef.current) return;
		const file = event.target.files?.[0] ?? null;
		event.target.value = "";
		if (!file) return;
		setRestoreFeedback(null);
		setPendingFile(file);
	};

	const handleConfirmRestore = async () => {
		if (!pendingFile || restoringRef.current) return;
		restoringRef.current = true;
		setRestoring(true);
		setRestoreFeedback(null);
		onError(null);
		let result: RestoreResult;
		try {
			const bytes = await readFileBytes(pendingFile);
			if (bytes.byteLength === 0) {
				throw new Error("所选备份文件为空，已取消恢复");
			}
			result = await api.restoreBackup(bytes);
		} catch (err) {
			const message = err instanceof Error ? err.message : "备份恢复失败";
			setRestoreFeedback({
				message: `备份恢复失败：${message}。所选文件仍保留，可重试或取消。`,
				failed: true,
			});
			onError(err);
			toast(message);
			restoringRef.current = false;
			setRestoring(false);
			return;
		}

		setPendingFile(null);
		const kindLabel = result.kind === "full" ? "完整" : "轻量";
		const summary = `已成功恢复${kindLabel}备份：共恢复 ${result.restoredStoriesCount} 个故事、${result.restoredMediaFiles} 个媒体文件（架构 v${result.schemaVersion}）`;
		setRestoreFeedback({ message: summary, failed: false });
		toast(summary);
		try {
			await onRestored(result);
		} catch (err) {
			const message = err instanceof Error ? err.message : "设置状态刷新失败";
			setRestoreFeedback({
				message: `备份已恢复，但设置状态刷新失败：${message}。请刷新页面后核对状态。`,
				failed: true,
			});
			onError(err);
			toast(`备份已恢复，但设置状态刷新失败：${message}`);
		} finally {
			restoringRef.current = false;
			setRestoring(false);
		}
	};

	return (
		<div className="next-stack">
			<strong>数据备份与恢复</strong>
			<div className="next-row">
				<span className="next-muted">
					{backup
						? `数据库大小约 ${Math.max(1, Math.round(backup.dbSizeBytes / 1024))} KB`
						: "本地 SQLite 单库存储"}
				</span>
				<button
					type="button"
					className="next-btn"
					data-testid={NEXT_TESTIDS.exportLightBackupBtn}
					onClick={() => void exportLightHotBackupFile()}
				>
					轻量热备（事实表）
				</button>
				<button
					type="button"
					className="next-btn"
					data-testid={NEXT_TESTIDS.exportDiagnosticsBtn}
					onClick={() => void exportDiagnosticsBundleFile()}
				>
					导出脱敏诊断包
				</button>
				<button
					type="button"
					className="next-btn"
					onClick={() => void exportBackupFile("light")}
				>
					导出数据库备份
				</button>
				<label className="next-btn">
					选择备份恢复
					<input
						type="file"
						accept=".zip,.db,.sqlite,.sqlite3,application/zip,application/octet-stream"
						hidden
						disabled={restoring}
						data-testid={NEXT_TESTIDS.restoreBackupFileInput}
						onChange={handleSelectBackupFile}
					/>
				</label>
			</div>
			<p className="next-muted" aria-live="polite">
				{restoring
					? "正在恢复备份，请勿关闭页面…"
					: pendingFile !== null
						? "已选择备份文件，等待确认恢复。"
						: "尚未选择备份文件。选择后需要再次确认，才会开始恢复。"}
			</p>

			{pendingFile !== null ? (
				<div
					role="alertdialog"
					aria-label="确认恢复数据库备份"
					className="next-health-alert next-stack"
					data-testid={NEXT_TESTIDS.restoreBackupConfirmPanel}
				>
					<div>
						<strong>待恢复备份：{pendingFile.name}</strong>（约{" "}
						{Math.max(1, Math.round(pendingFile.size / 1024))} KB）
					</div>
					<p className="next-muted">
						恢复备份将覆盖当前本地数据库与媒体目录（服务端会在覆盖前自动留存一份安全快照）。请再次确认是否继续。
					</p>
					<div className="next-row">
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={restoring}
							data-testid={NEXT_TESTIDS.restoreBackupConfirmBtn}
							onClick={() => void handleConfirmRestore()}
						>
							{restoring ? "正在恢复…" : "确认恢复备份"}
						</button>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={restoring}
							data-testid={NEXT_TESTIDS.restoreBackupCancelBtn}
							onClick={() => setPendingFile(null)}
						>
							取消
						</button>
					</div>
				</div>
			) : null}

			{restoreFeedback !== null ? (
				<div
					role={restoreFeedback.failed ? "alert" : "status"}
					className={
						restoreFeedback.failed ? "next-health-alert" : "next-badge"
					}
					data-testid={NEXT_TESTIDS.restoreBackupStatus}
				>
					{restoreFeedback.message}
				</div>
			) : null}
		</div>
	);
}
