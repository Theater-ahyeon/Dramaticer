import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyHostExtensions } from "@dramaticer/core";
import type {
	StoryRegexTestResponse,
	StorySandboxView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-lore-regex-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(
	useEmptyExtensions = false,
): Promise<RunningServer> {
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
		...(useEmptyExtensions ? { extensions: emptyHostExtensions() } : {}),
	});
	onTestFinished(() => running.close());
	return running;
}

function post(origin: string, path: string, body: unknown): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("POST /api/stories/:id/regex/test", () => {
	it("0-LLM 逐条测试卡片正则并隔离坏规则，按 display / prompt / thinking 分流", async () => {
		const running = await startTestServer();
		const created = await post(running.origin, "/api/stories", {
			id: "regex-story",
			title: "正则测试",
		});
		expect(created.status).toBe(201);

		const card = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "苏晚",
				description: "钟楼记录员",
				first_mes: "钟声敲响。",
				extensions: {
					regex_scripts: [
						{
							id: "bad-1",
							scriptName: "损坏规则",
							findRegex: "/[unclosed/g",
							replaceString: "X",
							placement: [2],
							markdownOnly: true,
						},
						{
							id: "disp-1",
							scriptName: "高亮时间",
							findRegex: "/\\[时间:([^\\]]+)\\]/g",
							replaceString: "【$1】",
							placement: [2],
							markdownOnly: true,
						},
						{
							id: "prompt-1",
							scriptName: "发送剔除标签",
							findRegex: "/<meta>.*?<\\/meta>/g",
							replaceString: "",
							placement: [2],
							promptOnly: true,
						},
						{
							id: "think-1",
							scriptName: "思考脱敏",
							findRegex: "/内部草稿/g",
							replaceString: "思路",
							placement: [6],
						},
					],
				},
			},
		};
		const imported = await post(
			running.origin,
			"/api/stories/regex-story/import",
			{
				card: { format: "json", data: JSON.stringify(card) },
			},
		);
		expect(imported.status).toBe(200);

		// 纯正则角色卡（无沙箱渲染器且 compat.st-card-sandbox 关闭）也应上报 regexRuleCount 供设定页露出入口
		const sandboxRes = await fetch(
			`${running.origin}/api/stories/regex-story/sandbox`,
		);
		expect(sandboxRes.status).toBe(200);
		const sandbox = (await sandboxRes.json()) as StorySandboxView;
		expect(sandbox.sandboxEnabled).toBe(false);
		expect(sandbox.renderers).toEqual([]);
		expect(sandbox.detectedDomains).toEqual([]);
		expect(sandbox.regexRuleCount).toBe(4);

		const displayRes = await post(
			running.origin,
			"/api/stories/regex-story/regex/test",
			{
				scope: "display",
				text: "[时间:子夜]<meta>隐藏</meta>内部草稿",
			},
		);
		expect(displayRes.status).toBe(200);
		const display = (await displayRes.json()) as StoryRegexTestResponse;
		expect(display.storyId).toBe("regex-story");
		expect(display.scope).toBe("display");
		expect(display.errorRules).toBe(1);
		expect(display.matchedRules).toBe(1);
		expect(display.finalText).toBe("【子夜】<meta>隐藏</meta>内部草稿");
		expect(display.steps[0]?.error).toContain("编译失败");
		expect(display.steps[1]?.matched).toBe(true);
		expect(display.steps[1]?.outputPreview).toContain("【子夜】");

		const promptRes = await post(
			running.origin,
			"/api/stories/regex-story/regex/test",
			{
				scope: "prompt",
				text: "[时间:子夜]<meta>隐藏</meta>内部草稿",
			},
		);
		expect(promptRes.status).toBe(200);
		const prompt = (await promptRes.json()) as StoryRegexTestResponse;
		expect(prompt.matchedRules).toBe(1);
		expect(prompt.finalText).toBe("[时间:子夜]内部草稿");

		const thinkingRes = await post(
			running.origin,
			"/api/stories/regex-story/regex/test",
			{
				scope: "thinking",
				text: "内部草稿：准备行动",
			},
		);
		expect(thinkingRes.status).toBe(200);
		const thinking = (await thinkingRes.json()) as StoryRegexTestResponse;
		expect(thinking.matchedRules).toBe(1);
		expect(thinking.finalText).toBe("思路：准备行动");

		// 参数校验与 404
		const badScope = await post(
			running.origin,
			"/api/stories/regex-story/regex/test",
			{ scope: "unknown", text: "abc" },
		);
		expect(badScope.status).toBe(400);

		const badText = await post(
			running.origin,
			"/api/stories/regex-story/regex/test",
			{ text: 123 },
		);
		expect(badText.status).toBe(400);

		const notFound = await post(
			running.origin,
			"/api/stories/missing/regex/test",
			{ text: "abc" },
		);
		expect(notFound.status).toBe(404);
	});

	it("未挂载兼容扩展（emptyHostExtensions）时优雅返回空规则预览", async () => {
		const running = await startTestServer(true);
		const created = await post(running.origin, "/api/stories", {
			id: "plain-story",
			title: "纯原生故事",
		});
		expect(created.status).toBe(201);

		const res = await post(
			running.origin,
			"/api/stories/plain-story/regex/test",
			{ text: "保持原文不变" },
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as StoryRegexTestResponse;
		expect(body.totalRules).toBe(0);
		expect(body.finalText).toBe("保持原文不变");
		expect(body.steps).toEqual([]);

		const sandboxRes = await fetch(
			`${running.origin}/api/stories/plain-story/sandbox`,
		);
		expect(sandboxRes.status).toBe(200);
		const sandbox = (await sandboxRes.json()) as StorySandboxView;
		expect(sandbox.regexRuleCount).toBe(0);
	});
});
