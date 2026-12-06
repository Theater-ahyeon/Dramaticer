import { Suspense, lazy } from "react";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { Backdrop } from "./v4/Backdrop";
import { Login } from "./v4/Login";
import { Shell } from "./v4/Shell";

const Library = lazy(() =>
	import("./v4/Library").then((m) => ({ default: m.Library })),
);
const Play = lazy(() => import("./v4/Play").then((m) => ({ default: m.Play })));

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

export function App() {
	return (
		<>
			<Backdrop />
			<AppRoutes />
		</>
	);
}

function AppRoutes() {
	return (
		<Suspense fallback={null}>
			<Routes>
				<Route path="/login" element={<Login />} />
				<Route element={<Shell />}>
					<Route path="/" element={<Library />} />
					<Route path="/worldsmith" element={<WorldsmithStudio />} />
					<Route path="/worldsmith/:sessionId" element={<WorldsmithStudio />} />
					<Route path="/canon" element={<CanonLibrary />} />
					<Route path="/canon/:bookId" element={<CanonBook />} />
					<Route path="/settings" element={<GlobalSettings />} />
					<Route path="/stories/:storyId/play" element={<Play />} />
					<Route path="/stories/:storyId/memory" element={<Memory />} />
					<Route path="/stories/:storyId/outline" element={<DirectionPage />} />
					<Route path="/stories/:storyId/lore" element={<Lore />} />
					<Route path="/stories/:storyId/prefs" element={<Prefs />} />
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
