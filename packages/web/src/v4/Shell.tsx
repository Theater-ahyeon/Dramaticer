import type {
	GlobalSearchHitView,
	GlobalSearchResponse,
	StoryView,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Outlet,
	useLocation,
	useNavigate,
	useNavigationType,
	useParams,
} from "react-router-dom";
import { api, isAbortError } from "../api";
import {
	resolveGlobalSearchHitPath,
	splitSearchHighlight,
} from "../api/search";
import type { AssistantSummary } from "../assistant/AssistantDrawer";
import { StorySandboxContextProvider } from "../sandbox/story-sandbox-context";
import { Mark } from "./Backdrop";
import { type ShellActions, ShellActionsContext } from "./shell-actions";

const AssistantDrawer = lazy(() =>
	import("../assistant/AssistantDrawer").then((m) => ({
		default: m.AssistantDrawer,
	})),
);
const Inspector = lazy(() =>
	import("./Inspector").then((m) => ({ default: m.Inspector })),
);
const StorySandboxHost = lazy(() =>
	import("../sandbox/StorySandboxHost").then((m) => ({
		default: m.StorySandboxHost,
	})),
);
const ShortcutsModal = lazy(() =>
	import("./ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })),
);

const EMPTY_ASSISTANT_SUMMARY: AssistantSummary = {
	running: false,
	failed: false,
	pendingActions: 0,
	conversationId: null,
};
import {
	type Theme,
	nextTheme,
	onThemeChange,
	routeCommitted,
	setTheme,
	storedTheme,
	travel,
} from "./stage";
import { TLink, ToastProvider, isImeComposing, onStoryMutated } from "./ui";
import "./v4.css";

const LAST_STORY_KEY = "dramaticer.lastStory";
const RAIL_COLLAPSED_KEY = "dramaticer.railCollapsed";

function storedRailCollapsed(): boolean {
	try {
		return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1";
	} catch {
		return false;
	}
}

function saveRailCollapsed(collapsed: boolean): void {
	try {
		localStorage.setItem(RAIL_COLLAPSED_KEY, collapsed ? "1" : "0");
	} catch {
		// 隐私模式下仅本次生效。
	}
}

export function rememberStory(storyId: string): void {
	try {
		localStorage.setItem(LAST_STORY_KEY, storyId);
	} catch {
		// 隐私模式下存不了也不影响使用。
	}
}

function lastStory(): string | null {
	try {
		return localStorage.getItem(LAST_STORY_KEY);
	} catch {
		return null;
	}
}

/**
 * 判断命令面板搜索命中行是否需要单独渲染 `hit.title`：
 * 正文命中行已有「第 N 楼」胶囊与右侧「正文」标签，隐藏默认拼接的「第 N 楼 · 正文」避免三重重复。
 */
export function shouldShowPaletteHitTitle(
	hit: Pick<GlobalSearchHitView, "kind" | "floorNo" | "title">,
): boolean {
	const trimmed = hit.title.trim();
	if (trimmed === "") return false;
	if (hit.kind === "prose" && hit.floorNo !== null) {
		const redundant = new RegExp(
			`^第\\s*${hit.floorNo}\\s*楼(?:\\s*[·•\\-—:：]?\\s*正文)?$`,
		);
		if (redundant.test(trimmed)) return false;
	}
	return true;
}

function forgetStory(): void {
	try {
		localStorage.removeItem(LAST_STORY_KEY);
	} catch {
		// 隐私模式下忽略即可。
	}
}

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
	{ view: "play", icon: "play" as const, label: "故事", mobilePrimary: true },
	{
		view: "memory",
		icon: "memory" as const,
		label: "记忆",
		mobilePrimary: true,
	},
	{
		view: "outline",
		icon: "outline" as const,
		label: "走向",
		mobilePrimary: true,
	},
	{ view: "lore", icon: "lore" as const, label: "设定", mobilePrimary: true },
	{
		view: "prefs",
		icon: "prefs" as const,
		label: "设置",
		mobilePrimary: false,
	},
] as const;

const GLOBAL_NAV = [
	{
		id: "worldsmith",
		to: "/worldsmith",
		icon: "worldsmith" as const,
		label: "创世工坊",
	},
	{ id: "canon", to: "/canon", icon: "canon" as const, label: "原著" },
	{
		id: "settings",
		to: "/settings",
		icon: "settings" as const,
		label: "全局设置",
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

function renderSearchHighlight(text: string, query: string): ReactNode {
	const parts = splitSearchHighlight(text, query);
	return parts.map(([segment, matched], idx) =>
		matched ? (
			<mark
				key={`${idx}-${segment}`}
				style={{
					background: "var(--cinnabar-wash)",
					color: "var(--cinnabar-ink)",
					borderRadius: 3,
					padding: "0 2px",
				}}
			>
				{segment}
			</mark>
		) : (
			<span key={`${idx}-${segment}`}>{segment}</span>
		),
	);
}

/** 命令面板里除了跳转之外的动作，由当前页面登记。 */
export interface PaletteCommand {
	readonly label: string;
	readonly run: () => void;
}

const pageCommands = new Set<() => readonly PaletteCommand[]>();

/** 页面登记自己的命令；卸载时取消。 */
export function usePaletteCommands(
	provider: () => readonly PaletteCommand[],
): void {
	useEffect(() => {
		pageCommands.add(provider);
		return () => {
			pageCommands.delete(provider);
		};
	}, [provider]);
}

/** 新界面的外壳：桌面在左侧、手机在底部的印章式导航，加命令面板。 */
export function Shell() {
	return (
		<ToastProvider>
			<ShellInner />
		</ToastProvider>
	);
}

function ShellInner() {
	const params = useParams();
	const location = useLocation();
	const navigationType = useNavigationType();
	const navigate = useNavigate();
	const [validatedStoryId, setValidatedStoryId] = useState<string | null>(null);
	const [storyTitle, setStoryTitle] = useState<string>("");
	const activeStoryId = params.storyId ?? null;
	const inStory = activeStoryId !== null;
	const storyId = activeStoryId ?? validatedStoryId;
	const [railCollapsed, setRailCollapsed] =
		useState<boolean>(storedRailCollapsed);
	const [palette, setPalette] = useState(false);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState(0);
	const [paletteStories, setPaletteStories] = useState<readonly StoryView[]>(
		[],
	);
	const [paletteSearch, setPaletteSearch] =
		useState<GlobalSearchResponse | null>(null);
	const [paletteSearching, setPaletteSearching] = useState(false);
	const palListRef = useRef<HTMLUListElement | null>(null);
	const [theme, setThemeState] = useState<Theme>(storedTheme);
	const [assistantOpen, setAssistantOpen] = useState(false);
	const [inspectorOpen, setInspectorOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [toolsOpen, setToolsOpen] = useState(false);
	const [assistantSummary, setAssistantSummary] = useState<AssistantSummary>(
		EMPTY_ASSISTANT_SUMMARY,
	);
	const openAssistant = useCallback(() => {
		setInspectorOpen(false);
		setToolsOpen(false);
		window.dispatchEvent(new Event("dramaticer:close-mobile-dock"));
		setAssistantOpen(true);
	}, []);
	const openInspector = useCallback(() => {
		setAssistantOpen(false);
		setToolsOpen(false);
		window.dispatchEvent(new Event("dramaticer:close-mobile-dock"));
		setInspectorOpen(true);
	}, []);
	const closeAssistant = useCallback(() => setAssistantOpen(false), []);
	const closeInspector = useCallback(() => setInspectorOpen(false), []);
	const actions = useMemo<ShellActions>(
		() => ({ openAssistant, openInspector }),
		[openAssistant, openInspector],
	);

	// 换故事或离开故事页时，抽屉、检视器与快捷键弹窗同步收起。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在故事变化时执行
	useEffect(() => {
		setAssistantOpen(false);
		setInspectorOpen(false);
		setShortcutsOpen(false);
		setAssistantSummary(EMPTY_ASSISTANT_SUMMARY);
	}, [activeStoryId]);

	// 路由变化时自动收起工具菜单。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 换页时收起浮层菜单
	useEffect(() => {
		setToolsOpen(false);
	}, [location.pathname]);

	// 工具菜单点击外部自动收起。
	useEffect(() => {
		if (!toolsOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target?.closest(".toolmenu, .toolsbtn") === null) {
				setToolsOpen(false);
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [toolsOpen]);

	// 命令面板打开时拉取故事列表用于快速切换。
	useEffect(() => {
		if (!palette) return;
		let active = true;
		api
			.listStories()
			.then((list) => {
				if (active) setPaletteStories(list);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [palette]);

	// 命令面板输入关键词时，200ms 防抖发起跨故事全局全文检索（故事正文 / 记忆百科 / 世界设定）。
	useEffect(() => {
		const trimmed = query.trim();
		if (!palette || trimmed.length === 0) {
			setPaletteSearch(null);
			setPaletteSearching(false);
			return;
		}
		setPaletteSearching(true);
		const controller = new AbortController();
		const timer = window.setTimeout(() => {
			api
				.globalSearch(trimmed, { limit: 30, signal: controller.signal })
				.then((result) => {
					if (controller.signal.aborted) return;
					setPaletteSearch(result);
					setPaletteSearching(false);
				})
				.catch((error: unknown) => {
					if (controller.signal.aborted || isAbortError(error)) return;
					setPaletteSearch(null);
					setPaletteSearching(false);
				});
		}, 200);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [palette, query]);

	// 方向键切换命令面板选项时自动滚入视口。
	useEffect(() => {
		if (!palette) return;
		const item = palListRef.current?.querySelector<HTMLElement>(
			`[data-pal-idx="${selected}"]`,
		);
		item?.scrollIntoView({ block: "nearest" });
	}, [palette, selected]);

	useEffect(() => onThemeChange(setThemeState), []);

	useEffect(() => {
		if (params.storyId !== undefined) {
			const sid = params.storyId;
			rememberStory(sid);
			setValidatedStoryId(sid);
			let active = true;
			const loadTitle = () => {
				api
					.getStory(sid)
					.then((story) => {
						if (active) setStoryTitle(story.title);
					})
					.catch(() => {
						if (active) setStoryTitle("");
					});
			};
			loadTitle();
			const off = onStoryMutated(sid, loadTitle);
			return () => {
				active = false;
				off();
			};
		}
		setStoryTitle("");
		const cached = lastStory();
		if (cached === null) {
			setValidatedStoryId(null);
			return;
		}
		let active = true;
		api
			.getStory(cached)
			.then(() => {
				if (active) setValidatedStoryId(cached);
			})
			.catch(() => {
				forgetStory();
				if (active) setValidatedStoryId(null);
			});
		return () => {
			active = false;
		};
	}, [params.storyId]);

	// 新页面一提交就回到顶部（浏览器后退和故事页由各自控制滚动），并告诉转场可以拍新画面了。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在换页时执行
	useLayoutEffect(() => {
		const isPlayRoute = /^\/stories\/[^/]+\/play$/.test(location.pathname);
		if (navigationType !== "POP" && !isPlayRoute) {
			window.scrollTo(0, 0);
		}
		routeCommitted();
	}, [location.pathname]);

	const base =
		storyId === null ? null : `/stories/${encodeURIComponent(storyId)}`;
	const current =
		location.pathname === "/"
			? "library"
			: location.pathname.startsWith("/canon")
				? "canon"
				: location.pathname.startsWith("/worldsmith")
					? "worldsmith"
					: location.pathname.startsWith("/settings")
						? "settings"
						: location.pathname.split("/")[3];
	const innerKey = location.pathname.startsWith("/worldsmith")
		? "worldsmith"
		: location.pathname;
	const toggleRailCollapsed = () => {
		setRailCollapsed((prev) => {
			const next = !prev;
			saveRailCollapsed(next);
			return next;
		});
	};

	const commands = useMemo(() => {
		const visit = (path: string) => travel(path, () => navigate(path));
		const list: { id: string; label: string; kind: string; run: () => void }[] =
			[
				{ id: "go:/", label: "去书架", kind: "前往", run: () => visit("/") },
				{
					id: "go:/worldsmith",
					label: "创世工坊 · 对话共创世界",
					kind: "前往",
					run: () => visit("/worldsmith"),
				},
				{
					id: "go:/canon",
					label: "原著 · 导入与分章",
					kind: "前往",
					run: () => visit("/canon"),
				},
				{
					id: "act:inspector",
					label: "打开检视器",
					kind: "执行",
					run: openInspector,
				},
				{
					id: "act:shortcuts",
					label: "键盘快捷键一览",
					kind: "帮助",
					run: () => setShortcutsOpen(true),
				},
				{
					id: "go:/settings",
					label: "全局设置 · 模型与渠道",
					kind: "前往",
					run: () => visit("/settings"),
				},
			];
		if (activeStoryId !== null) {
			list.push({
				id: "act:assistant",
				label: "打开助手",
				kind: "执行",
				run: openAssistant,
			});
		}
		if (base !== null) {
			const go = (label: string, path: string) =>
				list.push({
					id: `story:${path}`,
					label,
					kind: "前往",
					run: () => visit(`${base}/${path}`),
				});
			go("当前故事", "play");
			go("打开记忆 · 故事记事", "memory");
			go("打开记忆 · 此刻局面", "memory?tab=state");
			go("打开记忆 · 秘密", "memory?tab=secret");
			go("打开记忆 · 时间线", "memory?tab=line");
			go("打开记忆 · 偏好", "memory?tab=rule");
			go("打开剧情走向", "outline");
			go("改设定", "lore");
			go("故事设置 · 写作", "prefs");
			go("故事设置 · 功能", "prefs?tab=feat");
			go("故事设置 · 高级", "prefs?tab=adv");
		}
		if (palette) {
			for (const story of paletteStories) {
				if (story.id === storyId) continue;
				list.push({
					id: `switch:${story.id}`,
					label: `打开故事 · ${story.title}`,
					kind: "故事",
					run: () => visit(`/stories/${encodeURIComponent(story.id)}/play`),
				});
			}
			let pageIdx = 0;
			for (const provider of pageCommands) {
				for (const command of provider()) {
					list.push({
						id: `page:${pageIdx++}:${command.label}`,
						label: command.label,
						kind: "执行",
						run: command.run,
					});
				}
			}
		}
		const text = query.trim().toLowerCase();
		if (text === "") return list;
		return list.filter((command) => command.label.toLowerCase().includes(text));
	}, [
		activeStoryId,
		base,
		navigate,
		query,
		palette,
		paletteStories,
		storyId,
		openAssistant,
		openInspector,
	]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			// 助手 Ctrl/Cmd+Shift+A，检视器 Ctrl/Cmd+.；都是开合切换。
			if (
				(event.ctrlKey || event.metaKey) &&
				event.shiftKey &&
				event.key.toLowerCase() === "a"
			) {
				if (activeStoryId === null) return;
				event.preventDefault();
				setInspectorOpen(false);
				setToolsOpen(false);
				setPalette(false);
				setAssistantOpen((value) => !value);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key === ".") {
				event.preventDefault();
				setAssistantOpen(false);
				setToolsOpen(false);
				setPalette(false);
				setInspectorOpen((value) => !value);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key === "/") {
				event.preventDefault();
				setToolsOpen(false);
				setPalette(false);
				setShortcutsOpen((value) => !value);
				return;
			}
			if (
				!event.ctrlKey &&
				!event.metaKey &&
				!event.altKey &&
				event.key === "?" &&
				!isImeComposing(event)
			) {
				const active = document.activeElement;
				const inInput =
					active instanceof HTMLElement &&
					(active.tagName === "INPUT" ||
						active.tagName === "TEXTAREA" ||
						active.tagName === "SELECT" ||
						active.isContentEditable);
				if (!inInput) {
					event.preventDefault();
					setToolsOpen(false);
					setPalette(false);
					setShortcutsOpen((value) => !value);
					return;
				}
			}
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setToolsOpen(false);
				setPalette((value) => !value);
				setQuery("");
				setSelected(0);
				return;
			}
			if (event.key === "Escape") {
				// 分层弹栈：优先关闭最顶层弹层，避免一次 Esc 连环关闭底层抽屉。
				if (palette) {
					event.preventDefault();
					setPalette(false);
					return;
				}
				// 如果页面上还有更上层的弹窗/浮层（新建故事、上下文详情、开局校准、分支树等），交由它们先处理。
				if (
					document.querySelector(
						".scrim:not(.pal-scrim), .branch-drawer, .image-zoom, .sel-rewrite-pop",
					) !== null
				) {
					return;
				}
				if (toolsOpen) {
					event.preventDefault();
					setToolsOpen(false);
					return;
				}
				if (inspectorOpen) {
					event.preventDefault();
					setInspectorOpen(false);
					return;
				}
				if (assistantOpen) {
					event.preventDefault();
					setAssistantOpen(false);
				}
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [palette, toolsOpen, inspectorOpen, assistantOpen, activeStoryId]);

	const paletteActions = useMemo(() => {
		const visit = (path: string) => travel(path, () => navigate(path));
		const actionsList: (() => void)[] = commands.map((command) => command.run);
		if (paletteSearch !== null) {
			for (const group of paletteSearch.groups) {
				for (const hit of group.hits) {
					const targetPath = resolveGlobalSearchHitPath(hit);
					actionsList.push(() => visit(targetPath));
				}
			}
		}
		return actionsList;
	}, [commands, paletteSearch, navigate]);

	useEffect(() => {
		setSelected((value) =>
			paletteActions.length === 0
				? 0
				: Math.min(value, paletteActions.length - 1),
		);
	}, [paletteActions.length]);

	const run = (index: number) => {
		const action = paletteActions[index];
		if (action === undefined) return;
		setPalette(false);
		action();
	};

	return (
		<StorySandboxContextProvider storyId={activeStoryId}>
			<ShellActionsContext.Provider value={actions}>
				<div
					className={railCollapsed ? "app rail-collapsed" : "app"}
					data-in-story={inStory ? "true" : "false"}
				>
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
								onClick={toggleRailCollapsed}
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
											title={item.label}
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
											title={item.label}
											aria-current={current === item.id ? "page" : undefined}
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
											title={item.label}
											aria-current={current === item.id ? "page" : undefined}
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
							onClick={() => setToolsOpen((value) => !value)}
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
									onClick={openAssistant}
								>
									<NavIcon kind="assistant" />
									<span className="nav-label">助手</span>
								</button>
							)}
							<button
								type="button"
								className="btn ghost toolbtn"
								aria-label="打开检视器"
								title="检视器（Ctrl+.）"
								onClick={openInspector}
							>
								<NavIcon kind="inspector" />
								<span className="nav-label">检视器</span>
							</button>
							<div className="rail-foot-row">
								<button
									type="button"
									className="btn ghost themebtn"
									aria-label={`外观：${THEME_LABEL[theme]}，点一下切换`}
									title={`外观：${THEME_LABEL[theme]}`}
									data-mode={theme}
									onClick={() => {
										const value = nextTheme(theme);
										setThemeState(value);
										setTheme(value);
									}}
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
									onClick={() => {
										setPalette(true);
										setQuery("");
										setSelected(0);
									}}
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
										onClick={() => setToolsOpen(false)}
									>
										设置
									</TLink>
									<TLink
										className="toolmenu-item"
										role="menuitem"
										to="/"
										onClick={() => setToolsOpen(false)}
									>
										书架
									</TLink>
									<TLink
										className="toolmenu-item"
										role="menuitem"
										to="/worldsmith"
										onClick={() => setToolsOpen(false)}
									>
										创世工坊
									</TLink>
									<TLink
										className="toolmenu-item"
										role="menuitem"
										to="/canon"
										onClick={() => setToolsOpen(false)}
									>
										原著
									</TLink>
									<TLink
										className="toolmenu-item"
										role="menuitem"
										to="/settings"
										onClick={() => setToolsOpen(false)}
									>
										全局设置
									</TLink>
									<hr className="toolmenu-sep" />
								</>
							) : null}
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									const value = nextTheme(theme);
									setThemeState(value);
									setTheme(value);
								}}
							>
								外观：{THEME_LABEL[theme]}，点一下切换
							</button>
							<button
								type="button"
								role="menuitem"
								disabled={activeStoryId === null}
								onClick={() => {
									setToolsOpen(false);
									openAssistant();
								}}
							>
								助手
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setToolsOpen(false);
									openInspector();
								}}
							>
								检视器
							</button>
							<button
								type="button"
								role="menuitem"
								onClick={() => {
									setToolsOpen(false);
									setShortcutsOpen(true);
								}}
							>
								快捷键一览
							</button>
						</div>
					) : null}
					<main className="main">
						<div className="inner" key={innerKey}>
							<Suspense
								fallback={
									<p className="v4empty route-loading" aria-busy="true">
										正在加载页面…
									</p>
								}
							>
								<Outlet />
							</Suspense>
						</div>
					</main>
				</div>
				{activeStoryId === null ? null : (
					<Suspense fallback={null}>
						<AssistantDrawer
							key={activeStoryId}
							storyId={activeStoryId}
							open={assistantOpen}
							onClose={closeAssistant}
							onSummaryChange={setAssistantSummary}
						/>
					</Suspense>
				)}
				{activeStoryId === null ? null : (
					<Suspense fallback={null}>
						<StorySandboxHost key={activeStoryId} storyId={activeStoryId} />
					</Suspense>
				)}
				{activeStoryId !== null &&
				!assistantOpen &&
				(assistantSummary.running ||
					assistantSummary.failed ||
					assistantSummary.pendingActions > 0) ? (
					// 助手有状态要报（在跑、出错、有待确认）时才浮出来；平时从导航或快捷键打开。
					<button
						type="button"
						className={
							assistantSummary.running
								? "assistant-badge running"
								: assistantSummary.failed
									? "assistant-badge failed"
									: "assistant-badge"
						}
						onClick={openAssistant}
					>
						<span>
							{assistantSummary.running
								? "助手运行中"
								: assistantSummary.failed
									? "助手失败"
									: "助手"}
						</span>
						{assistantSummary.pendingActions > 0 ? (
							<span className="assistant-badge-count">
								{assistantSummary.pendingActions}
							</span>
						) : null}
					</button>
				) : null}
				{inspectorOpen ? (
					<Suspense fallback={null}>
						<Inspector
							key={location.pathname}
							storyId={params.storyId ?? null}
							onClose={closeInspector}
						/>
					</Suspense>
				) : null}
				{shortcutsOpen ? (
					<Suspense fallback={null}>
						<ShortcutsModal
							open={shortcutsOpen}
							onClose={() => setShortcutsOpen(false)}
						/>
					</Suspense>
				) : null}
				{palette ? (
					// biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作在输入框与全局监听里处理
					<div
						className="scrim pal-scrim"
						onClick={(event) => {
							if (event.target === event.currentTarget) setPalette(false);
						}}
					>
						<div
							className="pal"
							// biome-ignore lint/a11y/useSemanticElements: 面板随状态挂载，不用 dialog 元素的开合接口
							role="dialog"
							aria-modal="true"
							aria-label="命令面板"
						>
							<div className="pal-head">
								<input
									// biome-ignore lint/a11y/noAutofocus: 面板打开就是为了输入
									autoFocus
									aria-label="搜索页面、动作、故事正文、记忆与设定"
									placeholder="搜索页面、动作、故事正文、记忆与设定"
									autoComplete="off"
									value={query}
									onChange={(event) => {
										setQuery(event.target.value);
										setSelected(0);
									}}
									onKeyDown={(event) => {
										if (isImeComposing(event)) return;
										if (event.key === "Escape") {
											event.preventDefault();
											setPalette(false);
											return;
										}
										if (event.key === "ArrowDown") {
											event.preventDefault();
											setSelected((value) =>
												paletteActions.length === 0
													? 0
													: Math.min(value + 1, paletteActions.length - 1),
											);
										}
										if (event.key === "ArrowUp") {
											event.preventDefault();
											setSelected((value) => Math.max(value - 1, 0));
										}
										if (event.key === "Enter") {
											event.preventDefault();
											run(selected);
										}
									}}
								/>
								<button
									type="button"
									className="btn ghost sm pal-close"
									aria-label="关闭命令面板"
									onClick={() => setPalette(false)}
								>
									关闭
								</button>
							</div>
							<ul ref={palListRef} aria-label="命令与跨故事检索结果">
								{query.trim().length > 0 &&
								commands.length > 0 &&
								(paletteSearch?.groups.length ?? 0) > 0 ? (
									<li
										key="hdr:commands"
										role="presentation"
										style={{
											minHeight: 28,
											padding: "6px 14px 4px",
											cursor: "default",
											pointerEvents: "none",
											fontSize: "var(--t-xs)",
											color: "var(--muted)",
											fontWeight: 600,
										}}
									>
										<span>导航与操作</span>
										<small>{commands.length}</small>
									</li>
								) : null}
								{commands.map((command, index) => (
									// biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作在输入框里处理
									// biome-ignore lint/a11y/useFocusableInteractive: 焦点留在输入框，用方向键选
									<li
										key={command.id}
										data-pal-idx={index}
										// biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 原型的列表结构
										// biome-ignore lint/a11y/useSemanticElements: 原型的列表结构
										role="option"
										aria-selected={index === selected}
										style={
											{ "--n": Math.min(index, 12) } as React.CSSProperties
										}
										onMouseEnter={() => setSelected(index)}
										onClick={() => run(index)}
									>
										<span>{command.label}</span>
										<small>{command.kind}</small>
									</li>
								))}
								{(() => {
									if (
										paletteSearch === null ||
										paletteSearch.groups.length === 0
									) {
										return null;
									}
									const nodes: ReactNode[] = [];
									let flatIdx = commands.length;
									for (const group of paletteSearch.groups) {
										nodes.push(
											<li
												key={`hdr:${group.key}`}
												role="presentation"
												style={{
													minHeight: 28,
													padding: "8px 14px 4px",
													cursor: "default",
													pointerEvents: "none",
													fontSize: "var(--t-xs)",
													color: "var(--muted)",
													fontWeight: 600,
												}}
											>
												<span>{group.label}</span>
												<small>{group.hits.length}</small>
											</li>,
										);
										for (const hit of group.hits) {
											const itemIndex = flatIdx;
											flatIdx += 1;
											const kindTag =
												hit.kind === "prose"
													? "正文"
													: hit.kind === "entity"
														? "百科"
														: hit.kind === "world_axiom"
															? "公理"
															: "设定";
											nodes.push(
												// biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作在输入框里处理
												// biome-ignore lint/a11y/useFocusableInteractive: 焦点留在输入框，用方向键选
												<li
													key={hit.id}
													data-pal-idx={itemIndex}
													// biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: 原型的列表结构
													// biome-ignore lint/a11y/useSemanticElements: 原型的列表结构
													role="option"
													aria-selected={itemIndex === selected}
													onMouseEnter={() => setSelected(itemIndex)}
													onClick={() => run(itemIndex)}
												>
													<div
														style={{
															flex: 1,
															minWidth: 0,
															display: "grid",
															gap: 3,
														}}
													>
														<div
															style={{
																display: "flex",
																alignItems: "center",
																gap: 6,
																flexWrap: "wrap",
															}}
														>
															<span className="lib-badge">
																{hit.storyTitle}
															</span>
															{hit.floorNo !== null ? (
																<span className="pill">
																	第 {hit.floorNo} 楼
																</span>
															) : null}
															{shouldShowPaletteHitTitle(hit) ? (
																<span>
																	{renderSearchHighlight(
																		hit.title,
																		paletteSearch.query,
																	)}
																</span>
															) : null}
														</div>
														{hit.snippet.length > 0 ? (
															<span
																style={{
																	fontSize: "var(--t-xs)",
																	color: "var(--muted)",
																	overflow: "hidden",
																	textOverflow: "ellipsis",
																	whiteSpace: "nowrap",
																}}
															>
																{renderSearchHighlight(
																	hit.snippet,
																	paletteSearch.query,
																)}
															</span>
														) : null}
													</div>
													<small>{kindTag}</small>
												</li>,
											);
										}
									}
									return nodes;
								})()}
							</ul>
							{paletteActions.length === 0 ? (
								<p className="none">
									{paletteSearching ? "正在跨故事检索…" : "没有结果"}
								</p>
							) : null}
							<footer>
								<span>
									<span className="kbd">↑</span>
									<span className="kbd">↓</span> 选择
								</span>
								<span>
									<span className="kbd">Enter</span>{" "}
									{paletteSearching ? "检索中…" : "跳转 / 执行"}
								</span>
								<span>
									<span className="kbd">Esc</span> 关闭
								</span>
							</footer>
						</div>
					</div>
				) : null}
			</ShellActionsContext.Provider>
		</StorySandboxContextProvider>
	);
}
