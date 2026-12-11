import { Suspense, lazy, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CharacterProfilesStudio } from "./CharacterProfilesStudio";
import { LoreLibrariesStudio } from "./LoreLibrariesStudio";
import { PersonasStudio } from "./PersonasStudio";
import { PromptPresetStudio } from "./PromptPresetStudio";
import { QuickRepliesStudio } from "./QuickRepliesStudio";
import { TextTransformsStudio } from "./TextTransformsStudio";
import "./studios.css";

const LazyPanelStudio = lazy(() =>
	import("../panel-studio/PanelStudio").then((m) => ({
		default: m.PanelStudio,
	})),
);

export type AssetStudioTab =
	| "profiles"
	| "lore"
	| "presets"
	| "transforms"
	| "personas"
	| "quick-replies";

export const ASSET_STUDIO_TABS: readonly {
	readonly id: AssetStudioTab;
	readonly label: string;
}[] = [
	{ id: "profiles", label: "角色档案" },
	{ id: "lore", label: "设定库" },
	{ id: "presets", label: "预设与采样" },
	{ id: "transforms", label: "文本变换" },
	{ id: "personas", label: "主角人设" },
	{ id: "quick-replies", label: "快捷指令" },
] as const;

export function resolveAssetStudioTab(raw: string | undefined): AssetStudioTab {
	const found = ASSET_STUDIO_TABS.find((t) => t.id === raw);
	return found ? found.id : "profiles";
}

export interface AssetsStudioPageProps {
	readonly initialTab?: AssetStudioTab;
}

/** 统一一等资产库工作室（`/assets` 与 `/assets/:tab`）：纯中立层、零 v4 依赖、单套 @container 响应布局。 */
export function AssetsStudioPage({ initialTab }: AssetsStudioPageProps = {}) {
	const params = useParams();
	const navigate = useNavigate();
	const activeTab = resolveAssetStudioTab(params.tab ?? initialTab);
	const [panelStudioOpen, setPanelStudioOpen] = useState(
		params.tab === "panel-studio",
	);

	return (
		<main className="studio-root" data-testid="assets-studio-page">
			<header className="studio-head">
				<div>
					<h1 className="studio-title">资产库</h1>
					<p className="studio-sub">
						跨故事复用的角色档案、全局设定库、写作预设、文本变换、主角人设与快捷指令
					</p>
				</div>
				<button
					type="button"
					className="studio-tab"
					data-testid="assets-panel-studio-toggle"
					aria-pressed={panelStudioOpen}
					onClick={() => setPanelStudioOpen((v) => !v)}
				>
					{panelStudioOpen ? "收起 Luker 面板工坊" : "Luker 面板工坊"}
				</button>
			</header>

			{panelStudioOpen ? (
				<Suspense fallback={<p className="studio-sub">加载 Luker 面板工坊…</p>}>
					<LazyPanelStudio />
				</Suspense>
			) : null}

			<div className="studio-tabs" role="tablist" aria-label="资产库分类">
				{ASSET_STUDIO_TABS.map((tab) => (
					<button
						key={tab.id}
						type="button"
						role="tab"
						className="studio-tab"
						aria-selected={activeTab === tab.id}
						data-testid={`studio-tab-${tab.id}`}
						onClick={() => navigate(`/assets/${tab.id}`)}
					>
						{tab.label}
					</button>
				))}
			</div>

			<div role="tabpanel">
				{activeTab === "profiles" ? <CharacterProfilesStudio /> : null}
				{activeTab === "lore" ? <LoreLibrariesStudio /> : null}
				{activeTab === "presets" ? <PromptPresetStudio /> : null}
				{activeTab === "transforms" ? <TextTransformsStudio /> : null}
				{activeTab === "personas" ? <PersonasStudio /> : null}
				{activeTab === "quick-replies" ? <QuickRepliesStudio /> : null}
			</div>
		</main>
	);
}
