import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SERVER_PASSWORD_ENV, TRUST_PROXY_ENV } from "./auth.js";

export const DEFAULT_PORT = 8787;
export const DEFAULT_HOST = "127.0.0.1";
export const SERVER_USAGE =
	"用法：dramaticer-serve [--db <路径>] [--port <端口>] [--host <地址>] [--trust-proxy] [--env <路径>] [--channels <路径>] [--images <路径>] [--media-dir <路径>] [--docs-root <目录>] [--assistant-web-search <地址>] [--web <目录>]";

/** 仓库根目录；默认路径都从这里出发，与启动时的工作目录无关。 */
export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** 未显式指定媒体目录时：内存库写入系统临时目录，其余放在库文件旁的 images/。 */
export function defaultMediaDir(dbPath: string): string {
	if (dbPath === ":memory:") return path.join(tmpdir(), "dramaticer-images");
	return path.join(path.dirname(dbPath), "images");
}

export interface ServerConfig {
	readonly dbPath: string;
	readonly envPath: string;
	readonly channelsPath: string;
	readonly imagesPath: string;
	readonly mediaDir: string;
	readonly docsRoot: string;
	/** 显式开启资料员联网搜索时指向搜索服务；未设置时不注册 web_search。 */
	readonly assistantWebSearch: string | null;
	readonly webRoot: string;
	readonly host: string;
	readonly port: number;
	readonly password: string | null;
	/** 是否信任反向代理透传的 X-Forwarded-* 头；默认 false。 */
	readonly trustProxy: boolean;
}

export interface ParseServerArgsOptions {
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly cwd?: string;
}

export function parseServerArgs(
	args: readonly string[],
	options: ParseServerArgsOptions = {},
): ServerConfig {
	const env = options.env ?? process.env;
	const cwd = options.cwd ?? process.cwd();
	let dbPath = path.join(repoRoot, "data", "dramaticer.db");
	let envPath = path.join(repoRoot, ".env");
	let channelsPath = path.join(repoRoot, "data", "channels.yaml");
	let imagesPath = path.join(repoRoot, "data", "images.yaml");
	let mediaDir: string | null = null;
	let docsRoot = path.join(repoRoot, "docs");
	let assistantWebSearch: string | null = null;
	let webRoot = path.join(repoRoot, "packages", "web", "dist");
	let host = DEFAULT_HOST;
	let port = DEFAULT_PORT;
	let trustProxy = parseTrustProxyEnv(env[TRUST_PROXY_ENV]);

	for (let index = 0; index < args.length; index += 1) {
		const flag = args[index];
		if (flag === undefined) break;
		const readValue = (): string => {
			const value = args[index + 1];
			if (value === undefined || value.startsWith("--")) {
				throw new Error(`参数 ${flag} 缺少值\n${SERVER_USAGE}`);
			}
			index += 1;
			return value;
		};
		switch (flag) {
			case "--db": {
				const value = readValue();
				dbPath = value === ":memory:" ? value : path.resolve(cwd, value);
				break;
			}
			case "--env":
				envPath = path.resolve(cwd, readValue());
				break;
			case "--channels":
				channelsPath = path.resolve(cwd, readValue());
				break;
			case "--images":
				imagesPath = path.resolve(cwd, readValue());
				break;
			case "--media-dir":
				mediaDir = path.resolve(cwd, readValue());
				break;
			case "--docs-root":
				docsRoot = path.resolve(cwd, readValue());
				break;
			case "--assistant-web-search":
				assistantWebSearch = parseHttpUrl(
					readValue(),
					"--assistant-web-search",
				);
				break;
			case "--web":
				webRoot = path.resolve(cwd, readValue());
				break;
			case "--host":
				host = readValue();
				break;
			case "--port":
				port = parsePort(readValue());
				break;
			case "--trust-proxy":
				trustProxy = true;
				break;
			case "--no-trust-proxy":
				trustProxy = false;
				break;
			default:
				throw new Error(`未知参数 ${flag}\n${SERVER_USAGE}`);
		}
	}

	const envPassword = env[SERVER_PASSWORD_ENV];
	return {
		dbPath,
		envPath,
		channelsPath,
		imagesPath,
		mediaDir: mediaDir ?? defaultMediaDir(dbPath),
		docsRoot,
		assistantWebSearch,
		webRoot,
		host,
		port,
		password:
			envPassword === undefined || envPassword.length === 0
				? null
				: envPassword,
		trustProxy,
	};
}

function parseTrustProxyEnv(raw: string | undefined): boolean {
	if (raw === undefined) return false;
	const normalized = raw.trim().toLowerCase();
	return normalized === "1" || normalized === "true";
}

function parseHttpUrl(value: string, flag: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`参数 ${flag} 必须是合法地址：${value}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`参数 ${flag} 只支持 http 或 https：${value}`);
	}
	return url.toString();
}

function parsePort(value: string): number {
	if (!/^\d+$/.test(value)) {
		throw new Error(`端口必须是整数：${value}`);
	}
	const port = Number(value);
	if (port < 0 || port > 65535) {
		throw new Error(`端口必须在 0 到 65535 之间：${value}`);
	}
	return port;
}
