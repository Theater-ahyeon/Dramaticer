import { describe, expect, it } from "vitest";
import {
	assertSandboxDomain,
	buildSandboxContentSecurityPolicy,
	classifySandboxDomainHint,
	isForbiddenSsrfHost,
	scanSandboxDomains,
} from "../src/index.js";

describe("沙箱域名全量扫描与 SSRF 校验", () => {
	it("分块全量扫描超过 2 MB 的脚本文本，且支持协议相对 URL", () => {
		const padding = "const x = 1;\n".repeat(200_000); // > 2.6 MB
		const text = [
			'import "https://example.com/vendor.js";',
			padding,
			'<img src="//example.org/banner.png">',
			'fetch("https://example.invalid:8443/api/ping");',
			'fetch("http://127.0.0.1:8080/internal");',
			`fetch("${["http", "://192.168.1.50/router"].join("")}");`,
		].join("\n");
		expect(Buffer.byteLength(text, "utf8")).toBeGreaterThan(2 * 1024 * 1024);
		expect(scanSandboxDomains(text)).toEqual([
			"example.com",
			"example.invalid:8443",
			"example.org",
		]);
	});

	it("512 KB 分块边界截断绝不产生单标签幽灵域名", () => {
		const chunkSize = 512 * 1024;
		const overlap = 4_096;
		const step = chunkSize - overlap;

		// 第 1 个边界（524,288）：在协议后前两个字符处被切开
		const splitHead = ["https", "://ex"].join("");
		const prefix1 = "x".repeat(chunkSize - splitHead.length);
		const url1 = "https://example.com/a.js";

		// 第 2 个边界：协议相对路径在 "//bo" 处被切开
		const boundary2 = step + chunkSize;
		const headUntil2 = `${prefix1}${url1} `;
		const pad2Len = boundary2 - headUntil2.length - "//bo".length;
		const url2 = "//boundary2.example.org/b.js";

		// 第 3 个边界：长路径跨过分块末端，但域名已在 "/" 前完整结束
		const boundary3 = 2 * step + chunkSize;
		const headUntil3 = `${headUntil2}${"y".repeat(pad2Len - 1)} ${url2} `;
		const prefix3Base = "https://example.invalid/";
		const pad3Len = Math.max(
			0,
			boundary3 - headUntil3.length - prefix3Base.length,
		);
		const longPath = `${prefix3Base}${"a".repeat(pad3Len)}rest.js`;
		const text = `${headUntil3}${longPath}`;

		expect(text.indexOf(url1) + splitHead.length).toBe(chunkSize);
		expect(text.indexOf(url2) + "//bo".length).toBe(boundary2);
		expect(text.indexOf("rest.js")).toBe(boundary3);

		expect(scanSandboxDomains(text)).toEqual([
			"boundary2.example.org",
			"example.com",
			"example.invalid",
		]);
	});

	it("支持合法 domain 与 host:port 校验，硬拒绝内网与回环 SSRF 目标（含缩写与前导零 IPv4）", () => {
		expect(assertSandboxDomain("Example.COM")).toBe("example.com");
		expect(assertSandboxDomain("example.com:8443")).toBe("example.com:8443");
		expect(assertSandboxDomain("example.org:3000")).toBe("example.org:3000");
		expect(assertSandboxDomain("123.example.com")).toBe("123.example.com");
		expect(assertSandboxDomain("8.8.8.8")).toBe("8.8.8.8");

		const ssrfHosts = [
			"localhost",
			"sub.localhost",
			"localhost:3000",
			"127.0.0.1",
			"127.0.0.1:8080",
			"127.255.1.2",
			"127.1",
			"127.0.1",
			"127.1:8080",
			"127.01.0.1",
			"127.01.0.1:8080",
			"0177.0.0.1",
			"127.0.0.08",
			"0x7f.1",
			"0.0.0.0",
			"0.1",
			"::1",
			"[::1]:8080",
			"::",
			"[::ffff:127.1]",
			"10.0.0.1",
			"10.1",
			"172.16.0.1",
			"172.020.0.1",
			"172.31.255.254",
			"192.168.1.1",
			"192.168.1",
			"169.254.169.254",
			"169.254.1",
			"100.64.1",
			"fe80::1",
			"fc00::1",
			"fd12::34",
		];
		for (const host of ssrfHosts) {
			expect(isForbiddenSsrfHost(host)).toBe(true);
			expect(() => assertSandboxDomain(host)).toThrow();
			expect(() =>
				buildSandboxContentSecurityPolicy({ api: [host] }),
			).toThrow();
		}
		expect(() => assertSandboxDomain("8.8")).toThrow();
		expect(() => assertSandboxDomain("010.0.0.1")).toThrow();
		expect(() => assertSandboxDomain("example.com:0")).toThrow();
		expect(() => assertSandboxDomain("example.com:70000")).toThrow();
		expect(() => assertSandboxDomain("https://example.com")).toThrow();
	});

	it("三分组 CSP 严守指令边界，/sandbox-assets/ 永不进入 connect-src", () => {
		const csp = buildSandboxContentSecurityPolicy({
			media: ["example.org"],
			cdn: ["example.com"],
			api: ["example.invalid:8443"],
			localAssetOrigin: "http://127.0.0.1:4173",
			bootNonce: "0123456789abcdef0123456789abcdef",
		});
		expect(csp).toContain(
			"script-src 'unsafe-inline' http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/ https://example.com",
		);
		expect(csp).toContain(
			"style-src 'unsafe-inline' http://127.0.0.1:4173/sandbox-assets/0123456789abcdef0123456789abcdef/ https://example.com",
		);
		expect(csp).toContain(
			"img-src data: blob: http://example.org https://example.org",
		);
		expect(csp).toContain(
			"connect-src http://example.invalid:8443 https://example.invalid:8443 ws://example.invalid:8443 wss://example.invalid:8443",
		);
		expect(csp).not.toContain("connect-src 'none'");
		const connectDirective = csp
			.split(";")
			.map((s) => s.trim())
			.find((s) => s.startsWith("connect-src "));
		expect(connectDirective).toBeDefined();
		expect(connectDirective).not.toContain("sandbox-assets");
		expect(connectDirective).not.toContain("example.com");
		expect(connectDirective).not.toContain("example.org");
	});

	it("域名启发式分组合理归类图床、CDN 与 API", () => {
		expect(classifySandboxDomainHint("img.example.org")).toBe("media");
		expect(classifySandboxDomainHint("cdn.example.com")).toBe("cdn");
		expect(classifySandboxDomainHint("api.example.invalid:8443")).toBe("api");
	});

	it("已审批 cdn 域名进入 img-src/media-src 但严守 connect-src 隔离（G10/I18），压缩单行包不误判远距离图床", () => {
		const csp = buildSandboxContentSecurityPolicy({
			media: ["example.org"],
			cdn: ["example.com"],
			api: [],
		});
		const directives = Object.fromEntries(
			csp.split(";").map((part) => {
				const trimmed = part.trim();
				const idx = trimmed.indexOf(" ");
				return [trimmed.slice(0, idx), trimmed.slice(idx + 1)];
			}),
		);
		expect(directives["img-src"]).toContain("https://example.com");
		expect(directives["media-src"]).toContain("https://example.com");
		expect(directives["connect-src"]).toBe("'none'");
		expect(directives["worker-src"]).toBe("blob:");

		// 压缩单行脚本中距离 import 很远的图床域名不得被误判为 cdn；fetch 仍归入 api
		const minifiedBundle = `import x from "pkg";${"a".repeat(400)}const img="https://example.org/pic.png";fetch("https://example.com/v1");`;
		expect(classifySandboxDomainHint("example.org", [minifiedBundle])).toBe(
			"media",
		);
		expect(classifySandboxDomainHint("example.com", [minifiedBundle])).toBe(
			"api",
		);
	});
});
