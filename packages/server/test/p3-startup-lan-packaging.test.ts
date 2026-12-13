import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import type os from "node:os";
import { tmpdir } from "node:os";
import path from "node:path";
import { AssistantDocsIndex } from "@dramaticer/core";
import type { LanPairingTokenView } from "@dramaticer/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { repoRoot } from "../src/config.js";
import { startServer } from "../src/index.js";
import {
	isVirtualNetworkInterface,
	rankLanIpv4Interfaces,
} from "../src/lan-access.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		await fn?.();
	}
});

describe("Phase 3：服务端冷启动懒加载、局域网物理网卡优先、Cookie 加固与 PWA 静态缓存", () => {
	it("startServer 仅轻量校验 docs 目录而不提前解析/构建 trigram 索引", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "dramaticer-p3-lazy-"));
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const docsDir = path.join(dir, "docs");
		mkdirSync(docsDir, { recursive: true });
		writeFileSync(path.join(docsDir, "DESIGN.md"), "# 设计\n\n测试文档。\n");

		const loadSpy = vi.spyOn(AssistantDocsIndex, "load");
		cleanups.push(() => loadSpy.mockRestore());

		const running = await startServer({
			dbPath: path.join(dir, "story.db"),
			docsRoot: docsDir,
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => running.close());

		expect(loadSpy).not.toHaveBeenCalled();
		const health = await fetch(`${running.origin}/api/health`);
		expect(health.status).toBe(200);
	});

	it("rankLanIpv4Interfaces 严格将物理局域网网卡排在 WSL/Docker/Hyper-V/VPN 虚拟网卡之前", () => {
		const mk = (address: string, internal = false): os.NetworkInterfaceInfo =>
			({
				address,
				netmask: "255.255.255.0",
				family: "IPv4",
				mac: "00:00:00:00:00:00",
				internal,
				cidr: `${address}/24`,
			}) as os.NetworkInterfaceInfo;

		expect(isVirtualNetworkInterface("vEthernet (WSL)")).toBe(true);
		expect(isVirtualNetworkInterface("docker0")).toBe(true);
		expect(isVirtualNetworkInterface("tailscale0")).toBe(true);
		expect(isVirtualNetworkInterface("WLAN")).toBe(false);
		expect(isVirtualNetworkInterface("en0")).toBe(false);

		const ranked = rankLanIpv4Interfaces({
			lo: [mk("127.0.0.1", true)],
			"vEthernet (WSL)": [mk("172.24.80.1")],
			docker0: [mk("172.17.0.1")],
			tailscale0: [mk("100.64.0.9")],
			WLAN: [mk("192.168.1.42")],
			Ethernet: [mk("10.0.0.15")],
		});
		expect(ranked).toEqual([
			"192.168.1.42",
			"10.0.0.15",
			"172.24.80.1",
			"172.17.0.1",
			"100.64.0.9",
		]);
	});

	it("/api/lan/pair 下发带 Max-Age 的持久 Cookie，反代 HTTPS 时自动附带 Secure", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "dramaticer-p3-lan-cookie-"));
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const running = await startServer({
			dbPath: path.join(dir, "story.db"),
			webRoot: dir,
			host: "127.0.0.1",
			port: 0,
			password: null,
			trustProxy: true,
			sessionTtlMs: 3_600_000,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => running.close());

		const enableRes = await fetch(`${running.origin}/api/lan/enable`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		const enabled = (await enableRes.json()) as { port: number };
		const lanOrigin = `http://127.0.0.1:${enabled.port}`;

		const mintRes = await fetch(`${running.origin}/api/lan/pairing-token`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ttlSeconds: 180 }),
		});
		const minted = (await mintRes.json()) as LanPairingTokenView;

		const pairRes = await fetch(`${lanOrigin}/api/lan/pair`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-Proto": "https",
			},
			body: JSON.stringify({ token: minted.token }),
		});
		expect(pairRes.status).toBe(204);
		const cookie = pairRes.headers.get("set-cookie") ?? "";
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).toContain("Max-Age=3600");
		expect(cookie).toContain("Secure");
	});

	it("PWA sw.js 严格绕过 /api/*、/sandbox-assets/* 与 SSE 事件流，stage-runtime 消除 server/st-compat 重复复制", () => {
		const sw = readFileSync(
			path.join(repoRoot, "packages", "web", "public", "sw.js"),
			"utf8",
		);
		expect(sw).toContain('"/api/"');
		expect(sw).toContain('"/sandbox-assets/"');
		expect(sw).toContain('"text/event-stream"');
		expect(sw).toContain('req.method !== "GET"');

		const stage = readFileSync(
			path.join(repoRoot, "scripts", "stage-runtime.mjs"),
			"utf8",
		);
		expect(stage).toContain('if (name === "server") continue;');
		expect(stage).toContain(
			"../../../node_modules/@dramaticer/st-compat/dist/cli.js",
		);
	});
});
