import type { SandboxStorageSnapshotView } from "@dramaticer/protocol";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { api } from "../api";
import { notifyStorySandboxRefresh } from "../sandbox/story-sandbox-context";
import { errorText, useAct, useToast } from "./ui";

const IDB_STORAGE_PREFIX = "__st_idb_v1__:";
const IDB_META_PREFIX = `${IDB_STORAGE_PREFIX}meta:`;
const IDB_STORE_PREFIX = `${IDB_STORAGE_PREFIX}store:`;
const VALUE_PREVIEW_LIMIT = 140;

export type SandboxStorageScopeTab = "local" | "session";

export interface ParsedSandboxStorageEntry {
	readonly key: string;
	readonly value: string;
	readonly bytes: number;
	readonly group: "regular" | "indexedDB";
	readonly label: string;
	readonly detail: string | null;
}

export interface GroupedSandboxStorageEntries {
	readonly regular: readonly ParsedSandboxStorageEntry[];
	readonly indexedDB: readonly ParsedSandboxStorageEntry[];
}

const utf8Encoder = new TextEncoder();

/** 计算单个键值的 UTF-8 字节占用（与服务端配额口径一致）。 */
export function storageEntryBytes(key: string, value: string): number {
	return (
		utf8Encoder.encode(key).byteLength + utf8Encoder.encode(value).byteLength
	);
}

/** 将字节数格式化为易读单位（B / KB / MB）。 */
export function formatStorageBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeDecode(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

/** 识别 `indexedDB` 代理键并提取可读数据库名与表名，普通键值保持原样。 */
export function parseSandboxStorageEntry(
	key: string,
	value: string,
): ParsedSandboxStorageEntry {
	const bytes = storageEntryBytes(key, value);
	if (key.startsWith(IDB_META_PREFIX)) {
		const dbName = safeDecode(key.slice(IDB_META_PREFIX.length));
		return {
			key,
			value,
			bytes,
			group: "indexedDB",
			label: dbName.length > 0 ? `数据库结构 · ${dbName}` : "数据库结构",
			detail: key,
		};
	}
	if (key.startsWith(IDB_STORE_PREFIX)) {
		const rest = key.slice(IDB_STORE_PREFIX.length);
		const sep = rest.indexOf(":");
		const dbName = sep >= 0 ? safeDecode(rest.slice(0, sep)) : safeDecode(rest);
		const storeName = sep >= 0 ? safeDecode(rest.slice(sep + 1)) : "";
		const title =
			storeName.length > 0 ? `${dbName} / ${storeName}` : dbName || "数据表";
		return {
			key,
			value,
			bytes,
			group: "indexedDB",
			label: `数据表 · ${title}`,
			detail: key,
		};
	}
	if (key.startsWith(IDB_STORAGE_PREFIX)) {
		const rest = safeDecode(key.slice(IDB_STORAGE_PREFIX.length));
		return {
			key,
			value,
			bytes,
			group: "indexedDB",
			label: `IndexedDB · ${rest || "数据"}`,
			detail: key,
		};
	}
	return {
		key,
		value,
		bytes,
		group: "regular",
		label: key,
		detail: null,
	};
}

/** 将一个存储分区（local / session）的键值对拆分为普通键值与 IndexedDB 代理分组。 */
export function groupSandboxStorageEntries(
	entries: Readonly<Record<string, string>>,
): GroupedSandboxStorageEntries {
	const regular: ParsedSandboxStorageEntry[] = [];
	const indexedDB: ParsedSandboxStorageEntry[] = [];
	const keys = Object.keys(entries).sort((a, b) => a.localeCompare(b));
	for (const key of keys) {
		const value = entries[key] ?? "";
		const parsed = parseSandboxStorageEntry(key, value);
		if (parsed.group === "indexedDB") indexedDB.push(parsed);
		else regular.push(parsed);
	}
	return { regular, indexedDB };
}

function StorageEntryList({
	title,
	entries,
	busy,
	confirmDeleteKey,
	onRequestDelete,
	onCancelDelete,
	onConfirmDelete,
}: {
	readonly title: string;
	readonly entries: readonly ParsedSandboxStorageEntry[];
	readonly busy: boolean;
	readonly confirmDeleteKey: string | null;
	readonly onRequestDelete: (key: string) => void;
	readonly onCancelDelete: () => void;
	readonly onConfirmDelete: (key: string) => void;
}) {
	if (entries.length === 0) return null;
	return (
		<div className="sandbox-group">
			<h4>
				{title} <span className="pill mute">{entries.length}</span>
			</h4>
			<ul className="domainlist">
				{entries.map((entry) => {
					const isLong = entry.value.length > VALUE_PREVIEW_LIMIT;
					const preview = isLong
						? `${entry.value.slice(0, VALUE_PREVIEW_LIMIT)}…`
						: entry.value;
					return (
						<li key={entry.key} className="sandbox-cap-row">
							<div className="sandbox-cap-info">
								<div>
									<code>{entry.label}</code>{" "}
									<span className="pill mute">
										{formatStorageBytes(entry.bytes)}
									</span>
								</div>
								{entry.detail !== null ? (
									<small className="muted">
										代理键：<code>{entry.detail}</code>
									</small>
								) : null}
								{isLong ? (
									<details>
										<summary className="muted">
											<code>{preview}</code>
										</summary>
										<pre
											style={{
												margin: "6px 0 0",
												whiteSpace: "pre-wrap",
												wordBreak: "break-all",
												fontSize: 12,
												maxHeight: 200,
												overflow: "auto",
											}}
										>
											<code>{entry.value}</code>
										</pre>
									</details>
								) : (
									<small className="muted" style={{ wordBreak: "break-all" }}>
										<code>
											{entry.value.length === 0 ? "（空字符串）" : preview}
										</code>
									</small>
								)}
							</div>
							{confirmDeleteKey === entry.key ? (
								<span
									className="inline-confirm"
									aria-label={`确认删除 ${entry.label}`}
								>
									<button
										type="button"
										className="btn ghost sm"
										disabled={busy}
										onClick={onCancelDelete}
									>
										取消
									</button>
									<button
										type="button"
										className="btn sm danger-text"
										disabled={busy}
										aria-label={`确认删除 ${entry.label}`}
										onClick={() => onConfirmDelete(entry.key)}
									>
										确认删除
									</button>
								</span>
							) : (
								<button
									type="button"
									className="btn ghost sm danger-text"
									disabled={busy}
									aria-label={`删除 ${entry.label}`}
									onClick={() => onRequestDelete(entry.key)}
								>
									删除
								</button>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/** 卡片沙箱本地存储（local / session / IndexedDB 代理）配额与键值管理面板。 */
export function SandboxStoragePanel({
	storyId,
	initialSnapshot,
	initialExpanded = false,
}: {
	readonly storyId: string;
	readonly initialSnapshot?: SandboxStorageSnapshotView;
	readonly initialExpanded?: boolean;
}) {
	const act = useAct();
	const toast = useToast();
	const panelId = useId();
	const [snapshot, setSnapshot] = useState<SandboxStorageSnapshotView | null>(
		initialSnapshot ?? null,
	);
	const [loading, setLoading] = useState(initialSnapshot === undefined);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [expanded, setExpanded] = useState(initialExpanded);
	const [scope, setScope] = useState<SandboxStorageScopeTab>("local");
	const [filter, setFilter] = useState("");
	const [confirmAction, setConfirmAction] = useState<"scope" | "purge" | null>(
		null,
	);
	const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const loadStorage = useCallback(() => {
		setLoading(true);
		return api
			.getSandboxStorage(storyId)
			.then((data) => {
				setSnapshot(data);
				setLoadError(null);
			})
			.catch((error: unknown) => {
				setLoadError(errorText(error));
			})
			.finally(() => {
				setLoading(false);
			});
	}, [storyId]);

	useEffect(() => {
		setConfirmAction(null);
		setConfirmDeleteKey(null);
		setFilter("");
		void loadStorage();
	}, [loadStorage]);

	const localCount = snapshot === null ? 0 : Object.keys(snapshot.local).length;
	const sessionCount =
		snapshot === null ? 0 : Object.keys(snapshot.session).length;
	const totalCount = localCount + sessionCount;
	const usedBytes = snapshot?.usedBytes ?? 0;
	const quotaBytes = snapshot?.quotaBytes ?? 2 * 1024 * 1024;
	const usageRatio = quotaBytes > 0 ? Math.min(1, usedBytes / quotaBytes) : 0;

	const currentScopeEntries = useMemo(() => {
		if (snapshot === null) return {};
		return scope === "local" ? snapshot.local : snapshot.session;
	}, [snapshot, scope]);

	const filteredEntries = useMemo(() => {
		const needle = filter.trim().toLowerCase();
		if (needle.length === 0) return currentScopeEntries;
		const next: Record<string, string> = {};
		for (const [key, value] of Object.entries(currentScopeEntries)) {
			const parsed = parseSandboxStorageEntry(key, value);
			if (
				key.toLowerCase().includes(needle) ||
				parsed.label.toLowerCase().includes(needle) ||
				value.toLowerCase().includes(needle)
			) {
				next[key] = value;
			}
		}
		return next;
	}, [currentScopeEntries, filter]);

	const grouped = useMemo(
		() => groupSandboxStorageEntries(filteredEntries),
		[filteredEntries],
	);

	const deleteKey = (key: string) => {
		setConfirmDeleteKey(null);
		setBusy(true);
		void act(
			() =>
				api.mutateSandboxStorage(storyId, {
					op: "remove",
					scope,
					key,
				}),
			() => {
				notifyStorySandboxRefresh(storyId);
				void loadStorage();
				toast("已删除该存储条目");
			},
		).finally(() => setBusy(false));
	};

	const clearCurrentScope = () => {
		setConfirmAction(null);
		setBusy(true);
		void act(
			() => api.mutateSandboxStorage(storyId, { op: "clear", scope }),
			() => {
				notifyStorySandboxRefresh(storyId);
				void loadStorage();
				toast(scope === "local" ? "已清空本地存储" : "已清空会话存储");
			},
		).finally(() => setBusy(false));
	};

	const purgeAll = () => {
		setConfirmAction(null);
		setBusy(true);
		void act(
			() => api.mutateSandboxStorage(storyId, { op: "purge", confirm: true }),
			() => {
				notifyStorySandboxRefresh(storyId);
				void loadStorage();
				toast("已清空当前故事的全部卡片存储");
			},
		).finally(() => setBusy(false));
	};

	const exportJson = () => {
		if (snapshot === null) return;
		const payload = JSON.stringify(
			{
				storyId: snapshot.storyId,
				usedBytes: snapshot.usedBytes,
				quotaBytes: snapshot.quotaBytes,
				local: snapshot.local,
				session: snapshot.session,
			},
			null,
			2,
		);
		const blob = new Blob([payload], {
			type: "application/json;charset=utf-8",
		});
		const url = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = `sandbox-storage-${storyId}.json`;
		anchor.click();
		URL.revokeObjectURL(url);
		toast("已导出存储数据 JSON");
	};

	return (
		<div className="sandbox-block" data-testid="sandbox-storage-panel">
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					justifyContent: "space-between",
					gap: 10,
				}}
			>
				<div>
					<h3>卡片存储空间</h3>
					<p className="muted" style={{ margin: "2px 0 6px" }}>
						查看与清理当前故事卡片写入的本地存储、会话存储与 IndexedDB 数据。
					</p>
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-expanded={expanded}
					aria-controls={panelId}
					onClick={() => setExpanded((value) => !value)}
				>
					{expanded ? "收起存储管理" : "管理存储空间"}
				</button>
			</div>

			{loadError !== null ? (
				<div className="v4err" role="alert">
					<span>{loadError}</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => void loadStorage()}
					>
						重试
					</button>
				</div>
			) : (
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						gap: 10,
						marginBottom: expanded ? 12 : 0,
					}}
				>
					<progress
						value={usedBytes}
						max={quotaBytes}
						aria-label="卡片存储空间配额"
						style={{
							width: "100%",
							maxWidth: 240,
							accentColor: usageRatio >= 0.85 ? "var(--bad)" : "var(--gold)",
						}}
					/>
					<output className="muted" style={{ fontSize: 13 }}>
						{loading && snapshot === null
							? "正在读取配额…"
							: `已用 ${formatStorageBytes(usedBytes)} / ${formatStorageBytes(quotaBytes)}（${Math.round(usageRatio * 100)}%，共 ${totalCount} 项）`}
					</output>
					{usageRatio >= 0.85 ? (
						<span className="pill bad">接近上限</span>
					) : null}
				</div>
			)}

			{expanded ? (
				<div id={panelId} className="card" style={{ marginTop: 8 }}>
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
							marginBottom: 10,
						}}
					>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
							<button
								type="button"
								className="chip"
								aria-pressed={scope === "local"}
								onClick={() => {
									setScope("local");
									setConfirmAction(null);
									setConfirmDeleteKey(null);
								}}
							>
								本地存储（local · {localCount}）
							</button>
							<button
								type="button"
								className="chip"
								aria-pressed={scope === "session"}
								onClick={() => {
									setScope("session");
									setConfirmAction(null);
									setConfirmDeleteKey(null);
								}}
							>
								会话存储（session · {sessionCount}）
							</button>
						</div>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || loading}
								onClick={() => void loadStorage()}
							>
								刷新
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || totalCount === 0}
								onClick={exportJson}
							>
								导出 JSON
							</button>
							{confirmAction === "scope" ? (
								<span className="inline-confirm" aria-label="确认清空当前分区">
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmAction(null)}
									>
										取消
									</button>
									<button
										type="button"
										className="btn sm danger-text"
										disabled={busy}
										onClick={clearCurrentScope}
									>
										确认清空分区
									</button>
								</span>
							) : (
								<button
									type="button"
									className="btn ghost sm"
									disabled={
										busy ||
										(scope === "local" ? localCount === 0 : sessionCount === 0)
									}
									onClick={() => {
										setConfirmDeleteKey(null);
										setConfirmAction("scope");
									}}
								>
									清空当前分区
								</button>
							)}
							{confirmAction === "purge" ? (
								<span
									className="inline-confirm"
									aria-label="确认一键清空全部存储"
								>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmAction(null)}
									>
										取消
									</button>
									<button
										type="button"
										className="btn sm danger-text"
										disabled={busy}
										onClick={purgeAll}
									>
										确认全部清空
									</button>
								</span>
							) : (
								<button
									type="button"
									className="btn sm danger-text"
									disabled={busy || totalCount === 0}
									onClick={() => {
										setConfirmDeleteKey(null);
										setConfirmAction("purge");
									}}
								>
									一键清空
								</button>
							)}
						</div>
					</div>

					{(scope === "local" ? localCount : sessionCount) > 0 ? (
						<div style={{ marginBottom: 10 }}>
							<input
								className="v4in"
								type="search"
								aria-label="筛选存储键名或内容"
								placeholder="搜索键名、数据库名或内容…"
								style={{ width: "100%", maxWidth: 340 }}
								value={filter}
								onChange={(event) => setFilter(event.target.value)}
							/>
						</div>
					) : null}

					{grouped.regular.length === 0 && grouped.indexedDB.length === 0 ? (
						<p className="muted" style={{ margin: "6px 0 0" }}>
							{filter.trim().length > 0
								? `没有匹配「${filter.trim()}」的存储条目。`
								: scope === "local"
									? "本地存储当前为空。"
									: "会话存储当前为空。"}
						</p>
					) : (
						<>
							<StorageEntryList
								title={
									scope === "local"
										? "普通键值（localStorage）"
										: "普通键值（sessionStorage）"
								}
								entries={grouped.regular}
								busy={busy}
								confirmDeleteKey={confirmDeleteKey}
								onRequestDelete={(key) => {
									setConfirmAction(null);
									setConfirmDeleteKey(key);
								}}
								onCancelDelete={() => setConfirmDeleteKey(null)}
								onConfirmDelete={deleteKey}
							/>
							<StorageEntryList
								title="IndexedDB 数据（代理存储）"
								entries={grouped.indexedDB}
								busy={busy}
								confirmDeleteKey={confirmDeleteKey}
								onRequestDelete={(key) => {
									setConfirmAction(null);
									setConfirmDeleteKey(key);
								}}
								onCancelDelete={() => setConfirmDeleteKey(null)}
								onConfirmDelete={deleteKey}
							/>
						</>
					)}
				</div>
			) : null}
		</div>
	);
}
