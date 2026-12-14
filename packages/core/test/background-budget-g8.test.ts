import { describe, expect, it } from "vitest";
import {
	EXEMPT_ILLUSTRATION_JOB_KINDS,
	resolveBackgroundBudgetCategory,
} from "../src/background/budget.js";

const IMAGE_ORGANIZER_JOB_KIND = "image_organize";
import {
	BACKGROUND_BUDGET_PER_FLOOR,
	BLUEPRINT_SUGGESTION_JOB_KIND,
	BackgroundBudgetExceededError,
	BackgroundJobDeferredError,
	CANDIDATE_ACTIONS_JOB_KIND,
	CHAPTER_PLAN_JOB_KIND,
	DIRECTOR_PLAN_JOB_KIND,
	type LlmChannel,
	type LlmClient,
	type LlmModelInfo,
	LlmProviderError,
	type LlmRequest,
	type LlmResult,
	LlmRouter,
	type LlmStreamingClient,
	MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR,
	MAX_BACKGROUND_JOB_ATTEMPTS,
	SCENE_ARCHIVE_JOB_KIND,
	type StoryStore,
	appendBackgroundBudgetEvents,
	createBackgroundJobRegistry,
	createDefaultBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createStaticSlotProvider,
	drainBackgroundJobs,
	readBackgroundBudgetSnapshot,
	runChatTurn,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function okResult(text = "{}"): LlmResult {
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

function seedTwentyConfirmedFloors(store: StoryStore): readonly string[] {
	store.createStory({ id: "s1", title: "二十楼预算测试" });
	let parentId: string | null = null;
	const confirmedIds: string[] = [];
	// 20 个已确认楼层（f1..f20）+ 1 个最新未确认头楼层（f21）=> confirmedFloors = 20, regularLimit = 40
	for (let i = 1; i <= 21; i += 1) {
		const id = `f${i}`;
		store.appendNode({
			id,
			storyId: "s1",
			parentId,
			role: i % 2 === 1 ? "assistant" : "user",
			raw: `第 ${i} 楼剧情正文。`,
		});
		if (i <= 20) confirmedIds.push(id);
		parentId = id;
	}
	return confirmedIds;
}

describe("G8：I11 后台硬预算（20 楼假时钟 + 429/500 自动重试上限 + 显式豁免）", () => {
	it("假时钟合成 20 楼（含故障自动重试与三类豁免任务混合）：常规调用严格 ≤ 40，低优延后记原因，豁免独立记账", async () => {
		const { store } = openTempStore();
		const confirmedIds = seedTwentyConfirmedFloors(store);
		expect(confirmedIds).toHaveLength(20);
		expect(BACKGROUND_BUDGET_PER_FLOOR).toBe(2);
		expect(MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR).toBe(1);
		expect(MAX_BACKGROUND_JOB_ATTEMPTS).toBe(2);

		let fakeClock = Date.UTC(2026, 11, 3, 12, 0, 0);
		const advanceClock = () => {
			fakeClock += 1_000;
			return fakeClock;
		};

		// 记录每个任务发起的真实底层 LLM 调用数（含模拟 429/500 失败调用）
		let totalRegularLlmCalls = 0;
		let totalExemptLlmCalls = 0;
		const transientFailuresByKey = new Map<string, number>();

		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				const tag = request.messages[0]?.content ?? "";
				if (tag.startsWith("EXEMPT:")) {
					totalExemptLlmCalls += 1;
					return okResult("exempt-ok");
				}
				totalRegularLlmCalls += 1;
				// 模拟第 1、3、5、7 楼的 scene_log 首次遇到 429/500 抖动，第 2 楼连续失败测试重试硬上限
				if (
					tag === "REG:scene_log:f1" ||
					tag === "REG:scene_log:f3" ||
					tag === "REG:scene_log:f5" ||
					tag === "REG:scene_log:f7"
				) {
					const seen = transientFailuresByKey.get(tag) ?? 0;
					transientFailuresByKey.set(tag, seen + 1);
					if (seen === 0) {
						throw new Error("HTTP 429 Too Many Requests");
					}
				}
				if (tag === "REG:scene_log:f2") {
					throw new Error("HTTP 500 Upstream Down");
				}
				return okResult("reg-ok");
			},
		};

		let needImport = true;
		let needIllustrate = true;
		let needReplay = true;

		const registry = createBackgroundJobRegistry({
			// 常规高优：每楼 1 次（20 楼共需 20 次 + 5 次重试 = 25 次）
			scene_log: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 100,
				async handler({ client: jobClient, job }) {
					await jobClient.complete({
						messages: [
							{ role: "user", content: `REG:scene_log:${job.nodeId}` },
						],
					});
				},
			},
			// 常规中优：每楼 1 次（20 楼再争抢剩余 15 次配额，最后 5 楼将被 I11 预算墙延后）
			scene_archive: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 70,
				async handler({ client: jobClient, job }) {
					await jobClient.complete({
						messages: [
							{ role: "user", content: `REG:scene_archive:${job.nodeId}` },
						],
					});
				},
			},
			// 常规低优：离场推演与预跑（预算耗尽后必被有序延后）
			offscreen_tick: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 50,
				async handler({ client: jobClient, job }) {
					await jobClient.complete({
						messages: [
							{ role: "user", content: `REG:offscreen_tick:${job.nodeId}` },
						],
					});
				},
			},
			prepare: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 20,
				async handler({ client: jobClient, job }) {
					await jobClient.complete({
						messages: [{ role: "user", content: `REG:prepare:${job.nodeId}` }],
					});
				},
			},
			// 三类显式豁免任务：一次性导入、插图、用户主动 Replay from Node
			import_kind_suggest: {
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_import",
				needsRun: () => needImport,
				async handler({ client: jobClient }) {
					needImport = false;
					await jobClient.complete({
						messages: [{ role: "user", content: "EXEMPT:import" }],
					});
				},
			},
			illustrate: {
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_illustration",
				needsRun: () => needIllustrate,
				async handler({ client: jobClient }) {
					needIllustrate = false;
					await jobClient.complete({
						messages: [{ role: "user", content: "EXEMPT:illustration" }],
					});
				},
			},
			replay_settle: {
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_replay",
				needsRun: () => needReplay,
				async handler({ client: jobClient }) {
					needReplay = false;
					await jobClient.complete({
						messages: [{ role: "user", content: "EXEMPT:replay" }],
					});
				},
			},
		});

		// 模拟真实逐楼推进的间隙排空：先确认并排空早期楼层（含 f1/f2/f3/f5/f7 的自动重试），再逐楼推进至 20 楼
		// 这里先补建前 10 楼并排空（让 f2 的重试机会在预算未耗尽前完成并触发单楼重试上限），随后补齐后 10 楼并连续排空
		const drainOnce = () =>
			drainBackgroundJobs({
				store,
				registry,
				client,
				storyId: "s1",
				limit: 100,
				now: advanceClock,
			});

		// 先按真实高优场记轮完成（包含 429/500 抖动与重试），再排空全部常规 + 豁免队列
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: ["scene_log"],
			limit: 100,
			now: advanceClock,
		});
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: ["scene_log"],
			limit: 100,
			now: advanceClock,
		});
		for (let round = 0; round < 3; round += 1) {
			await drainOnce();
		}

		const snapshot = readBackgroundBudgetSnapshot(store, "s1", registry);
		expect(snapshot.confirmedFloors).toBe(20);
		expect(snapshot.regularLimit).toBe(40);
		// 硬红线：20 楼常规后台调用（含 429/500 失败自动重试）严格 <= 40
		expect(totalRegularLlmCalls).toBeLessThanOrEqual(40);
		expect(snapshot.regularUsed).toBe(totalRegularLlmCalls);
		expect(snapshot.regularUsed).toBe(40);
		expect(snapshot.remainingRegular).toBe(0);

		// f2 持续 500：首轮 1 次 + 最多 1 次自动重试 = 2 次后即标 failed，不打爆预算
		const f2SceneLog = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["scene_log"] })
			.find((job) => job.nodeId === "f2");
		expect(f2SceneLog?.status).toBe("failed");
		expect(f2SceneLog?.attempts).toBe(2);
		expect(f2SceneLog?.llmCalls).toBe(2);

		// 单楼自动重试计数全部严格 <= 1
		for (const retries of Object.values(snapshot.floorAutoRetries)) {
			expect(retries).toBeLessThanOrEqual(1);
		}

		// 高优 scene_log 全部完成（除持续 500 的 f2），低优 prepare / offscreen_tick 被有序延后并记录原因
		const sceneLogDone = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["scene_log"] })
			.filter((job) => job.status === "done");
		expect(sceneLogDone).toHaveLength(19);
		const preparePending = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["prepare"] })
			.filter((job) => job.status === "pending");
		expect(preparePending).toHaveLength(20);
		expect(
			snapshot.recentEvents.some(
				(e) => e.code === "budget_exhausted" && e.kind === "prepare",
			),
		).toBe(true);

		// 三类显式豁免任务在常规预算耗尽的情况下依然完整执行，且独立分栏记账
		expect(totalExemptLlmCalls).toBe(3);
		expect(snapshot.exemptUsed).toEqual({
			import: 1,
			illustration: 1,
			replay: 1,
			total: 3,
		});
	});

	it("单楼跨多个常规任务共享每楼 1 次自动重试硬上限", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "单楼重试上限" });
		// 5 个已确认楼层 => regularLimit = 10（预算充裕，单独测单楼重试上限 = 1）
		let parent: string | null = null;
		for (let i = 1; i <= 6; i += 1) {
			store.appendNode({
				id: `n${i}`,
				storyId: "s1",
				parentId: parent,
				role: i % 2 === 1 ? "assistant" : "user",
				raw: `第 ${i} 楼`,
			});
			parent = `n${i}`;
		}

		let jobACalls = 0;
		let jobBCalls = 0;
		const client: LlmClient = {
			async complete() {
				throw new Error("HTTP 503 Service Unavailable");
			},
		};
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 100,
				async handler({ client: c, job }) {
					if (job.nodeId !== "n1") return;
					jobACalls += 1;
					await c.complete({ messages: [{ role: "user", content: "a" }] });
				},
			},
			scene_archive: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 70,
				async handler({ client: c, job }) {
					if (job.nodeId !== "n1") return;
					jobBCalls += 1;
					await c.complete({ messages: [{ role: "user", content: "b" }] });
				},
			},
		});

		for (let round = 0; round < 4; round += 1) {
			await drainBackgroundJobs({
				store,
				registry,
				client,
				storyId: "s1",
				limit: 50,
			});
		}

		// n1 的 scene_log 用掉本楼唯一 1 次自动重试（共执行 2 次），同楼 scene_archive 首轮失败后不再自动重试（仅执行 1 次）
		expect(jobACalls).toBe(2);
		expect(jobBCalls).toBe(1);
		const snap = readBackgroundBudgetSnapshot(store, "s1", registry);
		expect(snap.floorAutoRetries.n1).toBe(1);
		expect(
			snap.recentEvents.some(
				(event) =>
					event.code === "retry_cap_exceeded" &&
					event.nodeId === "n1" &&
					event.kind === "scene_archive",
			),
		).toBe(true);
	});
});

describe("G8 / I6：回合写法（turnMode）仅允许玩家手动切换，程序永不自动修改", () => {
	it("连续多轮对话与单轮临时覆盖不会修改故事持久化的 turnMode", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "I6 手动切换" });
		store.appendNode({
			id: "a0",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		expect(store.getStorySettings("s1").turnMode).toBe("fast");

		const streamingClient: LlmStreamingClient = {
			async complete() {
				return okResult("正文。");
			},
			stream() {
				const res = okResult("推进后的正文。");
				return createEventStream(async (emit) => {
					emit({ type: "text_delta", delta: res.text });
					return res;
				});
			},
		};

		// 即使单轮显式传 turnMode: "deep"，故事保存的 turnMode 仍由玩家控制，绝不被程序改写
		await runChatTurn({
			store,
			client: streamingClient,
			storyId: "s1",
			userText: "继续推进。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: {
				character: createStaticSlotProvider(
					[{ role: "system", content: "设定" }],
					"card:test",
				),
				history: createHistorySlotProvider(store),
			},
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			turnMode: "deep",
		});
		expect(store.getStorySettings("s1").turnMode).toBe("fast");

		// 只有玩家显式更新设置才改变 turnMode
		store.updateStorySettings("s1", { turnMode: "deep" });
		expect(store.getStorySettings("s1").turnMode).toBe("deep");
	});
});

describe("I11 回归测试：plannerClient 计量、可重复 story 任务、0-call/deferral 重试与边界守卫", () => {
	it("createDefaultBackgroundJobRegistry({ plannerClient }) 通过 countingClient 计量并限制 director_plan/candidate_actions/chapter_plan/blueprint_suggestion", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "plannerClient 预算计量" });
		store.updateStorySettings("s1", {
			cardName: "凛",
			characterPrompt: "凛是图书委员。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "凛合上书看着你。",
		});
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: a1.id,
			role: "user",
			raw: "我走近书桌。",
		});
		// 1 个已确认楼层 => regularLimit = 2
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s1",
			beat: "试探",
			present: ["凛"],
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.saveDirectorLines({
			nodeId: u1.id,
			storyId: "s1",
			diffs: [
				{
					action: "set",
					line: {
						id: "promise-1",
						kind: "promise",
						who: "凛",
						want: "查明徽章",
						obstacle: "未解",
						countdown: null,
						preparations: [],
					},
				},
			],
		});
		store.saveStoryBlueprint({
			nodeId: u1.id,
			storyId: "s1",
			source: "player",
			diffs: [
				{
					action: "set",
					entry: {
						id: "vol1",
						kind: "volume",
						source: "player",
						locked: false,
						title: "第一卷",
						coreQuestion: "查明徽章",
						startState: "开始",
						endState: "结束",
					},
				},
			],
		});
		store.createBlueprintSuggestionRequest({
			storyId: "s1",
			operation: "complete",
			note: "补充后续",
		});

		let bgCalls = 0;
		let plannerCalls = 0;
		const backgroundClient: LlmClient = {
			async complete() {
				bgCalls += 1;
				return okResult("{}");
			},
		};
		const plannerClient: LlmClient = {
			async complete(request) {
				plannerCalls += 1;
				const sys = request.messages[0]?.content ?? "";
				if (sys.includes("候选") || sys.includes("行动")) {
					return okResult(
						JSON.stringify({
							actions: [
								{ kind: "action", text: "开口询问" },
								{ kind: "action", text: "伸手拿书" },
								{ kind: "action", text: "静静观察" },
							],
							sceneShift: null,
						}),
					);
				}
				if (sys.includes("章节") || sys.includes("清点")) {
					return okResult(
						JSON.stringify({
							diffs: [],
							notes: [],
						}),
					);
				}
				if (sys.includes("蓝图")) {
					return okResult(JSON.stringify({ suggestions: [] }));
				}
				return okResult(
					JSON.stringify({
						arcs: [
							{
								id: "arc-1",
								title: "徽章",
								throughLine: "查明来历",
								difficulty: 0.4,
								redLines: [],
								sequences: [
									{
										id: "seq-1",
										title: "开端",
										beats: [
											{
												id: "beat-1",
												goal: "问清来源",
												entrySigns: ["凛合上书"],
												fitPoints: ["徽章"],
											},
										],
									},
								],
							},
						],
					}),
				);
			},
		};

		const registry = createDefaultBackgroundJobRegistry({ plannerClient });
		const result = await drainBackgroundJobs({
			store,
			registry,
			client: backgroundClient,
			storyId: "s1",
			kinds: [
				CANDIDATE_ACTIONS_JOB_KIND,
				DIRECTOR_PLAN_JOB_KIND,
				CHAPTER_PLAN_JOB_KIND,
				BLUEPRINT_SUGGESTION_JOB_KIND,
			],
			sessionEnded: true,
			limit: 20,
		});

		expect(bgCalls).toBe(0);
		expect(plannerCalls).toBeLessThanOrEqual(2);
		expect(result.budget?.regularLimit).toBe(2);
		expect(result.budget?.regularUsed).toBe(plannerCalls);
		expect(
			result.budget?.recentEvents.some((e) => e.code === "budget_exhausted"),
		).toBe(true);
	});

	it("可重复 story 级常规任务（scene_archive）跨 3 场次含瞬时故障仍可持续执行与重试，且保留累计 llmCalls", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "可重复 story 任务" });

		const appendTurn = (
			assistantId: string,
			userId: string,
			parentId: string | null,
		) => {
			store.appendNode({
				id: assistantId,
				storyId: "s1",
				parentId,
				role: "assistant",
				raw: `${assistantId} 正文。`,
			});
			store.saveSceneLog({
				nodeId: assistantId,
				storyId: "s1",
				beat: "推进",
				present: ["凛"],
				sceneEnds: true,
				sceneCard: null,
				bits: [],
				conditions: [],
				states: [],
				quotes: { submitted: 0, verified: 0 },
				repairs: [],
			});
			store.appendNode({
				id: userId,
				storyId: "s1",
				parentId: assistantId,
				role: "user",
				raw: `${userId} 行动。`,
			});
		};

		let archiveCalls = 0;
		const client: LlmClient = {
			async complete() {
				archiveCalls += 1;
				// 第 2 场首次失败（第 2 次调用）与第 3 场首次失败（第 4 次调用）模拟 429 瞬时故障
				if (archiveCalls === 2 || archiveCalls === 4) {
					throw new Error("HTTP 429 Transient");
				}
				return okResult(
					JSON.stringify({
						summary: `场次归档-${archiveCalls}`,
						present: ["凛"],
						profiles: [],
						informed: [],
						stateChanges: [],
						cluesOpened: [],
						cluesClosed: [],
					}),
				);
			},
		};
		const registry = createDefaultBackgroundJobRegistry();

		// 第 1 场：一次成功
		appendTurn("a1", "u1", null);
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: [SCENE_ARCHIVE_JOB_KIND],
		});
		expect(store.getSceneArchive("a1")?.summary).toBe("场次归档-1");

		// 第 2 场：首次瞬时失败，第二次自动重试成功
		appendTurn("a2", "u2", "u1");
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: [SCENE_ARCHIVE_JOB_KIND],
		});
		expect(store.getSceneArchive("a2")).toBeNull();
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: [SCENE_ARCHIVE_JOB_KIND],
		});
		expect(store.getSceneArchive("a2")?.summary).toBe("场次归档-3");

		// 第 3 场：在之前版本会在第 3 次运行被永久锁死，现仍可正常运行并在瞬时故障后自动重试成功
		appendTurn("a3", "u3", "u2");
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: [SCENE_ARCHIVE_JOB_KIND],
		});
		expect(store.getSceneArchive("a3")).toBeNull();
		const final = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			kinds: [SCENE_ARCHIVE_JOB_KIND],
		});
		expect(store.getSceneArchive("a3")?.summary).toBe("场次归档-5");
		expect(archiveCalls).toBe(5);
		expect(final.budget?.regularUsed).toBe(5);
	});

	it("0-LLM-call 失败与重试正确计数单楼自动重试上限，且拦截同楼兄弟任务时不虚增 attempts", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "0-call 重试计量" });
		let parent: string | null = null;
		for (let i = 1; i <= 4; i += 1) {
			const id = `f${i}`;
			store.appendNode({
				id,
				storyId: "s1",
				parentId: parent,
				role: i % 2 === 1 ? "assistant" : "user",
				raw: `第 ${i} 楼`,
			});
			parent = id;
		}

		let logAttempts = 0;
		let archiveAttempts = 0;
		const client: LlmClient = {
			async complete() {
				return okResult("{}");
			},
		};
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 100,
				async handler({ client: c, job }) {
					if (job.nodeId !== "f1") return;
					logAttempts += 1;
					if (logAttempts === 1) {
						// attempt 1：0 LLM 调用直接失败
						throw new Error("0-call pre-llm failure");
					}
					// attempt 2：1 次 LLM 调用后再度失败
					await c.complete({ messages: [{ role: "user", content: "call" }] });
					throw new Error("0-call post-llm failure");
				},
			},
			scene_archive: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 70,
				async handler({ job }) {
					if (job.nodeId !== "f1") return;
					archiveAttempts += 1;
					throw new Error("archive 0-call failure");
				},
			},
		});

		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			maxAttempts: 5,
		});
		const second = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			maxAttempts: 5,
		});

		expect(logAttempts).toBe(2);
		// scene_log 用完 f1 唯一的 1 次自动重试后，同楼 scene_archive 被预检直接拦截，不执行第 2 次也不虚增 attempts
		expect(archiveAttempts).toBe(1);
		expect(second.budget?.floorAutoRetries.f1).toBe(1);
		const archiveJob = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["scene_archive"] })
			.find((job) => job.nodeId === "f1");
		expect(archiveJob?.status).toBe("failed");
		expect(archiveJob?.attempts).toBe(1);
	});

	it("attempt 2 遇到 BackgroundJobDeferredError 不误伤同楼兄弟任务", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "deferral 回滚重试计数" });
		store.appendNode({
			id: "f1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第 1 楼",
		});
		store.appendNode({
			id: "f2",
			storyId: "s1",
			parentId: "f1",
			role: "user",
			raw: "第 2 楼",
		});

		let logRun = 0;
		let archiveRun = 0;
		const client: LlmClient = {
			async complete() {
				return okResult("{}");
			},
		};
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 100,
				async handler({ job }) {
					if (job.nodeId !== "f1") return;
					logRun += 1;
					if (logRun === 1) throw new Error("log attempt 1 failed");
					throw new BackgroundJobDeferredError();
				},
			},
			scene_archive: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 70,
				async handler({ job }) {
					if (job.nodeId !== "f1") return;
					archiveRun += 1;
					if (archiveRun === 1) throw new Error("archive attempt 1 failed");
				},
			},
		});

		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		const archiveJob = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["scene_archive"] })
			.find((job) => job.nodeId === "f1");
		expect(archiveJob?.status).toBe("done");
		expect(archiveRun).toBe(2);
	});

	it("attempt 2 已发起 LLM 调用后遇到 BackgroundBudgetExceededError 不会跨轮执行 >2 次", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "budget defer 不允第 3 次执行" });
		store.appendNode({
			id: "f1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第 1 楼",
		});
		store.appendNode({
			id: "f2",
			storyId: "s1",
			parentId: "f1",
			role: "user",
			raw: "第 2 楼",
		});

		let logRun = 0;
		const client: LlmClient = {
			async complete() {
				return okResult("{}");
			},
		};
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 100,
				async handler({ client: c, job }) {
					if (job.nodeId !== "f1") return;
					logRun += 1;
					if (logRun === 1) {
						await c.complete({ messages: [{ role: "user", content: "1" }] });
						throw new Error("attempt 1 failed");
					}
					// attempt 2：首调占满 2/2，二调触达 BackgroundBudgetExceededError
					await c.complete({ messages: [{ role: "user", content: "2a" }] });
					await c.complete({ messages: [{ role: "user", content: "2b" }] });
				},
			},
		});

		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		expect(logRun).toBe(2);

		// 新增楼层扩充配额后再排空：已经真实执行 2 次（1 次失败 + 1 次带调用重试），不可执行第 3 次
		store.appendNode({
			id: "f3",
			storyId: "s1",
			parentId: "f2",
			role: "assistant",
			raw: "第 3 楼",
		});
		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		expect(logRun).toBe(2);
		const logJob = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["scene_log"] })
			.find((job) => job.nodeId === "f1");
		expect(logJob?.status).toBe("failed");
	});

	it("regularLimit === 0 时禁止常规后台调用 LLM，但仍允许 exempt_import 任务执行", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "零楼层预算" });
		let regularLlmCalls = 0;
		let importLlmCalls = 0;
		let needReg = true;
		let needImport = true;

		const client: LlmClient = {
			async complete(request) {
				if (request.messages[0]?.content === "IMPORT") {
					importLlmCalls += 1;
				} else {
					regularLlmCalls += 1;
				}
				return okResult("{}");
			},
		};
		const registry = createBackgroundJobRegistry({
			director_plan: {
				enqueue: "story",
				tier: "gap",
				needsRun: () => needReg,
				async handler({ client: c }) {
					needReg = false;
					await c.complete({ messages: [{ role: "user", content: "REG" }] });
				},
			},
			opening: {
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_import",
				needsRun: () => needImport,
				async handler({ client: c }) {
					needImport = false;
					await c.complete({ messages: [{ role: "user", content: "IMPORT" }] });
				},
			},
		});

		const result = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
		});

		expect(regularLlmCalls).toBe(0);
		expect(importLlmCalls).toBe(1);
		expect(result.budget?.regularLimit).toBe(0);
		expect(result.budget?.regularUsed).toBe(0);
		expect(result.budget?.exemptUsed.import).toBe(1);
		expect(
			result.budget?.recentEvents.some(
				(e) => e.code === "budget_exhausted" && e.kind === "director_plan",
			),
		).toBe(true);
	});

	it("countingClient 阻止 result.attempts > 1 击穿 regularLimit", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "multi-attempt 封顶" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		// regularLimit = 2
		const client: LlmClient = {
			async complete() {
				return {
					...okResult("{}"),
					attempts: 3,
				};
			},
		};
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "settled",
				tier: "gap",
				async handler({ client: c }) {
					await c.complete({ messages: [{ role: "user", content: "hi" }] });
				},
			},
		});

		const result = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
		});
		expect(result.budget?.regularLimit).toBe(2);
		expect(result.budget?.regularUsed).toBeLessThanOrEqual(2);
		expect(result.runs[0]?.error).toContain("已达上限");
	});

	it("appendBackgroundBudgetEvents 对同一预算状态的 budget_exhausted 去重，不挤占环形缓冲区", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "去重测试" });
		const event = {
			kind: "prepare",
			nodeId: "n1",
			category: "regular" as const,
			code: "budget_exhausted" as const,
			reason: "I11 后台预算已达上限（已用 2 / 上限 2），已延后 prepare",
			regularUsed: 2,
			regularLimit: 2,
			at: "2026-12-03T10:00:00.000Z",
		};
		appendBackgroundBudgetEvents(store, "s1", [event]);
		appendBackgroundBudgetEvents(store, "s1", [
			{ ...event, at: "2026-12-03T10:01:00.000Z" },
		]);
		const snap = readBackgroundBudgetSnapshot(store, "s1");
		expect(snap.recentEvents).toHaveLength(1);
	});

	it("image_organize 与 routes/budget 口径一致归为 exempt_illustration（I11 玩家开启的插图不计入常规配额）", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "image_organize 口径" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});
		const [job] = store.enqueueStoryBackgroundJobs({
			storyId: "s1",
			kinds: [IMAGE_ORGANIZER_JOB_KIND],
		});
		if (job === undefined) throw new Error("未入队");
		store.startBackgroundJob(job.id);
		store.addBackgroundJobUsage(job.id, { calls: 1, tokens: 100 });
		store.finishBackgroundJob(job.id);

		const snap = readBackgroundBudgetSnapshot(store, "s1");
		expect(snap.regularUsed).toBe(0);
		expect(snap.exemptUsed.illustration).toBe(1);
	});

	it("LlmRouter 首轮 length 截断后第二轮全渠道失败时按全轮次累计计量，不击穿 2N（Probe N1/N1b/N1c）", async () => {
		const runScenario = async (withSiblingJob: boolean) => {
			const { store } = openTempStore();
			store.createStory({ id: "s1", title: "多轮续写全失败计量" });
			store.appendNode({
				id: "a1",
				storyId: "s1",
				parentId: null,
				role: "assistant",
				raw: "第 1 楼",
			});
			store.appendNode({
				id: "u1",
				storyId: "s1",
				parentId: "a1",
				role: "user",
				raw: "第 2 楼",
			});
			store.appendNode({
				id: "a2",
				storyId: "s1",
				parentId: "u1",
				role: "assistant",
				raw: "第 3 楼",
			});
			// confirmedFloors = 2 => regularLimit = 4

			let providerCalls = 0;
			const model: LlmModelInfo = {
				id: "bg-model",
				contextWindow: 4_000,
				maxTokens: 200,
				reasoning: false,
			};
			const channel: LlmChannel = {
				id: "ch-a",
				baseUrl: "fake://bg",
				apiKey: "fake",
				requestsPerMinute: 0,
				maxRetries: 2,
				retryBaseDelayMs: 1,
				stream() {
					providerCalls += 1;
					const call = providerCalls;
					return createEventStream(async () => {
						if (call === 1) {
							throw new LlmProviderError("round1 transient", {
								status: 500,
								retryable: true,
							});
						}
						if (call === 2) {
							return {
								text: "half",
								reasoning: "",
								toolCalls: [],
								finishReason: "length",
								stopReason: "length",
								model: model.id,
								usage: {
									promptTokens: 10,
									completionTokens: 10,
									totalTokens: 20,
									reasoningTokens: null,
									cachedTokens: null,
								},
								raw: null,
								retryable: false,
								status: null,
								errorMessage: null,
								continuation: { text: "half", reasoning: "" },
							};
						}
						throw new LlmProviderError("round2 down", {
							status: 503,
							retryable: true,
						});
					});
				},
			};
			const router = new LlmRouter({
				channels: new Map([[channel.id, channel]]),
				routes: new Map([["bg", { model, channels: [channel.id] }]]),
				defaultModel: "bg",
				sleep: async () => undefined,
			});

			let archiveCalls = 0;
			const registry = createBackgroundJobRegistry({
				scene_log: {
					enqueue: "confirmed",
					tier: "gap",
					priority: 100,
					async handler({ client, job }) {
						if (job.nodeId !== "a1") return;
						await client.complete({
							messages: [{ role: "user", content: "log" }],
						});
					},
				},
				...(withSiblingJob
					? {
							scene_archive: {
								enqueue: "confirmed",
								tier: "gap",
								priority: 70,
								async handler({ client, job }) {
									if (job.nodeId !== "a1") return;
									archiveCalls += 1;
									await client.complete({
										messages: [{ role: "user", content: "archive" }],
									});
								},
							},
						}
					: {}),
			});

			const d1 = await drainBackgroundJobs({
				store,
				registry,
				client: router,
				storyId: "s1",
			});
			const d2 = await drainBackgroundJobs({
				store,
				registry,
				client: router,
				storyId: "s1",
			});
			return { d1, d2, providerCalls, archiveCalls };
		};

		const siblingRes = await runScenario(true);
		expect(siblingRes.providerCalls).toBe(4);
		expect(siblingRes.archiveCalls).toBe(0);
		expect(siblingRes.d1.budget?.regularLimit).toBe(4);
		expect(siblingRes.d1.budget?.regularUsed).toBe(4);
		expect(siblingRes.d2.budget?.regularUsed).toBe(4);
		expect(
			siblingRes.d1.budget?.recentEvents.some(
				(event) =>
					event.code === "budget_exhausted" && event.kind === "scene_archive",
			),
		).toBe(true);

		const singleJobRes = await runScenario(false);
		expect(singleJobRes.providerCalls).toBe(4);
		expect(singleJobRes.d2.budget?.regularUsed).toBe(4);
		expect(
			singleJobRes.d2.budget?.recentEvents.some(
				(event) =>
					event.code === "budget_exhausted" && event.kind === "scene_log",
			),
		).toBe(true);
	});

	it("failed 的 story 任务不会因同楼层 setHead 来回切换而重开并绕过单楼重试上限（Probe N4/N4b）", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "setHead bounce" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第 1 楼",
		});
		store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: "a1",
			role: "user",
			raw: "第 2 楼",
		});
		store.appendNode({
			id: "a2",
			storyId: "s1",
			parentId: "u1",
			role: "assistant",
			raw: "第 3 楼",
		});
		store.appendNode({
			id: "u2",
			storyId: "s1",
			parentId: "a2",
			role: "user",
			raw: "第 4 楼",
		});
		store.appendNode({
			id: "a3",
			storyId: "s1",
			parentId: "u2",
			role: "assistant",
			raw: "第 5 楼",
		});

		let llmCalls = 0;
		let needPlan = true;
		const client: LlmClient = {
			async complete() {
				llmCalls += 1;
				throw new Error("HTTP 503 Planner Down");
			},
		};
		const registry = createBackgroundJobRegistry({
			director_plan: {
				enqueue: "story",
				tier: "gap",
				needsRun: () => needPlan,
				async handler({ client: jobClient }) {
					await jobClient.complete({
						messages: [{ role: "user", content: "plan" }],
					});
					needPlan = false;
				},
			},
		});

		// 首轮失败 + 自动重试失败 => 在 a3 上落定 failed（attempts = 2, llmCalls = 2）
		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		const failedBeforeBounce = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["director_plan"] })
			.at(0);
		expect(failedBeforeBounce?.status).toBe("failed");
		expect(failedBeforeBounce?.attempts).toBe(2);
		expect(failedBeforeBounce?.llmCalls).toBe(2);
		expect(failedBeforeBounce?.anchorNodeId).toBe("a3");
		expect(llmCalls).toBe(2);

		// 切到 a2 再切回 a3 三次（head_revision 增加但 anchor_node_id 仍为 a3）
		for (let i = 0; i < 3; i += 1) {
			store.setHead("s1", "a2");
			store.setHead("s1", "a3");
			await drainBackgroundJobs({ store, registry, client, storyId: "s1" });
		}

		expect(llmCalls).toBe(2);
		const failedAfterBounce = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["director_plan"] })
			.at(0);
		expect(failedAfterBounce?.status).toBe("failed");
		expect(failedAfterBounce?.attempts).toBe(2);
		expect(failedAfterBounce?.llmCalls).toBe(2);
		expect(failedAfterBounce?.lastError).toContain("Planner Down");
		expect(failedAfterBounce?.startedAt).not.toBeNull();
		expect(failedAfterBounce?.finishedAt).not.toBeNull();

		// 真正推进到新楼层 a4 后允许干净重开（重置 attempts/lastError/startedAt/finishedAt，保留 llmCalls）
		store.appendNode({
			id: "u3",
			storyId: "s1",
			parentId: "a3",
			role: "user",
			raw: "第 6 楼",
		});
		store.appendNode({
			id: "a4",
			storyId: "s1",
			parentId: "u3",
			role: "assistant",
			raw: "第 7 楼",
		});
		const reopened = store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["director_plan"],
			conditions: { director_plan: "story" },
		});
		expect(reopened).toHaveLength(1);
		expect(reopened[0]).toMatchObject({
			status: "pending",
			attempts: 0,
			lastError: null,
			startedAt: null,
			finishedAt: null,
			llmCalls: 2,
			anchorNodeId: "a4",
		});
	});

	it("未执行过的 pending (attempts=0) story 任务在新楼层入队时刷新 anchorNodeId 与 storyRevision（Probe N3-check/N3b）", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "anchor refresh" });
		store.appendNode({
			id: "a1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "第 1 楼",
		});

		const client: LlmClient = {
			async complete() {
				throw new Error("HTTP 502 Bad Gateway");
			},
		};
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "settled",
				tier: "gap",
				priority: 100,
				async handler({ client: jobClient, job }) {
					if (job.nodeId !== "a2") return;
					await jobClient.complete({
						messages: [{ role: "user", content: `log:${job.nodeId}` }],
					});
				},
			},
			director_plan: {
				enqueue: "story",
				tier: "deferred",
				priority: 40,
				needsRun: () => true,
				async handler({ client: jobClient }) {
					await jobClient.complete({
						messages: [{ role: "user", content: "plan" }],
					});
				},
			},
		});

		// gapSeconds=0：director_plan 仅入队（attempts=0, anchorNodeId=a1）但不执行
		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			gapSeconds: 0,
		});
		const pendingOnA1 = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["director_plan"] })
			.at(0);
		expect(pendingOnA1).toMatchObject({
			status: "pending",
			attempts: 0,
			anchorNodeId: "a1",
		});

		// 相同 head 下重复 enqueue 不产生虚假刷新计数
		const sameHeadAgain = store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: ["director_plan"],
			conditions: { director_plan: "story" },
		});
		expect(sameHeadAgain).toEqual([]);

		// 推进到 a2 后，在执行前刷新为 anchorNodeId=a2，且 scene_log 与 director_plan 共享 a2 重试上限
		store.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: "a1",
			role: "user",
			raw: "第 2 楼",
		});
		store.appendNode({
			id: "a2",
			storyId: "s1",
			parentId: "u1",
			role: "assistant",
			raw: "第 3 楼",
		});
		const expectedHead = store.ports.nodes.getHeadState("s1");

		await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			sessionEnded: true,
		});
		const afterFirstExecOnA2 = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["director_plan"] })
			.at(0);
		expect(afterFirstExecOnA2).toMatchObject({
			status: "pending",
			attempts: 1,
			anchorNodeId: "a2",
			storyRevision: expectedHead.headRevision,
		});

		const secondDrain = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId: "s1",
			sessionEnded: true,
		});
		// scene_log 消耗 a2 唯一 1 次自动重试后，同锚定在 a2 的 director_plan 不得再次重试（也不会归因到 a1）
		expect(secondDrain.budget?.floorAutoRetries.a1).toBeUndefined();
		expect(secondDrain.budget?.floorAutoRetries.a2).toBe(1);
		const finalPlanJob = store
			.listBackgroundJobs({ storyId: "s1", kinds: ["director_plan"] })
			.at(0);
		expect(finalPlanJob).toMatchObject({
			status: "failed",
			attempts: 1,
			anchorNodeId: "a2",
		});
	});

	it("image_organize 归入插图豁免（I11 玩家开启的插图不计入常规 2N 配额）", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-img", title: "插图豁免回归" });
		store.appendNode({
			id: "n1",
			storyId: "s-img",
			parentId: null,
			role: "assistant",
			raw: "第 1 楼。",
		});
		store.appendNode({
			id: "n2",
			storyId: "s-img",
			parentId: "n1",
			role: "user",
			raw: "第 2 楼。",
		});

		const executed: string[] = [];
		const registry = createBackgroundJobRegistry({
			scene_log: {
				enqueue: "confirmed",
				tier: "gap",
				priority: 100,
				async handler({ client }) {
					executed.push("scene_log");
					await client.complete({
						messages: [{ role: "user", content: "log1" }],
					});
					await client.complete({
						messages: [{ role: "user", content: "log2" }],
					});
				},
			},
			[IMAGE_ORGANIZER_JOB_KIND]: {
				enqueue: "story",
				tier: "gap",
				priority: 50,
				needsRun: () => true,
				async handler({ client }) {
					executed.push(IMAGE_ORGANIZER_JOB_KIND);
					await client.complete({
						messages: [{ role: "user", content: "organize" }],
					});
				},
			},
		});

		expect(EXEMPT_ILLUSTRATION_JOB_KINDS.has(IMAGE_ORGANIZER_JOB_KIND)).toBe(
			true,
		);
		expect(
			resolveBackgroundBudgetCategory(
				IMAGE_ORGANIZER_JOB_KIND,
				registry.get(IMAGE_ORGANIZER_JOB_KIND),
			),
		).toBe("exempt_illustration");

		const fakeClient: LlmClient = {
			async complete() {
				return okResult();
			},
		};

		const summary = await drainBackgroundJobs({
			store,
			registry,
			client: fakeClient,
			storyId: "s-img",
			gapSeconds: 600,
		});
		// 1 个已确认楼层（n1）常规配额 = 2，已被 scene_log 用满，但 image_organize 仍作为插图豁免执行
		expect(executed).toEqual(["scene_log", IMAGE_ORGANIZER_JOB_KIND]);
		expect(summary.budget?.regularUsed).toBe(2);
		expect(summary.budget?.exemptUsed.illustration).toBe(1);
		const orgJob = store
			.listBackgroundJobs({
				storyId: "s-img",
				kinds: [IMAGE_ORGANIZER_JOB_KIND],
			})
			.at(0);
		expect(orgJob?.status).toBe("done");
	});
});
