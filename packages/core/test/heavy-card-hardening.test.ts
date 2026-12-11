import path from "node:path";
import { describe, expect, it } from "vitest";
import { runScenePrefilter } from "../src/background/scene-prefilter.js";
import {
	StoryStore,
	applyChannelsUpdate,
	buildOpeningUserContent,
	buildSandboxContentSecurityPolicy,
	classifySandboxDomainHint,
	collectOpeningInput,
	expandSandboxCdnCompanionDomains,
	migrateLoreEntriesToNative,
	parseChannelsConfig,
} from "../src/index.js";
import { resolveGoogleThinkingLevelMap } from "../src/llm/endpoint-caps.js";

describe("重型模板卡开局预算与原生世界书迁移防护", () => {
	it("collectOpeningInput 对超大常驻世界书实施字符上限并过滤模板预处理脚本", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-mega", title: "超大卡" });
			store.updateStorySettings("s-mega", {
				cardName: "星穹学院",
				characterPrompt:
					"你扮演的角色：星穹学院\n\n场景：\n{{//secret-shell:abcdef123456}}九月开学季的校园日常。",
			});
			// 写入 40 条超大常驻普通设定 + 20 条 @@preprocessing 模板脚本
			store.insertLoreEntries([
				...Array.from({ length: 40 }, (_, i) => ({
					id: `lore-big-${i}`,
					storyId: "s-mega",
					source: `book:${i}`,
					name: `常驻设定-${i}`,
					content: `这是第 ${i} 条校园规则说明。${"详细背景内容。".repeat(220)}`,
					keywords: [],
					constant: true,
				})),
				...Array.from({ length: 20 }, (_, i) => ({
					id: `lore-script-${i}`,
					storyId: "s-mega",
					source: `book:script-${i}`,
					name: `[EJS]预处理-${i}`,
					content:
						"@@preprocessing\n<%_ if (getGlobal('flag')) { _%>执行内部脚本<%_ } _%>",
					keywords: [],
					constant: true,
				})),
			]);

			const input = collectOpeningInput(store, "s-mega");
			expect(input).not.toBeNull();
			if (input === null) return;
			expect(input.characterPrompt).not.toContain("secret-shell");
			expect(input.characterPrompt).toContain("九月开学季");
			expect(
				input.loreEntries.every((e) => !e.content.includes("@@preprocessing")),
			).toBe(true);

			const prompt = buildOpeningUserContent(input);
			expect(prompt.length).toBeLessThan(9_000);
			expect(prompt).not.toContain("@@preprocessing");
			expect(prompt).not.toContain("secret-shell");
		} finally {
			store.close();
		}
	});

	it("所有常驻世界书均为模板脚本且无描述正文时，collectOpeningInput 返回 null 避免无意义调用", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-script-only", title: "纯脚本卡" });
			store.updateStorySettings("s-script-only", {
				cardName: "脚本引导卡",
				characterPrompt:
					"你扮演的角色：脚本引导卡\n\n{{//meta:opaque-encoded-payload}}",
			});
			store.insertLoreEntries([
				{
					id: "s-only-1",
					storyId: "s-script-only",
					source: "book:0",
					name: "[EJS]初始化",
					content: "@@preprocessing\n<%_ const x = 1; _%>",
					keywords: [],
					constant: true,
				},
			]);

			expect(collectOpeningInput(store, "s-script-only")).toBeNull();
		} finally {
			store.close();
		}
	});

	it("migrateLoreEntriesToNative 跳过 @@preprocessing 与 <% %> 模板脚本条目，不污染公理与实体", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-mig", title: "迁移测试" });
			store.insertLoreEntries([
				{
					id: "e-script-1",
					storyId: "s-mig",
					source: "book:script1",
					name: "[EJS]剧情flag",
					content: "@@preprocessing\n<%_ const flag = true; _%>",
					keywords: [],
					constant: true,
				},
				{
					id: "e-script-2",
					storyId: "s-mig",
					source: "book:script2",
					name: "[EJS]动态NPC档案",
					content:
						"<%_ for (const npc of list) { _%>姓名：<%= npc.name %><%_ } _%>",
					keywords: ["NPC"],
					constant: false,
				},
				{
					id: "e-clean-1",
					storyId: "s-mig",
					source: "book:clean1",
					name: "校园校规",
					content: "松园宿舍晚上十一点门禁，严禁私拉电线。",
					keywords: ["校规"],
					constant: true,
				},
			]);

			const res = migrateLoreEntriesToNative(store, "s-mig");
			expect(res.skippedEntries).toBe(2);
			expect(res.axiomsStaged).toBe(1);
			expect(res.entitiesUpserted).toBe(0);
			const axioms = store.listWorldAxioms("s-mig");
			expect(axioms.map((a) => a.title)).toEqual(["校园校规"]);
			expect(store.listEntities("s-mig")).toEqual([]);
		} finally {
			store.close();
		}
	});

	it("runScenePrefilter 对第 1 楼卡片启动占位楼层以 0-LLM 短路跳过，不干扰正常长文开场", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-boot", title: "启动卡" });
			const stubNode = store.appendNode({
				storyId: "s-boot",
				parentId: null,
				role: "assistant",
				raw: "CARD_BOOT\n如果你看到这段文字说明脚本还没有启用，请先打开向导界面。",
			});
			const skipRes = runScenePrefilter({
				store,
				storyId: "s-boot",
				nodeId: stubNode.id,
				raw: stubNode.raw,
				sceneStarts: true,
				lastPlayerRaw: null,
				parts: {
					scene: true,
					present: true,
					facts: true,
					relations: true,
					will: true,
					clues: true,
					promises: true,
				},
			});
			expect(skipRes.shouldSkipLlm).toBe(true);

			const realNode = store.appendNode({
				storyId: "s-boot",
				parentId: null,
				role: "assistant",
				raw: "清晨的雨敲打着老旧图书馆的玻璃窗，林知意把借书卡推过柜台，低声问你是否带来了昨晚找到的钥匙。",
			});
			const keepRes = runScenePrefilter({
				store,
				storyId: "s-boot",
				nodeId: realNode.id,
				raw: realNode.raw,
				sceneStarts: true,
				lastPlayerRaw: null,
				parts: {
					scene: true,
					present: true,
					facts: true,
					relations: true,
					will: true,
					clues: true,
					promises: true,
				},
			});
			expect(keepRes.shouldSkipLlm).toBe(false);
		} finally {
			store.close();
		}
	});

	it("google-vertex 渠道支持按渠道配置 project/location/credentialsPath，且相对路径自动相对 channels.yaml 解析", () => {
		const updated = applyChannelsUpdate(
			"channels: {}\nmodels: {}\nroles: {}\n",
			{
				channels: {
					vertex: {
						api: "google-vertex",
						baseUrl: "",
						apiKeyEnv: "",
						requestsPerMinute: 30,
						maxRetries: 2,
						retryBaseDelayMs: 1000,
						timeoutMs: 120000,
						vertexProject: "demo-gcp-proj",
						vertexLocation: "global",
						vertexCredentialsPath: "vertex-credentials/vertex.json",
					},
				},
				models: {
					main: {
						id: "gemini-2.5-pro",
						contextWindow: 131072,
						maxTokens: 8192,
						reasoning: true,
						enabled: true,
						channels: ["vertex"],
					},
				},
				embeddings: {},
				roles: {
					writer: "main",
					settler: "main",
					planner: "main",
					judge: "main",
				},
			},
			"/tmp/dramaticer-data/channels.yaml",
		);
		expect(updated).toContain("vertexProject: demo-gcp-proj");
		expect(updated).toContain("vertexLocation: global");
		expect(updated).toContain(
			"vertexCredentialsPath: vertex-credentials/vertex.json",
		);
		const parsed = parseChannelsConfig(
			updated,
			{},
			"/tmp/dramaticer-data/channels.yaml",
		);
		const ch = parsed.channels.get("vertex");
		expect(ch?.vertexProject).toBe("demo-gcp-proj");
		expect(ch?.vertexLocation).toBe("global");
		expect(ch?.vertexCredentialsPath).toBe(
			path.resolve("/tmp/dramaticer-data", "vertex-credentials/vertex.json"),
		);
		expect(ch?.baseUrl).toContain("{location}-aiplatform");
		expect(
			resolveGoogleThinkingLevelMap("google-vertex", "gemini-4-argon"),
		).toMatchObject({ off: null, minimal: null, low: "low", high: "high" });
		expect(
			resolveGoogleThinkingLevelMap("google-vertex", "gemini-3-flash-preview"),
		).toMatchObject({ off: null, minimal: "minimal", low: "low" });
		expect(
			resolveGoogleThinkingLevelMap("google-vertex", "gemini-2.5-pro"),
		).toBeUndefined();
		expect(
			resolveGoogleThinkingLevelMap("openai-completions", "gemini-4-argon"),
		).toBeUndefined();
	});

	it("esm.sh 等无子域 CDN 正确归入 cdn 分组，且 fonts.googleapis.com 在 CSP 中自动级联 fonts.gstatic.com 而不放开 connect-src", () => {
		expect(classifySandboxDomainHint("esm.sh")).toBe("cdn");
		expect(classifySandboxDomainHint("esm.run")).toBe("cdn");
		expect(classifySandboxDomainHint("jspm.io")).toBe("cdn");
		expect(expandSandboxCdnCompanionDomains(["fonts.googleapis.com"])).toEqual([
			"fonts.googleapis.com",
			"fonts.gstatic.com",
		]);
		const csp = buildSandboxContentSecurityPolicy({
			cdn: ["fonts.googleapis.com", "esm.sh"],
		});
		const httpsOrigin = (host: string) => `${"https"}://${host}`;
		expect(csp).toContain(httpsOrigin("fonts.gstatic.com"));
		expect(csp).toContain(httpsOrigin("esm.sh"));
		expect(csp).toContain("connect-src 'none'");
	});
});
