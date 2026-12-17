import type { BackupStatusView, ChannelsView } from "@dramaticer/protocol";
import {
	type ChangeEvent,
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { ASSET_STUDIO_TABS } from "../features/studios/AssetsStudioPage";
import {
	RUNTIME_COMPUTE_PROFILE_OPTIONS,
	type RuntimeComputeProfile,
	loadRuntimeComputeProfile,
	saveRuntimeComputeProfile,
} from "../lib/compute-profile";
import {
	type OnDemandModuleId,
	loadOnDemandModuleSwitch,
	subscribeOnDemandModuleSwitches,
} from "../lib/on-demand-modules";
import {
	ACCENT_PRESETS,
	type AccentPreset,
	DISPLAY_THEME_OPTIONS,
	type DisplayTheme,
	READING_THEME_PACKS,
	type ThemePackId,
	commitAccent,
	setDisplayTheme,
	setThemePack,
	storedAccent,
	storedDisplayTheme,
	storedThemePack,
} from "../lib/stage";
import { useToast } from "../lib/toast";
import { NextOnboardingWizard } from "./NextOnboardingWizard";
import { NextSettingsBackupSection } from "./NextSettingsBackupSection";
import { NextSettingsChannelsSection } from "./NextSettingsChannelsSection";
import { NextSettingsLanCard } from "./NextSettingsLanCard";
import { NextSettingsModulesSection } from "./NextSettingsModulesSection";
import { NextSettingsRenderersSection } from "./NextSettingsRenderersSection";
import { NextSettingsRerankerSection } from "./NextSettingsRerankerSection";
import { NextSyncPanel } from "./NextSyncPanel";
import { isSafeCssMode, readFileAsDataUrl } from "./appearance";
import { useNextShell } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

const LazyMcpServersPanel = lazy(() =>
	import("../features/mcp/McpServersPanel").then((m) => ({
		default: m.McpServersPanel,
	})),
);

/**
 * 3 组全局设置页：模型连接 / 创作资产库 / 应用与数据（含双轨外观与 ?safe_css=1 逃生舱）。
 */
export function NextSettingsView() {
	const navigate = useNavigate();
	const location = useLocation();
	const toast = useToast();
	const { appearance, updateAppearance, setActiveStoryId, activeStoryId } =
		useNextShell();
	const safeCss = isSafeCssMode(location.search);

	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [backup, setBackup] = useState<BackupStatusView | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [wizardOpen, setWizardOpen] = useState(false);
	const [theme, setThemeState] = useState<DisplayTheme>(storedDisplayTheme);
	const [themePack, setThemePackState] = useState<ThemePackId>(storedThemePack);
	const [accent, setAccentState] = useState<AccentPreset>(storedAccent);
	const [cssDraft, setCssDraft] = useState(appearance.customCss);
	const [computeProfile, setComputeProfile] = useState<RuntimeComputeProfile>(
		() => loadRuntimeComputeProfile(),
	);
	const [mcpEnabled, setMcpEnabled] = useState<boolean>(() =>
		loadOnDemandModuleSwitch("native.mcp", false),
	);

	useEffect(() => {
		setMcpEnabled(loadOnDemandModuleSwitch("native.mcp", false));
		return subscribeOnDemandModuleSwitches((switches) => {
			setMcpEnabled(switches["native.mcp"] === true);
		});
	}, []);

	const handleModuleSwitchesChange = useCallback(
		(switches: Record<OnDemandModuleId, boolean>) => {
			setMcpEnabled(switches["native.mcp"] === true);
		},
		[],
	);

	useEffect(() => {
		setCssDraft(appearance.customCss);
	}, [appearance.customCss]);

	const refreshSettingsState = useCallback(async () => {
		const [chRes, bkRes] = await Promise.allSettled([
			api.getChannels(),
			api.getBackupStatus(),
		]);
		if (chRes.status === "fulfilled") setChannels(chRes.value);
		else setError(chRes.reason);
		if (bkRes.status === "fulfilled") setBackup(bkRes.value);
		else {
			setError(bkRes.reason);
			throw bkRes.reason;
		}
	}, []);

	useEffect(() => {
		let cancelled = false;
		Promise.allSettled([api.getChannels(), api.getBackupStatus()]).then(
			([chRes, bkRes]) => {
				if (cancelled) return;
				if (chRes.status === "fulfilled") setChannels(chRes.value);
				else setError(chRes.reason);
				if (bkRes.status === "fulfilled") setBackup(bkRes.value);
			},
		);
		return () => {
			cancelled = true;
		};
	}, []);

	const handleBackupRestored = useCallback(async () => {
		setActiveStoryId(null);
		await refreshSettingsState();
	}, [refreshSettingsState, setActiveStoryId]);

	const handlePlayDemo = async () => {
		try {
			const res = await api.createDemoStory();
			setActiveStoryId(res.story.id);
			toast(`已就绪示例故事「${res.story.title}」（0-LLM 本地生成）`);
			navigate(`/stories/${encodeURIComponent(res.story.id)}/play`);
		} catch (err) {
			setError(err);
		}
	};

	const handleMediaUpload =
		(kind: "avatar" | "wallpaper" | "font") =>
		async (event: ChangeEvent<HTMLInputElement>) => {
			const file = event.target.files?.[0];
			if (!file) return;
			try {
				const dataUrl = await readFileAsDataUrl(file);
				if (kind === "avatar") {
					updateAppearance({ avatarDataUrl: dataUrl });
					toast("已更新玩家头像");
				} else if (kind === "wallpaper") {
					updateAppearance({ wallpaperDataUrl: dataUrl });
					toast("已应用自定义壁纸");
				} else {
					const name = file.name.replace(/\.[^.]+$/, "") || "UserCustomFont";
					updateAppearance({
						customFontDataUrl: dataUrl,
						customFontName: name,
					});
					toast(`已加载自定义字体「${name}」`);
				}
			} catch (err) {
				setError(err);
			}
		};

	return (
		<main className="next-page" data-testid={NEXT_TESTIDS.settingsView}>
			<header className="next-page-head">
				<div>
					<h1 className="next-page-title">设置</h1>
					<p className="next-muted">模型连接、创作资产库入口与外观数据管理</p>
				</div>
			</header>

			<ErrorNotice error={error} />

			{/* 第 1 组：模型连接与渠道管理 */}
			<section
				className="next-card next-stack"
				data-testid={NEXT_TESTIDS.settingsGroupModels}
			>
				<h2>模型连接</h2>
				{channels === null ? (
					<p className="next-muted">正在读取模型渠道配置…</p>
				) : (
					<>
						<div className="next-row">
							<span className="next-badge">
								写作：{channels.roles.writer ?? "未配置"}
							</span>
							<span className="next-badge">
								场记与结算：{channels.roles.settler ?? "未配置"}
							</span>
							<span className="next-badge">
								导演规划：{channels.roles.planner ?? "未配置"}
							</span>
						</div>
						{channels.warnings.length > 0 ? (
							<div className="next-muted">
								{channels.warnings.map((w) => (
									<div key={w}>提示：{w}</div>
								))}
							</div>
						) : null}
					</>
				)}
			</section>

			{/* 高级配置：渠道与模型岗位、重排序服务 */}
			<section
				className="next-card next-stack"
				data-testid={NEXT_TESTIDS.channelsAdvanced}
			>
				<h2>高级配置</h2>
				<h3>渠道与模型岗位</h3>
				{channels === null ? (
					<p className="next-muted">正在读取模型渠道配置…</p>
				) : (
					<>
						<NextSettingsChannelsSection
							channels={channels}
							onChannelsChange={setChannels}
							onOpenWizard={() => setWizardOpen(true)}
						/>
						<NextSettingsRerankerSection
							channels={channels}
							onChannelsChange={setChannels}
						/>
					</>
				)}
			</section>

			{/* 第 2 组：创作资产库 */}
			<section
				className="next-card next-stack"
				data-testid={NEXT_TESTIDS.settingsGroupAssets}
			>
				<h2>创作资产库</h2>
				<p className="next-muted">
					统一管理跨故事复用的角色档案、全局设定库、预设、文本变换、主角人设与快捷指令。
				</p>
				<div className="next-row">
					{ASSET_STUDIO_TABS.map((tab) => (
						<button
							key={tab.id}
							type="button"
							className="next-btn"
							onClick={() => navigate(`/assets/${tab.id}`)}
						>
							{tab.label}
						</button>
					))}
				</div>
			</section>

			{/* 第 3 组：应用与数据（含双轨外观与自定义 CSS） */}
			<section
				className="next-card next-stack"
				data-testid={NEXT_TESTIDS.settingsGroupApp}
			>
				<h2>应用与数据</h2>

				<div className="next-stack">
					<strong>纸与墨默认外观</strong>
					<div className="next-row">
						{DISPLAY_THEME_OPTIONS.map((opt) => (
							<button
								key={opt.v}
								type="button"
								className={
									themePack === "default" && theme === opt.v
										? "next-btn next-btn-primary"
										: "next-btn"
								}
								onClick={() => {
									setDisplayTheme(opt.v);
									setThemeState(opt.v);
									setThemePackState("default");
								}}
							>
								{opt.label}
							</button>
						))}
					</div>
					<div className="next-stack">
						<strong>纸与墨阅读主题包</strong>
						<div className="next-row">
							{READING_THEME_PACKS.map((pack) => (
								<button
									key={pack.id}
									type="button"
									className={
										themePack === pack.id
											? "next-btn next-btn-primary"
											: "next-btn"
									}
									data-testid={`${NEXT_TESTIDS.themePackPrefix}${pack.id}`}
									onClick={() => {
										const nextPack = setThemePack(pack.id);
										setThemePackState(nextPack);
										setThemeState(storedDisplayTheme());
									}}
								>
									{pack.label}
								</button>
							))}
						</div>
					</div>
					<div className="next-row">
						{ACCENT_PRESETS.map((preset) => (
							<button
								key={preset.v}
								type="button"
								className={
									accent === preset.v ? "next-btn next-btn-primary" : "next-btn"
								}
								onClick={() => {
									commitAccent(preset.v);
									setAccentState(preset.v);
								}}
							>
								{preset.label}
							</button>
						))}
					</div>
				</div>

				<div className="next-stack">
					<strong>个性外观轨道（可选头像 / 壁纸 / 字体 / 自定义 CSS）</strong>
					<div className="next-row">
						<label className="next-btn">
							上传头像
							<input
								type="file"
								accept="image/*"
								hidden
								data-testid={NEXT_TESTIDS.settingsAvatarInput}
								onChange={(event) => void handleMediaUpload("avatar")(event)}
							/>
						</label>
						<label className="next-btn">
							上传壁纸
							<input
								type="file"
								accept="image/*"
								hidden
								data-testid={NEXT_TESTIDS.settingsWallpaperInput}
								onChange={(event) => void handleMediaUpload("wallpaper")(event)}
							/>
						</label>
						<label className="next-btn">
							上传字体
							<input
								type="file"
								accept=".woff2,.woff,.ttf,.otf"
								hidden
								data-testid={NEXT_TESTIDS.settingsFontInput}
								onChange={(event) => void handleMediaUpload("font")(event)}
							/>
						</label>
						{appearance.wallpaperDataUrl ||
						appearance.avatarDataUrl ||
						appearance.customFontDataUrl ? (
							<button
								type="button"
								className="next-btn next-btn-ghost"
								onClick={() => {
									updateAppearance({
										avatarDataUrl: null,
										wallpaperDataUrl: null,
										customFontDataUrl: null,
										customFontName: null,
									});
									toast("已清除自定义媒体外观");
								}}
							>
								还原默认媒体
							</button>
						) : null}
					</div>

					{safeCss ? (
						<div
							role="alert"
							className="next-health-alert"
							data-testid={NEXT_TESTIDS.settingsSafeCssBanner}
						>
							当前处于安全样式模式（?safe_css=1），已暂停注入自定义 CSS。
						</div>
					) : null}

					<textarea
						className="next-textarea"
						rows={4}
						placeholder="自定义 CSS（实时注入 #dramaticer-user-css；遇到布局异常可访问 ?safe_css=1 应急恢复）"
						value={cssDraft}
						onChange={(event) => setCssDraft(event.target.value)}
						data-testid={NEXT_TESTIDS.settingsCustomCssInput}
					/>
					<div className="next-row">
						<button
							type="button"
							className="next-btn next-btn-primary"
							data-testid={NEXT_TESTIDS.settingsCustomCssSave}
							onClick={() => {
								updateAppearance({ customCss: cssDraft });
								toast(
									safeCss
										? "已保存自定义 CSS（当前 ?safe_css=1 未生效）"
										: "已应用自定义 CSS",
								);
							}}
						>
							应用自定义 CSS
						</button>
					</div>
				</div>

				<div className="next-stack">
					<strong>后台算力档位（RuntimeComputeProfile · 默认精简）</strong>
					<div className="next-row">
						<select
							className="next-select"
							style={{ maxWidth: "320px" }}
							aria-label="全局后台算力档位"
							value={computeProfile}
							data-testid={NEXT_TESTIDS.computeProfileSelect}
							onChange={(event) => {
								const next = saveRuntimeComputeProfile(
									event.target.value as RuntimeComputeProfile,
									{ manualByPlayer: true },
								);
								setComputeProfile(next);
								toast(`已手动切换后台算力档位：${next}`);
							}}
						>
							{RUNTIME_COMPUTE_PROFILE_OPTIONS.map((opt) => (
								<option key={opt.id} value={opt.id}>
									{opt.label}（{opt.badge}）
								</option>
							))}
						</select>
					</div>
				</div>

				<NextSettingsBackupSection
					backup={backup}
					onRestored={handleBackupRestored}
					onError={setError}
				/>
			</section>

			{activeStoryId ? (
				<NextSettingsRenderersSection storyId={activeStoryId} />
			) : null}

			<NextSettingsModulesSection
				onSwitchesChange={handleModuleSwitchesChange}
			/>

			{mcpEnabled ? (
				<Suspense fallback={<p className="next-muted">加载 MCP 工具服务…</p>}>
					<LazyMcpServersPanel />
				</Suspense>
			) : null}

			<NextSettingsLanCard />

			<NextSyncPanel />

			<NextOnboardingWizard
				open={wizardOpen}
				channels={channels}
				onClose={() => setWizardOpen(false)}
				onComplete={(updated) => {
					setChannels(updated);
					setWizardOpen(false);
				}}
				onPlayDemo={() => void handlePlayDemo()}
			/>
		</main>
	);
}
