import type { BackupStatusView, ChannelsView } from "@dramaticer/protocol";
import { type ChangeEvent, Suspense, lazy, useEffect, useState } from "react";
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
	ACCENT_PRESETS,
	type AccentPreset,
	DISPLAY_THEME_OPTIONS,
	type DisplayTheme,
	commitAccent,
	setDisplayTheme,
	storedAccent,
	storedDisplayTheme,
} from "../lib/stage";
import {
	exportBackupFile,
	exportDiagnosticsBundleFile,
	exportLightHotBackupFile,
} from "../lib/story-export";
import { useToast } from "../lib/toast";
import { isSafeCssMode, readFileAsDataUrl } from "./appearance";
import { useNextShell } from "./next-context";
import { NEXT_TESTIDS } from "./testids";

const LazyAudioBgmStudio = lazy(() =>
	import("../features/audio-bgm/AudioBgmStudio").then((m) => ({
		default: m.AudioBgmStudio,
	})),
);

/**
 * 3 组全局设置页：模型连接 / 创作资产库 / 应用与数据（含双轨外观与 ?safe_css=1 逃生舱）。
 */
export function NextSettingsView() {
	const navigate = useNavigate();
	const location = useLocation();
	const toast = useToast();
	const { appearance, updateAppearance } = useNextShell();
	const safeCss = isSafeCssMode(location.search);

	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [backup, setBackup] = useState<BackupStatusView | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [probing, setProbing] = useState<string | null>(null);
	const [theme, setThemeState] = useState<DisplayTheme>(storedDisplayTheme);
	const [accent, setAccentState] = useState<AccentPreset>(storedAccent);
	const [cssDraft, setCssDraft] = useState(appearance.customCss);
	const [computeProfile, setComputeProfile] = useState<RuntimeComputeProfile>(
		() => loadRuntimeComputeProfile(),
	);
	const [audioStudioOpen, setAudioStudioOpen] = useState(false);

	useEffect(() => {
		setCssDraft(appearance.customCss);
	}, [appearance.customCss]);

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

	const handleProbe = async (alias: string) => {
		setProbing(alias);
		try {
			const res = await api.probeChannel({ alias });
			toast(
				`模型 ${res.alias}（${res.channel}）连通正常（${res.probe.modelId}）`,
			);
		} catch (err) {
			setError(err);
		} finally {
			setProbing(null);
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

			{/* 第 1 组：模型连接 */}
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
						<div className="next-stack">
							{channels.models.map((model) => (
								<div
									key={model.alias}
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<span>
										<strong>{model.alias}</strong>{" "}
										<span className="next-muted">
											({model.id} · 渠道 {model.channels.join(", ") || "无"})
										</span>
									</span>
									<button
										type="button"
										className="next-btn"
										disabled={probing === model.alias}
										onClick={() => void handleProbe(model.alias)}
									>
										{probing === model.alias ? "测通中…" : "测试连通"}
									</button>
								</div>
							))}
						</div>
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
									theme === opt.v ? "next-btn next-btn-primary" : "next-btn"
								}
								onClick={() => {
									setDisplayTheme(opt.v);
									setThemeState(opt.v);
								}}
							>
								{opt.label}
							</button>
						))}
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
						<button
							type="button"
							className={
								audioStudioOpen ? "next-btn next-btn-primary" : "next-btn"
							}
							data-testid={NEXT_TESTIDS.settingsAudioStudioToggle}
							onClick={() => setAudioStudioOpen((v) => !v)}
						>
							{audioStudioOpen ? "收起语音与 BGM 工坊" : "语音与 BGM 工坊"}
						</button>
					</div>
					{audioStudioOpen ? (
						<Suspense fallback={<p className="next-muted">加载音频工坊…</p>}>
							<LazyAudioBgmStudio />
						</Suspense>
					) : null}
				</div>

				<div className="next-stack">
					<strong>数据备份与脱敏诊断</strong>
					<div className="next-row">
						<span className="next-muted">
							{backup
								? `数据库大小约 ${Math.max(1, Math.round(backup.dbSizeBytes / 1024))} KB`
								: "本地 SQLite 单库存储"}
						</span>
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.exportLightBackupBtn}
							onClick={() => void exportLightHotBackupFile()}
						>
							轻量热备（事实表）
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.exportDiagnosticsBtn}
							onClick={() => void exportDiagnosticsBundleFile()}
						>
							导出脱敏诊断包
						</button>
						<button
							type="button"
							className="next-btn"
							onClick={() => void exportBackupFile("light")}
						>
							导出数据库备份
						</button>
					</div>
				</div>
			</section>
		</main>
	);
}
