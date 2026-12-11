import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./lib/tokens.css";
import { App } from "./App";

const container = document.getElementById("root");
if (container === null) throw new Error("页面缺少 #root 挂载点");

createRoot(container).render(
	<StrictMode>
		<BrowserRouter>
			<App />
		</BrowserRouter>
	</StrictMode>,
);

if (
	import.meta.env.PROD &&
	typeof navigator !== "undefined" &&
	"serviceWorker" in navigator
) {
	window.addEventListener(
		"load",
		() => {
			void navigator.serviceWorker.register("/sw.js").catch(() => {});
		},
		{ once: true },
	);
}
