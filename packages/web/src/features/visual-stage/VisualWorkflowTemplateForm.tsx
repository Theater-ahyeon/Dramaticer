import {
	type ComfyUiSlots,
	DEFAULT_NOVELAI_PARAMETERS,
	type ImageProviderView,
	type ImageWorkflowView,
} from "@dramaticer/protocol";
import { useState } from "react";
import { api } from "../../api";
import { visualStageExtraApi } from "../../api/visual-stage-extra-api";
import { useToast } from "../../lib/toast";

export interface VisualWorkflowTemplateFormProps {
	readonly kind: "novelai" | "comfyui";
	readonly providers: readonly ImageProviderView[];
	readonly busy: boolean;
	readonly onBusyChange: (busy: boolean) => void;
	readonly onError: (error: unknown) => void;
	readonly onCreated: (workflow: ImageWorkflowView) => void;
}

export function VisualWorkflowTemplateForm({
	kind,
	providers,
	busy,
	onBusyChange,
	onError,
	onCreated,
}: VisualWorkflowTemplateFormProps) {
	const toast = useToast();
	const [naiName, setNaiName] = useState("NAI 默认模板");
	const [naiModel, setNaiModel] = useState(DEFAULT_NOVELAI_PARAMETERS.model);
	const [comfyName, setComfyName] = useState("ComfyUI 模板");
	const [comfyJson, setComfyJson] = useState("");
	const [detectedSlots, setDetectedSlots] = useState<ComfyUiSlots | null>(null);

	const handleSaveNai = async () => {
		onBusyChange(true);
		onError(null);
		try {
			const naiProvider = providers.find((p) => p.api === "novelai")?.id;
			const saved = await visualStageExtraApi.saveNovelAiTemplate({
				name: naiName.trim() || "NAI 模板",
				parameters: { ...DEFAULT_NOVELAI_PARAMETERS, model: naiModel.trim() },
				...(naiProvider ? { provider: naiProvider } : {}),
			});
			onCreated(saved);
			toast(`已保存 NovelAI 模板「${saved.name}」`);
		} catch (err) {
			onError(err);
		} finally {
			onBusyChange(false);
		}
	};

	const handleDetectComfy = async () => {
		onBusyChange(true);
		onError(null);
		try {
			const parsed = JSON.parse(comfyJson) as Parameters<
				typeof api.detectImageWorkflow
			>[0]["workflow"];
			const detection = await api.detectImageWorkflow({ workflow: parsed });
			if (detection.slots) {
				setDetectedSlots(detection.slots);
				toast("ComfyUI 节点插槽识别成功");
			} else {
				onError(
					new Error(
						`仍有未自动匹配的插槽：${detection.unresolved.join(", ") || "未知"}`,
					),
				);
			}
		} catch (err) {
			onError(err);
		} finally {
			onBusyChange(false);
		}
	};

	const handleImportComfy = async () => {
		if (!detectedSlots) return;
		onBusyChange(true);
		onError(null);
		try {
			const parsed = JSON.parse(comfyJson) as Parameters<
				typeof api.importImageWorkflow
			>[0]["workflow"];
			const saved = await api.importImageWorkflow({
				name: comfyName.trim() || "ComfyUI 工作流",
				workflow: parsed,
				slots: detectedSlots,
			});
			onCreated(saved);
			toast(`已导入 ComfyUI 工作流「${saved.name}」`);
		} catch (err) {
			onError(err);
		} finally {
			onBusyChange(false);
		}
	};

	if (kind === "novelai") {
		return (
			<div className="next-card next-stack" style={{ padding: "8px" }}>
				<div className="next-row">
					<input
						type="text"
						className="next-input"
						style={{ flex: 1 }}
						value={naiName}
						aria-label="NAI 模板名"
						onChange={(e) => setNaiName(e.target.value)}
					/>
					<input
						type="text"
						className="next-input"
						style={{ flex: 1 }}
						value={naiModel}
						aria-label="NAI 模型名"
						onChange={(e) => setNaiModel(e.target.value)}
					/>
					<button
						type="button"
						className="next-btn next-btn-primary"
						disabled={busy}
						onClick={() => void handleSaveNai()}
					>
						保存模板
					</button>
				</div>
			</div>
		);
	}

	return (
		<div className="next-card next-stack" style={{ padding: "8px" }}>
			<input
				type="text"
				className="next-input"
				value={comfyName}
				aria-label="ComfyUI 工作流名称"
				onChange={(e) => setComfyName(e.target.value)}
			/>
			<textarea
				className="next-textarea vs-mono"
				rows={4}
				placeholder="粘贴 ComfyUI API 格式 JSON…"
				value={comfyJson}
				onChange={(e) => {
					setComfyJson(e.target.value);
					setDetectedSlots(null);
				}}
			/>
			<div className="next-row">
				<button
					type="button"
					className="next-btn"
					disabled={busy || !comfyJson.trim()}
					onClick={() => void handleDetectComfy()}
				>
					识别插槽
				</button>
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={busy || !detectedSlots}
					onClick={() => void handleImportComfy()}
				>
					导入工作流
				</button>
			</div>
		</div>
	);
}
