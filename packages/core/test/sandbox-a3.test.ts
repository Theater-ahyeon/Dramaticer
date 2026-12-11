import { describe, expect, it } from "vitest";
import {
	StoryStore,
	buildSandboxContentSecurityPolicy,
	readStorySandboxDynamicEval,
	setStorySandboxDynamicEval,
} from "../src/index.js";

describe("A3 单故事 allowDynamicEval 策略与 CSP（I18）", () => {
	it("buildSandboxContentSecurityPolicy 默认禁止 'unsafe-eval'，仅在显式开启时附加到 script-src", () => {
		const defaultCsp = buildSandboxContentSecurityPolicy({
			cdn: ["example.org"],
			localAssetOrigin: "http://127.0.0.1:4517",
			bootNonce: "0123456789abcdef0123456789abcdef",
		});
		expect(defaultCsp).not.toContain("'unsafe-eval'");
		expect(defaultCsp).toContain("connect-src 'none'");

		const defaultDirectives = Object.fromEntries(
			defaultCsp.split(";").map((part) => {
				const trimmed = part.trim();
				const idx = trimmed.indexOf(" ");
				return [trimmed.slice(0, idx), trimmed.slice(idx + 1)];
			}),
		);
		expect(defaultDirectives["script-src"]).not.toContain("blob:");

		const evalCsp = buildSandboxContentSecurityPolicy({
			cdn: ["example.org"],
			localAssetOrigin: "http://127.0.0.1:4517",
			bootNonce: "0123456789abcdef0123456789abcdef",
			allowDynamicEval: true,
		});
		const directives = Object.fromEntries(
			evalCsp.split(";").map((part) => {
				const trimmed = part.trim();
				const idx = trimmed.indexOf(" ");
				return [trimmed.slice(0, idx), trimmed.slice(idx + 1)];
			}),
		);
		expect(directives["script-src"]).toContain("'unsafe-eval'");
		expect(directives["script-src"]).toContain("blob:");
		expect(directives["script-src"]).toContain("https://example.org");
		expect(directives["connect-src"]).toBe("'none'");
		expect(directives["connect-src"]).not.toContain("/sandbox-assets/");
	});

	it("readStorySandboxDynamicEval 默认 false，且按故事隔离持久化", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s1", title: "故事一" });
			store.createStory({ id: "s2", title: "故事二" });

			expect(readStorySandboxDynamicEval(store, "s1")).toBe(false);
			expect(readStorySandboxDynamicEval(store, "s2")).toBe(false);

			expect(setStorySandboxDynamicEval(store, "s1", true)).toBe(true);
			expect(readStorySandboxDynamicEval(store, "s1")).toBe(true);
			expect(readStorySandboxDynamicEval(store, "s2")).toBe(false);

			expect(setStorySandboxDynamicEval(store, "s1", false)).toBe(false);
			expect(readStorySandboxDynamicEval(store, "s1")).toBe(false);

			expect(() =>
				setStorySandboxDynamicEval(store, "s1", "true" as unknown as boolean),
			).toThrow(/布尔/);
		} finally {
			store.close();
		}
	});
});
