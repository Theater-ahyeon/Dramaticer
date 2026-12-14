import { describe, expect, it } from "vitest";
import {
	type BackgroundJobRegistry,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	StoryStore,
	appendReversePlayerEdit,
	createBackgroundJobRegistry,
	drainBackgroundJobs,
	editNodeKeepDownstream,
	editState,
	isCasConflictError,
	isReplayConflictError,
	replayBackgroundFromNode,
	rewriteFloorSegment,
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
	const story = store.createStory({ title: "D19 并发协议交错回归" });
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
		raw: "第一楼回复：沈砚站在雨巷口的青石阶上。",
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
		raw: "第二楼回复：沈砚推开茶馆木门，灯火微亮。",
	});
	store.appendStateDiffs([
		{
			storyId: story.id,
			nodeId: n1.id,
			path: ["character", "shenyan", "location"],
			op: "set",
			value: "雨巷口",
			source: "settler",
			reason: "初始位置",
		},
	]);
	return { storyId: story.id, u1, n1, u2, n2 };
}

function createPausedReplayClient(
	n1Id: string,
	n2Id: string,
	pauseAtCall: number,
	settledN1Location = "重放改写地点",
) {
	const reached = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<void>();
	let calls = 0;

	const client: LlmClient = {
		async complete(request: LlmRequest): Promise<LlmResult> {
			calls += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (calls === pauseAtCall) {
				reached.resolve();
				await gate.promise;
			}
			if (isSettle) {
				if (calls === 1) {
					return okResult(
						JSON.stringify([
							{
								nodeId: n1Id,
								diffs: [
									{
										path: ["character", "shenyan", "location"],
										op: "set",
										value: settledN1Location,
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
				return okResult(
					JSON.stringify([
						{ nodeId: n2Id, diffs: [], conflicts: [], beatCompleted: false },
					]),
				);
			}
			return okResult("[]");
		},
	};
	return { client, reached, gate };
}

describe("D19 ReplayProtocol 并发动作实码交错回归", () => {
	it("BranchFromHere（editNodeKeepDownstream）：staging 期间从历史楼层分支克隆推进 headRevision，重放被 CAS 中止且不提交", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);
		const { client, reached, gate } = createPausedReplayClient(n1.id, n2.id, 3);

		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reached.promise;
		expect(store.getActiveStagingReplay(storyId)).not.toBeNull();

		const revBeforeBranch = store.getHeadState(storyId).headRevision;
		const cloned = editNodeKeepDownstream(store, {
			storyId,
			nodeId: n1.id,
			raw: "第一楼改写分支：沈砚改道走向码头。",
		});
		expect(cloned.headRevision).toBeGreaterThan(revBeforeBranch);
		expect(cloned.rootNode.id).not.toBe(n1.id);

		gate.resolve();
		await expect(replayPromise).rejects.toSatisfy(isCasConflictError);

		expect(store.getActiveStagingReplay(storyId)).toBeNull();
		const committedRuns = store
			.listReplayRuns(storyId, 10)
			.filter((r) => r.status === "committed");
		expect(committedRuns).toHaveLength(0);
		// 原分支 N2 状态未被重放脏写污染
		store.ports.ledgerDiffs.invalidateStateSnapshots([n1.id]);
		const n2Loc = (
			store.getStateSnapshot(n2.id).state.character as {
				shenyan: { location: string };
			}
		).shenyan.location;
		expect(n2Loc).toBe("雨巷口");
		store.close();
	});

	it("BranchFromHere（setHead 分支切换）：staging 期间切换 head 指针推进 headRevision，重放被 CAS 中止", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, u1, n1, n2 } = seedTwoAssistantFloors(store);
		const altBranch = store.appendNode({
			storyId,
			parentId: u1.id,
			role: "assistant",
			raw: "另一条分支的回复。",
			moveHead: false,
		});
		const { client, reached, gate } = createPausedReplayClient(n1.id, n2.id, 4);

		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reached.promise;

		store.setHead(storyId, altBranch.id);
		gate.resolve();

		await expect(replayPromise).rejects.toSatisfy(isCasConflictError);
		expect(store.getActiveStagingReplay(storyId)).toBeNull();
		expect(store.getHead(storyId)?.id).toBe(altBranch.id);
		store.close();
	});

	it("EditRevisionCas：陈旧 expectedEditRevision 抛 CAS 冲突零落盘；staging 期间抛 ReplayConflictError 且事务原子回滚", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);

		expect(store.getEditRevision(storyId)).toBe(0);
		const firstEdit = editState(
			store,
			storyId,
			n2.id,
			["character", "shenyan", "location"],
			"茶馆二楼",
		);
		expect(store.getEditRevision(storyId)).toBe(1);

		const secondEdit = editState(
			store,
			storyId,
			n2.id,
			["character", "shenyan", "location"],
			"码头栈桥",
		);
		expect(store.getEditRevision(storyId)).toBe(2);

		// 1. 使用陈旧 editRevision=1 撤销 -> 抛 CasConflictError，不新增 player_edits 也不改状态
		const editsCountBeforeStale = store.listPlayerEdits(storyId).length;
		let staleError: unknown = null;
		try {
			appendReversePlayerEdit(store, {
				storyId,
				editId: secondEdit.id,
				expectedEditRevision: 1,
			});
		} catch (error) {
			staleError = error;
		}
		expect(isCasConflictError(staleError)).toBe(true);
		expect(store.getEditRevision(storyId)).toBe(2);
		expect(store.listPlayerEdits(storyId)).toHaveLength(editsCountBeforeStale);

		// 2. staging 重放进行中，即使携带最新 expectedEditRevision=2 也必须被 ReplayConflictError 拒绝且零修改
		const { client, reached, gate } = createPausedReplayClient(n1.id, n2.id, 3);
		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reached.promise;

		let stagingError: unknown = null;
		try {
			appendReversePlayerEdit(store, {
				storyId,
				editId: secondEdit.id,
				expectedEditRevision: 2,
			});
		} catch (error) {
			stagingError = error;
		}
		expect(isReplayConflictError(stagingError)).toBe(true);
		expect(store.getEditRevision(storyId)).toBe(2);
		expect(store.listPlayerEdits(storyId)).toHaveLength(editsCountBeforeStale);

		gate.resolve();
		const replayRes = await replayPromise;
		expect(replayRes.status).toBe("committed");
		// 玩家锁定的「码头栈桥」在重放提交后仍完好无损
		expect(
			(
				store.getStateSnapshot(n2.id).state.character as {
					shenyan: { location: string };
				}
			).shenyan.location,
		).toBe("码头栈桥");

		// 3. 重放结束后携带最新 expectedEditRevision=2 撤销成功，追加反向 restore 记录且回退至 firstEdit 值
		const undone = appendReversePlayerEdit(store, {
			storyId,
			editId: secondEdit.id,
			expectedEditRevision: 2,
		});
		expect(undone.undoneEditId).toBe(secondEdit.id);
		expect(undone.reverseEdit.source).toBe("restore");
		expect(undone.reverseEdit.value).toBe(firstEdit.value);
		expect(undone.editRevision).toBe(3);
		expect(store.getEditRevision(storyId)).toBe(3);
		expect(
			(
				store.getStateSnapshot(n2.id).state.character as {
					shenyan: { location: string };
				}
			).shenyan.location,
		).toBe("茶馆二楼");
		store.close();
	});

	it("UndoPointerMove：并发推进 head 后，携带旧 expectedRevision 的 setHead 指针撤销被 CAS 拒绝且不移动 head", () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);
		const captured = store.getHeadState(storyId);
		expect(captured.headNodeId).toBe(n2.id);

		// 模拟并发新回合推进 headRevision
		const concurrentNode = store.appendNode({
			storyId,
			parentId: n2.id,
			role: "user",
			raw: "并发新回合",
		});
		const afterConcurrent = store.getHeadState(storyId);
		expect(afterConcurrent.headRevision).toBe(captured.headRevision + 1);

		// D17 Ctrl+Z 使用旧快照的 CAS 尝试移回 N1 -> 抛 CasConflictError
		let casErr: unknown = null;
		try {
			store.setHead(storyId, n1.id, {
				expectedHeadId: captured.headNodeId,
				expectedRevision: captured.headRevision,
			});
		} catch (error) {
			casErr = error;
		}
		expect(isCasConflictError(casErr)).toBe(true);
		expect(store.getHeadState(storyId)).toEqual(afterConcurrent);
		expect(store.getHead(storyId)?.id).toBe(concurrentNode.id);

		// 刷新到最新 CAS 后可合法移动指针
		const moved = store.setHead(storyId, n1.id, {
			expectedHeadId: afterConcurrent.headNodeId,
			expectedRevision: afterConcurrent.headRevision,
		});
		expect(moved.id).toBe(n1.id);
		expect(store.getHeadState(storyId).headRevision).toBe(
			afterConcurrent.headRevision + 1,
		);
		store.close();
	});

	it("AdoptAndLock：staging 期间拒绝锁定状态；非重放期采纳 REPLACE 改写兄弟节点并锁定状态，保护后续重放不覆写", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);

		// 1. staging 重放期间尝试锁定状态 -> ReplayConflictError
		const { client, reached, gate } = createPausedReplayClient(n1.id, n2.id, 3);
		const replayPromise = replayBackgroundFromNode({
			store,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reached.promise;

		expect(() =>
			editState(
				store,
				storyId,
				n2.id,
				["character", "shenyan", "location"],
				"采纳后锁定地点",
			),
		).toThrow();
		try {
			editState(
				store,
				storyId,
				n2.id,
				["character", "shenyan", "location"],
				"采纳后锁定地点",
			);
		} catch (err) {
			expect(isReplayConflictError(err)).toBe(true);
		}

		gate.resolve();
		await replayPromise;

		// 2. 重放结束后执行 REPLACE 改写（生成不可变兄弟节点）+ editState 锁定，同时推进 headRevision 与 editRevision
		const headRevBefore = store.getHeadState(storyId).headRevision;
		const editRevBefore = store.getEditRevision(storyId);
		const rewritten = await rewriteFloorSegment({
			store,
			client: {
				async complete(): Promise<LlmResult> {
					return okResult("沈砚推开茶馆木门，掌柜正低头擦拭茶盏。");
				},
				stream(): never {
					throw new Error("改写测试不使用流式回复");
				},
			},
			storyId,
			nodeId: n2.id,
			quote: "沈砚推开茶馆木门，灯火微亮。",
			instruction: "改成掌柜擦茶盏",
			mode: "replace",
			persistWill: false,
		});
		expect(rewritten.node.id).not.toBe(n2.id);
		expect(store.getNode(n2.id)?.raw).toBe(
			"第二楼回复：沈砚推开茶馆木门，灯火微亮。",
		);
		expect(store.getHeadState(storyId).headRevision).toBe(headRevBefore + 1);

		editState(
			store,
			storyId,
			rewritten.node.id,
			["character", "shenyan", "location"],
			"茶馆大堂",
		);
		expect(store.getEditRevision(storyId)).toBe(editRevBefore + 1);

		// 3. 再次运行完整后台重放，新锁定状态必须保留不被覆写（I12）
		const replay2 = await replayBackgroundFromNode({
			store,
			client: {
				async complete(request: LlmRequest): Promise<LlmResult> {
					const isSettle = (request.messages[0]?.content ?? "").includes(
						"结算器",
					);
					if (isSettle) {
						return okResult(
							JSON.stringify([
								{
									nodeId: rewritten.node.id,
									diffs: [
										{
											path: ["character", "shenyan", "location"],
											op: "set",
											value: "模型试图覆写地点",
											confidence: 0.9,
											reason: "试图覆写锁定项",
										},
									],
									conflicts: [],
									beatCompleted: false,
								},
							]),
						);
					}
					return okResult("[]");
				},
			},
			storyId,
			startNodeId: rewritten.node.id,
		});
		expect(replay2.status).toBe("committed");
		expect(
			(
				store.getStateSnapshot(rewritten.node.id).state.character as {
					shenyan: { location: string };
				}
			).shenyan.location,
		).toBe("茶馆大堂");
		store.close();
	});

	it("BurstFinal：多楼群聊 burst 落盘后，若存在 staging 重放则 drainBackgroundJobs 主动避让，重放结束后再合并执行", async () => {
		const store = StoryStore.open(":memory:");
		const { storyId, n1, n2 } = seedTwoAssistantFloors(store);

		// 模拟群聊多楼 burst 连续追加后准备合并 drain
		const b1 = store.appendNode({
			storyId,
			parentId: n2.id,
			role: "assistant",
			raw: "群聊接力楼 1：林霜递过一盏热茶。",
		});
		const b2 = store.appendNode({
			storyId,
			parentId: b1.id,
			role: "assistant",
			raw: "群聊接力楼 2：周叙推门而入，袖口带雨。",
		});
		expect(store.getHead(storyId)?.id).toBe(b2.id);

		// 开启涵盖全 4 楼的 staging 重放并在第 1 次 LLM 调用处暂停
		const burstFloors = [n1.id, n2.id, b1.id, b2.id];
		const reached = Promise.withResolvers<void>();
		const gate = Promise.withResolvers<void>();
		let settleIdx = 0;
		let totalCalls = 0;
		const client: LlmClient = {
			async complete(request: LlmRequest): Promise<LlmResult> {
				totalCalls += 1;
				if (totalCalls === 1) {
					reached.resolve();
					await gate.promise;
				}
				const isSettle = (request.messages[0]?.content ?? "").includes(
					"结算器",
				);
				if (isSettle) {
					const nodeId = burstFloors[settleIdx] ?? n1.id;
					settleIdx += 1;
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
		await reached.promise;
		expect(store.getActiveStagingReplay(storyId)).not.toBeNull();

		let burstDrainExecutions = 0;
		const registry: BackgroundJobRegistry = createBackgroundJobRegistry({
			settle: {
				tier: "gap",
				enqueue: "confirmed",
				priority: 100,
				usesLlm: false,
				async handler() {
					burstDrainExecutions += 1;
				},
			},
		});

		// BurstFinal 尝试在 staging 重放期间 drain -> 必须避让，零执行！
		const blocked = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId,
			sessionEnded: true,
		});
		expect(burstDrainExecutions).toBe(0);
		expect(blocked.runs).toHaveLength(0);
		expect(
			store.listBackgroundJobs({
				storyId,
				status: "pending",
				kinds: ["settle"],
			}).length,
		).toBeGreaterThan(0);

		// 重放结束后，burstFinal 恢复合并 drain 正常执行
		gate.resolve();
		const replayRes = await replayPromise;
		expect(replayRes.status).toBe("committed");

		const drained = await drainBackgroundJobs({
			store,
			registry,
			client,
			storyId,
			sessionEnded: true,
		});
		expect(burstDrainExecutions).toBeGreaterThan(0);
		expect(drained.runs.length).toBeGreaterThan(0);
		store.close();
	});
});
