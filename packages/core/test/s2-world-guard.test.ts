import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type BackgroundJob,
	type EmbeddingClient,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	MAX_ACTIVE_ENTITY_ENUM,
	SCENE_ARCHIVE_JOB_KIND,
	SCENE_LOG_JOB_KIND,
	buildSceneArchiveZodSchema,
	buildSceneLogZodSchema,
	collectActiveEntityEnum,
	commitGuardedLedgerWrites,
	completeWithStructuredFallback,
	containsNegativeEpistemicPhrase,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createSceneArchiveHandler,
	createSceneLogHandler,
	createStaticSlotProvider,
	editState,
	formatKnowerOnlySecretLine,
	projectPositiveEpistemicBlocks,
	readLedger,
	recallCodexL2Fallback,
	recallCodexL2Hybrid,
	runChatTurn,
	runScenePrefilter,
	stateTargetOfPath,
	zodToStrictJsonSchema,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 20,
	completionTokens: 15,
	totalTokens: 35,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function makeResult(
	text: string,
	toolCalls: LlmResult["toolCalls"] = [],
): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls,
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: USAGE,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
}

function makeStreamingClient(reply: string): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return makeResult(reply);
		},
		stream(request) {
			return createEventStream(async (emit) => {
				const res = await this.complete(request);
				emit({ type: "text_delta", delta: res.text });
				return res;
			});
		},
	};
	return { client, requests };
}

function makeJob(
	kind: string,
	storyId: string,
	nodeId: string | null,
): BackgroundJob {
	return {
		id: 1,
		storyId,
		nodeId,
		kind,
		status: "running",
		attempts: 1,
		lastError: null,
		createdAt: "2026-12-13T00:00:00.000Z",
		startedAt: "2026-12-13T00:00:00.000Z",
		finishedAt: null,
	};
}

describe("S2-1：封死 I12 玩家锁两条现网绕过漏洞（turn.ts 与 scene-archive-job.ts）", () => {
	it("turn.ts 回合内 state_update 经受守网关强制执行叶锁与祖先路径锁，拒绝记入 memory_rejections 与 TurnTrace", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-turn-lock", title: "回合内锁测试" });
		const a0 = store.appendNode({
			id: "a0",
			storyId: "s-turn-lock",
			parentId: null,
			role: "assistant",
			raw: "林雪站在雾港旧码头。",
		});
		// 1) 叶锁 character.林雪.outfit
		editState(
			store,
			"s-turn-lock",
			a0.id,
			["character", "林雪", "outfit"],
			"素白风衣",
		);
		// 2) 祖先路径锁 character.沈墨（拦截其下全部子字段）
		store.ports.playerEdits.savePlayerEdit({
			storyId: "s-turn-lock",
			nodeId: a0.id,
			kind: "state",
			target: stateTargetOfPath(["character", "沈墨"]),
			value: null,
			locked: true,
			source: "player",
		});

		const reply = [
			"夜雾渐浓，林雪望向灯塔。",
			'<state_update>{"path":["character","林雪","outfit"],"op":"set","value":"黑色皮夹克","reason":"模型擅自换装"}</state_update>',
			'<state_update>{"path":["character","沈墨","location"],"op":"set","value":"钟楼","reason":"模型越权改祖先锁子树"}</state_update>',
			'<state_update>{"path":["character","林雪","mood"],"op":"set","value":"戒备","reason":"合法未锁字段"}</state_update>',
		].join("\n");
		const { client } = makeStreamingClient(reply);
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const turn = await runChatTurn({
			store,
			client,
			storyId: "s-turn-lock",
			userText: "我朝灯塔走去。",
			template,
			providers: {
				system: createStaticSlotProvider(
					[{ role: "system", content: "测试系统提示" }],
					"system",
				),
				history: createHistorySlotProvider(store),
			},
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			model: "fake-model",
		});

		expect(
			readLedger(store, turn.node.id, ["character", "林雪", "outfit"]),
		).toBe("素白风衣");
		expect(
			readLedger(store, turn.node.id, ["character", "沈墨", "location"]),
		).toBeUndefined();
		expect(readLedger(store, turn.node.id, ["character", "林雪", "mood"])).toBe(
			"戒备",
		);
		expect(turn.stateDiffs).toHaveLength(1);
		expect(turn.trace.structured.acceptedStateUpdates).toBe(1);
		expect(turn.trace.structured.issues).toHaveLength(2);
		expect(
			turn.trace.structured.issues.every((i) =>
				i.reason.includes("player_lock"),
			),
		).toBe(true);
		expect(
			store
				.listMemoryRejections("s-turn-lock", 10)
				.every((r) => r.reason.includes("锁定")),
		).toBe(true);
	});

	it("turn.ts 回合内已死角色移动的 state_update 被 ConsistencyGuard 阻断并写入 memory_rejections 与 TurnTrace", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-turn-cg", title: "回合一致性" });
		const a0 = store.appendNode({
			id: "a0",
			storyId: "s-turn-cg",
			parentId: null,
			role: "assistant",
			raw: "沈墨已在雾港身亡。",
		});
		store.appendStateDiff({
			storyId: "s-turn-cg",
			nodeId: a0.id,
			source: "model",
			path: ["character", "沈墨", "status"],
			op: "set",
			value: "已死",
		});
		const reply = [
			"夜色深沉。",
			'<state_update>{"path":["character","沈墨","location"],"op":"set","value":"钟楼","reason":"死人擅自移动"}</state_update>',
		].join("\n");
		const { client } = makeStreamingClient(reply);
		const turn = await runChatTurn({
			store,
			client,
			storyId: "s-turn-cg",
			userText: "我望向钟楼。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				system: createStaticSlotProvider(
					[{ role: "system", content: "测试系统提示" }],
					"system",
				),
				history: createHistorySlotProvider(store),
			},
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			model: "fake-model",
		});
		expect(turn.stateDiffs).toHaveLength(0);
		expect(turn.trace.structured.acceptedStateUpdates).toBe(0);
		expect(
			turn.trace.structured.issues.some((i) =>
				i.reason.includes("consistency_dead_actor"),
			),
		).toBe(true);
		expect(
			store
				.listMemoryRejections("s-turn-cg", 10)
				.some((r) => r.kind === "consistency_dead_actor"),
		).toBe(true);
	});

	it("scene-archive-job.ts 场末 emotionArcs 经受守网关强制执行叶锁与祖先路径锁，零直调旁路", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-arc-lock", title: "情绪弧锁测试" });
		store.appendNode({
			id: "a1",
			storyId: "s-arc-lock",
			parentId: null,
			role: "assistant",
			raw: "林雪与沈墨在雾港交谈。",
		});
		store.appendNode({
			id: "u1",
			storyId: "s-arc-lock",
			parentId: "a1",
			role: "user",
			raw: "我走上前。",
		});
		store.appendNode({
			id: "a2",
			storyId: "s-arc-lock",
			parentId: "u1",
			role: "assistant",
			raw: "两人各自离去。",
		});
		store.appendNode({
			id: "u2",
			storyId: "s-arc-lock",
			parentId: "a2",
			role: "user",
			raw: "继续前进。",
		});
		store.saveSceneLog({
			nodeId: "a2",
			storyId: "s-arc-lock",
			beat: "收尾",
			present: ["林雪", "沈墨"],
			sceneEnds: true,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});

		// 祖先路径锁 relation.林雪.主角（旧 guardBackgroundWrite 精确字符串检查曾绕过！）
		editState(
			store,
			"s-arc-lock",
			"a1",
			["relation", "林雪", "主角", "affectionInner"],
			"冷淡",
		);
		store.ports.playerEdits.savePlayerEdit({
			storyId: "s-arc-lock",
			nodeId: "a1",
			kind: "state",
			target: stateTargetOfPath(["relation", "林雪", "主角"]),
			value: null,
			locked: true,
			source: "player",
		});

		const client: LlmClient = {
			async complete() {
				return makeResult(
					JSON.stringify({
						summary: "林雪与沈墨结束雾港会面。",
						present: ["林雪", "沈墨"],
						stateChanges: [],
						emotionArcs: [
							{
								from: "林雪",
								to: "主角",
								affectionInner: "倾心",
								affectionOuter: "亲近",
								inertia: 0.9,
								reason: "试图覆盖玩家祖先锁",
							},
							{
								from: "沈墨",
								to: "主角",
								affectionInner: "亲近",
								reason: "未锁关系允许写入",
							},
						],
					}),
				);
			},
		};

		await createSceneArchiveHandler()({
			store,
			client,
			job: makeJob(SCENE_ARCHIVE_JOB_KIND, "s-arc-lock", null),
		});

		// 被祖先锁保护的关系零覆盖
		expect(
			readLedger(store, "a2", ["relation", "林雪", "主角", "affectionInner"]),
		).toBe("冷淡");
		expect(
			readLedger(store, "a2", ["relation", "林雪", "主角", "affectionOuter"]),
		).toBeUndefined();
		expect(
			readLedger(store, "a2", ["relation", "林雪", "主角", "inertia"]),
		).toBeUndefined();
		// 未锁关系正常落盘
		expect(
			readLedger(store, "a2", ["relation", "沈墨", "主角", "affectionInner"]),
		).toBe("亲近");
		// 被拒写入记入 memory_rejections
		const rejections = store.listMemoryRejections("s-arc-lock", 10);
		expect(rejections.length).toBeGreaterThanOrEqual(3);
		expect(rejections.every((r) => r.reason.includes("锁定"))).toBe(true);
	});
});

describe("S2-2：0-LLM ConsistencyGuard 五项物理与因果不变式裁决", () => {
	it("① 生死不变式：已死角色禁行动/移动/暗中复活/拿物/学知，显式复活声明则放行", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-cg-1", title: "生死不变式" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-cg-1",
			parentId: null,
			role: "assistant",
			raw: "沈墨在钟楼遇害身亡。",
		});
		const a2 = store.appendNode({
			id: "a2",
			storyId: "s-cg-1",
			parentId: a1.id,
			role: "assistant",
			raw: "次日。",
		});
		store.appendStateDiff({
			storyId: "s-cg-1",
			nodeId: a1.id,
			source: "model",
			path: ["character", "沈墨", "status"],
			op: "set",
			value: "已死",
		});

		const blocked = commitGuardedLedgerWrites(store, {
			storyId: "s-cg-1",
			nodeId: a2.id,
			priority: "background_settler",
			proposals: [
				{ path: ["character", "沈墨", "location"], op: "set", value: "雾港" },
				{ path: ["character", "沈墨", "status"], op: "set", value: "平静" },
				{ path: ["item", "银怀表", "holder"], op: "set", value: "沈墨" },
				{
					path: ["knowledge", "沈墨", "k1"],
					op: "set",
					value: { factId: "f1", text: "得知消息" },
				},
			],
		});
		expect(blocked.accepted).toHaveLength(0);
		expect(blocked.rejected).toHaveLength(4);
		expect(
			blocked.rejected.every((r) => r.code === "consistency_dead_actor"),
		).toBe(true);
		expect(
			store
				.listMemoryRejections("s-cg-1", 10)
				.filter((r) => r.kind === "consistency_dead_actor"),
		).toHaveLength(4);

		// 显式复活声明后允许恢复状态并移动
		const a3 = store.appendNode({
			id: "a3",
			storyId: "s-cg-1",
			parentId: a2.id,
			role: "assistant",
			raw: "秘术将沈墨复活。",
		});
		const revived = commitGuardedLedgerWrites(store, {
			storyId: "s-cg-1",
			nodeId: a3.id,
			priority: "background_settler",
			proposals: [
				{
					path: ["character", "沈墨", "status"],
					op: "set",
					value: "虚弱苏醒",
					reason: "禁术复活归来",
				},
				{ path: ["character", "沈墨", "location"], op: "set", value: "雾港" },
			],
		});
		expect(revived.accepted).toHaveLength(2);
		expect(revived.rejected).toHaveLength(0);
	});

	it("② 单点位置一致性 + ③ 物品归属唯一性 + ④ 状态覆写冲突 + ⑤ 非知情者秘密防泄密", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-cg-all", title: "综合一致性" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-cg-all",
			parentId: null,
			role: "assistant",
			raw: "初始状态。",
		});
		const a2 = store.appendNode({
			id: "a2",
			storyId: "s-cg-all",
			parentId: a1.id,
			role: "assistant",
			raw: "后续回合。",
		});
		const lin = store.upsertEntity({
			storyId: "s-cg-all",
			kind: "character",
			name: "林雪",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-cg-all",
			roleInStory: "main",
			secrets: [
				{
					id: "sec-vault",
					fact: "密室暗门藏在雾港灯塔底层的铜砖后",
					knownBy: [lin.id],
					mistakenBeliefs: { 沈墨: "以为灯塔底层早已被泥沙封死" },
				},
			],
		});
		store.appendStateDiffs([
			{
				storyId: "s-cg-all",
				nodeId: a1.id,
				source: "model",
				path: ["character", "林雪", "location"],
				op: "set",
				value: "雾港",
			},
			{
				storyId: "s-cg-all",
				nodeId: a1.id,
				source: "model",
				path: ["character", "沈墨", "location"],
				op: "set",
				value: "钟楼",
			},
			{
				storyId: "s-cg-all",
				nodeId: a1.id,
				source: "model",
				path: ["item", "铜钥匙", "holder"],
				op: "set",
				value: "林雪",
			},
			{
				storyId: "s-cg-all",
				nodeId: a1.id,
				source: "model",
				path: ["clue", "旧账本", "status"],
				op: "set",
				value: "fulfilled",
			},
		]);

		const res = commitGuardedLedgerWrites(store, {
			storyId: "s-cg-all",
			nodeId: a2.id,
			priority: "background_settler",
			proposals: [
				// 合法写入：林雪留在雾港
				{ path: ["character", "林雪", "location"], op: "set", value: "雾港" },
				// ② 单点位置冲突：同楼层又把林雪定位到钟楼
				{ path: ["character", "林雪", "location"], op: "set", value: "钟楼" },
				// ② 单点位置冲突：铜钥匙由雾港的林雪持有却声称位于钟楼
				{ path: ["item", "铜钥匙", "location"], op: "set", value: "钟楼" },
				// ③ 物品归属唯一性：铜钥匙原在雾港的林雪手中，无转交说明直接跨地点归属钟楼的沈墨
				{ path: ["item", "铜钥匙", "holder"], op: "set", value: "沈墨" },
				// ③ 同楼层双持有者冲突（新建物品煤油灯同时归属两人）
				{ path: ["item", "煤油灯", "holder"], op: "set", value: "林雪" },
				{ path: ["item", "煤油灯", "holder"], op: "set", value: "沈墨" },
				// ④ 状态覆写冲突：已 fulfilled 线索回退为 open
				{ path: ["clue", "旧账本", "status"], op: "set", value: "open" },
				// ④ 同楼层同优先级矛盾覆写
				{ path: ["character", "林雪", "mood"], op: "set", value: "冷静" },
				{ path: ["character", "林雪", "mood"], op: "set", value: "狂喜" },
				// ⑤ 非知情者秘密防泄密阻断：沈墨无获知经过直接写入 sec-vault
				{
					path: ["knowledge", "沈墨", "vault"],
					op: "set",
					value: { factId: "sec-vault", text: "灯塔底层有暗门" },
				},
				// ⑤ 未公开秘密写入公共 clue 阻断
				{
					path: ["clue", "灯塔线索", "text"],
					op: "set",
					value: "密室暗门藏在雾港灯塔底层的铜砖后",
				},
			],
		});

		const codes = res.rejected.map((r) => r.code);
		expect(codes).toContain("consistency_location_conflict");
		expect(codes).toContain("consistency_item_ownership");
		expect(codes).toContain("consistency_state_overwrite");
		expect(codes).toContain("consistency_secret_leak");
		expect(res.accepted.map((d) => d.path.join("."))).toEqual([
			"character.林雪.location",
			"item.煤油灯.holder",
			"character.林雪.mood",
		]);
		const recordedKinds = new Set(
			store.listMemoryRejections("s-cg-all", 20).map((r) => r.kind),
		);
		expect(recordedKinds.has("consistency_location_conflict")).toBe(true);
		expect(recordedKinds.has("consistency_item_ownership")).toBe(true);
		expect(recordedKinds.has("consistency_state_overwrite")).toBe(true);
		expect(recordedKinds.has("consistency_secret_leak")).toBe(true);
	});
});

describe("S2-3：Zod v4 结构化提取、活跃实体 Enum≤64、三阶降级、精简归档与预筛长段修复", () => {
	it("动态活跃实体 Enum 严守上限 64 + 显式 newEntity，支持 json_schema → forced tool → json_object 三阶降级", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-zod", title: "结构化抽取" });
		for (let i = 1; i <= 75; i += 1) {
			store.upsertEntity({
				storyId: "s-zod",
				kind: "character",
				name: `角色${String(i).padStart(2, "0")}`,
				source: "manual",
			});
		}
		const active = collectActiveEntityEnum(store, "s-zod");
		expect(active).toHaveLength(MAX_ACTIVE_ENTITY_ENUM);
		expect(MAX_ACTIVE_ENTITY_ENUM).toBe(64);

		const zodSchema = buildSceneLogZodSchema({
			activeEntities: active,
			sceneStarts: false,
			parts: { options: false, events: false, will: false },
		});
		const jsonSchema = zodToStrictJsonSchema(zodSchema);
		const props = jsonSchema.properties as Record<
			string,
			Record<string, unknown>
		>;
		const presentItems = props.present?.items as Record<string, unknown>;
		expect(Array.isArray(presentItems?.enum)).toBe(true);
		expect((presentItems.enum as string[]).length).toBe(64);
		expect(props.newEntity).toBeDefined();

		// 1) 三阶降级：Tier 1 拒绝 → Tier 2 forced tool 成功
		const tier2Requests: LlmRequest[] = [];
		const tier2Client: LlmClient = {
			async complete(req) {
				tier2Requests.push(req);
				if (req.responseFormat && typeof req.responseFormat === "object") {
					throw new Error("400 response_format json_schema unsupported");
				}
				return makeResult("", [
					{
						id: "call_1",
						name: "submit_scene_log",
						arguments: {
							beat: "试探",
							states: [],
							present: ["角色01"],
							newEntity: ["白鸦"],
							sceneEnds: false,
						},
					},
				]);
			},
		};
		const res2 = await completeWithStructuredFallback(tier2Client, {
			baseRequest: { messages: [{ role: "user", content: "提取" }] },
			schemaName: "scene_log",
			toolName: "submit_scene_log",
			toolDescription: "提交场记",
			schema: jsonSchema,
		});
		expect(res2.tier).toBe("forced_tool");
		expect(tier2Requests).toHaveLength(2);
		expect(tier2Requests[0]?.responseFormat).toMatchObject({
			type: "json_schema",
			strict: true,
		});
		expect(tier2Requests[1]?.toolChoice).toEqual({
			type: "tool",
			name: "submit_scene_log",
		});

		// 2) 三阶降级：Tier 1 & Tier 2 均失败 → Tier 3 json_object 成功，并在 scene_log 任务里合并 newEntity 到 present
		store.appendNode({
			id: "a1",
			storyId: "s-zod",
			parentId: null,
			role: "assistant",
			raw: "角色01推开雾港铁门，陌生人白鸦走了进来。",
		});
		const tier3Requests: LlmRequest[] = [];
		const tier3Client: LlmClient = {
			async complete(req) {
				tier3Requests.push(req);
				if (req.responseFormat && typeof req.responseFormat === "object") {
					throw new Error("json_schema not supported");
				}
				if (req.toolChoice !== undefined) {
					throw new Error("forced tool_choice not supported");
				}
				return makeResult(
					JSON.stringify({
						beat: "登场",
						states: [],
						present: ["角色01"],
						newEntity: ["白鸦"],
						sceneEnds: false,
					}),
				);
			},
		};
		await createSceneLogHandler()({
			store,
			client: tier3Client,
			job: makeJob(SCENE_LOG_JOB_KIND, "s-zod", "a1"),
		});
		expect(tier3Requests).toHaveLength(3);
		expect(tier3Requests[2]?.responseFormat).toBe("json_object");
		expect(store.getSceneLog("a1")?.present).toEqual(["角色01", "白鸦"]);
	});

	it("精简 scene_archive 省略无关字段且 scene-prefilter 取消 140 字符阈值不误击穿中文长段纯对话", () => {
		const slimSchema = zodToStrictJsonSchema(
			buildSceneArchiveZodSchema({
				activeEntities: ["林雪", "沈墨"],
				includeInformed: false,
				includeClues: false,
			}),
		);
		const slimProps = slimSchema.properties as Record<string, unknown>;
		expect(slimProps.informed).toBeUndefined();
		expect(slimProps.cluesOpened).toBeUndefined();
		expect(slimProps.cluesClosed).toBeUndefined();
		expect(slimProps.newEntity).toBeDefined();

		const { store } = openTempStore();
		store.createStory({ id: "s-pre", title: "中文长段预筛" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-pre",
			parentId: null,
			role: "assistant",
			raw: "林雪坐在茶桌前。",
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-pre",
			beat: "开场",
			present: ["林雪"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-pre",
			parentId: a1.id,
			role: "user",
			raw: "我静静听她说完。",
		});
		// > 220 字真实中文长段纯氛围心理与对话（无硬事实位移/物品/伤势/新人物）
		const longProse =
			"林雪垂下眼睫，指尖在青瓷茶杯温热的边缘轻轻摩挲了一圈，仿佛在斟酌措辞。窗外海风一阵阵拂过木格，带起几缕咸湿的凉意，茶烟缓缓散开又聚拢。她轻声笑道：「其实很多事并不像表面看起来那么紧绷，有时候人只是被自己的念头困住了罢了。风浪总有平息的一刻，茶凉了再续一盏便是，不必急着在今夜把所有心事都翻个底朝天。你我难得偷得片刻清闲，不如先听听潮声，等心静下来再细聊也不迟。」话音落下，远处灯火微明，四周再度归于柔和而绵长的宁静。";
		expect(longProse.length).toBeGreaterThan(200);
		const a2 = store.appendNode({
			id: "a2",
			storyId: "s-pre",
			parentId: u1.id,
			role: "assistant",
			raw: longProse,
		});

		const pre = runScenePrefilter({
			store,
			storyId: "s-pre",
			nodeId: a2.id,
			raw: a2.raw,
			sceneStarts: false,
			lastPlayerRaw: u1.raw,
			parts: { options: false, events: false, will: false },
		});
		expect(pre.shouldSkipLlm).toBe(true);
		expect(pre.carriedPresent).toEqual(["林雪"]);
	});
});

describe("S2-4：正向认知隔离投影（epistemic.ts 零粉红大象 + 秘密块零不知情者姓名）", () => {
	it("拆分为在场者局部认知块与仅知情者秘密块，硬清除负向措辞并屏蔽全部不知情者姓名", () => {
		const projection = projectPositiveEpistemicBlocks(
			[
				{
					id: "sec-poison",
					text: "林雪把无色安眠药滴进了沈墨的茶杯，沈墨并不知道，阿宁毫不知情",
					knowers: ["林雪"],
					mistakenBeliefs: {
						沈墨: "以为杯里只是普通的陈年红茶，沈墨不知道下了药",
						阿宁: "相信林雪只是出于善意端来热茶",
						远客: "远客 unaware 且以为茶馆已打烊",
					},
					acquisition: "direct",
				},
			],
			{
				presentActors: ["林雪", "沈墨", "阿宁"],
				allActors: ["林雪", "沈墨", "阿宁", "远客"],
			},
		);

		expect(projection.localBeliefBlock).not.toBeNull();
		expect(projection.knowerSecretBlock).not.toBeNull();

		// 块 1：仅含在场者正向局部认知，不含远客，绝无粉红大象，绝无秘密真相
		const localBlock = projection.localBeliefBlock ?? "";
		expect(localBlock).toContain("【在场者局部认知】");
		expect(localBlock).toContain(
			"沈墨 当前认为：「以为杯里只是普通的陈年红茶」",
		);
		expect(localBlock).toContain(
			"阿宁 当前认为：「相信林雪只是出于善意端来热茶」",
		);
		expect(localBlock).not.toContain("远客");
		expect(localBlock).not.toContain("无色安眠药");
		expect(containsNegativeEpistemicPhrase(localBlock)).toBe(false);

		// 块 2：仅知情者秘密块，硬禁出现任何不知情者姓名，绝无粉红大象
		const secretBlock = projection.knowerSecretBlock ?? "";
		expect(secretBlock).toContain("【仅知情者秘密】");
		expect(secretBlock).toContain("仅知情者：林雪");
		expect(secretBlock).not.toContain("沈墨");
		expect(secretBlock).not.toContain("阿宁");
		expect(secretBlock).not.toContain("远客");
		expect(containsNegativeEpistemicPhrase(secretBlock)).toBe(false);

		// formatKnowerOnlySecretLine 单独调用同样硬屏蔽不知情者姓名
		const singleLine = formatKnowerOnlySecretLine(
			{
				text: "真地图由林雪藏起，沈墨不知情",
				knowers: ["林雪"],
				mistakenBeliefs: { 沈墨: "以为地图被烧毁" },
			},
			{ allActors: ["林雪", "沈墨"] },
		);
		expect(singleLine).not.toContain("沈墨");
		expect(containsNegativeEpistemicPhrase(singleLine)).toBe(false);
	});
});

describe("S2-5：L2 真实 FTS5（trigram + CJK bigram，禁 Intl.Segmenter）+ 向量 RRF 混合召回", () => {
	it("精准召回 2 字中文虚构专名（林雪/沈墨/雾港），并支持向量 RRF 语义融合与严格零 Intl.Segmenter", async () => {
		const retrievalCode = readFileSync(
			resolve(
				process.cwd(),
				"packages/core/src/memory/world-codex-retrieval.ts",
			),
			"utf8",
		);
		const ftsCode = readFileSync(
			resolve(process.cwd(), "packages/core/src/memory/world-codex-fts.ts"),
			"utf8",
		);
		expect(retrievalCode).not.toContain("Intl.Segmenter");
		expect(ftsCode).not.toContain("Intl.Segmenter");
		expect(ftsCode).toContain("codex_l2_fts_bigram");
		expect(ftsCode).toContain("tokenize = 'trigram'");

		const { store } = openTempStore();
		store.createStory({ id: "s-l2", title: "雾港图谱" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-l2",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});

		const lin = store.upsertEntity({
			storyId: "s-l2",
			kind: "character",
			name: "林雪",
			source: "manual",
		});
		const shen = store.upsertEntity({
			storyId: "s-l2",
			kind: "character",
			name: "沈墨",
			source: "manual",
		});
		const wugang = store.upsertEntity({
			storyId: "s-l2",
			kind: "location",
			name: "雾港",
			source: "manual",
		});

		store.upsertEntityProfile({
			entityId: lin.id,
			storyId: "s-l2",
			roleInStory: "supporting",
			summary: "守灯人",
			deepProfile: "林雪暗中保管着旧海关的青铜印信。",
		});
		store.upsertEntityProfile({
			entityId: shen.id,
			storyId: "s-l2",
			roleInStory: "supporting",
			summary: "船医",
			deepProfile: "沈墨曾在风暴夜救下失忆水手。",
		});
		store.upsertEntityProfile({
			entityId: wugang.id,
			storyId: "s-l2",
			roleInStory: "background",
			summary: "海港",
			deepProfile: "雾港地下暗渠直通潮汐钟塔。",
		});
		store.upsertOpenThread({
			storyId: "s-l2",
			title: "雾港灯塔底层的神秘暗号",
			status: "open",
			entityIds: [wugang.id],
		});

		// 2 字中文专名精确召回（trigram 对 2 字返回 null，完全依赖真实 FTS5 CJK bigram 索引）
		const hitLin = recallCodexL2Fallback(store, "s-l2", a1.id, "林雪", {
			excludedEntityIds: new Set(),
		});
		expect(hitLin?.text).toContain("林雪暗中保管着旧海关的青铜印信");
		expect(hitLin?.text).not.toContain("沈墨曾在风暴夜");

		const hitShen = recallCodexL2Fallback(store, "s-l2", a1.id, "沈墨", {
			excludedEntityIds: new Set(),
		});
		expect(hitShen?.text).toContain("沈墨曾在风暴夜救下失忆水手");

		const hitWugang = recallCodexL2Fallback(store, "s-l2", a1.id, "雾港", {
			excludedEntityIds: new Set(),
		});
		expect(hitWugang?.text).toContain("雾港地下暗渠直通潮汐钟塔");
		expect(hitWugang?.text).toContain("雾港灯塔底层的神秘暗号");

		// 向量 RRF 混合召回：查询与正文零字面重叠，依赖 EmbeddingClient 向量路召回沈墨
		const mockEmbedder: EmbeddingClient = {
			dimensions: 3,
			model: "mock-embed",
			async embed(texts) {
				return texts.map((t) => {
					if (t.includes("救死扶伤") || t.includes("船医")) {
						return new Float32Array([0, 1, 0]);
					}
					if (t.includes("印信")) return new Float32Array([1, 0, 0]);
					return new Float32Array([0, 0, 1]);
				});
			},
		};
		const hitVec = await recallCodexL2Hybrid(
			store,
			"s-l2",
			a1.id,
			"寻找擅长救死扶伤的大夫",
			{
				excludedEntityIds: new Set(),
				embedder: mockEmbedder,
			},
		);
		expect(hitVec?.text).toContain("沈墨曾在风暴夜救下失忆水手");
	});
});
