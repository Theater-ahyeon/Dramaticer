import type {
	ImportAuditWarning,
	ImportStoryCounts,
	ImportStoryRequest,
	ImportStoryResult,
} from "@dramaticer/protocol";
import { type ChangeEvent, type FormEvent, useRef, useState } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";

type CardFile =
	| { readonly format: "png"; readonly data: string }
	| {
			readonly format: "json";
			readonly data: string;
	  };

/** 往已有故事里再导入一张卡或世界书；设定页里展开使用。 */
export function ImportInto({
	storyId,
	onDone,
}: {
	readonly storyId: string;
	readonly onDone: () => void;
}) {
	const [cardFile, setCardFile] = useState<CardFile | null>(null);
	const [cardFileName, setCardFileName] = useState<string | null>(null);
	const [worlds, setWorlds] = useState<readonly string[]>([]);
	const [worldFileNames, setWorldFileNames] = useState<readonly string[]>([]);
	const [presetText, setPresetText] = useState<string | null>(null);
	const [presetFileName, setPresetFileName] = useState<string | null>(null);
	const [presetDone, setPresetDone] = useState<string | null>(null);
	const cardInputRef = useRef<HTMLInputElement | null>(null);
	const worldInputRef = useRef<HTMLInputElement | null>(null);
	const presetInputRef = useRef<HTMLInputElement | null>(null);
	const [reading, setReading] = useState(false);
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<ImportStoryResult | null>(null);
	const [warnings, setWarnings] = useState<readonly ImportAuditWarning[]>([]);
	const [error, setError] = useState<unknown>(null);

	const onCardChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const file = event.target.files?.[0];
		setResult(null);
		setError(null);
		if (file === undefined) {
			setCardFile(null);
			setCardFileName(null);
			return;
		}
		setCardFileName(file.name);
		setReading(true);
		try {
			setCardFile(await readCardFile(file));
		} catch (value) {
			setCardFile(null);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const onWorldsChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const files = [...(event.target.files ?? [])];
		setResult(null);
		setError(null);
		if (files.length === 0) {
			setWorlds([]);
			setWorldFileNames([]);
			return;
		}
		setWorldFileNames(files.map((file) => file.name));
		setReading(true);
		try {
			setWorlds(await Promise.all(files.map((file) => file.text())));
		} catch (value) {
			setWorlds([]);
			setWorldFileNames([]);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const onPresetChange = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const file = event.target.files?.[0];
		setPresetDone(null);
		setError(null);
		if (file === undefined) {
			setPresetText(null);
			setPresetFileName(null);
			return;
		}
		setPresetFileName(file.name);
		setReading(true);
		try {
			setPresetText(await file.text());
		} catch (value) {
			setPresetText(null);
			setError(value);
		} finally {
			setReading(false);
		}
	};

	const hasSelection =
		cardFile !== null || worlds.length > 0 || presetText !== null;

	const clearCard = () => {
		setCardFile(null);
		setCardFileName(null);
		setError(null);
		if (cardInputRef.current !== null) cardInputRef.current.value = "";
	};

	const clearWorlds = () => {
		setWorlds([]);
		setWorldFileNames([]);
		setError(null);
		if (worldInputRef.current !== null) worldInputRef.current.value = "";
	};

	const clearPreset = () => {
		setPresetText(null);
		setPresetFileName(null);
		setError(null);
		if (presetInputRef.current !== null) presetInputRef.current.value = "";
	};

	const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault();
		if (!hasSelection) {
			setError(
				new Error(
					"请先选择角色卡（PNG 或 JSON）、世界书（JSON）或预设（JSON）",
				),
			);
			return;
		}
		setBusy(true);
		setError(null);
		setPresetDone(null);
		try {
			if (cardFile !== null || worlds.length > 0) {
				const imported =
					cardFile !== null
						? await api.importCard(storyId, {
								card: cardFile,
								...(worlds.length === 0 ? {} : { worlds }),
							} satisfies ImportStoryRequest)
						: await api.call<ImportStoryResult>(
								"POST",
								`/api/stories/${encodeURIComponent(storyId)}/import`,
								{ worlds },
							);
				setResult(imported);
				try {
					const audit = await api.getImportAudit(storyId);
					setWarnings(audit.warnings ?? []);
				} catch {
					setWarnings([]);
				}
			}
			if (presetText !== null) {
				const name = (presetFileName ?? "预设").replace(/\.json$/i, "");
				await api.call(
					"POST",
					`/api/stories/${encodeURIComponent(storyId)}/writing/preset`,
					{ name, preset: presetText },
				);
				setPresetDone(name);
			}
			onDone();
		} catch (value) {
			setError(value);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className="import-into" aria-label="导入">
			<ErrorNotice error={error} />
			<form className="import-form" onSubmit={onSubmit}>
				<div className="import-field">
					<span>角色卡文件</span>
					<div className="file-pick">
						<input
							ref={cardInputRef}
							type="file"
							aria-label="角色卡文件"
							accept=".png,.json,image/png,application/json"
							hidden
							onChange={onCardChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => cardInputRef.current?.click()}
						>
							选择角色卡
						</button>
						<span className="file-pick-name muted">
							{cardFileName ?? "未选择文件"}
						</span>
						{cardFileName !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearCard}
							>
								清除
							</button>
						) : null}
					</div>
				</div>
				<div className="import-field">
					<span>世界书文件（可多选）</span>
					<div className="file-pick">
						<input
							ref={worldInputRef}
							type="file"
							aria-label="世界书文件（可多选）"
							accept=".json,application/json"
							multiple
							hidden
							onChange={onWorldsChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => worldInputRef.current?.click()}
						>
							选择世界书
						</button>
						<span className="file-pick-name muted">
							{worldFileNames.length === 0
								? "未选择文件"
								: worldFileNames.length === 1
									? worldFileNames[0]
									: `已选 ${worldFileNames.length} 个文件`}
						</span>
						{worldFileNames.length > 0 ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearWorlds}
							>
								清除
							</button>
						) : null}
					</div>
				</div>
				<div className="import-field">
					<span>预设文件（可选，JSON）</span>
					<div className="file-pick">
						<input
							ref={presetInputRef}
							type="file"
							aria-label="预设文件（可选）"
							accept=".json,application/json"
							hidden
							onChange={onPresetChange}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={busy || reading}
							onClick={() => presetInputRef.current?.click()}
						>
							选择预设
						</button>
						<span className="file-pick-name muted">
							{presetFileName ?? "未选择文件"}
						</span>
						{presetFileName !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || reading}
								onClick={clearPreset}
							>
								清除
							</button>
						) : null}
					</div>
				</div>
				<button
					type="submit"
					className="btn gold sm"
					disabled={busy || reading || !hasSelection}
				>
					{busy ? "导入中…" : "导入"}
				</button>
			</form>
			{presetDone === null ? null : (
				<p className="muted" style={{ marginTop: 8 }}>
					已导入预设「{presetDone}」，可在「设置 › 写作」查看兼容报告。
				</p>
			)}
			{result === null ? null : (
				<div className="import-result">
					<h2>{result.cardName}</h2>
					<ImportCounts counts={result.imported} />
					{warnings.length > 0 ? (
						<aside
							className="v4err"
							aria-label="导入提示"
							data-testid="import-result-warnings"
						>
							<strong>导入提示：</strong>
							<ul>
								{warnings.map((w) => (
									<li key={w.code}>
										{w.title}：{w.message}
										{w.itemNames && w.itemNames.length > 0
											? `（${w.itemNames.join("、")}）`
											: ""}
									</li>
								))}
							</ul>
						</aside>
					) : null}
				</div>
			)}
		</section>
	);
}

function ImportCounts({ counts }: { readonly counts: ImportStoryCounts }) {
	const rows = [
		[
			"实体",
			`新建 ${counts.entities.created}、合并 ${counts.entities.merged}、别名 ${counts.entities.aliases}`,
		],
		[
			"世界书",
			`新增 ${counts.lore.inserted}、已有 ${counts.lore.existing}、跳过 ${counts.lore.skipped}`,
		],
		["事件", `新增 ${counts.events.inserted}、更新 ${counts.events.updated}`],
		[
			"NPC 议程",
			`新增 ${counts.npcAgendas.inserted}、更新 ${counts.npcAgendas.updated}`,
		],
		["剧情小品", `替换 ${counts.bits.replaced}`],
	];
	return (
		<>
			<dl className="import-counts">
				{rows.map(([label, value]) => (
					<div key={label}>
						<dt>{label}</dt>
						<dd>{value}</dd>
					</div>
				))}
			</dl>
			{counts.dependencies.issues.length === 0 ? null : (
				<div>
					<h3>依赖问题</h3>
					<ul className="import-issues">
						{counts.dependencies.issues.map((issue) => (
							<li key={`${issue.kind}:${issue.name}:${issue.level}`}>
								{issue.level === "required" ? "必需：" : "建议："}
								{issue.message}
							</li>
						))}
					</ul>
				</div>
			)}
		</>
	);
}

async function readCardFile(file: File): Promise<CardFile> {
	const name = file.name.toLowerCase();
	if (name.endsWith(".png")) {
		return {
			format: "png",
			data: toBase64(new Uint8Array(await file.arrayBuffer())),
		};
	}
	if (name.endsWith(".json")) {
		return { format: "json", data: await file.text() };
	}
	throw new Error("角色卡必须是 PNG 或 JSON 文件");
}

function toBase64(bytes: Uint8Array): string {
	const chunkSize = 0x8000;
	let binary = "";
	for (let index = 0; index < bytes.length; index += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
	}
	return btoa(binary);
}
