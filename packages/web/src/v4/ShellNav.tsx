import { Mark } from "./Backdrop";
import type { Theme } from "./stage";
import { TLink } from "./ui";

type NavIconKind =
	| "library"
	| "back"
	| "play"
	| "memory"
	| "outline"
	| "lore"
	| "prefs"
	| "worldsmith"
	| "canon"
	| "settings"
	| "assistant"
	| "inspector"
	| "more"
	| "collapse";

function navIconPaths(kind: NavIconKind) {
	switch (kind) {
		case "library":
			return (
				<>
					<path d="M4 19.5V5a2 2 0 0 1 2-2h3v16.5H6a2 2 0 0 0-2 2Z" />
					<path d="M9 3h5v16.5H9" />
					<path d="M14 4.5 19.5 6v14.5L14 19" />
				</>
			);
		case "back":
			return <path d="m15 18-6-6 6-6" />;
		case "play":
			return (
				<>
					<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5Z" />
					<path d="M8 7h8M8 11h6" />
				</>
			);
		case "memory":
			return (
				<>
					<circle cx="12" cy="12" r="8.5" />
					<path d="M12 7.5V12l3 2" />
				</>
			);
		case "outline":
			return (
				<>
					<circle cx="6" cy="6" r="2.5" />
					<circle cx="18" cy="12" r="2.5" />
					<circle cx="6" cy="18" r="2.5" />
					<path d="M8.5 6.8 15.5 11M15.5 13l-7 4.2" />
				</>
			);
		case "lore":
			return (
				<>
					<path d="M5 4h14v16H5z" />
					<path d="M9 8h6M9 12h6M9 16h4" />
				</>
			);
		case "prefs":
			return (
				<>
					<path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
					<circle cx="16" cy="7" r="2" />
					<circle cx="10" cy="17" r="2" />
				</>
			);
		case "worldsmith":
			return (
				<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />
			);
		case "canon":
			return (
				<>
					<path d="M4 5.5C4 4.7 4.7 4 5.5 4H11a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H5.5A1.5 1.5 0 0 1 4 16.5Z" />
					<path d="M20 5.5C20 4.7 19.3 4 18.5 4H13a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h5.5a1.5 1.5 0 0 0 1.5-1.5Z" />
				</>
			);
		case "settings":
			return (
				<>
					<circle cx="12" cy="12" r="3" />
					<path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 .9-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5.9H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z" />
				</>
			);
		case "assistant":
			return (
				<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 1 1 16.1-3.8Z" />
			);
		case "inspector":
			return <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />;
		case "more":
			return (
				<>
					<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
					<circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
					<circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
				</>
			);
		case "collapse":
			return (
				<>
					<rect x="3" y="4" width="18" height="16" rx="2" />
					<path d="M9 4v16" />
				</>
			);
	}
}

/** 统一 16×16 线性 SVG 图标（stroke-width: 1.75，零外部图标库）。 */
function NavIcon({ kind }: { readonly kind: NavIconKind }) {
	return (
		<svg
			viewBox="0 0 24 24"
			width="16"
			height="16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className="nav-ic"
		>
			{navIconPaths(kind)}
		</svg>
	);
}

const STORY_NAV = [
	{
		view: "play",
		icon: "play" as const,
		label: "故事",
		title: "故事 · 正文舞台",
		mobilePrimary: true,
	},
	{
		view: "memory",
		icon: "memory" as const,
		label: "记忆",
		title: "记忆 · 世界与记忆工作台",
		mobilePrimary: true,
	},
	{
		view: "outline",
		icon: "outline" as const,
		label: "走向",
		title: "走向 · 剧情走向与因果线",
		mobilePrimary: true,
	},
	{
		view: "lore",
		icon: "lore" as const,
		label: "设定",
		title: "设定 · 世界法则与兼容扩展",
		mobilePrimary: true,
	},
	{
		view: "prefs",
		icon: "prefs" as const,
		label: "设置",
		title: "设置 · 创作与兼容配置",
		mobilePrimary: false,
	},
] as const;

const GLOBAL_NAV = [
	{
		id: "assets",
		to: "/assets",
		icon: "lore" as const,
		label: "资产库",
		title: "资产库",
	},
	{
		id: "worldsmith",
		to: "/worldsmith",
		icon: "worldsmith" as const,
		label: "工坊与原著",
		title: "创世工坊与原著书架",
	},
	{
		id: "settings",
		to: "/settings",
		icon: "settings" as const,
		label: "全局设置",
		title: "全局设置",
	},
] as const;

const THEME_LABEL: Record<Theme, string> = {
	auto: "跟随系统",
	dark: "暗",
	light: "亮",
};

/** 外观按钮的三态图标：太阳、月亮、半明半暗。 */
function ThemeIcon({ theme }: { readonly theme: Theme }) {
	if (theme === "dark") {
		return (
			<svg
				viewBox="0 0 24 24"
				width="18"
				height="18"
				aria-hidden="true"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
			</svg>
		);
	}
	if (theme === "auto") {
		return (
			<svg
				viewBox="0 0 24 24"
				width="18"
				height="18"
				aria-hidden="true"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.6"
			>
				<circle cx="12" cy="12" r="8" />
				<path d="M12 4a8 8 0 0 0 0 16Z" fill="currentColor" stroke="none" />
			</svg>
		);
	}
	return (
		<svg
			viewBox="0 0 24 24"
			width="18"
			height="18"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			strokeLinecap="round"
		>
			<circle cx="12" cy="12" r="4.2" />
			<path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5 5l1.6 1.6M17.4 17.4 19 19M19 5l-1.6 1.6M6.6 17.4 5 19" />
		</svg>
	);
}

export interface ShellNavProps {
	readonly railCollapsed: boolean;
	readonly onToggleRailCollapsed: () => void;
	readonly inStory: boolean;
	readonly activeStoryId: string | null;
	readonly base: string | null;
	readonly storyTitle: string;
	readonly current: string | undefined;
	readonly theme: Theme;
	readonly onCycleTheme: () => void;
	readonly toolsOpen: boolean;
	readonly onToggleTools: () => void;
	readonly onCloseTools: () => void;
	readonly onOpenAssistant: () => void;
	readonly onOpenInspector: () => void;
	readonly onOpenShortcuts: () => void;
	readonly onOpenPalette: () => void;
}

/** 桌面左侧 / 手机底部主导航栏与移动端工具浮层菜单。 */
export function ShellNav({
	railCollapsed,
	onToggleRailCollapsed,
	inStory,
	activeStoryId,
	base,
	storyTitle,
	current,
	theme,
	onCycleTheme,
	toolsOpen,
	onToggleTools,
	onCloseTools,
	onOpenAssistant,
	onOpenInspector,
	onOpenShortcuts,
	onOpenPalette,
}: ShellNavProps) {
	return (
		<>
			<nav
				className="rail"
				aria-label="主导航"
				data-collapsed={railCollapsed ? "true" : undefined}
			>
				<div className="rail-head">
					<TLink className="logo" to="/" aria-label="Dramaticer">
						<Mark />
						<span className="logo-word">Dramaticer</span>
					</TLink>
					<button
						type="button"
						className="btn ghost rail-collapse-btn"
						aria-label={railCollapsed ? "展开侧栏" : "收起侧栏"}
						aria-pressed={railCollapsed}
						title={railCollapsed ? "展开侧栏" : "收起侧栏"}
						onClick={onToggleRailCollapsed}
					>
						<NavIcon kind="collapse" />
					</button>
				</div>
				<div className="navs">
					{inStory && base !== null ? (
						<>
							<TLink
								className="nav nav-back nav-desktop-only"
								to="/"
								title="返回书架"
							>
								<NavIcon kind="back" />
								<span className="nav-label">书架</span>
							</TLink>
							{storyTitle ? (
								<div className="rail-story-title" title={storyTitle}>
									{storyTitle}
								</div>
							) : null}
							{STORY_NAV.map((item) => (
								<TLink
									key={item.view}
									className={
										item.mobilePrimary ? "nav" : "nav nav-desktop-only"
									}
									to={`${base}/${item.view}`}
									title={item.title}
									aria-current={current === item.view ? "page" : undefined}
								>
									<NavIcon kind={item.icon} />
									<span className="nav-label">{item.label}</span>
								</TLink>
							))}
							<hr className="rail-sep" />
							{GLOBAL_NAV.map((item) => (
								<TLink
									key={item.id}
									className="nav nav-desktop-only"
									to={item.to}
									title={item.title}
									aria-current={
										current === item.id ||
										(item.id === "worldsmith" && current === "canon")
											? "page"
											: undefined
									}
								>
									<NavIcon kind={item.icon} />
									<span className="nav-label">{item.label}</span>
								</TLink>
							))}
						</>
					) : (
						<>
							<TLink
								className="nav"
								to="/"
								title="书架"
								aria-current={current === "library" ? "page" : undefined}
							>
								<NavIcon kind="library" />
								<span className="nav-label">书架</span>
							</TLink>
							{GLOBAL_NAV.map((item) => (
								<TLink
									key={item.id}
									className="nav"
									to={item.to}
									title={item.title}
									aria-current={
										current === item.id ||
										(item.id === "worldsmith" && current === "canon")
											? "page"
											: undefined
									}
								>
									<NavIcon kind={item.icon} />
									<span className="nav-label">{item.label}</span>
								</TLink>
							))}
						</>
					)}
				</div>
				<span className="sp" />
				<button
					type="button"
					className="btn ghost toolsbtn"
					aria-label="工具"
					aria-haspopup="menu"
					aria-expanded={toolsOpen}
					onClick={onToggleTools}
				>
					<NavIcon kind="more" />
					<span className="nav-label">工具</span>
				</button>
				<div className="rail-foot">
					{activeStoryId === null ? null : (
						<button
							type="button"
							className="btn ghost toolbtn"
							aria-label="打开助手"
							title="助手（Ctrl+Shift+A）"
							onClick={onOpenAssistant}
						>
							<NavIcon kind="assistant" />
							<span className="nav-label">助手</span>
						</button>
					)}
					<div className="rail-foot-row">
						<button
							type="button"
							className="btn ghost themebtn"
							aria-label={`外观：${THEME_LABEL[theme]}，点一下切换`}
							title={`外观：${THEME_LABEL[theme]}`}
							data-mode={theme}
							onClick={onCycleTheme}
						>
							<span className="orb">
								<ThemeIcon theme={theme} />
							</span>
							<span className="nav-label">主题</span>
						</button>
						<button
							type="button"
							className="btn ghost kbdbtn"
							aria-label="打开命令面板"
							title="命令面板（Ctrl K）"
							onClick={onOpenPalette}
						>
							<span className="kbd">Ctrl K</span>
						</button>
					</div>
				</div>
			</nav>
			{toolsOpen ? (
				<div className="toolmenu" role="menu" aria-label="工具">
					{inStory && base !== null ? (
						<>
							<TLink
								className="toolmenu-item"
								role="menuitem"
								to={`${base}/prefs`}
								onClick={onCloseTools}
							>
								设置
							</TLink>
							<TLink
								className="toolmenu-item"
								role="menuitem"
								to="/"
								onClick={onCloseTools}
							>
								书架
							</TLink>
							<TLink
								className="toolmenu-item"
								role="menuitem"
								to="/worldsmith"
								onClick={onCloseTools}
							>
								创世工坊
							</TLink>
							<TLink
								className="toolmenu-item"
								role="menuitem"
								to="/canon"
								onClick={onCloseTools}
							>
								原著
							</TLink>
							<TLink
								className="toolmenu-item"
								role="menuitem"
								to="/settings"
								onClick={onCloseTools}
							>
								全局设置
							</TLink>
							<hr className="toolmenu-sep" />
						</>
					) : null}
					<button type="button" role="menuitem" onClick={onCycleTheme}>
						外观：{THEME_LABEL[theme]}，点一下切换
					</button>
					<button
						type="button"
						role="menuitem"
						disabled={activeStoryId === null}
						onClick={() => {
							onCloseTools();
							onOpenAssistant();
						}}
					>
						助手
					</button>
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							onCloseTools();
							onOpenInspector();
						}}
					>
						检视器
					</button>
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							onCloseTools();
							onOpenPalette();
						}}
					>
						命令面板
					</button>
					<button
						type="button"
						role="menuitem"
						onClick={() => {
							onCloseTools();
							onOpenShortcuts();
						}}
					>
						快捷键一览
					</button>
				</div>
			) : null}
		</>
	);
}
