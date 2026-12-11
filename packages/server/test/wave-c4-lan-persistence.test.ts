import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
	LanAccessStatus,
	LanPairingTokenView,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_LAN_PORT,
	LAN_CONFIG_KV_KEY,
	LAN_SESSIONS_FILE_NAME,
	buildAndroidPairDeepLink,
	resolveLanSessionsFilePath,
	startServer,
} from "../src/index.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		await fn?.();
	}
});

function createTempServerDirs(prefix: string): {
	readonly dir: string;
	readonly dbPath: string;
	readonly webRoot: string;
	readonly mediaDir: string;
} {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	cleanups.push(() =>
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
	);
	const webRoot = path.join(dir, "web");
	const mediaDir = path.join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		path.join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	return {
		dir,
		dbPath: path.join(dir, "story.db"),
		webRoot,
		mediaDir,
	};
}

async function reserveEphemeralPort(): Promise<{
	readonly port: number;
	readonly close: () => Promise<void>;
}> {
	const server = net.createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "0.0.0.0", () => resolve());
	});
	const addr = server.address() as net.AddressInfo;
	return {
		port: addr.port,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((err) => (err ? reject(err) : resolve()));
			}),
	};
}

describe("Wave C4：局域网配置/会话持久化、重启自恢复与 trustProxy 限流", () => {
	it("resolveLanSessionsFilePath 对文件库返回同目录 lan-sessions.json，对内存库返回 null", () => {
		expect(resolveLanSessionsFilePath(":memory:")).toBeNull();
		expect(resolveLanSessionsFilePath("file::memory:?cache=shared")).toBeNull();
		const dir = path.resolve("tmp-lan-dir");
		expect(resolveLanSessionsFilePath(path.join(dir, "dramaticer.db"))).toBe(
			path.join(dir, LAN_SESSIONS_FILE_NAME),
		);
	});

	it("buildAndroidPairDeepLink 生成标准 dramaticer://pair 深链参数", () => {
		const link = buildAndroidPairDeepLink(
			"http://example.invalid:8787",
			"ABCD-EFGH-IJKL-MNOP",
		);
		const parsed = new URL(link);
		expect(parsed.protocol).toBe("dramaticer:");
		expect(parsed.host).toBe("pair");
		expect(parsed.searchParams.get("url")).toBe("http://example.invalid:8787");
		expect(parsed.searchParams.get("pair")).toBe("ABCD-EFGH-IJKL-MNOP");
	});

	it("开启局域网后持久化 lan.config 与 lan-sessions.json，重启后自动恢复监听并保留已配对 Cookie", async () => {
		const { dir, dbPath, webRoot, mediaDir } = createTempServerDirs(
			"dramaticer-c4-lan-persist-",
		);
		const freeSlot = await reserveEphemeralPort();
		const chosenPort = freeSlot.port;
		await freeSlot.close();

		const running1 = await startServer({
			dbPath,
			mediaDir,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		let running1Closed = false;
		cleanups.push(async () => {
			if (!running1Closed) await running1.close();
		});

		const enableRes = await fetch(`${running1.origin}/api/lan/enable`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ port: chosenPort }),
		});
		expect(enableRes.status).toBe(200);
		const enabled = (await enableRes.json()) as LanAccessStatus;
		expect(enabled.enabled).toBe(true);
		expect(enabled.port).toBe(chosenPort);

		expect(running1.store.getAppValue(LAN_CONFIG_KV_KEY)).toEqual({
			enabled: true,
			preferredPort: chosenPort,
		});

		const lanOrigin = `http://127.0.0.1:${chosenPort}`;
		const mintRes = await fetch(`${running1.origin}/api/lan/pairing-token`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ttlSeconds: 300 }),
		});
		const minted = (await mintRes.json()) as LanPairingTokenView;

		const pairRes = await fetch(`${lanOrigin}/api/lan/pair`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: minted.token }),
		});
		expect(pairRes.status).toBe(204);
		const cookie =
			(pairRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		expect(cookie).toContain("dramaticer_session=");

		const lanSessionsPath = path.join(dir, LAN_SESSIONS_FILE_NAME);
		expect(existsSync(lanSessionsPath)).toBe(true);
		const persistedRaw = readFileSync(lanSessionsPath, "utf8");
		const rawToken = cookie.slice("dramaticer_session=".length);
		expect(persistedRaw).not.toContain(rawToken);

		// 关闭首个服务实例并释放端口
		await running1.close();
		running1Closed = true;

		// 第二次启动同库：应自动恢复局域网监听且原手机 Cookie 免重扫码直接访问
		const running2 = await startServer({
			dbPath,
			mediaDir,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		let running2Closed = false;
		cleanups.push(async () => {
			if (!running2Closed) await running2.close();
		});

		const statusAfterRestart = (await (
			await fetch(`${running2.origin}/api/lan/status`)
		).json()) as LanAccessStatus;
		expect(statusAfterRestart.enabled).toBe(true);
		expect(statusAfterRestart.mode).toBe("dynamic");
		expect(statusAfterRestart.port).toBe(chosenPort);
		expect(statusAfterRestart.activeSessions).toBe(1);

		const storiesAfterRestart = await fetch(`${lanOrigin}/api/stories`, {
			headers: { Cookie: cookie },
		});
		expect(storiesAfterRestart.status).toBe(200);

		// 手动关闭后，第三次启动不再开启监听
		const disableRes = await fetch(`${running2.origin}/api/lan/disable`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(disableRes.status).toBe(200);
		expect(running2.store.getAppValue(LAN_CONFIG_KV_KEY)).toEqual({
			enabled: false,
			preferredPort: chosenPort,
		});

		await running2.close();
		running2Closed = true;

		const running3 = await startServer({
			dbPath,
			mediaDir,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => running3.close());

		const statusDisabled = (await (
			await fetch(`${running3.origin}/api/lan/status`)
		).json()) as LanAccessStatus;
		expect(statusDisabled.enabled).toBe(false);
		expect(statusDisabled.port).toBeNull();
	});

	it("未指定端口时默认首选 8787，并在端口冲突时平滑回退到空闲端口（含启动自恢复冲突）", async () => {
		const { dbPath, webRoot, mediaDir } = createTempServerDirs(
			"dramaticer-c4-lan-conflict-",
		);
		const occupier = await reserveEphemeralPort();
		cleanups.push(() => occupier.close());

		// 1. 首次开启不传端口：首选端口在 lan.config 中记为 8787（即使 8787 正被占用也平滑回退）
		const running1 = await startServer({
			dbPath,
			mediaDir,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		let closed1 = false;
		cleanups.push(async () => {
			if (!closed1) await running1.close();
		});

		const enableRes = await fetch(`${running1.origin}/api/lan/enable`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(enableRes.status).toBe(200);
		const enabled = (await enableRes.json()) as LanAccessStatus;
		expect(enabled.enabled).toBe(true);
		expect(typeof enabled.port).toBe("number");
		expect(running1.store.getAppValue(LAN_CONFIG_KV_KEY)).toEqual({
			enabled: true,
			preferredPort: DEFAULT_LAN_PORT,
		});

		// 2. 将持久化的首选端口设为已被 occupier 占用的端口，模拟重启端口冲突自愈
		running1.store.setAppValue(LAN_CONFIG_KV_KEY, {
			enabled: true,
			preferredPort: occupier.port,
		});
		await running1.close();
		closed1 = true;

		const running2 = await startServer({
			dbPath,
			mediaDir,
			webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => running2.close());

		const restored = (await (
			await fetch(`${running2.origin}/api/lan/status`)
		).json()) as LanAccessStatus;
		expect(restored.enabled).toBe(true);
		expect(typeof restored.port).toBe("number");
		expect(restored.port).not.toBe(occupier.port);
	});

	it("trustProxy 控制 /api/lan/pair 限流 IP 提取：false 时忽略 X-Forwarded-For，true 时按首跳 IP 独立限流", async () => {
		const dirsNoProxy = createTempServerDirs("dramaticer-c4-lan-noproxy-");
		const serverNoProxy = await startServer({
			dbPath: dirsNoProxy.dbPath,
			mediaDir: dirsNoProxy.mediaDir,
			webRoot: dirsNoProxy.webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			trustProxy: false,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => serverNoProxy.close());

		const lanNoProxy = (await (
			await fetch(`${serverNoProxy.origin}/api/lan/enable`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ port: 0 }),
			})
		).json()) as LanAccessStatus;
		const lanOriginNoProxy = `http://127.0.0.1:${lanNoProxy.port}`;

		for (let i = 0; i < 5; i += 1) {
			const bad = await fetch(`${lanOriginNoProxy}/api/lan/pair`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Forwarded-For": `198.51.100.${i + 1}`,
				},
				body: JSON.stringify({ token: "AAAA-BBBB-CCCC-DDDD" }),
			});
			expect(bad.status).toBe(401);
		}
		const limitedNoProxy = await fetch(`${lanOriginNoProxy}/api/lan/pair`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": "198.51.100.99",
			},
			body: JSON.stringify({ token: "AAAA-BBBB-CCCC-DDDD" }),
		});
		expect(limitedNoProxy.status).toBe(429);

		// trustProxy = true
		const dirsProxy = createTempServerDirs("dramaticer-c4-lan-proxy-");
		const serverProxy = await startServer({
			dbPath: dirsProxy.dbPath,
			mediaDir: dirsProxy.mediaDir,
			webRoot: dirsProxy.webRoot,
			host: "127.0.0.1",
			port: 0,
			password: null,
			trustProxy: true,
			heartbeatMs: 60_000,
			log: () => {},
		});
		cleanups.push(() => serverProxy.close());

		const lanProxy = (await (
			await fetch(`${serverProxy.origin}/api/lan/enable`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ port: 0 }),
			})
		).json()) as LanAccessStatus;
		const lanOriginProxy = `http://127.0.0.1:${lanProxy.port}`;
		const minted = (await (
			await fetch(`${serverProxy.origin}/api/lan/pairing-token`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ttlSeconds: 300 }),
			})
		).json()) as LanPairingTokenView;

		for (let i = 0; i < 5; i += 1) {
			const bad = await fetch(`${lanOriginProxy}/api/lan/pair`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Forwarded-For": "203.0.113.50, 10.0.0.1",
				},
				body: JSON.stringify({ token: "AAAA-BBBB-CCCC-DDDD" }),
			});
			expect(bad.status).toBe(401);
		}
		const attackerLimited = await fetch(`${lanOriginProxy}/api/lan/pair`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": "203.0.113.50, 10.0.0.2",
			},
			body: JSON.stringify({ token: minted.token }),
		});
		expect(attackerLimited.status).toBe(429);

		const innocentOk = await fetch(`${lanOriginProxy}/api/lan/pair`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Forwarded-For": "203.0.113.60, 10.0.0.1",
			},
			body: JSON.stringify({ token: minted.token }),
		});
		expect(innocentOk.status).toBe(204);
	});
});
