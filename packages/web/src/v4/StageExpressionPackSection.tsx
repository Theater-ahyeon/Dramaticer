import {
	STAGE_EMOTION_LABELS,
	type StageCanonicalEmotion,
	type StageExpressionImportFileInput,
	type StageExpressionImportRequest,
	type StageExpressionSkippedItem,
	type StageExpressionsView,
} from "@dramaticer/protocol";
import { useRef, useState } from "react";
import { stageExpressionsApi } from "../api/stage-expressions-api";
import { errorText } from "./ui";
import { VisualField } from "./visual-profile-helpers";

/** 将二进制分块编码为 Base64，避免大图触发参数栈溢出。 */
export function encodeExpressionBytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += chunkSize) {
		binary += String.fromCharCode(
			...bytes.subarray(offset, offset + chunkSize),
		);
	}
	return btoa(binary);
}

/** 情绪标签的中文展示名（内置规范标签显示中文，自定义标签保留原名）。 */
export function expressionEmotionLabel(emotion: string): string {
	return STAGE_EMOTION_LABELS[emotion as StageCanonicalEmotion] ?? emotion;
}

/** 根据所选文件构建 ZIP / 多图表情导入请求体。 */
export async function buildExpressionImportRequest(
	characterName: string,
	selectedFiles: readonly File[],
): Promise<StageExpressionImportRequest> {
	let zipBase64: string | undefined;
	const files: StageExpressionImportFileInput[] = [];
	for (const file of selectedFiles) {
		const encoded = encodeExpressionBytesToBase64(
			new Uint8Array(await file.arrayBuffer()),
		);
		if (zipBase64 === undefined && file.name.toLowerCase().endsWith(".zip")) {
			zipBase64 = encoded;
		} else {
			files.push({ fileName: file.name, dataBase64: encoded });
		}
	}
	return {
		characterName: characterName.trim(),
		...(zipBase64 === undefined ? {} : { zipBase64 }),
		...(files.length === 0 ? {} : { files }),
	};
}

/** 角色表情立绘批量导入（ZIP / 多图）与情绪标签缩略图预览。 */
export function StageExpressionPackSection({
	storyId,
	expressionsView,
	profileCharacters,
	busy,
	onImported,
}: {
	readonly storyId: string;
	readonly expressionsView: StageExpressionsView | null;
	readonly profileCharacters: readonly string[];
	readonly busy: boolean;
	readonly onImported: () => void;
}) {
	const [characterInput, setCharacterInput] = useState<string | null>(null);
	const [uploading, setUploading] = useState(false);
	const [fileLabel, setFileLabel] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [skipped, setSkipped] = useState<readonly StageExpressionSkippedItem[]>(
		[],
	);
	const inputRef = useRef<HTMLInputElement | null>(null);

	const groups = expressionsView?.characters ?? [];
	const totalExpressions = expressionsView?.totalExpressions ?? 0;
	const knownCharacters = Array.from(
		new Set([
			...profileCharacters,
			...groups.map((group) => group.characterName),
		]),
	);
	const effectiveCharacter = characterInput ?? knownCharacters[0] ?? "";
	const datalistId = `stage-expr-chars-${storyId}`;
	const disabled = busy || uploading;

	const handleImportFiles = async (fileList: FileList) => {
		const selected = Array.from(fileList);
		if (selected.length === 0) return;
		const charName = effectiveCharacter.trim();
		if (charName.length === 0) {
			setError("请先填写或选择归属角色名");
			return;
		}
		setUploading(true);
		setError(null);
		setNotice(null);
		setSkipped([]);
		setFileLabel(
			selected.length === 1
				? (selected[0]?.name ?? "1 个文件")
				: `已选择 ${selected.length} 个文件`,
		);
		try {
			const payload = await buildExpressionImportRequest(charName, selected);
			const result = await stageExpressionsApi.importStageExpressions(
				storyId,
				payload,
			);
			setSkipped(result.skipped);
			setNotice(
				result.skipped.length > 0
					? `已为「${result.characterName}」导入 ${result.imported.length} 张表情立绘，跳过 ${result.skipped.length} 项`
					: `已为「${result.characterName}」导入 ${result.imported.length} 张表情立绘`,
			);
			onImported();
		} catch (value) {
			setError(errorText(value));
		} finally {
			setUploading(false);
		}
	};

	return (
		<section className="director-section" aria-label="角色表情立绘">
			<header className="director-section-head">
				<h2>角色表情立绘</h2>
				<span className="ledger-tag">{totalExpressions} 张</span>
			</header>
			<p className="muted">
				支持上传表情立绘 ZIP
				压缩包或多张图片，按文件名自动识别情绪标签；舞台模式会按角色当前神态自动切换立绘，并兼容
				.charx 附带立绘。
			</p>
			<div className="settings-grid">
				<VisualField label="归属角色">
					<input
						aria-label="表情立绘归属角色"
						list={datalistId}
						placeholder="输入或选择角色名"
						value={effectiveCharacter}
						disabled={disabled}
						onChange={(event) => setCharacterInput(event.target.value)}
					/>
					<datalist id={datalistId}>
						{knownCharacters.map((name) => (
							<option key={name} value={name} />
						))}
					</datalist>
				</VisualField>
				<VisualField label="导入表情立绘包">
					<div className="file-pick">
						<input
							ref={inputRef}
							type="file"
							aria-label="选择表情立绘包"
							accept=".zip,application/zip,application/x-zip-compressed,image/png,image/jpeg,image/webp,image/gif,image/avif"
							multiple
							hidden
							disabled={disabled}
							onChange={(event) => {
								const picked = event.target.files;
								if (picked !== null && picked.length > 0) {
									void handleImportFiles(picked);
								}
								event.target.value = "";
							}}
						/>
						<button
							type="button"
							className="btn sm"
							disabled={disabled}
							onClick={() => inputRef.current?.click()}
						>
							{uploading ? "导入中…" : "导入表情立绘包"}
						</button>
						<span className="file-pick-name muted">
							{fileLabel ?? "支持 .zip 或多选 PNG / JPEG / WebP / GIF / AVIF"}
						</span>
					</div>
				</VisualField>
			</div>
			{notice === null ? null : <p className="ledger-tag">{notice}</p>}
			{error === null ? null : (
				<p className="v4err" role="alert">
					{error}
				</p>
			)}
			{skipped.length > 0 ? (
				<p className="ledger-meta">
					已跳过：
					{skipped
						.slice(0, 5)
						.map((item) => `${item.fileName}（${item.reason}）`)
						.join("；")}
					{skipped.length > 5 ? ` 等共 ${skipped.length} 项` : ""}
				</p>
			) : null}
			{groups.length === 0 ? (
				<p className="muted">
					还没有已保存的表情立绘；可上传表情包，或导入含内置立绘的 .charx
					角色卡。
				</p>
			) : (
				<ul className="image-profile-list">
					{groups.map((group) => (
						<li
							className="image-profile-card"
							key={group.characterName}
							data-expression-character={group.characterName}
						>
							<div className="image-workflow-head">
								<strong>{group.characterName}</strong>
								<span className="ledger-tag">
									{group.expressions.length} 个情绪
								</span>
								<button
									type="button"
									className="btn ghost sm"
									disabled={disabled}
									onClick={() => setCharacterInput(group.characterName)}
								>
									设为导入目标
								</button>
							</div>
							<div
								className="stage-cast"
								aria-label={`${group.characterName} 表情预览`}
							>
								{group.expressions.map((item) => {
									const zhLabel = expressionEmotionLabel(item.emotion);
									return (
										<article
											key={item.mediaName}
											className="stage-char"
											data-expression-emotion={item.emotion}
										>
											<div className="stage-char-top">
												<img
													className="stage-portrait"
													src={item.url}
													alt={`${group.characterName}·${zhLabel}`}
													loading="lazy"
												/>
												<div>
													<span className="pill mute">{zhLabel}</span>
													{zhLabel !== item.emotion ? (
														<div className="muted">{item.emotion}</div>
													) : null}
													{item.source === "charx" ? (
														<span className="ledger-tag">.charx</span>
													) : null}
												</div>
											</div>
										</article>
									);
								})}
							</div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
