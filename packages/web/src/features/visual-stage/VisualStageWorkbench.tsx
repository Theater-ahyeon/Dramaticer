import type {
	StageModeStateView,
	StoryPathNode,
	StorySettings,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../../api";
import { VisualDnaTab } from "./VisualDnaTab";
import { VisualExpressionStageTab } from "./VisualExpressionStageTab";
import { VisualImageGenTab } from "./VisualImageGenTab";
import { VisualTtsTab } from "./VisualTtsTab";
import "./visual-stage.css";

export type VisualStageTabId = "dna" | "imagegen" | "expressions" | "tts";

export interface VisualStageWorkbenchProps {
	readonly storyId: string;
	readonly headNodeId?: string | null;
	readonly nodes?: readonly StoryPathNode[];
	readonly settings?: StorySettings | null;
	readonly initialTab?: VisualStageTabId;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onFloorsMutated?: () => void;
	readonly onStageUpdated?: (stage: StageModeStateView) => void;
	readonly onClose?: () => void;
}

const VISUAL_STAGE_TABS: readonly {
	readonly id: VisualStageTabId;
	readonly label: string;
}[] = [
	{ id: "dna", label: "视觉 DNA" },
	{ id: "imagegen", label: "NAI / ComfyUI 生图" },
	{ id: "expressions", label: "表情舞台" },
	{ id: "tts", label: "多角色配音" },
];

/**
 * 视觉舞台与配音工作台（Wave 3 按需懒加载分包，D2 零 shell 导入）：
 * 仅在 `native.visual-stage` 启用且玩家打开舞台或工作台入口时挂载。
 */
export function VisualStageWorkbench({
	storyId,
	headNodeId = null,
	nodes: propNodes,
	settings: propSettings = null,
	initialTab = "dna",
	onSettingsUpdated,
	onFloorsMutated,
	onStageUpdated,
	onClose,
}: VisualStageWorkbenchProps) {
	const [activeTab, setActiveTab] = useState<VisualStageTabId>(initialTab);
	const [loadedNodes, setLoadedNodes] = useState<readonly StoryPathNode[]>([]);
	const [loadedHeadId, setLoadedHeadId] = useState<string | null>(headNodeId);
	const [localSettings, setLocalSettings] = useState<StorySettings | null>(
		propSettings,
	);

	useEffect(() => {
		setLocalSettings(propSettings);
	}, [propSettings]);

	useEffect(() => {
		if (propNodes !== undefined || !storyId) return;
		let cancelled = false;
		api
			.getPath(storyId, { limit: 24 })
			.then((path) => {
				if (cancelled) return;
				setLoadedNodes(path.nodes);
				setLoadedHeadId(path.headNodeId);
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [propNodes, storyId]);

	const effectiveNodes = propNodes ?? loadedNodes;
	const effectiveHeadId = headNodeId ?? loadedHeadId;

	return (
		<section
			className="next-card vs-workbench"
			aria-label="视觉舞台与多角色配音工作台"
			data-testid="visual-stage-workbench"
		>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-stack" style={{ gap: "2px" }}>
					<strong>视觉舞台与插图工坊</strong>
					<span className="next-muted">
						管理角色视觉 DNA 锁定、NAI/ComfyUI 出图、表情立绘舞台与多角色语音
					</span>
				</div>
				{onClose ? (
					<button
						type="button"
						className="next-btn next-btn-ghost"
						data-testid="visual-stage-close-btn"
						onClick={onClose}
					>
						收起
					</button>
				) : null}
			</div>

			<div className="next-tabs" role="tablist" aria-label="视觉舞台功能标签">
				{VISUAL_STAGE_TABS.map((tab) => (
					<button
						key={tab.id}
						type="button"
						role="tab"
						className="next-tab"
						aria-selected={activeTab === tab.id}
						data-testid={`visual-stage-tab-${tab.id}`}
						onClick={() => setActiveTab(tab.id)}
					>
						{tab.label}
					</button>
				))}
			</div>

			{activeTab === "dna" ? <VisualDnaTab storyId={storyId} /> : null}

			{activeTab === "imagegen" ? (
				<VisualImageGenTab
					storyId={storyId}
					settings={localSettings}
					nodes={effectiveNodes}
					headNodeId={effectiveHeadId}
					onSettingsUpdated={(next) => {
						setLocalSettings(next);
						onSettingsUpdated?.(next);
					}}
					onFloorsMutated={onFloorsMutated}
				/>
			) : null}

			{activeTab === "expressions" ? (
				<VisualExpressionStageTab
					storyId={storyId}
					headNodeId={effectiveHeadId}
					onStageUpdated={onStageUpdated}
				/>
			) : null}

			{activeTab === "tts" ? (
				<VisualTtsTab
					storyId={storyId}
					nodes={effectiveNodes}
					headNodeId={effectiveHeadId}
				/>
			) : null}
		</section>
	);
}
