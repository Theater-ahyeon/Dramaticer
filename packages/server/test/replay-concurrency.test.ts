import {
	StoryStore,
	isReplayConflictError,
	replayBackgroundFromNode,
} from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { BackgroundScheduler } from "../src/background.js";
import { applyMemoryStateWrite } from "../src/memory-state-write.js";
import { TurnCoordinator } from "../src/turns.js";

describe("Server ReplayProtocol 并发互斥回归测试", () => {
	it("NoTurnOverlapWithReplay：TurnCoordinator 严格互斥前台回合与后台重放（含 beginReplay 防 TOCTOU）", () => {
		const turns = new TurnCoordinator();
		const storyId = "story-mutex";

		// 1) 重放进行中时，拒绝开启前台回合（beginSession 与 begin 均返回 null）
		const replay = turns.beginReplay(storyId, {
			meta: { startNodeId: "n1" },
		});
		expect(replay).not.toBeNull();
		expect(turns.isStoryBusy(storyId)).toBe(true);
		expect(turns.beginSession(storyId)).toBeNull();
		expect(turns.begin(storyId)).toBeNull();
		replay?.discard();
		expect(turns.isStoryBusy(storyId)).toBe(false);

		// 2) 前台回合进行中时，beginReplay 原子拒绝开启重放
		const turn = turns.beginSession(storyId);
		expect(turn).not.toBeNull();
		expect(turns.isStoryBusy(storyId)).toBe(true);
		expect(
			turns.beginReplay(storyId, { meta: { startNodeId: "n1" } }),
		).toBeNull();
		turn?.discard();
		expect(turns.isStoryBusy(storyId)).toBe(false);
	});

	it("NoDrainDuringStagingReplay：BackgroundScheduler 通过 turns.isStoryBusy 在重放期间避让", async () => {
		const store = StoryStore.open(":memory:");
		const story = store.createStory({ title: "调度器重放互斥" });
		store.updateStorySettings(story.id, {
			sceneLogEnabled: false,
			featureSwitches: { scribe: false },
		});
		const n1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "开场正文",
		});
		store.appendNode({
			storyId: story.id,
			parentId: n1.id,
			role: "user",
			raw: "确认第一楼",
		});
		const turns = new TurnCoordinator();
		const replay = turns.beginReplay(story.id, {
			meta: { startNodeId: n1.id },
		});
		expect(replay).not.toBeNull();

		let ran = false;
		const scheduler = new BackgroundScheduler({
			store,
			runtime: {
				async get() {
					return {
						backgroundClient: {
							async complete() {
								throw new Error("unexpected llm call");
							},
						},
						plannerClient: null,
						embedder: null,
					};
				},
			},
			createRegistry: () =>
				new Map([
					[
						"settle",
						{
							kind: "settle",
							tier: "gap",
							enqueue: "confirmed",
							priority: 100,
							usesLlm: false,
							async handler() {
								ran = true;
							},
						},
					],
				]),
			isStoryBusy: (id) => turns.isStoryBusy(id),
			log: () => {},
		});

		store.enqueueMissingBackgroundJobs({
			storyId: story.id,
			kinds: ["settle"],
			conditions: { settle: "confirmed" },
		});
		expect(
			store.listBackgroundJobs({
				storyId: story.id,
				status: "pending",
				kinds: ["settle"],
			}).length,
		).toBeGreaterThan(0);
		scheduler.schedule(story.id);
		await scheduler.waitForIdle();
		expect(ran).toBe(false);

		// 重放释放后重新调度应正常执行（同时验证 #startPump 同步跳过不会卡死泵）
		replay?.discard();
		scheduler.schedule(story.id);
		await scheduler.waitForIdle();
		expect(ran).toBe(true);
		await scheduler.close();
		store.close();
	}, 5_000);

	it("applyMemoryStateWrite 在重放 staging 期间拒绝编辑与解锁并抛 ReplayConflictError", async () => {
		const store = StoryStore.open(":memory:");
		const story = store.createStory({ title: "状态写入互斥" });
		store.updateStorySettings(story.id, {
			sceneLogEnabled: false,
			featureSwitches: { scribe: false },
		});
		const n1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "开场正文",
		});
		const gate = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		let calls = 0;

		const replayPromise = replayBackgroundFromNode({
			store,
			storyId: story.id,
			startNodeId: n1.id,
			client: {
				async complete(request) {
					calls += 1;
					const isSettle = (request.messages[0]?.content ?? "").includes(
						"结算器",
					);
					if (calls === 1) {
						entered.resolve();
						await gate.promise;
					}
					const text = isSettle
						? JSON.stringify([
								{
									nodeId: n1.id,
									diffs: [],
									conflicts: [],
									beatCompleted: false,
								},
							])
						: "[]";
					return {
						text,
						reasoning: "",
						toolCalls: [],
						finishReason: "stop",
						stopReason: "stop",
						model: "fake",
						channel: "fake",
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
						continuation: { text, reasoning: "" },
					};
				},
			},
		});
		replayPromise.then(
			(r) => entered.reject(new Error(`early exit: ${JSON.stringify(r)}`)),
			(e) => entered.reject(e),
		);
		await entered.promise;

		let editErr: unknown = null;
		try {
			applyMemoryStateWrite(store, story.id, n1.id, {
				path: ["mvu", "hp"],
				value: 99,
			});
		} catch (err) {
			editErr = err;
		}
		expect(isReplayConflictError(editErr)).toBe(true);

		let unlockErr: unknown = null;
		try {
			applyMemoryStateWrite(store, story.id, n1.id, {
				path: ["mvu", "hp"],
				locked: false,
			});
		} catch (err) {
			unlockErr = err;
		}
		expect(isReplayConflictError(unlockErr)).toBe(true);

		gate.resolve();
		const res = await replayPromise;
		expect(res.status).toBe("committed");
		store.close();
	}, 5_000);
});
