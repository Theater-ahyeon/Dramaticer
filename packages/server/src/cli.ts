import { existsSync } from "node:fs";
import { createHttpAssistantSearchClient, loadDotEnv } from "@dramaticer/core";
import { parseServerArgs } from "./config.js";
import {
	type RunningServer,
	SERVER_SHUTDOWN_TOKEN_ENV,
	startServer,
} from "./server.js";

async function main(args: readonly string[]): Promise<void> {
	// 仅接收启动进程直接注入的回环停服令牌，不接受 .env 文件覆写，并在读取后清除环境变量。
	const shutdownToken = process.env[SERVER_SHUTDOWN_TOKEN_ENV] ?? null;
	delete process.env[SERVER_SHUTDOWN_TOKEN_ENV];
	const initial = parseServerArgs(args);
	if (existsSync(initial.envPath)) {
		loadDotEnv(initial.envPath);
	}
	const config = parseServerArgs(args);
	let running: RunningServer | null = null;
	let shuttingDown = false;
	const shutdown = (): void => {
		if (shuttingDown) return;
		shuttingDown = true;
		const target = running;
		if (target === null) {
			process.exit(0);
		}
		void target.close().finally(() => process.exit(0));
	};
	running = await startServer({
		dbPath: config.dbPath,
		webRoot: config.webRoot,
		host: config.host,
		port: config.port,
		password: config.password,
		trustProxy: config.trustProxy,
		docsRoot: config.docsRoot,
		...(config.assistantWebSearch === null
			? {}
			: {
					assistantSearch: createHttpAssistantSearchClient({
						baseUrl: config.assistantWebSearch,
					}),
				}),
		channels: { path: config.channelsPath, envFile: config.envPath },
		images: { path: config.imagesPath, mediaDir: config.mediaDir },
		shutdownToken,
		onShutdown: shutdown,
	});
	console.log(`服务已启动：${running.origin}`);
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);
}

try {
	await main(process.argv.slice(2));
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
