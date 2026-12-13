import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseServerArgs, repoRoot } from "../src/config.js";
import { startServer } from "../src/server.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			});
		}
	}
});

describe("Docker 与跨端打包配置契约（p3-dist/04）", () => {
	it(".dockerignore 严格排除私有数据、密钥、构建产物并保留 .env.example", () => {
		const content = readFileSync(path.join(repoRoot, ".dockerignore"), "utf8");
		const lines = content
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter((l) => l.length > 0 && !l.startsWith("#"));
		const gitignoreLines = readFileSync(
			path.join(repoRoot, ".gitignore"),
			"utf8",
		)
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter((l) => l.endsWith("-private/"));
		expect(gitignoreLines.length).toBeGreaterThan(0);
		for (const required of [
			"node_modules/",
			"dist/",
			"dist-release/",
			"data/",
			...gitignoreLines,
			".env",
			".env.*",
			"!.env.example",
			"*_AUDIT.md",
			"apps/desktop/",
		]) {
			expect(lines).toContain(required);
		}
	});

	it("Dockerfile 符合多阶段构建、非 root、卷隔离、健康检查与全部 8 个工作区包声明", () => {
		const content = readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
		expect(content).toContain("FROM node:22-bookworm-slim AS builder");
		expect(content).toContain("FROM node:22-bookworm-slim AS runtime");
		expect(content).toContain("pnpm install --frozen-lockfile");
		expect(content).toContain(
			"node scripts/stage-runtime.mjs --out /app/runtime --skip-build --no-node",
		);
		for (const pkg of [
			"core",
			"protocol",
			"canon",
			"visual-stage",
			"st-compat",
			"eval",
			"server",
			"web",
		]) {
			expect(content).toContain(
				`COPY packages/${pkg}/package.json packages/${pkg}/`,
			);
		}
		expect(content).toContain("USER node");
		expect(content).toContain('VOLUME ["/app/data"]');
		expect(content).toContain("EXPOSE 8787");
		expect(content).toContain("HEALTHCHECK");
		expect(content).toContain("127.0.0.1:8787/api/health");
		expect(content).toContain(
			'ENTRYPOINT ["tini", "--", "node", "packages/server/dist/cli.js"]',
		);
		expect(content).toContain('"--host", "0.0.0.0"');
		expect(content).toContain('"/app/data/dramaticer.db"');
		expect(content).toContain('"/app/data/.env"');
		expect(content).not.toContain("channels.example.yaml /app/data");
	});

	it("docker-compose.yml 强制要求 DRAMATICER_SERVER_PASSWORD、暴露可选反代开关并挂载数据卷", () => {
		const content = readFileSync(
			path.join(repoRoot, "docker-compose.yml"),
			"utf8",
		);
		expect(content).toContain("DRAMATICER_SERVER_PASSWORD");
		expect(content).toContain(":?");
		expect(content).toContain("DRAMATICER_TRUST_PROXY");
		expect(content).toContain("docs/SELF_HOSTING.md");
		expect(content).toContain("./data:/app/data");
		expect(content).toContain(":8787");
		expect(content).toContain("restart: unless-stopped");
	});

	it("docs/SELF_HOSTING.md 覆盖 Docker、Nginx/Caddy/Cloudflare 反代 SSE 配置与安全备份", () => {
		const doc = readFileSync(
			path.join(repoRoot, "docs", "SELF_HOSTING.md"),
			"utf8",
		);
		expect(doc).toContain("DRAMATICER_TRUST_PROXY");
		expect(doc).toContain("--trust-proxy");
		expect(doc).toContain("proxy_buffering off;");
		expect(doc).toContain("flush_interval -1");
		expect(doc).toContain("Cloudflare Tunnel");
		expect(doc).toContain("/api/logout");
		expect(doc).toContain("sessions.json");
	});

	it("按 Dockerfile CMD 语义启动：监听 0.0.0.0 无密码时硬拒绝；设密码后 /api/health 200 且业务接口要求鉴权", async () => {
		const dataDir = makeTempDir("dramaticer-docker-contract-");
		const dockerfile = readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
		const cmdLine = dockerfile
			.split(/\r?\n/)
			.find((line) => line.startsWith("CMD ["));
		expect(cmdLine).toBeDefined();
		const rawCmdArgs = JSON.parse(
			(cmdLine ?? "").slice("CMD ".length),
		) as string[];
		const adaptedArgs = rawCmdArgs.map((arg) => {
			if (arg === "8787") return "0";
			if (arg.startsWith("/app/data/")) {
				return path.join(dataDir, arg.slice("/app/data/".length));
			}
			if (arg === "/app/runtime/docs") return path.join(repoRoot, "docs");
			if (arg === "/app/runtime/packages/web/dist") {
				return path.join(repoRoot, "packages", "web", "dist");
			}
			return arg;
		});

		const noPwdConfig = parseServerArgs(adaptedArgs, { env: {} });
		expect(noPwdConfig.host).toBe("0.0.0.0");
		expect(noPwdConfig.password).toBeNull();
		await expect(
			startServer({
				dbPath: noPwdConfig.dbPath,
				webRoot: noPwdConfig.webRoot,
				host: noPwdConfig.host,
				port: noPwdConfig.port,
				password: noPwdConfig.password,
				docsRoot: noPwdConfig.docsRoot,
				channels: {
					path: noPwdConfig.channelsPath,
					envFile: noPwdConfig.envPath,
				},
				images: {
					path: noPwdConfig.imagesPath,
					mediaDir: noPwdConfig.mediaDir,
				},
			}),
		).rejects.toThrow(/DRAMATICER_SERVER_PASSWORD|密码/);

		const withPwdConfig = parseServerArgs(adaptedArgs, {
			env: { DRAMATICER_SERVER_PASSWORD: "docker-smoke-password-2026" },
		});
		const running = await startServer({
			dbPath: withPwdConfig.dbPath,
			webRoot: withPwdConfig.webRoot,
			host: "127.0.0.1",
			port: 0,
			password: withPwdConfig.password,
			docsRoot: withPwdConfig.docsRoot,
			channels: {
				path: withPwdConfig.channelsPath,
				envFile: withPwdConfig.envPath,
			},
			images: {
				path: withPwdConfig.imagesPath,
				mediaDir: withPwdConfig.mediaDir,
			},
		});
		try {
			// HEALTHCHECK 路径无需登录即返回 200
			const healthRes = await fetch(`${running.origin}/api/health`);
			expect(healthRes.status).toBe(200);
			const health = (await healthRes.json()) as {
				status: string;
				schemaVersion: number;
			};
			expect(health.status).toBe("ok");
			expect(health.schemaVersion).toBeGreaterThanOrEqual(97);

			// 业务 API 在设密码状态下未登录返回 401
			const storiesRes = await fetch(`${running.origin}/api/stories`);
			expect(storiesRes.status).toBe(401);
		} finally {
			await running.close();
		}
	});
});
