import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [react()],
	build: {
		cssCodeSplit: false,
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
