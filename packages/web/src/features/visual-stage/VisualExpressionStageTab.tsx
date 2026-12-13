import type {
	StageExpressionsView,
	StageModeStateView,
} from "@dramaticer/protocol";
import { type ChangeEvent, useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { stageExpressionsApi } from "../../api/stage-expressions-api";
import { ErrorNotice } from "../../components/ErrorNotice";
import { useToast } from "../../lib/toast";

function encodeBytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

async function readFileBytes(file: File): Promise<Uint8Array> {
	if (typeof file.arrayBuffer === "function") {
		return new Uint8Array(await file.arrayBuffer());
	}
	return new Uint8Array(await new Response(file).arrayBuffer());
}

export interface VisualExpressionStageTabProps {
	readonly storyId: string;
	readonly headNodeId?: string | null;
	readonly onStageUpdated?: (stage: StageModeStateView) => void;
}

export function VisualExpressionStageTab({
	storyId,
	headNodeId = null,
	onStageUpdated,
}: VisualExpressionStageTabProps) {
	const toast = useToast();
	const [stage, setStage] = useState<StageModeStateView | null>(null);
	const [expressions, setExpressions] = useState<StageExpressionsView | null>(
		null,
	);
	const [charName, setCharName] = useState("");
	const [emotionHint, setEmotionHint] = useState("");
	const [bgLocation, setBgLocation] = useState("");
	const [bgMood, setBgMood] = useState("");
	const [loading, setLoading] = useState(true);
	const [importing, setImporting] = useState(false);
	const [bgBusy, setBgBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const loadData = useCallback(async () => {
		if (!storyId) return;
		setLoading(true);
		setError(null);
		try {
			const [stageView, exprView] = await Promise.all([
				api.getStoryStage(storyId, headNodeId ?? undefined),
				stageExpressionsApi.listStageExpressions(storyId),
			]);
			setStage(stageView);
			setExpressions(exprView);
			onStageUpdated?.(stageView);
			if (!charName && stageView.characters[0]?.name) {
				setCharName(stageView.characters[0].name);
			}
			if (!bgLocation && stageView.location) setBgLocation(stageView.location);
			if (!bgMood && stageView.moodTag) setBgMood(stageView.moodTag);
		} catch (err) {
			setError(err);
		} finally {
			setLoading(false);
		}
	}, [storyId, headNodeId, onStageUpdated, charName, bgLocation, bgMood]);

	useEffect(() => {
		void loadData();
	}, [loadData]);

	const handleImportExpressions = async (
		event: ChangeEvent<HTMLInputElement>,
	) => {
		const fileList = event.target.files ? [...event.target.files] : [];
		event.target.value = "";
		if (fileList.length === 0) return;
		const targetChar = charName.trim();
		if (!targetChar) {
			setError(new Error("请先填写角色名称后再导入表情立绘"));
			return;
		}
		setImporting(true);
		setError(null);
		try {
			const zipFile = fileList.find((f) =>
				f.name.toLowerCase().endsWith(".zip"),
			);
			const result = zipFile
				? await stageExpressionsApi.importStageExpressions(storyId, {
						characterName: targetChar,
						zipBase64: encodeBytesToBase64(await readFileBytes(zipFile)),
					})
				: await stageExpressionsApi.importStageExpressions(storyId, {
						characterName: targetChar,
						files: await Promise.all(
							fileList.map(async (f) => ({
								fileName: f.name,
								dataBase64: encodeBytesToBase64(await readFileBytes(f)),
								...(emotionHint.trim() ? { emotion: emotionHint.trim() } : {}),
							})),
						),
					});
			const skipSuffix =
				result.skipped.length > 0 ? `（跳过 ${result.skipped.length} 项）` : "";
			toast(
				`已为「${result.characterName}」导入 ${result.imported.length} 张表情立绘${skipSuffix}`,
			);
			await loadData();
		} catch (err) {
			setError(err);
		} finally {
			setImporting(false);
		}
	};

	const handleGenerateBackground = async () => {
		setBgBusy(true);
		setError(null);
		try {
			const res = await api.saveStoryStageBackground(storyId, {
				mode: "generate",
				location: bgLocation.trim() || "scene",
				moodTag: bgMood.trim() || "calm",
				promptSummary: [bgLocation.trim(), bgMood.trim()]
					.filter(Boolean)
					.join(", "),
				sourceNodeId: headNodeId,
			});
			toast(
				res.jobEnqueued
					? "已入队生成当前场景舞台背景图"
					: "已更新当前场景背景绑定",
			);
			await loadData();
		} catch (err) {
			setError(err);
		} finally {
			setBgBusy(false);
		}
	};

	return (
		<div className="next-stack" data-testid="visual-stage-expressions-panel">
			<ErrorNotice error={error} />

			<div className="next-card next-stack" style={{ padding: "10px" }}>
				<strong>当前舞台场景与在场角色立绘</strong>
				{loading ? (
					<p className="next-muted">正在读取舞台状态…</p>
				) : stage ? (
					<>
						<div className="next-row">
							<span className="next-badge">
								地点：{stage.location || "未定"}
							</span>
							<span className="next-badge">
								氛围：{stage.moodTag || "平静"}
							</span>
							{stage.pendingBackgroundJob ? (
								<span className="next-badge vs-status-warn">
									背景图后台生成中…
								</span>
							) : null}
						</div>

						{stage.activeBackground?.mediaUrl ? (
							<img
								src={stage.activeBackground.mediaUrl}
								alt={stage.activeBackground.location || "舞台背景"}
								className="vs-thumb-img"
								style={{ height: "120px" }}
								data-testid="visual-stage-bg-preview"
							/>
						) : null}

						<div className="next-row">
							<input
								type="text"
								className="next-input"
								style={{ flex: "1 1 120px" }}
								placeholder="场景地点（如 雾港灯塔）"
								aria-label="舞台背景地点"
								value={bgLocation}
								onChange={(e) => setBgLocation(e.target.value)}
							/>
							<input
								type="text"
								className="next-input"
								style={{ width: "120px" }}
								placeholder="基调（rain/calm）"
								aria-label="舞台背景基调"
								value={bgMood}
								onChange={(e) => setBgMood(e.target.value)}
							/>
							<button
								type="button"
								className="next-btn"
								disabled={bgBusy}
								data-testid="visual-stage-bg-generate-btn"
								onClick={() => void handleGenerateBackground()}
							>
								{bgBusy ? "请求中…" : "生成场景背景"}
							</button>
						</div>

						{stage.characters.length > 0 ? (
							<div className="vs-thumb-grid">
								{stage.characters.map((ch) => (
									<div
										key={ch.name}
										className="vs-thumb-card"
										data-testid={`visual-stage-actor-${ch.name}`}
									>
										{ch.portraitUrl ? (
											<img
												src={ch.portraitUrl}
												alt={`${ch.name} 立绘`}
												className="vs-thumb-img"
											/>
										) : (
											<span className="next-muted">暂无匹配立绘</span>
										)}
										<strong>{ch.name}</strong>
										<span className="next-muted">
											情绪：{ch.mood || "默认"} · 衣着：{ch.outfit || "默认"}
										</span>
									</div>
								))}
							</div>
						) : (
							<p className="next-muted">当前场景暂无在场人物状态记录</p>
						)}
					</>
				) : null}
			</div>

			<div className="next-card next-stack" style={{ padding: "10px" }}>
				<strong>导入与管理角色表情立绘包</strong>
				<div className="next-row">
					<input
						type="text"
						className="next-input"
						style={{ flex: "1 1 140px" }}
						placeholder="角色名（如 林晚）"
						aria-label="表情所属角色名"
						value={charName}
						data-testid="visual-expr-char-input"
						onChange={(e) => setCharName(e.target.value)}
					/>
					<input
						type="text"
						className="next-input"
						style={{ width: "130px" }}
						placeholder="情绪标签（可选）"
						aria-label="表情情绪标签"
						value={emotionHint}
						data-testid="visual-expr-emotion-input"
						onChange={(e) => setEmotionHint(e.target.value)}
					/>
					<label className="next-btn next-btn-primary">
						{importing ? "导入中…" : "导入图片 / ZIP 表情包"}
						<input
							type="file"
							accept="image/*,.zip"
							multiple
							hidden
							disabled={importing}
							data-testid="visual-expr-import-input"
							onChange={(e) => void handleImportExpressions(e)}
						/>
					</label>
				</div>

				{expressions && expressions.characters.length > 0 ? (
					<div className="next-stack">
						{expressions.characters.map((group) => (
							<div key={group.characterName} className="next-stack">
								<div className="next-row">
									<strong>{group.characterName}</strong>
									<span className="next-badge">
										{group.expressions.length} 张表情
									</span>
								</div>
								<div className="vs-thumb-grid">
									{group.expressions.map((item) => (
										<div key={item.mediaName} className="vs-thumb-card">
											<img
												src={item.url}
												alt={`${item.characterName} ${item.emotion}`}
												className="vs-thumb-img"
											/>
											<span className="next-badge">{item.emotion}</span>
										</div>
									))}
								</div>
							</div>
						))}
					</div>
				) : (
					<p className="next-muted">
						尚未导入表情立绘包；支持上传多张表情图或 ZIP 压缩包。
					</p>
				)}
			</div>
		</div>
	);
}
