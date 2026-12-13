import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";

function stampSwCacheNamePlugin(): Plugin {
	let outDir = "dist";
	return {
		name: "dramaticer-stamp-sw-cache-name",
		apply: "build",
		configResolved(config) {
			outDir = resolve(config.root, config.build.outDir);
		},
		closeBundle() {
			const indexPath = resolve(outDir, "index.html");
			const swPath = resolve(outDir, "sw.js");
			if (!existsSync(indexPath) || !existsSync(swPath)) return;
			const html = readFileSync(indexPath, "utf8");
			const hash = createHash("sha256").update(html).digest("hex").slice(0, 10);
			const sw = readFileSync(swPath, "utf8");
			const stamped = sw.replace(
				/const CACHE_NAME = "dramaticer-assets-[^"]+";/,
				`const CACHE_NAME = "dramaticer-assets-${hash}";`,
			);
			if (stamped === sw && !sw.includes(`"dramaticer-assets-${hash}"`)) {
				throw new Error("Failed to stamp CACHE_NAME into dist/sw.js");
			}
			writeFileSync(swPath, stamped, "utf8");
		},
	};
}

export default defineConfig({
	plugins: [react(), stampSwCacheNamePlugin()],
	build: {
		manifest: true,
		cssCodeSplit: true,
		cssMinify: "lightningcss",
		rolldownOptions: {
			output: {
				codeSplitting: {
					// S-U1 实证硬护栏：严禁 Rolldown 递归把 React 拖进 vendor-prose，防止首屏 JS 暴涨。
					includeDependenciesRecursively: false,
					groups: [
						{
							name: "vendor-prose",
							test: /[\\/]node_modules[\\/](?:marked|dompurify|@tanstack[\\/]react-virtual|@tanstack[\\/]virtual-core)(?:[\\/]|$)/,
							priority: 20,
						},
					],
				},
			},
		},
	},
	server: {
		port: 5173,
		proxy: {
			"/api": {
				target: "http://127.0.0.1:8787",
				changeOrigin: true,
				configure: (proxy) => {
					proxy.on("proxyReq", (proxyReq) => {
						if (proxyReq.getHeader("origin")) {
							proxyReq.setHeader("origin", "http://127.0.0.1:8787");
						}
					});
				},
			},
		},
	},
});
