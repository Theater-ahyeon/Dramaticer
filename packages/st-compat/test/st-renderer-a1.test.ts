import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import {
	StoryStore,
	classifySandboxDomainHint,
	readStorySandboxDetectedDomainHints,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	createStCardContentCodec,
	createStCardFloorRenderer,
	importStCardUi,
	parseCharacterCardJson,
	readStCardUiConfig,
	readStVendorAssets,
	resolveVueGlobalProdJs,
	scanGzipEncodedDomains,
	stRendererSummaries,
} from "../src/index.js";

function openStore(): StoryStore {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-st-a1-"));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

function gzipBase64(text: string): string {
	return gzipSync(Buffer.from(text, "utf8")).toString("base64");
}

describe("A1：直出 HTML 渲染、离线 Vue 3 Vendor 与 Gzip 域名扫描", () => {
	it("直出 HTML 与围栏 HTML 在未命中美化正则时也不被转义，并剥离外层文档壳", async () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "直出 HTML 测试" });
		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "白露",
					first_mes: "开场。",
					extensions: {
						regex_scripts: [
							{
								id: "r1",
								scriptName: "仅匹配特定标记",
								findRegex: "/<never-matched>/g",
								replaceString: "<span>x</span>",
								trimStrings: [],
								placement: [2],
								disabled: false,
								markdownOnly: false,
								promptOnly: false,
								runOnEdit: false,
							},
						],
					},
				},
			}),
		);
		importStCardUi(store, "s1", card);
		const renderer = createStCardFloorRenderer(readStCardUiConfig(store, "s1"));
		expect(renderer).not.toBeNull();
		if (renderer === null) return;

		const directHtml =
			'<!DOCTYPE html><html><head><style>.hud{color:red}</style></head><body><div class="hud">生命 100</div></body></html>';
		expect(renderer.patterns?.some((re) => re.test(directHtml))).toBe(true);
		const renderedDirect = await renderer.render({
			nodeId: "n1",
			raw: directHtml,
			blocks: [],
			state: undefined,
		});
		expect(renderedDirect?.html).toContain('data-st-html="true"');
		expect(renderedDirect?.html).toContain('<div class="hud">生命 100</div>');
		expect(renderedDirect?.html).not.toContain("&lt;div");
		expect(renderedDirect?.html).not.toContain("<!DOCTYPE");
		expect(renderedDirect?.html).not.toContain("<html>");

		const fencedHtml =
			'序言\n```html\n<section class="panel">面板</section>\n```';
		const renderedFenced = await renderer.render({
			nodeId: "n2",
			raw: fencedHtml,
			blocks: [],
			state: undefined,
		});
		expect(renderedFenced?.html).toContain(
			'<section class="panel">面板</section>',
		);
		expect(renderedFenced?.html).not.toContain("&lt;section");

		const plainWithCustomTag = "<custom_status>力量：5</custom_status>";
		const renderedPlain = await renderer.render({
			nodeId: "n3",
			raw: plainWithCustomTag,
			blocks: [],
			state: undefined,
		});
		expect(renderedPlain?.html).toContain("&lt;custom_status&gt;");
	});

	it("离线内置 Vue 3 全局构建可读且包含 hasInjectionContext / createApp，并支持扁平与 ESM 回退解析", () => {
		const assets = readStVendorAssets();
		expect(assets.vueJs.byteLength).toBeGreaterThan(50_000);
		const vueSource = assets.vueJs.toString("utf8");
		expect(vueSource).toContain("hasInjectionContext");
		expect(vueSource).toContain("createApp");

		const dir = mkdtempSync(join(tmpdir(), "dramaticer-vue-vendor-"));
		onTestFinished(() => {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		});
		const flatPkgRoot = join(dir, "node_modules", "@dramaticer", "st-compat");
		const flatVue = join(
			dir,
			"node_modules",
			"vue",
			"dist",
			"vue.global.prod.js",
		);
		mkdirSync(flatPkgRoot, { recursive: true });
		mkdirSync(join(dir, "node_modules", "vue", "dist"), { recursive: true });
		writeFileSync(flatVue, "/* flat vue */", "utf8");
		expect(resolveVueGlobalProdJs(flatPkgRoot)).toBe(flatVue);

		const isolatedRoot = join(dir, "isolated", "pkg");
		mkdirSync(isolatedRoot, { recursive: true });
		expect(
			resolveVueGlobalProdJs(isolatedRoot, () => pathToFileURL(flatVue).href),
		).toBe(flatVue);
	});

	it("scanGzipEncodedDomains 支持自解压引号/裸载荷/嵌套载荷并过滤 SSRF", () => {
		const inner = gzipBase64(
			'const bg = "https://example.org/bg.webp"; const local = "http://127.0.0.1:9999/x";',
		);
		const outer = gzipBase64(
			`//cdn.example.invalid/vue.js\nconst img = "https://example.com/a.png";\nconst nested = atob("${inner}");`,
		);
		const source = `const raw = atob("${outer}");`;
		const domains = scanGzipEncodedDomains(source);
		expect(domains).toEqual([
			"cdn.example.invalid",
			"example.com",
			"example.org",
		]);
		expect(domains).not.toContain("127.0.0.1");
	});

	it("scanGzipEncodedDomains 具备 zip bomb 解压体积上限保护且不阻断后续正常载荷", () => {
		// 构造高压缩比载荷（256 KiB 零字节压缩后仅数百字节），在 8 KiB 上限下应被安全拦截跳过。
		const bombPayload = gzipBase64("A".repeat(256 * 1024));
		const safePayload = gzipBase64(
			'const url = "https://example.com/safe-asset.png";',
		);
		const combined = `const bad = atob("${bombPayload}"); const ok = atob("${safePayload}");`;
		const domains = scanGzipEncodedDomains(combined, {
			maxDecompressedBytes: 8 * 1024,
		});
		expect(domains).toEqual(["example.com"]);

		// 畸形 H4sI 字符串与超量载荷也不会抛错
		const malformed = `const broken = "H4sI${"A".repeat(80)}";`;
		expect(scanGzipEncodedDomains(malformed)).toEqual([]);
	});

	it("importStCardUi 与 cardCodec.importCardUi 会把藏在 gzip 脚本里的外部域名一并扫出", () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "压缩卡" });
		const compressed = gzipBase64(
			'import "//cdn.example.invalid/ui.js"; const img = "https://example.com/cover.jpg";',
		);
		const rawCard = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "压缩角色",
				first_mes: "你好",
				extensions: {
					tavern_helper: {
						scripts: [
							{
								id: "gz-1",
								name: "压缩前端",
								enabled: true,
								type: "script",
								info: "",
								button: {},
								data: {},
								content: `const bundle = atob("${compressed}");`,
							},
						],
					},
				},
			},
		});
		const codec = createStCardContentCodec();
		const parsed = codec.parseCard({
			format: "json",
			data: rawCard,
		});
		const result = codec.afterImport(store, "s1", parsed);
		expect(result.detectedDomains).toEqual([
			"cdn.example.invalid",
			"example.com",
		]);
	});

	it("仅开场白含直出 HTML（零正则零脚本）也保留配置并可渲染，且 gzip 内的 fetch 域名被归类为 api", async () => {
		expect(classifySandboxDomainHint("fonts.googleapis.com")).toBe("cdn");
		expect(classifySandboxDomainHint("ajax.googleapis.com")).toBe("cdn");
		expect(classifySandboxDomainHint("code.jquery.com")).toBe("cdn");

		const store = openStore();
		store.createStory({ id: "s-html", title: "纯 HTML 卡" });
		const hiddenFetch = gzipBase64(
			'fetch("https://example.org/rpc/save"); const css = "//fonts.googleapis.com/css2?family=Inter";',
		);
		const rawCard = JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "纯直出卡",
				first_mes: `<div class="banner"><img src="https://example.com/hero.png"></div><script>atob("${hiddenFetch}")</script>`,
			},
		});
		const codec = createStCardContentCodec();
		const parsed = codec.parseCard({ format: "json", data: rawCard });
		const outcome = codec.afterImport(store, "s-html", parsed);
		expect(outcome.detectedDomains).toEqual([
			"example.com",
			"example.org",
			"fonts.googleapis.com",
		]);
		const hints = readStorySandboxDetectedDomainHints(store, "s-html");
		expect(hints["fonts.googleapis.com"]).toBe("cdn");
		expect(hints["example.org"]).toBe("api");
		expect(hints["example.com"]).toBe("media");

		const config = readStCardUiConfig(store, "s-html");
		expect(config?.directHtmlEnabled).toBe(true);
		expect(stRendererSummaries(config)).toHaveLength(1);
		const renderer = createStCardFloorRenderer(config);
		expect(renderer).not.toBeNull();
		const rendered = await renderer?.render({
			nodeId: "n1",
			raw: '<div class="banner">欢迎</div>',
			blocks: [],
			state: undefined,
		});
		expect(rendered?.html).toContain('<div class="banner">欢迎</div>');
		expect(rendered?.html).not.toContain("&lt;div");
	});
});
