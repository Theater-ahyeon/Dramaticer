import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
	BackgroundJob,
	LlmClient,
	LlmResult,
	NewStateDiff,
	StoryStore,
} from "@dramaticer/core";
import {
	VISUAL_LOCKED_FIELDS,
	VISUAL_LOCKED_FIELD_LABELS,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	VISUAL_PROFILE_JOB_KIND,
	assertCharacterVisualProfile,
	classifyVisualTagField,
	collectLiveVisualContext,
	compileImagePrompt,
	createIllustrateHandler,
	createVisualProfileHandler,
	expandImageOrganizerResult,
	mergeVisualProfileRespectingLocks,
	parseImagesConfig,
	resolveEffectiveLockedFields,
	visualStageStore,
} from "../../media-runtime/src/index.js";
import { openTempStore } from "./temp-store.js";

function llmResult(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: {
			promptTokens: null,
			completionTokens: null,
			totalTokens: null,
			reasoningTokens: null,
			cachedTokens: null,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
}

function createFakeJob(storyId: string): BackgroundJob {
	const now = new Date().toISOString();
	return {
		id: 1,
		storyId,
		nodeId: null,
		kind: VISUAL_PROFILE_JOB_KIND,
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: now,
		startedAt: now,
		finishedAt: null,
	};
}

function collectDiffOps(
	storyId: string,
	nodeId: string,
	obj: Record<string, unknown>,
	prefix: readonly string[],
	out: NewStateDiff[],
): void {
	for (const [key, value] of Object.entries(obj)) {
		const path = [...prefix, key];
		if (typeof value === "object" && value !== null && !Array.isArray(value)) {
			collectDiffOps(
				storyId,
				nodeId,
				value as Record<string, unknown>,
				path,
				out,
			);
		} else {
			out.push({
				storyId,
				nodeId,
				path,
				op: "set",
				value,
				source: "player",
			});
		}
	}
}

function seedAssistantNode(
	store: StoryStore,
	storyId: string,
	raw: string,
	stateDiff?: Record<string, unknown>,
): string {
	const nodeId = randomUUID();
	const headId = store.getHead(storyId)?.id ?? null;
	store.appendNode({
		id: nodeId,
		storyId,
		parentId: headId,
		role: "assistant",
		raw,
	});
	store.setHead(storyId, nodeId);
	if (stateDiff !== undefined) {
		const ops: NewStateDiff[] = [];
		collectDiffOps(storyId, nodeId, stateDiff, [], ops);
		if (ops.length > 0) {
			store.ports.ledgerDiffs.appendStateDiffs(ops);
		}
	}
	return nodeId;
}

describe("视觉 DNA lockedFields、零漂移保护与实时状态绑定", () => {
	it("校验与历史数据兼容：缺失 lockedFields 读回 []；locked=true 等价锁定全部 7 个字段", () => {
		expect(VISUAL_LOCKED_FIELDS).toEqual([
			"hair",
			"eyes",
			"skin",
			"body",
			"outfit",
			"face",
			"seed",
		]);
		expect(Object.keys(VISUAL_LOCKED_FIELD_LABELS)).toEqual([
			...VISUAL_LOCKED_FIELDS,
		]);

		const legacy = assertCharacterVisualProfile({
			character: "凛",
			base: ["黑长直", "红瞳"],
			defaultOutfit: "深蓝校服",
		});
		expect(legacy.locked).toBe(false);
		expect(legacy.lockedFields).toEqual([]);
		expect(resolveEffectiveLockedFields(legacy)).toEqual([]);

		const fullyLocked = assertCharacterVisualProfile({
			...legacy,
			locked: true,
		});
		expect(resolveEffectiveLockedFields(fullyLocked)).toEqual([
			...VISUAL_LOCKED_FIELDS,
		]);

		const partialLocked = assertCharacterVisualProfile({
			...legacy,
			lockedFields: ["hair", "eyes", "hair"],
		});
		expect(partialLocked.lockedFields).toEqual(["hair", "eyes"]);
		expect(resolveEffectiveLockedFields(partialLocked)).toEqual([
			"hair",
			"eyes",
		]);

		expect(() =>
			assertCharacterVisualProfile({
				...legacy,
				lockedFields: ["hair", "weapon"],
			}),
		).toThrow(/lockedFields\[1\]/);

		const { store } = openTempStore();
		store.createStory({ id: "s-legacy", title: "历史兼容" });
		store.extensionDb
			.prepare(
				`INSERT INTO character_visual_profiles
					(story_id, character, profile, source, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.run(
				"s-legacy",
				"凛",
				JSON.stringify({
					character: "凛",
					base: ["黑长直"],
					defaultOutfit: "深蓝校服",
					outfitPath: null,
					negative: [],
					seed: null,
					backends: {},
					locked: false,
					slots: legacy.slots,
				}),
				"model",
				"2026-01-01T00:00:00Z",
				"2026-01-01T00:00:00Z",
			);
		const loaded = visualStageStore(
			store.extensionDb,
		).getCharacterVisualProfile("s-legacy", "凛");
		expect(loaded?.profile.lockedFields).toEqual([]);
	});

	it("classifyVisualTagField 与 mergeVisualProfileRespectingLocks 对锁定字段实现零漂移合并", () => {
		expect(classifyVisualTagField("银白长发")).toBe("hair");
		expect(classifyVisualTagField("茶发")).toBe("hair");
		expect(classifyVisualTagField("绿发")).toBe("hair");
		expect(classifyVisualTagField("amber eyes")).toBe("eyes");
		expect(classifyVisualTagField("灰瞳")).toBe("eyes");
		expect(classifyVisualTagField("黑瞳")).toBe("eyes");
		expect(classifyVisualTagField("褐瞳")).toBe("eyes");
		expect(classifyVisualTagField("冷白皮")).toBe("skin");
		expect(classifyVisualTagField("sharp jawline")).toBe("face");
		expect(classifyVisualTagField("facial scar")).toBe("face");
		expect(classifyVisualTagField("sharp nose")).toBe("face");
		expect(classifyVisualTagField("pointed ears")).toBe("face");
		expect(classifyVisualTagField("纤细身材")).toBe("body");
		expect(classifyVisualTagField("黑色风衣")).toBe("outfit");
		expect(classifyVisualTagField("torn sleeve")).toBe("outfit");
		expect(classifyVisualTagField("破损衣袖")).toBe("outfit");
		expect(classifyVisualTagField("手持长刀")).toBeNull();
		expect(classifyVisualTagField("silver watch")).toBeNull();
		expect(classifyVisualTagField("silver earring")).toBeNull();

		const existing = assertCharacterVisualProfile({
			character: "凛",
			base: ["黑长直", "红瞳", "白皙皮肤", "修长身材", "腰间挂玉佩"],
			defaultOutfit: "深蓝校服",
			outfitPath: ["character", "凛", "outfit"],
			seed: 4242,
			locked: false,
			lockedFields: ["hair", "eyes", "outfit", "seed"],
			slots: {
				upper: {
					front: {
						clothed: ["深蓝水手服", "红瞳"],
						bare: ["白皙锁骨"],
					},
				},
			},
		});
		const incoming = assertCharacterVisualProfile({
			character: "凛",
			base: ["金发双马尾", "绿瞳", "小麦色皮肤", "娇小身材", "银色怀表"],
			defaultOutfit: "红丝绒礼服",
			outfitPath: ["character", "凛", "dress"],
			seed: 9999,
			slots: {
				upper: {
					front: {
						clothed: ["红丝绒礼服", "绿瞳"],
						bare: ["小麦色皮肤"],
					},
				},
			},
		});

		const merged = mergeVisualProfileRespectingLocks(existing, incoming);
		expect(merged.base).toContain("黑长直");
		expect(merged.base).toContain("红瞳");
		expect(merged.base).not.toContain("金发双马尾");
		expect(merged.base).not.toContain("绿瞳");
		// 未锁定的皮肤/身材/一般特征允许更新
		expect(merged.base).toContain("小麦色皮肤");
		expect(merged.base).toContain("娇小身材");
		expect(merged.base).toContain("银色怀表");
		// 锁定的服装与 seed 保持原样
		expect(merged.defaultOutfit).toBe("深蓝校服");
		expect(merged.outfitPath).toEqual(["character", "凛", "outfit"]);
		expect(merged.seed).toBe(4242);
		expect(merged.lockedFields).toEqual(["hair", "eyes", "outfit", "seed"]);
		expect(merged.slots.upper.front.clothed).toEqual(["深蓝水手服", "红瞳"]);
		expect(merged.slots.upper.front.bare).toEqual(["小麦色皮肤"]);
	});

	it("后台提取与非玩家导入对 lockedFields 保持零漂移，同时仍可抽取新角色", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-extract", title: "提取锁字段" });
		store.updateStorySettings("s-extract", {
			cardName: "凛",
			characterPrompt: "凛和搭档阿岚并肩站在旧站台。",
		});
		const vsStore = visualStageStore(store.extensionDb);
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-extract",
			source: "player",
			profiles: [
				assertCharacterVisualProfile({
					character: "凛",
					base: ["黑长直", "红瞳", "左颊浅疤"],
					defaultOutfit: "深蓝校服",
					seed: 777,
					locked: false,
					lockedFields: ["hair", "eyes", "outfit", "seed"],
				}),
			],
		});

		const client: LlmClient = {
			async complete() {
				return llmResult(
					JSON.stringify({
						profiles: [
							{
								character: "凛",
								base: ["棕色卷发", "绿瞳", "右肩纹身"],
								defaultOutfit: "红色大衣",
								seed: 123,
							},
							{
								character: "阿岚",
								base: ["银色短发", "灰瞳"],
								defaultOutfit: "灰色风衣",
							},
						],
					}),
				);
			},
		};
		await createVisualProfileHandler()({
			store,
			client,
			job: createFakeJob("s-extract"),
		});

		const rin = vsStore.getCharacterVisualProfile("s-extract", "凛");
		expect(rin?.profile.base).toEqual(["黑长直", "红瞳", "右肩纹身"]);
		expect(rin?.profile.defaultOutfit).toBe("深蓝校服");
		expect(rin?.profile.seed).toBe(777);
		expect(rin?.profile.lockedFields).toEqual([
			"hair",
			"eyes",
			"outfit",
			"seed",
		]);
		const alan = vsStore.getCharacterVisualProfile("s-extract", "阿岚");
		expect(alan?.profile.base).toEqual(["银色短发", "灰瞳"]);

		// 非玩家来源的 saveCharacterVisualProfiles（如兼容导入）同样遵守 lockedFields
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-extract",
			source: "import",
			profiles: [
				assertCharacterVisualProfile({
					character: "凛",
					base: ["金色短发", "蓝瞳", "腰间铜铃"],
					defaultOutfit: "白色实验袍",
					seed: 888,
				}),
			],
		});
		const rinAfterImport = vsStore.getCharacterVisualProfile("s-extract", "凛");
		expect(rinAfterImport?.profile.base).toEqual([
			"黑长直",
			"红瞳",
			"腰间铜铃",
		]);
		expect(rinAfterImport?.profile.defaultOutfit).toBe("深蓝校服");
		expect(rinAfterImport?.profile.seed).toBe(777);
	});

	it("服装与战损/实时台账更新对锁定字段零漂移，未锁定字段实时融合，且绝不泄露 deepProfile/secrets", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-live", title: "实时融合与认识论隔离" });
		const vsStore = visualStageStore(store.extensionDb);

		const rinEntity = store.upsertEntity({
			storyId: "s-live",
			kind: "character",
			name: "凛",
			aliases: ["Lin"],
			source: "player",
		});
		store.upsertEntityProfile({
			entityId: rinEntity.id,
			storyId: "s-live",
			roleInStory: "protagonist",
			summary: "站台巡夜人",
			publicProfile: "神情冷静，右腕缠着渗血绷带",
			deepProfile: "INNER_SECRET_DO_NOT_DRAW_DRAGON_MARK",
			secrets: [
				{
					id: "sec-1",
					fact: "HIDDEN_SECRET_ROYAL_BLOODLINE_KEY",
					knownBy: [],
					mistakenBeliefs: {},
				},
			],
		});

		const rinProfile = assertCharacterVisualProfile({
			character: "凛",
			base: ["黑长直", "红瞳"],
			defaultOutfit: "深蓝校服",
			outfitPath: ["character", "凛", "outfit"],
			locked: false,
			lockedFields: ["hair", "eyes", "outfit"],
			slots: {
				upper: {
					front: {
						clothed: ["黑长直", "红瞳", "深蓝水手服"],
						bare: ["黑长直"],
					},
				},
			},
		});
		const alanProfile = assertCharacterVisualProfile({
			character: "阿岚",
			base: ["银色短发", "灰瞳"],
			defaultOutfit: "灰色风衣",
			outfitPath: ["character", "阿岚", "outfit"],
			locked: false,
			lockedFields: ["hair"],
		});
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-live",
			source: "player",
			profiles: [rinProfile, alanProfile],
		});
		vsStore.replaceCharacterOutfits({
			storyId: "s-live",
			outfits: [
				{
					id: "outfit-rin-1",
					character: "凛",
					name: "酒红晚礼服",
					upperVisible: ["酒红露肩礼服"],
					isDefault: false,
				},
				{
					id: "outfit-alan-1",
					character: "阿岚",
					name: "黑色作战服",
					upperVisible: ["黑色战术背心"],
					isDefault: false,
				},
			],
		});

		const nodeId = seedAssistantNode(store, "s-live", "雨幕里她拔刀迎战。", {
			character: {
				凛: {
					outfit: "酒红晚礼服",
					appearance: "金色大波浪长发",
					injuries: "肩头一道浅伤",
					mood: "神色凛冽",
					posture: "单膝半蹲",
				},
				阿岚: {
					outfit: "黑色作战服",
					appearance: "粉色双马尾",
					injuries: "左颊擦伤",
					status: "浑身湿透",
				},
			},
			scene: {
				current: {
					place: "废弃北站台",
					weather: "暴雨",
					atmosphere: "霓虹冷光",
				},
			},
		});

		const liveContext = collectLiveVisualContext(store, "s-live", nodeId);
		const serializedLive = JSON.stringify(liveContext);
		expect(serializedLive).not.toContain(
			"INNER_SECRET_DO_NOT_DRAW_DRAGON_MARK",
		);
		expect(serializedLive).not.toContain("HIDDEN_SECRET_ROYAL_BLOODLINE_KEY");
		expect(liveContext.scene).toEqual({
			place: "废弃北站台",
			atmosphere: "霓虹冷光",
			weather: "暴雨",
		});

		// 1. compileImagePrompt：凛的头发/服装被锁定（不出现金色大波浪/酒红晚礼服），战损与神情保留；
		// 阿岚的头发被锁定（不出现粉色双马尾），服装更新为黑色作战服，战损与环境实时融合。
		const compiled = compileImagePrompt({
			profiles: [rinProfile, alanProfile],
			state: liveContext.state,
			style: "tags",
			liveContext,
			request: {
				scene: "雨夜交锋",
				characters: ["凛", "阿岚"],
			},
		});
		expect(compiled.prompt).toContain("黑长直");
		expect(compiled.prompt).toContain("深蓝校服");
		expect(compiled.prompt).toContain("肩头一道浅伤");
		expect(compiled.prompt).toContain("单膝半蹲");
		expect(compiled.prompt).not.toContain("酒红晚礼服");
		expect(compiled.prompt).not.toContain("金色大波浪长发");

		expect(compiled.prompt).toContain("银色短发");
		expect(compiled.prompt).not.toContain("粉色双马尾");
		expect(compiled.prompt).toContain("黑色作战服");
		expect(compiled.prompt).toContain("左颊擦伤");
		expect(compiled.prompt).toContain("废弃北站台");
		expect(compiled.prompt).toContain("暴雨");
		expect(compiled.prompt).not.toContain(
			"INNER_SECRET_DO_NOT_DRAW_DRAGON_MARK",
		);
		expect(compiled.prompt).not.toContain("HIDDEN_SECRET_ROYAL_BLOODLINE_KEY");

		// 2. expandImageOrganizerResult：outfit 锁定时不套用台账切换的新服装与发型漂移
		const outfits = vsStore.listCharacterOutfits("s-live");
		const organized = expandImageOrganizerResult({
			profiles: [rinProfile, alanProfile],
			outfits,
			state: liveContext.state,
			liveContext,
			images: [
				{
					insertAfterParagraph: 0,
					title: "雨夜对峙",
					scene: "雨夜站台",
					composition: "medium shot",
					negativePrompt: "",
					characters: [
						{
							name: "凛",
							outfitName: null,
							angle: "front",
							body: "upper",
							exposure: "clothed",
							action: "持刀戒备",
							negative: "",
							center: null,
						},
						{
							name: "阿岚",
							outfitName: null,
							angle: "front",
							body: "upper",
							exposure: "clothed",
							action: "举伞侧望",
							negative: "",
							center: null,
						},
					],
				},
			],
		});
		const expandedRin = organized.expanded[0]?.characters.find(
			(item) => item.name === "凛",
		);
		const expandedAlan = organized.expanded[0]?.characters.find(
			(item) => item.name === "阿岚",
		);
		expect(expandedRin?.outfitId).toBeNull();
		expect(expandedRin?.prompt).toContain("深蓝水手服");
		expect(expandedRin?.prompt).not.toContain("酒红露肩礼服");
		expect(expandedRin?.prompt).not.toContain("金色大波浪长发");
		expect(expandedRin?.prompt).toContain("肩头一道浅伤");
		expect(expandedAlan?.outfitId).toBe("outfit-alan-1");
		expect(expandedAlan?.prompt).toContain("黑色战术背心");
		expect(expandedAlan?.prompt).not.toContain("粉色双马尾");
		expect(organized.expanded[0]?.prompt).not.toContain(
			"INNER_SECRET_DO_NOT_DRAW_DRAGON_MARK",
		);

		// 3. createIllustrateHandler (runOneImage) 在后台出图时使用实时状态且遵守 lockedFields 与认识论隔离
		const dir = mkdtempSync(join(import.meta.dirname, ".tmp-live-queue-"));
		onTestFinished(() => {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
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
		const inserted = vsStore.insertNodeImage({
			storyId: "s-live",
			nodeId,
			workflowId: wf.id,
			request: { scene: "雨夜交锋", characters: ["凛"] },
			seed: 101,
		});
		const seenPrompts: string[] = [];
		const imagesConfig = parseImagesConfig(
			`providers:
  comfy:
    api: comfyui
    baseUrl: http://127.0.0.1:8188
    apiKey: ""
`,
			{},
		);
		const png = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
			0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
			0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
		]);
		await createIllustrateHandler({
			config: imagesConfig,
			mediaDir: dir,
			createClient: () => ({
				async generate(input) {
					seenPrompts.push(input.prompt);
					return {
						promptId: "p-live",
						fileName: "live.png",
						mediaType: "image/png",
						bytes: png,
					};
				},
			}),
		})({
			store,
			client: {
				async complete() {
					throw new Error("unused");
				},
			},
			job: createFakeJob("s-live"),
		});
		expect(seenPrompts).toHaveLength(1);
		expect(seenPrompts[0]).toContain("黑长直");
		expect(seenPrompts[0]).toContain("深蓝校服");
		expect(seenPrompts[0]).toContain("肩头一道浅伤");
		expect(seenPrompts[0]).not.toContain("酒红晚礼服");
		expect(seenPrompts[0]).not.toContain(
			"INNER_SECRET_DO_NOT_DRAW_DRAGON_MARK",
		);
		expect(seenPrompts[0]).not.toContain("HIDDEN_SECRET_ROYAL_BLOODLINE_KEY");
		expect(vsStore.getNodeImage(inserted.id)?.status).toBe("done");
	});

	it("数组/对象形式的 injuries 与逗号/顿号分隔的实时状态按段过滤锁定字段且保留未锁定配件", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-split", title: "标签切分零漂移" });
		const vsStore = visualStageStore(store.extensionDb);

		const heroEntity = store.upsertEntity({
			storyId: "s-split",
			kind: "character",
			name: "Hero",
			aliases: [],
			source: "player",
		});
		store.upsertEntityProfile({
			entityId: heroEntity.id,
			storyId: "s-split",
			roleInStory: "protagonist",
			summary: "silver hair、silver amulet",
			publicProfile: "calm gaze, facial scar, holding lantern",
			deepProfile: "SECRET_NEVER_LEAK",
			secrets: [],
		});

		const baseHero = assertCharacterVisualProfile({
			character: "Hero",
			base: ["silver hair", "sharp jawline", "leather boots"],
			defaultOutfit: "navy coat",
			locked: false,
			lockedFields: ["hair", "outfit", "face"],
		});
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-split",
			source: "player",
			profiles: [baseHero],
		});

		// 非玩家导入含 facial scar 与 torn sleeve 时必须被 lockedFields 拦截
		vsStore.saveCharacterVisualProfiles({
			storyId: "s-split",
			source: "import",
			profiles: [
				assertCharacterVisualProfile({
					character: "Hero",
					base: ["blonde hair", "facial scar", "torn sleeve", "silver amulet"],
					defaultOutfit: "red cloak",
				}),
			],
		});
		const afterImport = vsStore.getCharacterVisualProfile("s-split", "Hero");
		expect(afterImport?.profile.base).toEqual([
			"silver hair",
			"sharp jawline",
			"leather boots",
			"silver amulet",
		]);
		expect(afterImport?.profile.base).not.toContain("facial scar");
		expect(afterImport?.profile.base).not.toContain("torn sleeve");

		// 台账数组 injuries、对象 injuries 与逗号分隔 appearance/status
		const nodeA = seedAssistantNode(store, "s-split", "风暴夜。", {
			character: {
				Hero: {
					appearance: ["golden hair, amber eyes, silver watch", "sharp nose"],
					injuries: ["facial scar", "torn sleeve", "bruised knuckles"],
					mood: "focused, sharp brow",
					posture: "leaning forward, loose coat",
					status: ["drenched、pale skin", "red lips"],
				},
			},
		});
		const ctxA = collectLiveVisualContext(store, "s-split", nodeA);
		const compiledA = compileImagePrompt({
			profiles: [afterImport?.profile ?? baseHero],
			state: ctxA.state,
			style: "tags",
			liveContext: ctxA,
			request: { scene: "stormy pier", characters: ["Hero"] },
		});
		expect(compiledA.prompt).toContain("amber eyes");
		expect(compiledA.prompt).toContain("silver watch");
		expect(compiledA.prompt).toContain("bruised knuckles");
		expect(compiledA.prompt).toContain("holding lantern");
		expect(compiledA.prompt).toContain("pale skin");
		expect(compiledA.prompt).toContain("focused");
		expect(compiledA.prompt).toContain("leaning forward");
		expect(compiledA.prompt).not.toContain("golden hair");
		expect(compiledA.prompt).not.toContain("sharp nose");
		expect(compiledA.prompt).not.toContain("facial scar");
		expect(compiledA.prompt).not.toContain("torn sleeve");
		expect(compiledA.prompt).not.toContain("sharp brow");
		expect(compiledA.prompt).not.toContain("loose coat");
		expect(compiledA.prompt).not.toContain("red lips");
		expect(compiledA.prompt).not.toContain("SECRET_NEVER_LEAK");

		// Record<string, unknown> 形式的 injuries 同样受 lockedFields 保护
		const nodeB = seedAssistantNode(store, "s-split", "战后包扎。", {
			character: {
				Hero: {
					injuries: {
						face: "facial scar",
						sleeve: "torn sleeve",
						arm: "bandaged left forearm",
					},
				},
			},
		});
		const ctxB = collectLiveVisualContext(store, "s-split", nodeB);
		const compiledB = compileImagePrompt({
			profiles: [afterImport?.profile ?? baseHero],
			state: ctxB.state,
			style: "tags",
			liveContext: ctxB,
			request: { scene: "infirmary", characters: ["Hero"] },
		});
		expect(compiledB.prompt).toContain("bandaged left forearm");
		expect(compiledB.prompt).not.toContain("facial scar");
		expect(compiledB.prompt).not.toContain("torn sleeve");
	});
});
