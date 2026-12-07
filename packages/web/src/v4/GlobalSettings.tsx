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
import { PresetLibrarySection } from "./PresetLibrarySection";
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
import { Seg, errorText, useHorizontalScrollAffordance, useToast } from "./ui";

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

type SettingsSection =
	| "channels"
	| "presets"
	| "personas"
	| "visual"
	| "lan"
	| "diagnostics"
	| "appearance";

const SECTIONS: readonly {
	readonly id: SettingsSection;
	readonly label: string;
}[] = [
	{ id: "channels", label: "模型与渠道" },
	{ id: "presets", label: "预设库" },
	{ id: "personas", label: "主角人设库" },
	{ id: "visual", label: "视觉与朗读" },
	{ id: "lan", label: "局域网配对" },
	{ id: "diagnostics", label: "用量与诊断" },
	{ id: "appearance", label: "外观与备份" },
];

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

/** 全局设置：左侧固定分组目录 + 右侧单组内容区，首屏直达模型配置与保存测试。 */
export function GlobalSettings({
	initialAuthMethods,
}: {
	readonly initialAuthMethods?: AuthMethodsView | null;
} = {}) {
	const navigate = useNavigate();
	const toast = useToast();
	const [search, setSearch] = useSearchParams();
	const rawSection = search.get("section");
	const section: SettingsSection = SECTIONS.some((s) => s.id === rawSection)
		? (rawSection as SettingsSection)
		: "channels";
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

	const selectSection = (next: SettingsSection) => {
		setSearch(next === "channels" ? {} : { section: next }, { replace: true });
	};

	const configured = view !== null && view.roles.writer !== null;
	const showLogout = isSessionAuthEnabled(authMethods) && sessionVerified;

	return (
		<section data-view="settings" className="global-settings">
			<div className="vh gs-head">
				<div>
					<h1>全局设置</h1>
					<p>
						管理模型渠道、预设库、主角人设库、视觉后端、局域网配对、用量与诊断及外观备份，跨所有故事共用。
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
							aria-current={section === item.id ? "page" : undefined}
							onClick={() => selectSection(item.id)}
						>
							{item.label}
						</button>
					))}
				</nav>

				<div className="gs-pane">
					{section === "channels" ? (
						<div className="gs-section">
							<div className="gs-section-head">
								<h2>模型与渠道</h2>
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
									<ChannelWizard
										view={view}
										onSaved={(next) => {
											setView(next);
											setAdvanced((value) => value + 1);
										}}
									/>
									<p className="muted gs-footnote">
										密钥仅写入本地环境变量文件，不会进入导出包或日志；如需多渠道保底、限流或按岗位分流，可展开下方多渠道管理。
									</p>
									<details className="advanced">
										<summary>高级配置（多渠道、保底、岗位）</summary>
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

					{section === "presets" ? (
						<div className="gs-section">
							<PresetLibrarySection />
						</div>
					) : null}

					{section === "personas" ? (
						<div className="gs-section">
							<PersonaLibrarySection />
						</div>
					) : null}

					{section === "visual" ? (
						<div className="gs-section">
							<h2>视觉与朗读</h2>
							<p className="muted">
								生图后端与工作流模板跨所有故事共用；具体故事的视觉舞台与逐段朗读开关请前往对应故事的「设置
								· 功能」启用。
							</p>
							<Suspense fallback={<p className="muted">正在加载视觉控制台…</p>}>
								<LazyImageSettings storyId={null} />
							</Suspense>
						</div>
					) : null}

					{section === "lan" ? (
						<div className="gs-section">
							<LanAccessSection />
						</div>
					) : null}

					{section === "diagnostics" ? (
						<div className="gs-section" data-testid="diagnostics-section">
							<Suspense fallback={<p className="muted">正在加载用量与诊断…</p>}>
								<LazyUsageDiagnosticsCard />
							</Suspense>
						</div>
					) : null}

					{section === "appearance" ? (
						<div className="gs-section">
							<h2>外观</h2>
							<div className="appearance-rows">
								<div className="appearance-row">
									<div>
										<strong>界面主题</strong>
										<p className="muted">
											支持亮色、暗色与 OLED
											纯黑，默认跟随系统，与阅读排版浮层实时同步。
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
											5 组高对比度白名单强调色，满足 WCAG AA 对比度要求。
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
							<hr className="gs-sep" />
							<BackupSection />
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}
