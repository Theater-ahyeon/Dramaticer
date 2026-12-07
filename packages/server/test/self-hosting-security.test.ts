import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	DEFAULT_SESSION_TTL_MS,
	type RunningServer,
	SESSIONS_FILE_NAME,
	hashSessionToken,
	readSessionToken,
	startServer,
} from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-selfhost-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function makeWebRoot(dir: string): string {
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	return webRoot;
}

async function bootServer(options: {
	readonly dbPath: string;
	readonly mediaDir: string;
	readonly webRoot: string;
	readonly password: string;
	readonly trustProxy?: boolean;
	readonly now?: () => number;
}): Promise<RunningServer> {
	const running = await startServer({
		dbPath: options.dbPath,
		mediaDir: options.mediaDir,
		webRoot: options.webRoot,
		host: "127.0.0.1",
		port: 0,
		password: options.password,
		trustProxy: options.trustProxy,
		now: options.now,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

function postLogin(
	origin: string,
	password: string,
	headers: Readonly<Record<string, string>> = {},
): Promise<Response> {
	return fetch(`${origin}/api/login`, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ password }),
	});
}

describe("Web 自托管安全与反代生产加固集成验收", () => {
	it("持久化会话跨进程重启存活、明文绝不落盘、超期自动失效并清理磁盘", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "story.db");
		const webRoot = makeWebRoot(dir);
		const sessionsPath = join(dir, SESSIONS_FILE_NAME);
		let nowMs = 1_700_000_000_000;

		const server1 = await bootServer({
			dbPath,
			mediaDir: join(dir, "media"),
			webRoot,
			password: "strong-selfhost-password",
			now: () => nowMs,
		});
		const loginRes = await postLogin(
			server1.origin,
			"strong-selfhost-password",
		);
		expect(loginRes.status).toBe(204);
		const setCookie = loginRes.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Strict");
		expect(setCookie).toContain("Max-Age=");
		expect(setCookie).not.toContain("Secure");

		const cookiePair = setCookie.split(";")[0] ?? "";
		const rawToken = readSessionToken(cookiePair);
		expect(rawToken).toBeTruthy();

		// 磁盘仅存 SHA-256 哈希，不包含明文 token
		expect(existsSync(sessionsPath)).toBe(true);
		const diskText = readFileSync(sessionsPath, "utf8");
		expect(diskText).not.toContain(rawToken as string);
		expect(diskText).toContain(hashSessionToken(rawToken as string));

		// 关闭旧实例后重新启动，同一 Cookie 仍可访问受保护接口
		await server1.close();
		const server2 = await bootServer({
			dbPath,
			mediaDir: join(dir, "media"),
			webRoot,
			password: "strong-selfhost-password",
			now: () => nowMs,
		});
		const afterRestart = await fetch(`${server2.origin}/api/stories`, {
			headers: { Cookie: cookiePair },
		});
		expect(afterRestart.status).toBe(200);

		// 推进时间超过 30 天 TTL，会话自动失效
		nowMs += DEFAULT_SESSION_TTL_MS + 1000;
		const afterExpire = await fetch(`${server2.origin}/api/stories`, {
			headers: { Cookie: cookiePair },
		});
		expect(afterExpire.status).toBe(401);

		// 重启后确认过期条目已从磁盘清理
		await server2.close();
		await bootServer({
			dbPath,
			mediaDir: join(dir, "media"),
			webRoot,
			password: "strong-selfhost-password",
			now: () => nowMs,
		});
		const cleaned = JSON.parse(readFileSync(sessionsPath, "utf8")) as {
			sessions: unknown[];
		};
		expect(cleaned.sessions).toHaveLength(0);
	});

	it("内存数据库 :memory: 自动降级为纯内存会话且 /api/logout 正常吊销", async () => {
		const dir = tempDir();
		const webRoot = makeWebRoot(dir);
		const server = await bootServer({
			dbPath: ":memory:",
			mediaDir: join(dir, "media"),
			webRoot,
			password: "memory-password",
		});

		const loginRes = await postLogin(server.origin, "memory-password");
		expect(loginRes.status).toBe(204);
		const cookiePair =
			(loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

		expect(
			(
				await fetch(`${server.origin}/api/stories`, {
					headers: { Cookie: cookiePair },
				})
			).status,
		).toBe(200);

		const logoutRes = await fetch(`${server.origin}/api/logout`, {
			method: "POST",
			headers: { Cookie: cookiePair },
		});
		expect(logoutRes.status).toBe(204);
		expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");

		expect(
			(
				await fetch(`${server.origin}/api/stories`, {
					headers: { Cookie: cookiePair },
				})
			).status,
		).toBe(401);
	});

	it("POST /api/logout 立即吊销当前会话并同步移除持久化记录，回发 Max-Age=0", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "story.db");
		const webRoot = makeWebRoot(dir);

		const server1 = await bootServer({
			dbPath,
			mediaDir: join(dir, "media"),
			webRoot,
			password: "logout-pass",
		});
		const loginRes = await postLogin(server1.origin, "logout-pass");
		const cookiePair =
			(loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

		// 非 POST 方法拒绝
		const badMethod = await fetch(`${server1.origin}/api/logout`, {
			method: "GET",
			headers: { Cookie: cookiePair },
		});
		expect(badMethod.status).toBe(405);

		const logoutRes = await fetch(`${server1.origin}/api/logout`, {
			method: "POST",
			headers: { Cookie: cookiePair },
		});
		expect(logoutRes.status).toBe(204);
		const clearHeader = logoutRes.headers.get("set-cookie") ?? "";
		expect(clearHeader).toContain("dramaticer_session=;");
		expect(clearHeader).toContain("Max-Age=0");
		expect(clearHeader).toContain("HttpOnly");
		expect(clearHeader).toContain("SameSite=Strict");

		// 立即生效：旧 Cookie 返回 401
		expect(
			(
				await fetch(`${server1.origin}/api/stories`, {
					headers: { Cookie: cookiePair },
				})
			).status,
		).toBe(401);

		// 重启后旧 Cookie 依然无效
		await server1.close();
		const server2 = await bootServer({
			dbPath,
			mediaDir: join(dir, "media"),
			webRoot,
			password: "logout-pass",
		});
		expect(
			(
				await fetch(`${server2.origin}/api/stories`, {
					headers: { Cookie: cookiePair },
				})
			).status,
		).toBe(401);

		// 无 Cookie 调用保持幂等 204
		const idempotent = await fetch(`${server2.origin}/api/logout`, {
			method: "POST",
		});
		expect(idempotent.status).toBe(204);
		expect(idempotent.headers.get("set-cookie")).toContain("Max-Age=0");
	});

	it("/api/login 连续失败 10 次触发 429 与 Retry-After，登录成功清零计数，窗口过期恢复", async () => {
		const dir = tempDir();
		let nowMs = 1_700_000_000_000;
		const server = await bootServer({
			dbPath: join(dir, "story.db"),
			mediaDir: join(dir, "media"),
			webRoot: makeWebRoot(dir),
			password: "correct-password",
			now: () => nowMs,
		});

		// 先失败 9 次再成功登录：清零失败计数
		for (let i = 0; i < 9; i += 1) {
			const res = await postLogin(server.origin, "wrong");
			expect(res.status).toBe(401);
		}
		const resetOk = await postLogin(server.origin, "correct-password");
		expect(resetOk.status).toBe(204);

		// 清零后再连续失败 10 次均返回 401
		for (let i = 0; i < 10; i += 1) {
			const res = await postLogin(server.origin, "wrong");
			expect(res.status).toBe(401);
		}

		// 第 11 次即便密码正确也被 429 冷却拦截，并携带 Retry-After 秒数与中文提示
		const limited = await postLogin(server.origin, "correct-password");
		expect(limited.status).toBe(429);
		const retryAfter = Number(limited.headers.get("retry-after"));
		expect(Number.isInteger(retryAfter)).toBe(true);
		expect(retryAfter).toBeGreaterThan(0);
		expect(retryAfter).toBeLessThanOrEqual(900);
		const body = (await limited.json()) as {
			error: {
				code: string;
				message: string;
				details?: { retryAfterSeconds?: number };
			};
		};
		expect(body.error.code).toBe("too_many_requests");
		expect(body.error.message).toContain("登录失败次数过多");
		expect(body.error.details?.retryAfterSeconds).toBe(retryAfter);

		// 超过 15 分钟滑窗后恢复
		nowMs += 15 * 60 * 1000 + 1000;
		const recovered = await postLogin(server.origin, "correct-password");
		expect(recovered.status).toBe(204);
	});

	it("trustProxy=false（默认）严格忽略伪造的 X-Forwarded-* 头，防绕过限流与 Origin 伪造", async () => {
		const dir = tempDir();
		const server = await bootServer({
			dbPath: join(dir, "story.db"),
			mediaDir: join(dir, "media"),
			webRoot: makeWebRoot(dir),
			password: "direct-password",
			trustProxy: false,
		});

		// 伪造 X-Forwarded-Host 不能绕过 Origin 校验
		const forgedOrigin = await postLogin(server.origin, "direct-password", {
			Origin: "https://example.com",
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
		});
		expect(forgedOrigin.status).toBe(403);

		// 伪造 X-Forwarded-Proto: https 不会追加 Secure 属性
		const directLogin = await postLogin(server.origin, "direct-password", {
			"X-Forwarded-Proto": "https",
		});
		expect(directLogin.status).toBe(204);
		expect(directLogin.headers.get("set-cookie") ?? "").not.toContain("Secure");

		// 轮换伪造 X-Forwarded-For 无法绕过单 IP 防暴力限流
		for (let i = 0; i < 10; i += 1) {
			const res = await postLogin(server.origin, "wrong", {
				"X-Forwarded-For": `198.51.100.${i + 1}`,
			});
			expect(res.status).toBe(401);
		}
		const stillBlocked = await postLogin(server.origin, "direct-password", {
			"X-Forwarded-For": "198.51.100.99",
		});
		expect(stillBlocked.status).toBe(429);
	});

	it("trustProxy=true 正确支持 HTTPS Secure Cookie、反代 Origin 校验、首跳 IP 限流与本机管理隔离", async () => {
		const dir = tempDir();
		const server = await bootServer({
			dbPath: join(dir, "story.db"),
			mediaDir: join(dir, "media"),
			webRoot: makeWebRoot(dir),
			password: "proxy-password",
			trustProxy: true,
		});

		// 1. 合法反代 HTTPS 登录：放行同源 Origin，下发 Secure Cookie
		const okLogin = await postLogin(server.origin, "proxy-password", {
			Origin: "https://example.com",
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
			"X-Forwarded-For": "203.0.113.10, 10.0.0.1",
		});
		expect(okLogin.status).toBe(204);
		const setCookie = okLogin.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("SameSite=Strict");
		expect(setCookie).toContain("Secure");
		const cookiePair = setCookie.split(";")[0] ?? "";

		// 2. 反代 Origin 严格校验：跨站、协议降级、内部 Host 均拦截 403
		const crossOrigin = await postLogin(server.origin, "proxy-password", {
			Origin: "https://example.org",
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
		});
		expect(crossOrigin.status).toBe(403);

		const downgradedScheme = await postLogin(server.origin, "proxy-password", {
			Origin: "http://example.com",
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
		});
		expect(downgradedScheme.status).toBe(403);

		const internalOrigin = await postLogin(server.origin, "proxy-password", {
			Origin: server.origin,
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
		});
		expect(internalOrigin.status).toBe(403);

		// 3. 经反代进入的外部客户端不可被误判为本机局域网管理端
		const remoteLanManage = await fetch(`${server.origin}/api/lan/status`, {
			headers: {
				Cookie: cookiePair,
				"X-Forwarded-For": "203.0.113.10",
			},
		});
		expect(remoteLanManage.status).toBe(403);

		// 4. 按 X-Forwarded-For 首跳 IP 独立限流：攻击者 IP 被 429，正常访客 IP 不受影响
		for (let i = 0; i < 10; i += 1) {
			const res = await postLogin(server.origin, "wrong", {
				Origin: "https://example.com",
				"X-Forwarded-Host": "example.com",
				"X-Forwarded-Proto": "https",
				"X-Forwarded-For": "203.0.113.50, 10.0.0.1",
			});
			expect(res.status).toBe(401);
		}
		const attackerBlocked = await postLogin(server.origin, "proxy-password", {
			Origin: "https://example.com",
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
			"X-Forwarded-For": "203.0.113.50, 10.0.0.2",
		});
		expect(attackerBlocked.status).toBe(429);

		const innocentAllowed = await postLogin(server.origin, "proxy-password", {
			Origin: "https://example.com",
			"X-Forwarded-Host": "example.com",
			"X-Forwarded-Proto": "https",
			"X-Forwarded-For": "203.0.113.60, 10.0.0.1",
		});
		expect(innocentAllowed.status).toBe(204);

		// 5. HTTPS 反代下登出同样携带 Secure 与 Max-Age=0
		const logoutRes = await fetch(`${server.origin}/api/logout`, {
			method: "POST",
			headers: {
				Cookie: cookiePair,
				Origin: "https://example.com",
				"X-Forwarded-Host": "example.com",
				"X-Forwarded-Proto": "https",
			},
		});
		expect(logoutRes.status).toBe(204);
		const clearCookie = logoutRes.headers.get("set-cookie") ?? "";
		expect(clearCookie).toContain("Max-Age=0");
		expect(clearCookie).toContain("Secure");
	});
});
