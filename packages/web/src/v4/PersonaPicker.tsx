import type { PersonaDto } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText } from "./ui";

export interface PersonaSelection {
	readonly personaId: string | null;
	readonly personaText: string;
}

export function PersonaPicker({
	value,
	onChange,
	disabled = false,
	label = "玩家人设（可选）",
	allowInline = true,
}: {
	readonly value: PersonaSelection;
	readonly onChange: (next: PersonaSelection) => void;
	readonly disabled?: boolean;
	readonly label?: string;
	readonly allowInline?: boolean;
}) {
	const [personas, setPersonas] = useState<readonly PersonaDto[]>([]);
	const [mode, setMode] = useState<"none" | "saved" | "inline">(() =>
		value.personaId !== null
			? "saved"
			: value.personaText.trim().length > 0
				? "inline"
				: "none",
	);
	const [editing, setEditing] = useState<"create" | "edit" | null>(null);
	const [draftName, setDraftName] = useState("");
	const [draftDesc, setDraftDesc] = useState("");
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		void api
			.listPersonas()
			.then((res) => {
				if (alive) setPersonas(res.personas);
			})
			.catch(() => {
				// 人设列表拉取失败时仍保留手写与不指定选项。
			});
		return () => {
			alive = false;
		};
	}, []);

	const selected =
		value.personaId === null
			? null
			: (personas.find((item) => item.id === value.personaId) ?? null);

	const selectValue =
		mode === "inline"
			? "__inline__"
			: value.personaId !== null
				? value.personaId
				: "";

	const handleSelect = (raw: string) => {
		setError(null);
		setEditing(null);
		if (raw === "") {
			setMode("none");
			onChange({ personaId: null, personaText: "" });
			return;
		}
		if (raw === "__inline__") {
			setMode("inline");
			onChange({ personaId: null, personaText: value.personaText });
			return;
		}
		setMode("saved");
		onChange({ personaId: raw, personaText: "" });
	};

	const openCreate = () => {
		setError(null);
		setDraftName("");
		setDraftDesc(value.personaText);
		setEditing("create");
	};

	const openEdit = () => {
		if (selected === null) return;
		setError(null);
		setDraftName(selected.name);
		setDraftDesc(selected.description);
		setEditing("edit");
	};

	const saveDraft = async () => {
		const name = draftName.trim();
		const description = draftDesc.trim();
		if (name.length === 0 || description.length === 0) {
			setError("请填写人设名称与设定");
			return;
		}
		setBusy(true);
		setError(null);
		try {
			if (editing === "edit" && selected !== null) {
				const updated = await api.updatePersona(selected.id, {
					name,
					description,
				});
				setPersonas((prev) =>
					prev.map((item) => (item.id === updated.id ? updated : item)),
				);
				setMode("saved");
				onChange({ personaId: updated.id, personaText: "" });
			} else {
				const created = await api.createPersona({ name, description });
				setPersonas((prev) => [created, ...prev]);
				setMode("saved");
				onChange({ personaId: created.id, personaText: "" });
			}
			setEditing(null);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const removeSelected = async () => {
		if (selected === null) return;
		setBusy(true);
		setError(null);
		try {
			await api.deletePersona(selected.id);
			setPersonas((prev) => prev.filter((item) => item.id !== selected.id));
			setConfirmDelete(false);
			setMode("none");
			onChange({ personaId: null, personaText: "" });
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const lock = disabled || busy;

	return (
		<div className="persona-box" data-testid="persona-picker">
			<div className="field">
				<span>{label}</span>
				<div className="persona-row">
					<select
						aria-label="选择玩家人设"
						value={selectValue}
						onChange={(event) => handleSelect(event.target.value)}
						disabled={lock}
					>
						<option value="">不指定人设</option>
						{allowInline ? (
							<option value="__inline__">手写临时人设</option>
						) : null}
						{personas.map((persona) => (
							<option key={persona.id} value={persona.id}>
								{persona.name}
							</option>
						))}
					</select>
					<button
						type="button"
						className="btn sm"
						onClick={openCreate}
						disabled={lock}
					>
						新建人设
					</button>
					{selected !== null ? (
						<>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									setConfirmDelete(false);
									openEdit();
								}}
								disabled={lock}
							>
								编辑
							</button>
							{confirmDelete ? (
								<>
									<button
										type="button"
										className="btn sm danger-text"
										onClick={() => void removeSelected()}
										disabled={lock}
									>
										确认删除
									</button>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmDelete(false)}
										disabled={lock}
									>
										取消
									</button>
								</>
							) : (
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setConfirmDelete(true)}
									disabled={lock}
								>
									删除
								</button>
							)}
						</>
					) : null}
				</div>
			</div>

			{editing !== null ? (
				<div className="persona-form" data-testid="persona-editor">
					<input
						aria-label="人设名称"
						placeholder="人设名称（如：流亡药师）"
						value={draftName}
						onChange={(event) => setDraftName(event.target.value)}
						onKeyDown={(event) => {
							if (
								event.key === "Enter" &&
								!event.nativeEvent.isComposing &&
								event.keyCode !== 229
							) {
								event.preventDefault();
								event.stopPropagation();
								void saveDraft();
							} else if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								setEditing(null);
							}
						}}
						disabled={lock}
					/>
					<textarea
						aria-label="人设内容"
						placeholder="身份、性格、来历或随身习惯"
						rows={3}
						value={draftDesc}
						onChange={(event) => setDraftDesc(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								setEditing(null);
							}
						}}
						disabled={lock}
					/>
					<div className="persona-row">
						<button
							type="button"
							className="btn gold sm"
							onClick={() => void saveDraft()}
							disabled={lock}
						>
							{busy ? "正在保存…" : "保存人设"}
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setEditing(null)}
							disabled={lock}
						>
							取消
						</button>
					</div>
				</div>
			) : null}

			{editing === null && mode === "inline" && allowInline ? (
				<textarea
					aria-label="临时人设内容"
					placeholder="写下这次开局的玩家身份与来历"
					rows={3}
					value={value.personaText}
					onChange={(event) =>
						onChange({ personaId: null, personaText: event.target.value })
					}
					disabled={lock}
				/>
			) : null}

			{editing === null && selected !== null ? (
				<p className="muted sp-detail">{selected.description}</p>
			) : null}

			{error !== null ? <p className="v4err">{error}</p> : null}
		</div>
	);
}
