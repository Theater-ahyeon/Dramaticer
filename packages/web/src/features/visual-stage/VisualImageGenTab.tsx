import {
	DEFAULT_IMAGE_CONFIG,
	IMAGE_SHOTS,
	type ImageConfig,
	type ImageProviderView,
	type ImageShot,
	type ImageWorkflowView,
	type NodeImage,
	type StoryPathNode,
	type StorySettings,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { visualStageExtraApi } from "../../api/visual-stage-extra-api";
import { ErrorNotice } from "../../components/ErrorNotice";
import { useToast } from "../../lib/toast";
import { VisualWorkflowTemplateForm } from "./VisualWorkflowTemplateForm";

const SHOT_LABELS: Readonly<Record<ImageShot, string>> = {
	"close-up": "近景特写",
	medium: "中景人物",
	wide: "远景场面",
	scenery: "纯风景",
};

export interface VisualImageGenTabProps {
	readonly storyId: string;
	readonly settings: StorySettings | null;
	readonly nodes: readonly StoryPathNode[];
	readonly headNodeId: string | null;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onFloorsMutated?: () => void;
}

export function VisualImageGenTab({
	storyId,
	settings,
	nodes,
	headNodeId,
	onSettingsUpdated,
	onFloorsMutated,
}: VisualImageGenTabProps) {
	const toast = useToast();
	const assistantNodes = useMemo(
		() => nodes.filter((n) => n.role === "assistant"),
		[nodes],
	);
	const defaultNodeId =
		(headNodeId && assistantNodes.some((n) => n.id === headNodeId)
			? headNodeId
			: assistantNodes.at(-1)?.id) ?? "";

	const [providers, setProviders] = useState<readonly ImageProviderView[]>([]);
	const [workflows, setWorkflows] = useState<readonly ImageWorkflowView[]>([]);
	const [selectedWorkflowId, setSelectedWorkflowId] = useState(
		settings?.imageConfig?.workflowId ?? "",
	);
	const [targetNodeId, setTargetNodeId] = useState(defaultNodeId);
	const [scenePrompt, setScenePrompt] = useState("");
	const [charactersInput, setCharactersInput] = useState("");
	const [shot, setShot] = useState<ImageShot>("medium");
	const [moodInput, setMoodInput] = useState("");
	const [nodeImages, setNodeImages] = useState<readonly NodeImage[]>([]);
	const [loadingMeta, setLoadingMeta] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const [templateEditorKind, setTemplateEditorKind] = useState<
		"none" | "novelai" | "comfyui" | "mcp"
	>("none");

	useEffect(() => {
		if (!targetNodeId && defaultNodeId) {
			setTargetNodeId(defaultNodeId);
		}
	}, [defaultNodeId, targetNodeId]);

	const loadWorkflowsAndProviders = useCallback(async () => {
		setLoadingMeta(true);
		setError(null);
		try {
			const [provRes, wfRes] = await Promise.all([
				api.getImageProviders(),
				api.getImageWorkflows(),
			]);
			setProviders(provRes.providers);
			setWorkflows(wfRes.workflows);
			setSelectedWorkflowId((prev) => {
				if (prev && wfRes.workflows.some((w) => w.id === prev)) return prev;
				const fromSettings = settings?.imageConfig?.workflowId;
				if (
					fromSettings &&
					wfRes.workflows.some((w) => w.id === fromSettings)
				) {
					return fromSettings;
				}
				return wfRes.workflows[0]?.id ?? "";
			});
		} catch (err) {
			setError(err);
		} finally {
			setLoadingMeta(false);
		}
	}, [settings?.imageConfig?.workflowId]);

	useEffect(() => {
		void loadWorkflowsAndProviders();
	}, [loadWorkflowsAndProviders]);

	const refreshNodeImages = useCallback(async (nodeId: string) => {
		if (!nodeId) {
			setNodeImages([]);
			return;
		}
		try {
			const res = await api.getNodeImages(nodeId);
			setNodeImages(res.images);
		} catch (err) {
			setError(err);
		}
	}, []);

	useEffect(() => {
		if (targetNodeId) {
			void refreshNodeImages(targetNodeId);
		}
	}, [targetNodeId, refreshNodeImages]);

	const hasActiveImageJob = nodeImages.some(
		(img) => img.status === "pending" || img.status === "running",
	);

	useEffect(() => {
		if (!targetNodeId || !hasActiveImageJob || typeof window === "undefined") {
			return;
		}
		const timer = window.setInterval(() => {
			void api
				.getNodeImages(targetNodeId)
				.then((res) => {
					setNodeImages(res.images);
					if (
						!res.images.some(
							(i) => i.status === "pending" || i.status === "running",
						)
					) {
						onFloorsMutated?.();
					}
				})
				.catch(() => {});
		}, 1500);
		return () => window.clearInterval(timer);
	}, [targetNodeId, hasActiveImageJob, onFloorsMutated]);

	const ensureImageConfigReady = async (workflowId: string) => {
		const base: ImageConfig = settings?.imageConfig ?? DEFAULT_IMAGE_CONFIG;
		const nextMode = base.mode === "off" ? "manual" : base.mode;
		if (base.mode === nextMode && base.workflowId === workflowId) return;
		const updated = await api.updateSettings(storyId, {
			imageConfig: { ...base, mode: nextMode, workflowId },
		});
		onSettingsUpdated?.(updated);
	};

	const handleGenerateIllustration = async () => {
		if (!targetNodeId) {
			setError(new Error("请先选择一个助手楼层"));
			return;
		}
		const scene = scenePrompt.trim();
		if (!scene) {
			setError(new Error("请填写画面场景描述"));
			return;
		}
		if (!selectedWorkflowId) {
			setError(new Error("请先选择或创建一个生图工作流"));
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await ensureImageConfigReady(selectedWorkflowId);
			const characters = charactersInput
				.split(/[,，]+/)
				.map((s) => s.trim())
				.filter(Boolean);
			const created = await visualStageExtraApi.generateNodeImage(
				targetNodeId,
				{
					scene,
					shot,
					...(characters.length > 0 ? { characters } : {}),
					...(moodInput.trim() ? { mood: moodInput.trim() } : {}),
				},
			);
			toast(`已入队生图任务（${created.status}）`);
			await refreshNodeImages(targetNodeId);
			onFloorsMutated?.();
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const handleOrganizeFloor = async () => {
		if (!targetNodeId || !selectedWorkflowId) return;
		setBusy(true);
		setError(null);
		try {
			await ensureImageConfigReady(selectedWorkflowId);
			const res = await api.organizeNodeImages(storyId, targetNodeId);
			toast(`已入队画面整理任务（#${res.jobId}）`);
			await refreshNodeImages(targetNodeId);
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const selectedWorkflow =
		workflows.find((w) => w.id === selectedWorkflowId) ?? null;

	return (
		<div className="next-stack" data-testid="visual-stage-imagegen-panel">
			<ErrorNotice error={error} />

			<div className="next-card next-stack" style={{ padding: "10px" }}>
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<strong>生图后端与工作流选择（NAI / ComfyUI）</strong>
					<span className="next-badge">已配置后端：{providers.length} 个</span>
				</div>

				{loadingMeta ? (
					<p className="next-muted">正在读取生图后端与工作流…</p>
				) : (
					<div className="next-row">
						<select
							className="next-select"
							style={{ flex: "1 1 200px" }}
							aria-label="选择生图工作流"
							value={selectedWorkflowId}
							data-testid="visual-workflow-select"
							onChange={(e) => setSelectedWorkflowId(e.target.value)}
						>
							{workflows.length === 0 ? (
								<option value="">暂无可用工作流</option>
							) : (
								workflows.map((wf) => (
									<option key={wf.id} value={wf.id}>
										[
										{wf.kind === "novelai"
											? "NovelAI"
											: wf.kind === "openai"
												? "OpenAI"
												: wf.kind === "mcp"
													? "MCP"
													: "ComfyUI"}
										] {wf.name}（{wf.provider}）
									</option>
								))
							)}
						</select>
						<button
							type="button"
							className="next-btn"
							data-testid="visual-workflow-new-nai-btn"
							onClick={() =>
								setTemplateEditorKind((k) =>
									k === "novelai" ? "none" : "novelai",
								)
							}
						>
							新建 NAI 模板
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid="visual-workflow-new-comfy-btn"
							onClick={() =>
								setTemplateEditorKind((k) =>
									k === "comfyui" ? "none" : "comfyui",
								)
							}
						>
							导入 ComfyUI JSON
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid="visual-workflow-new-mcp-btn"
							onClick={() =>
								setTemplateEditorKind((current) =>
									current === "mcp" ? "none" : "mcp",
								)
							}
						>
							绑定 MCP 生图
						</button>
					</div>
				)}

				{selectedWorkflow ? (
					<div className="next-muted vs-mono">
						当前工作流：{selectedWorkflow.kind} · 后端{" "}
						{selectedWorkflow.provider}
					</div>
				) : null}

				{templateEditorKind !== "none" ? (
					<VisualWorkflowTemplateForm
						kind={templateEditorKind}
						providers={providers}
						busy={busy}
						onBusyChange={setBusy}
						onError={setError}
						onCreated={(saved) => {
							setWorkflows((prev) => [
								saved,
								...prev.filter((item) => item.id !== saved.id),
							]);
							setSelectedWorkflowId(saved.id);
							setTemplateEditorKind("none");
						}}
					/>
				) : null}
			</div>

			<div className="next-card next-stack" style={{ padding: "10px" }}>
				<strong>为楼层生成插图</strong>
				<div className="next-row">
					<select
						className="next-select"
						style={{ flex: "1 1 200px" }}
						aria-label="目标楼层"
						value={targetNodeId}
						data-testid="visual-floor-select"
						onChange={(e) => setTargetNodeId(e.target.value)}
					>
						{assistantNodes.length === 0 ? (
							<option value="">暂无可用助手楼层</option>
						) : (
							assistantNodes.map((node, idx) => (
								<option key={node.id} value={node.id}>
									第 {idx + 1} 叙事楼 · {node.raw.slice(0, 24)}
								</option>
							))
						)}
					</select>
					<select
						className="next-select"
						style={{ width: "130px" }}
						aria-label="景别"
						value={shot}
						onChange={(e) => setShot(e.target.value as ImageShot)}
					>
						{IMAGE_SHOTS.map((s) => (
							<option key={s} value={s}>
								{SHOT_LABELS[s]}
							</option>
						))}
					</select>
				</div>

				<textarea
					className="next-textarea"
					rows={2}
					placeholder="输入场景画面描述（如：雨夜灯塔石阶，微光透出雾气）"
					aria-label="插图场景描述"
					value={scenePrompt}
					data-testid="visual-scene-prompt-input"
					onChange={(e) => setScenePrompt(e.target.value)}
				/>

				<div className="next-row">
					<input
						type="text"
						className="next-input"
						style={{ flex: "1 1 140px" }}
						placeholder="出场角色（逗号分隔，可选）"
						aria-label="出场角色"
						value={charactersInput}
						onChange={(e) => setCharactersInput(e.target.value)}
					/>
					<input
						type="text"
						className="next-input"
						style={{ width: "120px" }}
						placeholder="氛围（可选）"
						aria-label="插图氛围"
						value={moodInput}
						onChange={(e) => setMoodInput(e.target.value)}
					/>
					<button
						type="button"
						className="next-btn"
						disabled={busy || !targetNodeId || !selectedWorkflowId}
						data-testid="visual-organize-btn"
						onClick={() => void handleOrganizeFloor()}
					>
						AI 整理画面
					</button>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy || !targetNodeId || !selectedWorkflowId}
						data-testid="visual-generate-image-btn"
						onClick={() => void handleGenerateIllustration()}
					>
						{busy ? "提交中…" : "生成本楼插图"}
					</button>
				</div>

				{nodeImages.length > 0 ? (
					<div className="next-stack" data-testid="visual-node-images-list">
						{nodeImages.map((img) => (
							<div
								key={img.id}
								className="next-card next-stack"
								style={{ padding: "8px" }}
								data-testid={`visual-node-image-${img.id}`}
							>
								<div
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<span
										className={`next-badge ${
											img.status === "done"
												? "vs-status-ok"
												: img.status === "failed"
													? "vs-status-bad"
													: "vs-status-warn"
										}`}
									>
										{img.status === "done"
											? "已完成"
											: img.status === "failed"
												? "生成失败"
												: img.status === "running"
													? "出图进行中…"
													: "排队等待中…"}
									</span>
									<div className="next-row">
										{img.status === "failed" ? (
											<button
												type="button"
												className="next-btn"
												onClick={() =>
													void api
														.retryImage(img.id)
														.then(() => refreshNodeImages(targetNodeId))
														.catch(setError)
												}
											>
												重试
											</button>
										) : null}
										{img.status !== "running" ? (
											<>
												<button
													type="button"
													className="next-btn"
													onClick={() =>
														void api
															.redrawImage(img.id, { mode: "new_seed" })
															.then(() => refreshNodeImages(targetNodeId))
															.catch(setError)
													}
												>
													换种子重绘
												</button>
												<button
													type="button"
													className="next-btn next-btn-ghost"
													onClick={() =>
														void api
															.deleteImage(img.id)
															.then(() => {
																onFloorsMutated?.();
																return refreshNodeImages(targetNodeId);
															})
															.catch(setError)
													}
												>
													删除
												</button>
											</>
										) : null}
									</div>
								</div>
								{img.error ? (
									<div className="next-muted" role="alert">
										失败原因：{img.error}
									</div>
								) : null}
								{img.status === "done" && img.url ? (
									<img
										src={img.url}
										alt={img.title ?? "生成插图"}
										className="vs-thumb-img"
										style={{ height: "140px" }}
									/>
								) : null}
							</div>
						))}
					</div>
				) : (
					<p className="next-muted">当前选中楼层暂无插图记录</p>
				)}
			</div>
		</div>
	);
}
