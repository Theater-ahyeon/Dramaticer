import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	StoryPluginAssembler,
	createBackgroundJobRegistryFromPlugins,
	emptyHostExtensions,
	exportStoryPack,
	importStoryPack,
	readStoryPluginScopeState,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	VISUAL_STAGE_PLUGIN_ID,
	assertCharacterVisualProfile,
	createVisualStageBackgroundPlugins,
	visualStageStore,
	withVisualStageHostExtensions,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("native.visual-stage 插件生命周期与 .dramaticer.zip 无损往返", () => {
	it("关闭插件采用 retain 策略保留视觉数据，重开后工具/钩子/后台任务恢复", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-toggle", title: "插件开关" });
		const vsStore = visualStageStore(store.extensionDb);

		const stateBefore = readStoryPluginScopeState(store, "s-toggle");
		expect(
			stateBefore.catalog.find((item) => item.id === VISUAL_STAGE_PLUGIN_ID),
		).toMatchObject({
			id: VISUAL_STAGE_PLUGIN_ID,
			uninstallPolicy: "retain",
		});

		const wf = vsStore.saveImageWorkflow({
			name: "默认",
			provider: "comfy",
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
					inputs: { width: 512, height: 768 },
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
		const extensions = withVisualStageHostExtensions(emptyHostExtensions(), {
			illustrateOverride: {
				mode: "auto",
				workflowId: wf.id,
				maxPerFloor: 1,
				minFloorsBetween: 0,
				providerConfigured: true,
			},
		});

		// 1. 开启插件：工具、turnCommitHook 与后台任务插件均可激活
		updateStoryPluginScope(store, "s-toggle", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});
		const onScope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s-toggle",
			characterPrompt: "站务员凛。",
			extensions,
		});
		expect(onScope.activePluginIds).toContain(VISUAL_STAGE_PLUGIN_ID);
		expect(onScope.toolsByPhase.fast?.map((tool) => tool.name)).toContain(
			"illustrate",
		);
		expect(onScope.turnCommitHooks).toHaveLength(1);
		await onScope.dispose();

		// 写入视觉档案与服装数据
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-toggle",
			source: "player",
			profiles: [
				assertCharacterVisualProfile({
					character: "凛",
					base: ["黑长直", "红瞳"],
					defaultOutfit: "深蓝校服",
					lockedFields: ["hair", "eyes"],
				}),
			],
		});

		// 2. 卸载（关闭）插件：工具与钩子停用，但 retain 保留视觉数据
		updateStoryPluginScope(store, "s-toggle", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: false },
		});
		const offScope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s-toggle",
			characterPrompt: "站务员凛。",
			extensions,
		});
		expect(offScope.activePluginIds).not.toContain(VISUAL_STAGE_PLUGIN_ID);
		expect(
			offScope.toolsByPhase.fast?.map((tool) => tool.name) ?? [],
		).not.toContain("illustrate");
		expect(offScope.turnCommitHooks).toHaveLength(0);
		await offScope.dispose();

		expect(vsStore.listCharacterVisualProfiles("s-toggle")).toHaveLength(1);

		// 3. 重新开启插件：原有视觉档案（含 lockedFields）与工具恢复
		updateStoryPluginScope(store, "s-toggle", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});
		const backScope = await new StoryPluginAssembler().assemble({
			store,
			storyId: "s-toggle",
			characterPrompt: "站务员凛。",
			extensions,
		});
		expect(backScope.activePluginIds).toContain(VISUAL_STAGE_PLUGIN_ID);
		expect(backScope.toolsByPhase.fast?.map((tool) => tool.name)).toContain(
			"illustrate",
		);
		expect(backScope.turnCommitHooks).toHaveLength(1);
		await backScope.dispose();
		expect(
			vsStore.getCharacterVisualProfile("s-toggle", "凛")?.profile.lockedFields,
		).toEqual(["hair", "eyes"]);

		const bgRegistry = createBackgroundJobRegistryFromPlugins(
			createVisualStageBackgroundPlugins(),
		);
		expect(bgRegistry.get("visual_profile")).toBeDefined();
		expect(bgRegistry.get("image_organize")).toBeDefined();
		expect(bgRegistry.get("illustrate")).toBeDefined();
	});

	it(".dramaticer.zip 导出与导入无损往返视觉档案（含 lockedFields）、服装、标签库、工作流与楼层插图，且独立保留 core story_media", async () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-vs-pack-src-");
		const dstMediaDir = makeTempDir(".tmp-vs-pack-dst-");

		const extensions = withVisualStageHostExtensions(emptyHostExtensions());
		sourceStore.createStory({ id: "s-pack", title: "视觉舞台打包测试" });
		const node = sourceStore.appendNode({
			id: "n-pack-1",
			storyId: "s-pack",
			parentId: null,
			role: "assistant",
			raw: "雨夜中的旧站台。",
		});
		sourceStore.setHead("s-pack", node.id);

		// 核心 story_media（即使 visual-stage 未挂载也归属 core）
		const coverBytes = Buffer.from("fake-cover-png-bytes");
		mkdirSync(join(srcMediaDir, "stories", "s-pack"), { recursive: true });
		writeFileSync(
			join(srcMediaDir, "stories", "s-pack", "cover.png"),
			coverBytes,
		);
		sourceStore.insertStoryMedia("s-pack", {
			slot: "cover",
			name: "cover",
			mediaType: "image/png",
			fileName: "stories/s-pack/cover.png",
			byteSize: coverBytes.length,
		});

		const srcVs = visualStageStore(sourceStore.extensionDb);
		const wf = srcVs.saveImageWorkflow({
			name: "打包模板",
			provider: "comfy",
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
					inputs: { width: 512, height: 768 },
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
		srcVs.saveCharacterVisualProfiles({
			storyId: "s-pack",
			source: "player",
			profiles: [
				assertCharacterVisualProfile({
					character: "凛",
					base: ["黑长直", "红瞳"],
					defaultOutfit: "深蓝校服",
					locked: false,
					lockedFields: ["hair", "eyes", "outfit"],
					seed: 2026,
				}),
			],
		});
		srcVs.replaceCharacterOutfits({
			storyId: "s-pack",
			source: "player",
			outfits: [
				{
					id: "o-1",
					character: "凛",
					name: "雨衣",
					upperVisible: ["透明雨衣"],
					isDefault: false,
				},
			],
		});
		srcVs.replaceTagLibraryEntries({
			storyId: "s-pack",
			source: "player",
			entries: [
				{
					id: "tag-1",
					category: "style",
					name: "暴雨",
					content: "heavy rain",
					keywords: ["暴雨"],
					enabled: true,
					priority: 10,
				},
			],
		});

		const imgBytes = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		const inserted = srcVs.insertNodeImage({
			storyId: "s-pack",
			nodeId: node.id,
			workflowId: wf.id,
			request: { scene: "雨夜站台", characters: ["凛"] },
			seed: 42,
		});
		mkdirSync(join(srcMediaDir, "s-pack"), { recursive: true });
		writeFileSync(join(srcMediaDir, "s-pack", `${inserted.id}.png`), imgBytes);
		srcVs.startNodeImage(inserted.id, { prompt: "p", negativePrompt: "n" });
		srcVs.finishNodeImage(inserted.id, {
			mediaType: "image/png",
			fileName: `s-pack/${inserted.id}.png`,
			width: 512,
			height: 768,
		});

		const exported = exportStoryPack(sourceStore, "s-pack", {
			imagesMediaDir: srcMediaDir,
			sections: extensions.storyPackSections,
		});
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
			sections: extensions.storyPackSections,
		});
		const restoredStoryId = imported.storyId;

		// core story_media 封面无损往返
		const restoredCover = targetStore.getStoryMedia(
			restoredStoryId,
			"cover",
			"cover",
		);
		expect(restoredCover).not.toBeNull();
		if (restoredCover === null) throw new Error("missing cover");
		expect(readFileSync(join(dstMediaDir, restoredCover.fileName))).toEqual(
			coverBytes,
		);

		// visual-stage 数据与楼层插图文件无损往返
		const dstVs = visualStageStore(targetStore.extensionDb);
		const restoredProfile = dstVs.getCharacterVisualProfile(
			restoredStoryId,
			"凛",
		);
		expect(restoredProfile?.profile.lockedFields).toEqual([
			"hair",
			"eyes",
			"outfit",
		]);
		expect(restoredProfile?.profile.seed).toBe(2026);
		expect(dstVs.listCharacterOutfits(restoredStoryId)).toHaveLength(1);
		expect(dstVs.listTagLibraryEntries(restoredStoryId)).toHaveLength(1);
		const restoredImages = dstVs.listStoryNodeImages(restoredStoryId);
		expect(restoredImages).toHaveLength(1);
		const restoredFile = restoredImages[0]?.fileName;
		expect(restoredFile).toBeTruthy();
		if (!restoredFile) throw new Error("missing file");
		expect(readFileSync(join(dstMediaDir, restoredFile))).toEqual(imgBytes);
	});

	it("跨库导入 .dramaticer.zip 遇到同名 workflow（不同 id）时重映射 workflow_id 而不触发外键失败", () => {
		const { store: sourceStore } = openTempStore();
		const { store: targetStore } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-vs-collision-src-");
		const dstMediaDir = makeTempDir(".tmp-vs-collision-dst-");
		const extensions = withVisualStageHostExtensions(emptyHostExtensions());

		const workflowPayload = {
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
				inputs: { width: 512, height: 768 },
			},
			"6": { class_type: "CLIPTextEncode", inputs: { text: "p" } },
			"7": { class_type: "CLIPTextEncode", inputs: { text: "n" } },
		};
		const workflowSlots = {
			positive: { nodeId: "6", input: "text" },
			negative: { nodeId: "7", input: "text" },
			seed: { nodeId: "3", input: "seed" },
			width: { nodeId: "5", input: "width" },
			height: { nodeId: "5", input: "height" },
		};

		const srcVs = visualStageStore(sourceStore.extensionDb);
		const dstVs = visualStageStore(targetStore.extensionDb);
		const srcWf = srcVs.saveImageWorkflow({
			name: "默认",
			provider: "comfy",
			payload: workflowPayload,
			slots: workflowSlots,
		});
		const dstWf = dstVs.saveImageWorkflow({
			name: "默认",
			provider: "comfy",
			payload: workflowPayload,
			slots: workflowSlots,
		});
		expect(srcWf.id).not.toBe(dstWf.id);

		sourceStore.createStory({ id: "s-col", title: "同名模板碰撞" });
		const node = sourceStore.appendNode({
			id: "n-col-1",
			storyId: "s-col",
			parentId: null,
			role: "assistant",
			raw: "海港灯塔。",
		});
		sourceStore.setHead("s-col", node.id);

		const imgBytes = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);
		const inserted = srcVs.insertNodeImage({
			storyId: "s-col",
			nodeId: node.id,
			workflowId: srcWf.id,
			request: { scene: "灯塔" },
			seed: 77,
		});
		mkdirSync(join(srcMediaDir, "s-col"), { recursive: true });
		writeFileSync(join(srcMediaDir, "s-col", `${inserted.id}.png`), imgBytes);
		srcVs.startNodeImage(inserted.id, { prompt: "p", negativePrompt: "n" });
		srcVs.finishNodeImage(inserted.id, {
			mediaType: "image/png",
			fileName: `s-col/${inserted.id}.png`,
			width: 512,
			height: 768,
		});

		const exported = exportStoryPack(sourceStore, "s-col", {
			imagesMediaDir: srcMediaDir,
			sections: extensions.storyPackSections,
		});
		const imported = importStoryPack(targetStore, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
			sections: extensions.storyPackSections,
		});

		const restoredImages = dstVs.listStoryNodeImages(imported.storyId);
		expect(restoredImages).toHaveLength(1);
		expect(restoredImages[0]?.workflowId).toBe(dstWf.id);
		expect(dstVs.listImageWorkflows().map((wf) => wf.id)).toEqual([dstWf.id]);
		const restoredFile = restoredImages[0]?.fileName;
		expect(restoredFile).toBeTruthy();
		if (!restoredFile) throw new Error("missing restored file");
		expect(readFileSync(join(dstMediaDir, restoredFile))).toEqual(imgBytes);
	});
});
