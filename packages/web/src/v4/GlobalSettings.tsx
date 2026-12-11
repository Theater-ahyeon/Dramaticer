import type { AuthMethodsView, ChannelsView } from "@dramaticer/protocol";
import { Suspense, lazy, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api } from "../api";
import { logoutSession } from "../api/auth-api";
import { BackupSection } from "./BackupSection";
import { ChannelWizard } from "./ChannelWizard";
import { ChannelsAdvanced } from "./ChannelsAdvanced";
import { LanAccessSection } from "./LanAccessSection";
import { PersonaLibrarySection } from "./PersonaLibrarySection";
import { GlobalPluginsSection } from "./PluginConsole";
import { PresetLibrarySection } from "./PresetLibrarySection";
import { useShellActions } from "./shell-actions";
import {
	ACCENT_PRESETS,
	type AccentPreset,
	DISPLAY_THEME_OPTIONS,
	type DisplayTheme,
	type ProseFont,
	commitAccent,
	onAccentChange,
	onDisplayThemeChange,
	onLowPowerChange,
	onProseFontChange,
	setDisplayTheme,
	setLowPower,
	setProseFont,
	storedAccent,
	storedDisplayTheme,
	storedLowPower,
	storedProseFont,
	travel,
} from "./stage";
import {
	Seg,
	TLink,
	errorText,
	useHorizontalScrollAffordance,
	useToast,
} from "./ui";
import "./w0-wiring.css";

const LazyImageSettings = lazy(() =>
	import("./ImageSettings").then((mod) => ({ default: mod.ImageSettings })),
);

const LazyUsageDiagnosticsCard = lazy(() =>
	import("./UsageDiagnosticsCard").then((mod) => ({
		default: mod.UsageDiagnosticsCard,
	})),
);

const ROLE_LABELS: Readonly<Record<string, string>> = {
	writer: "正文",
	settler: "记忆整理",
	planner: "规划",
	judge: "评测",
};

export type GlobalSettingsGroup = "models" | "assets" | "app";

const SECTIONS: readonly {
	readonly id: GlobalSettingsGroup;
	readonly label: string;
	readonly hint: string;
}[] = [
	{ id: "models", label: "模型连接", hint: "供应商密钥、写作与后台分工" },
	{ id: "assets", label: "创作资产库", hint: "人设、预设、视觉与全局扩展" },
	{ id: "app", label: "应用与数据", hint: "外观、局域网配对、备份与诊断" },
];

/** 将旧 7 分组查询参数无损收敛到 3 大意图分组。 */
export function resolveGlobalSettingsGroup(
	raw: string | null,
): GlobalSettingsGroup {
	if (
		raw === "assets" ||
		raw === "personas" ||
		raw === "presets" ||
		raw === "visual" ||
		raw === "audio" ||
		raw === "plugins"
	) {
		return "assets";
	}
	if (
		raw === "app" ||
		raw === "appearance" ||
		raw === "lan" ||
		raw === "backup" ||
		raw === "diagnostics"
	) {
		return "app";
	}
	return "models";
}

/** 校验来源故事路径，防止开放重定向，用于空间连续性「← 返回故事」条。 */
export function resolveSafeReturnStoryPath(raw: string | null): string | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (/^\/stories\/[^/?#]+(\/play)?([?#].*)?$/.test(trimmed)) {
		return trimmed;
	}
	return null;
}

/** 判断当前服务是否开启了密码或局域网会话鉴权（本地免密模式为 false）。 */
export function isSessionAuthEnabled(
	methods: AuthMethodsView | null | undefined,
): boolean {
	return Boolean(
		methods !== null &&
			methods !== undefined &&
			(methods.password || methods.pairing),
	);
}

/** 全局设置：3 大意图分组（模型连接 / 创作资产库 / 应用与数据），从故事跳来时常驻「← 返回故事」条。 */
export function GlobalSettings({
	initialAuthMethods,
}: {
	readonly initialAuthMethods?: AuthMethodsView | null;
} = {}) {
	const navigate = useNavigate();
	const toast = useToast();
	const shellActions = useShellActions();
	const [search, setSearch] = useSearchParams();
	const rawSection = search.get("section");
	const section = resolveGlobalSettingsGroup(rawSection);
	const returnStoryPath = resolveSafeReturnStoryPath(search.get("returnTo"));

	const [view, setView] = useState<ChannelsView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [authMethods, setAuthMethods] = useState<AuthMethodsView | null>(
		initialAuthMethods ?? null,
	);
	const [sessionVerified, setSessionVerified] = useState<boolean>(
		initialAuthMethods !== undefined,
	);
	const [logoutBusy, setLogoutBusy] = useState(false);
	const [displayTheme, setDisplayThemeState] =
		useState<DisplayTheme>(storedDisplayTheme);
	const [accent, setAccentState] = useState<AccentPreset>(storedAccent);
	const [lowPower, setLowPowerState] = useState<boolean>(storedLowPower);
	const [proseFont, setProseFontState] = useState<ProseFont>(storedProseFont);
	const [advanced, setAdvanced] = useState(0);
	const navRef = useHorizontalScrollAffordance<HTMLElement>(section);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换分组时将当前激活胶囊滚入视口
	useEffect(() => {
		navRef.current
			?.querySelector<HTMLElement>('[aria-current="page"]')
			?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
	}, [section, navRef]);

	// 深链（?section=personas|presets|visual|audio|lan|diagnostics）自动滚到对应子区块。
	useEffect(() => {
		if (!rawSection) return;
		const el = document.getElementById(`gs-anchor-${rawSection}`);
		el?.scrollIntoView?.({ block: "start", behavior: "smooth" });
	}, [rawSection]);

	useEffect(() => onDisplayThemeChange(setDisplayThemeState), []);
	useEffect(() => onAccentChange(setAccentState), []);
	useEffect(() => onLowPowerChange(setLowPowerState), []);
	useEffect(() => onProseFontChange(setProseFontState), []);

	const loadChannels = () => {
		setError(null);
		api
			.getChannels()
			.then((next) => {
				setSessionVerified(true);
				setView(next);
			})
			.catch((value: unknown) => {
				setSessionVerified(
					!(value instanceof ApiError && value.status === 401),
				);
				setError(errorText(value));
			});
	};

	useEffect(() => {
		let active = true;
		api
			.getChannels()
			.then((next) => {
				if (!active) return;
				setSessionVerified(true);
				setView(next);
			})
			.catch((value: unknown) => {
				if (!active) return;
				setSessionVerified(
					!(value instanceof ApiError && value.status === 401),
				);
				setError(errorText(value));
			});
		return () => {
			active = false;
		};
	}, []);

	useEffect(() => {
		if (initialAuthMethods !== undefined) return;
		let active = true;
		api.lan
			.getAuthMethods()
			.then((next) => {
				if (active) setAuthMethods(next);
			})
			.catch(() => {
				if (active) setAuthMethods(null);
			});
		return () => {
			active = false;
		};
	}, [initialAuthMethods]);

	const handleLogout = async () => {
		if (logoutBusy) return;
		setLogoutBusy(true);
		try {
			await logoutSession();
			toast("已退出登录");
			travel("/login", () => navigate("/login", { replace: true }));
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setLogoutBusy(false);
		}
	};

	const selectSection = (next: GlobalSettingsGroup) => {
		const params: Record<string, string> = {};
		if (next !== "models") params.section = next;
		if (returnStoryPath !== null) params.returnTo = returnStoryPath;
		setSearch(params, { replace: true });
	};

	const configured = view !== null && view.roles.writer !== null;
	const showLogout = isSessionAuthEnabled(authMethods) && sessionVerified;

	return (
		<section data-view="settings" className="global-settings">
			{returnStoryPath !== null ? (
				<aside
					className="setup-banner"
					data-testid="settings-return-story"
					style={{ marginBottom: 14 }}
				>
					<span>配置完成后可立即回到刚才的故事，不丢上下文与草稿。</span>
					<TLink className="btn gold sm" to={returnStoryPath}>
						← 返回故事
					</TLink>
				</aside>
			) : null}

			<div className="vh gs-head">
				<div>
					<h1>全局设置</h1>
					<p>
						按「模型连接 · 创作资产库 · 应用与数据」三组管理跨故事共用配置。
					</p>
				</div>
				{showLogout ? (
					<div className="vh-tools">
						<button
							type="button"
							className="btn ghost sm"
							data-testid="settings-logout-btn"
							disabled={logoutBusy}
							onClick={() => void handleLogout()}
						>
							{logoutBusy ? "正在退出…" : "退出登录"}
						</button>
					</div>
				) : null}
			</div>

			<div className="gs-layout">
				<nav ref={navRef} className="gs-nav" aria-label="全局设置分组">
					{SECTIONS.map((item) => (
						<button
							key={item.id}
							type="button"
							className="gs-nav-btn"
							title={item.hint}
							aria-current={section === item.id ? "page" : undefined}
							onClick={() => selectSection(item.id)}
						>
							{item.label}
						</button>
					))}
				</nav>

				<div className="gs-pane">
					{section === "models" ? (
						<div className="gs-section" data-testid="gs-group-models">
							<div className="gs-section-head">
								<h2>模型连接</h2>
								{configured && view !== null ? (
									<ul className="role-summary" aria-label="当前使用的模型">
										{Object.entries(view.roles).map(([role, alias]) => {
											const model = view.models.find(
												(item) => item.alias === alias,
											);
											return (
												<li key={role}>
													<span>{ROLE_LABELS[role] ?? role}</span>
													<b>{model?.id ?? alias ?? "未设置"}</b>
												</li>
											);
										})}
									</ul>
								) : null}
							</div>
							{error !== null ? (
								<div className="v4err" role="alert">
									<span>{error}</span>
									<button
										type="button"
										className="btn ghost sm"
										style={{ marginInlineStart: 8 }}
										onClick={loadChannels}
									>
										重试
									</button>
								</div>
							) : null}
							{view === null && error === null ? (
								<p className="muted">读取中…</p>
							) : null}
							{view !== null ? (
								<>
									{configured ? null : (
										<p className="muted gs-lead-hint">
											选一家供应商填入 API
											Key（或勾选本地服务无需密钥），保存并测试即可开始创作。
										</p>
									)}
									{view.warnings.length > 0 ? (
										<ul className="channel-warnings" aria-label="配置提醒">
											{view.warnings.map((warning) => (
												<li key={warning}>{warning}</li>
											))}
										</ul>
									) : null}
									<output className="w0-warning w0-reranker-unavailable">
										<strong>bge-reranker 连接暂不可用</strong>
										<p className="muted">
											当前渠道配置协议只提供模型与嵌入服务，没有重排序服务的读取、保存和测试字段；保存或测试入口暂未开放。
										</p>
									</output>
									<ChannelWizard
										view={view}
										onSaved={(next) => {
											setView(next);
											setAdvanced((value) => value + 1);
											if (returnStoryPath !== null) {
												toast("模型配置已保存", {
													label: "返回故事",
													onClick: () =>
														travel(returnStoryPath, () =>
															navigate(returnStoryPath),
														),
												});
											}
										}}
									/>
									<p className="muted gs-footnote">
										密钥仅写入本地环境变量文件，不会进入导出包或日志；如需多渠道保底、限流或按岗位分流，可展开下方多渠道管理。
									</p>
									<details className="advanced">
										<summary>高级配置（多渠道、保底、岗位分工）</summary>
										<ChannelsAdvanced
											key={advanced}
											initialView={view}
											onSaved={(next) => setView(next)}
										/>
									</details>
								</>
							) : null}
						</div>
					) : null}

					{section === "assets" ? (
						<div className="gs-section" data-testid="gs-group-assets">
							<h2>创作资产库</h2>
							<p className="muted">
								主角人设、写作预设、视觉生图引擎与全局扩展模块均跨故事复用。
							</p>
							<div id="gs-anchor-personas">
								<PersonaLibrarySection />
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-presets">
								<PresetLibrarySection />
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-visual">
								<h3>视觉生图</h3>
								<p className="muted">
									生图后端与工作流模板跨所有故事共用；单故事视觉舞台请在对应故事设置开启。
								</p>
								<Suspense
									fallback={<p className="muted">正在加载视觉控制台…</p>}
								>
									<LazyImageSettings storyId={null} />
								</Suspense>
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-audio">
								<h3>音频与朗读</h3>
								<p className="muted">
									朗读渠道、旁白音色与角色音色按故事保存，配置时无需开启视觉舞台。
								</p>
								<TLink
									className="btn sm"
									to={
										returnStoryPath === null
											? "/"
											: `${returnStoryPath.replace(/\/play(?=[?#]|$)/, "")}/prefs?tab=write`
									}
								>
									{returnStoryPath === null
										? "选择故事并配置朗读"
										: "打开当前故事音频设置"}
								</TLink>
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-plugins">
								<GlobalPluginsSection />
							</div>
						</div>
					) : null}

					{section === "app" ? (
						<div className="gs-section" data-testid="gs-group-app">
							<div id="gs-anchor-appearance">
								<h2>外观与阅读默认</h2>
								<div className="appearance-rows">
									<div className="appearance-row">
										<div>
											<strong>界面主题</strong>
											<p className="muted">
												支持亮色、暗色、护眼暖纸与 OLED
												纯黑，点选即刻生效并与阅读浮层同步。
											</p>
										</div>
										<Seg<DisplayTheme>
											label="外观"
											value={displayTheme}
											options={DISPLAY_THEME_OPTIONS}
											onChange={(value) => {
												setDisplayThemeState(value);
												setDisplayTheme(value);
											}}
										/>
									</div>
									<div className="appearance-row">
										<div>
											<strong>强调色</strong>
											<p className="muted">
												5 组高对比度白名单强调色，点击即刻生效。
											</p>
										</div>
										<fieldset
											className="readprefs-opts"
											aria-label="白名单强调色"
										>
											{ACCENT_PRESETS.map((opt) => (
												<button
													key={opt.v}
													type="button"
													className="btn sm readprefs-swatch"
													aria-pressed={accent === opt.v}
													onClick={() => {
														const saved = commitAccent(opt.v);
														setAccentState(saved);
													}}
												>
													<span
														className="readprefs-dot"
														data-swatch={opt.v}
														aria-hidden="true"
													/>
													<span>{opt.label}</span>
												</button>
											))}
										</fieldset>
									</div>
									<div className="appearance-row">
										<div>
											<strong>省电定格动效</strong>
											<p className="muted">
												关闭页面转场与非必要动画，降低手机与轻薄本耗电。
											</p>
										</div>
										<div className="readprefs-switch-row">
											<button
												type="button"
												className="btn sm"
												role="switch"
												aria-checked={lowPower}
												aria-label="省电定格动效"
												onClick={() => setLowPowerState(setLowPower(!lowPower))}
											>
												定格动效 · {lowPower ? "已开启" : "关闭"}
											</button>
										</div>
									</div>
									<div className="appearance-row">
										<div>
											<strong>正文字体</strong>
											<p className="muted">
												默认采用现代无衬线阅读栈，也可切为书卷衬线（思源/霞鹜）。
											</p>
										</div>
										<Seg<ProseFont>
											label="正文字体"
											value={proseFont}
											options={[
												{ v: "sans", label: "现代无衬线" },
												{ v: "serif", label: "书卷衬线" },
											]}
											onChange={(value) => {
												setProseFontState(value);
												setProseFont(value);
											}}
										/>
									</div>
								</div>
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-lan">
								<LanAccessSection />
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-backup">
								<BackupSection />
							</div>
							<hr className="gs-sep" />
							<div id="gs-anchor-diagnostics" data-testid="diagnostics-section">
								<div className="mem-between" style={{ marginBottom: 8 }}>
									<h3 style={{ margin: 0 }}>用量与诊断</h3>
									<button
										type="button"
										className="btn ghost sm"
										onClick={shellActions.openInspector}
									>
										打开检视器（Ctrl+.）
									</button>
								</div>
								<Suspense
									fallback={<p className="muted">正在加载用量与诊断…</p>}
								>
									<LazyUsageDiagnosticsCard />
								</Suspense>
							</div>
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}
