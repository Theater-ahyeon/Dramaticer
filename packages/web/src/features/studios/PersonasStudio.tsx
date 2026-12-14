import type { CreatePersonaRequest, PersonaDto } from "@dramaticer/protocol";
import { useCallback, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import { parseImportedPersonas } from "./studio-import-parsers";
import {
	STUDIO_RESOURCE_KEYS,
	fileToBase64,
	readErrorMessage,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

interface PersonaDraft {
	readonly id: string | null;
	readonly name: string;
	readonly description: string;
	readonly defaultRoleSlot: string;
	readonly avatarMediaId: string | null;
	readonly injectPosition: string;
	readonly injectDepth: string;
	readonly injectRole: string;
}

const EMPTY_PERSONA: PersonaDraft = {
	id: null,
	name: "",
	description: "",
	defaultRoleSlot: "",
	avatarMediaId: null,
	injectPosition: "",
	injectDepth: "",
	injectRole: "",
};

function toDraft(p: PersonaDto): PersonaDraft {
	return {
		id: p.id,
		name: p.name,
		description: p.description,
		defaultRoleSlot: p.defaultRoleSlot ?? "",
		avatarMediaId: p.avatarMediaId ?? null,
		injectPosition: p.injectPosition ?? "",
		injectDepth:
			p.injectDepth === null || p.injectDepth === undefined
				? ""
				: String(p.injectDepth),
		injectRole: p.injectRole ?? "",
	};
}

/** 主角人设工作室：名称、简介、默认开关、头像块与注入位置/深度/角色管理。 */
export function PersonasStudio() {
	const { api, store } = useStudioDeps();
	const fetcher = useCallback(() => api.listPersonas(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.personas, fetcher);
	const personas = res.data?.personas ?? [];
	const defaultPersonaId = res.data?.defaultPersonaId ?? null;

	const [draft, setDraft] = useState<PersonaDraft>(EMPTY_PERSONA);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{
		text: string;
		error?: boolean;
	} | null>(null);

	const handleAvatarUpload = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const contentBase64 = await fileToBase64(file);
			const uploaded = await api.uploadMediaBlob({
				contentBase64,
				mimeType: file.type || "image/png",
				kind: "avatar",
				filename: file.name,
			});
			setDraft((prev) => ({ ...prev, avatarMediaId: uploaded.blob.id }));
			setNotice({ text: "人设头像已上传" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleSave = async () => {
		if (!draft.name.trim() || !draft.description.trim()) {
			setNotice({ text: "请填写人设名称与简介", error: true });
			return;
		}
		const depthRaw = draft.injectDepth.trim();
		let injectDepth: number | null = null;
		if (depthRaw.length > 0) {
			const parsed = Number(depthRaw);
			if (!Number.isInteger(parsed) || parsed < 0) {
				setNotice({ text: "注入深度必须是非负整数", error: true });
				return;
			}
			injectDepth = parsed;
		}
		setBusy(true);
		setNotice(null);
		const body: CreatePersonaRequest = {
			name: draft.name.trim(),
			description: draft.description.trim(),
			defaultRoleSlot: draft.defaultRoleSlot.trim() || null,
			avatarMediaId: draft.avatarMediaId?.trim() || null,
			injectPosition: draft.injectPosition.trim() || null,
			injectDepth,
			injectRole: draft.injectRole.trim() || null,
		};
		try {
			const saved =
				draft.id === null
					? await api.createPersona(body)
					: await api.updatePersona(draft.id, body);
			setDraft(toDraft(saved));
			store.invalidate(STUDIO_RESOURCE_KEYS.personas, true);
			setNotice({ text: `已保存人设「${saved.name}」` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleToggleDefault = async (personaId: string) => {
		setBusy(true);
		setNotice(null);
		const nextDefault = defaultPersonaId !== personaId;
		try {
			await api.setDefaultPersona(personaId, nextDefault);
			store.invalidate(STUDIO_RESOURCE_KEYS.personas, true);
			setNotice({ text: nextDefault ? "已设为默认人设" : "已取消默认人设" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleImport = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const incoming = parseImportedPersonas(await file.text(), file.name);
			let lastCreated: PersonaDto | null = null;
			for (const item of incoming) {
				lastCreated = await api.createPersona(item);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.personas, true);
			if (lastCreated) setDraft(toDraft(lastCreated));
			setNotice({ text: `已导入 ${incoming.length} 份主角人设` });
		} catch (err) {
			setNotice({ text: `导入失败：${readErrorMessage(err)}`, error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!draft.id) return;
		setBusy(true);
		try {
			await api.deletePersona(draft.id);
			setDraft(EMPTY_PERSONA);
			store.invalidate(STUDIO_RESOURCE_KEYS.personas, true);
			setNotice({ text: "人设已删除" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="studio-split" data-testid="studio-personas">
			<section className="studio-card" aria-label="主角人设列表">
				<div className="studio-bar">
					<strong className="studio-bar-grow">主角人设</strong>
					<label className="studio-btn">
						导入 JSON
						<input
							type="file"
							accept="application/json,.json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.studioPersonasImportInput}
							onChange={(e) => {
								const file = e.target.files?.[0] ?? null;
								e.target.value = "";
								void handleImport(file);
							}}
						/>
					</label>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						data-testid="persona-new-btn"
						onClick={() => {
							setDraft(EMPTY_PERSONA);
							setNotice(null);
						}}
					>
						新建人设
					</button>
				</div>
				<div className="studio-list">
					{personas.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading" ? "加载中…" : "暂无主角人设"}
						</p>
					) : (
						personas.map((p) => {
							const isDef = defaultPersonaId === p.id;
							return (
								<button
									key={p.id}
									type="button"
									className="studio-item"
									data-active={draft.id === p.id ? "true" : undefined}
									data-testid={`persona-item-${p.id}`}
									onClick={() => {
										setDraft(toDraft(p));
										setNotice(null);
									}}
								>
									{p.avatarMediaId ? (
										<img
											className="studio-avatar"
											src={api.mediaBlobUrl(p.avatarMediaId, 96)}
											alt={p.name}
										/>
									) : null}
									<span className="studio-item-meta">
										<span className="studio-item-name">
											{p.name}{" "}
											{isDef ? (
												<span className="studio-badge studio-badge-accent">
													默认
												</span>
											) : null}
										</span>
										<span className="studio-item-sub">{p.description}</span>
									</span>
								</button>
							);
						})
					)}
				</div>
			</section>

			<section className="studio-card" aria-label="主角人设编辑">
				{notice ? (
					<output
						className={
							notice.error ? "studio-notice studio-notice-err" : "studio-notice"
						}
					>
						{notice.text}
					</output>
				) : null}
				<div className="studio-bar">
					{draft.avatarMediaId ? (
						<>
							<img
								className="studio-avatar studio-avatar-lg"
								src={api.mediaBlobUrl(draft.avatarMediaId, 160)}
								alt={draft.name || "人设头像"}
								data-testid="persona-avatar-preview"
							/>
							<button
								type="button"
								className="studio-btn"
								disabled={busy}
								data-testid="persona-avatar-clear-btn"
								onClick={() =>
									setDraft((prev) => ({ ...prev, avatarMediaId: null }))
								}
							>
								移除头像
							</button>
						</>
					) : null}
					<label className="studio-btn">
						上传头像
						<input
							type="file"
							accept="image/png,image/jpeg,image/webp,image/gif"
							hidden
							data-testid="persona-avatar-input"
							onChange={(e) =>
								void handleAvatarUpload(e.target.files?.[0] ?? null)
							}
						/>
					</label>
					<span className="studio-bar-grow" />
					{draft.id ? (
						<>
							<button
								type="button"
								className="studio-btn"
								disabled={busy}
								onClick={() => draft.id && void handleToggleDefault(draft.id)}
							>
								{defaultPersonaId === draft.id ? "取消默认" : "设为默认"}
							</button>
							<StudioDeleteConfirm
								targetId={draft.id}
								targetLabel={draft.name}
								disabled={busy}
								triggerTestId={NEXT_TESTIDS.studioPersonasDeleteBtn}
								confirmTestId={NEXT_TESTIDS.studioPersonasDeleteConfirm}
								cancelTestId={NEXT_TESTIDS.studioPersonasDeleteCancel}
								onConfirm={handleDelete}
							/>
						</>
					) : null}
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						disabled={busy}
						data-testid="persona-save-btn"
						onClick={() => void handleSave()}
					>
						保存人设
					</button>
				</div>

				<div className="studio-grid">
					<label className="studio-field">
						人设名称
						<input
							className="studio-input"
							data-testid="persona-name-input"
							value={draft.name}
							onChange={(e) =>
								setDraft((d) => ({ ...d, name: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field">
						默认角色位（defaultRoleSlot）
						<input
							className="studio-input"
							data-testid="persona-role-slot-input"
							value={draft.defaultRoleSlot}
							onChange={(e) =>
								setDraft((d) => ({ ...d, defaultRoleSlot: e.target.value }))
							}
						/>
					</label>
					<label className="studio-field studio-field-full">
						人设简介（Bio）
						<textarea
							className="studio-textarea"
							data-testid="persona-description-input"
							value={draft.description}
							onChange={(e) =>
								setDraft((d) => ({ ...d, description: e.target.value }))
							}
						/>
					</label>
					<div className="studio-grid-3 studio-field-full">
						<label className="studio-field">
							注入位置
							<select
								className="studio-select"
								data-testid="persona-inject-position-select"
								value={draft.injectPosition}
								onChange={(e) =>
									setDraft((d) => ({ ...d, injectPosition: e.target.value }))
								}
							>
								<option value="">默认</option>
								<option value="before">before</option>
								<option value="after">after</option>
								<option value="in_chat">in_chat</option>
							</select>
						</label>
						<label className="studio-field">
							注入深度
							<input
								type="number"
								min={0}
								className="studio-input"
								data-testid="persona-inject-depth-input"
								value={draft.injectDepth}
								onChange={(e) =>
									setDraft((d) => ({ ...d, injectDepth: e.target.value }))
								}
							/>
						</label>
						<label className="studio-field">
							注入角色
							<select
								className="studio-select"
								data-testid="persona-inject-role-select"
								value={draft.injectRole}
								onChange={(e) =>
									setDraft((d) => ({ ...d, injectRole: e.target.value }))
								}
							>
								<option value="">默认</option>
								<option value="system">system</option>
								<option value="user">user</option>
								<option value="assistant">assistant</option>
							</select>
						</label>
					</div>
				</div>
			</section>
		</div>
	);
}
