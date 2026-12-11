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
 * Pass `--assert-all-fixed` to require all 6 protocol checks to pass (exits 1 if any fails).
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

const {
	StoryStore,
	drainBackgroundJobs,
	editState,
	isCasConflictError,
	isReplayConflictError,
	replayBackgroundFromNode,
	stateTargetOf,
} = await import(coreUrl);
const { BackgroundScheduler } = await import(bgUrl);
const { TurnCoordinator } = await import(turnsUrl);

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
