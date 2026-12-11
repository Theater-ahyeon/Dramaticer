import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-st-backup-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

function buildSyntheticStBackupZip(): Uint8Array {
	const cardJson = JSON.stringify({
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name: "Lyra",
			description: "港务档案馆书记员。<script>console.log('hi')</script>",
			personality: "细心",
			scenario: "雨夜钟楼 https://example.org/theme.css",
			first_mes: "欢迎来到雾港。",
			mes_example: "",
			creator_notes: "测试归档角色卡",
			tags: ["悬疑", "雨夜"],
			extensions: {
				"xiaobaix-tasks": {
					tasks: [{ name: "每日刷新时钟" }],
				},
			},
		},
	});

	const chatHeader = JSON.stringify({
		user_name: "旅人",
		character_name: "Lyra",
		chat_metadata: {
			sheets: [
				{
					uid: "sheet_inventory",
					name: "行囊表",
					enable: true,
					cellHistory: [
						{ uid: "c_h1", data: { value: "物品" } },
						{ uid: "c_h2", data: { value: "数量" } },
						{ uid: "c_r1", data: { value: "铜钥匙" } },
						{ uid: "c_r2", data: { value: "2" } },
					],
				},
			],
			LWB_weather: "暴雨",
			qrf_plot: {
				title: "雾港主线",
				summary: "调查钟楼失踪的航海日志",
				beats: [{ title: "线索一", content: "在码头酒馆打听船长下落" }],
			},
		},
	});
	const msg0 = JSON.stringify({
		name: "旅人",
		is_user: true,
		mes: "我推开档案馆的木门。{{xbgetvar::LWB_weather}}",
		send_date: "2026-01-01T10:00:00.000Z",
	});
	const msg1 = JSON.stringify({
		name: "Lyra",
		is_user: false,
		mes: "雨声敲打着玻璃窗，她递过一把铜钥匙。",
		send_date: "2026-01-01T10:01:00.000Z",
		hash_sheets: {
			sheet_inventory: [
				["c_h1", "c_h2"],
				["c_r1", "c_r2"],
			],
		},
		extra: {
			reasoning: "需要先确认主角携带的线索，再自然引出铜钥匙。",
			LWB_mood: "警觉",
			"st-chatu8": {
				images: [
					{
						url: "https://example.org/lyra-rain.webp",
						caption: "雨夜递钥匙",
						kind: "image",
					},
				],
			},
		},
	});

	const worldbookJson = JSON.stringify({
		entries: {
			"0": {
				uid: 0,
				key: ["雾港"],
				comment: "雾港概况",
				content: "常年浓雾笼罩的旧港口。",
				order: 100,
				position: 0,
				disable: false,
			},
		},
	});

	const presetJson = JSON.stringify({
		temperature: 0.8,
		openai_max_context: 16384,
		openai_max_tokens: 1024,
		prompts: [
			{
				identifier: "main",
				name: "Main Prompt",
				role: "system",
				content: "请以纸墨文学笔法推进叙事。",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [{ identifier: "main", enabled: true }],
			},
		],
	});

	const personasJson = JSON.stringify({
		personas: { "traveler.png": "雾港调查员" },
		persona_descriptions: {
			"traveler.png": {
				description: "身着深灰风衣的旧日调查员。",
				position: 0,
				depth: 2,
				role: 0,
			},
		},
		default_persona: "traveler.png",
	});

	const qrJson = JSON.stringify({
		name: "调查快捷组",
		qrList: [
			{ label: "环顾四周", message: "仔细观察房间里的细节。" },
			{ label: "追问线索", message: "追问关于航海日志的去向。" },
		],
	});

	const regexJson = JSON.stringify([
		{
			id: "rx-safe",
			scriptName: "安全标点清理",
			findRegex: "/\\s{2,}/g",
			replaceString: " ",
			placement: [2],
			disabled: false,
			markdownOnly: true,
		},
		{
			id: "rx-redos",
			scriptName: "高危 ReDoS 规则",
			findRegex: "/(a+)+$/",
			replaceString: "",
			placement: [2],
			disabled: false,
			markdownOnly: true,
		},
	]);

	return zipSync({
		"default-user/characters/lyra.json": strToU8(cardJson),
		"default-user/chats/Lyra/session-1.jsonl": strToU8(
			`${chatHeader}\n${msg0}\n${msg1}\n`,
		),
		"default-user/worlds/harbor-lore.json": strToU8(worldbookJson),
		"default-user/OpenAI Settings/literary-preset.json": strToU8(presetJson),
		"default-user/personas.json": strToU8(personasJson),
		"default-user/QuickReplies/combat-qr.json": strToU8(qrJson),
		"default-user/regex/cleanups.json": strToU8(regexJson),
	});
}

describe("POST /api/import/sillytavern-archive Dry-Run 与 Tier B 静态抢救", () => {
	it("Dry-Run (?dryRun=1) 输出完整统计、风险摘要与 Tier B 预览，且零落库写入", async () => {
		const server = await startTestServer();
		const zipBytes = buildSyntheticStBackupZip();

		const res = await fetch(
			`${server.origin}/api/import/sillytavern-archive?dryRun=1`,
			{
				method: "POST",
				headers: { "Content-Type": "application/zip" },
				body: Buffer.from(zipBytes),
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			dryRun: boolean;
			importBatchId: string;
			imported: unknown;
			manifest: {
				counts: Record<string, number>;
				riskSummary: {
					highRiskScripts: string[];
					externalDomains: string[];
					xiaobaixTaskCards: string[];
					redosRegexScripts: string[];
				};
				tierBPreview: Record<string, number>;
				warnings: { code: string }[];
			};
		};

		expect(body.dryRun).toBe(true);
		expect(body.imported).toBeNull();
		expect(body.manifest.counts).toMatchObject({
			characterCards: 1,
			chats: 1,
			matchedChats: 1,
			unmatchedChats: 0,
			worldbooks: 1,
			presets: 1,
			personas: 1,
			quickReplies: 1,
			regexScripts: 2,
		});
		expect(body.manifest.riskSummary.highRiskScripts.length).toBe(1);
		expect(body.manifest.riskSummary.externalDomains).toContain("example.org");
		expect(body.manifest.riskSummary.xiaobaixTaskCards).toContain("Lyra");
		expect(body.manifest.riskSummary.redosRegexScripts.length).toBe(1);
		expect(body.manifest.tierBPreview).toEqual({
			acuChats: 1,
			reasoningFloors: 1,
			lwbChats: 1,
			qrfPlotChats: 1,
			chatu8Chats: 1,
		});

		// 验证零数据库写入
		expect(server.store.listCharacterProfiles()).toHaveLength(0);
		expect(server.store.listStories()).toHaveLength(0);
		expect(server.store.listLoreLibraries()).toHaveLength(0);
		expect(server.store.listWritingPresets()).toHaveLength(0);
		expect(server.store.listPersonas()).toHaveLength(0);
		expect(server.store.listTextTransforms()).toHaveLength(0);
	});

	it("正式导入写入 D7 中性资产表、关联 cardId、保留 reasoning 并完成 ACU/LWB/qrf_plot/st-chatu8 抢救", async () => {
		const server = await startTestServer();
		const zipBytes = buildSyntheticStBackupZip();

		const res = await fetch(`${server.origin}/api/import/sillytavern-archive`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: Buffer.from(zipBytes),
		});
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			dryRun: boolean;
			importBatchId: string;
			imported: {
				characterProfileIds: string[];
				storyIds: string[];
				loreLibraryIds: string[];
				writingPresetIds: string[];
				personaIds: string[];
				textTransformIds: string[];
				quickReplySetIds: string[];
				rescuedAcuStories: number;
				preservedReasoningFloors: number;
				rescuedOutlineStories: number;
				rescuedMediaRecords: number;
			};
		};

		expect(body.dryRun).toBe(false);
		expect(body.importBatchId.length).toBeGreaterThan(0);
		expect(body.imported.characterProfileIds).toHaveLength(1);
		expect(body.imported.storyIds).toHaveLength(1);
		expect(body.imported.loreLibraryIds).toHaveLength(1);
		expect(body.imported.writingPresetIds).toHaveLength(1);
		expect(body.imported.personaIds).toHaveLength(1);
		expect(body.imported.textTransformIds).toHaveLength(2);
		expect(body.imported.quickReplySetIds).toHaveLength(1);
		expect(body.imported.rescuedAcuStories).toBe(1);
		expect(body.imported.preservedReasoningFloors).toBe(1);
		expect(body.imported.rescuedOutlineStories).toBe(1);
		expect(body.imported.rescuedMediaRecords).toBe(1);

		const profileId = body.imported.characterProfileIds[0] ?? "";
		const storyId = body.imported.storyIds[0] ?? "";

		// 角色卡原件写入 media_blobs 且 story 通过 cardId 关联
		const profile = server.store.getCharacterProfile(profileId);
		expect(profile?.sourceBlobId).not.toBeNull();
		expect(server.store.getStoryCardId(storyId)).toBe(profileId);

		// 助手楼层 extra.reasoning 保留在 node_metadata 且不改写原文（I4）
		const head = server.store.getHead(storyId);
		if (head === null) throw new Error("expected head node");
		expect(head.raw).toBe("雨声敲打着玻璃窗，她递过一把铜钥匙。");
		const meta = server.store.getNodeMetadata(head.id);
		expect(meta?.native?.content).toEqual([
			{
				type: "thinking",
				thinking: "需要先确认主角携带的线索，再自然引出铜钥匙。",
			},
		]);

		// ACU 记忆表与 LWB_* 写入 mvu 初始台账
		const state = server.store.getStateSnapshot(head.id).state as {
			mvu?: {
				acu?: { 行囊表?: { 物品?: string; 数量?: string }[] };
				tierB?: { lwb?: { values?: Record<string, unknown> } };
			};
		};
		expect(state.mvu?.acu?.行囊表?.[0]).toEqual({ 物品: "铜钥匙", 数量: "2" });
		expect(state.mvu?.tierB?.lwb?.values?.LWB_weather).toBe("暴雨");
		expect(state.mvu?.tierB?.lwb?.values?.LWB_mood).toBe("警觉");

		// qrf_plot 抢救为蓝图基线
		const blueprint = server.store.readBlueprintEntries(head.id);
		expect(blueprint.some((e) => e.id === "qrf-premise")).toBe(true);

		// st-chatu8 抢救为媒体元数据
		const mediaMeta = server.store.getStoryValue(
			storyId,
			"compat.st.tier_b.media",
		) as { url?: string }[];
		expect(mediaMeta[0]?.url).toBe("https://example.org/lyra-rain.webp");

		// 高危 ReDoS 正则在导入时强制禁用
		const transforms = server.store.listTextTransforms();
		const redosTransform = transforms.find((t) => t.name === "高危 ReDoS 规则");
		expect(redosTransform?.disabled).toBe(true);

		// 快捷指令落入 app_kv["quick_reply_sets"]
		const qrSets = server.store.getAppValue("quick_reply_sets") as {
			name?: string;
		}[];
		expect(qrSets.some((q) => q.name === "调查快捷组")).toBe(true);
	});

	it("Zip-Slip 路径穿越归档被 400 拦截且零写入", async () => {
		const server = await startTestServer();
		const maliciousZip = zipSync({
			"../escape.json": strToU8('{"evil":true}'),
		});

		const res = await fetch(
			`${server.origin}/api/import/sillytavern-archive?dryRun=1`,
			{
				method: "POST",
				headers: { "Content-Type": "application/zip" },
				body: Buffer.from(maliciousZip),
			},
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as {
			error?: { code?: string; message?: string };
		};
		expect(body.error?.code).toBe("bad_request");
		expect(body.error?.message).toMatch(/Zip-Slip|非法/);
		expect(server.store.listCharacterProfiles()).toHaveLength(0);
	});
});
