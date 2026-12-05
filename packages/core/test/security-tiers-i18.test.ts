import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	CODE_PLUGIN_FORMAT,
	CODE_PLUGIN_FORMAT_VERSION,
	CODE_PLUGIN_MANIFEST_FILENAME,
	CodePluginManager,
	type CodePluginManifest,
	CodePluginRuntime,
	type CodePluginTraceEntry,
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
	DECLARATIVE_PLUGIN_KINDS,
	ExtensionRegistry,
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
	SANDBOX_BRIDGE_CAPABILITIES,
	StoryStore,
	assertSandboxBridgeCapabilityAllowed,
	buildSandboxContentSecurityPolicy,
	createDeclarativeFloorRenderer,
	isHighPrivilegeSandboxCapability,
	parseCodePluginManifest,
	parseDeclarativePlugin,
	readStorySandboxGrantedCapabilities,
	resolveSandboxBridgeCapabilities,
	scanSandboxDomains,
	setStorySandboxCapabilityGranted,
	startCodePluginRuntime,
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

function makeCodeManifest(
	permissions: unknown[],
	overrides: Record<string, unknown> = {},
): CodePluginManifest {
	return parseCodePluginManifest({
		format: CODE_PLUGIN_FORMAT,
		formatVersion: CODE_PLUGIN_FORMAT_VERSION,
		name: "test.security",
		version: "1.0.0",
		tier: "code",
		engine: ">=0.1.0 <0.2.0",
		entry: "plugin.mjs",
		permissions,
		...overrides,
	});
}

describe("三档安全模型（I18）", () => {
	describe("Tier 1：声明式包纯数据校验与零执行路径", () => {
		it("全部 9 种声明式插件拒绝函数与类实例等非 JSON 值", () => {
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

		it("声明式楼层渲染器在宿主侧绝不执行 script，仅转义正文模板", () => {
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
	});

	describe("Tier 2：沙箱隔离、CSP 默认禁网与高权限能力默认关闭", () => {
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

	describe("Tier 3：Worker 隔离与 I18 权限声明、拒绝及审计", () => {
		it("安装需先 prepare 暴露权限再 confirm，未确认禁止启动，且构造函数拒绝超声明授权", async () => {
			const root = tempDir(".tmp-tier3-mgr-");
			const store = openStore(root);
			const manager = new CodePluginManager({
				store,
				pluginsDir: join(root, "plugins"),
				stagingRoot: join(root, "staging"),
				engineVersion: "0.1.0",
			});

			await expect(manager.start("unconfirmed.plugin")).rejects.toThrow(
				"插件没有安装记录",
			);

			const manifestJson = JSON.stringify({
				format: CODE_PLUGIN_FORMAT,
				formatVersion: CODE_PLUGIN_FORMAT_VERSION,
				name: "test.manager.plugin",
				version: "1.0.0",
				tier: "code",
				engine: ">=0.1.0 <0.2.0",
				entry: "index.mjs",
				permissions: [{ kind: "network", hosts: ["example.com"] }],
			});
			const srcDir = join(root, "src-plugin");
			mkdirSync(srcDir, { recursive: true });
			writeFileSync(join(srcDir, CODE_PLUGIN_MANIFEST_FILENAME), manifestJson);
			writeFileSync(
				join(srcDir, "index.mjs"),
				"export default function () {}\n",
			);

			const zipPath = join(root, "plugin.zip");
			writeFileSync(
				zipPath,
				zipSync({
					[CODE_PLUGIN_MANIFEST_FILENAME]: new Uint8Array(
						Buffer.from(manifestJson),
					),
					"index.mjs": new Uint8Array(
						Buffer.from("export default function () {}\n"),
					),
				}),
			);

			const prep = await manager.prepare({ kind: "zip", spec: zipPath });
			expect(prep.plan.requiresConfirmation).toBe(true);
			expect(prep.plan.added.length).toBeGreaterThan(0);
			await expect(manager.start("test.manager.plugin")).rejects.toThrow(
				"插件没有安装记录",
			);
			await manager.confirm(prep);

			const manifest = makeCodeManifest([
				{ kind: "network", hosts: ["example.com"] },
			]);
			expect(
				() =>
					new CodePluginRuntime({
						pluginDir: root,
						manifest,
						grantedPermissions: [{ kind: "model", roles: ["settler"] }],
					}),
			).toThrow("已授予权限没有在清单里声明");
		});

		it("Worker 边界按 grantedPermissions 精确拒绝越权网络/模型/路径逃逸/账本写入与未知能力并写审计", async () => {
			const dir = tempDir(".tmp-tier3-worker-");
			mkdirSync(join(dir, "data"), { recursive: true });
			writeFileSync(join(dir, "data", "ok.txt"), "safe", "utf8");
			writeFileSync(
				join(dir, "plugin.mjs"),
				`
export default function activate(api) {
	api.slot("lore", async () => {
		const out = {};
		out.okNet = (await api.network("https://example.com/ok")).body;
		try {
			await api.model("settler", [{ role: "user", content: "hi" }]);
		} catch (e) {
			out.modelDenied = e.message;
		}
		try {
			await api.model("writer", [{ role: "user", content: "hi" }]);
		} catch (e) {
			out.roleDenied = e.message;
		}
		try {
			await api.readFile("../secret.txt");
		} catch (e) {
			out.pathRejected = e.message;
		}
		try {
			await api.writeLedger([{ path: ["foreign", "x"], op: "set", value: 1 }]);
		} catch (e) {
			out.ledgerDenied = e.message;
		}
		return { source: "test", messages: [{ role: "system", content: JSON.stringify(out) }] };
	});
}
`,
				"utf8",
			);

			const manifest = makeCodeManifest([
				{ kind: "network", hosts: ["example.com"] },
				{ kind: "model", roles: ["settler"] },
				{ kind: "files", access: "read", paths: ["data"] },
				{ kind: "ledger-write", namespaces: ["character"] },
			]);
			const auditEntries: CodePluginTraceEntry[] = [];
			const registry = new ExtensionRegistry();
			let modelCalled = 0;

			// 故意只授予 network 与 files，不授予 model（即使清单声明了 model）与 ledger-write
			const runtime = await startCodePluginRuntime({
				pluginDir: dir,
				manifest,
				registry,
				grantedPermissions: [
					{ kind: "network", hosts: ["example.com"] },
					{ kind: "files", access: "read", paths: ["data"] },
				],
				activationTimeoutMs: 30_000,
				invokeTimeoutMs: 30_000,
				fetch: async () => new Response("pong", { status: 200 }),
				model: async () => {
					modelCalled += 1;
					return { text: "unused" };
				},
				onTrace: (entry) => auditEntries.push(entry),
			});
			onTestFinished(() => runtime.dispose());

			expect(runtime.state).toBe("active");
			const provider = registry.slotProviders("lore")[0]?.provider;
			if (!provider) throw new Error("expected slot provider");
			const content = await provider.provide({
				slot: "lore",
				storyId: "s1",
				nodeId: null,
				switches: {},
				state: null,
			});
			const parsed = JSON.parse(content?.messages[0]?.content ?? "{}");
			expect(parsed.okNet).toBe("pong");
			expect(parsed.modelDenied).toBeTruthy();
			expect(parsed.roleDenied).toBeTruthy();
			expect(parsed.pathRejected).toBeTruthy();
			expect(parsed.ledgerDenied).toBeTruthy();
			expect(modelCalled).toBe(0);

			expect(
				auditEntries.some(
					(e) =>
						e.kind === "permission" &&
						e.outcome === "denied" &&
						e.action === "model" &&
						e.target === "settler",
				),
			).toBe(true);
			expect(
				auditEntries.some(
					(e) => e.kind === "permission" && e.outcome === "rejected",
				),
			).toBe(true);
			expect(
				auditEntries.some(
					(e) =>
						e.kind === "permission" &&
						e.outcome === "denied" &&
						e.action === "ledger-write" &&
						e.target?.includes("foreign"),
				),
			).toBe(true);
		});

		it("Worker 发送未注册的未知能力种类时立即终止并写入 protocol failed 审计", async () => {
			const dir = tempDir(".tmp-tier3-proto-");
			writeFileSync(
				join(dir, "plugin.mjs"),
				`
import { parentPort } from "node:worker_threads";
export default function activate() {
	setTimeout(() => {
		parentPort?.postMessage({ type: "capability", id: 99, kind: "shell", payload: { cmd: "id" } });
	}, 10);
}
`,
				"utf8",
			);
			const auditEntries: CodePluginTraceEntry[] = [];
			const runtime = await startCodePluginRuntime({
				pluginDir: dir,
				manifest: makeCodeManifest([]),
				grantedPermissions: [],
				activationTimeoutMs: 30_000,
				invokeTimeoutMs: 30_000,
				onTrace: (entry) => auditEntries.push(entry),
			});
			onTestFinished(() => runtime.dispose());

			const startedAt = Date.now();
			while (runtime.state !== "failed" && Date.now() - startedAt < 10_000) {
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			expect(runtime.state).toBe("failed");
			expect(
				auditEntries.some(
					(e) => e.kind === "protocol" && e.outcome === "failed",
				),
			).toBe(true);
		});
	});
});
