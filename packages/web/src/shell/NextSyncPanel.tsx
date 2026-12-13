import type {
	EncryptedSyncEnvelopeDto,
	SyncOplogListResponse,
} from "@dramaticer/protocol";
import { type ChangeEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { downloadTextFile } from "../lib/story-export";
import { NEXT_TESTIDS } from "./testids";

function parseEnvelopeInput(rawText: string): EncryptedSyncEnvelopeDto {
	const parsed: unknown = JSON.parse(rawText);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("增量包文件必须是 JSON 对象");
	}
	const record = parsed as Record<string, unknown>;
	if (
		"envelope" in record &&
		typeof record.envelope === "object" &&
		record.envelope !== null
	) {
		return record.envelope as EncryptedSyncEnvelopeDto;
	}
	return parsed as EncryptedSyncEnvelopeDto;
}

/**
 * 1 页端到端加密增量同步面板（W1-M4 / W4-A）：
 * - 输入共享口令即可导出 AES-256-GCM + scrypt 加密增量包；
 * - 导入对端 `.json` 信封文件并显式展示 409 重放冲突提示。
 */
export function NextSyncPanel() {
	const [passphrase, setPassphrase] = useState("");
	const [oplog, setOplog] = useState<SyncOplogListResponse | null>(null);
	const [rawEnvelopeJson, setRawEnvelopeJson] = useState("");
	const [busy, setBusy] = useState<"idle" | "refresh" | "export" | "apply">(
		"idle",
	);
	const [summaryText, setSummaryText] = useState<string | null>(null);
	const [conflictText, setConflictText] = useState<string | null>(null);
	const [error, setError] = useState<unknown>(null);

	const refreshOplog = useCallback(async () => {
		setBusy("refresh");
		setError(null);
		try {
			const res = await api.getSyncOplog({ limit: 50 });
			setOplog(res);
		} catch (err) {
			setError(err);
		} finally {
			setBusy("idle");
		}
	}, []);

	useEffect(() => {
		void refreshOplog();
	}, [refreshOplog]);

	const handleExportDelta = async () => {
		if (!passphrase.trim()) {
			setError(new Error("请先输入端到端加密口令"));
			return;
		}
		setBusy("export");
		setError(null);
		setConflictText(null);
		setSummaryText(null);
		try {
			const res = await api.exportSyncDelta({ passphrase });
			downloadTextFile(
				`dramaticer-sync-delta-${res.summary.fromSeq}-${res.summary.toSeq}.json`,
				JSON.stringify(res.envelope, null, 2),
				"application/json;charset=utf-8",
			);
			setSummaryText(
				`已导出加密增量包：操作 ${res.summary.entryCount} 条 · 故事 ${res.summary.storyCount} 个 · 楼层 ${res.summary.nodeCount} 条 · 序列 ${res.summary.fromSeq}–${res.summary.toSeq}`,
			);
			await refreshOplog();
		} catch (err) {
			setError(err);
		} finally {
			setBusy("idle");
		}
	};

	const applyDeltaText = async (jsonText: string) => {
		if (!passphrase.trim()) {
			setError(new Error("请先输入端到端加密口令"));
			return;
		}
		if (!jsonText.trim()) {
			setError(new Error("请先选择或粘贴同步增量包 JSON"));
			return;
		}
		setBusy("apply");
		setError(null);
		setConflictText(null);
		setSummaryText(null);
		try {
			const envelope = parseEnvelopeInput(jsonText);
			const res = await api.applySyncDelta({ passphrase, envelope });
			const s = res.summary;
			const divergeNote =
				s.divergingStoryIds.length > 0
					? ` · 分歧故事 ${s.divergingStoryIds.join("、")}`
					: "";
			setSummaryText(
				`已合并同步增量：应用 ${s.applied} 条 · 跳过 ${s.skipped} 条 · 新增楼层 ${s.nodesInserted} 条 · 分支 ${s.branchCount} 条${divergeNote}`,
			);
			const latest = await api.getSyncOplog({ limit: 50 });
			setOplog(latest);
		} catch (err) {
			if (err instanceof ApiError && err.status === 409) {
				setConflictText(
					`同步冲突（409）：${err.message}。如存在重放/同源分歧或进行中的回合，请先结束当前生成或检查目标分支后再试。`,
				);
			} else {
				setError(err);
			}
		} finally {
			setBusy("idle");
		}
	};

	const handleSelectFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		if (!file) return;
		try {
			const text = await file.text();
			setRawEnvelopeJson(text);
			setError(null);
			setConflictText(null);
		} catch (err) {
			setError(err);
		} finally {
			event.target.value = "";
		}
	};

	return (
		<section
			className="next-card next-stack"
			data-testid={NEXT_TESTIDS.syncPanel}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div>
					<h2 style={{ margin: "0 0 4px", fontSize: "1.05rem" }}>
						端到端加密增量同步
					</h2>
					<p className="next-muted" style={{ margin: 0 }}>
						使用口令在本地生成 AES-256-GCM
						加密增量文件，离线跨设备安全合并故事与楼层树。
					</p>
				</div>
				<button
					type="button"
					className="next-btn"
					disabled={busy !== "idle"}
					onClick={() => void refreshOplog()}
				>
					{busy === "refresh" ? "刷新中…" : "刷新日志状态"}
				</button>
			</div>

			<div
				className="next-row"
				data-testid={NEXT_TESTIDS.syncStatus}
				style={{ fontSize: "0.88rem" }}
			>
				<span className="next-muted">
					{oplog
						? `设备 ${oplog.deviceId.slice(0, 8)} · 最新序号 ${oplog.latestSeq} · 操作日志 ${oplog.entries.length} 条${oplog.latestHlc ? ` · HLC ${oplog.latestHlc}` : ""}`
						: "正在读取同步操作日志…"}
				</span>
			</div>

			<ErrorNotice error={error} />

			{conflictText ? (
				<div
					role="alert"
					data-testid={NEXT_TESTIDS.syncConflictBanner}
					style={{
						padding: "10px 12px",
						borderRadius: "var(--r-md)",
						border: "1px solid var(--bad)",
						background: "var(--bad-wash)",
						color: "var(--bad)",
						fontSize: "0.9rem",
					}}
				>
					{conflictText}
				</div>
			) : null}

			{summaryText ? (
				<output
					data-testid={NEXT_TESTIDS.syncSummaryBanner}
					style={{
						display: "block",
						padding: "10px 12px",
						borderRadius: "var(--r-md)",
						border: "1px solid var(--line)",
						background: "var(--raise)",
						fontSize: "0.9rem",
					}}
				>
					{summaryText}
				</output>
			) : null}

			<label className="next-stack" style={{ gap: 6 }}>
				<span style={{ fontSize: "0.9rem", fontWeight: 500 }}>
					同步加密口令
				</span>
				<input
					type="password"
					className="next-input"
					value={passphrase}
					placeholder="输入两侧一致的加密同步口令"
					data-testid={NEXT_TESTIDS.syncPassphraseInput}
					onChange={(e) => setPassphrase(e.target.value)}
				/>
			</label>

			<div className="next-row">
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={busy !== "idle"}
					data-testid={NEXT_TESTIDS.syncExportBtn}
					onClick={() => void handleExportDelta()}
				>
					{busy === "export" ? "导出中…" : "导出加密增量包"}
				</button>
				<label className="next-btn" style={{ cursor: "pointer" }}>
					选择增量包文件 (.json)
					<input
						type="file"
						accept="application/json,.json"
						data-testid={NEXT_TESTIDS.syncApplyFileInput}
						style={{ display: "none" }}
						onChange={(e) => void handleSelectFile(e)}
					/>
				</label>
			</div>

			<div className="next-stack" style={{ gap: 6 }}>
				<span style={{ fontSize: "0.86rem" }} className="next-muted">
					已选文件内容或直接粘贴加密增量 JSON：
				</span>
				<textarea
					className="next-textarea"
					rows={3}
					value={rawEnvelopeJson}
					placeholder='{"version":1,"kdf":"scrypt",...}'
					data-testid={NEXT_TESTIDS.syncApplyJsonInput}
					onChange={(e) => setRawEnvelopeJson(e.target.value)}
				/>
				<div className="next-row">
					<button
						type="button"
						className="next-btn"
						disabled={busy !== "idle" || rawEnvelopeJson.trim().length === 0}
						data-testid={NEXT_TESTIDS.syncApplyBtn}
						onClick={() => void applyDeltaText(rawEnvelopeJson)}
					>
						{busy === "apply" ? "合并中…" : "导入并合并增量包"}
					</button>
				</div>
			</div>
		</section>
	);
}
