import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
	DECLARATIVE_PLUGIN_KINDS,
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	SANDBOX_BRIDGE_CAPABILITIES,
	SANDBOX_UI_PLUGIN_KINDS,
	StoryStore,
	assertSandboxBridgeCapabilityAllowed,
	buildSandboxContentSecurityPolicy,
	createDeclarativeFloorRenderer,
	isHighPrivilegeSandboxCapability,
	parseDeclarativePlugin,
	readStorySandboxGrantedCapabilities,
	resolveSandboxBridgeCapabilities,
	scanSandboxDomains,
	setStorySandboxCapabilityGranted,
} from "../src/index.js";

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 100,
		});
	});
	return dir;
}

function openStore(root: string): StoryStore {
	const store = StoryStore.open(join(root, "story.db"));
	onTestFinished(() => store.close());
	return store;
}

describe("声明式与沙箱安全模型（I18）", () => {
	describe("Tier 1：声明式包纯数据校验与零执行路径", () => {
		it("全部 L1 声明式插件拒绝函数与类实例等非 JSON 值", () => {
			class CustomPayload {
				readonly x = 1;
			}
			for (const kind of DECLARATIVE_PLUGIN_KINDS) {
				expect(() =>
					parseDeclarativePlugin({
						format: DECLARATIVE_PLUGIN_FORMAT,
						formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
						name: `test.${kind}`,
						version: "1.0.0",
						kind,
						payload: { fn: () => 1 },
					}),
				).toThrow();
				expect(() =>
					parseDeclarativePlugin({
						format: DECLARATIVE_PLUGIN_FORMAT,
						formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
						name: `test.${kind}`,
						version: "1.0.0",
						kind,
						payload: new CustomPayload(),
					}),
				).toThrow();
			}
		});

		it("stage-panel 声明式插件拒绝 HTML 标签、script、iframe 与事件处理器", () => {
			for (const badTitle of [
				"<script>alert(1)</script>",
				"<iframe src='x'></iframe>",
				"javascript:alert(1)",
				"<img src=x onerror=alert(1)>",
			]) {
				expect(() =>
					parseDeclarativePlugin({
						format: DECLARATIVE_PLUGIN_FORMAT,
						formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
						name: "test.bad-panel",
						version: "1.0.0",
						kind: "stage-panel",
						payload: {
							panelId: "bad",
							title: badTitle,
							placement: "dock",
							sections: [
								{
									id: "s1",
									title: "测试",
									widgets: [{ id: "w1", kind: "kv_grid", title: "字段" }],
								},
							],
						},
					}),
				).toThrow();
			}
		});

		it("任何 L1 声明式插件带 script 字段都直接拒绝", () => {
			expect(SANDBOX_UI_PLUGIN_KINDS).toEqual(["floor-renderer"]);
			for (const kind of DECLARATIVE_PLUGIN_KINDS) {
				expect(() =>
					parseDeclarativePlugin({
						format: DECLARATIVE_PLUGIN_FORMAT,
						formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
						name: `test.${kind}`,
						version: "1.0.0",
						kind,
						payload: { script: "process.exit(99)" },
					}),
				).toThrow(/script/);
			}
		});
	});

	describe("Tier 2：沙箱隔离、CSP 默认禁网与高权限能力默认关闭", () => {
		it("L2 楼层渲染器在宿主侧绝不执行 script，仅转义正文模板", () => {
			const plugin = parseDeclarativePlugin({
				format: DECLARATIVE_PLUGIN_FORMAT,
				formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
				name: "test.inert-script",
				version: "1.0.0",
				kind: "floor-renderer",
				payload: {
					name: "安全卡片",
					blockTypes: ["card"],
					permissions: [],
					template: "<section>{{content}}</section>",
					script:
						'throw new Error("must never execute on host"); process.exit(99);',
					style: ".card { color: red; }",
				},
			});
			if (plugin.kind !== "floor-renderer") {
				throw new Error("expected floor-renderer");
			}
			const renderer = createDeclarativeFloorRenderer(plugin);
			const rendered = renderer.render({
				nodeId: "n1",
				raw: '<script>alert("xss")</script>',
				blocks: [{ name: "card", raw: "ok" }],
				state: undefined,
			});
			expect(rendered).toEqual({
				html: "<section>&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;</section>",
				script:
					'throw new Error("must never execute on host"); process.exit(99);',
				style: ".card { color: red; }",
			});
		});

		it("高权限能力清单精确冻结且默认关闭，仅在显式授权后开放", () => {
			expect(HIGH_PRIVILEGE_SANDBOX_CAPABILITIES).toEqual([
				"sendMessage",
				"writeState",
				"mutateFloors",
				"writeLore",
				"backgroundGenerate",
			]);
			for (const cap of HIGH_PRIVILEGE_SANDBOX_CAPABILITIES) {
				expect(isHighPrivilegeSandboxCapability(cap)).toBe(true);
			}
			expect(isHighPrivilegeSandboxCapability("readState")).toBe(false);

			const defaultResolved = resolveSandboxBridgeCapabilities(
				SANDBOX_BRIDGE_CAPABILITIES,
			);
			expect(defaultResolved).not.toContain("sendMessage");
			expect(defaultResolved).not.toContain("writeState");
			expect(defaultResolved).not.toContain("mutateFloors");
			expect(defaultResolved).not.toContain("writeLore");
			expect(defaultResolved).not.toContain("backgroundGenerate");
			expect(defaultResolved).toContain("readState");
			expect(defaultResolved).toContain("openImage");
			expect(defaultResolved).toContain("fillInput");

			expect(
				assertSandboxBridgeCapabilityAllowed(
					"writeState",
					SANDBOX_BRIDGE_CAPABILITIES,
				),
			).toEqual({
				allowed: false,
				reason: expect.stringContaining("默认关闭"),
			});
			expect(
				assertSandboxBridgeCapabilityAllowed(
					"readState",
					SANDBOX_BRIDGE_CAPABILITIES,
				),
			).toEqual({ allowed: true });

			const withGrant = resolveSandboxBridgeCapabilities(
				SANDBOX_BRIDGE_CAPABILITIES,
				["writeState"],
			);
			expect(withGrant).toContain("writeState");
			expect(withGrant).not.toContain("mutateFloors");
			expect(
				assertSandboxBridgeCapabilityAllowed(
					"writeState",
					SANDBOX_BRIDGE_CAPABILITIES,
					["writeState"],
				),
			).toEqual({ allowed: true });
		});

		it("故事级高权限沙箱授权默认为空并支持显式开关", () => {
			const root = tempDir(".tmp-tier2-");
			const store = openStore(root);
			const story = store.createStory({ title: "沙箱授权" });

			expect(readStorySandboxGrantedCapabilities(store, story.id)).toEqual([]);
			expect(() =>
				setStorySandboxCapabilityGranted(store, story.id, "readState", true),
			).toThrow("只有高权限沙箱能力需要显式授权");

			expect(
				setStorySandboxCapabilityGranted(store, story.id, "writeState", true),
			).toEqual(["writeState"]);
			expect(readStorySandboxGrantedCapabilities(store, story.id)).toEqual([
				"writeState",
			]);
			expect(
				setStorySandboxCapabilityGranted(store, story.id, "writeState", false),
			).toEqual([]);
		});

		it("默认 CSP 全面禁止外部连接并排除 localhost 域名误报", () => {
			const csp = buildSandboxContentSecurityPolicy({});
			expect(csp).toContain("default-src 'none'");
			expect(csp).toContain("connect-src 'none'");
			expect(csp).not.toContain("allow-same-origin");

			expect(
				scanSandboxDomains(
					"http://localhost:3000/api https://example.com/script.js",
				),
			).toEqual(["example.com"]);
		});
	});
});
