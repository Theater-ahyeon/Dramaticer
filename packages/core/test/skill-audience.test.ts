import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	AUDIT_DRAFT_TOOL,
	type LlmCallOptions,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	type StoryStore,
	createNaiveContextTemplate,
	createPlanReviewHandler,
	createSceneArchiveHandler,
	deleteStorySkill,
	executeAuditDraftTool,
	exportStoryPack,
	importStoryPack,
	installStorySkillMarkdown,
	parseSkillMarkdown,
	parseWorldsmithSkillMarkdown,
	readAuditorBannedWords,
	readAuditorSkills,
	readStorySkills,
	readWriterSkills,
	runChatTurn,
	runScenePrefilter,
	setStorySkillEnabled,
	splitFrontmatter,
	updateStoryPluginScope,
} from "../src/index.js";
import { WRITING_REVISION_KV_KEY } from "../src/store/revisions.js";
import { openTempStore } from "./temp-store.js";

function readWritingRevision(store: StoryStore, storyId: string): number {
	const row = store.extensionDb
		.prepare("SELECT value FROM story_kv WHERE story_id = ? AND key = ?")
		.get(storyId, WRITING_REVISION_KV_KEY) as { value: string } | undefined;
	return row === undefined ? 0 : Number(JSON.parse(row.value));
}

function seedBasicStory(store: StoryStore, storyId = "s-skill"): string {
	store.createStory({ id: storyId, title: "受众隔离测试故事" });
	const node = store.appendNode({
		id: "n-root",
		storyId,
		parentId: null,
		role: "assistant",
		raw: "雨水打湿了旧街的石板路。",
	});
	store.setHead(storyId, node.id);
	return node.id;
}

function makeCaptureStreamingClient(replyText: string): {
	readonly client: LlmStreamingClient;
	readonly captured: LlmRequest[];
} {
	const captured: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(): Promise<LlmResult> {
			throw new Error("unexpected complete call");
		},
		stream(
			request: LlmRequest,
			_options?: LlmCallOptions,
		): LlmStream & AsyncIterator<LlmStreamEvent> {
			captured.push(request);
			const events: LlmStreamEvent[] = [
				{ type: "text_delta", delta: replyText },
			];
			const result: LlmResult = {
				text: replyText,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "mock-writer",
				channel: "mock",
				usage: {
					promptTokens: 10,
					completionTokens: 5,
					totalTokens: 15,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: null,
			};
			let idx = 0;
			return {
				[Symbol.asyncIterator]() {
					return this;
				},
				async next(): Promise<IteratorResult<LlmStreamEvent>> {
					if (idx < events.length) {
						return { done: false, value: events[idx++] as LlmStreamEvent };
					}
					return { done: true, value: undefined };
				},
				async return(): Promise<IteratorResult<LlmStreamEvent>> {
					idx = events.length;
					return { done: true, value: undefined };
				},
				async throw(): Promise<IteratorResult<LlmStreamEvent>> {
					idx = events.length;
					return { done: true, value: undefined };
				},
				async result(): Promise<LlmResult> {
					return result;
				},
			};
		},
	};
	return { client, captured };
}

describe("SKILL.md 受众隔离与故事级持久化", () => {
	it("parseSkillMarkdown 解析 audience、bannedWords 与 Markdown 正文", () => {
		const raw = [
			"---",
			"name: anti-ooc-audit",
			"description: 后台审计防出戏规范",
			"audience: auditor",
			"bannedWords:",
			"  - 系统面板",
			"  - 宿命之子",
			"---",
			"",
			"## 审计清单",
			"禁止出现游戏数值或打破第四面墙的旁白。",
		].join("\n");

		const plugin = parseSkillMarkdown(raw, {
			version: "1.2.0",
		});

		expect(plugin.kind).toBe("skill");
		expect(plugin.name).toBe("skill.anti-ooc-audit");
		expect(plugin.payload.name).toBe("anti-ooc-audit");
		expect(plugin.version).toBe("1.2.0");
		expect(plugin.payload.audience).toBe("auditor");
		expect(plugin.payload.bannedWords).toEqual(["系统面板", "宿命之子"]);
		expect(plugin.payload.content).toContain("## 审计清单");
		expect(plugin.payload.content).not.toContain("audience:");

		const inlineBoth = parseSkillMarkdown(
			[
				"---",
				"name: noir-tone",
				"description: 黑色侦探基调",
				"audience: both",
				"bannedWords: [突然觉醒, 金手指]",
				"---",
				"保持冷峻与克制的短句。",
			].join("\n"),
		);
		expect(inlineBoth.payload.audience).toBe("both");
		expect(inlineBoth.payload.bannedWords).toEqual(["突然觉醒", "金手指"]);

		const defaultsWriter = parseSkillMarkdown("纯正文技能内容", {
			id: "plain-skill",
			name: "纯正文技能",
			description: "纯正文描述",
		});
		expect(defaultsWriter.name).toBe("plain-skill");
		expect(defaultsWriter.payload.audience).toBeUndefined();
		expect(defaultsWriter.payload.content).toBe("纯正文技能内容");
	});

	it("splitFrontmatter 正确处理空 frontmatter（---\\n---\\nbody）且 parseWorldsmithSkillMarkdown 与核心解析一致", () => {
		expect(splitFrontmatter("---\n---\nbody")).toEqual({
			data: {},
			body: "body",
		});
		expect(splitFrontmatter("---\r\n---\r\nbody")).toEqual({
			data: {},
			body: "body",
		});
		expect(splitFrontmatter("---\n---")).toEqual({
			data: {},
			body: "",
		});

		const complexMd = [
			"---",
			"id: custom-client-id",
			"name: _my_skill",
			"description: |",
			"  多行描述内容",
			"audience: auditor",
			'bannedWords: ["甲,乙", "丙"]',
			"enabled: false",
			"---",
			"复杂技能正文。",
		].join("\n");
		const parsed = parseWorldsmithSkillMarkdown(complexMd, "fallback.md");
		expect(parsed).toEqual({
			id: "custom-client-id",
			name: "_my_skill",
			description: "多行描述内容",
			audience: "auditor",
			bannedWords: ["甲,乙", "丙"],
			content: "复杂技能正文。",
			enabled: false,
		});

		const leadingUnderscoreNoId = parseWorldsmithSkillMarkdown(
			[
				"---",
				"name: _my_skill",
				"description: 去前导符号测试",
				"---",
				"正文",
			].join("\n"),
		);
		expect(leadingUnderscoreNoId.id).toBe("skill.my_skill");
	});

	it("story_kv['plugins.skills'] CRUD 会更新 writingRevision 并按受众读写", () => {
		const { store } = openTempStore();
		const storyId = "s-crud";
		seedBasicStory(store, storyId);
		const rev0 = readWritingRevision(store, storyId);

		const writerMd = [
			"---",
			"name: atmospheric-prose",
			"description: 景物氛围技法",
			"audience: writer",
			"---",
			"通过环境细节折射人物内心。",
		].join("\n");
		const auditorMd = [
			"---",
			"name: strict-auditor",
			"description: 禁用词与 OOC 审核",
			"audience: auditor",
			"bannedWords: [系统提示, 数值面板]",
			"---",
			"严查现代网络用语与系统提示词。",
		].join("\n");
		const bothMd = [
			"---",
			"name: dialogue-rhythm",
			"description: 对白节制",
			"audience: both",
			"bannedWords: [哈哈哈哈]",
			"---",
			"对白不超过三句。",
		].join("\n");

		installStorySkillMarkdown(store, storyId, writerMd, "manual");
		const rev1 = readWritingRevision(store, storyId);
		expect(rev1).toBeGreaterThan(rev0);

		installStorySkillMarkdown(store, storyId, auditorMd, "card");
		installStorySkillMarkdown(store, storyId, bothMd, "pack");

		expect(readStorySkills(store, storyId)).toHaveLength(3);
		expect(readWriterSkills(store, storyId).map((s) => s.id)).toEqual([
			"skill.atmospheric-prose",
			"skill.dialogue-rhythm",
		]);
		expect(readAuditorSkills(store, storyId).map((s) => s.id)).toEqual([
			"skill.strict-auditor",
			"skill.dialogue-rhythm",
		]);
		expect(readAuditorBannedWords(store, storyId)).toEqual([
			"系统提示",
			"数值面板",
			"哈哈哈哈",
		]);

		setStorySkillEnabled(store, storyId, "skill.strict-auditor", false);
		expect(readAuditorSkills(store, storyId).map((s) => s.id)).toEqual([
			"skill.dialogue-rhythm",
		]);
		expect(readAuditorBannedWords(store, storyId)).toEqual(["哈哈哈哈"]);

		expect(deleteStorySkill(store, storyId, "skill.atmospheric-prose")).toBe(
			true,
		);
		expect(readWriterSkills(store, storyId).map((s) => s.id)).toEqual([
			"skill.dialogue-rhythm",
		]);
	});

	it(".dramaticer.zip 导出与导入保留 skills/*.md 及受众字段", () => {
		const { store: source } = openTempStore();
		const storyId = "s-pack";
		seedBasicStory(source, storyId);
		installStorySkillMarkdown(
			source,
			storyId,
			[
				"---",
				"name: fog-auditor",
				"description: 雾港审核规范",
				"audience: auditor",
				"bannedWords: [绝对禁用词甲]",
				"---",
				"绝不允许现代网络缩写。",
			].join("\n"),
			"manual",
		);

		const exported = exportStoryPack(source, storyId, { imagesMediaDir: "" });
		const entries = unzipSync(exported.zipBytes);
		const skillEntryNames = Object.keys(entries).filter((k) =>
			k.startsWith("skills/"),
		);
		expect(skillEntryNames).toEqual(["skills/skill.fog-auditor.md"]);
		const worldYaml = new TextDecoder().decode(entries["world.yaml"]);
		expect(worldYaml).not.toContain("plugins.skills");

		const { store: target } = openTempStore();
		const imported = importStoryPack(target, exported.zipBytes, {
			imagesMediaDir: "",
			titleOverride: "导入后的故事",
		});
		const skills = readStorySkills(target, imported.storyId);
		expect(skills).toHaveLength(1);
		expect(skills[0]?.id).toBe("skill.fog-auditor");
		expect(skills[0]?.audience).toBe("auditor");
		expect(skills[0]?.bannedWords).toEqual(["绝对禁用词甲"]);
		expect(skills[0]?.content).toContain("绝不允许现代网络缩写。");
		expect(skills[0]?.source).toBe("manual");
	});

	it("fast 与 deep 的初始提示词及 audit_draft 工具定义对 auditor 技能与 bannedWords 保持 0 字节隔离", async () => {
		const { store } = openTempStore();
		const storyId = "s-isolation";
		seedBasicStory(store, storyId);

		const WRITER_SENTINEL = "WRITER_STYLE_SENTINEL_XYZ";
		const SHARED_SENTINEL = "SHARED_CRAFT_SENTINEL_ABC";
		const AUDITOR_SENTINEL = "AUDITOR_SECRET_RUBRIC_999";
		const BANNED_AUDITOR = "TABOO_AUDITOR_TOKEN_777";
		const BANNED_BOTH = "TABOO_BOTH_TOKEN_888";

		installStorySkillMarkdown(
			store,
			storyId,
			`---\nname: w1\ndescription: writer\naudience: writer\n---\n${WRITER_SENTINEL}`,
			"manual",
		);
		installStorySkillMarkdown(
			store,
			storyId,
			`---\nname: a1\ndescription: ${AUDITOR_SENTINEL}\naudience: auditor\nbannedWords: [${BANNED_AUDITOR}]\n---\n${AUDITOR_SENTINEL}`,
			"manual",
		);
		installStorySkillMarkdown(
			store,
			storyId,
			`---\nname: b1\ndescription: both\naudience: both\nbannedWords: [${BANNED_BOTH}]\n---\n${SHARED_SENTINEL}`,
			"manual",
		);

		const template = createNaiveContextTemplate();
		for (const turnMode of ["fast", "deep"] as const) {
			const { client, captured } = makeCaptureStreamingClient(
				"夜色下的码头安静下来。",
			);
			await runChatTurn({
				store,
				client,
				storyId,
				userText: "继续往前走。",
				template,
				budgetTokens: 8192,
				structuredOutput: "text-tags",
				turnMode,
			});

			expect(captured.length).toBeGreaterThanOrEqual(1);
			const req = captured[0] as LlmRequest;
			const messagesJson = JSON.stringify(req.messages);
			expect(messagesJson).toContain(WRITER_SENTINEL);
			expect(messagesJson).toContain(SHARED_SENTINEL);
			expect(messagesJson).not.toContain(AUDITOR_SENTINEL);
			expect(messagesJson).not.toContain(BANNED_AUDITOR);
			expect(messagesJson).not.toContain(BANNED_BOTH);

			if (turnMode === "deep") {
				const toolsJson = JSON.stringify(req.tools ?? []);
				expect(toolsJson).toContain("audit_draft");
				expect(toolsJson).not.toContain(AUDITOR_SENTINEL);
				expect(toolsJson).not.toContain(BANNED_AUDITOR);
				expect(toolsJson).not.toContain(BANNED_BOTH);
			}
		}

		const serializedToolDef = JSON.stringify(AUDIT_DRAFT_TOOL);
		expect(serializedToolDef).not.toContain(AUDITOR_SENTINEL);
		expect(serializedToolDef).not.toContain(BANNED_AUDITOR);
		expect(serializedToolDef).not.toContain(BANNED_BOTH);
	});

	it("scene-prefilter、audit_draft、plan-review 与 scene-archive-job 均实际消费 auditor 技能与 bannedWords", async () => {
		const { store } = openTempStore();
		const storyId = "s-enforce";
		const headId = seedBasicStory(store, storyId);

		installStorySkillMarkdown(
			store,
			storyId,
			[
				"---",
				"name: gatekeeper",
				"description: 后台审核细则",
				"audience: auditor",
				"bannedWords: [违禁词汇一]",
				"---",
				"AUDITOR_RULE_CONTENT_CHECK",
			].join("\n"),
			"manual",
		);

		const prefilterHit = runScenePrefilter({
			store,
			storyId,
			nodeId: headId,
			raw: "他低头看着手中的违禁词汇一。",
			sceneStarts: false,
			lastPlayerRaw: null,
			parts: { options: true, events: true, will: true },
		});
		expect(
			prefilterHit.hints.some(
				(hint) =>
					hint.kind === "bannedWords" && hint.reason.includes("违禁词汇一"),
			),
		).toBe(true);

		const toolAudit = JSON.parse(
			executeAuditDraftTool(
				{ text: "文中出现了违禁词汇一。" },
				{ store, storyId, beforeNodeId: headId },
			),
		) as {
			passed: boolean;
			bannedWordHits: string[];
			rules: { id: string; content: string }[];
		};
		expect(toolAudit.passed).toBe(false);
		expect(toolAudit.bannedWordHits).toContain("违禁词汇一");
		expect(toolAudit.rules.map((r) => r.id)).toContain("skill.gatekeeper");
		expect(toolAudit.rules[0]?.content).toContain("AUDITOR_RULE_CONTENT_CHECK");

		updateStoryPluginScope(store, storyId, {
			switches: { "native.plan-mode": true },
		});
		store.setStoryValue(storyId, "writingMode", "plan");
		const planTurnClient: LlmStreamingClient = {
			async complete(): Promise<LlmResult> {
				throw new Error("unexpected complete in plan turn");
			},
			stream(request: LlmRequest): LlmStream & AsyncIterator<LlmStreamEvent> {
				const sys = request.messages
					.filter((m) => m.role === "system")
					.map((m) => String(m.content))
					.join("\n");
				const text = sys.includes("挑")
					? JSON.stringify({ picks: [] })
					: "雨水沿着青石板缓缓流淌。";
				const events: LlmStreamEvent[] = [{ type: "text_delta", delta: text }];
				const res: LlmResult = {
					text,
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "mock",
					channel: "mock",
					usage: {
						promptTokens: 5,
						completionTokens: 5,
						totalTokens: 10,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
				let pos = 0;
				return {
					[Symbol.asyncIterator]() {
						return this;
					},
					async next(): Promise<IteratorResult<LlmStreamEvent>> {
						if (pos < events.length) {
							return { done: false, value: events[pos++] as LlmStreamEvent };
						}
						return { done: true, value: undefined };
					},
					async return(): Promise<IteratorResult<LlmStreamEvent>> {
						pos = events.length;
						return { done: true, value: undefined };
					},
					async throw(): Promise<IteratorResult<LlmStreamEvent>> {
						pos = events.length;
						return { done: true, value: undefined };
					},
					async result(): Promise<LlmResult> {
						return res;
					},
				};
			},
		};
		const planResult = await runChatTurn({
			store,
			client: planTurnClient,
			storyId,
			userText: "推开铁门。",
			template: createNaiveContextTemplate(),
			budgetTokens: 8192,
			structuredOutput: "text-tags",
		});

		const capturedPrompts: string[] = [];
		const mockClient: LlmClient = {
			async complete(req) {
				capturedPrompts.push(
					req.messages.map((m) => String(m.content)).join("\n"),
				);
				if (capturedPrompts.length === 1) {
					return {
						text: JSON.stringify({
							issues: [],
							rewrite: "",
						}),
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "mock",
						channel: "mock",
						usage: {
							promptTokens: 1,
							completionTokens: 1,
							totalTokens: 2,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						raw: null,
						cached: false,
						attempts: 1,
						rounds: 1,
						truncation: null,
						continuation: null,
					};
				}
				return {
					text: JSON.stringify({
						summary: "无异常",
						present: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
					}),
					reasoning: "",
					toolCalls: [],
					finishReason: "stop",
					stopReason: "stop",
					model: "mock",
					channel: "mock",
					usage: {
						promptTokens: 1,
						completionTokens: 1,
						totalTokens: 2,
						reasoningTokens: 0,
						cachedTokens: 0,
					},
					raw: null,
					cached: false,
					attempts: 1,
					rounds: 1,
					truncation: null,
					continuation: null,
				};
			},
		};

		store.saveSceneLog({
			nodeId: planResult.node.id,
			storyId,
			beat: "冲突",
			present: [],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
			hints: [],
		});

		const nowIso = new Date().toISOString();
		const reviewHandler = createPlanReviewHandler({ client: mockClient });
		await reviewHandler({
			client: mockClient,
			job: {
				id: 1,
				storyId,
				nodeId: null,
				kind: "plan_review",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: nowIso,
				startedAt: nowIso,
				finishedAt: null,
			},
			store,
		});

		store.appendNode({
			id: "u-after-scene",
			storyId,
			parentId: planResult.node.id,
			role: "user",
			raw: "我顺着石阶走下去。",
		});

		const archiveHandler = createSceneArchiveHandler({ maxSceneFloors: 2 });
		await archiveHandler({
			client: mockClient,
			job: {
				id: 2,
				storyId,
				nodeId: null,
				kind: "scene_archive",
				status: "running",
				attempts: 1,
				lastError: null,
				createdAt: nowIso,
				startedAt: nowIso,
				finishedAt: null,
			},
			store,
		});

		expect(capturedPrompts).toHaveLength(2);
		for (const prompt of capturedPrompts) {
			expect(prompt).toContain("AUDITOR_RULE_CONTENT_CHECK");
			expect(prompt).toContain("违禁词汇一");
		}
	});
});
