import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	CORE_LIVE_ASSET_TABLES,
	checkLiveWiring,
} from "../../../scripts/check-live-wiring.mjs";

const repoRoot = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"..",
);
const scriptPath = join(repoRoot, "scripts", "check-live-wiring.mjs");
const tmpDirs: string[] = [];

function createTempRoot(prefix = ".tmp-live-wiring-"): string {
	const dir = mkdtempSync(join(repoRoot, prefix));
	tmpDirs.push(dir);
	return dir;
}

function putFile(root: string, rel: string, content: string): void {
	const full = join(root, ...rel.split("/"));
	mkdirSync(dirname(full), { recursive: true });
	writeFileSync(full, content, "utf8");
}

function createMinimalHealthyFixture(): string {
	const root = createTempRoot();
	const tableSql = CORE_LIVE_ASSET_TABLES.filter(
		(item) => item.kind === "table",
	)
		.map(
			(item) =>
				`CREATE TABLE IF NOT EXISTS ${item.name} (id TEXT PRIMARY KEY);`,
		)
		.join("\n");
	putFile(
		root,
		"packages/core/src/store/migrations-baseline.ts",
		`export const SQL = \`\n${tableSql}\n\`;\n`,
	);
	putFile(
		root,
		"packages/server/src/mcp/types.ts",
		`export const MCP_SERVERS_KV_KEY = "mcp_servers";\n`,
	);
	putFile(
		root,
		"packages/core/src/chat/runtime-consumers.ts",
		[
			"export function wireChat(store: any) {",
			"  store.listTextTransforms();",
			"  store.listLoreLibraries();",
			"  store.listLoreLibraryLinks('s1');",
			"  store.getContextTemplate('t1');",
			"  store.listCharacterProfiles();",
			"  store.listWorldAxioms('s1');",
			"  store.listStoryRules('s1');",
			"}",
		].join("\n"),
	);
	putFile(
		root,
		"packages/core/src/context/pack.ts",
		"export function wireContext(store: any) { return store.listLoreEntries('s1'); }\n",
	);
	putFile(
		root,
		"packages/server/src/mcp/registry.ts",
		`import { MCP_SERVERS_KV_KEY } from "./types.js";\nexport const readMcp = (s: any) => s.getAppValue(MCP_SERVERS_KV_KEY);\n`,
	);
	putFile(
		root,
		"packages/server/src/routes-runtime.ts",
		[
			"export function wireServer(store: any) {",
			"  store.listWritingPresets();",
			"  store.listPersonas();",
			"  store.listPluginInstallations();",
			"  return '/api/media/blobs/';",
			"}",
		].join("\n"),
	);
	putFile(
		root,
		"packages/media-runtime/src/runtime.ts",
		"export function wireVisual(store: any) { store.listImageWorkflows(); store.listBackgroundAssets(); }\n",
	);
	putFile(
		root,
		"packages/web/src/api/demo.ts",
		[
			"export function createDemoApi(http: any) {",
			"  return {",
			"    async saveDraft(body: unknown) {",
			'      return http.json("POST", "/api/draft", body);',
			"    },",
			"  };",
			"}",
		].join("\n"),
	);
	putFile(
		root,
		"packages/web/src/shell/DemoView.tsx",
		[
			"export function DemoView(api: any) {",
			"  const icon = '/icon.svg';",
			"  const dynamicMedia = '/api/media/blobs/demo';",
			"  return [icon, dynamicMedia, api.saveDraft({})];",
			"}",
		].join("\n"),
	);
	putFile(root, "packages/web/public/icon.svg", "<svg></svg>\n");
	putFile(
		root,
		"packages/web/index.html",
		'<link rel="icon" href="/icon.svg" />\n',
	);
	return root;
}

afterAll(() => {
	for (const dir of tmpDirs) {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		});
	}
});

describe("check-live-wiring.mjs（W1–W4 静态活线反安慰剂门禁）", () => {
	it("真实仓库全量通过（W1–W4 零违规，CLI 退出码 0）", () => {
		const res = checkLiveWiring(repoRoot);
		expect(res.failures, res.failures.join("\n")).toEqual([]);
		expect(res.ok).toBe(true);
		expect(res.stats.checkedTables).toBeGreaterThanOrEqual(14);
		expect(res.stats.checkedWriteApis).toBeGreaterThan(100);

		const stdout = execFileSync(process.execPath, [scriptPath], {
			cwd: repoRoot,
			encoding: "utf8",
		});
		expect(stdout).toContain("check-live-wiring: ok");
	});

	it("fail-closed：空目录缺少受检核心目录时所有四条门禁均判红", () => {
		const emptyRoot = createTempRoot();
		const res = checkLiveWiring(emptyRoot, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(res.ok).toBe(false);
		expect(res.failures.some((f) => f.includes("[W1]"))).toBe(true);
		expect(res.failures.some((f) => f.includes("[W2]"))).toBe(true);
		expect(res.failures.some((f) => f.includes("[W3]"))).toBe(true);
		expect(res.failures.some((f) => f.includes("[W4]"))).toBe(true);
	});

	it("W1 活表门禁：健康合成夹具通过；断掉 text_transforms / lore_libraries / mcp_servers 运行期消费立即判红", () => {
		const root = createMinimalHealthyFixture();
		const healthy = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(healthy.failures, healthy.failures.join("\n")).toEqual([]);
		expect(healthy.ok).toBe(true);

		// 变异 1：仅在 store/CRUD 留壳，移除 chat/ 中 text_transforms 与 lore_libraries 消费者
		putFile(
			root,
			"packages/core/src/store/repos/text-transforms.ts",
			"export const listTextTransforms = () => [];\n",
		);
		putFile(
			root,
			"packages/core/src/chat/runtime-consumers.ts",
			[
				"export function wireChat(store: any) {",
				"  store.listLoreLibraryLinks('s1');",
				"  store.getContextTemplate('t1');",
				"  store.listCharacterProfiles();",
				"  store.listWorldAxioms('s1');",
				"  store.listStoryRules('s1');",
				"}",
			].join("\n"),
		);
		// 变异 2：移除 mcp_servers 在 server/src/mcp/ 中的消费者
		putFile(
			root,
			"packages/server/src/mcp/registry.ts",
			"export const noop = () => null;\n",
		);

		const mutated = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(mutated.ok).toBe(false);
		expect(
			mutated.failures.some(
				(f) => f.includes("[W1]") && f.includes("text_transforms"),
			),
		).toBe(true);
		expect(
			mutated.failures.some(
				(f) => f.includes("[W1]") && f.includes("lore_libraries"),
			),
		).toBe(true);
		expect(
			mutated.failures.some(
				(f) => f.includes("[W1]") && f.includes("mcp_servers"),
			),
		).toBe(true);
	});

	it("W2 活 API 门禁：新增 0 消费写接口判红，接入前端消费或列入冻结基线则放行", () => {
		const root = createMinimalHealthyFixture();
		putFile(
			root,
			"packages/web/src/api/placebo.ts",
			[
				"export async function savePlaceboKnob(http: any, payload: unknown) {",
				'  return http.json("PUT", "/api/placebo", payload);',
				"}",
			].join("\n"),
		);

		const red = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(red.ok).toBe(false);
		expect(
			red.failures.some(
				(f) =>
					f.includes("[W2]") &&
					f.includes("packages/web/src/api/placebo.ts::savePlaceboKnob"),
			),
		).toBe(true);

		// 接入 UI 消费后立即转绿
		putFile(
			root,
			"packages/web/src/shell/PlaceboPanel.tsx",
			"import { savePlaceboKnob } from '../api/placebo';\nexport const run = (h: any) => savePlaceboKnob(h, {});\n",
		);
		const green = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(green.failures, green.failures.join("\n")).toEqual([]);
		expect(green.ok).toBe(true);
	});

	it("W3 静态资源防死链：引用不存在的 /audio/ 或 /images/ 判红，补齐 public 文件或后端动态路由转绿", () => {
		const root = createMinimalHealthyFixture();
		putFile(
			root,
			"packages/web/src/shell/DeadMedia.tsx",
			[
				'export const AUDIO_URL = "/audio/ghost-track.mp3";',
				'export const IMAGE_URL = "/images/missing-banner.png";',
			].join("\n"),
		);

		const red = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(red.ok).toBe(false);
		expect(
			red.failures.some(
				(f) => f.includes("[W3]") && f.includes("/audio/ghost-track.mp3"),
			),
		).toBe(true);
		expect(
			red.failures.some(
				(f) => f.includes("[W3]") && f.includes("/images/missing-banner.png"),
			),
		).toBe(true);

		// 补齐公开音频文件 + 后端动态图片路由后转绿
		putFile(root, "packages/web/public/audio/ghost-track.mp3", "ID3");
		putFile(
			root,
			"packages/server/src/routes-images.ts",
			'export const IMAGE_ROUTE_PREFIX = "/images/";\n',
		);
		const green = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(green.failures, green.failures.join("\n")).toEqual([]);
		expect(green.ok).toBe(true);
	});

	it("W4 空 catch {} 零新增：同步 try { localStorage... } catch {} 立即判红，显式记录后转绿", () => {
		const root = createMinimalHealthyFixture();
		putFile(
			root,
			"packages/web/src/lib/swallow.ts",
			[
				"export function saveFlag(v: string) {",
				"  try {",
				'    localStorage.setItem("flag", v);',
				"  } catch {",
				"    /* 吞错安慰剂 */",
				"  }",
				"}",
			].join("\n"),
		);

		const red = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(red.ok).toBe(false);
		expect(red.stats.localStorageEmptyCatchCount).toBe(1);
		expect(
			red.failures.some(
				(f) =>
					f.includes("[W4]") &&
					f.includes("packages/web/src/lib/swallow.ts") &&
					f.includes("(storage)"),
			),
		).toBe(true);

		// 显式处理错误后转绿
		putFile(
			root,
			"packages/web/src/lib/swallow.ts",
			[
				"export function saveFlag(v: string) {",
				"  try {",
				'    localStorage.setItem("flag", v);',
				"  } catch (err) {",
				"    console.warn('saveFlag failed', err);",
				"  }",
				"}",
			].join("\n"),
		);
		const green = checkLiveWiring(root, {
			unconsumedWriteApiBaseline: [],
			deadStaticAssetBaseline: [],
			emptyCatchBaseline: {},
		});
		expect(green.failures, green.failures.join("\n")).toEqual([]);
		expect(green.ok).toBe(true);
	});
});
