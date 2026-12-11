import { useEffect, useMemo, useState } from "react";
import {
	rejoinPreservedMeta,
	splitPreservedMeta,
} from "../../lib/floor-edit-prose";
import { isImeComposing } from "../../lib/ui-helpers";

export interface FloorEditModalProps {
	readonly mode: "swipe" | "edit";
	readonly currentRaw?: string;
	readonly isUserFloor?: boolean;
	readonly saving: boolean;
	readonly onClose: () => void;
	readonly onSubmitText: (
		rawText: string,
		options?: { readonly regenerateAfter?: boolean },
	) => Promise<void> | void;
	readonly canRegenerateAfter?: boolean;
}

/**
 * 整楼编辑 / 新增候选弹窗：
 * - 含隐藏标签块（`<thinking>`、`<UpdateVariable>` 等）时默认只展示「纯净正文」，保存时无损还原隐藏块；
 * - 编辑用户楼层时主操作一键「保存并重新生成」，省去手动再点「生成回复」的步骤（严守 I4 新建兄弟节点）。
 */
export function FloorEditModal({
	mode,
	currentRaw = "",
	isUserFloor = false,
	saving,
	onClose,
	onSubmitText,
	canRegenerateAfter = false,
}: FloorEditModalProps) {
	const split = useMemo(() => splitPreservedMeta(currentRaw), [currentRaw]);
	const hasMeta = mode === "edit" && !isUserFloor && split.hasPreservedMeta;
	const [editView, setEditView] = useState<"clean" | "raw">(() =>
		hasMeta ? "clean" : "raw",
	);
	const [draft, setDraft] = useState<string>(() =>
		mode === "edit" ? (hasMeta ? split.prose : currentRaw) : "",
	);

	useEffect(() => {
		if (mode === "swipe") {
			setEditView("raw");
			setDraft("");
			return;
		}
		if (hasMeta) {
			setEditView("clean");
			setDraft(split.prose);
		} else {
			setEditView("raw");
			setDraft(currentRaw);
		}
	}, [mode, hasMeta, split.prose, currentRaw]);

	const switchEditView = (next: "clean" | "raw") => {
		if (next === editView) return;
		if (next === "raw") {
			setDraft(rejoinPreservedMeta(split, draft));
		} else {
			setDraft(splitPreservedMeta(draft).prose);
		}
		setEditView(next);
	};

	const buildFinalRaw = (): string => {
		if (mode === "edit" && hasMeta && editView === "clean") {
			return rejoinPreservedMeta(split, draft);
		}
		return draft;
	};

	const showRegenCta = mode === "edit" && isUserFloor && canRegenerateAfter;

	const triggerSave = (regenerateAfter: boolean) => {
		if (saving || draft.trim() === "") return;
		void onSubmitText(buildFinalRaw(), { regenerateAfter });
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在外层监听处理
		<div
			className="scrim"
			onClick={(event) => {
				if (event.target === event.currentTarget && !saving) {
					onClose();
				}
			}}
		>
			<dialog
				open
				className="dialog candidate-dialog"
				data-testid="floor-edit-modal"
				aria-label={mode === "edit" ? "整楼编辑" : "新增候选"}
			>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						triggerSave(showRegenCta);
					}}
				>
					<header className="candidate-head">
						<h2>{mode === "edit" ? "整楼编辑" : "新增候选"}</h2>
						<button
							type="button"
							className="btn ghost sm"
							disabled={saving}
							onClick={onClose}
						>
							取消
						</button>
					</header>
					<p className="muted">
						{mode === "edit"
							? showRegenCta
								? "保留原楼层不变，保存新版本并可立即为修改后的内容生成新回复。"
								: "保留原楼层不变，写一版替换后的兄弟楼层并切换过去。"
							: "在同一位置写一版新的候选内容，原版本保留在候选列表中。"}
					</p>
					{hasMeta ? (
						<div className="edit-mode-bar">
							<fieldset className="edit-mode-tabs" aria-label="编辑视图模式">
								<button
									type="button"
									className="btn ghost sm"
									aria-pressed={editView === "clean"}
									disabled={saving}
									onClick={() => switchEditView("clean")}
								>
									纯净正文
								</button>
								<button
									type="button"
									className="btn ghost sm"
									aria-pressed={editView === "raw"}
									disabled={saving}
									onClick={() => switchEditView("raw")}
								>
									完整原文（含标签）
								</button>
							</fieldset>
							{editView === "clean" ? (
								<span className="muted" style={{ fontSize: 12 }}>
									已自动保护 {split.hiddenBlockCount}{" "}
									段隐藏标签块，保存时无损保留
								</span>
							) : null}
						</div>
					) : null}
					<textarea
						// biome-ignore lint/a11y/noAutofocus: 弹窗打开即聚焦编辑正文
						autoFocus
						className="v4in candidate-textarea"
						rows={8}
						aria-label={mode === "edit" ? "编辑后的楼层正文" : "新候选正文"}
						placeholder="输入候选正文…"
						value={draft}
						disabled={saving}
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (isImeComposing(event) || event.keyCode === 229) return;
							if (
								(event.ctrlKey || event.metaKey) &&
								event.key === "Enter" &&
								draft.trim() !== ""
							) {
								event.preventDefault();
								triggerSave(showRegenCta);
							} else if (event.key === "Escape" && !saving) {
								event.preventDefault();
								event.stopPropagation();
								onClose();
							}
						}}
					/>
					<footer className="candidate-foot">
						<button
							type="button"
							className="btn ghost sm"
							disabled={saving}
							onClick={onClose}
						>
							取消
						</button>
						{showRegenCta ? (
							<>
								<button
									type="button"
									className="btn sm"
									disabled={saving || draft.trim() === ""}
									onClick={() => triggerSave(false)}
								>
									仅保存修改
								</button>
								<button
									type="submit"
									className="btn gold sm"
									data-testid="edit-save-and-regen"
									disabled={saving || draft.trim() === ""}
								>
									{saving ? "保存中…" : "保存并重新生成"}
								</button>
							</>
						) : (
							<button
								type="submit"
								className="btn gold sm"
								disabled={saving || draft.trim() === ""}
							>
								{saving
									? "保存中…"
									: mode === "edit"
										? "保存编辑版本"
										: "保存为新候选"}
							</button>
						)}
					</footer>
				</form>
			</dialog>
		</div>
	);
}
