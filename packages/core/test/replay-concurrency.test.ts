import { describe, expect, it } from "vitest";
import {
	type BackgroundJobRegistry,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	StoryStore,
	drainBackgroundJobs,
	editState,
	isReplayConflictError,
	replayBackgroundFromNode,
} from "../src/index.js";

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

function seedTwoAssistantFloors(store: StoryStore) {
	const story = store.createStory({ title: "重放并发安全测试" });
	store.updateStorySettings(story.id, {
		sceneLogEnabled: false,
		featureSwitches: { scribe: false },
	});
	const u1 = store.appendNode({
		storyId: story.id,
		parentId: null,
		role: "user",
		raw: "第一轮行动",
	});
	const n1 = store.appendNode({
		storyId: story.id,
		parentId: u1.id,
		role: "assistant",
		raw: "第一楼回复：沈砚的生命值原本是 80。",
	});
	const u2 = store.appendNode({
		storyId: story.id,
		parentId: n1.id,
		role: "user",
		raw: "第二轮行动",
	});
	const n2 = store.appendNode({
		storyId: story.id,
		parentId: u2.id,
		role: "assistant",
		raw: "第二楼回复：沈砚继续前进。",
	});
	store.appendStateDiffs([
		{
			storyId: story.id,
			nodeId: n1.id,
			path: ["mvu", "hp"],
			op: "set",
			value: 80,
			source: "settler",
			reason: "初始状态",
		},
	]);
	return { storyId: story.id, n1, n2 };
}

describe("ReplayProtocol 形式化验证缺陷回归测试", () => {
	it("PlayerEditNeverLost：重放 staging 期间拒绝 editState 写入，避免玩家锁被提交代次静默覆盖", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);
		const gate = Promise.withResolvers<void>();
		const reachedN2 = Promise.withResolvers<void>();
		let calls = 0;

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				calls += 1;
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (calls === 1 && isSettle) {
					return okResult(
						JSON.stringify([
							{
								nodeId: n1.id,
								diffs: [
									{
										path: ["mvu", "hp"],
										op: "set",
										value: 42,
										confidence: 0.9,
										reason: "重放结算 N1",
									},
								],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				if (calls === 3 && isSettle) {
					reachedN2.resolve();
					await gate.promise;
					return okResult(
						JSON.stringify([
							{ nodeId: n2.id, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reachedN2.promise;

		for (const anchor of [n1.id, n2.id]) {
			let caught: unknown = null;
			try {
				editState(store, storyId, anchor, ["mvu", "hp"], 999);
			} catch (err) {
				caught = err;
			}
			expect(isReplayConflictError(caught)).toBe(true);
		}

		gate.resolve();
		const res = await replayPromise;
		expect(res.status).toBe("committed");
		// 重放结束后玩家可正常修改并锁定
		editState(store, storyId, n2.id, ["mvu", "hp"], 999);
		expect((store.getStateSnapshot(n2.id).state.mvu as { hp: number }).hp).toBe(
			999,
		);
		store.close();
	});

	it("PlayerEditNeverLost（纵深防御）：即使底层绕过 editState 写入玩家锁/diff，重放提交水位也会拒绝覆写", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);
		const gate = Promise.withResolvers<void>();
		const reachedN2 = Promise.withResolvers<void>();
		let calls = 0;

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				calls += 1;
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (calls === 1 && isSettle) {
					return okResult(
						JSON.stringify([
							{
								nodeId: n1.id,
								diffs: [
									{
										path: ["mvu", "hp"],
										op: "set",
										value: 42,
										confidence: 0.9,
										reason: "重放结算 N1",
									},
								],
								conflicts: [],
								beatCompleted: false,
							},
						]),
					);
				}
				if (calls === 3 && isSettle) {
					reachedN2.resolve();
					await gate.promise;
					return okResult(
						JSON.stringify([
							{ nodeId: n2.id, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reachedN2.promise;

		// 模拟低层绕过 editState 直接落盘玩家修改与锁定
		store.appendStateDiffs([
			{
				storyId,
				nodeId: n2.id,
				path: ["mvu", "hp"],
				op: "set",
				value: 999,
				source: "player",
				reason: "底层玩家修改",
			},
		]);
		store.savePlayerEdit({
			storyId,
			nodeId: n2.id,
			kind: "state",
			target: JSON.stringify(["mvu", "hp"]),
			value: 999,
			locked: true,
			source: "player",
		});

		gate.resolve();
		await expect(replayPromise).rejects.toSatisfy(isReplayConflictError);
		expect(store.getActiveStagingReplay(storyId)).toBeNull();
		expect((store.getStateSnapshot(n2.id).state.mvu as { hp: number }).hp).toBe(
			999,
		);
		store.close();
	});

	it("AbortOutcomeHonest：最后一楼 LLM 完成后、提交事务前到达的中止信号必须阻止 SQLite 提交", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);
		const ac = new AbortController();
		let calls = 0;

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				calls += 1;
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (isSettle) {
					const nodeId = calls === 1 ? n1.id : n2.id;
					return okResult(
						JSON.stringify([
							{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				if (calls === 4) {
					ac.abort(new Error("用户主动停止后台重放"));
				}
				return okResult("[]");
			},
		};

		const result = await replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
			signal: ac.signal,
		});
		expect(result.status).toBe("failed");
		expect(store.getReplayRun(result.runId)?.status).toBe("failed");
		expect(store.getActiveStagingReplay(storyId)).toBeNull();
		store.close();
	});

	it("NoDrainDuringStagingReplay：存在 staging 重放时，drainBackgroundJobs 主动避让不执行后台任务", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);
		const gate = Promise.withResolvers<void>();
		const reachedN1 = Promise.withResolvers<void>();
		let calls = 0;

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				calls += 1;
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (calls === 1) {
					reachedN1.resolve();
					await gate.promise;
				}
				if (isSettle) {
					const nodeId = calls === 1 ? n1.id : n2.id;
					return okResult(
						JSON.stringify([
							{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
						]),
					);
				}
				return okResult("[]");
			},
		};

		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reachedN1.promise;

		let drainHandlerRan = false;
		const registry: BackgroundJobRegistry = new Map([
			[
				"settle",
				{
					kind: "settle",
					tier: "gap",
					enqueue: "confirmed",
					priority: 100,
					usesLlm: false,
					async handler() {
						drainHandlerRan = true;
					},
				},
			],
		]);
		const drained = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId,
			sessionEnded: true,
		});
		expect(
			store.listBackgroundJobs({
				storyId,
				status: "pending",
				kinds: ["settle"],
			}).length,
		).toBeGreaterThan(0);
		expect(drainHandlerRan).toBe(false);
		expect(drained.runs).toHaveLength(0);

		gate.resolve();
		const res = await replayPromise;
		expect(res.status).toBe("committed");

		const drainedAfter = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId,
			sessionEnded: true,
		});
		expect(drainHandlerRan).toBe(true);
		expect(drainedAfter.runs.length).toBeGreaterThan(0);
		store.close();
	});
});
