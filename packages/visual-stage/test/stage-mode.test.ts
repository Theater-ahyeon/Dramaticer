import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	SCENE_MOTIVATIONS_KV_PREFIX,
	StoryPluginAssembler,
	assembleContext,
	compileChatTurn,
	createBackgroundJobRegistryFromPlugins,
	createDefaultContextTemplate,
	createHistorySlotProvider,
	createStaticSlotProvider,
	drainBackgroundJobs,
	emptyHostExtensions,
	exportStoryPack,
	importStoryPack,
	resolveBackgroundBudgetCategory,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	STAGE_BACKGROUND_JOB_KIND,
	VISUAL_STAGE_PLUGIN_ID,
	VISUAL_STAGE_TTS_KV_KEY,
	assertCharacterVisualProfile,
	buildStageModeStateView,
	createVisualStageBackgroundPlugins,
	createVisualStageStoryPackSectionCodec,
	emptyImagesConfig,
	enqueueStageBackgroundTask,
	visualStageStore,
	withVisualStageHostExtensions,
	writeStoryTtsSettings,
} from "../../media-runtime/src/index.js";
import { openTempStore } from "./temp-store.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("零主模型开销舞台模式（Stage Mode）与 v96 background_assets", () => {
	it("开启舞台模式与 TTS 后 compileChatTurn 产出的 CompiledTurnIR 字节完全一致（0 token 增量）", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-zero", title: "零开销测试" });
		const a1 = store.appendNode({
			storyId: "s-zero",
			parentId: null,
			role: "assistant",
			raw: "夜雨敲打着旧站台的玻璃窗。",
		});
		const u1 = store.appendNode({
			storyId: "s-zero",
			parentId: a1.id,
			role: "user",
			raw: "我走近站台，看看是谁在等车。",
		});
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const providers = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "站务员凛。" }],
				"character",
			),
			history: createHistorySlotProvider(store),
		};

		const extensions = withVisualStageHostExtensions(emptyHostExtensions());

		// 1. 插件关闭态编译 CompiledTurnIR
		const scopeOff = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s-zero",
			characterPrompt: "站务员凛。",
			extensions,
		});
		const assembledOff = await assembleContext({
			storyId: "s-zero",
			nodeId: u1.id,
			template,
			budgetTokens: 16_000,
			providers,
		});
		const irOff = compileChatTurn({
			store,
			storyId: "s-zero",
			userNodeId: u1.id,
			assembled: assembledOff,
			budgetTokens: 16_000,
			writesLedger: true,
			includeDirectorNotes: false,
			planPreparationText: null,
			deepChecklistText: null,
			deepWorkspaceGuideText: null,
			rerollReason: null,
			activePluginIds: new Set(scopeOff.activePluginIds),
		});
		await scopeOff.dispose();

		// 2. 开启 native.visual-stage（imageConfig.mode = off），写入舞台背景与 TTS 设置
		updateStoryPluginScope(store, "s-zero", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});
		visualStageStore(store.extensionDb).upsertBackgroundAsset("s-zero", {
			sceneKey: "station-rain",
			location: "旧站台",
			moodTag: "夜雨",
			promptSummary: "rainy old platform at night",
			mediaPath: "backgrounds/s-zero/bg-1.png",
			sourceNodeId: a1.id,
		});
		writeStoryTtsSettings(store, "s-zero", {
			enabled: true,
			mode: "browser",
			narrator: { voice: "Narrator-A", rate: 1, pitch: 1 },
			characters: [],
			endpoint: {
				baseUrl: "",
				model: "",
				apiKeyRef: "",
				responseFormat: "mp3",
				allowLocalhost: false,
			},
		});

		const scopeOn = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s-zero",
			characterPrompt: "站务员凛。",
			extensions,
		});
		const assembledOn = await assembleContext({
			storyId: "s-zero",
			nodeId: u1.id,
			template,
			budgetTokens: 16_000,
			providers,
		});
		const irOn = compileChatTurn({
			store,
			storyId: "s-zero",
			userNodeId: u1.id,
			assembled: assembledOn,
			budgetTokens: 16_000,
			writesLedger: true,
			includeDirectorNotes: false,
			planPreparationText: null,
			deepChecklistText: null,
			deepWorkspaceGuideText: null,
			rerollReason: null,
			activePluginIds: new Set(scopeOn.activePluginIds),
		});
		await scopeOn.dispose();

		expect(JSON.stringify(irOn.messages)).toBe(JSON.stringify(irOff.messages));
		expect(irOn.cache.coldPrefixHash).toBe(irOff.cache.coldPrefixHash);
		expect(irOn.cache.zoneTokens).toEqual(irOff.cache.zoneTokens);
	});

	it("舞台投影融合 scene_review、台账与视觉档案且严守认识论隔离，停用插件触发 retain", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-stage", title: "舞台投影" });
		const vsStore = visualStageStore(store.extensionDb);

		const a1 = store.appendNode({
			storyId: "s-stage",
			parentId: null,
			role: "assistant",
			raw: "旧栈道雾气缭绕，林晚按住腰间剑柄。",
		});
		const u1 = store.appendNode({
			storyId: "s-stage",
			parentId: a1.id,
			role: "user",
			raw: "我停步拱手。",
		});
		const a2 = store.appendNode({
			storyId: "s-stage",
			parentId: u1.id,
			role: "assistant",
			raw: "她微微颔首，眼神警惕。",
		});

		const lin = store.upsertEntity({
			storyId: "s-stage",
			kind: "character",
			name: "林晚",
			aliases: ["小晚"],
			source: "player",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-stage",
			roleInStory: "supporting",
			summary: "青衣女侠",
			publicProfile: "青衣持剑，言辞冷峻",
			deepProfile: "SECRET_DEEP_TRAIT",
			secrets: [
				{
					id: "sec-1",
					fact: "SECRET_IDENTITY",
					knownBy: [],
					mistakenBeliefs: {},
				},
			],
		});
		store.appendStateDiffs([
			{
				storyId: "s-stage",
				nodeId: a2.id,
				path: ["scene", "current", "place"],
				op: "set",
				value: "旧栈道",
				source: "scene_log",
			},
			{
				storyId: "s-stage",
				nodeId: a2.id,
				path: ["scene", "current", "weather"],
				op: "set",
				value: "细雨",
				source: "scene_log",
			},
			{
				storyId: "s-stage",
				nodeId: a2.id,
				path: ["scene", "current", "atmosphere"],
				op: "set",
				value: "肃杀",
				source: "scene_log",
			},
			{
				storyId: "s-stage",
				nodeId: a2.id,
				path: ["character", "林晚"],
				op: "set",
				value: { outfit: "湿透斗篷", mood: "冷峻", status: "警觉" },
				source: "scene_log",
			},
		]);
		store.saveSceneLog({
			nodeId: a2.id,
			storyId: "s-stage",
			present: ["小晚"],
			beat: "对峙",
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.saveSceneArchive({
			storyId: "s-stage",
			startNodeId: a1.id,
			endNodeId: a1.id,
			floorCount: 1,
			boundary: "scene-ends",
			summary: "旧栈道雨夜初遇",
			present: ["林晚"],
			profiles: [],
			informed: [],
			stateChanges: [],
			cluesOpened: [],
			cluesClosed: [],
		});
		store.setStoryValue("s-stage", `${SCENE_MOTIVATIONS_KV_PREFIX}${a1.id}`, [
			{
				who: "小晚",
				surfaceAttitude: "冷淡防备",
				trueDesire: "SECRET_DESIRE",
				hiding: "SECRET_HIDING",
			},
		]);
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-stage",
			source: "player",
			profiles: [
				assertCharacterVisualProfile({
					character: "林晚",
					base: ["黑长直"],
					defaultOutfit: "青衣",
					lockedFields: ["hair"],
				}),
			],
		});
		vsStore.upsertBackgroundAsset("s-stage", {
			location: "旧栈道",
			moodTag: "肃杀",
			promptSummary: "misty plank road",
			mediaPath: "backgrounds/s-stage/road.png",
			sourceNodeId: a2.id,
		});

		// 1. 插件关闭时返回 disabled 视图
		const disabledView = buildStageModeStateView(store, "s-stage");
		expect(disabledView.enabled).toBe(false);
		expect(disabledView.characters).toEqual([]);
		expect(disabledView.activeBackground).toBeNull();

		// 2. 开启插件后返回完整零 LLM 投影，且绝不泄露隐私字段
		updateStoryPluginScope(store, "s-stage", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});
		const view = buildStageModeStateView(store, "s-stage");
		expect(view.enabled).toBe(true);
		expect(view.location).toBe("旧栈道");
		expect(view.weather).toBe("细雨");
		expect(view.atmosphere).toBe("肃杀");
		expect(view.sceneSummary).toBe("旧栈道雨夜初遇");
		expect(view.activeBackground?.mediaUrl).toContain("/stage/background/");
		expect(view.characters).toHaveLength(1);
		expect(view.characters[0]).toMatchObject({
			name: "林晚",
			entityId: lin.id,
			outfit: "湿透斗篷",
			mood: "冷峻",
			status: "警觉",
			surfaceAttitude: "冷淡防备",
			lockedFields: ["hair"],
		});
		const serialized = JSON.stringify(view);
		expect(serialized).not.toContain("SECRET_DEEP_TRAIT");
		expect(serialized).not.toContain("SECRET_IDENTITY");
		expect(serialized).not.toContain("SECRET_DESIRE");
		expect(serialized).not.toContain("SECRET_HIDING");

		// 3. 关闭插件遵循 retain 策略：视图隐藏但 background_assets 数据保留
		updateStoryPluginScope(store, "s-stage", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: false },
		});
		expect(buildStageModeStateView(store, "s-stage").enabled).toBe(false);
		expect(vsStore.listBackgroundAssets("s-stage")).toHaveLength(1);
	});

	it(".dramaticer.zip 导出导入保留 background_assets 与图片字节并清洗 TTS 危险配置", () => {
		const mediaDir = makeTempDir(".tmp-pack-media-");
		const { store } = openTempStore();
		store.createStory({ id: "s-pack", title: "舞台包往返" });
		const a1 = store.appendNode({
			storyId: "s-pack",
			parentId: null,
			role: "assistant",
			raw: "驿站灯光昏黄。",
		});
		updateStoryPluginScope(store, "s-pack", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});

		const relPath = "backgrounds/s-pack/inn.png";
		const diskFile = join(mediaDir, relPath);
		mkdirSync(join(mediaDir, "backgrounds", "s-pack"), { recursive: true });
		const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
		writeFileSync(diskFile, pngBytes);

		const vsStore = visualStageStore(store.extensionDb);
		vsStore.upsertBackgroundAsset("s-pack", {
			sceneKey: "inn-night",
			location: "驿站",
			moodTag: "昏黄",
			promptSummary: "dim inn",
			mediaPath: relPath,
			sourceNodeId: a1.id,
		});
		store.setStoryValue("s-pack", VISUAL_STAGE_TTS_KV_KEY, {
			enabled: true,
			mode: "endpoint",
			narrator: { voice: "v1", rate: 1.1, pitch: 1, lang: "zh-CN" },
			characters: [],
			endpoint: {
				baseUrl: "http://127.0.0.1:9880/v1/audio/speech",
				model: "tts-1",
				apiKeyRef: "${LOCAL_TTS_KEY}",
				responseFormat: "wav",
				allowLocalhost: true,
			},
		});

		const codec = createVisualStageStoryPackSectionCodec();
		const exported = exportStoryPack(store, "s-pack", {
			sections: [codec],
			imagesMediaDir: mediaDir,
		});
		expect(
			exported.manifest.media.some((item) => item.kind === "background-asset"),
		).toBe(true);

		const importedMediaDir = makeTempDir(".tmp-pack-import-");
		const outcome = importStoryPack(store, exported.zipBytes, {
			sections: [codec],
			imagesMediaDir: importedMediaDir,
		});

		const importedAssets = vsStore.listBackgroundAssets(outcome.storyId);
		expect(importedAssets).toHaveLength(1);
		expect(importedAssets[0]?.sceneKey).toBe("inn-night");
		expect(importedAssets[0]?.sourceNodeId).not.toBe(a1.id);
		expect(importedAssets[0]?.sourceNodeId).not.toBeNull();
		const importedRel = importedAssets[0]?.mediaPath as string;
		expect(existsSync(join(importedMediaDir, importedRel))).toBe(true);
		expect(readFileSync(join(importedMediaDir, importedRel))).toEqual(pngBytes);

		// 导入后 TTS 强制关闭且清空 allowLocalhost 与 apiKeyRef
		const importedTts = store.getStoryValue(
			outcome.storyId,
			VISUAL_STAGE_TTS_KV_KEY,
		) as {
			readonly enabled: boolean;
			readonly endpoint: {
				readonly allowLocalhost: boolean;
				readonly apiKeyRef: string;
			};
		};
		expect(importedTts.enabled).toBe(false);
		expect(importedTts.endpoint.allowLocalhost).toBe(false);
		expect(importedTts.endpoint.apiKeyRef).toBe("");
	});

	it("舞台背景异步生成任务属于 I11 exempt_illustration 且零文本 LLM 调用", async () => {
		const mediaDir = makeTempDir(".tmp-bg-job-");
		const { store } = openTempStore();
		store.createStory({ id: "s-job", title: "异步背景" });
		const a1 = store.appendNode({
			storyId: "s-job",
			parentId: null,
			role: "assistant",
			raw: "长亭外古道边。",
		});
		updateStoryPluginScope(store, "s-job", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});

		const vsStore = visualStageStore(store.extensionDb);
		const wf = vsStore.saveImageWorkflow({
			name: "scenery-wf",
			provider: "mock-img",
			payload: {
				"3": {
					class_type: "KSampler",
					inputs: {
						seed: 1,
						positive: ["6", 0],
						negative: ["7", 0],
						latent_image: ["5", 0],
					},
				},
				"5": {
					class_type: "EmptyLatentImage",
					inputs: { width: 512, height: 512 },
				},
				"6": { class_type: "CLIPTextEncode", inputs: { text: "p" } },
				"7": { class_type: "CLIPTextEncode", inputs: { text: "n" } },
			},
			slots: {
				positive: { nodeId: "6", input: "text" },
				negative: { nodeId: "7", input: "text" },
				seed: { nodeId: "3", input: "seed" },
				width: { nodeId: "5", input: "width" },
				height: { nodeId: "5", input: "height" },
			},
		});
		const asset = vsStore.upsertBackgroundAsset("s-job", {
			sceneKey: "pavilion",
			location: "长亭",
			moodTag: "黄昏",
			promptSummary: "ancient pavilion at sunset",
			sourceNodeId: a1.id,
		});

		const baseCfg = emptyImagesConfig();
		const config = {
			...baseCfg,
			providers: new Map([
				[
					"mock-img",
					{
						id: "mock-img",
						api: "comfyui" as const,
						baseUrl: "http://127.0.0.1:8188",
						apiKey: "",
						timeoutMs: 5000,
						pollIntervalMs: 100,
					},
				],
			]),
		};
		const generatedBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
		const plugins = createVisualStageBackgroundPlugins({
			imagesConfig: config,
			mediaDir,
			createImageClient: () => ({
				async generate() {
					return {
						promptId: "p-stage",
						fileName: "stage.png",
						mediaType: "image/png",
						bytes: generatedBytes,
					};
				},
			}),
		});
		const registry = createBackgroundJobRegistryFromPlugins(plugins);
		expect(resolveBackgroundBudgetCategory(STAGE_BACKGROUND_JOB_KIND)).toBe(
			"exempt_illustration",
		);

		enqueueStageBackgroundTask(store, "s-job", {
			assetId: asset.id,
			storyId: "s-job",
			sceneKey: asset.sceneKey,
			location: asset.location,
			moodTag: asset.moodTag,
			promptSummary: asset.promptSummary,
			workflowId: wf.id,
			seed: 42,
			requestedAt: new Date().toISOString(),
		});

		const report = await drainBackgroundJobs({
			store,
			storyId: "s-job",
			registry,
			sessionEnded: true,
			client: {
				async complete() {
					throw new Error("舞台背景生成不得调用文本 LLM");
				},
			},
		});
		expect(report.runs).toHaveLength(1);
		expect(report.runs[0]?.status).toBe("done");

		const updated = vsStore.getBackgroundAsset(asset.id);
		expect(updated?.mediaPath).toBe(`backgrounds/s-job/${asset.id}.png`);
		expect(updated?.mediaUrl).toContain(`/stage/background/${asset.id}/file`);
		expect(
			existsSync(join(mediaDir, "backgrounds", "s-job", `${asset.id}.png`)),
		).toBe(true);
	});
});
