import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	GlobalPluginsView,
	ImportAuditReportView,
	PresetCompatReportView,
	StoryRenderView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-compat-subplugins-"));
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

describe("Ticket 06 HTTP 契约：全局插件开关、导入警告、预设兼容报告与 $native 投影", () => {
	it("GET/PUT /api/plugins/global 开关 compat.st-importer，控制导入接口 403/200", async () => {
		const { origin, store } = await startTestServer();

		const initialRes = await reqJson(origin, "GET", "/api/plugins/global");
		expect(initialRes.status).toBe(200);
		const initial = (await initialRes.json()) as GlobalPluginsView;
		expect(initial.switches["compat.st-importer"]).toBe(true);

		const offRes = await reqJson(origin, "PUT", "/api/plugins/global", {
			switches: { "compat.st-importer": false },
		});
		expect(offRes.status).toBe(200);
		const offView = (await offRes.json()) as GlobalPluginsView;
		expect(offView.switches["compat.st-importer"]).toBe(false);

		const blockedRes = await reqJson(origin, "POST", "/api/stories/from-card", {
			card: {
				format: "json",
				data: JSON.stringify({
					spec: "chara_card_v2",
					spec_version: "2.0",
					data: { name: "被拦截", description: "描述", first_mes: "开场" },
				}),
			},
		});
		expect(blockedRes.status).toBe(403);

		const onRes = await reqJson(origin, "PUT", "/api/plugins/global", {
			switches: { "compat.st-importer": true },
		});
		expect(onRes.status).toBe(200);

		const createdRes = await reqJson(origin, "POST", "/api/stories/from-card", {
			card: {
				format: "json",
				data: JSON.stringify({
					spec: "chara_card_v2",
					spec_version: "2.0",
					data: {
						name: "顾念",
						description: "机关师。",
						first_mes: "齿轮转了起来。",
						extensions: {
							xiaobaix_tasks: [{ id: "t1", name: "后台提醒任务" }],
							regex_scripts: [
								{
									id: "rx1",
									scriptName: "美化",
									findRegex: "/齿轮/g",
									replaceString: "<b>齿轮</b>",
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
			},
		});
		expect(createdRes.status).toBe(201);
		const created = (await createdRes.json()) as {
			readonly story: { readonly id: string };
		};
		const storyId = created.story.id;

		// import-audit 返回 xiaobaix-tasks 警告
		const auditRes = await reqJson(
			origin,
			"GET",
			`/api/stories/${storyId}/import-audit`,
		);
		expect(auditRes.status).toBe(200);
		const audit = (await auditRes.json()) as ImportAuditReportView;
		expect(
			audit.warnings?.some((w) => w.code === "xiaobaix-tasks-not-executed"),
		).toBe(true);

		// 导入预设 + 获取兼容报告
		const presetRes = await reqJson(
			origin,
			"POST",
			`/api/stories/${storyId}/writing/preset`,
			{
				name: "测试预设",
				preset: JSON.stringify({
					name: "测试预设",
					prompts: [
						{
							identifier: "p1",
							name: "防媚",
							role: "system",
							content: "防媚规则",
							enabled: true,
						},
					],
					extensions: { SPreset: { ChatSquash: { enabled: true } } },
				}),
			},
		);
		expect(presetRes.status).toBe(200);

		const reportRes = await reqJson(
			origin,
			"GET",
			`/api/stories/${storyId}/writing/preset/report`,
		);
		expect(reportRes.status).toBe(200);
		const reportBody = (await reportRes.json()) as PresetCompatReportView;
		expect(reportBody.report?.spresetDetected).toBe(true);
		expect(reportBody.report?.directives.chatSquash).toBe(true);

		// 开启 compat.st-card-sandbox 后渲染楼层，注入只读 $native 投影
		const toggleSandbox = await reqJson(
			origin,
			"PUT",
			`/api/stories/${storyId}/plugins`,
			{ switches: { "compat.st-card-sandbox": true } },
		);
		expect(toggleSandbox.status).toBe(200);
		const head = store.getHead(storyId);
		expect(head).not.toBeNull();
		if (head !== null) {
			store.appendStateDiffs([
				{
					storyId,
					nodeId: head.id,
					path: ["character", "顾念", "mood"],
					op: "set",
					value: "专注",
					source: "model",
				},
			]);
			const renderRes = await reqJson(
				origin,
				"POST",
				`/api/stories/${storyId}/render`,
				{ nodeIds: [head.id] },
			);
			expect(renderRes.status).toBe(200);
			const renderBody = (await renderRes.json()) as StoryRenderView;
			const floorScript =
				renderBody.floors[0]?.script ??
				(await (
					await fetch(
						`${origin}${renderBody.floors[0]?.externalAssets?.[0]?.url ?? ""}`,
					)
				).text());
			expect(floorScript).toContain('"mood":"专注"');
			expect(floorScript).toContain("getNativeVariables");
		}
		// 关闭全局开关 -> /card/diff (apply: false & apply: true) 也返回 403
		const offAgainRes = await reqJson(origin, "PUT", "/api/plugins/global", {
			switches: { "compat.st-importer": false },
		});
		expect(offAgainRes.status).toBe(200);
		const diffCardPayload = {
			format: "json",
			data: JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: { name: "顾念", description: "新版描述。", first_mes: "开场" },
			}),
		};
		const diffPreviewBlocked = await reqJson(
			origin,
			"POST",
			`/api/stories/${storyId}/card/diff`,
			{ card: diffCardPayload, apply: false },
		);
		expect(diffPreviewBlocked.status).toBe(403);
		const diffApplyBlocked = await reqJson(
			origin,
			"POST",
			`/api/stories/${storyId}/card/diff`,
			{ card: diffCardPayload, apply: true },
		);
		expect(diffApplyBlocked.status).toBe(403);
	});

	it("PUT /api/plugins/global 启用 native.visual-stage 后故事视觉舞台 3 接口全部 200（单故事显式关闭仍优先）", async () => {
		const { origin, store } = await startTestServer();
		const story = store.createStory({ title: "视觉舞台全局同步" });
		const f1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "雾港灯光亮起。",
		});

		const initialGlobal = (await (
			await reqJson(origin, "GET", "/api/plugins/global")
		).json()) as GlobalPluginsView;
		expect("native.visual-stage" in initialGlobal.switches).toBe(false);
		expect(
			(
				await reqJson(
					origin,
					"GET",
					`/api/stories/${encodeURIComponent(story.id)}/visual-profiles`,
				)
			).status,
		).toBe(409);

		const putRes = await reqJson(origin, "PUT", "/api/plugins/global", {
			switches: { "native.visual-stage": true },
		});
		expect(putRes.status).toBe(200);
		const putBody = (await putRes.json()) as GlobalPluginsView;
		expect(putBody.switches["native.visual-stage"]).toBe(true);

		const [profilesRes, imagesRes, expressionsRes] = await Promise.all([
			reqJson(
				origin,
				"GET",
				`/api/stories/${encodeURIComponent(story.id)}/visual-profiles`,
			),
			reqJson(origin, "GET", `/api/nodes/${encodeURIComponent(f1.id)}/images`),
			reqJson(
				origin,
				"GET",
				`/api/stories/${encodeURIComponent(story.id)}/visual-stage/expressions`,
			),
		]);
		expect(profilesRes.status).toBe(200);
		expect(imagesRes.status).toBe(200);
		expect(expressionsRes.status).toBe(200);

		const storyOffRes = await reqJson(
			origin,
			"PUT",
			`/api/stories/${encodeURIComponent(story.id)}/plugins`,
			{ switches: { "native.visual-stage": false } },
		);
		expect(storyOffRes.status).toBe(200);
		expect(
			(
				await reqJson(
					origin,
					"GET",
					`/api/stories/${encodeURIComponent(story.id)}/visual-profiles`,
				)
			).status,
		).toBe(409);
	});
});
