import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	DEFAULT_SESSION_TTL_MS,
	SESSIONS_FILE_NAME,
	buildClearSessionCookie,
	buildSessionCookie,
	createLoginRateLimiter,
	createSessionStore,
	hashSessionToken,
	isAllowedOrigin,
	isSecureRequest,
	readSessionToken,
	resolveClientIp,
	resolveSessionsFilePath,
	verifyPassword,
} from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(path.join(import.meta.dirname, ".tmp-auth-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("verifyPassword", () => {
	it("相同密码通过，不同长度与不同内容都不通过", () => {
		expect(verifyPassword("秘密口令", "秘密口令")).toBe(true);
		expect(verifyPassword("秘密口令", "秘密口")).toBe(false);
		expect(verifyPassword("秘密口令", "秘密命令")).toBe(false);
	});
});

describe("readSessionToken 与 Cookie 构建", () => {
	it("从多个 cookie 中取出会话 token", () => {
		expect(readSessionToken("theme=dark; dramaticer_session=abc123")).toBe(
			"abc123",
		);
		expect(readSessionToken("dramaticer_session=abc123")).toBe("abc123");
	});

	it("没有 cookie、空值与同名前缀都不算会话", () => {
		expect(readSessionToken(undefined)).toBeNull();
		expect(readSessionToken("dramaticer_session=")).toBeNull();
		expect(readSessionToken("dramaticer_session_old=abc123")).toBeNull();
	});

	it("会话与登出 Cookie 使用 SameSite=Lax，并保留 HttpOnly、Path、Max-Age 与 Secure", () => {
		expect(buildSessionCookie("tok")).toBe(
			"dramaticer_session=tok; HttpOnly; SameSite=Lax; Path=/",
		);
		expect(
			buildSessionCookie("tok", { maxAgeSeconds: 3600, secure: true }),
		).toBe(
			"dramaticer_session=tok; HttpOnly; SameSite=Lax; Path=/; Max-Age=3600; Secure",
		);
		expect(buildClearSessionCookie()).toBe(
			"dramaticer_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
		);
		expect(buildClearSessionCookie({ secure: true })).toBe(
			"dramaticer_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure",
		);
	});
});

describe("isAllowedOrigin 与反向代理头", () => {
	it("没有 Origin 的命令行请求通过，同源请求通过", () => {
		expect(isAllowedOrigin(undefined, "127.0.0.1:8787")).toBe(true);
		expect(isAllowedOrigin("http://127.0.0.1:8787", "127.0.0.1:8787")).toBe(
			true,
		);
	});

	it("跨源、无法解析的 Origin 与缺少 Host 都拒绝", () => {
		expect(isAllowedOrigin("http://127.0.0.1:9999", "127.0.0.1:8787")).toBe(
			false,
		);
		expect(isAllowedOrigin("null", "127.0.0.1:8787")).toBe(false);
		expect(isAllowedOrigin("http://127.0.0.1:8787", undefined)).toBe(false);
	});

	it("trustProxy=false 时严格忽略伪造的 X-Forwarded-Host 与 X-Forwarded-Proto", () => {
		expect(
			isAllowedOrigin("https://example.com", "127.0.0.1:8787", {
				trustProxy: false,
				forwardedHost: "example.com",
				forwardedProto: "https",
			}),
		).toBe(false);
		expect(
			isSecureRequest(
				{
					headers: { "x-forwarded-proto": "https" },
					socket: { remoteAddress: "127.0.0.1" },
				},
				false,
			),
		).toBe(false);
		expect(
			resolveClientIp(
				{
					headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
					socket: { remoteAddress: "::ffff:127.0.0.1" },
				},
				false,
			),
		).toBe("127.0.0.1");
	});

	it("trustProxy=true 时严格按 X-Forwarded-Host 与 X-Forwarded-Proto 校验同源", () => {
		expect(
			isAllowedOrigin("https://example.com", "127.0.0.1:8787", {
				trustProxy: true,
				forwardedHost: "example.com",
				forwardedProto: "https",
			}),
		).toBe(true);
		expect(
			isAllowedOrigin("https://example.com", "127.0.0.1:8787", {
				trustProxy: true,
				forwardedHost: "Example.COM:443, internal.local",
				forwardedProto: "https, http",
			}),
		).toBe(true);
		// 未提供 X-Forwarded-Host 时回退到 Host
		expect(
			isAllowedOrigin("https://example.com", "example.com", {
				trustProxy: true,
				forwardedProto: "https",
			}),
		).toBe(true);
		// 跨站 Origin 拦截
		expect(
			isAllowedOrigin("https://example.org", "127.0.0.1:8787", {
				trustProxy: true,
				forwardedHost: "example.com",
				forwardedProto: "https",
			}),
		).toBe(false);
		// 协议降级拦截（HTTPS 站点拒绝 HTTP Origin）
		expect(
			isAllowedOrigin("http://example.com", "127.0.0.1:8787", {
				trustProxy: true,
				forwardedHost: "example.com",
				forwardedProto: "https",
			}),
		).toBe(false);
		// 存在 X-Forwarded-Host 时不放宽至内部 Host
		expect(
			isAllowedOrigin("http://127.0.0.1:8787", "127.0.0.1:8787", {
				trustProxy: true,
				forwardedHost: "example.com",
				forwardedProto: "https",
			}),
		).toBe(false);
		// 畸形 X-Forwarded-Host 拒绝
		expect(
			isAllowedOrigin("https://example.com", "127.0.0.1:8787", {
				trustProxy: true,
				forwardedHost: "example.org@example.com",
				forwardedProto: "https",
			}),
		).toBe(false);
	});

	it("trustProxy=true 时识别 X-Forwarded-Proto 与 X-Forwarded-For 首跳 IP", () => {
		expect(
			isSecureRequest(
				{
					headers: { "x-forwarded-proto": "HTTPS, http" },
					socket: { remoteAddress: "127.0.0.1" },
				},
				true,
			),
		).toBe(true);
		expect(
			isSecureRequest(
				{
					headers: { "x-forwarded-proto": "http" },
					socket: { remoteAddress: "127.0.0.1" },
				},
				true,
			),
		).toBe(false);
		expect(
			resolveClientIp(
				{
					headers: { "x-forwarded-for": "203.0.113.15:54321, 10.0.0.1" },
					socket: { remoteAddress: "127.0.0.1" },
				},
				true,
			),
		).toBe("203.0.113.15");
		expect(
			resolveClientIp(
				{
					headers: { "x-forwarded-for": "[2001:db8::1]:443, 10.0.0.1" },
					socket: { remoteAddress: "127.0.0.1" },
				},
				true,
			),
		).toBe("2001:db8::1");
		// 非法 X-Forwarded-For 回退到 socket 地址
		expect(
			resolveClientIp(
				{
					headers: { "x-forwarded-for": "not-an-ip" },
					socket: { remoteAddress: "::ffff:192.0.2.8" },
				},
				true,
			),
		).toBe("192.0.2.8");
	});
});

describe("SessionStore 持久化、哈希存储与过期清理", () => {
	it("内存数据库路径自动降级为纯内存存储，文件库推导同目录 sessions.json", () => {
		expect(resolveSessionsFilePath(":memory:")).toBeNull();
		expect(resolveSessionsFilePath("file::memory:?cache=shared")).toBeNull();
		expect(resolveSessionsFilePath("   ")).toBeNull();
		const dir = tempDir();
		expect(resolveSessionsFilePath(path.join(dir, "dramaticer.db"))).toBe(
			path.join(dir, SESSIONS_FILE_NAME),
		);
	});

	it("会话持久化仅存 SHA-256 哈希，重启重载后存活且过期自动清理", () => {
		const dir = tempDir();
		const filePath = path.join(dir, SESSIONS_FILE_NAME);
		let nowMs = 1_700_000_000_000;

		const store1 = createSessionStore({
			filePath,
			now: () => nowMs,
		});
		// 未创建会话时不落空文件
		expect(existsSync(filePath)).toBe(false);

		const token = store1.create();
		expect(store1.has(token)).toBe(true);
		expect(store1.size()).toBe(1);
		expect(existsSync(filePath)).toBe(true);

		// 明文 token 绝对不落盘，仅存 SHA-256 哈希
		const rawDisk = readFileSync(filePath, "utf8");
		expect(rawDisk).not.toContain(token);
		expect(rawDisk).toContain(hashSessionToken(token));

		// 模拟重启重新加载
		const store2 = createSessionStore({
			filePath,
			now: () => nowMs,
		});
		expect(store2.has(token)).toBe(true);
		expect(store2.size()).toBe(1);

		// 超过默认 30 天 TTL 后自动失效并从磁盘清理
		nowMs += DEFAULT_SESSION_TTL_MS + 1;
		const store3 = createSessionStore({
			filePath,
			now: () => nowMs,
		});
		expect(store3.has(token)).toBe(false);
		expect(store3.size()).toBe(0);
		const prunedDisk = JSON.parse(readFileSync(filePath, "utf8")) as {
			sessions: unknown[];
		};
		expect(prunedDisk.sessions).toHaveLength(0);
	});

	it("revoke 立即吊销单条会话并同步磁盘，损坏文件时安全降级", () => {
		const dir = tempDir();
		const filePath = path.join(dir, SESSIONS_FILE_NAME);
		const store1 = createSessionStore({ filePath });
		const t1 = store1.create();
		const t2 = store1.create();

		expect(store1.revoke(t1)).toBe(true);
		expect(store1.revoke(t1)).toBe(false);
		expect(store1.has(t1)).toBe(false);
		expect(store1.has(t2)).toBe(true);

		const store2 = createSessionStore({ filePath });
		expect(store2.has(t1)).toBe(false);
		expect(store2.has(t2)).toBe(true);

		// 损坏 JSON 不崩溃
		const logs: string[] = [];
		writeFileSync(filePath, "{broken-json", "utf8");
		const store3 = createSessionStore({
			filePath,
			log: (line) => logs.push(line),
		});
		expect(store3.size()).toBe(0);
		expect(logs.length).toBeGreaterThan(0);
	});
});

describe("LoginRateLimiter 滑动窗口限流", () => {
	it("15 分钟内连续失败 10 次触发冷却，登录成功清零，滑出窗口后恢复", () => {
		let nowMs = 1_700_000_000_000;
		const limiter = createLoginRateLimiter({
			now: () => nowMs,
		});

		for (let i = 0; i < 9; i += 1) {
			expect(limiter.check("203.0.113.1").allowed).toBe(true);
			limiter.recordFailure("203.0.113.1");
		}
		// 登录成功清零计数
		limiter.reset("203.0.113.1");
		expect(limiter.check("203.0.113.1").remainingAttempts).toBe(10);

		for (let i = 0; i < 10; i += 1) {
			expect(limiter.check("203.0.113.1").allowed).toBe(true);
			limiter.recordFailure("203.0.113.1");
		}
		const blocked = limiter.check("203.0.113.1");
		expect(blocked.allowed).toBe(false);
		expect(blocked.retryAfterSeconds).toBe(900);
		// 其他 IP 不受影响
		expect(limiter.check("203.0.113.2").allowed).toBe(true);

		// 推进 15 分钟 + 1 秒后解除冷却
		nowMs += 15 * 60 * 1000 + 1000;
		expect(limiter.check("203.0.113.1").allowed).toBe(true);
	});
});
