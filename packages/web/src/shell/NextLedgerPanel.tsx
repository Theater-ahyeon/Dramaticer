import type { MemoryStateItem, StoryMemoryView } from "@dramaticer/protocol";
import { memo, useState } from "react";
import { ApiError, api, isCasConflictApiError } from "../api";
import { LedgerValue } from "../components/ledger/LedgerValue";
import { useToast } from "../lib/toast";
import {
	ADD_NAMESPACE_OPTIONS,
	formatEditableValue,
	parseInputJsonValue,
} from "./next-aces-helpers";
import { NEXT_TESTIDS } from "./testids";

export interface NextLedgerPanelProps {
	readonly storyId: string;
	readonly memory: StoryMemoryView | null;
	readonly isStreaming?: boolean;
	readonly onRefreshMemory: () => Promise<void>;
	readonly onToggleStateLock?: (item: {
		readonly path: readonly string[];
		readonly value: unknown;
		readonly nextLocked: boolean;
		readonly editRevision?: number;
	}) => Promise<void>;
}

/** W1-M3 原生可写台账面板：支持内联新增/修改、玩家锁定切换与版本冲突刷新提示。 */
export const NextLedgerPanel = memo(function NextLedgerPanel({
	storyId,
	memory,
	isStreaming = false,
	onRefreshMemory,
	onToggleStateLock,
}: NextLedgerPanelProps) {
	const toast = useToast();
	const [busy, setBusy] = useState(false);
	const [editingTarget, setEditingTarget] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState("");
	const [addNs, setAddNs] = useState<string>("character");
	const [addPathText, setAddPathText] = useState("");
	const [addValueText, setAddValueText] = useState("");
	const [addLocked, setAddLocked] = useState(true);
	const [casConflict, setCasConflict] = useState<string | null>(null);
	const [errorText, setErrorText] = useState<string | null>(null);

	const items: readonly MemoryStateItem[] = memory?.state ?? [];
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

	const handleToggleLock = (item: MemoryStateItem) => {
		const nextLocked = !item.locked;
		return runWrite(async () => {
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

	const handleSaveEdit = (item: MemoryStateItem) =>
		runWrite(async () => {
			await api.updateMemoryState(storyId, {
				path: item.path,
				value: parseInputJsonValue(editDraft),
				locked: true,
				...casField,
			});
			setEditingTarget(null);
			toast("已更新台账并锁定");
		}, "更新台账失败");

	const handleAddState = () => {
		const segments = addPathText
			.split(/[./]+/)
			.map((s) => s.trim())
			.filter(Boolean);
		if (!segments.length)
			return setErrorText("请填写状态路径，例如「沈青.location」或「place」");
		if (!addValueText.trim()) return setErrorText("请填写状态值");
		return runWrite(async () => {
			await api.updateMemoryState(storyId, {
				path: [addNs, ...segments],
				value: parseInputJsonValue(addValueText),
				locked: addLocked,
				...casField,
			});
			setAddPathText("");
			setAddValueText("");
			toast(addLocked ? "已新增状态并锁定" : "已新增状态");
		}, "新增台账状态失败");
	};

	const handleRefresh = async () => {
		setBusy(true);
		try {
			await onRefreshMemory();
			setCasConflict(null);
			setErrorText(null);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.ledgerPanel}>
			<div
				className="next-row"
				style={{ justifyContent: "space-between", alignItems: "center" }}
			>
				<strong>状态与事实（{items.length}）</strong>
				{editRevision !== undefined ? (
					<span className="next-badge">修订 #{editRevision}</span>
				) : null}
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
					style={{
						justifyContent: "space-between",
						padding: "8px 10px",
						borderColor: "var(--bad)",
					}}
					data-testid={NEXT_TESTIDS.ledgerCasAlert}
				>
					<span>{casConflict}</span>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy}
						data-testid={NEXT_TESTIDS.ledgerCasRefreshBtn}
						onClick={() => void handleRefresh()}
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

			<div className="next-card next-stack" style={{ padding: "8px 10px" }}>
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
						{ADD_NAMESPACE_OPTIONS.map((opt) => (
							<option key={opt.id} value={opt.id}>
								{opt.label}
							</option>
						))}
					</select>
					<input
						type="text"
						className="next-input"
						style={{ flex: 1 }}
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
						style={{ flex: 1 }}
						aria-label="状态值"
						placeholder="填写当前值，例如：茶馆二楼"
						disabled={busy}
						value={addValueText}
						data-testid={NEXT_TESTIDS.ledgerAddValueInput}
						onChange={(e) => setAddValueText(e.target.value)}
					/>
					<label className="next-row" style={{ gap: "4px", cursor: "pointer" }}>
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
						onClick={() => void handleAddState()}
					>
						新增
					</button>
				</div>
			</div>

			{items.length > 0 ? (
				items.slice(0, 30).map((item) => {
					const isEditing = editingTarget === item.target;
					return (
						<div
							key={item.target}
							className="next-card next-stack"
							style={{ padding: "8px 10px", gap: "6px" }}
							data-testid={`${NEXT_TESTIDS.ledgerRowPrefix}${item.target}`}
						>
							<div
								className="next-row"
								style={{ justifyContent: "space-between", gap: "8px" }}
							>
								<div style={{ minWidth: 0, flex: 1 }}>
									<div>
										<strong>{item.item}</strong>：
										<LedgerValue value={item.value} />
									</div>
									<div className="next-muted">
										{item.path.join(" / ")} ·{" "}
										{item.locked ? "已锁定" : "自动维护"}
									</div>
								</div>
								<div className="next-row" style={{ flexShrink: 0 }}>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.ledgerEditBtnPrefix}${item.target}`}
										onClick={() => {
											if (isEditing) setEditingTarget(null);
											else {
												setEditingTarget(item.target);
												setEditDraft(formatEditableValue(item.value));
											}
										}}
									>
										{isEditing ? "取消" : "修改"}
									</button>
									<button
										type="button"
										className={
											item.locked ? "next-btn next-btn-primary" : "next-btn"
										}
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.ledgerLockBtnPrefix}${item.target}`}
										onClick={() => void handleToggleLock(item)}
									>
										{item.locked ? "解锁" : "锁定"}
									</button>
								</div>
							</div>
							{isEditing ? (
								<div className="next-row">
									<input
										type="text"
										className="next-input"
										style={{ flex: 1 }}
										aria-label={`修改 ${item.item}`}
										disabled={busy}
										value={editDraft}
										data-testid={`${NEXT_TESTIDS.ledgerEditInputPrefix}${item.target}`}
										onChange={(e) => setEditDraft(e.target.value)}
									/>
									<button
										type="button"
										className="next-btn next-btn-primary"
										disabled={busy}
										data-testid={`${NEXT_TESTIDS.ledgerEditSavePrefix}${item.target}`}
										onClick={() => void handleSaveEdit(item)}
									>
										保存并锁定
									</button>
								</div>
							) : null}
						</div>
					);
				})
			) : (
				<p className="next-muted">暂无状态记录</p>
			)}
		</div>
	);
});
