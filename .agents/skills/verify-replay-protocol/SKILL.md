---
name: verify-replay-protocol
description: "Formally verify Dramaticer's Background Replay-from-Node & Concurrent Story State Protocol (TLA+ / TLC + real-code counterexample harness). Use whenever modifying background replay, replay staging, ledger diff generation visibility, player state locks, replay abort/route guards, TurnCoordinator mutual exclusion, or BackgroundScheduler drain preemption."
---

# Verify Dramaticer Background Replay & Concurrent Story State Protocol

Exhaustively model-checks interleavings across Dramaticer's background replay-from-node flow, SQLite generation visibility, player state edit/lock writes, foreground turns, replay cancellation, and background scheduler drain.

## When to run this check

Run this skill before finishing any change that touches any file in the **Coverage Record** below, or any code that:
- reads or writes `replay_runs`, `replay_run_nodes`, `state_diffs.replay_generation`, or `state_snapshots`,
- calls `replayBackgroundFromNode`, `recomputeBackgroundFromNode`, `editState`, or `drainBackgroundJobs`,
- changes mutual exclusion or busy predicates in `TurnCoordinator`, `routes-next.ts`, `turns.ts`, `server.ts`, or `background.ts`.

## Sync Anchor & Coverage Record

- **Sync base commit:** `de296ee20c6d0396ba3b9a930c6352de63338216`（覆盖文件以 `scripts/run-check.mjs` 中的 19 个 SHA-256 哈希为准确认）。
- **Rule:** Move `SYNC_COMMIT` and `COVERED_FILES` hashes in `scripts/run-check.mjs` forward **only after** you have inspected every diff in the covered files and confirmed that `model/ReplayProtocol.tla` accurately describes the updated code.

| File | Covered Functions / Responsibilities |
|---|---|
| `packages/core/src/background/replay.ts` | `replayBackgroundFromNode`, `assertReplayCas`, floor loop `await` boundaries, commit-time `signal.aborted` & player-state watermark guards, final `uow.run` commit & failure path |
| `packages/core/src/background/replay-staging.ts` | `createReplayStagingStore` generation-scoped `state_diffs` writes and deferred mutation buffer |
| `packages/core/src/store/ports/ledger-diffs-port.ts` | `SqliteLedgerDiffsPort.appendStateDiffs`, `getStateDiffs`, `effectiveDiffGenSql`, `#dropLockedStateDiffs` |
| `packages/core/src/store/ports/player-edits-port.ts` | `SqlitePlayerEditsPort.savePlayerEdit` (`edit_revision` bump), `listLockedStatePaths` (ancestor-path lock inheritance) |
| `packages/core/src/store/repos/replay.ts` | `ReplayRepo.allocateNextGeneration`, `createReplayRun`, `commitReplayRun`, `failReplayRun` |
| `packages/core/src/store/repos/story-purge.ts` | `StoryPurgeRepo.purgeStoryPermanently` & `retractNodeBranch` (ADR-0179 story purge and head rollback/archive) |
| `packages/core/src/edits/index.ts` | `appendReversePlayerEdit` (`expectedEditRevision` CAS + `applyPlayerDiffEdit` active-staging `ReplayConflictError`), `editState` (player direct state diff + lock anchor) |
| `packages/core/src/background/drain.ts` | `drainBackgroundJobs` `isStoryBusy` and `store.getActiveStagingReplay` preemption checks |
| `packages/core/src/store/encrypted-sync.ts` | `applyEncryptedSyncDelta` direct `player_edits` / `stories` writes during encrypted incremental sync |
| `packages/server/src/memory-state-write.ts` | `applyMemoryStateWrite` active-staging `ReplayConflictError` + optional `expectedEditRevision` CAS guards (covers edit, lock, and `locked: false` unlock) |
| `packages/server/src/routes-next.ts` | `POST /api/stories/:id/background/replay` via `turns.beginReplay`, honest post-commit `result.status !== "committed" && stream.signal.aborted` handling, `/background/replay/abort` |
| `packages/server/src/routes-nodes.ts` | `handleRetractNode` (`POST /api/stories/:id/nodes/:nodeId/retract` -> `store.retractNodeBranch`) |
| `packages/server/src/routes-rp-actions.ts` | `handleEditKeepDownstream` and `handleUndoEdit` `turns.isStoryBusy` + CAS guards (`expectedRevision` / `expectedEditRevision`) |
| `packages/server/src/routes-stories.ts` | `handleStory` `DELETE /api/stories/:id?permanent=true` (scheduler pause, active session abort, `disposeStory`, `store.purgeStoryPermanently`) |
| `packages/server/src/routes-wiki-diff.ts` | `POST /api/stories/:id/import/wiki-diff` -> `applyObsidianWikiDiff` -> `editState` active-staging `ReplayConflictError` (409) guard |
| `packages/server/src/routes-sync.ts` | `POST /api/sync/apply-delta` -> `applyEncryptedSyncDelta` |
| `packages/server/src/turns.ts` | `TurnCoordinator.isActive`, `isStoryBusy`, `beginSession`, `begin`, `beginReplay`, `handleTurnStream` |
| `packages/server/src/server.ts` | `BackgroundScheduler` `isStoryBusy: (storyId) => turns.isStoryBusy(storyId)` wiring |
| `packages/server/src/background.ts` | `BackgroundScheduler.#startPump` (synchronous-skip re-entrancy guard), `#runQueue` busy skip check, fair-bucket rotation & `unschedule` |

## Properties Verified

| Property | Plain-Sentence Promise | User Harm if Broken | Status at Sync |
|---|---|---|---|
| `PlayerEditNeverLost` | Once a player edits and locks a ledger state value on floor `N1` or head `N2`, committed diffs and snapshots must keep the player's value (`playerVal`). | Silent loss of player-locked state edits (violates I12 / G5); background replay or unmaterialized sync overwrites/hides manual corrections. | **PASSES** |
| `AbortOutcomeHonest` | The server must never commit a replay in SQLite while reporting to the client that the replay was aborted. | Split-brain state: UI tells user the replay was canceled while SQLite permanently flipped generations and marked sibling branches stale. | **PASSES** |
| `NoDrainDuringStagingReplay` | `BackgroundScheduler` must not drain live settlement jobs on a story while an LLM replay is staging on that story. | Concurrent background LLM calls burn I11 budget and mutate live tables while replay is rebuilding the same story. | **PASSES** |
| `NoTurnOverlapWithReplay` | A foreground turn and an LLM replay must not execute concurrently on the same story. | Wasted replay LLM calls, unexpected CAS failure mid-replay, or bypassed route busy check across async `await`. | **PASSES** |
| `StagedWritesIsolatedOnFailure` | While a replay is staging or after it fails, committed reads must never see staged values, and finished runs must not leave a `'staging'` lock behind. | Uncommitted partial replay diffs corrupt live prompts/UI or permanently wedge future replays with HTTP 409. | **PASSES** |
| `CasRejectsCommittedHeadChange` | An LLM replay cannot commit if `stories.head_revision` advanced after staging began (including via foreground turn or `BranchFromHere`). | Stale replay overwrites state across a branch switch or after new floors were appended. | **PASSES** |
| `EditRevisionCasSafe` | D17 reverse `player_edit` undo (`EditRevisionCas`) and `applyMemoryStateWrite` must never mutate state on stale `expectedEditRevision` or during an active staging replay or foreground turn. | Stale undo or concurrent state edit silently reverts newer edits or corrupts in-flight replay staging. | **PASSES** |
| `QueueNeverOverlapsReplay` | Queued follow-up turns (`QueueAutoSend`) only start after the active foreground turn finishes and are rejected if a staging replay holds `TurnCoordinator`. | Queued auto-send overlaps with staging replay, violating TurnCoordinator mutual exclusion. | **PASSES** |
| `UndoPointerCasSafe` | D17 `Ctrl+Z` tree pointer move (`UndoPointerMove`) must never mutate `head_revision` on stale `expectedHeadRevision` or during an active turn or staging replay. | Stale undo jumps the story head across concurrent branch/turn progress. | **PASSES** |
| `AdoptLockSafe` | Adopting a rewritten sibling + locking state (`AdoptAndLock`) is rejected during active staging replay and keeps `edit_revision` monotonically backed whenever a lock is active. | Adopting a rewrite + state lock races with staging replay or leaves unversioned locks. | **PASSES** |
| `BurstFinalDrainSafe` | Coalesced group-chat / multi-floor `BurstFinal` drain only runs after the burst completes and never while a foreground turn or staging replay is active. | Mid-burst or overlapping drain wastes I11 budget and mutates live ledger during replay. | **PASSES** |
| `RetractBranchSafe` | ADR-0179 `POST /api/stories/:id/nodes/:nodeId/retract` (`RetractNodeBranch`) must never mutate `head_revision`, `edit_revision`, or `node_flags` while a foreground turn or staging replay is active. | Retracting the tail node right underneath a streaming turn or staging replay archives the active turn's anchor, bumps both revisions mid-flight, and breaks replay/turn coherence. | **FAILS (OPEN BUG)** |
| `PurgeStorySafe` | ADR-0179 `DELETE /api/stories/:id?permanent=true` (`purgeStoryPermanently`) must never delete `stories`/`nodes`/`replay_runs` while a foreground turn or staging replay is active. | Purging a story while a staging replay or turn is active (or starts during `disposeStory` awaits) deletes `replay_runs`/`stories` underneath the worker and crashes it mid-flight. | **FAILS (OPEN BUG)** |

## How to Run

### 1. Check drift and run TLC (fast, ~2s)

```sh
node .agents/skills/verify-replay-protocol/scripts/run-check.mjs
```

- Automatically verifies SHA-256 drift on all 19 covered files, downloads/verifies pinned `tla2tools.jar` `v1.7.4` into user cache (or honors `TLA2TOOLS`), and runs TLC with `-workers 1 -fp 0 -lncheck final`.
- Exits `0` when all 13 invariants + `TypeOK` + deadlock freedom pass. You can also narrow to specific invariants with `--only Inv1,Inv2` or require zero drift with `--strict-drift`.

### 2. Read every TLC result with `/statechart`

Always interpret TLC runs using the **`/statechart`** skill against `model/ReplayProtocol.tla`, `model/ReplayProtocol.cfg`, and `model/ReplayProtocol.view.mjs` (writing charts to a scratch directory outside the repo).
- When any invariant breaks, `/statechart` reports each violation as its shortest plain-language step sequence.
- When all checked invariants pass (within the chart state budget), `/statechart` draws the state transition chart in plain words.

### 3. Replay against the real compiled code

First build `@dramaticer/core` and `@dramaticer/server` if you changed TypeScript sources (`pnpm --filter @dramaticer/core build && pnpm --filter @dramaticer/server build`), then run:

```sh
node .agents/skills/verify-replay-protocol/scripts/repro-findings.mjs --assert-all-fixed
```

- Exits `0` only when all 6 protocol invariants hold in live compiled code against an isolated in-memory SQLite store (including write-time and commit-time watermark protection for `PlayerEditNeverLost`, final-floor abort honesty, server + core drain preemption, and bidirectional `TurnCoordinator` mutual exclusion).

## Open Findings (Captured at Sync `de296ee2`)

1. **`ADR0179:RetractNodeBranch` (`RetractBranchSafe` — OPEN BUG, introduced in `45ec9f99` / `750a89db`):**
   - `handleRetractNode` (`packages/server/src/routes-nodes.ts:402-451`) does not check `options.turns.isStoryBusy(storyId)` (unlike `handleUndoEdit` / `handleEditKeepDownstream` in `routes-rp-actions.ts:273,336`), and `StoryPurgeRepo.retractNodeBranch` (`packages/core/src/store/repos/story-purge.ts:320-412`) does not check `getActiveStagingReplay(storyId)` inside its transaction.
   - **Counterexample (TLC 2 steps + reproduced in `repro-findings.mjs`):** `StartForegroundTurn` (or `ReplayBeginStaging`) → `RetractNodeBranch(headRev)` returns HTTP `200`, retracts `head_node_id`, bumps both `head_revision` and `edit_revision`, and sets `node_flags.branch_archived = 1` underneath the live foreground turn or staging replay.
2. **`ADR0179:PurgeStoryPermanently` (`PurgeStorySafe` — OPEN BUG, introduced in `45ec9f99` / `750a89db`):**
   - `StoryPurgeRepo.purgeStoryPermanently` (`packages/core/src/store/repos/story-purge.ts:179-318`) deletes `replay_run_nodes`, `replay_runs`, `nodes`, and `stories` inside its transaction without checking `getActiveStagingReplay(storyId)`. At the route layer (`packages/server/src/routes-stories.ts:288-318`), `handleStory` aborts currently active sessions but holds no `TurnCoordinator` lock across `await scopeManager?.disposeStory` / `await runtime?.disposeStory`, leaving a TOCTOU window for a new turn or staging replay to start before `purgeStoryPermanently` executes.
   - **Counterexample (TLC 2 steps + reproduced in `repro-findings.mjs`):** `ReplayBeginStaging` → `PurgeStoryPermanently` deletes the story and `replay_runs` while staging is active; the live replay worker then crashes with `重放记录不存在`.

## Resolved Findings (Fixed & Formally Verified)

0. **`W4:SyncApplyDelta` (`AdoptLockSafe` / `EditRevisionCasSafe` / `PlayerEditNeverLost` — FIXED):**
   - `applyEncryptedSyncDelta` (`packages/core/src/store/encrypted-sync.ts`) now checks `store.getActiveStagingReplay(sid)` atomically inside the transaction (throwing `ReplayConflictError`), bumps `stories.edit_revision` on every non-rejected `player_edits` insert, and materializes synced `state`/`pref` edits into `state_diffs` (invalidating `state_snapshots`) via `store.appendStateDiffs`.
   - `POST /api/sync/apply-delta` (`packages/server/src/routes-sync.ts`) now rejects with HTTP `409` whenever `turns.hasAnyActive()`, `turns.replay.hasAnyActive()`, `turns.correct.hasAnyActive()`, or `ReplayConflictError` triggers.

1. **`PlayerEditNeverLost` (I12 / G5 — FIXED):**
   - `applyPlayerDiffEdit` (`edits/index.ts:184-192`) and `applyMemoryStateWrite` (`memory-state-write.ts:21-25`) now reject state edits, locks, and unlocks with `ReplayConflictError` (HTTP 409) whenever `store.getActiveStagingReplay(storyId) !== null`.
   - Defense in depth: `replayBackgroundFromNode` (`replay.ts:237-248, 494-504`) records a `(maxEditId, maxDiffId)` player-state watermark at staging start and re-checks it atomically inside the final commit `uow.run`; any concurrent player state write bypassing `editState` aborts the commit with `ReplayConflictError` and marks the staging run `'failed'`.
2. **`AbortOutcomeHonest` (commit/abort split-brain — FIXED):**
   - `replayBackgroundFromNode` (`replay.ts:485-487`) checks `options.signal?.aborted === true` at the very start of the synchronous commit `uow.run` before flushing staged mutations or flipping `replay_runs.status = 'committed'`.
   - `routes-next.ts:307` checks `result.status !== "committed" && stream.signal.aborted` so an already-committed SQLite transaction is never falsely reported as `"aborted"`.
3. **`NoDrainDuringStagingReplay` (background scheduler overlap — FIXED):**
   - `TurnCoordinator.isStoryBusy` (`turns.ts:121-123`) checks `this.#hub.isActive(storyId) || this.replay.isActive(storyId)` and is wired into `BackgroundScheduler` (`server.ts:281`).
   - Defense in depth: `drainBackgroundJobs` (`drain.ts:221-226`) also yields whenever `store.getActiveStagingReplay(storyId) !== null`, and `BackgroundScheduler.#startPump` (`background.ts:144-154`) guards against synchronous skip completion wedging `#pump`.
4. **`NoTurnOverlapWithReplay` (turn/replay mutual exclusion — FIXED):**
   - `TurnCoordinator.beginSession` and `begin` (`turns.ts:133-150`) reject foreground turns when `this.replay.isActive(storyId)` is true.
   - `TurnCoordinator.beginReplay` (`turns.ts:153-162`, called from `routes-next.ts:270`) synchronously rejects replay start when `this.#hub.isActive(storyId)` is true, closing the TOCTOU window across `await backgroundClient` and `await scopeManager.getScope`.

## Distinguishing a Real Bug from a Modeling Error

1. **Never weaken an invariant to make TLC pass.**
2. Whenever TLC reports a new violation:
   - Read the shortest path via `/statechart`.
   - Open the exact lines referenced in `model/ReplayProtocol.tla` comments and verify whether every step in the trace is reachable in the real TypeScript code.
   - Replay the trace step-by-step against real SQLite using `scripts/repro-findings.mjs` (or a Vitest case).
   - **If the real code reproduces the failure:** it is a real bug — fix the product code or report the finding with the concrete trace.
   - **If the real code genuinely blocks a step in the trace:** your model omitted a real guard — tighten that action in `model/ReplayProtocol.tla` with a comment pointing to the exact file and line number, then re-run TLC and `/statechart`.

## Updating the Verification After Intentional Changes

1. Run `node .agents/skills/verify-replay-protocol/scripts/run-check.mjs --check-drift-only` to see which covered files changed.
2. Update `model/ReplayProtocol.tla` so each changed guard or atomic step matches the new code (e.g., if you add `replayAborted` inside `ReplayCommit`, block `editState` or re-apply player locks at commit, or include `turns.replay.isActive` in `isStoryBusy` and `TurnCoordinator.beginSession`).
3. Re-run `scripts/run-check.mjs`, inspect the output with `/statechart`, and run `scripts/repro-findings.mjs` (with `--assert-all-fixed` once all 4 findings are resolved).
4. Only after both the model and real-code harness agree with the new code, update `SYNC_COMMIT`, `COVERED_FILES` SHA-256 hashes in `scripts/run-check.mjs`, and the status table in this file.

## Scope, Bounds & What Is Not Covered

- **Verified within bounds:** 1 story, 2 committed floors (`N1 -> N2`), 1 ledger path (`mvu.hp`), at most 1 LLM replay (`gen 0 -> 1`), 1 foreground turn, 1 player edit+lock (`N1` or `N2`), 1 background drain step, 1 abort request, and up to `MaxD19Ops = 2` concurrent operations chosen freely from `BranchFromHere`, `QueueAutoSend`, `AdoptAndLock`, `UndoPointerMove`, `EditRevisionCas`, `BurstFinal`, `SyncApplyDelta`, `RetractNodeBranch`, and `PurgeStoryPermanently` (`headRev \in 1..4`, `editRev \in 0..3`). Existing 11 invariants pass exhaustively across 56,918 distinct states (451,890 generated) in ~2s; `RetractBranchSafe` and `PurgeStorySafe` currently fail in <1s (57/58 states) reflecting open ADR-0179 concurrency bugs.
- **Not covered by this model:** multi-generation chains (`gen >= 2`), `memory_events` / `scene_logs` / `replay_stale_branches` sibling-branch invalidation, process crash recovery (`markInterruptedReplayRuns`), online database restore (guarded separately in `routes-backup.ts:250-251,417-418` against active `turns.replay` & `turns.correct`), `migrations-v100.ts` v104 one-shot `player_edits_immutable` trigger drop/backfill/rebuild migration, and LLM output parsing/validation.
