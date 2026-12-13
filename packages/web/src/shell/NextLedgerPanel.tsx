import type { MemoryStateItem, StoryMemoryView } from "@dramaticer/protocol";
import { type CSSProperties, memo, useMemo, useState } from "react";
import { ApiError, api, isCasConflictApiError } from "../api";
import { LedgerValue } from "../components/ledger/LedgerValue";
import { useToast } from "../lib/toast";
import {
	ADD_NAMESPACE_OPTIONS,
	formatEditableValue,
	parseInputJsonValue,
} from "./next-aces-helpers";
import { NEXT_TESTIDS } from "./testids";

export type LedgerViewMode = "list" | "matrix";

export interface LedgerMatrixEntityRow {
	readonly entity: string;
	readonly namespace: string;
	readonly cells: ReadonlyMap<string, MemoryStateItem>;
}

export interface LedgerMatrixModel {
	readonly slots: readonly string[];
	readonly rows: readonly LedgerMatrixEntityRow[];
}

const TH_S: CSSProperties = {
	textAlign: "left",
	padding: "6px 8px",
	borderBottom: "1px solid var(--line-strong)",
	whiteSpace: "nowrap",
};
const TD_S: CSSProperties = {
	padding: "6px 8px",
	borderBottom: "1px solid var(--line)",
	verticalAlign: "top",
};
const MINI_B: CSSProperties = {
	minHeight: "20px",
	padding: "0 4px",
	fontSize: "11px",
};
const ROW_SP: CSSProperties = { justifyContent: "space-between", gap: "8px" };
const CARD_S: CSSProperties = { padding: "8px 10px", gap: "6px" };
const GAP4: CSSProperties = { gap: "4px" };
const FLEX1: CSSProperties = { flex: 1 };

/** 将扁平 `MemoryStateItem[]` 透视为「行=实体 × 列=属性槽」二维矩阵（零截断）。 */
export function buildLedgerMatrix(
	items: readonly MemoryStateItem[],
): LedgerMatrixModel {
	const slots: string[] = [];
	const slotSet = new Set<string>();
	const rowMap = new Map<
		string,
		{ namespace: string; cells: Map<string, MemoryStateItem> }
	>();
	for (const item of items) {
		const ns = item.path[0] ?? "character";
		const entity =
			item.path.length >= 3
				? (item.ownerLabel ?? (item.owner || item.path[1] || ns))
				: (item.ownerLabel ?? (item.owner || item.path[0] || "全局"));
		const slot =
			item.path.length >= 3
				? item.path.slice(2).join(".")
				: item.path.length === 2
					? (item.path[1] ?? item.itemLabel ?? item.item)
					: (item.itemLabel ?? item.item);
		if (!slotSet.has(slot)) {
			slotSet.add(slot);
			slots.push(slot);
		}
		const row = rowMap.get(entity) ?? { namespace: ns, cells: new Map() };
		row.cells.set(slot, item);
		rowMap.set(entity, row);
	}
	const rows = [...rowMap.entries()].map(([entity, e]) => ({ entity, ...e }));
	return { slots, rows };
}

export interface NextLedgerPanelProps {
	readonly storyId: string;
	readonly memory: StoryMemoryView | null;
	readonly isStreaming?: boolean;
	readonly defaultView?: LedgerViewMode;
	readonly onRefreshMemory: () => Promise<void>;
	readonly onJumpToFloor?: (nodeId: string, floorNo: number) => void;
	readonly onToggleStateLock?: (item: {
		readonly path: readonly string[];
		readonly value: unknown;
		readonly nextLocked: boolean;
		readonly editRevision?: number;
	}) => Promise<void>;
}

/** 王牌 ② 二维可编辑锁定台账面板：零截断列表视图 + 行实体×列属性矩阵视图（双击/行内编辑自动加锁 I12 + 出处跳楼）。 */
export const NextLedgerPanel = memo(function NextLedgerPanel({
	storyId,
	memory,
	isStreaming = false,
	defaultView = "list",
	onRefreshMemory,
	onJumpToFloor,
	onToggleStateLock,
}: NextLedgerPanelProps) {
	const toast = useToast();
	const [viewMode, setViewMode] = useState<LedgerViewMode>(defaultView);
	const [busy, setBusy] = useState(false);
	const [editKey, setEditKey] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState("");
	const [addNs, setAddNs] = useState("character");
	const [addPathText, setAddPathText] = useState("");
	const [addValueText, setAddValueText] = useState("");
	const [addLocked, setAddLocked] = useState(true);
	const [casConflict, setCasConflict] = useState<string | null>(null);
	const [errorText, setErrorText] = useState<string | null>(null);

	const items: readonly MemoryStateItem[] = memory?.state ?? [];
	const matrix = useMemo(() => buildLedgerMatrix(items), [items]);
	const editRevision = memory?.editRevision;
	const casField =
		editRevision === undefined ? {} : { expectedEditRevision: editRevision };

	const runWrite = async (fn: () => Promise<void>, fallback: string) => {
		if (!storyId || busy) return;
		setBusy(true);
		setCasConflict(null);
		setErrorText(null);
		try {
			await fn();
			await onRefreshMemory();
		} catch (err) {
			const msg = err instanceof Error ? err.message : fallback;
			if (
				isCasConflictApiError(err) ||
				(err instanceof ApiError && err.status === 409)
			) {
				setCasConflict("台账已被其他操作更新（当前视图已过期），请刷新后重试");
				toast("台账版本已更新，请刷新后重试");
			} else {
				setErrorText(msg);
				toast(msg);
			}
		} finally {
			setBusy(false);
		}
	};

	const writeState = (
		path: readonly string[],
		raw: string,
		locked: boolean,
		okMsg: string,
		onDone: () => void,
	) =>
		void runWrite(async () => {
			await api.updateMemoryState(storyId, {
				path,
				value: parseInputJsonValue(raw),
				locked,
				...casField,
			});
			onDone();
			toast(okMsg);
		}, "更新台账失败");

	const toggleLock = (item: MemoryStateItem) => {
		const nextLocked = !item.locked;
		void runWrite(async () => {
			if (onToggleStateLock) {
				await onToggleStateLock({
					path: item.path,
					value: item.value,
					nextLocked,
					editRevision,
				});
				return;
			}
			await api.updateMemoryState(storyId, {
				path: item.path,
				...(nextLocked ? { value: item.value } : {}),
				locked: nextLocked,
				...casField,
			});
			toast(nextLocked ? "已锁定为事实" : "已解除锁定");
		}, "切换台账锁定失败");
	};

	const handleAddState = () => {
		const segs = addPathText
			.split(/[./]+/)
			.map((s) => s.trim())
			.filter(Boolean);
		if (!segs.length)
			return setErrorText("请填写状态路径，例如「沈青.location」或「place」");
		if (!addValueText.trim()) return setErrorText("请填写状态值");
		writeState(
			[addNs, ...segs],
			addValueText,
			addLocked,
			addLocked ? "已新增状态并锁定" : "已新增状态",
			() => {
				setAddPathText("");
				setAddValueText("");
			},
		);
	};

	const jumpSource = (item: MemoryStateItem) => {
		if (!item.nodeId) return;
		if (onJumpToFloor) return onJumpToFloor(item.nodeId, item.floorNo);
		const sel = `[data-testid="${NEXT_TESTIDS.floorItemPrefix}${item.nodeId}"]`;
		const el =
			typeof document === "undefined" ? null : document.querySelector(sel);
		if (el && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ behavior: "smooth", block: "center" });
			return toast(`已定位至出处第 ${item.floorNo} 楼`);
		}
		toast(`出处位于第 ${item.floorNo} 楼（节点 ${item.nodeId}）`);
	};

	const saveItemEdit = (item: MemoryStateItem) =>
		writeState(item.path, editDraft, true, "已更新台账并自动锁定", () =>
			setEditKey(null),
		);

	const handleRefresh = () =>
		void runWrite(async () => {
			setCasConflict(null);
			setErrorText(null);
		}, "刷新台账失败");

	const renderJump = (item: MemoryStateItem, prefix: string) =>
		item.nodeId ? (
			<button
				type="button"
				className="next-btn next-btn-ghost"
				style={MINI_B}
				data-testid={`${NEXT_TESTIDS.ledgerSourceJumpPrefix}${item.target}`}
				onClick={() => jumpSource(item)}
			>
				{prefix}第 {item.floorNo} 楼
			</button>
		) : null;

	const renderEditor = (
		label: string,
		saveLabel: string,
		onSave: () => void,
		inputTid?: string,
		saveTid?: string,
	) => (
		<div className="next-row" style={GAP4}>
			<input
				type="text"
				className="next-input"
				style={FLEX1}
				aria-label={label}
				disabled={busy}
				value={editDraft}
				data-testid={inputTid}
				onChange={(e) => setEditDraft(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") onSave();
					else if (e.key === "Escape") setEditKey(null);
				}}
			/>
			<button
				type="button"
				className="next-btn next-btn-primary"
				disabled={busy}
				data-testid={saveTid}
				onClick={onSave}
			>
				{saveLabel}
			</button>
		</div>
	);

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.ledgerPanel}>
			<div className="next-row" style={{ ...ROW_SP, alignItems: "center" }}>
				<strong>状态与事实（{items.length}）</strong>
				<div className="next-row" style={GAP4}>
					{editRevision !== undefined ? (
						<span className="next-badge">修订 #{editRevision}</span>
					) : null}
					{(
						[
							["list", "列表", NEXT_TESTIDS.ledgerViewListBtn],
							["matrix", "矩阵", NEXT_TESTIDS.ledgerViewMatrixBtn],
						] as const
					).map(([m, label, tid]) => (
						<button
							key={m}
							type="button"
							className={
								viewMode === m ? "next-btn next-btn-primary" : "next-btn"
							}
							aria-pressed={viewMode === m}
							data-testid={tid}
							onClick={() => setViewMode(m)}
						>
							{label}
						</button>
					))}
				</div>
			</div>
			{isStreaming ? (
				<div
					className="next-badge next-badge-accent"
					data-testid={NEXT_TESTIDS.workbenchLockNotice}
				>
					流式期间允许修改锁定项，本轮落定后生效
				</div>
			) : null}
			{casConflict ? (
				<div
					role="alert"
					className="next-card next-row"
					style={{ ...ROW_SP, padding: "8px 10px", borderColor: "var(--bad)" }}
					data-testid={NEXT_TESTIDS.ledgerCasAlert}
				>
					<span>{casConflict}</span>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy}
						data-testid={NEXT_TESTIDS.ledgerCasRefreshBtn}
						onClick={handleRefresh}
					>
						刷新台账
					</button>
				</div>
			) : null}
			{errorText ? (
				<p className="next-muted" role="alert" style={{ color: "var(--bad)" }}>
					{errorText}
				</p>
			) : null}

			<div className="next-card next-stack" style={CARD_S}>
				<strong style={{ fontSize: "12px" }}>新增状态项</strong>
				<div className="next-row">
					<select
						className="next-select"
						style={{ width: "92px" }}
						aria-label="状态分类"
						disabled={busy}
						value={addNs}
						data-testid={NEXT_TESTIDS.ledgerAddNsSelect}
						onChange={(e) => setAddNs(e.target.value)}
					>
						{ADD_NAMESPACE_OPTIONS.map((o) => (
							<option key={o.id} value={o.id}>
								{o.label}
							</option>
						))}
					</select>
					<input
						type="text"
						className="next-input"
						style={FLEX1}
						aria-label="状态路径"
						placeholder="例如：沈青.location"
						disabled={busy}
						value={addPathText}
						data-testid={NEXT_TESTIDS.ledgerAddPathInput}
						onChange={(e) => setAddPathText(e.target.value)}
					/>
				</div>
				<div className="next-row">
					<input
						type="text"
						className="next-input"
						style={FLEX1}
						aria-label="状态值"
						placeholder="填写当前值，例如：茶馆二楼"
						disabled={busy}
						value={addValueText}
						data-testid={NEXT_TESTIDS.ledgerAddValueInput}
						onChange={(e) => setAddValueText(e.target.value)}
					/>
					<label className="next-row" style={{ ...GAP4, cursor: "pointer" }}>
						<input
							type="checkbox"
							checked={addLocked}
							disabled={busy}
							data-testid={NEXT_TESTIDS.ledgerAddLockCheck}
							onChange={(e) => setAddLocked(e.target.checked)}
						/>
						<span className="next-muted">锁定</span>
					</label>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy}
						data-testid={NEXT_TESTIDS.ledgerAddSubmitBtn}
						onClick={handleAddState}
					>
						新增
					</button>
				</div>
			</div>

			{items.length === 0 ? (
				<p className="next-muted">暂无状态记录</p>
			) : viewMode === "matrix" ? (
				<div
					className="next-card"
					style={{ padding: "8px", overflowX: "auto" }}
				>
					<div className="next-muted" style={{ marginBottom: "6px" }}>
						双击单元格行内编辑并自动加锁（I12）；点击楼号跳回原文出处。
					</div>
					<table
						data-testid={NEXT_TESTIDS.ledgerMatrixTable}
						style={{
							width: "100%",
							borderCollapse: "collapse",
							fontSize: "var(--t-xs)",
						}}
					>
						<thead>
							<tr>
								<th style={TH_S}>实体</th>
								{matrix.slots.map((s) => (
									<th key={s} style={TH_S}>
										{s}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{matrix.rows.map((row) => (
								<tr key={row.entity}>
									<th
										scope="row"
										style={{ ...TD_S, textAlign: "left", fontWeight: 600 }}
									>
										{row.entity}
									</th>
									{matrix.slots.map((slot) => {
										const item = row.cells.get(slot);
										if (!item) {
											const key = `empty:${row.entity}::${slot}`;
											const segs = slot.split(".").filter(Boolean);
											const path =
												row.namespace === row.entity
													? [row.namespace, ...segs]
													: [row.namespace, row.entity, ...segs];
											return (
												<td
													key={key}
													style={{ ...TD_S, color: "var(--muted)" }}
													onDoubleClick={() => {
														setEditKey(key);
														setEditDraft("");
													}}
												>
													{editKey === key ? (
														renderEditor(
															`新增 ${row.entity}.${slot}`,
															"存",
															() =>
																editDraft.trim()
																	? writeState(
																			path,
																			editDraft,
																			true,
																			`已写入 ${row.entity}.${slot} 并锁定`,
																			() => setEditKey(null),
																		)
																	: setEditKey(null),
														)
													) : (
														<span title="双击补填并锁定">—</span>
													)}
												</td>
											);
										}
										return (
											<td
												key={item.target}
												data-testid={`${NEXT_TESTIDS.ledgerMatrixCellPrefix}${item.target}`}
												data-locked={item.locked ? "true" : "false"}
												style={{
													...TD_S,
													background: item.locked
														? "var(--cinnabar-wash)"
														: undefined,
												}}
												onDoubleClick={() => {
													setEditKey(item.target);
													setEditDraft(formatEditableValue(item.value));
												}}
											>
												{editKey === item.target ? (
													renderEditor(
														`编辑 ${row.entity}.${slot}`,
														"锁存",
														() => saveItemEdit(item),
														`${NEXT_TESTIDS.ledgerMatrixInputPrefix}${item.target}`,
														`${NEXT_TESTIDS.ledgerMatrixSavePrefix}${item.target}`,
													)
												) : (
													<div className="next-stack" style={GAP4}>
														<LedgerValue value={item.value} />
														<div className="next-row" style={GAP4}>
															<button
																type="button"
																className="next-btn next-btn-ghost"
																style={MINI_B}
																disabled={busy}
																data-testid={`${NEXT_TESTIDS.ledgerLockBtnPrefix}${item.target}`}
																onClick={() => toggleLock(item)}
															>
																{item.locked ? "已锁" : "锁定"}
															</button>
															{renderJump(item, "")}
														</div>
													</div>
												)}
											</td>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				items.map((item) => {
					const editing = editKey === item.target;
					return (
						<div
							key={item.target}
							className="next-card next-stack"
							style={CARD_S}
							data-testid={`${NEXT_TESTIDS.ledgerRowPrefix}${item.target}`}
						>
							<div className="next-row" style={ROW_SP}>
								<div style={{ minWidth: 0, flex: 1 }}>
									<div>
										<strong>{item.item}</strong>：
										<LedgerValue value={item.value} />
									</div>
									<div className="next-row next-muted" style={GAP4}>
										<span>
											{item.path.join(" / ")} ·{" "}
											{item.locked ? "已锁定" : "自动维护"}
										</span>
										{renderJump(item, "出处：")}
									</div>
								</div>
								<div className="next-row" style={{ flexShrink: 0 }}>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.ledgerEditBtnPrefix}${item.target}`}
										onClick={() => {
											if (editing) return setEditKey(null);
											setEditKey(item.target);
											setEditDraft(formatEditableValue(item.value));
										}}
									>
										{editing ? "取消" : "修改"}
									</button>
									<button
										type="button"
										className={
											item.locked ? "next-btn next-btn-primary" : "next-btn"
										}
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.ledgerLockBtnPrefix}${item.target}`}
										onClick={() => toggleLock(item)}
									>
										{item.locked ? "解锁" : "锁定"}
									</button>
								</div>
							</div>
							{editing
								? renderEditor(
										`修改 ${item.item}`,
										"保存并锁定",
										() => saveItemEdit(item),
										`${NEXT_TESTIDS.ledgerEditInputPrefix}${item.target}`,
										`${NEXT_TESTIDS.ledgerEditSavePrefix}${item.target}`,
									)
								: null}
						</div>
					);
				})
			)}
		</div>
	);
});
