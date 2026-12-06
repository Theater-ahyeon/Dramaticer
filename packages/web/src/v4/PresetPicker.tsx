import type { WritingPresetDto } from "@dramaticer/protocol";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api";
import "./PresetLibrary.css";
import { formatPresetSummary } from "./PresetLibrarySection";

export type PresetSelection =
	| { readonly kind: "default" }
	| { readonly kind: "none" }
	| { readonly kind: "library"; readonly presetId: string }
	| { readonly kind: "file"; readonly file: File };

/** 新建故事表单内的提示词预设选择器：支持从全局预设库选择（自动预选默认项）或上传本地 .json。 */
export function PresetPicker({
	value,
	onChange,
	disabled = false,
	label = "提示词预设（可选）",
}: {
	readonly value: PresetSelection;
	readonly onChange: (next: PresetSelection) => void;
	readonly disabled?: boolean;
	readonly label?: string;
}) {
	const selectId = useId();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const onChangeRef = useRef(onChange);
	onChangeRef.current = onChange;
	const valueKindRef = useRef(value.kind);
	valueKindRef.current = value.kind;

	const [presets, setPresets] = useState<readonly WritingPresetDto[]>([]);
	const [fileError, setFileError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		void api
			.listPresets()
			.then((res) => {
				if (!alive) return;
				setPresets(res.presets);
				const defaultItem = res.presets.find((item) => item.isDefault);
				if (defaultItem !== undefined && valueKindRef.current === "default") {
					onChangeRef.current({ kind: "library", presetId: defaultItem.id });
				}
			})
			.catch(() => {
				// 预设库读取失败时仍允许上传本地 .json 或不使用预设。
			});
		return () => {
			alive = false;
		};
	}, []);

	const selectedLibrary =
		value.kind === "library"
			? (presets.find((item) => item.id === value.presetId) ?? null)
			: null;

	const selectValue =
		value.kind === "library"
			? value.presetId
			: value.kind === "file"
				? "__file__"
				: "";

	const handleSelect = (raw: string) => {
		setFileError(null);
		if (raw === "") {
			onChange({ kind: "none" });
			return;
		}
		if (raw === "__file__") {
			fileInputRef.current?.click();
			return;
		}
		onChange({ kind: "library", presetId: raw });
	};

	const handlePickFile = (file: File | undefined) => {
		if (file === undefined) return;
		if (!/\.json$/i.test(file.name)) {
			setFileError("提示词预设需要是 .json 文件");
			return;
		}
		setFileError(null);
		onChange({ kind: "file", file });
	};

	return (
		<div className="preset-picker-box" data-testid="preset-picker">
			<div className="field">
				<label htmlFor={selectId}>{label}</label>
				<div className="preset-picker-row">
					<select
						id={selectId}
						aria-label="选择提示词预设"
						value={selectValue}
						onChange={(event) => handleSelect(event.target.value)}
						disabled={disabled}
					>
						<option value="">不使用预设</option>
						{presets.map((preset) => (
							<option key={preset.id} value={preset.id}>
								{preset.isDefault ? `${preset.name}（默认）` : preset.name}
							</option>
						))}
						{value.kind === "file" ? (
							<option value="__file__">本地文件：{value.file.name}</option>
						) : null}
					</select>
					<button
						type="button"
						className="btn sm"
						onClick={() => fileInputRef.current?.click()}
						disabled={disabled}
					>
						上传 .json
					</button>
					<input
						ref={fileInputRef}
						type="file"
						accept=".json,application/json"
						hidden
						aria-label="提示词预设文件"
						onChange={(event) => {
							const file = event.target.files?.[0];
							event.target.value = "";
							handlePickFile(file);
						}}
					/>
				</div>
			</div>

			{value.kind === "file" ? (
				<div className="preset-picker-row">
					<span className="pill mute preset-file-chip">
						{value.file.name}
						<button
							type="button"
							className="chip-x"
							aria-label={`移除预设 ${value.file.name}`}
							disabled={disabled}
							onClick={() => {
								setFileError(null);
								onChange({ kind: "none" });
							}}
						>
							×
						</button>
					</span>
				</div>
			) : null}

			{selectedLibrary !== null ? (
				<p className="preset-meta">
					{formatPresetSummary(selectedLibrary.summary)}
				</p>
			) : null}

			{fileError !== null ? (
				<p className="v4err" role="alert">
					{fileError}
				</p>
			) : null}
		</div>
	);
}
