import type {
	WritingPresetDetailDto,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { PresetComparePanel } from "./PresetComparePanel";
import { PresetEditForm } from "./PresetEditForm";
import {
	type PresetEditorDraft,
	applyPresetDraftToRawJson,
	createPresetEditorDraft,
	isPresetDraftDirty,
	parsePresetForEditor,
	validatePresetEditorDraft,
} from "./preset-editor-model";
import { errorText, isImeComposing } from "./ui";

export type PresetDrawerMode = "edit" | "compare";

export interface PresetDetailDrawerProps {
	readonly open: boolean;
	readonly mode: PresetDrawerMode;
	readonly presets: readonly WritingPresetDto[];
	readonly activePresetId: string | null;
	readonly compareLeftId: string | null;
	readonly compareRightId: string | null;
	readonly detailCache: Readonly<Record<string, WritingPresetDetailDto>>;
	readonly loadingIds: ReadonlySet<string>;
	readonly onRequestDetail: (presetId: string) => void;
	readonly onModeChange: (mode: PresetDrawerMode) => void;
	readonly onCompareChange: (leftId: string, rightId: string) => void;
	readonly onSave: (
		presetId: string,
		patch: { readonly name: string; readonly rawJson: string },
	) => Promise<WritingPresetDetailDto | null>;
	readonly onClose: () => void;
}

export interface PresetSaveFeedbackState {
	readonly saveNotice: string | null;
	readonly saveError: string | null;
	readonly confirmDiscard: boolean;
}

export const INITIAL_PRESET_SAVE_FEEDBACK: PresetSaveFeedbackState = {
	saveNotice: null,
	saveError: null,
	confirmDiscard: false,
};

/** 仅在切换预设或开关抽屉时清空保存反馈，避免保存刷新 detailCache 冲掉「已保存修改」提示。 */
export function resolvePresetFeedbackReset(
	prev: { readonly open: boolean; readonly activePresetId: string | null },
	next: { readonly open: boolean; readonly activePresetId: string | null },
	current: PresetSaveFeedbackState,
): PresetSaveFeedbackState {
	if (prev.open === next.open && prev.activePresetId === next.activePresetId) {
		return current;
	}
	return INITIAL_PRESET_SAVE_FEEDBACK;
}

/** 预设详情抽屉：负责焦点还原、Esc 保护、编辑保存与双预设对比视图切换。 */
export function PresetDetailDrawer({
	open,
	mode,
	presets,
	activePresetId,
	compareLeftId,
	compareRightId,
	detailCache,
	loadingIds,
	onRequestDetail,
	onModeChange,
	onCompareChange,
	onSave,
	onClose,
}: PresetDetailDrawerProps) {
	const drawerRef = useRef<HTMLElement | null>(null);
	const closeBtnRef = useRef<HTMLButtonElement | null>(null);
	const prevFocusRef = useRef<HTMLElement | null>(null);

	const activeDetail =
		activePresetId !== null ? (detailCache[activePresetId] ?? null) : null;
	const parsedActive = useMemo(
		() =>
			activeDetail !== null ? parsePresetForEditor(activeDetail.rawJson) : null,
		[activeDetail],
	);
	const initialDraft = useMemo(
		() =>
			activeDetail !== null && parsedActive?.ok
				? createPresetEditorDraft(activeDetail.name, parsedActive.model)
				: null,
		[activeDetail, parsedActive],
	);

	const [draftState, setDraftState] = useState<{
		readonly source: PresetEditorDraft | null;
		readonly value: PresetEditorDraft | null;
	}>(() => ({ source: initialDraft, value: initialDraft }));
	const draft =
		draftState.source === initialDraft ? draftState.value : initialDraft;
	const setDraft = (next: PresetEditorDraft | null) =>
		setDraftState({ source: initialDraft, value: next });
	const [saving, setSaving] = useState(false);
	const [feedback, setFeedback] = useState<PresetSaveFeedbackState>(
		INITIAL_PRESET_SAVE_FEEDBACK,
	);
	const scopeRef = useRef({ open, activePresetId });
	const { saveNotice, saveError, confirmDiscard } = feedback;
	const setSaveNotice = (next: string | null) =>
		setFeedback((prev) => ({ ...prev, saveNotice: next }));
	const setSaveError = (next: string | null) =>
		setFeedback((prev) => ({ ...prev, saveError: next }));
	const setConfirmDiscard = (next: boolean) =>
		setFeedback((prev) => ({ ...prev, confirmDiscard: next }));

	useEffect(() => {
		const nextScope = { open, activePresetId };
		const prevScope = scopeRef.current;
		scopeRef.current = nextScope;
		setFeedback((prev) =>
			resolvePresetFeedbackReset(prevScope, nextScope, prev),
		);
	}, [activePresetId, open]);

	useEffect(() => {
		if (!open) return;
		const need =
			mode === "edit" ? [activePresetId] : [compareLeftId, compareRightId];
		for (const id of need) {
			if (id !== null && detailCache[id] === undefined) onRequestDetail(id);
		}
	}, [
		open,
		mode,
		activePresetId,
		compareLeftId,
		compareRightId,
		detailCache,
		onRequestDetail,
	]);

	// 开板移入焦点，关板或卸载时还原焦点。
	useEffect(() => {
		if (!open) return;
		if (
			typeof document !== "undefined" &&
			document.activeElement instanceof HTMLElement
		) {
			prevFocusRef.current = document.activeElement;
		}
		(closeBtnRef.current ?? drawerRef.current)?.focus({ preventScroll: true });
		return () => {
			const prev = prevFocusRef.current;
			prevFocusRef.current = null;
			if (prev?.isConnected && typeof prev.focus === "function") {
				prev.focus({ preventScroll: true });
			}
		};
	}, [open]);

	const dirty =
		mode === "edit" && initialDraft !== null && draft !== null
			? isPresetDraftDirty(initialDraft, draft)
			: false;
	const validation = useMemo(
		() => (draft !== null ? validatePresetEditorDraft(draft) : null),
		[draft],
	);

	const requestClose = () => {
		if (saving) return;
		if (dirty && !confirmDiscard) {
			setConfirmDiscard(true);
			return;
		}
		setConfirmDiscard(false);
		onClose();
	};

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				isImeComposing(event) ||
				event.defaultPrevented ||
				event.key !== "Escape"
			) {
				return;
			}
			event.preventDefault();
			if (saving) return;
			if (dirty && !confirmDiscard) {
				setFeedback((prev) => ({ ...prev, confirmDiscard: true }));
				return;
			}
			setFeedback((prev) => ({ ...prev, confirmDiscard: false }));
			onClose();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, saving, dirty, confirmDiscard, onClose]);

	if (!open) return null;

	const activeModel = parsedActive?.ok ? parsedActive.model : null;

	const handleSave = async () => {
		if (
			activeDetail === null ||
			activeModel === null ||
			initialDraft === null ||
			draft === null ||
			validation === null ||
			!validation.valid ||
			saving
		) {
			return;
		}
		setSaving(true);
		setSaveError(null);
		setSaveNotice(null);
		try {
			const nextRawJson = applyPresetDraftToRawJson(
				activeDetail.rawJson,
				activeModel,
				initialDraft,
				draft,
			);
			const saved = await onSave(activeDetail.id, {
				name: draft.name.trim(),
				rawJson: nextRawJson,
			});
			if (
				saved !== null &&
				scopeRef.current.open &&
				scopeRef.current.activePresetId === activeDetail.id
			) {
				setFeedback({
					saveNotice: "已保存修改",
					saveError: null,
					confirmDiscard: false,
				});
			}
		} catch (error) {
			setSaveError(errorText(error));
		} finally {
			setSaving(false);
		}
	};

	return (
		<>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理 */}
			<div className="inspscrim" aria-hidden="true" onClick={requestClose} />
			<aside
				ref={drawerRef}
				tabIndex={-1}
				className="inspector preset-drawer"
				// biome-ignore lint/a11y/useSemanticElements: 侧滑抽屉按状态挂载
				role="dialog"
				aria-modal="true"
				aria-label={mode === "edit" ? "预设详情与编辑" : "预设差异对比"}
				data-testid="preset-detail-drawer"
			>
				<header className="preset-drawer-head">
					<div className="preset-drawer-title">
						<h2>{mode === "edit" ? "预设详情" : "对比预设"}</h2>
						{dirty ? (
							<span className="preset-badge" data-testid="preset-dirty-badge">
								未保存
							</span>
						) : null}
					</div>
					<div className="preset-drawer-head-ops">
						{presets.length >= 2 ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() =>
									onModeChange(mode === "edit" ? "compare" : "edit")
								}
							>
								{mode === "edit" ? "对比预设" : "返回编辑"}
							</button>
						) : null}
						<button
							ref={closeBtnRef}
							type="button"
							className="btn ghost sm"
							onClick={requestClose}
						>
							关闭
						</button>
					</div>
				</header>

				{confirmDiscard ? (
					<div className="preset-discard-bar" role="alert">
						<span>当前有未保存修改，确定放弃并关闭吗？</span>
						<div className="preset-drawer-head-ops">
							<button
								type="button"
								className="btn sm danger-text"
								onClick={() => {
									setConfirmDiscard(false);
									onClose();
								}}
							>
								放弃并关闭
							</button>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setConfirmDiscard(false)}
							>
								继续编辑
							</button>
						</div>
					</div>
				) : null}

				{mode === "compare" ? (
					<PresetComparePanel
						presets={presets}
						leftId={compareLeftId}
						rightId={compareRightId}
						leftDetail={
							compareLeftId !== null
								? (detailCache[compareLeftId] ?? null)
								: null
						}
						rightDetail={
							compareRightId !== null
								? (detailCache[compareRightId] ?? null)
								: null
						}
						onCompareChange={onCompareChange}
					/>
				) : (
					<div className="preset-drawer-body">
						{activePresetId === null ? (
							<p className="muted">请先从列表中选择一个预设。</p>
						) : activeDetail === null ? (
							<p className="muted">
								{loadingIds.has(activePresetId)
									? "正在读取预设详情…"
									: "未能加载预设详情。"}
							</p>
						) : parsedActive !== null && !parsedActive.ok ? (
							<div className="v4err" role="alert">
								{parsedActive.error}
							</div>
						) : draft !== null &&
							activeModel !== null &&
							validation !== null ? (
							<PresetEditForm
								key={activeDetail.id}
								model={activeModel}
								draft={draft}
								validation={validation}
								dirty={dirty}
								saving={saving}
								saveError={saveError}
								saveNotice={saveNotice}
								onChange={(next) => {
									setSaveNotice(null);
									setDraft(next);
								}}
								onReset={() => {
									setDraft(initialDraft);
									setSaveError(null);
									setSaveNotice(null);
									setConfirmDiscard(false);
								}}
								onSave={() => void handleSave()}
							/>
						) : null}
					</div>
				)}
			</aside>
		</>
	);
}
