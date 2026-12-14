import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	type LlmCallOptions,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	type LlmToolCall,
	createNaiveContextTemplate,
	createWorldsmithSession,
	createWorldsmithTools,
	exportWorldsmithStoryPack,
	getWorldsmithSession,
	importStoryPack,
	listWorldsmithSessions,
	markInterruptedWorldsmithSessions,
	materializeWorldsmithDraft,
	readAuditorBannedWords,
	readAuditorSkills,
	readStorySkills,
	readStyleExemplars,
	readWriterSkills,
	runChatTurn,
	runWorldsmithTurn,
	setWorldsmithSessionStatus,
	updateWorldsmithSession,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeFakeStreamingClient(
	replies: readonly {
		readonly text: string;
		readonly toolCalls?: readonly LlmToolCall[];
	}[],
	capturedRequests?: LlmRequest[],
): LlmStreamingClient {
	const queue = [...replies];
	return {
		async complete(): Promise<LlmResult> {
			throw new Error("unexpected complete call");
		},
		stream(request: LlmRequest, _options?: LlmCallOptions): LlmStream {
			capturedRequests?.push(request);
			const reply = queue.shift();
			if (!reply) {
				throw new Error("no scripted reply left");
			}
			const events: LlmStreamEvent[] = [];
			if (reply.text.length > 0) {
				events.push({ type: "text_delta", delta: reply.text });
			}
			const result: LlmResult = {
				text: reply.text,
				reasoning: "",
				toolCalls: reply.toolCalls ?? [],
				finishReason:
					(reply.toolCalls ?? []).length > 0 ? "tool_calls" : "stop",
				stopReason: (reply.toolCalls ?? []).length > 0 ? "toolUse" : "stop",
				model: "mock-worldsmith",
				channel: "mock",
				usage: {
					promptTokens: 10,
					completionTokens: 10,
					totalTokens: 20,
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
			const iterator: AsyncIterator<LlmStreamEvent> = {
				async next(): Promise<IteratorResult<LlmStreamEvent>> {
					if (request.signal?.aborted) throw request.signal.reason;
					if (idx < events.length) {
						const value = events[idx] as LlmStreamEvent;
						idx += 1;
						return { done: false, value };
					}
					return { done: true, value: undefined };
				},
			};
			return Object.assign(iterator, {
				[Symbol.asyncIterator](): AsyncIterator<LlmStreamEvent> {
					return iterator;
				},
				async result(): Promise<LlmResult> {
					return result;
				},
			});
		},
	};
}

describe("worldsmith 会话、工具执行、定稿与故事包导出", () => {
	it("createWorldsmithTools 全为只读权限且跑通 runWorldsmithTurn + markInterrupted", async () => {
		const { store } = openTempStore();
		const session = createWorldsmithSession(store, { title: "雾港初稿" });
		const tools = createWorldsmithTools(session.id, store, () => {});
		expect(tools.length).toBeGreaterThanOrEqual(10);
		for (const tool of tools) {
			expect(tool.permission).toBe("read");
		}

		// 草稿期间不污染 stories 表
		expect(store.listStories()).toHaveLength(0);

		const client = makeFakeStreamingClient([
			{
				text: "",
				toolCalls: [
					{
						id: "call-1",
						name: "draft_set_story_meta",
						arguments: {
							title: "雾港侦探社",
							summary: "煤气灯与海雾笼罩的港口谜案。",
							protagonistKey: "detective-lin",
							openingGreeting: "午夜的码头传来三声汽笛，林砚推开事务所的木门。",
						},
					},
					{
						id: "call-2",
						name: "draft_upsert_world_axiom",
						arguments: {
							key: "fog-curfew",
							title: "子夜海雾宵禁",
							content: "每逢大雾天，钟楼十点后禁止船只靠岸。",
							enabled: true,
						},
					},
					{
						id: "call-3",
						name: "draft_upsert_entity",
						arguments: {
							key: "detective-lin",
							kind: "character",
							name: "林砚",
							roleInStory: "protagonist",
							summary: "沉默寡言的前法医私家侦探",
							publicProfile: "总是随身带着铜壳怀表与旧笔记本。",
						},
					},
					{
						id: "call-4",
						name: "draft_upsert_skill",
						arguments: {
							id: "noir-audit",
							name: "雾港防出戏审计",
							description: "阻止现代网络用语出现",
							audience: "auditor",
							bannedWords: ["打卡上班", "系统提示"],
							content: "AUDITOR_ONLY_GUIDELINE_FOG",
							enabled: true,
						},
					},
					{
						id: "call-5",
						name: "draft_upsert_skill",
						arguments: {
							id: "noir-prose",
							name: "雾港冷峻白描",
							description: "写手文风提示",
							audience: "writer",
							content: "WRITER_STYLE_FOG_PROSE",
							enabled: true,
						},
					},
					{
						id: "call-6",
						name: "draft_set_style",
						arguments: {
							exemplars: ["雨滴顺着帽檐落进领口，他没有抬头。"],
						},
					},
				],
			},
			{
				text: "已经为你建立《雾港侦探社》世界法则、主角档案与受众隔离技能。",
			},
		]);

		const events: string[] = [];
		const updated = await runWorldsmithTurn({
			store,
			sessionId: session.id,
			userText: "帮我搭一个雾港侦探社世界并加上防出戏禁用词审计规则。",
			client,
			onEvent: (ev) => events.push(ev.event),
		});

		expect(events).toContain("draft_updated");
		expect(events).toContain("done");
		expect(updated.status).toBe("idle");
		expect(updated.title).toBe("雾港侦探社");
		expect(updated.draft.worldAxioms).toHaveLength(1);
		expect(updated.draft.entities).toHaveLength(1);
		expect(updated.draft.skills).toHaveLength(2);
		expect(updated.draft.styleExemplars).toEqual([
			"雨滴顺着帽檐落进领口，他没有抬头。",
		]);
		expect(updated.messages).toHaveLength(2);
		expect(store.listStories()).toHaveLength(0);

		// 模拟服务重启中断恢复
		setWorldsmithSessionStatus(store, session.id, "running");
		expect(markInterruptedWorldsmithSessions(store)).toBe(1);
		expect(getWorldsmithSession(store, session.id)?.status).toBe("interrupted");
		expect(listWorldsmithSessions(store)).toHaveLength(1);
	});

	it("未定稿即可通过 :memory: 导出 .dramaticer.zip，定稿后完整落盘并保持受众隔离", async () => {
		const { store } = openTempStore();
		const session = createWorldsmithSession(store, { title: "星港夜话" });
		updateWorldsmithSession(store, session.id, {
			draft: {
				title: "星港夜话",
				summary: "近地轨道补给站的人物群像。",
				protagonistKey: "su-qing",
				openingGreeting: "观测窗外是缓缓旋转的蓝色弧线，苏清合上了日志。",
				worldAxioms: [
					{
						key: "oxygen-ration",
						title: "氧气配额制度",
						content: "所有舱段实行阶梯供氧配额。",
						enabled: true,
					},
				],
				entities: [
					{
						key: "su-qing",
						kind: "character",
						name: "苏清",
						aliases: ["苏工"],
						roleInStory: "protagonist",
						summary: "环控系统首席工程师",
						publicProfile: "随身携带校准扳手。",
						deepProfile: "私下在追踪十年前的失事信号。",
						secrets: [],
						habits: ["敲三下舱壁"],
					},
					{
						key: "station-seven",
						kind: "location",
						name: "七号星港",
						aliases: [],
						roleInStory: "background",
						summary: "老旧货运中转站",
						publicProfile: "铁锈味与机油味混杂。",
						deepProfile: "",
						secrets: [],
						habits: [],
					},
				],
				relations: [
					{
						key: "rel-1",
						sourceKey: "su-qing",
						relationType: "驻守于",
						targetKey: "station-seven",
						note: "已连续执勤十八个月",
					},
				],
				openThreads: [
					{
						key: "thread-signal",
						title: "失事货船的残存信标",
						status: "open",
						entityKeys: ["su-qing"],
						locationKey: "station-seven",
					},
				],
				styleExemplars: ["气密门合拢时发出沉闷的叹息。"],
				skills: [
					{
						id: "orbit-writer",
						name: "硬核机械质感",
						description: "写手风格",
						audience: "writer",
						bannedWords: [],
						content: "ORBIT_WRITER_SENTINEL",
						enabled: true,
					},
					{
						id: "orbit-auditor",
						name: "轨道常识审核",
						description: "后台审核",
						audience: "auditor",
						bannedWords: ["超光速魔法阵"],
						content: "ORBIT_AUDITOR_SECRET",
						enabled: true,
					},
				],
			},
		});

		// 1. 未定稿前导出故事包（不污染当前 store 的 stories）
		const preExport = exportWorldsmithStoryPack(store, session.id, {
			imagesMediaDir: "",
		});
		expect(store.listStories()).toHaveLength(0);
		const entries = unzipSync(preExport.zipBytes);
		expect(Object.keys(entries)).toContain("skills/orbit-writer.md");
		expect(Object.keys(entries)).toContain("skills/orbit-auditor.md");

		// 导入到新库验证可还原
		const { store: restoreStore } = openTempStore();
		const restored = importStoryPack(restoreStore, preExport.zipBytes, {
			imagesMediaDir: "",
		});
		expect(restored.title).toBe("星港夜话");
		expect(readStorySkills(restoreStore, restored.storyId)).toHaveLength(2);
		expect(readAuditorBannedWords(restoreStore, restored.storyId)).toEqual([
			"超光速魔法阵",
		]);

		// 2. 定稿物化到正式故事（事务内创建）
		const finalized = materializeWorldsmithDraft(store, session.id);
		expect(finalized.story.title).toBe("星港夜话");
		expect(finalized.session.finalizedStoryId).toBe(finalized.story.id);

		const headNode = store.getHead(finalized.story.id);
		expect(headNode).not.toBeNull();
		expect(headNode?.raw).toBe(
			"观测窗外是缓缓旋转的蓝色弧线，苏清合上了日志。",
		);

		expect(readStyleExemplars(store, finalized.story.id)).toEqual([
			"气密门合拢时发出沉闷的叹息。",
		]);
		expect(
			readWriterSkills(store, finalized.story.id).map((s) => s.id),
		).toEqual(["orbit-writer"]);
		expect(
			readAuditorSkills(store, finalized.story.id).map((s) => s.id),
		).toEqual(["orbit-auditor"]);

		const captured: LlmRequest[] = [];
		const probeClient = makeFakeStreamingClient(
			[{ text: "苏清盯着压力表上的细微波动。" }],
			captured,
		);
		await runChatTurn({
			store,
			client: probeClient,
			storyId: finalized.story.id,
			userText: "检查气压表。",
			template: createNaiveContextTemplate(),
			budgetTokens: 8192,
			structuredOutput: "text-tags",
			turnMode: "deep",
		});
		const reqJson = JSON.stringify(captured[0]);
		expect(reqJson).toContain("ORBIT_WRITER_SENTINEL");
		expect(reqJson).not.toContain("ORBIT_AUDITOR_SECRET");
		expect(reqJson).not.toContain("超光速魔法阵");

		// 重复定稿幂等返回原故事且不额外新建故事
		const again = materializeWorldsmithDraft(store, session.id);
		expect(again.story.id).toBe(finalized.story.id);
		expect(again.session.finalizedStoryArchived).toBe(false);
		expect(store.listStories()).toHaveLength(1);

		// 软归档原定稿故事后：会话标记 finalizedStoryArchived === true，可安全导出草案并重新定稿生成新故事
		store.archiveStory(finalized.story.id);
		const archivedView = getWorldsmithSession(store, session.id);
		expect(archivedView?.finalizedStoryId).toBe(finalized.story.id);
		expect(archivedView?.finalizedStoryArchived).toBe(true);
		const listedAfterArchive = listWorldsmithSessions(store);
		expect(listedAfterArchive[0]?.finalizedStoryArchived).toBe(true);

		const archivedDraftPack = exportWorldsmithStoryPack(store, session.id, {
			imagesMediaDir: "",
		});
		expect(archivedDraftPack.zipBytes.byteLength).toBeGreaterThan(0);

		const refinalized = materializeWorldsmithDraft(store, session.id);
		expect(refinalized.story.id).not.toBe(finalized.story.id);
		expect(refinalized.session.finalizedStoryId).toBe(refinalized.story.id);
		expect(refinalized.session.finalizedStoryArchived).toBe(false);
		expect(store.listStories()).toHaveLength(1);
	});
});
