import type {
	ImportStPersonaPreviewItem,
	ImportStPersonasResponse,
} from "@dramaticer/protocol";
import { isImeComposing } from "./ui";

const ACTION_LABELS: Readonly<
	Record<ImportStPersonaPreviewItem["action"], string>
> = {
	create: "新增",
	rename: "重名另存",
	overwrite: "覆盖更新",
	skip: "跳过",
};

export interface PendingStImport {
	readonly fileName: string;
	readonly rawJson: string;
	readonly preview: ImportStPersonasResponse;
}

export interface PersonaDraft {
	readonly mode: "create" | string;
	readonly name: string;
	readonly roleSlot: string;
	readonly description: string;
}

/** 格式化 ST `personas.json` 导入结果或预览摘要文案。 */
export function formatPersonaImportSummary(
	res: ImportStPersonasResponse,
): string {
	if (res.dryRun) {
		const parts = [`解析到 ${res.totalParsed} 条人设`];
		if (res.created > 0) parts.push(`预计新增 ${res.created} 条`);
		if (res.renamed > 0) parts.push(`重名另存 ${res.renamed} 条`);
		if (res.overwritten > 0) parts.push(`覆盖 ${res.overwritten} 条`);
		if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 条`);
		if (res.imported === 0 && res.skipped === 0) parts.push("没有可导入条目");
		return parts.join(" · ");
	}
	const parts = [`已导入 ${res.imported} 条人设`];
	if (res.renamed > 0) parts.push(`含 ${res.renamed} 条重名另存`);
	if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 条`);
	return parts.join("，");
}

export function PersonaImportPreviewCard({
	pending,
	busy,
	onConfirm,
	onCancel,
}: {
	readonly pending: PendingStImport;
	readonly busy: boolean;
	readonly onConfirm: () => void;
	readonly onCancel: () => void;
}) {
	return (
		<div className="preset-card" data-testid="persona-import-preview">
			<div className="preset-card-top">
				<div className="preset-card-title">
					<strong>导入预览 · {pending.fileName}</strong>
				</div>
				<div className="preset-card-ops">
					<button
						type="button"
						className="btn gold sm"
						disabled={busy || pending.preview.imported === 0}
						onClick={onConfirm}
					>
						{busy ? "导入中…" : "确认导入"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={onCancel}
					>
						取消
					</button>
				</div>
			</div>
			<p className="preset-meta">
				{formatPersonaImportSummary(pending.preview)}
			</p>
			{pending.preview.items.length > 0 ? (
				<ul className="preset-list">
					{pending.preview.items.slice(0, 8).map((item, idx) => (
						<li key={`${item.finalName}-${idx}`} className="preset-diff-param">
							<span>
								{item.finalName}
								{item.isDefault ? "（默认）" : ""}
								{item.reason ? ` · ${item.reason}` : ""}
							</span>
							<span className="muted">{ACTION_LABELS[item.action]}</span>
						</li>
					))}
				</ul>
			) : null}
			{pending.preview.items.length > 8 ? (
				<p className="preset-meta">
					仅展示前 8 条，共 {pending.preview.items.length} 条。
				</p>
			) : null}
		</div>
	);
}

export function PersonaEditorForm({
	draft,
	busy,
	onChange,
	onSubmit,
	onCancel,
}: {
	readonly draft: PersonaDraft;
	readonly busy: boolean;
	readonly onChange: (next: PersonaDraft) => void;
	readonly onSubmit: () => void;
	readonly onCancel: () => void;
}) {
	return (
		<form
			className="preset-card persona-form"
			data-testid="persona-editor-form"
			onSubmit={(e) => {
				e.preventDefault();
				onSubmit();
			}}
		>
			<strong>{draft.mode === "create" ? "新建主角人设" : "编辑人设"}</strong>
			<label className="preset-field">
				<span>人设名称</span>
				<input
					type="text"
					aria-label="人设名称"
					placeholder="如：流亡药师、雨夜调查员"
					value={draft.name}
					disabled={busy}
					onChange={(e) => onChange({ ...draft, name: e.target.value })}
					onKeyDown={(e) => {
						if (!isImeComposing(e) && e.key === "Escape") {
							e.preventDefault();
							onCancel();
						}
					}}
				/>
			</label>
			<label className="preset-field">
				<span>角色定位（可选）</span>
				<input
					type="text"
					aria-label="角色定位"
					placeholder="如：主角 / 旅人 / 旁观者"
					value={draft.roleSlot}
					disabled={busy}
					onChange={(e) => onChange({ ...draft, roleSlot: e.target.value })}
				/>
			</label>
			<label className="preset-field">
				<span>设定内容</span>
				<textarea
					aria-label="人设设定内容"
					placeholder="写下主角的身份背景、性格习惯与随身特征"
					rows={4}
					value={draft.description}
					disabled={busy}
					onChange={(e) => onChange({ ...draft, description: e.target.value })}
					onKeyDown={(e) => {
						if (e.key === "Escape") {
							e.preventDefault();
							onCancel();
						}
					}}
				/>
			</label>
			<div className="persona-row">
				<button type="submit" className="btn gold sm" disabled={busy}>
					{busy ? "保存中…" : "保存人设"}
				</button>
				<button
					type="button"
					className="btn ghost sm"
					disabled={busy}
					onClick={onCancel}
				>
					取消
				</button>
			</div>
		</form>
	);
}
