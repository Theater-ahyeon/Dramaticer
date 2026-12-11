import { Suspense, lazy, useEffect, useRef, useState } from "react";
import {
	Link,
	Navigate,
	Route,
	Routes,
	useLocation,
	useNavigate,
	useParams,
} from "react-router-dom";
import { Backdrop } from "./v4/Backdrop";
import { Login } from "./v4/Login";
import { Shell } from "./v4/Shell";
import {
	type SharedImportTargetMode,
	sharedImportToastText,
	subscribeSharedImport,
} from "./v4/shared-import-bridge";

const Library = lazy(() =>
	import("./v4/Library").then((m) => ({ default: m.Library })),
);

const CanonLibrary = lazy(() =>
	import("./v4/Canon").then((m) => ({ default: m.CanonLibrary })),
);
const CanonBook = lazy(() =>
	import("./v4/CanonBook").then((m) => ({ default: m.CanonBook })),
);
const DirectionPage = lazy(() =>
	import("./v4/Direction").then((m) => ({ default: m.DirectionPage })),
);
const GlobalSettings = lazy(() =>
	import("./v4/GlobalSettings").then((m) => ({ default: m.GlobalSettings })),
);
const Lore = lazy(() => import("./v4/Lore").then((m) => ({ default: m.Lore })));
const Memory = lazy(() =>
	import("./v4/Memory").then((m) => ({ default: m.Memory })),
);
const Prefs = lazy(() =>
	import("./v4/Prefs").then((m) => ({ default: m.Prefs })),
);
const WorldsmithStudio = lazy(() =>
	import("./v4/WorldsmithStudio").then((m) => ({
		default: m.WorldsmithStudio,
	})),
);
const NewStoryDialog = lazy(() =>
	import("./v4/NewStoryDialog").then((m) => ({ default: m.NewStoryDialog })),
);
const AssetsStudioPage = lazy(() =>
	import("./features/studios/AssetsStudioPage").then((m) => ({
		default: m.AssetsStudioPage,
	})),
);
const NextShellRoot = lazy(() =>
	import("./shell/NextShellRoot").then((m) => ({
		default: m.NextShellRoot,
	})),
);

const UI_SESSION_KEY = "dramaticer.ui";

/** D1 绞杀式切壳判定：支持 `?ui=next` 进入新壳并记入会话，`?ui=v4` 立即退回默认旧壳。 */
export function resolveActiveUiShell(search: string): "v4" | "next" {
	const params = new URLSearchParams(
		search.startsWith("?") ? search : search ? `?${search}` : "",
	);
	const explicit = params.get("ui");
	if (explicit === "v4") {
		try {
			sessionStorage.removeItem(UI_SESSION_KEY);
		} catch {
			// 隐私模式忽略
		}
		return "v4";
	}
	if (explicit === "next") {
		try {
			sessionStorage.setItem(UI_SESSION_KEY, "next");
		} catch {
			// 隐私模式忽略
		}
		return "next";
	}
	try {
		return sessionStorage.getItem(UI_SESSION_KEY) === "next" ? "next" : "v4";
	} catch {
		return "v4";
	}
}

export function App() {
	const location = useLocation();
	const uiMode = resolveActiveUiShell(location.search);
	if (uiMode === "next") {
		return (
			<Suspense fallback={null}>
				<NextShellRoot />
			</Suspense>
		);
	}
	return (
		<>
			<Backdrop />
			<AppRoutes />
			<SharedImportBridgeHost />
		</>
	);
}

interface PendingSharedImportDialog {
	readonly seq: number;
	readonly mode: SharedImportTargetMode;
	readonly file: File;
}

/** 挂载系统分享薄桥：冷/热启动收到分享文件后自动跳至导入弹窗并预填文件。 */
function SharedImportBridgeHost() {
	const navigate = useNavigate();
	const location = useLocation();
	const pathnameRef = useRef(location.pathname);
	pathnameRef.current = location.pathname;
	const seqRef = useRef(0);
	const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [pending, setPending] = useState<PendingSharedImportDialog | null>(
		null,
	);
	const [toastMessage, setToastMessage] = useState<string | null>(null);

	useEffect(() => {
		const showToast = (message: string) => {
			setToastMessage(message);
			if (toastTimerRef.current !== null) {
				clearTimeout(toastTimerRef.current);
			}
			toastTimerRef.current = setTimeout(() => {
				toastTimerRef.current = null;
				setToastMessage(null);
			}, 4800);
		};

		const off = subscribeSharedImport((outcome) => {
			if (outcome.kind === "error") {
				showToast(sharedImportToastText(outcome));
				return;
			}
			if (pathnameRef.current === "/login") {
				showToast(
					`已接收分享文件「${outcome.file.name}」，请先登录后重新分享导入`,
				);
				return;
			}
			seqRef.current += 1;
			if (pathnameRef.current !== "/") {
				navigate("/");
			}
			setPending({
				seq: seqRef.current,
				mode: outcome.mode,
				file: outcome.file,
			});
			showToast(sharedImportToastText(outcome));
		});

		return () => {
			off();
			if (toastTimerRef.current !== null) {
				clearTimeout(toastTimerRef.current);
				toastTimerRef.current = null;
			}
		};
	}, [navigate]);

	return (
		<>
			{pending === null ? null : (
				<Suspense fallback={null}>
					<NewStoryDialog
						key={pending.seq}
						initialMode={pending.mode}
						initialFile={pending.file}
						onClose={() => setPending(null)}
					/>
				</Suspense>
			)}
			{toastMessage === null ? null : (
				<div
					// biome-ignore lint/a11y/useSemanticElements: 与系统 Toast 保持一致的 role="status"
					role="status"
					className="toast"
					data-testid="shared-import-toast"
				>
					{toastMessage}
				</div>
			)}
		</>
	);
}

function StoryAliasRedirect({ suffix }: { readonly suffix: string }) {
	const { storyId = "" } = useParams();
	return <Navigate to={`/stories/${storyId}/${suffix}`} replace />;
}

export function AppRoutes() {
	return (
		<Suspense fallback={null}>
			<Routes>
				<Route path="/login" element={<Login />} />
				<Route element={<Shell />}>
					<Route path="/" element={<Library />} />
					<Route path="/assets" element={<AssetsStudioPage />} />
					<Route path="/assets/:tab" element={<AssetsStudioPage />} />
					<Route path="/worldsmith" element={<WorldsmithStudio />} />
					<Route path="/worldsmith/:sessionId" element={<WorldsmithStudio />} />
					<Route path="/canon" element={<CanonLibrary />} />
					<Route path="/canon/:bookId" element={<CanonBook />} />
					<Route path="/settings" element={<GlobalSettings />} />
					{/* Play 由 Shell 在同故事路由切换间保活承载，避免切到记忆/走向再返回时卸载重载。 */}
					<Route path="/stories/:storyId/play" element={null} />
					<Route path="/stories/:storyId/memory" element={<Memory />} />
					<Route path="/stories/:storyId/outline" element={<DirectionPage />} />
					<Route path="/stories/:storyId/lore" element={<Lore />} />
					<Route path="/stories/:storyId/prefs" element={<Prefs />} />
					<Route
						path="/stories/:storyId/direction"
						element={<StoryAliasRedirect suffix="outline" />}
					/>
					<Route
						path="/stories/:storyId/world"
						element={<StoryAliasRedirect suffix="memory" />}
					/>
					<Route
						path="/stories/:storyId/codex"
						element={<StoryAliasRedirect suffix="lore?codex=axioms" />}
					/>
					<Route
						path="/stories/:storyId/settings"
						element={<StoryAliasRedirect suffix="prefs" />}
					/>
					<Route
						path="/stories/:storyId/config"
						element={<StoryAliasRedirect suffix="prefs" />}
					/>
					<Route
						path="/stories/:storyId"
						element={<Navigate to="play" replace />}
					/>
					<Route path="*" element={<NotFoundPage />} />
				</Route>
			</Routes>
		</Suspense>
	);
}

function NotFoundPage() {
	return (
		<section className="panel lost">
			<h1>页面不存在</h1>
			<p>
				<Link to="/">回到书架</Link>
			</p>
		</section>
	);
}
