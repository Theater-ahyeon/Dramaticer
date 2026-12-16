#!/usr/bin/env node
/**
 * Real-code verification & counterexample replay harness for Dramaticer's
 * Background Replay & Concurrent Story State Protocol.
 *
 * Runs directly against compiled `@dramaticer/core` and `@dramaticer/server` on an
 * isolated in-memory SQLite store (zero network calls, zero private data, zero disk mutation).
 *
 * - Guards (must PASS; exits 1 if either breaks):
 *     1. StagedWritesIsolatedOnFailure (uncommitted/failed replay diffs never leak; staging lock releases)
 *     2. CasRejectsCommittedHeadChange (head_revision advance during staging forces CasConflictError)
 * - Concurrency invariants verified 1-to-1 against real code:
 *     3. PlayerEditNeverLost (write-time ReplayConflictError on N1/N2 + commit-time watermark defense-in-depth)
 *     4. AbortOutcomeHonest (final-floor abort rejects commit inside uow.run; route reports aborted honestly)
 *     5. NoDrainDuringStagingReplay (server turns.isStoryBusy & core drainBackgroundJobs both yield during replay)
 *     6. NoTurnOverlapWithReplay (TurnCoordinator blocks both beginSession during replay & beginReplay during turn)
 *
 * - D19 concurrent action interleavings verified 1-to-1 against live compiled code:
 *     7. BranchFromHere (editNodeKeepDownstream / setHead during staging aborts replay via CAS)
 *     8. EditRevisionCas (stale expectedEditRevision -> CasConflictError; active staging -> ReplayConflictError)
 *     9. UndoPointerMove (setHead with stale expectedRevision rejected via CasConflictError without moving head)
 *    10. QueueAutoSend (TurnCoordinator blocks queued follow-up send from overlapping active staging replay)
 *    11. AdoptAndLock (staging replay blocks state lock; outside replay rewrite + lock survives future replay)
 *    12. BurstFinal (multi-floor burst coalesced schedule/drain yields during staging replay, runs after)
 *
 * Pass `--assert-all-fixed` to require all protocol checks to pass (exits 1 if any fails).
 */
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const coreUrl = pathToFileURL(
	path.join(REPO_ROOT, "packages", "core", "dist", "index.js"),
).href;
const bgUrl = pathToFileURL(
	path.join(REPO_ROOT, "packages", "server", "dist", "background.js"),
).href;
const turnsUrl = pathToFileURL(
	path.join(REPO_ROOT, "packages", "server", "dist", "turns.js"),
).href;
const memWriteUrl = pathToFileURL(
	path.join(REPO_ROOT, "packages", "server", "dist", "memory-state-write.js"),
).href;
const routesNodesUrl = pathToFileURL(
	path.join(REPO_ROOT, "packages", "server", "dist", "routes-nodes.js"),
).href;

const {
	StoryStore,
	appendReversePlayerEdit,
	applyEncryptedSyncDelta,
	drainBackgroundJobs,
	editNodeKeepDownstream,
	editState,
	exportEncryptedSyncDelta,
	isCasConflictError,
	isReplayConflictError,
	replayBackgroundFromNode,
	rewriteFloorSegment,
	stateTargetOf,
} = await import(coreUrl);
const { BackgroundScheduler } = await import(bgUrl);
const { TurnCoordinator } = await import(turnsUrl);
const { applyMemoryStateWrite } = await import(memWriteUrl);
const { handleRetractNode } = await import(routesNodesUrl);

function okResult(text) {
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

function makeStoryWithTwoAssistantFloors(store) {
	const story = store.createStory({ title: "Replay Formal Verification" });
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

/** Guard 1: StagedWritesIsolatedOnFailure — uncommitted/failed staging diffs never leak. */
async function checkStagedIsolation() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const n2Gate = Promise.withResolvers();
	const n2Reached = Promise.withResolvers();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (callIdx === 1 && isSettle) {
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
									reason: "staged N1 write",
								},
							],
							conflicts: [],
							beatCompleted: false,
						},
					]),
				);
			}
			if (callIdx === 3 && isSettle) {
				n2Reached.resolve();
				await n2Gate.promise;
				throw new Error("simulated LLM failure on floor 2");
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
	await n2Reached.promise;

	// While replay is staging after N1 wrote hp=42 at gen=1, committed reads MUST still see 80!
	store.ports.ledgerDiffs.invalidateStateSnapshots([n1.id]);
	const duringStagingHp = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	const duringStagingDiffs = store.getStateDiffs(n1.id).map((d) => d.value);

	n2Gate.resolve();
	const result = await replayPromise;
	store.ports.ledgerDiffs.invalidateStateSnapshots([n1.id]);
	const afterFailHp = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	const activeStagingAfterFail = store.getActiveStagingReplay(storyId);

	store.close();
	const holds =
		duringStagingHp === 80 &&
		!duringStagingDiffs.includes(42) &&
		result.status === "failed" &&
		afterFailHp === 80 &&
		activeStagingAfterFail === null;
	return {
		property: "StagedWritesIsolatedOnFailure",
		holds,
		duringStagingHp,
		afterFailHp,
		resultStatus: result.status,
		stagingLockReleased: activeStagingAfterFail === null,
	};
}

/** Guard 2: CasRejectsCommittedHeadChange — head_revision move before commit forces CAS failure. */
async function checkCasRejectsHeadChange() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const commitGate = Promise.withResolvers();
	const finalLlmReached = Promise.withResolvers();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (isSettle) {
				const nodeId = callIdx === 1 ? n1.id : n2.id;
				return okResult(
					JSON.stringify([
						{
							nodeId,
							diffs:
								callIdx === 1
									? [
											{
												path: ["mvu", "hp"],
												op: "set",
												value: 42,
												confidence: 0.9,
												reason: "staged N1 write",
											},
										]
									: [],
							conflicts: [],
							beatCompleted: false,
						},
					]),
				);
			}
			if (callIdx === 4) {
				finalLlmReached.resolve();
				await commitGate.promise;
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
	await finalLlmReached.promise;

	// Advance head_revision via appendNode right before replay enters commit uow.run (replay.ts:469)
	store.appendNode({
		storyId,
		parentId: n2.id,
		role: "user",
		raw: "并发新回合",
	});
	commitGate.resolve();

	let caughtCas = false;
	let committedUnexpectedly = false;
	try {
		const res = await replayPromise;
		if (res.status === "committed") committedUnexpectedly = true;
	} catch (error) {
		caughtCas = isCasConflictError(error);
	}
	const runs = store.listReplayRuns(storyId, 5);
	const committedRuns = runs.filter((r) => r.status === "committed").length;
	store.close();
	const holds = caughtCas && !committedUnexpectedly && committedRuns === 0;
	return {
		property: "CasRejectsCommittedHeadChange",
		holds,
		caughtCas,
		committedRuns,
	};
}

/** Finding 1: PlayerEditNeverLost (ancestor N1 and head N2). */
async function checkPlayerEditNeverLost(anchorKind) {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const anchorId = anchorKind === "N1" ? n1.id : n2.id;
	const n2Gate = Promise.withResolvers();
	const n2Reached = Promise.withResolvers();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (callIdx === 1 && isSettle) {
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
									reason: "replay settle N1",
								},
							],
							conflicts: [],
							beatCompleted: false,
						},
					]),
				);
			}
			if (callIdx === 3 && isSettle) {
				n2Reached.resolve();
				await n2Gate.promise;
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
	await n2Reached.promise;

	let editRejected = false;
	try {
		editState(store, storyId, anchorId, ["mvu", "hp"], 999);
	} catch (error) {
		editRejected = isReplayConflictError(error);
	}
	n2Gate.resolve();
	try {
		await replayPromise;
	} catch {
		// Replay failing or aborting on conflict also preserves the player edit.
	}
	const afterSnapshot = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	store.ports.ledgerDiffs.invalidateStateSnapshots([n1.id]);
	const afterRecomputed = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	store.close();

	const holds =
		editRejected || (afterSnapshot === 999 && afterRecomputed === 999);
	return {
		property: `PlayerEditNeverLost(${anchorKind})`,
		holds,
		editRejected,
		afterSnapshot,
		afterRecomputed,
	};
}

/** Finding 1b: Commit-time player-state watermark defense-in-depth (bypassing editState). */
async function checkPlayerEditWatermarkDefense() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const n2Gate = Promise.withResolvers();
	const n2Reached = Promise.withResolvers();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (callIdx === 1 && isSettle) {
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
									reason: "replay settle N1",
								},
							],
							conflicts: [],
							beatCompleted: false,
						},
					]),
				);
			}
			if (callIdx === 3 && isSettle) {
				n2Reached.resolve();
				await n2Gate.promise;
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
	await n2Reached.promise;

	// Bypass editState to simulate a direct low-level player state write during staging.
	store.appendStateDiffs([
		{
			storyId,
			nodeId: n2.id,
			path: ["mvu", "hp"],
			op: "set",
			value: 999,
			source: "player",
			reason: "direct low-level edit",
		},
	]);
	store.savePlayerEdit({
		storyId,
		nodeId: n2.id,
		kind: "state",
		target: stateTargetOf(["mvu", "hp"]),
		value: 999,
		locked: true,
		source: "player",
	});
	n2Gate.resolve();

	let caughtReplayConflict = false;
	try {
		await replayPromise;
	} catch (error) {
		caughtReplayConflict = isReplayConflictError(error);
	}
	const afterSnapshot = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	store.ports.ledgerDiffs.invalidateStateSnapshots([n1.id]);
	const afterRecomputed = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	const activeStagingAfter = store.getActiveStagingReplay(storyId);
	store.close();

	const holds =
		caughtReplayConflict &&
		afterSnapshot === 999 &&
		afterRecomputed === 999 &&
		activeStagingAfter === null;
	return {
		property: "PlayerEditNeverLost(WatermarkDefense)",
		holds,
		caughtReplayConflict,
		afterSnapshot,
		afterRecomputed,
		stagingLockReleased: activeStagingAfter === null,
	};
}

/** Finding 2: AbortOutcomeHonest. */
async function checkAbortOutcomeHonest() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const ac = new AbortController();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (isSettle) {
				const nodeId = callIdx === 1 ? n1.id : n2.id;
				return okResult(
					JSON.stringify([
						{ nodeId, diffs: [], conflicts: [], beatCompleted: false },
					]),
				);
			}
			if (callIdx === 4) {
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
	const dbRun = store.getReplayRun(result.runId);
	// Mirrors packages/server/src/routes-next.ts:307
	const routeReportsAborted =
		result.status !== "committed" && ac.signal.aborted === true;
	store.close();
	const holds =
		dbRun?.status === "failed" &&
		result.status === "failed" &&
		routeReportsAborted;
	return {
		property: "AbortOutcomeHonest",
		holds,
		sqliteStatus: dbRun?.status ?? null,
		resultStatus: result.status,
		routeReportsAborted,
	};
}

/** Finding 3: NoDrainDuringStagingReplay (server scheduler + core drain guard). */
async function checkNoDrainDuringReplay() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const turns = new TurnCoordinator();
	const replaySession = turns.beginReplay(storyId, {
		meta: { startNodeId: n1.id },
	});
	assert.ok(replaySession !== null);

	// Mirrors packages/server/src/server.ts:281
	const isStoryBusy = (id) => turns.isStoryBusy(id);
	let schedulerRanHandler = false;
	const scheduler = new BackgroundScheduler({
		store,
		runtime: {
			async get() {
				return {
					backgroundClient: {
						async complete() {
							return okResult("[]");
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
							schedulerRanHandler = true;
						},
					},
				],
			]),
		isStoryBusy,
		log: () => {},
	});

	const busyDuringReplay = isStoryBusy(storyId);
	store.enqueueMissingBackgroundJobs({
		storyId,
		kinds: ["settle"],
		conditions: { settle: "confirmed" },
	});
	assert.ok(
		store.listBackgroundJobs({ storyId, status: "pending", kinds: ["settle"] })
			.length > 0,
	);
	scheduler.schedule(storyId);
	await scheduler.waitForIdle();
	const schedulerSkippedDuringReplay = !schedulerRanHandler;
	replaySession.finish("completed");
	scheduler.schedule(storyId);
	await scheduler.waitForIdle();
	const schedulerRanAfterReplay = schedulerRanHandler;
	await scheduler.close();

	// Also verify core drainBackgroundJobs yields directly when SQLite has a 'staging' replay run.
	const gen = store.ports.replay.allocateNextGeneration(storyId);
	store.ports.replay.createReplayRun({
		id: "staging-check-run",
		storyId,
		mode: "llm",
		status: "staging",
		branchPathHash: "hash-check",
		startNodeId: n1.id,
		endNodeId: n2.id,
		replayGeneration: gen,
	});
	store.enqueueMissingBackgroundJobs({
		storyId,
		kinds: ["extract"],
		conditions: { extract: "confirmed" },
	});
	assert.ok(
		store.listBackgroundJobs({ storyId, status: "pending", kinds: ["extract"] })
			.length > 0,
	);
	let coreDrainRanHandler = false;
	const drainResult = await drainBackgroundJobs({
		store,
		client: {
			async complete() {
				return okResult("[]");
			},
		},
		storyId,
		sessionEnded: true,
		registry: new Map([
			[
				"extract",
				{
					kind: "extract",
					tier: "gap",
					enqueue: "confirmed",
					priority: 100,
					usesLlm: false,
					async handler() {
						coreDrainRanHandler = true;
					},
				},
			],
		]),
	});
	store.close();
	return {
		property: "NoDrainDuringStagingReplay",
		holds:
			busyDuringReplay &&
			schedulerSkippedDuringReplay &&
			schedulerRanAfterReplay &&
			!coreDrainRanHandler &&
			drainResult.runs.length === 0,
		busyDuringReplay,
		schedulerSkippedDuringReplay,
		schedulerRanAfterReplay,
		coreDrainRanHandler,
		coreDrainRuns: drainResult.runs.length,
	};
}

/** Finding 4: NoTurnOverlapWithReplay (both directions in TurnCoordinator). */
async function checkNoTurnOverlapWithReplay() {
	const turns = new TurnCoordinator();
	const storyId = "story-1";
	// Direction A: replay active -> foreground turn must be rejected
	const replaySession = turns.beginReplay(storyId, {
		meta: { startNodeId: "n1" },
	});
	assert.ok(replaySession !== null);
	const turnDuringReplay = turns.beginSession(storyId);
	const ticketDuringReplay = turns.begin(storyId);
	const overlapWhenReplayFirst =
		turnDuringReplay !== null ||
		ticketDuringReplay !== null ||
		(turns.isActive(storyId) && turns.replay.isActive(storyId));
	turnDuringReplay?.discard();
	ticketDuringReplay?.release();
	replaySession.discard();

	// Direction B: foreground turn active -> replay must be rejected atomically
	const turnSession = turns.beginSession(storyId);
	assert.ok(turnSession !== null);
	const replayDuringTurn = turns.beginReplay(storyId, {
		meta: { startNodeId: "n1" },
	});
	const overlapWhenTurnFirst =
		replayDuringTurn !== null ||
		(turns.isActive(storyId) && turns.replay.isActive(storyId));
	replayDuringTurn?.discard();
	turnSession.discard();

	return {
		property: "NoTurnOverlapWithReplay",
		holds: !overlapWhenReplayFirst && !overlapWhenTurnFirst,
		overlapWhenReplayFirst,
		overlapWhenTurnFirst,
	};
}

/** D19-1: BranchFromHere (editNodeKeepDownstream / setHead) aborts staging replay via CAS. */
async function checkD19BranchFromHere() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const gate = Promise.withResolvers();
	const reached = Promise.withResolvers();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (callIdx === 3 && isSettle) {
				reached.resolve();
				await gate.promise;
			}
			if (isSettle) {
				const nodeId = callIdx === 1 ? n1.id : n2.id;
				return okResult(
					JSON.stringify([
						{
							nodeId,
							diffs:
								callIdx === 1
									? [
											{
												path: ["mvu", "hp"],
												op: "set",
												value: 42,
												confidence: 0.9,
												reason: "staged N1 write",
											},
										]
									: [],
							conflicts: [],
							beatCompleted: false,
						},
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

	const revBefore = store.getHeadState(storyId).headRevision;
	const cloned = editNodeKeepDownstream(store, {
		storyId,
		nodeId: n1.id,
		raw: "分支克隆改写的第一楼回复。",
	});
	gate.resolve();

	let caughtCas = false;
	try {
		await replayPromise;
	} catch (error) {
		caughtCas = isCasConflictError(error);
	}
	const committedRuns = store
		.listReplayRuns(storyId, 10)
		.filter((r) => r.status === "committed").length;
	const stagingCleared = store.getActiveStagingReplay(storyId) === null;
	store.close();
	const holds =
		cloned.headRevision > revBefore &&
		caughtCas &&
		committedRuns === 0 &&
		stagingCleared;
	return {
		property: "D19:BranchFromHere",
		holds,
		caughtCas,
		committedRuns,
		stagingCleared,
	};
}

/** D19-2: EditRevisionCas (stale expectedEditRevision -> CAS 409; staging replay -> ReplayConflictError). */
async function checkD19EditRevisionCas() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	editState(store, storyId, n2.id, ["mvu", "hp"], 100);
	const edit2 = editState(store, storyId, n2.id, ["mvu", "hp"], 200);
	const editRevBefore = store.getEditRevision(storyId);
	const editCountBefore = store.listPlayerEdits(storyId).length;

	// 1. Stale expectedEditRevision must throw CasConflictError with zero mutation
	let staleCaughtCas = false;
	try {
		appendReversePlayerEdit(store, {
			storyId,
			editId: edit2.id,
			expectedEditRevision: editRevBefore - 1,
		});
	} catch (error) {
		staleCaughtCas = isCasConflictError(error);
	}
	const unchangedAfterStale =
		store.getEditRevision(storyId) === editRevBefore &&
		store.listPlayerEdits(storyId).length === editCountBefore;

	// 2. Active staging replay must reject even matching expectedEditRevision with ReplayConflictError
	const gate = Promise.withResolvers();
	const reached = Promise.withResolvers();
	let callIdx = 0;
	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (callIdx === 3 && isSettle) {
				reached.resolve();
				await gate.promise;
			}
			if (isSettle) {
				const nodeId = callIdx === 1 ? n1.id : n2.id;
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

	let stagingCaughtReplayConflict = false;
	try {
		appendReversePlayerEdit(store, {
			storyId,
			editId: edit2.id,
			expectedEditRevision: editRevBefore,
		});
	} catch (error) {
		stagingCaughtReplayConflict = isReplayConflictError(error);
	}
	const unchangedAfterStaging =
		store.getEditRevision(storyId) === editRevBefore &&
		store.listPlayerEdits(storyId).length === editCountBefore;

	gate.resolve();
	const replayRes = await replayPromise;
	const undone = appendReversePlayerEdit(store, {
		storyId,
		editId: edit2.id,
		expectedEditRevision: editRevBefore,
	});
	const hpAfterUndo = store.getStateSnapshot(n2.id).state?.mvu?.hp;
	store.close();

	const holds =
		staleCaughtCas &&
		unchangedAfterStale &&
		stagingCaughtReplayConflict &&
		unchangedAfterStaging &&
		replayRes.status === "committed" &&
		undone.reverseEdit.source === "restore" &&
		undone.editRevision === editRevBefore + 1 &&
		hpAfterUndo === 100;
	return {
		property: "D19:EditRevisionCas",
		holds,
		staleCaughtCas,
		stagingCaughtReplayConflict,
		hpAfterUndo,
	};
}

/** D19-3: UndoPointerMove rejects via CAS when head moved concurrently. */
async function checkD19UndoPointerMove() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const captured = store.getHeadState(storyId);
	const newer = store.appendNode({
		storyId,
		parentId: n2.id,
		role: "user",
		raw: "并发新回合",
	});
	const afterMove = store.getHeadState(storyId);

	let caughtCas = false;
	try {
		store.setHead(storyId, n1.id, {
			expectedHeadId: captured.headNodeId,
			expectedRevision: captured.headRevision,
		});
	} catch (error) {
		caughtCas = isCasConflictError(error);
	}
	const headPreserved =
		store.getHead(storyId)?.id === newer.id &&
		store.getHeadState(storyId).headRevision === afterMove.headRevision;
	const moved = store.setHead(storyId, n1.id, {
		expectedHeadId: afterMove.headNodeId,
		expectedRevision: afterMove.headRevision,
	});
	store.close();
	const holds = caughtCas && headPreserved && moved.id === n1.id;
	return {
		property: "D19:UndoPointerMove",
		holds,
		caughtCas,
		headPreserved,
	};
}

/** D19-4: QueueAutoSend / TurnCoordinator mutual exclusion prevents overlap with active replay. */
async function checkD19QueueAutoSend() {
	const turns = new TurnCoordinator();
	const storyId = "story-d19-queue";

	// 1. Active foreground turn starts; player queues a follow-up message.
	const turn1 = turns.beginSession(storyId);
	assert.ok(turn1 !== null);
	// While turn1 is active, queued auto-send cannot start yet.
	const queuedDuringTurn1 = turns.beginSession(storyId);
	assert.equal(queuedDuringTurn1, null);

	// 2. turn1 finishes; a staging replay acquires TurnCoordinator before queued send fires.
	turn1.finish("completed");
	const replaySession = turns.beginReplay(storyId, {
		meta: { startNodeId: "n1" },
	});
	assert.ok(replaySession !== null);

	// 3. Queued auto-send attempts beginSession -> must be rejected (null) with zero overlap!
	const queuedDuringReplay = turns.beginSession(storyId);
	const overlap =
		queuedDuringReplay !== null ||
		(turns.isActive(storyId) && turns.replay.isActive(storyId));

	// 4. Once replay finishes, queued auto-send can run and blocks any concurrent replay.
	replaySession.finish("completed");
	const queuedAfterReplay = turns.beginSession(storyId);
	const replayDuringQueued =
		queuedAfterReplay !== null
			? turns.beginReplay(storyId, { meta: { startNodeId: "n1" } })
			: null;
	queuedAfterReplay?.finish("completed");

	const holds =
		queuedDuringTurn1 === null &&
		queuedDuringReplay === null &&
		!overlap &&
		queuedAfterReplay !== null &&
		replayDuringQueued === null;
	return {
		property: "D19:QueueAutoSend",
		holds,
		overlap,
		queuedAfterReplayStarted: queuedAfterReplay !== null,
		replayBlockedDuringQueued: replayDuringQueued === null,
	};
}

/** D19-5: AdoptAndLock rejected during staging replay; outside replay bumps headRev/editRev cleanly. */
async function checkD19AdoptAndLock() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const gate = Promise.withResolvers();
	const reached = Promise.withResolvers();
	let callIdx = 0;

	const client = {
		async complete(request) {
			callIdx += 1;
			const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
			if (callIdx === 3 && isSettle) {
				reached.resolve();
				await gate.promise;
			}
			if (isSettle) {
				const nodeId = callIdx === 1 ? n1.id : n2.id;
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

	let lockRejectedDuringReplay = false;
	try {
		editState(store, storyId, n2.id, ["mvu", "hp"], 777);
	} catch (error) {
		lockRejectedDuringReplay = isReplayConflictError(error);
	}
	gate.resolve();
	await replayPromise;

	const headRevBefore = store.getHeadState(storyId).headRevision;
	const editRevBefore = store.getEditRevision(storyId);
	const rewritten = await rewriteFloorSegment({
		store,
		client: {
			async complete() {
				return okResult("沈砚改道走向灯火深处。");
			},
		},
		storyId,
		nodeId: n2.id,
		quote: "沈砚继续前进。",
		instruction: "改成走向灯火深处",
		mode: "replace",
		persistWill: false,
	});
	editState(store, storyId, rewritten.node.id, ["mvu", "hp"], 777);
	const headRevAfter = store.getHeadState(storyId).headRevision;
	const editRevAfter = store.getEditRevision(storyId);
	const hpAfter = store.getStateSnapshot(rewritten.node.id).state?.mvu?.hp;
	store.close();

	const holds =
		lockRejectedDuringReplay &&
		rewritten.node.id !== n2.id &&
		headRevAfter === headRevBefore + 1 &&
		editRevAfter === editRevBefore + 1 &&
		hpAfter === 777;
	return {
		property: "D19:AdoptAndLock",
		holds,
		lockRejectedDuringReplay,
		headRevBumped: headRevAfter === headRevBefore + 1,
		editRevBumped: editRevAfter === editRevBefore + 1,
		hpAfter,
	};
}

/** D19-6: BurstFinal coalesced drain does not run during staging replay, drains once replay ends. */
async function checkD19BurstFinal() {
	const store = StoryStore.open(":memory:");
	const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
	const b1 = store.appendNode({
		storyId,
		parentId: n2.id,
		role: "assistant",
		raw: "群聊接力 1",
	});
	store.appendNode({
		storyId,
		parentId: b1.id,
		role: "assistant",
		raw: "群聊接力 2",
	});

	const turns = new TurnCoordinator();
	const replaySession = turns.beginReplay(storyId, {
		meta: { startNodeId: n1.id },
	});
	assert.ok(replaySession !== null);

	let handlerCalls = 0;
	const scheduler = new BackgroundScheduler({
		store,
		runtime: {
			async get() {
				return {
					backgroundClient: {
						async complete() {
							return okResult("[]");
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
							handlerCalls += 1;
						},
					},
				],
			]),
		isStoryBusy: (id) => turns.isStoryBusy(id),
		log: () => {},
	});

	store.enqueueMissingBackgroundJobs({
		storyId,
		kinds: ["settle"],
		conditions: { settle: "confirmed" },
	});
	// Repeated burst schedule calls while staging replay is active -> must coalesce and yield!
	scheduler.schedule(storyId);
	scheduler.schedule(storyId);
	await scheduler.waitForIdle();
	const skippedDuringReplay = handlerCalls === 0;

	// Finish replay -> burstFinal drains cleanly
	replaySession.finish("completed");
	scheduler.schedule(storyId);
	await scheduler.waitForIdle();
	const ranAfterReplay = handlerCalls > 0;
	await scheduler.close();
	store.close();

	return {
		property: "D19:BurstFinal",
		holds: skippedDuringReplay && ranAfterReplay,
		skippedDuringReplay,
		ranAfterReplay,
		handlerCalls,
	};
}

/** W4-A Finding: SyncApplyDelta inserts locked player_edits without bumping edit_revision or materializing state_diffs. */
async function checkW4SyncApplyDelta() {
	const storeA = StoryStore.open(":memory:");
	const storeB = StoryStore.open(":memory:");
	try {
		const story = storeA.createStory({ title: "Sync ApplyDelta Formal Check" });
		const n1 = storeA.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "同步校验一楼",
		});
		const n2 = storeA.appendNode({
			storyId: story.id,
			parentId: n1.id,
			role: "assistant",
			raw: "同步校验二楼",
		});
		storeA.setHead(story.id, n2.id);

		const delta1 = exportEncryptedSyncDelta(storeA, { passphrase: "secret" });
		applyEncryptedSyncDelta(storeB, {
			passphrase: "secret",
			envelope: delta1.envelope,
		});

		// Device A edits & locks ["mvu","hp"] = 99 -> syncs delta2 to Device B
		editState(storeA, story.id, n2.id, ["mvu", "hp"], 99);
		const delta2 = exportEncryptedSyncDelta(storeA, {
			passphrase: "secret",
			sinceSeq: delta1.summary.toSeq,
		});
		const res2 = applyEncryptedSyncDelta(storeB, {
			passphrase: "secret",
			envelope: delta2.envelope,
		});
		const editRevAfterLockedSync = storeB.getEditRevision(story.id);
		const lockedPathsAfterSync = storeB.ports.playerEdits.listLockedStatePaths(
			story.id,
			n2.id,
		);
		const snapshotHpAfterSync =
			storeB.getStateSnapshot(n2.id).state?.mvu?.hp ?? null;

		// Device B makes a local edit (editRev = 1), receives another remote player_edit (delta3),
		// then attempts reverse undo with stale expectedEditRevision = 1 -> must fail with CasConflictError!
		const localEditB = editState(storeB, story.id, n2.id, ["mvu", "mp"], 50);
		const revBeforeDelta3 = storeB.getEditRevision(story.id);
		editState(storeA, story.id, n2.id, ["mvu", "hp"], 42);
		const delta3 = exportEncryptedSyncDelta(storeA, {
			passphrase: "secret",
			sinceSeq: delta2.summary.toSeq,
		});
		applyEncryptedSyncDelta(storeB, {
			passphrase: "secret",
			envelope: delta3.envelope,
		});
		const revAfterDelta3 = storeB.getEditRevision(story.id);
		let staleUndoRejectedByCas = false;
		try {
			appendReversePlayerEdit(storeB, {
				storyId: story.id,
				editId: localEditB.id,
				expectedEditRevision: revBeforeDelta3,
			});
		} catch (error) {
			staleUndoRejectedByCas = isCasConflictError(error);
		}

		const adoptLockBackedByRev =
			lockedPathsAfterSync.length > 0 && editRevAfterLockedSync >= 1;
		const lockedValueMaterialized = snapshotHpAfterSync === 99;
		const holds =
			res2.playerEditsInserted === 1 &&
			adoptLockBackedByRev &&
			lockedValueMaterialized &&
			revAfterDelta3 > revBeforeDelta3 &&
			staleUndoRejectedByCas;
		return {
			property: "W4:SyncApplyDelta(AdoptLockSafe/EditRevisionCasSafe/PlayerEditNeverLost)",
			holds,
			editRevAfterLockedSync,
			lockedPathsCount: lockedPathsAfterSync.length,
			snapshotHpAfterSync,
			revBeforeDelta3,
			revAfterDelta3,
			staleUndoRejectedByCas,
		};
	} finally {
		storeA.close();
		storeB.close();
	}
}

/** W4-A LWW: concurrent edits on the same (node_id, target) converge to the max-HLC winner and a stale synced edit never overwrites the newer local locked value. */
async function checkW4SyncLwwConvergence() {
	const kdf = { N: 1024, r: 8, p: 1, keyLen: 32 };
	const pass = "lww-convergence-pass";
	const storeA = StoryStore.open(":memory:");
	const storeB = StoryStore.open(":memory:");
	try {
		const s = storeA.createStory({ title: "LWW 收敛校验" });
		const n1 = storeA.appendNode({
			storyId: s.id,
			parentId: null,
			role: "assistant",
			raw: "共同基线楼层",
		});
		storeA.setHead(s.id, n1.id);
		const base = exportEncryptedSyncDelta(storeA, {
			passphrase: pass,
			nowMs: 1_734_000_000_000,
			kdfParams: kdf,
		});
		applyEncryptedSyncDelta(storeB, {
			passphrase: pass,
			envelope: base.envelope,
			nowMs: 1_734_000_000_500,
		});

		editState(storeA, s.id, n1.id, ["mvu", "hp"], 60);
		const deltaA = exportEncryptedSyncDelta(storeA, {
			passphrase: pass,
			sinceSeq: base.summary.toSeq,
			nowMs: 1_734_000_010_000,
			kdfParams: kdf,
		});
		editState(storeB, s.id, n1.id, ["mvu", "hp"], 95);
		const deltaB = exportEncryptedSyncDelta(storeB, {
			passphrase: pass,
			nowMs: 1_734_000_090_000,
			kdfParams: kdf,
		});

		applyEncryptedSyncDelta(storeA, {
			passphrase: pass,
			envelope: deltaB.envelope,
			nowMs: 1_734_000_100_000,
		});
		// B already holds the newer local edit (95); applying A's older delta must not overwrite it.
		applyEncryptedSyncDelta(storeB, {
			passphrase: pass,
			envelope: deltaA.envelope,
			nowMs: 1_734_000_100_000,
		});

		const hpA = storeA.getStateSnapshot(n1.id).state?.mvu?.hp ?? null;
		const hpB = storeB.getStateSnapshot(n1.id).state?.mvu?.hp ?? null;
		const lockedA =
			storeA.ports.playerEdits.listLockedStatePaths(s.id, n1.id).length;
		const lockedB =
			storeB.ports.playerEdits.listLockedStatePaths(s.id, n1.id).length;
		const heldValueA = storeA.ports.playerEdits.getLockedEditValue(
			s.id,
			"state",
			JSON.stringify(["mvu", "hp"]),
			n1.id,
		);
		const heldValueB = storeB.ports.playerEdits.getLockedEditValue(
			s.id,
			"state",
			JSON.stringify(["mvu", "hp"]),
			n1.id,
		);
		const holds =
			hpA === 95 &&
			hpB === 95 &&
			heldValueA === 95 &&
			heldValueB === 95 &&
			lockedA === 1 &&
			lockedB === 1;
		return {
			property: "W4:SyncLwwConvergence(PlayerEditNeverLost)",
			holds,
			hpA,
			hpB,
			heldValueA,
			heldValueB,
			lockedA,
			lockedB,
		};
	} finally {
		storeA.close();
		storeB.close();
	}
}

/** W1 Guard: applyMemoryStateWrite rejects stale expectedEditRevision with CasConflictError. */
async function checkW1MemoryStateWriteEditRevCas() {
	const store = StoryStore.open(":memory:");
	try {
		const { storyId, n2 } = makeStoryWithTwoAssistantFloors(store);
		editState(store, storyId, n2.id, ["mvu", "hp"], 90);
		const currentRev = store.getEditRevision(storyId);
		let staleCaughtCas = false;
		try {
			applyMemoryStateWrite(store, storyId, n2.id, {
				path: ["mvu", "hp"],
				value: 50,
				locked: true,
				expectedEditRevision: currentRev - 1,
			});
		} catch (error) {
			staleCaughtCas = isCasConflictError(error);
		}
		applyMemoryStateWrite(store, storyId, n2.id, {
			path: ["mvu", "hp"],
			value: 55,
			locked: true,
			expectedEditRevision: currentRev,
		});
		const hpAfter = store.getStateSnapshot(n2.id).state?.mvu?.hp ?? null;
		const matchingSucceeded =
			hpAfter === 55 && store.getEditRevision(storyId) === currentRev + 1;
		const holds = staleCaughtCas && matchingSucceeded;
		return {
			property: "W1:MemoryStateWriteEditRevCas",
			holds,
			staleCaughtCas,
			matchingSucceeded,
			hpAfter,
		};
	} finally {
		store.close();
	}
}

/** ADR-0179 Finding 1: RetractNodeBranch mutates head/edit revisions during active foreground turn or staging replay. */
async function checkAdr0179RetractDuringBusy() {
	// Case A: Active foreground turn in TurnCoordinator -> handleRetractNode (routes-nodes.ts:402-451)
	const storeTurn = StoryStore.open(":memory:");
	let rejectedDuringTurn = false;
	let httpStatusDuringTurn = null;
	let headMovedDuringTurn = false;
	try {
		const { storyId, n2 } = makeStoryWithTwoAssistantFloors(storeTurn);
		const turns = new TurnCoordinator();
		const turnSession = turns.beginSession(storyId);
		assert.ok(turnSession !== null);
		const revBefore = storeTurn.getHeadState(storyId).headRevision;
		const fakeReq = {
			async *[Symbol.asyncIterator]() {
				yield Buffer.from(
					JSON.stringify({
						expectedHeadId: n2.id,
						expectedHeadRevision: revBefore,
					}),
				);
			},
		};
		const fakeRes = {
			statusCode: 0,
			headers: {},
			body: "",
			writeHead(code, headers) {
				this.statusCode = code;
				this.headers = headers ?? {};
			},
			end(chunk) {
				if (chunk) this.body += String(chunk);
			},
		};
		try {
			await handleRetractNode(
				fakeReq,
				fakeRes,
				{
					store: storeTurn,
					turns,
					maxJsonBodyBytes: 1024 * 1024,
				},
				storyId,
				n2.id,
			);
			httpStatusDuringTurn = fakeRes.statusCode;
		} catch (error) {
			httpStatusDuringTurn = error?.status ?? 409;
			rejectedDuringTurn =
				httpStatusDuringTurn === 409 || isReplayConflictError(error);
		}
		headMovedDuringTurn =
			storeTurn.getHeadState(storyId).headRevision !== revBefore;
		turnSession.discard();
	} finally {
		storeTurn.close();
	}

	// Case B: Active staging replay in SQLite -> store.retractNodeBranch (story-purge.ts:320-412)
	const storeReplay = StoryStore.open(":memory:");
	let rejectedDuringStaging = false;
	let headMovedDuringStaging = false;
	let editRevBumpedDuringStaging = false;
	try {
		const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(storeReplay);
		const gate = Promise.withResolvers();
		const reached = Promise.withResolvers();
		let callIdx = 0;
		const client = {
			async complete(request) {
				callIdx += 1;
				const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
				if (callIdx === 3 && isSettle) {
					reached.resolve();
					await gate.promise;
				}
				if (isSettle) {
					const nodeId = callIdx === 1 ? n1.id : n2.id;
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
			store: storeReplay,
			client,
			storyId,
			startNodeId: n1.id,
		});
		await reached.promise;

		const revBefore = storeReplay.getHeadState(storyId).headRevision;
		const editRevBefore = storeReplay.getEditRevision(storyId);
		try {
			storeReplay.retractNodeBranch(storyId, n2.id, {
				expectedHeadId: n2.id,
				expectedRevision: revBefore,
			});
		} catch (error) {
			rejectedDuringStaging = isReplayConflictError(error);
		}
		headMovedDuringStaging =
			storeReplay.getHeadState(storyId).headRevision !== revBefore;
		editRevBumpedDuringStaging =
			storeReplay.getEditRevision(storyId) !== editRevBefore;
		gate.resolve();
		try {
			await replayPromise;
		} catch {
			// Replay fails CAS after retract mutated head_revision underneath it.
		}
	} finally {
		storeReplay.close();
	}

	const holds =
		rejectedDuringTurn &&
		!headMovedDuringTurn &&
		rejectedDuringStaging &&
		!headMovedDuringStaging &&
		!editRevBumpedDuringStaging;
	return {
		property: "ADR0179:RetractNodeBranch(RetractBranchSafe)",
		holds,
		rejectedDuringTurn,
		httpStatusDuringTurn,
		headMovedDuringTurn,
		rejectedDuringStaging,
		headMovedDuringStaging,
		editRevBumpedDuringStaging,
	};
}

/** ADR-0179 Finding 2: purgeStoryPermanently deletes story & replay_runs while a staging replay is live. */
async function checkAdr0179PurgeDuringStaging() {
	const store = StoryStore.open(":memory:");
	try {
		const { storyId, n1, n2 } = makeStoryWithTwoAssistantFloors(store);
		const gate = Promise.withResolvers();
		const reached = Promise.withResolvers();
		let callIdx = 0;
		const client = {
			async complete(request) {
				callIdx += 1;
				const isSettle = (request.messages[0]?.content ?? "").includes("结算器");
				if (callIdx === 3 && isSettle) {
					reached.resolve();
					await gate.promise;
				}
				if (isSettle) {
					const nodeId = callIdx === 1 ? n1.id : n2.id;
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

		let rejectedDuringStaging = false;
		let purgedWhileStaging = false;
		try {
			const res = store.purgeStoryPermanently(storyId);
			purgedWhileStaging = res.purgedNodes > 0;
		} catch (error) {
			rejectedDuringStaging = isReplayConflictError(error);
		}
		const storyDeletedDuringStaging = store.getStory(storyId) === null;
		gate.resolve();
		let replayErrorAfterPurge = null;
		try {
			await replayPromise;
		} catch (error) {
			replayErrorAfterPurge =
				error instanceof Error ? error.message : String(error);
		}

		const holds =
			rejectedDuringStaging &&
			!purgedWhileStaging &&
			!storyDeletedDuringStaging;
		return {
			property: "ADR0179:PurgeStoryPermanently(PurgeStorySafe)",
			holds,
			rejectedDuringStaging,
			purgedWhileStaging,
			storyDeletedDuringStaging,
			replayErrorAfterPurge,
		};
	} finally {
		store.close();
	}
}

const assertAllFixed = process.argv.includes("--assert-all-fixed");

const guards = [
	await checkStagedIsolation(),
	await checkCasRejectsHeadChange(),
];
const findings = [
	await checkPlayerEditNeverLost("N1"),
	await checkPlayerEditNeverLost("N2"),
	await checkPlayerEditWatermarkDefense(),
	await checkAbortOutcomeHonest(),
	await checkNoDrainDuringReplay(),
	await checkNoTurnOverlapWithReplay(),
	await checkD19BranchFromHere(),
	await checkD19EditRevisionCas(),
	await checkD19UndoPointerMove(),
	await checkD19QueueAutoSend(),
	await checkD19AdoptAndLock(),
	await checkD19BurstFinal(),
	await checkW4SyncApplyDelta(),
	await checkW4SyncLwwConvergence(),
	await checkW1MemoryStateWriteEditRevCas(),
	await checkAdr0179RetractDuringBusy(),
	await checkAdr0179PurgeDuringStaging(),
];

console.log(JSON.stringify({ guards, findings }, null, 2));

const guardFailed = guards.some((g) => !g.holds);
const findingOpen = findings.some((f) => !f.holds);
if (guardFailed) {
	console.error("REGRESSION: One or more passing replay safety guards failed!");
	process.exit(1);
}
if (assertAllFixed && findingOpen) {
	console.error("OPEN FINDINGS: One or more formal-verification findings still reproduce.");
	process.exit(1);
}
process.exit(0);
