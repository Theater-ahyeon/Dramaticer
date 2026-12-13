import type {
	EncryptedSyncEnvelopeDto,
	SyncAutoStatusResponse,
	SyncOplogListResponse,
	SyncTransportConfigInput,
	SyncTransportKindDto,
} from "@dramaticer/protocol";
import { type ChangeEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../api";
import { syncAutoApi } from "../api/sync";
import { ErrorNotice } from "../components/ErrorNotice";
import { downloadTextFile } from "../lib/story-export";
import { NEXT_TESTIDS } from "./testids";

function parseEnvelopeInput(rawText: string): EncryptedSyncEnvelopeDto {
	const parsed: unknown = JSON.parse(rawText);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error("增量包文件必须是 JSON 对象");
	}
	const rec = parsed as Record<string, unknown>;
	if (
		"envelope" in rec &&
		typeof rec.envelope === "object" &&
		rec.envelope !== null
	) {
		return rec.envelope as EncryptedSyncEnvelopeDto;
	}
	return parsed as EncryptedSyncEnvelopeDto;
}

const STATE_LABELS: Record<SyncAutoStatusResponse["status"]["state"], string> =
	{
		idle: "空闲待命",
		syncing: "正在同步",
		backoff: "409 退避排队重试中",
		error: "上次同步异常",
		paused: "已暂停",
	};

const TRANSPORT_LABELS: Record<SyncTransportKindDto, string> = {
	"lan-peer": "局域网对端（LAN Peer）",
	webdav: "WebDAV 网盘/NAS",
	s3: "S3 / R2 / MinIO 对象存储",
};

type FieldKey =
	| "lanPeerUrl"
	| "lanToken"
	| "webdavUrl"
	| "webdavUser"
	| "webdavPass"
	| "webdavPrefix"
	| "s3Endpoint"
	| "s3Region"
	| "s3Bucket"
	| "s3Prefix"
	| "s3AccessKey"
	| "s3SecretKey";

type FieldMap = Record<FieldKey, string>;

const DEFAULT_FIELDS: FieldMap = {
	lanPeerUrl: "http://127.0.0.1:4173",
	lanToken: "",
	webdavUrl: "",
	webdavUser: "",
	webdavPass: "",
	webdavPrefix: "dramaticer",
	s3Endpoint: "",
	s3Region: "auto",
	s3Bucket: "",
	s3Prefix: "dramaticer",
	s3AccessKey: "",
	s3SecretKey: "",
};

type FieldSpec = readonly [
	key: FieldKey,
	label: string,
	type?: "text" | "password" | "url",
	placeholder?: string,
];

function buildTransportInput(
	kind: SyncTransportKindDto,
	f: FieldMap,
): SyncTransportConfigInput {
	if (kind === "lan-peer") {
		return {
			kind: "lan-peer",
			peerUrl: f.lanPeerUrl.trim(),
			...(f.lanToken.trim() ? { token: f.lanToken.trim() } : {}),
			allowPrivateNetworks: true,
		};
	}
	if (kind === "webdav") {
		return {
			kind: "webdav",
			baseUrl: f.webdavUrl.trim(),
			...(f.webdavUser.trim() ? { username: f.webdavUser.trim() } : {}),
			...(f.webdavPass ? { password: f.webdavPass } : {}),
			...(f.webdavPrefix.trim() ? { prefix: f.webdavPrefix.trim() } : {}),
			allowPrivateNetworks: true,
		};
	}
	return {
		kind: "s3",
		endpoint: f.s3Endpoint.trim(),
		region: f.s3Region.trim() || "auto",
		bucket: f.s3Bucket.trim(),
		...(f.s3Prefix.trim() ? { prefix: f.s3Prefix.trim() } : {}),
		accessKeyId: f.s3AccessKey.trim(),
		...(f.s3SecretKey ? { secretAccessKey: f.s3SecretKey } : {}),
		forcePathStyle: true,
	};
}

function getTransportFields(
	kind: SyncTransportKindDto,
	saved: SyncAutoStatusResponse["config"]["transport"],
): readonly FieldSpec[] {
	if (kind === "lan-peer") {
		const has = saved?.kind === "lan-peer" && saved.hasToken;
		return [
			[
				"lanPeerUrl",
				"对端地址（LAN Peer URL）",
				"url",
				"http://192.168.1.20:4173",
			],
			[
				"lanToken",
				`对端访问令牌（可选${has ? "，已保存" : ""}）`,
				"password",
				"配对码或 Bearer Token",
			],
		];
	}
	if (kind === "webdav") {
		const has = saved?.kind === "webdav" && saved.hasPassword;
		return [
			["webdavUrl", "WebDAV 根地址", "url", "https://dav.example.com/dav"],
			["webdavUser", "用户名"],
			["webdavPass", `密码${has ? "（已保存）" : ""}`, "password"],
			["webdavPrefix", "目录前缀"],
		];
	}
	const has = saved?.kind === "s3" && saved.hasSecretAccessKey;
	return [
		["s3Endpoint", "S3 Endpoint", "url", "https://s3.us-east-1.amazonaws.com"],
		["s3Bucket", "Bucket"],
		["s3Region", "Region"],
		["s3AccessKey", "Access Key ID"],
		["s3SecretKey", `Secret Access Key${has ? "（已保存）" : ""}`, "password"],
		["s3Prefix", "对象前缀"],
	];
}

const BOX_BASE = {
	padding: "10px 12px",
	borderRadius: "var(--r-md)",
	fontSize: "0.9rem",
} as const;
const ALERT_BOX = {
	...BOX_BASE,
	border: "1px solid var(--bad)",
	background: "var(--bad-wash)",
	color: "var(--bad)",
} as const;
const SUMMARY_BOX = {
	...BOX_BASE,
	display: "block",
	border: "1px solid var(--line)",
	background: "var(--raise)",
} as const;
const CARD_BOX = {
	...BOX_BASE,
	gap: 10,
	border: "1px solid var(--line)",
	background: "var(--raise)",
} as const;

/**
 * 端到端加密自动同步面板：
 * - 首屏直接配置零知识自动后台同步（LAN Peer / WebDAV / S3）、实时状态与一键立即同步；
 * - 兼容折叠区保留离线 `.json` 增量包导入/导出与 409 重放冲突提示。
 */
export function NextSyncPanel() {
	const [passphrase, setPassphrase] = useState("");
	const [oplog, setOplog] = useState<SyncOplogListResponse | null>(null);
	const [autoStatus, setAutoStatus] = useState<SyncAutoStatusResponse | null>(
		null,
	);
	const [autoNotice, setAutoNotice] = useState<string | null>(null);
	const [enabled, setEnabled] = useState(false);
	const [kind, setKind] = useState<SyncTransportKindDto>("lan-peer");
	const [pollSec, setPollSec] = useState("15");
	const [syncMediaOnPull, setSyncMediaOnPull] = useState(true);
	const [fields, setFields] = useState<FieldMap>(DEFAULT_FIELDS);
	const [rawEnvelopeJson, setRawEnvelopeJson] = useState("");
	const [busy, setBusy] = useState<
		"idle" | "refresh" | "save" | "run" | "export" | "apply"
	>("idle");
	const [summaryText, setSummaryText] = useState<string | null>(null);
	const [conflictText, setConflictText] = useState<string | null>(null);
	const [error, setError] = useState<unknown>(null);

	const hydrate = useCallback((res: SyncAutoStatusResponse) => {
		setAutoStatus(res);
		setEnabled(res.config.enabled);
		setPollSec(
			String(Math.max(1, Math.round(res.config.pollIntervalMs / 1000))),
		);
		setSyncMediaOnPull(res.config.syncMediaOnPull);
		const t = res.config.transport;
		if (!t) return;
		setKind(t.kind);
		setFields((prev) => ({
			...prev,
			...(t.kind === "lan-peer"
				? { lanPeerUrl: t.peerUrl }
				: t.kind === "webdav"
					? {
							webdavUrl: t.baseUrl,
							webdavUser: t.username,
							webdavPrefix: t.prefix,
						}
					: {
							s3Endpoint: t.endpoint,
							s3Region: t.region,
							s3Bucket: t.bucket,
							s3Prefix: t.prefix,
							s3AccessKey: t.accessKeyId,
						}),
		}));
	}, []);

	const refreshAll = useCallback(async () => {
		setBusy("refresh");
		setError(null);
		try {
			setOplog(await api.getSyncOplog({ limit: 50 }));
		} catch (err) {
			setError(err);
		}
		try {
			hydrate(await syncAutoApi.getSyncAutoStatus());
			setAutoNotice(null);
		} catch (err) {
			setAutoNotice(
				err instanceof Error ? err.message : "暂无法读取后台自动同步状态",
			);
		} finally {
			setBusy("idle");
		}
	}, [hydrate]);

	useEffect(() => {
		void refreshAll();
	}, [refreshAll]);

	const runAction = async (
		action: "save" | "run" | "export" | "apply",
		fn: () => Promise<void>,
	) => {
		setBusy(action);
		setError(null);
		setConflictText(null);
		setSummaryText(null);
		try {
			await fn();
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

	const handleSaveAutoConfig = () =>
		runAction("save", async () => {
			const sec = Number.parseInt(pollSec, 10);
			const updated = await syncAutoApi.updateSyncAutoConfig({
				enabled,
				...(passphrase.trim() ? { passphrase: passphrase.trim() } : {}),
				pollIntervalMs: Number.isFinite(sec) && sec >= 1 ? sec * 1000 : 15_000,
				syncMediaOnPull,
				transport: buildTransportInput(kind, fields),
			});
			hydrate(updated);
			setAutoNotice(null);
			setSummaryText(
				updated.config.enabled
					? `已启用后台自动加密同步（${TRANSPORT_LABELS[kind]}，每 ${Math.round(updated.config.pollIntervalMs / 1000)} 秒轮询）`
					: "已保存自动同步配置（后台自动轮询已关闭）",
			);
		});

	const handleRunSyncNow = () =>
		runAction("run", async () => {
			const res = await syncAutoApi.triggerSyncNow();
			setAutoStatus((prev) => (prev ? { ...prev, status: res.status } : null));
			const defer =
				res.pull.segmentsDeferred > 0
					? ` · 409 退避排队 ${res.pull.segmentsDeferred} 段`
					: "";
			setSummaryText(
				`同步完成：推送 ${res.push.entryCount} 条操作 / ${res.push.blobsUploaded} 个媒体块 · 拉取 ${res.pull.segmentsApplied} 段（新增楼层 ${res.pull.nodesInserted} 条、媒体块 ${res.pull.blobsDownloaded} 个）${defer}`,
			);
			setOplog(await api.getSyncOplog({ limit: 50 }));
		});

	const handleExportDelta = () => {
		if (!passphrase.trim())
			return setError(new Error("请先输入端到端加密口令"));
		void runAction("export", async () => {
			const res = await api.exportSyncDelta({ passphrase });
			const s = res.summary;
			downloadTextFile(
				`dramaticer-sync-delta-${s.fromSeq}-${s.toSeq}.json`,
				JSON.stringify(res.envelope, null, 2),
				"application/json;charset=utf-8",
			);
			setSummaryText(
				`已导出加密增量包：操作 ${s.entryCount} 条 · 故事 ${s.storyCount} 个 · 楼层 ${s.nodeCount} 条 · 序列 ${s.fromSeq}–${s.toSeq}`,
			);
			await refreshAll();
		});
	};

	const applyDeltaText = (jsonText: string) => {
		if (!passphrase.trim())
			return setError(new Error("请先输入端到端加密口令"));
		if (!jsonText.trim())
			return setError(new Error("请先选择或粘贴同步增量包 JSON"));
		void runAction("apply", async () => {
			const res = await api.applySyncDelta({
				passphrase,
				envelope: parseEnvelopeInput(jsonText),
			});
			const s = res.summary;
			const diverge = s.divergingStoryIds.length
				? ` · 分歧故事 ${s.divergingStoryIds.join("、")}`
				: "";
			setSummaryText(
				`已合并同步增量：应用 ${s.applied} 条 · 跳过 ${s.skipped} 条 · 新增楼层 ${s.nodesInserted} 条 · 分支 ${s.branchCount} 条${diverge}`,
			);
			setOplog(await api.getSyncOplog({ limit: 50 }));
		});
	};

	const handleSelectFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		if (!file) return;
		try {
			setRawEnvelopeJson(await file.text());
			setError(null);
			setConflictText(null);
		} catch (err) {
			setError(err);
		} finally {
			event.target.value = "";
		}
	};

	const live = autoStatus?.status ?? null;
	const fieldSpecs = getTransportFields(
		kind,
		autoStatus?.config.transport ?? null,
	);
	const statusLine = oplog
		? `设备 ${oplog.deviceId.slice(0, 8)} · 最新序号 ${oplog.latestSeq} · 操作日志 ${oplog.entries.length} 条${oplog.latestHlc ? ` · HLC ${oplog.latestHlc}` : ""}`
		: "正在读取同步操作日志…";
	const liveLine = live
		? `后台状态：${STATE_LABELS[live.state]}${live.transportKind ? ` · ${TRANSPORT_LABELS[live.transportKind]}` : ""}${live.lastSyncAt ? ` · 上次同步 ${live.lastSyncAt}` : ""}${live.pendingConflictCount > 0 ? ` · 409 待重试 ${live.pendingConflictCount} 段` : ""} · 已推 ${live.pushedSegments} 段 / 已拉 ${live.pulledSegments} 段 · 媒体块 ${live.pushedBlobs}↑ / ${live.pulledBlobs}↓`
		: autoNotice
			? `自动同步引擎状态：${autoNotice}`
			: null;

	return (
		<section
			className="next-card next-stack"
			data-testid={NEXT_TESTIDS.syncPanel}
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div>
					<h2 style={{ margin: "0 0 4px", fontSize: "1.05rem" }}>
						端到端加密自动同步
					</h2>
					<p className="next-muted" style={{ margin: 0 }}>
						本地 AES-256-GCM 零知识分段加密，支持局域网对端、WebDAV 与 S3
						自动后台收发、409 退避重试及媒体块按需懒同步。
					</p>
				</div>
				<div className="next-row">
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy !== "idle"}
						onClick={() => void handleRunSyncNow()}
					>
						{busy === "run" ? "同步中…" : "立即同步"}
					</button>
					<button
						type="button"
						className="next-btn"
						disabled={busy !== "idle"}
						onClick={() => void refreshAll()}
					>
						{busy === "refresh" ? "刷新中…" : "刷新状态"}
					</button>
				</div>
			</div>

			<div
				className="next-stack"
				data-testid={NEXT_TESTIDS.syncStatus}
				style={{ fontSize: "0.88rem", gap: 4 }}
			>
				<span className="next-muted">{statusLine}</span>
				{liveLine ? <span className="next-muted">{liveLine}</span> : null}
				{live?.lastError ? (
					<span style={{ color: "var(--bad)" }}>
						最近同步错误：{live.lastError}
					</span>
				) : null}
			</div>

			<ErrorNotice error={error} />
			{conflictText ? (
				<div
					role="alert"
					data-testid={NEXT_TESTIDS.syncConflictBanner}
					style={ALERT_BOX}
				>
					{conflictText}
				</div>
			) : null}
			{summaryText ? (
				<output
					data-testid={NEXT_TESTIDS.syncSummaryBanner}
					style={SUMMARY_BOX}
				>
					{summaryText}
				</output>
			) : null}

			<label className="next-stack" style={{ gap: 6 }}>
				<span style={{ fontSize: "0.9rem", fontWeight: 500 }}>
					同步加密口令
					{autoStatus?.config.hasPassphrase ? "（已保存，留空保持不变）" : ""}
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

			<div className="next-stack" style={CARD_BOX}>
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<label className="next-row" style={{ gap: 8, cursor: "pointer" }}>
						<input
							type="checkbox"
							checked={enabled}
							onChange={(e) => setEnabled(e.target.checked)}
						/>
						<span style={{ fontWeight: 500 }}>开启后台自动加密同步</span>
					</label>
					<label className="next-row" style={{ gap: 6, fontSize: "0.86rem" }}>
						<input
							type="checkbox"
							checked={syncMediaOnPull}
							onChange={(e) => setSyncMediaOnPull(e.target.checked)}
						/>
						<span>拉取时自动补齐缺失媒体块</span>
					</label>
				</div>
				<div className="next-row" style={{ gap: 10, flexWrap: "wrap" }}>
					<label className="next-stack" style={{ gap: 4, flex: "1 1 200px" }}>
						<span style={{ fontSize: "0.86rem" }}>传输目标</span>
						<select
							className="next-input"
							value={kind}
							onChange={(e) => setKind(e.target.value as SyncTransportKindDto)}
						>
							<option value="lan-peer">{TRANSPORT_LABELS["lan-peer"]}</option>
							<option value="webdav">{TRANSPORT_LABELS.webdav}</option>
							<option value="s3">{TRANSPORT_LABELS.s3}</option>
						</select>
					</label>
					<label className="next-stack" style={{ gap: 4, flex: "0 0 140px" }}>
						<span style={{ fontSize: "0.86rem" }}>轮询间隔（秒）</span>
						<input
							type="number"
							min={1}
							max={3600}
							className="next-input"
							value={pollSec}
							onChange={(e) => setPollSec(e.target.value)}
						/>
					</label>
				</div>
				<div className="next-row" style={{ gap: 8, flexWrap: "wrap" }}>
					{fieldSpecs.map(([k, label, type, placeholder]) => (
						<label
							key={k}
							className="next-stack"
							style={{ gap: 4, flex: "1 1 180px" }}
						>
							<span style={{ fontSize: "0.86rem" }}>{label}</span>
							<input
								type={type ?? "text"}
								className="next-input"
								value={fields[k]}
								placeholder={placeholder}
								onChange={(e) =>
									setFields((prev) => ({ ...prev, [k]: e.target.value }))
								}
							/>
						</label>
					))}
				</div>
				<div className="next-row">
					<button
						type="button"
						className="next-btn"
						disabled={busy !== "idle"}
						onClick={() => void handleSaveAutoConfig()}
					>
						{busy === "save" ? "保存中…" : "保存自动同步配置"}
					</button>
				</div>
			</div>

			<details>
				<summary
					className="next-muted"
					style={{ cursor: "pointer", fontSize: "0.88rem" }}
				>
					兼容模式：离线手动导出 / 导入加密增量包（.json）
				</summary>
				<div className="next-stack" style={{ gap: 8, marginTop: 10 }}>
					<div className="next-row">
						<button
							type="button"
							className="next-btn"
							disabled={busy !== "idle"}
							data-testid={NEXT_TESTIDS.syncExportBtn}
							onClick={handleExportDelta}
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
							onClick={() => applyDeltaText(rawEnvelopeJson)}
						>
							{busy === "apply" ? "合并中…" : "导入并合并增量包"}
						</button>
					</div>
				</div>
			</details>
		</section>
	);
}
