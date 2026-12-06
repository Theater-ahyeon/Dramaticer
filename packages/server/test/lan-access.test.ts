import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	AuthMethodsView,
	LanAccessStatus,
	LanPairingTokenView,
	LanRevokeSessionsResult,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { ensureSandboxAsset } from "../src/sandbox-assets.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-lan-access-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startLocalServer(options?: {
	readonly now?: () => number;
	readonly password?: string | null;
}): Promise<{ readonly running: RunningServer; readonly mediaDir: string }> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: options?.password ?? null,
		...(options?.now === undefined ? {} : { now: options.now }),
		log: () => {},
	});
	onTestFinished(() => running.close());
	return { running, mediaDir };
}

function extractCookie(res: Response): string {
	const raw = res.headers.get("set-cookie");
	expect(raw).toBeTruthy();
	expect(raw).toContain("HttpOnly");
	expect(raw).toContain("SameSite=Strict");
	return (raw ?? "").split(";")[0] ?? "";
}

describe("局域网访问默认关闭与单次时效 Token 配对安全验收", () => {
	it("默认严格关闭局域网，本机可一键开关并完成单次配对、重放拒绝、管理接口 403 与一键撤销", async () => {
		const { running, mediaDir } = await startLocalServer();

		// 1. 默认关闭
		const initRes = await fetch(`${running.origin}/api/lan/status`);
		expect(initRes.status).toBe(200);
		const initStatus = (await initRes.json()) as LanAccessStatus;
		expect(initStatus.enabled).toBe(false);
		expect(initStatus.mode).toBe("disabled");
		expect(initStatus.canManage).toBe(true);
		expect(initStatus.port).toBeNull();

		const methodsBefore = (await (
			await fetch(`${running.origin}/api/auth/methods`)
		).json()) as AuthMethodsView;
		expect(methodsBefore).toEqual({ password: false, pairing: false });

		// 关闭状态下拒绝生成配对码
		const deniedMint = await fetch(`${running.origin}/api/lan/pairing-token`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(deniedMint.status).toBe(400);

		// 2. 开启局域网动态监听
		const enableRes = await fetch(`${running.origin}/api/lan/enable`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(enableRes.status).toBe(200);
		const enabled = (await enableRes.json()) as LanAccessStatus;
		expect(enabled.enabled).toBe(true);
		expect(enabled.mode).toBe("dynamic");
		expect(typeof enabled.port).toBe("number");
		const lanOrigin = `http://127.0.0.1:${enabled.port}`;

		// 3. 未配对访问局域网监听器的业务接口一律 401，但 /api/health 与 /sandbox-assets/ 正常放行
		const unauthStories = await fetch(`${lanOrigin}/api/stories`);
		expect(unauthStories.status).toBe(401);

		const lanHealth = await fetch(`${lanOrigin}/api/health`);
		expect(lanHealth.status).toBe(200);

		const asset = await ensureSandboxAsset(
			mediaDir,
			running.bootNonce,
			"console.log('lan-ok');",
			"js",
		);
		const assetRes = await fetch(`${lanOrigin}${asset.urlPath}`);
		expect(assetRes.status).toBe(200);
		expect(assetRes.headers.get("access-control-allow-origin")).toBe("*");

		// 4. 本机生成单次配对码
		const mintRes = await fetch(`${running.origin}/api/lan/pairing-token`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ ttlSeconds: 300 }),
		});
		expect(mintRes.status).toBe(201);
		const minted = (await mintRes.json()) as LanPairingTokenView;
		expect(minted.token).toMatch(
			/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/,
		);

		// 5. 局域网客户端用配对码（支持去短横与小写容错）完成配对换取 Cookie
		const pairRes = await fetch(`${lanOrigin}/api/lan/pair`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				token: minted.token.toLowerCase().replaceAll("-", " "),
			}),
		});
		expect(pairRes.status).toBe(204);
		const cookie = extractCookie(pairRes);

		// 6. 单次消费：同一配对码重放必须 401
		const replayRes = await fetch(`${lanOrigin}/api/lan/pair`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: minted.token }),
		});
		expect(replayRes.status).toBe(401);

		// 7. 持有效 Cookie 可正常读写业务 API，但调用局域网管理端点一律 403
		const authedStories = await fetch(`${lanOrigin}/api/stories`, {
			headers: { Cookie: cookie },
		});
		expect(authedStories.status).toBe(200);

		const lanManageStatus = await fetch(`${lanOrigin}/api/lan/status`, {
			headers: { Cookie: cookie },
		});
		expect(lanManageStatus.status).toBe(403);

		const lanManageMint = await fetch(`${lanOrigin}/api/lan/pairing-token`, {
			method: "POST",
			headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: "{}",
		});
		expect(lanManageMint.status).toBe(403);

		// 8. 本机一键断开全部局域网会话后，旧 Cookie 立刻 401
		const revokeRes = await fetch(`${running.origin}/api/lan/revoke-sessions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(revokeRes.status).toBe(200);
		const revoked = (await revokeRes.json()) as LanRevokeSessionsResult;
		expect(revoked.revoked).toBe(1);

		const afterRevoke = await fetch(`${lanOrigin}/api/stories`, {
			headers: { Cookie: cookie },
		});
		expect(afterRevoke.status).toBe(401);

		// 9. 本机关闭局域网访问后，局域网端口不可再访问
		const disableRes = await fetch(`${running.origin}/api/lan/disable`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(disableRes.status).toBe(200);
		const disabled = (await disableRes.json()) as LanAccessStatus;
		expect(disabled.enabled).toBe(false);
		expect(disabled.port).toBeNull();
		await expect(fetch(`${lanOrigin}/api/health`)).rejects.toThrow();
	});

	it("配对码超时自动失效，且连续暴力猜测触发 429 限流", async () => {
		let nowMs = 1_700_000_000_000;
		const { running } = await startLocalServer({ now: () => nowMs });

		const enabled = (await (
			await fetch(`${running.origin}/api/lan/enable`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{}",
			})
		).json()) as LanAccessStatus;
		const lanOrigin = `http://127.0.0.1:${enabled.port}`;

		// 60 秒后过期
		const minted = (await (
			await fetch(`${running.origin}/api/lan/pairing-token`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ttlSeconds: 60 }),
			})
		).json()) as LanPairingTokenView;

		nowMs += 61_000;
		const expiredRes = await fetch(`${lanOrigin}/api/lan/pair`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: minted.token }),
		});
		expect(expiredRes.status).toBe(401);

		// 再失败 4 次（累计 5 次），第 6 次必须触发 429
		for (let i = 0; i < 4; i += 1) {
			const bad = await fetch(`${lanOrigin}/api/lan/pair`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token: "AAAA-BBBB-CCCC-DDDD" }),
			});
			expect(bad.status).toBe(401);
		}
		const limited = await fetch(`${lanOrigin}/api/lan/pair`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ token: "AAAA-BBBB-CCCC-DDDD" }),
		});
		expect(limited.status).toBe(429);
	});
});
