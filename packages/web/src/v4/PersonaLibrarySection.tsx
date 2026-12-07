import type { PersonaDto } from "@dramaticer/protocol";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { type PersonasApi, personasApi } from "../api/personas-api";
import {
	type PendingStImport,
	type PersonaDraft,
	PersonaEditorForm,
	PersonaImportPreviewCard,
	formatPersonaImportSummary,
} from "./PersonaLibraryForms";
import "./PresetLibrary.css";
import { downloadTextFile } from "./story-export";
import { errorText } from "./ui";

export { formatPersonaImportSummary };

const PREVIEW_CHAR_LIMIT = 180;

/** 全局设置中的主角人设库管理：新建、编辑、删除、默认人设切换及 ST `personas.json` 导入导出。 */
export function PersonaLibrarySection({
	initialPersonas,
	initialDefaultPersonaId = null,
	apiClient = personasApi,
}: {
	readonly initialPersonas?: readonly PersonaDto[];
	readonly initialDefaultPersonaId?: string | null;
	readonly apiClient?: PersonasApi;
} = {}) {
	const fileInputId = useId();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [personas, setPersonas] = useState<readonly PersonaDto[] | null>(
		initialPersonas ?? null,
	);
	const [defaultId, setDefaultId] = useState<string | null>(
		initialDefaultPersonaId,
	);
	const [busy, setBusy] = useState(false);
	const [exporting, setExporting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [draft, setDraft] = useState<PersonaDraft | null>(null);
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [pendingImport, setPendingImport] = useState<PendingStImport | null>(
		null,
	);

	const loadPersonas = useCallback(async () => {
		setError(null);
		try {
			const res = await apiClient.listPersonas();
			setPersonas(res.personas);
			setDefaultId(res.defaultPersonaId ?? null);
		} catch (err) {
			setError(errorText(err));
		}
	}, [apiClient]);

	useEffect(() => {
		if (initialPersonas === undefined) void loadPersonas();
	}, [loadPersonas, initialPersonas]);

	const runBusy = async (task: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			await task();
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const openEditor = (persona?: PersonaDto) => {
		setError(null);
		setStatus(null);
		setConfirmDeleteId(null);
		setPendingImport(null);
		setDraft({
			mode: persona?.id ?? "create",
			name: persona?.name ?? "",
			roleSlot: persona?.defaultRoleSlot ?? "",
			description: persona?.description ?? "",
		});
	};

	const submitEditor = () => {
		if (draft === null) return;
		const name = draft.name.trim();
		const description = draft.description.trim();
		const roleSlot = draft.roleSlot.trim();
		if (name.length === 0 || description.length === 0) {
			setError("请填写人设名称与设定内容");
			return;
		}
		void runBusy(async () => {
			const payload = {
				name,
				description,
				defaultRoleSlot: roleSlot.length > 0 ? roleSlot : null,
			};
			const saved =
				draft.mode === "create"
					? await apiClient.createPersona(payload)
					: await apiClient.updatePersona(draft.mode, payload);
			await loadPersonas();
			setStatus(
				draft.mode === "create"
					? `已新建人设「${saved.name}」`
					: `已保存人设「${saved.name}」`,
			);
			setDraft(null);
		});
	};

	const toggleDefault = (persona: PersonaDto) =>
		void runBusy(async () => {
			const res = await apiClient.setDefaultPersona(
				persona.id,
				defaultId !== persona.id,
			);
			setDefaultId(res.defaultPersonaId);
			await loadPersonas();
			setStatus(
				res.defaultPersonaId === persona.id
					? `已将「${persona.name}」设为默认主角人设`
					: `已取消「${persona.name}」的默认人设状态`,
			);
		});

	const confirmDelete = (persona: PersonaDto) =>
		void runBusy(async () => {
			await apiClient.deletePersona(persona.id);
			setPersonas((prev) =>
				prev === null ? prev : prev.filter((item) => item.id !== persona.id),
			);
			if (defaultId === persona.id) setDefaultId(null);
			if (draft?.mode === persona.id) setDraft(null);
			setConfirmDeleteId(null);
			setStatus(`已删除人设「${persona.name}」`);
		});

	const handleSelectImportFile = (file: File | undefined) => {
		if (file === undefined) return;
		if (!/\.json$/i.test(file.name)) {
			setError(`「${file.name}」不是 .json 人设文件`);
			return;
		}
		setDraft(null);
		void runBusy(async () => {
			const rawJson = await file.text();
			const preview = await apiClient.importStPersonas({
				rawJson,
				dryRun: true,
			});
			setPendingImport({ fileName: file.name, rawJson, preview });
		});
	};

	const confirmStImport = () => {
		if (pendingImport === null) return;
		const { rawJson } = pendingImport;
		void runBusy(async () => {
			const res = await apiClient.importStPersonas({ rawJson, dryRun: false });
			setPendingImport(null);
			await loadPersonas();
			setStatus(formatPersonaImportSummary(res));
		});
	};

	const handleExportSt = async () => {
		setExporting(true);
		setError(null);
		setStatus(null);
		try {
			const res = await apiClient.exportStPersonas();
			downloadTextFile(
				res.fileName,
				res.content,
				"application/json;charset=utf-8",
			);
			setStatus(`已导出 ${res.personaCount} 条人设至 ${res.fileName}`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setExporting(false);
		}
	};

	const listCount = personas?.length ?? 0;

	return (
		<div className="preset-lib" data-testid="persona-library-section">
			<div className="preset-lib-head">
				<h2>主角人设库</h2>
				<div className="preset-lib-actions">
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() => fileInputRef.current?.click()}
					>
						导入 personas.json
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy || exporting || listCount === 0}
						title={
							listCount === 0
								? "请先新建或导入至少一条人设"
								: "导出为 SillyTavern 兼容 personas.json"
						}
						onClick={() => void handleExportSt()}
					>
						{exporting ? "导出中…" : "导出 personas.json"}
					</button>
					<button
						type="button"
						className="btn gold sm"
						disabled={busy}
						onClick={() => openEditor()}
					>
						新建人设
					</button>
					<input
						id={fileInputId}
						ref={fileInputRef}
						type="file"
						accept=".json,application/json"
						hidden
						aria-label="导入 ST 人设文件"
						onChange={(e) => {
							const file = e.target.files?.[0];
							e.target.value = "";
							handleSelectImportFile(file);
						}}
					/>
				</div>
			</div>
			<p className="muted">
				集中管理跨故事复用的主角人设，支持导入导出 SillyTavern 的
				personas.json，并在游玩页顶栏随时切换当前故事主角。
			</p>
			{status !== null ? (
				<output className="preset-status">{status}</output>
			) : null}
			{error !== null ? (
				<div className="v4err" role="alert">
					<span>{error}</span>
					{personas === null ? (
						<button
							type="button"
							className="btn ghost sm"
							style={{ marginInlineStart: 8 }}
							onClick={() => void loadPersonas()}
						>
							重试
						</button>
					) : null}
				</div>
			) : null}
			{pendingImport !== null ? (
				<PersonaImportPreviewCard
					pending={pendingImport}
					busy={busy}
					onConfirm={confirmStImport}
					onCancel={() => setPendingImport(null)}
				/>
			) : null}
			{draft !== null ? (
				<PersonaEditorForm
					draft={draft}
					busy={busy}
					onChange={setDraft}
					onSubmit={submitEditor}
					onCancel={() => setDraft(null)}
				/>
			) : null}
			{personas === null && error === null ? (
				<p className="muted">读取中…</p>
			) : null}
			{personas !== null && personas.length === 0 ? (
				<p className="muted">
					暂无已保存的主角人设。可点击「新建人设」或「导入 personas.json」添加。
				</p>
			) : null}
			{personas !== null && personas.length > 0 ? (
				<ul className="preset-list">
					{personas.map((persona) => {
						const isDefault = defaultId === persona.id;
						const isLong = persona.description.length > PREVIEW_CHAR_LIMIT;
						const isExpanded = expandedIds.has(persona.id);
						const shown =
							isLong && !isExpanded
								? `${persona.description.slice(0, PREVIEW_CHAR_LIMIT)}…`
								: persona.description;
						return (
							<li
								key={persona.id}
								className="preset-card"
								data-default={isDefault ? "true" : undefined}
								data-testid="persona-library-item"
							>
								<div className="preset-card-top">
									<div className="preset-card-title">
										<strong>{persona.name}</strong>
										{isDefault ? (
											<span className="preset-badge">默认</span>
										) : null}
										{persona.defaultRoleSlot !== null ? (
											<span className="muted">· {persona.defaultRoleSlot}</span>
										) : null}
									</div>
									<div className="preset-card-ops">
										<button
											type="button"
											className="btn sm"
											aria-label={`编辑人设：${persona.name}`}
											disabled={busy}
											onClick={() => openEditor(persona)}
										>
											编辑
										</button>
										<button
											type="button"
											className={isDefault ? "btn sm" : "btn ghost sm"}
											aria-label={
												isDefault
													? `取消默认人设：${persona.name}`
													: `设为默认人设：${persona.name}`
											}
											disabled={busy}
											onClick={() => toggleDefault(persona)}
										>
											{isDefault ? "取消默认" : "设为默认"}
										</button>
										{confirmDeleteId === persona.id ? (
											<>
												<button
													type="button"
													className="btn sm danger-text"
													aria-label={`确认删除人设：${persona.name}`}
													disabled={busy}
													onClick={() => confirmDelete(persona)}
												>
													确认删除
												</button>
												<button
													type="button"
													className="btn ghost sm"
													aria-label={`取消删除人设：${persona.name}`}
													disabled={busy}
													onClick={() => setConfirmDeleteId(null)}
												>
													取消
												</button>
											</>
										) : (
											<button
												type="button"
												className="btn ghost sm"
												aria-label={`删除人设：${persona.name}`}
												disabled={busy}
												onClick={() => {
													setDraft(null);
													setConfirmDeleteId(persona.id);
												}}
											>
												删除
											</button>
										)}
									</div>
								</div>
								<p className="preset-meta" style={{ whiteSpace: "pre-wrap" }}>
									{shown}
								</p>
								{isLong ? (
									<div>
										<button
											type="button"
											className="btn ghost sm"
											aria-expanded={isExpanded}
											onClick={() =>
												setExpandedIds((prev) => {
													const next = new Set(prev);
													if (next.has(persona.id)) next.delete(persona.id);
													else next.add(persona.id);
													return next;
												})
											}
										>
											{isExpanded ? "收起全文" : "展开全文"}
										</button>
									</div>
								) : null}
							</li>
						);
					})}
				</ul>
			) : null}
		</div>
	);
}
