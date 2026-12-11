import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type { JsonValue, MemoryStateItem } from "@dramaticer/protocol";
import { useState } from "react";
import { api } from "../api";
import {
	localizeDisplayValue,
	localizeFieldName,
	localizeOwnerPath,
} from "./memory-localize";
import {
	emitStoryMutated,
	errorText,
	isImeComposing,
	showValue,
	useToast,
} from "./ui";

function formatStateValue(item: MemoryStateItem): string {
	return showValue(
		localizeDisplayValue(
			item.valueLabel !== undefined ? item.valueLabel : item.value,
		),
	);
}

/** 台账字段锁定、就地改值与人工覆盖还原列表（零 LLM）。 */
export function LedgerFieldLocks({
	storyId,
	stateItems,
	onReload,
}: {
	readonly storyId: string;
	readonly stateItems: readonly MemoryStateItem[];
	readonly onReload: () => Promise<void>;
}) {
	const toast = useToast();
	const [onlyLockedOrEdited, setOnlyLockedOrEdited] = useState(false);
	const [editingTarget, setEditingTarget] = useState<string | null>(null);
	const [fieldDraft, setFieldDraft] = useState("");
	const [fieldBusy, setFieldBusy] = useState<string | null>(null);

	if (stateItems.length === 0) return null;

	const visibleFields = onlyLockedOrEdited
		? stateItems.filter((item) => item.locked || item.source === "player")
		: stateItems;

	const mutateField = async (
		target: string,
		work: () => Promise<unknown>,
		okText: string,
	) => {
		setFieldBusy(target);
		try {
			await work();
			toast(okText);
			await onReload();
			emitStoryMutated(storyId);
			return true;
		} catch (error) {
			toast(errorText(error));
			return false;
		} finally {
			setFieldBusy(null);
		}
	};

	const commitFieldEdit = (item: MemoryStateItem) => {
		const parsed = parseLocalizedLedgerValue(
			fieldDraft,
			item.path,
			item.value,
		) as JsonValue;
		void mutateField(
			item.target,
			() => api.updateMemoryState(storyId, { path: item.path, value: parsed }),
			"已更新字段并锁定",
		).then((ok) => {
			if (ok) setEditingTarget(null);
		});
	};

	const revertFieldOverride = (item: MemoryStateItem) => {
		const prevAuto = [...item.history]
			.reverse()
			.find((ver) => ver.source !== "player");
		void mutateField(
			item.target,
			async () => {
				if (prevAuto !== undefined) {
					await api.updateMemoryState(storyId, {
						path: item.path,
						locked: false,
						value: prevAuto.value,
					});
				} else {
					await api.updateMemoryState(storyId, {
						path: item.path,
						locked: false,
					});
				}
			},
			prevAuto !== undefined ? "已恢复到自动记录取值并解锁" : "已解除覆盖锁定",
		);
	};

	return (
		<div className="bounds-locks-box" data-testid="ledger-field-locks">
			<div className="bounds-head">
				<div>
					<h4 className="bounds-title">字段锁定与人工覆盖</h4>
					<p className="muted bounds-desc">
						点击任意字段行即可就地改值、切换锁定或恢复自动记录。
					</p>
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-pressed={onlyLockedOrEdited}
					onClick={() => setOnlyLockedOrEdited((v) => !v)}
				>
					{onlyLockedOrEdited ? "显示全部字段" : "仅看已锁定 / 已改"}
				</button>
			</div>
			{visibleFields.length === 0 ? (
				<p className="muted bounds-empty-msg">当前没有已锁定或已改写的字段。</p>
			) : (
				<ul className="bounds-lock-list">
					{visibleFields.map((item) => {
						const isEditing = editingTarget === item.target;
						const isBusy = fieldBusy === item.target;
						const label = `${item.ownerLabel ?? localizeOwnerPath(item.path)} · ${localizeFieldName(item.itemLabel ?? item.item)}`;
						return (
							<li key={item.target} className="bounds-lock-row">
								<div className="bounds-lock-main">
									<span className="bounds-lock-label">{label}</span>
									{isEditing ? (
										<form
											className="bounds-lock-edit"
											onSubmit={(event) => {
												event.preventDefault();
												commitFieldEdit(item);
											}}
										>
											<input
												type="text"
												className="v4in"
												aria-label={`修改 ${label}`}
												value={fieldDraft}
												disabled={isBusy}
												onChange={(event) => setFieldDraft(event.target.value)}
												onKeyDown={(event) => {
													if (isImeComposing(event)) return;
													if (event.key === "Escape") {
														event.preventDefault();
														setEditingTarget(null);
													}
												}}
											/>
											<button
												type="submit"
												className="btn gold sm"
												disabled={isBusy}
											>
												保存
											</button>
											<button
												type="button"
												className="btn ghost sm"
												disabled={isBusy}
												onClick={() => setEditingTarget(null)}
											>
												取消
											</button>
										</form>
									) : (
										<button
											type="button"
											className="bounds-lock-val-btn"
											disabled={isBusy}
											title="点击就地修改该字段"
											onClick={() => {
												setEditingTarget(item.target);
												setFieldDraft(formatStateValue(item));
											}}
										>
											<span>{formatStateValue(item)}</span>
										</button>
									)}
								</div>
								<div className="bounds-lock-acts">
									<span className={`pill ${item.locked ? "gold" : "mute"}`}>
										{item.locked
											? "已锁定"
											: item.source === "player"
												? "你改的"
												: "自动"}
									</span>
									<button
										type="button"
										className="btn ghost sm"
										disabled={isBusy}
										aria-pressed={item.locked}
										onClick={() =>
											void mutateField(
												item.target,
												() =>
													item.locked
														? api.updateMemoryState(storyId, {
																path: item.path,
																locked: false,
															})
														: api.updateMemoryState(storyId, {
																path: item.path,
																value: item.value,
															}),
												item.locked ? "已解锁该字段" : "已锁定该字段",
											)
										}
									>
										{item.locked ? "解锁" : "锁定"}
									</button>
									{item.locked || item.source === "player" ? (
										<button
											type="button"
											className="btn ghost sm"
											disabled={isBusy}
											onClick={() => revertFieldOverride(item)}
										>
											恢复覆盖
										</button>
									) : null}
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
