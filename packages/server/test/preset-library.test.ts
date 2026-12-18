import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	DeleteWritingPresetResponse,
	ImportChatResult,
	ImportStoryResult,
	PresetCompatReportView,
	StoryView,
	WritingPresetDetailDto,
	WritingPresetDto,
	WritingPresetListResponse,
	WritingView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-preset-lib-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

async function reqJson(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

function samplePresetJson(
	options: {
		readonly name?: string;
		readonly temperature?: number;
		readonly maxTokens?: number;
		readonly promptContent?: string;
	} = {},
): string {
	return JSON.stringify({
		name: options.name ?? "长篇细腻预设",
		temperature: options.temperature ?? 0.78,
		openai_max_tokens: options.maxTokens ?? 2400,
		prompts: [
			{
				identifier: "main",
				name: "写作准则",
				role: "system",
				content:
					options.promptContent ?? "保持冷峻克制的电影感描写，避免多余解释。",
				enabled: true,
			},
			{
				identifier: "disabled_note",
				name: "停用备注",
				role: "system",
				content: "这条默认不启用",
				enabled: false,
			},
			{
				identifier: "chatHistory",
				name: "历史占位",
				marker: true,
				content: "",
				enabled: true,
			},
		],
		prompt_order: [
			{
				character_id: 100001,
				order: [
					{ identifier: "main", enabled: true },
					{ identifier: "disabled_note", enabled: false },
					{ identifier: "chatHistory", enabled: true },
				],
			},
		],
		extensions: {
			regex_scripts: [
				{
					id: "preset-rx-1",
					scriptName: "清洗空白",
					findRegex: "/\\n{3,}/g",
					replaceString: "\n\n",
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: false,
					promptOnly: false,
					runOnEdit: false,
				},
			],
		},
	});
}

function sampleCardJson(name = "林疏") {
	return JSON.stringify({
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name,
			description: "雨夜值班的灯塔看守。",
			first_mes: "海雾漫过石阶，灯罩里的火苗轻晃了一下。",
		},
	});
}

const SAMPLE_CHAT_JSONL = [
	JSON.stringify({ user_name: "旅人", character_name: "林疏" }),
	JSON.stringify({
		name: "林疏",
		is_user: false,
		mes: "夜里风急，先进屋避雨吧。",
	}),
	JSON.stringify({
		name: "旅人",
		is_user: true,
		mes: "我收起伞走进门廊。",
	}),
].join("\n");

describe("全局预设库 API 与新建故事随卡/自动套用预设", () => {
	it("支持 /api/presets 完整 CRUD、摘要提取与单默认预设切换", async () => {
		const { origin } = await startTestServer();

		const emptyRes = await reqJson(origin, "GET", "/api/presets");
		expect(emptyRes.status).toBe(200);
		expect((await emptyRes.json()) as WritingPresetListResponse).toEqual({
			presets: [],
		});

		const create1 = await reqJson(origin, "POST", "/api/presets", {
			rawJson: samplePresetJson({ name: "海风文风" }),
		});
		expect(create1.status).toBe(201);
		const p1 = (await create1.json()) as WritingPresetDto;
		expect(p1.name).toBe("海风文风");
		expect(p1.isDefault).toBe(false);
		expect(p1.summary.promptCount).toBe(2);
		expect(p1.summary.enabledPromptCount).toBe(1);
		expect(p1.summary.regexCount).toBe(1);
		expect(p1.summary.temperature).toBe(0.78);
		expect(p1.summary.maxTokens).toBe(2400);
		expect(p1.summary.sizeBytes).toBeGreaterThan(100);

		const create2 = await reqJson(origin, "POST", "/api/presets", {
			name: "紧凑悬疑",
			rawJson: samplePresetJson({ temperature: 0.62, maxTokens: 1800 }),
			isDefault: true,
		});
		expect(create2.status).toBe(201);
		const p2 = (await create2.json()) as WritingPresetDto;
		expect(p2.isDefault).toBe(true);

		// GET /:id 返回含 rawJson 的详情
		const detailRes = await reqJson(origin, "GET", `/api/presets/${p2.id}`);
		expect(detailRes.status).toBe(200);
		const detail = (await detailRes.json()) as WritingPresetDetailDto;
		expect(detail.rawJson).toContain('"temperature":0.62');

		// PATCH 重命名
		const patchRes = await reqJson(origin, "PATCH", `/api/presets/${p1.id}`, {
			name: "海风长文",
		});
		expect(patchRes.status).toBe(200);
		expect(((await patchRes.json()) as WritingPresetDto).name).toBe("海风长文");

		// PUT 更新 rawJson（采样参数与条目启停），摘要同步刷新且未知字段完整落库
		const editedJson = JSON.stringify({
			...JSON.parse(
				samplePresetJson({
					name: "海风长文",
					temperature: 0.91,
					maxTokens: 3100,
				}),
			),
			custom_extra: { keep: 1 },
			prompts: [
				{
					identifier: "main",
					name: "写作准则",
					role: "system",
					content: "更新后的写作指令。",
					enabled: true,
				},
				{
					identifier: "disabled_note",
					name: "停用备注",
					role: "system",
					content: "这条现在启用",
					enabled: true,
				},
			],
			prompt_order: [
				{
					character_id: 100001,
					order: [
						{ identifier: "main", enabled: true },
						{ identifier: "disabled_note", enabled: true },
					],
				},
			],
		});
		const putRes = await reqJson(origin, "PUT", `/api/presets/${p1.id}`, {
			name: "海风长文 v2",
			rawJson: editedJson,
		});
		expect(putRes.status).toBe(200);
		const p1Updated = (await putRes.json()) as WritingPresetDto;
		expect(p1Updated.name).toBe("海风长文 v2");
		expect(p1Updated.summary.temperature).toBe(0.91);
		expect(p1Updated.summary.maxTokens).toBe(3100);
		expect(p1Updated.summary.enabledPromptCount).toBe(2);

		const p1DetailAfterPut = (await (
			await reqJson(origin, "GET", `/api/presets/${p1.id}`)
		).json()) as WritingPresetDetailDto;
		expect(p1DetailAfterPut.rawJson).toContain('"custom_extra"');
		expect(p1DetailAfterPut.rawJson).toContain("更新后的写作指令");

		// PUT 传入非法 rawJson 返回 400 且错误字段指向 rawJson
		const badPutRes = await reqJson(origin, "PUT", `/api/presets/${p1.id}`, {
			rawJson: "[1, 2, 3]",
		});
		expect(badPutRes.status).toBe(400);
		const badPutBody = (await badPutRes.json()) as {
			readonly error: { readonly details?: { readonly path?: string } };
		};
		expect(badPutBody.error.details?.path).toBe("rawJson");

		// POST /:id/default 切换默认项，原默认自动解除
		const setDefaultRes = await reqJson(
			origin,
			"POST",
			`/api/presets/${p1.id}/default`,
		);
		expect(setDefaultRes.status).toBe(200);
		expect(((await setDefaultRes.json()) as WritingPresetDto).isDefault).toBe(
			true,
		);

		const listAfter = (await (
			await reqJson(origin, "GET", "/api/presets")
		).json()) as WritingPresetListResponse;
		expect(listAfter.presets.map((p) => [p.id, p.isDefault])).toEqual([
			[p1.id, true],
			[p2.id, false],
		]);

		// 取消默认
		const unsetDefaultRes = await reqJson(
			origin,
			"POST",
			`/api/presets/${p1.id}/default`,
			{ isDefault: false },
		);
		expect(unsetDefaultRes.status).toBe(200);
		expect(((await unsetDefaultRes.json()) as WritingPresetDto).isDefault).toBe(
			false,
		);

		// 删除与 404
		const delRes = await reqJson(origin, "DELETE", `/api/presets/${p2.id}`);
		expect(delRes.status).toBe(200);
		expect((await delRes.json()) as DeleteWritingPresetResponse).toEqual({
			deleted: true,
		});
		expect(
			(await reqJson(origin, "DELETE", `/api/presets/${p2.id}`)).status,
		).toBe(404);

		// 非法 JSON 返回 400
		const badRes = await reqJson(origin, "POST", "/api/presets", {
			name: "损坏预设",
			rawJson: "{not-json",
		});
		expect(badRes.status).toBe(400);
	});

	it("from-card / createStory / from-chat 支持直传预设、预设库 ID、默认预设自动套用与显式跳过", async () => {
		const { origin, store } = await startTestServer();

		// 1. 先建一个默认全局预设
		const createdPreset = (await (
			await reqJson(origin, "POST", "/api/presets", {
				name: "全局默认文风",
				rawJson: samplePresetJson({
					name: "全局默认文风",
					temperature: 0.66,
					maxTokens: 1900,
					promptContent: "来自全局默认预设的写作指令。",
				}),
				isDefault: true,
			})
		).json()) as WritingPresetDto;

		// 2. from-card 不指定预设 -> 自动套用默认全局预设
		const autoCardRes = await reqJson(
			origin,
			"POST",
			"/api/stories/from-card",
			{
				card: { format: "json", data: sampleCardJson("自动套用卡") },
			},
		);
		expect(autoCardRes.status).toBe(201);
		const autoCard = (await autoCardRes.json()) as ImportStoryResult;
		expect(autoCard.settings.temperature).toBe(0.66);
		expect(autoCard.settings.maxTokens).toBe(1900);
		expect(autoCard.settings.presetLibraryId).toBe(createdPreset.id);
		const readSettings = async () =>
			(
				await reqJson(
					origin,
					"GET",
					`/api/stories/${autoCard.story.id}/settings`,
				)
			).json();
		expect(await readSettings()).toMatchObject({
			presetLibraryId: createdPreset.id,
		});
		const autoReport = (await (
			await reqJson(
				origin,
				"GET",
				`/api/stories/${autoCard.story.id}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(autoReport.report?.presetName).toBe("全局默认文风");

		// 3. from-card 显式 applyDefaultPreset: false -> 跳过默认预设
		const skipCardRes = await reqJson(
			origin,
			"POST",
			"/api/stories/from-card",
			{
				card: { format: "json", data: sampleCardJson("跳过预设卡") },
				applyDefaultPreset: false,
			},
		);
		expect(skipCardRes.status).toBe(201);
		const skipCard = (await skipCardRes.json()) as ImportStoryResult;
		const skipReport = (await (
			await reqJson(
				origin,
				"GET",
				`/api/stories/${skipCard.story.id}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(skipReport.report).toBeNull();

		// 4. from-card 直传 presetJson + presetName -> 覆盖默认预设
		const inlineCardRes = await reqJson(
			origin,
			"POST",
			"/api/stories/from-card",
			{
				card: { format: "json", data: sampleCardJson("随卡直传卡") },
				presetJson: samplePresetJson({
					name: "随卡直传预设",
					temperature: 0.91,
					maxTokens: 3200,
					promptContent: "随卡直传的专用写作条目。",
				}),
				presetName: "自定义随卡预设",
			},
		);
		expect(inlineCardRes.status).toBe(201);
		const inlineCard = (await inlineCardRes.json()) as ImportStoryResult;
		expect(inlineCard.settings.temperature).toBe(0.91);
		expect(inlineCard.settings.maxTokens).toBe(3200);
		expect(inlineCard.settings.presetLibraryId).toBeNull();
		const inlineWriting = (await (
			await reqJson(
				origin,
				"GET",
				`/api/stories/${inlineCard.story.id}/writing`,
			)
		).json()) as WritingView;
		expect(
			inlineWriting.entries.some((entry) =>
				entry.content.includes("随卡直传的专用写作条目"),
			),
		).toBe(true);

		// 5. createStory（空白开局）指定 presetLibraryId -> 应用独立副本，删除全局预设不影响故事
		const blankRes = await reqJson(origin, "POST", "/api/stories", {
			title: "带库预设空白故事",
			presetLibraryId: createdPreset.id,
		});
		expect(blankRes.status).toBe(201);
		const blankStory = (await blankRes.json()) as StoryView;
		expect(store.getStorySettings(blankStory.id).temperature).toBe(0.66);

		// 6. from-chat 指定 presetLibraryId
		const chatRes = await reqJson(origin, "POST", "/api/stories/from-chat", {
			title: "带预设聊天",
			content: SAMPLE_CHAT_JSONL,
			presetLibraryId: createdPreset.id,
		});
		expect(chatRes.status).toBe(201);
		const chatStory = (await chatRes.json()) as ImportChatResult;
		expect(store.getStorySettings(chatStory.story.id).temperature).toBe(0.66);

		// 删除全局预设后，已创建故事的独立副本完整保留
		await reqJson(origin, "DELETE", `/api/presets/${createdPreset.id}`);
		const blankWritingAfterDelete = (await (
			await reqJson(origin, "GET", `/api/stories/${blankStory.id}/writing`)
		).json()) as WritingView;
		expect(
			blankWritingAfterDelete.entries.some((entry) =>
				entry.content.includes("来自全局默认预设的写作指令"),
			),
		).toBe(true);

		// 7. 参数冲突与不存在 ID 校验
		expect(
			(
				await reqJson(origin, "POST", "/api/stories", {
					title: "冲突",
					presetJson: samplePresetJson(),
					presetLibraryId: "missing",
				})
			).status,
		).toBe(400);
		expect(
			(
				await reqJson(origin, "POST", "/api/stories", {
					title: "不存在",
					presetLibraryId: "non-existent-id",
				})
			).status,
		).toBe(404);

		// 8. 随卡传入合法 JSON 对象但预设结构非法 -> 事务原子回滚，零孤儿故事且错误字段保留 presetJson
		const storiesBeforeBad = store.listStories({ archived: "all" }).length;
		const badPresetCardRes = await reqJson(
			origin,
			"POST",
			"/api/stories/from-card",
			{
				card: { format: "json", data: sampleCardJson("不应落库的孤儿卡") },
				presetJson: JSON.stringify({ prompts: "bad" }),
			},
		);
		expect(badPresetCardRes.status).toBe(400);
		const badPresetBody = (await badPresetCardRes.json()) as {
			readonly error: {
				readonly code: string;
				readonly details?: { readonly path?: string };
			};
		};
		expect(badPresetBody.error.details?.path).toBe("presetJson");
		expect(store.listStories({ archived: "all" }).length).toBe(
			storiesBeforeBad,
		);
		await reqJson(origin, "PATCH", `/api/presets/${createdPreset.id}`, {
			rawJson: samplePresetJson({ maxTokens: 3300 }),
		});
		expect(await readSettings()).toMatchObject({
			presetName: "全局默认文风",
			presetLibraryId: null,
			maxTokens: 1900,
		});
		await reqJson(origin, "DELETE", `/api/presets/${createdPreset.id}`);
		expect(await readSettings()).toMatchObject({
			presetName: "全局默认文风",
			presetLibraryId: null,
			maxTokens: 1900,
		});
	});
});
