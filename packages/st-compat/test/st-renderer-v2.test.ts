import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	StoryPluginAssembler,
	StoryStore,
	readStoryPluginScopeState,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	ST_CARD_SANDBOX_PLUGIN_ID,
	ST_HELPER_RENDERER_ID,
	ST_RENDERER_PERMISSIONS,
	createStCardFloorRenderer,
	createStCardSandboxPluginFactory,
	createStCompatHostExtensions,
	importStCardUi,
	parseCharacterCardJson,
	readStCardUiConfig,
	readStVendorAssets,
} from "../src/index.js";

import { resolveLodashMinJs } from "../src/st-renderer/vendor.js";

function openStore(): StoryStore {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-st-v2-"));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

describe("Card-UI v2 兼容运行环境（Vendor / Shim / Cordis 子插件）", () => {
	it("内置本地 zero-dep vendor 垫片全部可离线读取且体积合理", () => {
		const assets = readStVendorAssets();
		expect(assets.jqueryJs.byteLength).toBeGreaterThan(1_000);
		expect(assets.lodashJs.byteLength).toBeGreaterThan(10_000);
		expect(assets.toastrJs.byteLength).toBeGreaterThan(500);
		expect(assets.toastrCss.byteLength).toBeGreaterThan(200);
		expect(assets.jqueryJs.toString("utf8")).toContain("jQuery");
		expect(assets.toastrJs.toString("utf8")).toContain("toastr");
	});

	it("resolveLodashMinJs 在扁平 node_modules 与 ESM 解析器回退下均可定位", () => {
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-vendor-flat-"));
		onTestFinished(() => {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		});
		const flatPkgRoot = join(dir, "node_modules", "@dramaticer", "st-compat");
		const flatLodash = join(dir, "node_modules", "lodash", "lodash.min.js");
		mkdirSync(flatPkgRoot, { recursive: true });
		mkdirSync(join(dir, "node_modules", "lodash"), { recursive: true });
		writeFileSync(flatLodash, "/* flat lodash */", "utf8");
		expect(resolveLodashMinJs(flatPkgRoot)).toBe(flatLodash);

		const isolatedRoot = join(dir, "isolated", "pkg");
		mkdirSync(isolatedRoot, { recursive: true });
		expect(
			resolveLodashMinJs(isolatedRoot, () => pathToFileURL(flatLodash).href),
		).toBe(flatLodash);
	});

	it("compat.st-card-sandbox 作为第 5 个独立正交 Cordis 子插件，可与全部原生插件自由混搭", async () => {
		const store = openStore();
		store.createStory({ id: "s1", title: "混搭测试" });
		const ext = createStCompatHostExtensions();
		expect(ext.storyPlugins?.map((f) => f.pluginId)).toContain(
			ST_CARD_SANDBOX_PLUGIN_ID,
		);
		expect(createStCardSandboxPluginFactory().pluginId).toBe(
			ST_CARD_SANDBOX_PLUGIN_ID,
		);

		updateStoryPluginScope(store, "s1", {
			profileId: DEFAULT_STORY_PLUGIN_PROFILE_ID,
			switches: {
				"native.world-codex": true,
				[ST_CARD_SANDBOX_PLUGIN_ID]: true,
			},
		});
		const scopeState = readStoryPluginScopeState(store, "s1");
		expect(scopeState.resolved.ok).toBe(true);
		if (!scopeState.resolved.ok) throw new Error("预期插件配置无冲突");
		expect(scopeState.resolved.enabledIds).toContain("native.world-codex");
		expect(scopeState.resolved.enabledIds).toContain(ST_CARD_SANDBOX_PLUGIN_ID);

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId: "s1",
			characterPrompt: null,
			extensions: ext,
		});
		expect(scope.isPluginEnabled(ST_CARD_SANDBOX_PLUGIN_ID)).toBe(true);
		expect(scope.isPluginEnabled("native.world-codex")).toBe(true);
		await scope.dispose();
	});

	it("ST_RENDERER_PERMISSIONS 完整覆盖 L0 13 项能力，Shim 提供 Mvu、只读 Context 与 SecurityError 拦截", async () => {
		expect(ST_RENDERER_PERMISSIONS).toHaveLength(13);
		expect(ST_RENDERER_PERMISSIONS).toEqual(
			expect.arrayContaining([
				"fillInput",
				"sendMessage",
				"openImage",
				"overlay",
				"events",
				"storage",
				"readState",
				"writeState",
				"readFloors",
				"mutateFloors",
				"readLore",
				"writeLore",
				"backgroundGenerate",
			]),
		);

		const store = openStore();
		store.createStory({ id: "s1", title: "Shim 测试" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "你好",
		});
		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v3",
				spec_version: "3.0",
				data: {
					name: "测试角色",
					first_mes: "你好",
					extensions: {
						tavern_helper: {
							scripts: [
								{
									id: "script-1",
									name: "状态与宿主脚本",
									enabled: true,
									type: "script",
									info: "",
									button: {},
									data: {},
									content: "console.log(window.Mvu);",
								},
							],
						},
					},
				},
			}),
		);
		importStCardUi(store, "s1", card);
		const config = readStCardUiConfig(store, "s1");
		const renderer = createStCardFloorRenderer(config);
		expect(renderer?.id).toBe(ST_HELPER_RENDERER_ID);
		const rendered = await renderer?.render({
			nodeId: "a1",
			raw: "你好",
			blocks: [],
			state: { mvu: { hp: 80 } },
		});
		const script = rendered?.script ?? "";
		expect(script).toContain("window.Mvu");
		expect(script).toContain("SillyTavern");
		expect(script).toContain("Object.freeze");
		expect(script).toContain("$native");
		expect(script).toContain("SecurityError");
		expect(script).toContain("createChatMessages");
		expect(script).toContain("getLorebookEntries");

		const ext = createStCompatHostExtensions();
		const stProvider = ext.floorRenderers?.providers.find(
			(p) => p.id === "st-card-ui",
		);
		const hostPayload = stProvider?.createHostPayload?.(store, "s1", {
			storyId: "s1",
			headNodeId: "a1",
			floorsWindow: [],
			loreEntries: [],
			state: {},
			nativeProjection: {},
		});
		expect(hostPayload?.permissions).toEqual(ST_RENDERER_PERMISSIONS);
		expect(hostPayload?.scripts.length).toBeGreaterThanOrEqual(1);
	});
});
