import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
	CasConflictError,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type StoryStore,
	createDefaultBackgroundJobRegistry,
	drainBackgroundJobs,
	isCasConflictError,
	isReplayConflictError,
	readBackgroundBudgetSnapshot,
	readBackgroundHealth,
	recomputeBackgroundFromNode,
	replayBackgroundFromNode,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function okResult(text: string): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-bg",
		channel: "fake-ch",
		usage: {
			promptTokens: 20,
			completionTokens: 10,
			totalTokens: 30,
			reasoningTokens: 0,
			cachedTokens: 0,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: { text, reasoning: "" },
	};
}

function seedReplayStory(
	store: StoryStore,
	storyId = "s1",
): {
	readonly n1: string;
	readonly n2: string;
	readonly n3: string;
} {
	store.createStory({ id: storyId, title: "重放测试故事" });
	store.updateStorySettings(storyId, {
		sceneLogEnabled: false,
		featureSwitches: { scribe: false },
	});
	const n1 = store.appendNode({
		id: `${storyId}-n1`,
		storyId,
		parentId: null,
		role: "assistant",
		raw: "林晚走进雨夜中的旧钟楼。",
	}).id;
	const n2 = store.appendNode({
		id: `${storyId}-n2`,
		storyId,
		parentId: n1,
		role: "assistant",
		raw: "她从柜台底下摸出一枚铜钥匙。",
	}).id;
	const n3 = store.appendNode({
		id: `${storyId}-n3`,
		storyId,
		parentId: n2,
		role: "assistant",
		raw: "钟声在午夜敲响了第一下。",
	}).id;
	return { n1, n2, n3 };
}

function seedLegacySettlementAndEvent(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	hp: number,
	text: string,
): void {
	store.appendStateDiffs([
		{
			storyId,
			nodeId,
			path: ["mvu", "hp"],
			op: "set",
			value: hp,
			reason: "初始结算",
			source: "settler",
		},
	]);
	store.recordLedgerSettlement({
		storyId,
		nodeId,
		source: "settler",
		addedCount: 1,
		repairs: [],
	});
	store.recordEventExtractions({
		storyId,
		nodeIds: [nodeId],
		events: [
			{
				storyId,
				sourceNodeId: nodeId,
				ordinal: 0,
				text,
				importance: 0.7,
				participants: ["林晚"],
				knowers: ["*"],
				storyTime: null,
				location: "钟楼",
				source: "events",
			},
		],
	});
}

function readRawEventRows(
	dbPath: string,
	storyId: string,
): readonly {
	readonly id: string;
	readonly source_node_id: string;
	readonly text: string;
	readonly replay_generation: number;
}[] {
	const raw = new Database(dbPath, { readonly: true });
	try {
		return raw
			.prepare(
				`SELECT id, source_node_id, text, replay_generation
				FROM memory_events
				WHERE story_id = ?
				ORDER BY id ASC`,
			)
			.all(storyId) as readonly {
			readonly id: string;
			readonly source_node_id: string;
			readonly text: string;
			readonly replay_generation: number;
		}[];
	} finally {
		raw.close();
	}
}

describe("P1a/06：后台确定性重算与从节点重放（ADD-only 代次隔离 + I4）", () => {
	it("0-LLM 确定性重算重建 N..head 快照并严格拦截违背祖先 player_edits 锁的写入", () => {
		const { store } = openTempStore();
		const { n1, n2, n3 } = seedReplayStory(store);

		// 祖先 n1 写入锁定的玩家 state edit：["mvu", "hp"] = 50
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: n1,
			kind: "state",
			target: JSON.stringify(["mvu", "hp"]),
			value: 50,
			locked: true,
			source: "player",
		});
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: n1,
				path: ["mvu", "hp"],
				op: "set",
				value: 50,
				reason: "玩家锁定生命值",
				source: "player",
			},
		]);
		// n2 上有违背锁定的 model 写入与未锁定的 mp 写入
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: n2,
				path: ["mvu", "hp"],
				op: "set",
				value: 10,
				reason: "旧后台越权改生命",
				source: "model",
			},
			{
				storyId: "s1",
				nodeId: n2,
				path: ["mvu", "mp"],
				op: "set",
				value: 80,
				reason: "旧后台更新法力",
				source: "model",
			},
		]);
		// 污染 n2/n3 的持久化快照，确保重算真正从头重建
		store.saveStateSnapshot(n2, "s1", { mvu: { hp: 999, mp: 1 } });
		store.saveStateSnapshot(n3, "s1", { mvu: { hp: 999, mp: 1 } });

		const result = recomputeBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
		});

		expect(result.status).toBe("committed");
		expect(result.mode).toBe("deterministic");
		expect(result.recomputedNodes).toBe(3);
		expect(store.getStateSnapshot(n3).state).toEqual({
			mvu: { hp: 50, mp: 80 },
		});
		// 违背玩家锁的 model diff 已被移除且记录到 rejection
		expect(store.getStateDiffs(n2).map((diff) => diff.path)).toEqual([
			["mvu", "mp"],
		]);
		expect(
			store.listMemoryRejections("s1").filter((item) => item.nodeId === n2)
				.length,
		).toBeGreaterThan(0);
	});

	it("N-LLM 重放中途失败时保留旧代次读取不被 staging/failed 污染，并暴露红灯失败楼层", async () => {
		const { store, path } = openTempStore();
		const { n1, n2, n3 } = seedReplayStory(store);
		seedLegacySettlementAndEvent(store, "s1", n1, 100, "旧代次事件1");
		seedLegacySettlementAndEvent(store, "s1", n2, 95, "旧代次事件2");
		seedLegacySettlementAndEvent(store, "s1", n3, 90, "旧代次事件3");

		let nodeCallIndex = 0;
		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				const userPrompt = request.messages.at(-1)?.content ?? "";
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (userPrompt.includes(`id="${n2}"`)) {
					if (!isSettle) {
						throw new Error(
							"模型 bg-test 的所有渠道都失败了：ch1：429 rate_limit",
						);
					}
					return okResult(
						JSON.stringify([
							{
								nodeId: n2,
								diffs: [
									{
										path: ["mvu", "hp"],
										op: "set",
										value: 44,
										confidence: 0.9,
										reason: "重放中第2楼写入（未提交前应不可见）",
									},
								],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				nodeCallIndex += 1;
				if (isSettle) {
					return okResult(
						JSON.stringify([
							{
								nodeId: n1,
								diffs: [
									{
										path: ["mvu", "hp"],
										op: "set",
										value: 77,
										confidence: 0.9,
										reason: "重放中第1楼写入",
									},
								],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				return okResult(
					JSON.stringify([
						{
							nodeId: n1,
							events: [
								{
									text: "暂存代次事件1（不应污染未提交前读视图）",
									participants: ["林晚"],
									knowers: ["*"],
									importance: 0.8,
									quote: "林晚走进雨夜中的旧钟楼。",
								},
							],
						},
					]),
				);
			},
		};

		const result = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
			client,
		});

		expect(nodeCallIndex).toBe(2);
		expect(result.status).toBe("failed");
		expect(result.failedNodeId).toBe(n2);
		expect(result.error).toContain("429");

		// 已提交读视图仍只见到第 0 代次的数据，绝不混入 failed/staging 行
		expect(store.getStateSnapshot(n3).state).toEqual({ mvu: { hp: 90 } });
		expect(store.getEventsForPath(n3).map((event) => event.text)).toEqual([
			"旧代次事件1",
			"旧代次事件2",
			"旧代次事件3",
		]);
		// 原始 memory_events 第 0 代次行完整保留且未篡改
		const rawRows = readRawEventRows(path, "s1");
		expect(
			rawRows.some(
				(row) => row.replay_generation === 0 && row.text === "旧代次事件1",
			),
		).toBe(true);

		const health = readBackgroundHealth(store, "s1");
		expect(health.light).toBe("red");
		expect(health.failedNodeId).toBe(n2);
		expect(health.failedFloorNo).toBe(2);
		expect(health.activeReplay?.status).toBe("failed");
	});

	it("N-LLM 重放原子转正后抑制旧代次（含 0 产出楼层），并绝不 UPDATE/DELETE memory_events", async () => {
		const { store, path } = openTempStore();
		const { n1, n2, n3 } = seedReplayStory(store);
		seedLegacySettlementAndEvent(store, "s1", n1, 100, "第1楼保留事件");
		seedLegacySettlementAndEvent(
			store,
			"s1",
			n2,
			60,
			"第2楼旧事件（重放后应归零隐藏）",
		);
		seedLegacySettlementAndEvent(store, "s1", n3, 50, "第3楼旧事件");

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				const userPrompt = request.messages.at(-1)?.content ?? "";
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (userPrompt.includes(`id="${n2}"`)) {
					if (isSettle) {
						return okResult(
							JSON.stringify([
								{
									nodeId: n2,
									diffs: [],
									conflicts: [],
									beatCompleted: false,
								},
							]),
						);
					}
					// n2 重放返回 0 个事件！
					return okResult("[]");
				}
				// n3
				if (isSettle) {
					return okResult(
						JSON.stringify([
							{
								nodeId: n3,
								diffs: [
									{
										path: ["character", "林晚", "status"],
										op: "set",
										value: "重放新状态",
										confidence: 0.9,
										reason: "重放新状态",
									},
								],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				return okResult(
					JSON.stringify([
						{
							nodeId: n3,
							events: [
								{
									text: "第3楼重放新事件",
									participants: ["林晚"],
									knowers: ["*"],
									importance: 0.9,
									quote: "钟声在午夜敲响了第一下。",
								},
							],
						},
					]),
				);
			},
		};

		const result = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n2,
			client,
		});

		expect(result.status).toBe("committed");
		expect(result.replayGeneration).toBeGreaterThan(0);
		expect(result.recomputedNodes).toBe(2);

		// n1 未重放仍可见；n2 0 产出被 replay_run_nodes 屏蔽；n3 显示新代次
		expect(store.getEventsForPath(n3).map((event) => event.text)).toEqual([
			"第1楼保留事件",
			"第3楼重放新事件",
		]);
		expect(store.getEventsForNode(n2)).toEqual([]);
		expect(store.getStateDiffs(n2)).toEqual([]);
		expect(store.getStateSnapshot(n3).state).toEqual({
			mvu: { hp: 100 },
			character: { 林晚: { status: "重放新状态" } },
		});

		// 物理检查 memory_events 表：旧行全部原样保留（ADD-only / I4）
		const rawRows = readRawEventRows(path, "s1");
		expect(
			rawRows.some(
				(row) =>
					row.replay_generation === 0 &&
					row.text === "第2楼旧事件（重放后应归零隐藏）",
			),
		).toBe(true);
		expect(
			rawRows.some(
				(row) =>
					row.replay_generation === result.replayGeneration &&
					row.text === "第3楼重放新事件",
			),
		).toBe(true);

		// 重放属于 exempt_replay 独立预算，不挤占常规 2N 配额
		const budget = readBackgroundBudgetSnapshot(store, "s1");
		expect(budget.regularUsed).toBe(0);
		expect(budget.exemptUsed.replay).toBe(4);
	});

	it("重放期间发生 head CAS 冲突时放弃提交并把 run 标为 failed", async () => {
		const { store } = openTempStore();
		const { n1, n2, n3 } = seedReplayStory(store);

		let insertedExtra = false;
		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (isSettle) {
					const targetNodeId = (
						request.messages.at(-1)?.content ?? ""
					).includes(`id="${n3}"`)
						? n3
						: n2;
					return okResult(
						JSON.stringify([
							{
								nodeId: targetNodeId,
								diffs: [],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				// 在 LLM 执行途中切换/追加节点，制造 head CAS 变化
				if (!insertedExtra) {
					insertedExtra = true;
					store.appendNode({
						id: "s1-extra",
						storyId: "s1",
						parentId: n3,
						role: "user",
						raw: "并发插入楼层",
					});
				}
				return okResult("[]");
			},
		};

		await expect(
			replayBackgroundFromNode({
				store,
				storyId: "s1",
				startNodeId: n2,
				client,
			}),
		).rejects.toSatisfy(isCasConflictError);

		const runs = store.listReplayRuns("s1");
		expect(runs[0]?.status).toBe("failed");
		expect(store.getHead("s1")?.id).toBe("s1-extra");
		// 验证前驱校验也能直接抛 CasConflictError
		expect(() =>
			recomputeBackgroundFromNode({
				store,
				storyId: "s1",
				startNodeId: n1,
				expectedHeadId: n2,
			}),
		).toThrow(CasConflictError);
	});

	it("同一故事已有 staging 重放时拒绝并发重放，且重放祖先节点会把旁支标黄并在旁支重放后清除", async () => {
		const { store } = openTempStore();
		const { n1, n2, n3 } = seedReplayStory(store);
		// 从 n1 分叉出旁支 b1
		const b1 = store.appendNode({
			id: "s1-branch-b1",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "林晚转身走上了另一段楼梯。",
		}).id;
		// 切回主分支 n3
		store.setHead("s1", n3);

		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		let holdOnce = true;
		const settleNodeFor = (prompt: string): string => {
			if (prompt.includes(`id="${b1}"`)) return b1;
			if (prompt.includes(`id="${n3}"`)) return n3;
			if (prompt.includes(`id="${n2}"`)) return n2;
			return n1;
		};

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (holdOnce) {
					holdOnce = false;
					started.resolve();
					await gate.promise;
				}
				if (isSettle) {
					const nodeId = settleNodeFor(request.messages.at(-1)?.content ?? "");
					return okResult(
						JSON.stringify([
							{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		const quickClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				if ((request.messages[0]?.content ?? "").includes("结算器")) {
					const pathNode = settleNodeFor(
						request.messages.at(-1)?.content ?? "",
					);
					return okResult(
						JSON.stringify([
							{
								nodeId: pathNode,
								diffs: [],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				return okResult("[]");
			},
		};

		const inFlight = replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
			client,
		});
		await started.promise;

		await expect(
			replayBackgroundFromNode({
				store,
				storyId: "s1",
				startNodeId: n1,
				client: quickClient,
			}),
		).rejects.toSatisfy(isReplayConflictError);

		gate.resolve();
		const committed = await inFlight;
		expect(committed.status).toBe("committed");
		expect(committed.staleBranchHeadIds).toEqual([b1]);

		const yellowHealth = readBackgroundHealth(store, "s1");
		expect(yellowHealth.light).toBe("yellow");
		expect(yellowHealth.staleBranches.map((item) => item.branchHeadId)).toEqual(
			[b1],
		);

		// 切到旁支 b1 并从分叉后第一楼 b1 重放，应清除 b1 的 stale 标记并恢复绿灯
		store.setHead("s1", b1);
		const branchCommitted = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: b1,
			client: quickClient,
		});
		expect(branchCommitted.status).toBe("committed");
		const greenHealth = readBackgroundHealth(store, "s1");
		expect(greenHealth.staleBranches).toEqual([]);
		expect(greenHealth.light).toBe("green");
	});

	it("单楼任务失败与 3 次连续失败暂停在 N-LLM 重放成功后恢复绿灯（0-LLM 不误消失败）", async () => {
		const { store } = openTempStore();
		const { n1, n2, n3 } = seedReplayStory(store);

		// 1. 先让 n1 正常完成，第 2 楼任务失败 -> 红灯
		store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["settle"],
			conditions: { settle: "settled" },
		});
		const settleJobs = store.listBackgroundJobs({
			storyId: "s1",
			kinds: ["settle"],
		});
		const floor1Job = settleJobs.find((item) => item.nodeId === n1);
		const floor2Job = settleJobs.find((item) => item.nodeId === n2);
		const floor3Job = settleJobs.find((item) => item.nodeId === n3);
		if (
			floor1Job === undefined ||
			floor2Job === undefined ||
			floor3Job === undefined
		) {
			throw new Error("后台 settle 任务不存在");
		}
		store.startBackgroundJob(floor1Job.id);
		store.finishBackgroundJob(floor1Job.id);
		store.startBackgroundJob(floor3Job.id);
		store.finishBackgroundJob(floor3Job.id);
		store.startBackgroundJob(floor2Job.id);
		store.failBackgroundJob(floor2Job.id, {
			error: "模拟结算失败",
			maxAttempts: 1,
		});
		const singleRed = readBackgroundHealth(store, "s1");
		expect(singleRed.light).toBe("red");
		expect(singleRed.failedNodeId).toBe(n2);
		expect(singleRed.error).toContain("模拟结算失败");

		// 0-LLM 重算不得误清除尚未重放的 LLM 失败
		recomputeBackgroundFromNode({ store, storyId: "s1", startNodeId: n1 });
		const stillRed = readBackgroundHealth(store, "s1");
		expect(stillRed.light).toBe("red");
		expect(stillRed.failedNodeId).toBe(n2);

		const okClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				if ((request.messages[0]?.content ?? "").includes("结算器")) {
					const prompt = request.messages.at(-1)?.content ?? "";
					const target = prompt.includes(`id="${n3}"`)
						? n3
						: prompt.includes(`id="${n2}"`)
							? n2
							: n1;
					return okResult(
						JSON.stringify([
							{
								nodeId: target,
								diffs: [],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				return okResult("[]");
			},
		};

		const recoveredSingle = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n2,
			client: okClient,
		});
		expect(recoveredSingle.status).toBe("committed");
		const greenAfterSingle = readBackgroundHealth(store, "s1");
		expect(greenAfterSingle.light).toBe("green");
		expect(greenAfterSingle.failedNodeId).toBeNull();
		expect(greenAfterSingle.error).toBeNull();

		// 2. 连续 3 次渠道失败触发暂停（paused=true, light=red）-> N-LLM 重放恢复绿灯
		const channelErr =
			"模型 deepseek/v4 的所有渠道都失败了：bg：429 rate_limit";
		for (const nodeId of [n1, n2, n3]) {
			const jobs = store.enqueueMissingBackgroundJobs({
				storyId: "s1",
				kinds: ["events"],
				conditions: { events: "settled" },
			});
			const target =
				jobs.find((item) => item.nodeId === nodeId) ??
				store
					.listBackgroundJobs({ storyId: "s1", kinds: ["events"] })
					.find((item) => item.nodeId === nodeId);
			if (target === undefined) throw new Error("events 任务入队失败");
			store.startBackgroundJob(target.id);
			store.failBackgroundJob(target.id, { error: channelErr, maxAttempts: 1 });
		}
		const pausedRed = readBackgroundHealth(store, "s1");
		expect(pausedRed.paused).toBe(true);
		expect(pausedRed.failures).toBe(3);
		expect(pausedRed.light).toBe("red");

		const recoveredPaused = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
			client: okClient,
		});
		expect(recoveredPaused.status).toBe("committed");
		const greenAfterPause = readBackgroundHealth(store, "s1");
		expect(greenAfterPause.paused).toBe(false);
		expect(greenAfterPause.failures).toBe(0);
		expect(greenAfterPause.light).toBe("green");
		expect(greenAfterPause.failedNodeId).toBeNull();
		expect(greenAfterPause.error).toBeNull();
	});

	it("未达暂停阈值的旧渠道失败与活跃重放失败共存时，优先并一致返回重放失败详情", async () => {
		const { store } = openTempStore();
		const { n1, n2 } = seedReplayStory(store);

		// 1 条未触发暂停的故事级渠道失败
		const [earlier] = store.enqueueStoryBackgroundJobs({
			storyId: "s1",
			kinds: ["opening"],
		});
		if (earlier === undefined) throw new Error("故事任务入队失败");
		store.startBackgroundJob(earlier.id);
		store.failBackgroundJob(earlier.id, {
			error: "模型 deepseek/v4 的所有渠道都失败了：bg：402 quota",
			maxAttempts: 1,
		});

		const failOnN2: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				const prompt = request.messages.at(-1)?.content ?? "";
				if (prompt.includes(`id="${n2}"`)) {
					throw new Error(
						"模型 bg-replay 的所有渠道都失败了：ch2：503 unavailable",
					);
				}
				if ((request.messages[0]?.content ?? "").includes("结算器")) {
					return okResult(
						JSON.stringify([
							{
								nodeId: n1,
								diffs: [],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				return okResult("[]");
			},
		};

		const failedReplay = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
			client: failOnN2,
		});
		expect(failedReplay.status).toBe("failed");

		const health = readBackgroundHealth(store, "s1");
		expect(health.light).toBe("red");
		expect(health.paused).toBe(false);
		expect(health.failedNodeId).toBe(n2);
		expect(health.failedFloorNo).toBe(2);
		expect(health.kind).toBe("replay");
		expect(health.error).toContain("503 unavailable");
		expect(health.error).not.toContain("402 quota");
		expect(health.at).toBe(health.activeReplay?.createdAt);
	});

	it("旁支推进后重放、跨越中间 user 节点重放均能清除 stale 且不引发双分支乒乓", async () => {
		const { store } = openTempStore();
		const { n1, n3 } = seedReplayStory(store);
		// 旁支 1：n1 -> b1（后续会推进为 b1 -> b2）
		const b1 = store.appendNode({
			id: "s1-adv-b1",
			storyId: "s1",
			parentId: n1,
			role: "assistant",
			raw: "她推开了左边的侧门。",
		}).id;
		// 旁支 2：n1 -> u_b1 (user) -> a_b1 (assistant)
		const uB1 = store.appendNode({
			id: "s1-user-ub1",
			storyId: "s1",
			parentId: n1,
			role: "user",
			raw: "我要先检查地毯下方。",
		}).id;
		const aB1 = store.appendNode({
			id: "s1-asst-ab1",
			storyId: "s1",
			parentId: uB1,
			role: "assistant",
			raw: "地毯下露出一条通往地下室的梯子。",
		}).id;
		store.setHead("s1", n3);

		const okClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				if ((request.messages[0]?.content ?? "").includes("结算器")) {
					const prompt = request.messages.at(-1)?.content ?? "";
					const match = /id="([^"]+)"/.exec(prompt);
					const nodeId = match?.[1] ?? n1;
					return okResult(
						JSON.stringify([
							{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		// 主分支从共享祖先 n1 重放 -> 两个旁支均标黄
		const mainReplay = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
			client: okClient,
		});
		expect([...mainReplay.staleBranchHeadIds].sort()).toEqual([aB1, b1].sort());

		const mainHealth = readBackgroundHealth(store, "s1");
		const mainEntryB1 = mainHealth.staleBranches.find(
			(item) => item.branchHeadId === b1,
		);
		expect(mainEntryB1?.onCurrentBranch).toBe(false);
		expect(mainEntryB1?.branchStartNodeId).toBe(b1);
		const mainEntryAB1 = mainHealth.staleBranches.find(
			(item) => item.branchHeadId === aB1,
		);
		expect(mainEntryAB1?.onCurrentBranch).toBe(false);
		expect(mainEntryAB1?.branchStartNodeId).toBe(uB1);

		// 切到 b1 后推进一轮 b2（Finding 4），再从 branchStartNodeId (b1) 重放
		store.setHead("s1", b1);
		const b2 = store.appendNode({
			id: "s1-adv-b2",
			storyId: "s1",
			parentId: b1,
			role: "assistant",
			raw: "门后是一间堆满发条的工坊。",
		}).id;
		const b2Health = readBackgroundHealth(store, "s1");
		const b2Entry = b2Health.staleBranches.find(
			(item) => item.branchHeadId === b1,
		);
		expect(b2Entry?.onCurrentBranch).toBe(true);
		expect(b2Entry?.branchStartNodeId).toBe(b1);

		const b2Replay = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: b2Entry?.branchStartNodeId ?? b1,
			client: okClient,
		});
		expect(b2Replay.status).toBe("committed");
		// 不应反向把主分支 n3 标黄，且 b1 的 stale 已清除
		expect(b2Replay.staleBranchHeadIds).toEqual([]);
		expect(
			readBackgroundHealth(store, "s1").staleBranches.map(
				(item) => item.branchHeadId,
			),
		).toEqual([aB1]);

		// 切到 n1 -> u_b1 -> a_b1 并直接从 a_b1 重放（跳过中间 user 节点 u_b1，Challenger caveat）
		store.setHead("s1", aB1);
		expect(
			readBackgroundHealth(store, "s1").staleBranches[0]?.onCurrentBranch,
		).toBe(true);
		const ab1Replay = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: aB1,
			client: okClient,
		});
		expect(ab1Replay.status).toBe("committed");
		expect(ab1Replay.staleBranchHeadIds).toEqual([]);

		// 切回主分支与 b2，全程绿灯，无乒乓
		const finalHealthOnAB1 = readBackgroundHealth(store, "s1");
		expect(finalHealthOnAB1.staleBranches).toEqual([]);
		expect(finalHealthOnAB1.light).toBe("green");
		store.setHead("s1", b2);
		expect(readBackgroundHealth(store, "s1").light).toBe("green");
		store.setHead("s1", n3);
		expect(readBackgroundHealth(store, "s1").light).toBe("green");

		// 负例：中间隔着 assistant 节点时不得误清 stale
		store.setHead("s1", b2);
		store.setHead("s1", n3);
		await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: n1,
			client: okClient,
		});
		store.setHead("s1", b2);
		// 从 b2 开始重放（跳过了 b1 这个 assistant 节点）不能清除 b2 的 stale
		await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: b2,
			client: okClient,
		});
		expect(
			readBackgroundHealth(store, "s1").staleBranches.some(
				(item) => item.branchHeadId === b2,
			),
		).toBe(true);
	});

	it("user -> assistant -> user -> assistant 时间线经 drainBackgroundJobs 失败后，全量重放保留 user 节点 player diff 并恢复绿灯", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "多角色重放恢复测试" });
		store.updateStorySettings("s1", {
			sceneLogEnabled: false,
			featureSwitches: { scribe: false },
		});
		const u1 = store.appendNode({
			id: "s1-u1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "我推开旧钟楼的大门。",
		}).id;
		const a1 = store.appendNode({
			id: "s1-a1",
			storyId: "s1",
			parentId: u1,
			role: "assistant",
			raw: "门轴发出干涩的吱呀声，灰尘扑面而来。",
		}).id;
		const u2 = store.appendNode({
			id: "s1-u2",
			storyId: "s1",
			parentId: a1,
			role: "user",
			raw: "我点亮手中的油灯照向楼梯。",
		}).id;
		const a2 = store.appendNode({
			id: "s1-a2",
			storyId: "s1",
			parentId: u2,
			role: "assistant",
			raw: "昏黄的光线里，石阶上留着湿漉漉的脚印。",
		}).id;

		// u1 上的 player diff（gen = 0）必须在 skipLlm 重放后完整保留
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: u1,
			kind: "state",
			target: JSON.stringify(["ledger", "gold"]),
			value: 100,
			locked: true,
			source: "player",
		});
		store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: u1,
				path: ["ledger", "gold"],
				op: "set",
				value: 100,
				reason: "玩家初始携带金币",
				source: "player",
			},
		]);

		const failingClient: LlmClient = {
			async complete(): Promise<LlmResult> {
				throw new Error(
					"模型 deepseek/v4 的所有渠道都失败了：bg：429 rate_limit",
				);
			},
		};
		const registry = createDefaultBackgroundJobRegistry();
		const drained = await drainBackgroundJobs({
			store,
			registry,
			client: failingClient,
			storyId: "s1",
			kinds: ["events"],
			maxAttempts: 1,
			sessionEnded: true,
		});
		expect(
			drained.runs.some((run) => run.nodeId === u1 && run.status === "failed"),
		).toBe(true);
		expect(
			drained.runs.some((run) => run.nodeId === u2 && run.status === "failed"),
		).toBe(true);

		const redHealth = readBackgroundHealth(store, "s1");
		expect(redHealth.light).toBe("red");
		expect([u1, u2]).toContain(redHealth.failedNodeId);
		expect(store.getStateDiffs(u1).map((diff) => diff.value)).toEqual([100]);

		const okClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				if ((request.messages[0]?.content ?? "").includes("结算器")) {
					const prompt = request.messages.at(-1)?.content ?? "";
					const nodeId = prompt.includes(`id="${a2}"`) ? a2 : a1;
					return okResult(
						JSON.stringify([
							{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		const replayed = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: u1,
			client: okClient,
		});
		expect(replayed.status).toBe("committed");
		// u1 的 gen = 0 player diff 仍然正常读取并参与快照计算
		expect(store.getStateDiffs(u1).map((diff) => diff.value)).toEqual([100]);
		expect(store.getStateSnapshot(a2).state).toEqual({
			ledger: { gold: 100 },
		});

		const greenHealth = readBackgroundHealth(store, "s1");
		expect(greenHealth.light).toBe("green");
		expect(greenHealth.paused).toBe(false);
		expect(greenHealth.failures).toBe(0);
		expect(greenHealth.failedNodeId).toBeNull();
		expect(greenHealth.error).toBeNull();
	});

	it("user 节点中止导致 replay_runs 失败后，再次从该 user 节点重放可清除 failed 并恢复绿灯", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "user 节点重放中止恢复测试" });
		store.updateStorySettings("s1", {
			sceneLogEnabled: false,
			featureSwitches: { scribe: false },
		});
		const u1 = store.appendNode({
			id: "s1-u1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "我想先查看桌面上的信件。",
		}).id;
		const a1 = store.appendNode({
			id: "s1-a1",
			storyId: "s1",
			parentId: u1,
			role: "assistant",
			raw: "信封没有封口，里面夹着一张褪色的车票。",
		}).id;

		const okClient: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				if ((request.messages[0]?.content ?? "").includes("结算器")) {
					return okResult(
						JSON.stringify([
							{ nodeId: a1, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		const ac = new AbortController();
		ac.abort();
		const aborted = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: u1,
			client: okClient,
			signal: ac.signal,
		});
		expect(aborted.status).toBe("failed");
		expect(aborted.failedNodeId).toBe(u1);

		const redHealth = readBackgroundHealth(store, "s1");
		expect(redHealth.light).toBe("red");
		expect(redHealth.failedNodeId).toBe(u1);
		expect(redHealth.activeReplay?.status).toBe("failed");
		expect(redHealth.activeReplay?.failedNodeId).toBe(u1);

		const recovered = await replayBackgroundFromNode({
			store,
			storyId: "s1",
			startNodeId: u1,
			client: okClient,
		});
		expect(recovered.status).toBe("committed");

		const greenHealth = readBackgroundHealth(store, "s1");
		expect(greenHealth.light).toBe("green");
		expect(greenHealth.failedNodeId).toBeNull();
		expect(greenHealth.error).toBeNull();
		expect(greenHealth.activeReplay).toBeNull();
	});
});
