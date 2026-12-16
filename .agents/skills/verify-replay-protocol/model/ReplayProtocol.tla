--------------------------- MODULE ReplayProtocol ---------------------------
(*
 * Formal model of Dramaticer's Background Replay-from-Node and Concurrent Story State Protocol
 * (including W2-D / D19 concurrent actions: BranchFromHere, QueueAutoSend, AdoptAndLock,
 * UndoPointerMove, EditRevisionCas, and BurstFinal).
 *
 * Sync commit: 988d1b5675fda111c081e7ffe11415135200820f
 * Covered source code:
 *   - packages/core/src/background/replay.ts (replayBackgroundFromNode, assertReplayCas, signal.aborted & player-state watermark guards)
 *   - packages/core/src/background/replay-staging.ts (createReplayStagingStore)
 *   - packages/core/src/store/ports/ledger-diffs-port.ts (SqliteLedgerDiffsPort, effectiveDiffGenSql, #dropLockedStateDiffs)
 *   - packages/core/src/store/ports/player-edits-port.ts (SqlitePlayerEditsPort.savePlayerEdit edit_revision bump, listLockedStatePaths sorted by sortPlayerEditsForLww)
 *   - packages/core/src/store/sync-lww.ts (compareSyncLwwKey, resolveWinningPlayerEditDiffs, sortPlayerEditsForLww)
 *   - packages/core/src/store/repos/replay.ts (ReplayRepo.commitReplayRun, failReplayRun)
 *   - packages/core/src/store/repos/story-purge.ts (StoryPurgeRepo.purgeStoryPermanently, retractNodeBranch — ADR-0179)
 *   - packages/core/src/edits/index.ts (appendReversePlayerEdit editRevision CAS, applyPlayerDiffEdit active-staging ReplayConflictError guard, editState)
 *   - packages/core/src/background/drain.ts (drainBackgroundJobs isStoryBusy & getActiveStagingReplay preemption)
 *   - packages/core/src/store/encrypted-sync.ts (applyEncryptedSyncDelta direct player_edits/stories writes, LWW winner-only state_diffs materialization)
 *   - packages/server/src/memory-state-write.ts (applyMemoryStateWrite active-staging ReplayConflictError + expectedEditRevision CAS guards)
 *   - packages/server/src/routes-next.ts (POST /background/replay via turns.beginReplay, honest post-commit abort check, /background/replay/abort)
 *   - packages/server/src/routes-nodes.ts (handleRetractNode POST /api/stories/:id/nodes/:nodeId/retract)
 *   - packages/server/src/routes-rp-actions.ts (handleEditKeepDownstream & handleUndoEdit isStoryBusy + CAS guards)
 *   - packages/server/src/routes-stories.ts (handleStory DELETE /api/stories/:id?permanent=true)
 *   - packages/server/src/routes-wiki-diff.ts (POST /import/wiki-diff -> editState active-staging ReplayConflictError guard)
 *   - packages/server/src/routes-sync.ts (POST /api/sync/apply-delta -> applyEncryptedSyncDelta; background SyncEngine.pull in sync/engine.ts)
 *   - packages/server/src/turns.ts (TurnCoordinator.isActive, isStoryBusy, beginSession, begin, beginReplay)
 *   - packages/server/src/server.ts (BackgroundScheduler isStoryBusy: turns.isStoryBusy)
 *   - packages/server/src/background.ts (BackgroundScheduler.#startPump & #runQueue fair-bucket rotation, unschedule)
 *
 * Scope and bounds:
 *   - Single story with initial committed 2-floor path N1 -> N2 (headRev = 1, editRev = 0).
 *   - Single ledger key ("mvu.hp") with player values {"playerVal", "playerVal2"} plus {"init", "replayVal", "drainVal"}.
 *   - At most 1 LLM replay run (generation 0 -> 1), 1 foreground turn, 1 player direct state edit + lock
 *     (at N1 or N2), 1 synced player edit applied via encrypted sync (LWW winner or loser branch),
 *     1 background drain step, 1 abort request, and up to MaxD19Ops = 2 D19 concurrent
 *     operations (chosen freely from BranchFromHere, QueueAutoSend, AdoptAndLock, UndoPointerMove,
 *     EditRevisionCas, and BurstFinal) interleaved at any point in the protocol.
 *)
EXTENDS Naturals

MaxHeadRev == 4
MaxEditRev == 3
MaxD19Ops  == 2

VARIABLES
    replayPc,             \* Replay request & worker program counter
    replayRunStatus,      \* SQLite replay_runs.status: "none" | "staging" | "committed" | "failed"
    replayApiOutcome,     \* API / SSE outcome reported by routes-next.ts: "none" | "committed" | "aborted" | "failed"
    replayAborted,        \* DetachedStreamSession AbortController.signal.aborted
    replayStartRev,       \* initialHead.headRevision captured in replay.ts:229
    committedHeadRev,     \* headRev observed at the moment ReplayCommit commits in SQLite
    headRev,              \* SQLite stories.head_revision (1..MaxHeadRev, monotonically increasing on head moves)
    editRev,              \* SQLite stories.edit_revision (0..MaxEditRev, monotonically increasing on player_edits)
    turnActive,           \* TurnCoordinator.#hub.isActive(storyId)
    turnSource,           \* Source of active foreground turn: "none" | "normal" | "queued"
    turnStarted,          \* Bound: at most 1 normal foreground turn starts
    playerLockedAt,       \* SQLite player_edits lock anchor: "none" | "N1" | "N2"
    playerEditUsed,       \* Bound: at most 1 direct PlayerEditAndLock
    diff0,                \* SQLite state_diffs at replay_generation = 0: [ {"N1","N2"} -> {"init","playerVal","playerVal2","drainVal"} ]
    diff1,                \* SQLite state_diffs at replay_generation = 1: [ {"N1","N2"} -> {"empty","playerVal","playerVal2","replayVal"} ]
    stagedSnapN1,         \* In-memory stagedSnapshots.get("N1") in replay.ts:302
    stagedSnapN2,         \* In-memory stagedSnapshots.get("N2") in replay.ts:302
    persistedSnapN2,      \* SQLite state_snapshots["N2"]
    drainRanDuringReplay, \* True if BackgroundScheduler/BurstFinal ran drain while replayRunStatus = "staging"
    drainUsed,            \* Bound: at most 1 regular background drain step
    \* D19 concurrent action state & safety latches
    d19OpsUsed,           \* Shared concurrency bound (0..MaxD19Ops) covering all pairwise D19 interleavings
    queuedMsg,            \* QueueAutoSend lifecycle: "none" | "queued" | "done"
    burstState,           \* BurstFinal lifecycle: "none" | "inBurst" | "finalReady" | "drained"
    branchUsed,           \* Bound: at most 1 BranchFromHere
    adoptUsed,            \* Bound: at most 1 AdoptAndLock
    undoPointerUsed,      \* Bound: at most 1 UndoPointerMove
    editUndoUsed,         \* Bound: at most 1 EditRevisionCas
    syncApplyUsed,        \* Bound: at most 1 W4-A SyncApplyDelta
    retractUsed,          \* Bound: at most 1 ADR-0179 RetractNodeBranch
    purgeUsed,            \* Bound: at most 1 ADR-0179 PurgeStoryPermanently
    editRevCasViolation,  \* True if EditRevisionCas mutated state on stale editRev or active staging replay/turn
    undoPointerViolation, \* True if UndoPointerMove mutated headRev on stale expectedHeadRev or active turn/replay
    adoptViolatedReplay,  \* True if AdoptAndLock mutated state during active staging replay
    queueOverlappedReplay,\* True if QueueAutoSend started a turn while replayRunStatus = "staging"
    burstDrainedUnsafe,   \* True if BurstFinal drained mid-burst or during active turn/staging replay
    retractViolatedBusy,  \* True if RetractNodeBranch mutated headRev/editRev during active turn or staging replay
    purgeViolatedActive   \* True if PurgeStoryPermanently deleted story/replay_runs during active turn or staging replay

vars == <<
    replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
    headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
    diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
    drainRanDuringReplay, drainUsed,
    d19OpsUsed, queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
    retractUsed, purgeUsed,
    editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
    retractViolatedBusy, purgeViolatedActive
>>

d19Vars == <<
    d19OpsUsed, queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
    retractUsed, purgeUsed,
    editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
    retractViolatedBusy, purgeViolatedActive
>>

Nodes == {"N1", "N2"}

\* Ancestor lock semantics from SqlitePlayerEditsPort.listLockedStatePaths (player-edits-port.ts:174-185):
\* N1 is an ancestor of N2, so a lock at N1 locks both N1 and N2; a lock at N2 locks only N2.
\* Since ws0 (4f956da1), both getLockedEditValue and listLockedStatePaths sort edits with
\* sortPlayerEditsForLww before resolveEffectivePlayerEdits/collectLockedStatePaths:
\* a later synced edit can become effective for the target, so playerLockedAt names the anchor of
\* the effective locked edit and a winning synced edit at N2 replaces the locked value with playerVal2.
IsLockedAt(n) ==
    (playerLockedAt = "N1") \/ (playerLockedAt = "N2" /\ n = "N2")

\* A value written by a player edit (local direct edit or winning synced edit).
PlayerValue(v) == v \in {"playerVal", "playerVal2"}

\* Effective generation from effectiveDiffGenSql (ledger-diffs-port.ts:72-94):
\* Once replayRunStatus = "committed", both N1 and N2 are in replay_run_nodes with diffs_replayed = 1,
\* so MAX(gen) = 1 for both N1 and N2 regardless of whether diff1[n] is "empty".
EffectiveGen(n) ==
    IF replayRunStatus = "committed" THEN 1 ELSE 0

\* Committed diff value read by getStateDiffs(n) (ledger-diffs-port.ts:264-288).
CommittedDiff(n) ==
    IF EffectiveGen(n) = 1 THEN diff1[n] ELSE diff0[n]

\* Recomputed state at head N2 by folding CommittedDiff("N1") then CommittedDiff("N2").
EffectiveStateAtHead ==
    IF CommittedDiff("N2") /= "empty"
    THEN CommittedDiff("N2")
    ELSE IF CommittedDiff("N1") /= "empty"
         THEN CommittedDiff("N1")
         ELSE "init"

TypeOK ==
    /\ replayPc \in {"idle", "routeChecked", "stagingN1", "awaitN1", "stagingN2", "awaitN2", "readyCommit", "done"}
    /\ replayRunStatus \in {"none", "staging", "committed", "failed"}
    /\ replayApiOutcome \in {"none", "committed", "aborted", "failed"}
    /\ replayAborted \in BOOLEAN
    /\ replayStartRev \in 0..MaxHeadRev
    /\ committedHeadRev \in 0..MaxHeadRev
    /\ headRev \in 1..MaxHeadRev
    /\ editRev \in 0..MaxEditRev
    /\ turnActive \in BOOLEAN
    /\ turnSource \in {"none", "normal", "queued"}
    /\ turnStarted \in BOOLEAN
    /\ playerLockedAt \in {"none", "N1", "N2"}
    /\ playerEditUsed \in BOOLEAN
    /\ diff0 \in [Nodes -> {"init", "playerVal", "playerVal2", "drainVal"}]
    /\ diff1 \in [Nodes -> {"empty", "playerVal", "playerVal2", "replayVal"}]
    /\ stagedSnapN1 \in {"none", "init", "playerVal", "playerVal2", "replayVal"}
    /\ stagedSnapN2 \in {"none", "init", "playerVal", "playerVal2", "replayVal"}
    /\ persistedSnapN2 \in {"init", "playerVal", "playerVal2", "replayVal", "drainVal"}
    /\ drainRanDuringReplay \in BOOLEAN
    /\ drainUsed \in BOOLEAN
    /\ d19OpsUsed \in 0..MaxD19Ops
    /\ queuedMsg \in {"none", "queued", "done"}
    /\ burstState \in {"none", "inBurst", "finalReady", "drained"}
    /\ branchUsed \in BOOLEAN
    /\ adoptUsed \in BOOLEAN
    /\ undoPointerUsed \in BOOLEAN
    /\ editUndoUsed \in BOOLEAN
    /\ syncApplyUsed \in BOOLEAN
    /\ retractUsed \in BOOLEAN
    /\ purgeUsed \in BOOLEAN
    /\ editRevCasViolation \in BOOLEAN
    /\ undoPointerViolation \in BOOLEAN
    /\ adoptViolatedReplay \in BOOLEAN
    /\ queueOverlappedReplay \in BOOLEAN
    /\ burstDrainedUnsafe \in BOOLEAN
    /\ retractViolatedBusy \in BOOLEAN
    /\ purgeViolatedActive \in BOOLEAN

Init ==
    /\ replayPc = "idle"
    /\ replayRunStatus = "none"
    /\ replayApiOutcome = "none"
    /\ replayAborted = FALSE
    /\ replayStartRev = 0
    /\ committedHeadRev = 0
    /\ headRev = 1
    /\ editRev = 0
    /\ turnActive = FALSE
    /\ turnSource = "none"
    /\ turnStarted = FALSE
    /\ playerLockedAt = "none"
    /\ playerEditUsed = FALSE
    /\ diff0 = [n \in Nodes |-> "init"]
    /\ diff1 = [n \in Nodes |-> "empty"]
    /\ stagedSnapN1 = "none"
    /\ stagedSnapN2 = "none"
    /\ persistedSnapN2 = "init"
    /\ drainRanDuringReplay = FALSE
    /\ drainUsed = FALSE
    /\ d19OpsUsed = 0
    /\ queuedMsg = "none"
    /\ burstState = "none"
    /\ branchUsed = FALSE
    /\ adoptUsed = FALSE
    /\ undoPointerUsed = FALSE
    /\ editUndoUsed = FALSE
    /\ syncApplyUsed = FALSE
    /\ retractUsed = FALSE
    /\ purgeUsed = FALSE
    /\ editRevCasViolation = FALSE
    /\ undoPointerViolation = FALSE
    /\ adoptViolatedReplay = FALSE
    /\ queueOverlappedReplay = FALSE
    /\ burstDrainedUnsafe = FALSE
    /\ retractViolatedBusy = FALSE
    /\ purgeViolatedActive = FALSE

\* -------------------------------------------------------------------------
\* Action 1: POST /api/stories/:id/background/replay pre-check before async await
\* Code: routes-next.ts:336-347 (checks turns.isStoryBusy & getActiveStagingReplay, then awaits backgroundClient)
\* -------------------------------------------------------------------------
ReplayRouteCheck ==
    /\ replayPc = "idle"
    /\ replayRunStatus /= "staging"
    /\ ~turnActive
    /\ replayPc' = "routeChecked"
    /\ UNCHANGED <<replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 2: Replay atomically acquires TurnCoordinator.beginReplay and opens 'staging' in uow.run
\* Code: routes-next.ts:379-383 + turns.ts:250-260 (rejects with 409 if foreground turn started
\*       during async backgroundClient/scope await) + replay.ts:249-295
\* -------------------------------------------------------------------------
ReplayBeginStaging ==
    /\ replayPc = "routeChecked"
    /\ replayRunStatus /= "staging"
    /\ IF turnActive
       THEN /\ replayApiOutcome' = "failed"
            /\ replayPc' = "done"
            /\ UNCHANGED <<replayRunStatus, replayStartRev>>
       ELSE /\ replayStartRev' = headRev
            /\ replayRunStatus' = "staging"
            /\ replayPc' = "stagingN1"
            /\ UNCHANGED <<replayApiOutcome>>
    /\ UNCHANGED <<replayAborted, committedHeadRev, headRev, editRev, turnActive, turnSource, turnStarted,
                   playerLockedAt, playerEditUsed, diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 3: Start floor N1 in replay loop (abort check, CAS check, copy carried non-settler diffs, start LLM await)
\* Code: replay.ts:344-399
\* -------------------------------------------------------------------------
ReplayFloorN1Start ==
    /\ replayPc = "stagingN1"
    /\ IF replayAborted \/ headRev /= replayStartRev
       THEN /\ replayRunStatus' = "failed"
            /\ replayApiOutcome' = IF replayAborted THEN "aborted" ELSE "failed"
            /\ replayPc' = "done"
            /\ UNCHANGED <<diff1>>
       ELSE /\ diff1' = [diff1 EXCEPT !["N1"] = IF PlayerValue(diff0["N1"]) THEN diff0["N1"] ELSE "empty"]
            /\ replayPc' = "awaitN1"
            /\ UNCHANGED <<replayRunStatus, replayApiOutcome>>
    /\ UNCHANGED <<replayAborted, replayStartRev, committedHeadRev, headRev, editRev, turnActive, turnSource, turnStarted,
                   playerLockedAt, playerEditUsed, diff0, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 4: Floor N1 LLM resolves and stages settler diff (guarded by #dropLockedStateDiffs)
\* Code: replay.ts:400-479 + ledger-diffs-port.ts:683-745
\* -------------------------------------------------------------------------
ReplayFloorN1Complete ==
    /\ replayPc = "awaitN1"
    /\ LET nextDiff1N1 == IF IsLockedAt("N1") THEN diff1["N1"] ELSE "replayVal"
           nextSnapN1  == IF nextDiff1N1 /= "empty" THEN nextDiff1N1 ELSE "init"
       IN /\ diff1' = [diff1 EXCEPT !["N1"] = nextDiff1N1]
          /\ stagedSnapN1' = nextSnapN1
          /\ replayPc' = "stagingN2"
    /\ UNCHANGED <<replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, stagedSnapN2, persistedSnapN2, drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 5: Start floor N2 in replay loop (abort check, CAS check, copy carried non-settler diffs, start LLM await)
\* Code: replay.ts:344-399
\* -------------------------------------------------------------------------
ReplayFloorN2Start ==
    /\ replayPc = "stagingN2"
    /\ IF replayAborted \/ headRev /= replayStartRev
       THEN /\ replayRunStatus' = "failed"
            /\ replayApiOutcome' = IF replayAborted THEN "aborted" ELSE "failed"
            /\ replayPc' = "done"
            /\ UNCHANGED <<diff1>>
       ELSE /\ diff1' = [diff1 EXCEPT !["N2"] = IF PlayerValue(diff0["N2"]) THEN diff0["N2"] ELSE "empty"]
            /\ replayPc' = "awaitN2"
            /\ UNCHANGED <<replayRunStatus, replayApiOutcome>>
    /\ UNCHANGED <<replayAborted, replayStartRev, committedHeadRev, headRev, editRev, turnActive, turnSource, turnStarted,
                   playerLockedAt, playerEditUsed, diff0, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 6: Floor N2 LLM resolves and stages settler diff (guarded by #dropLockedStateDiffs)
\* Code: replay.ts:400-479 + ledger-diffs-port.ts:683-745
\* -------------------------------------------------------------------------
ReplayFloorN2Complete ==
    /\ replayPc = "awaitN2"
    /\ LET nextDiff1N2 == IF IsLockedAt("N2") THEN diff1["N2"] ELSE "replayVal"
           nextSnapN2  == IF nextDiff1N2 /= "empty" THEN nextDiff1N2 ELSE stagedSnapN1
       IN /\ diff1' = [diff1 EXCEPT !["N2"] = nextDiff1N2]
          /\ stagedSnapN2' = nextSnapN2
          /\ replayPc' = "readyCommit"
    /\ UNCHANGED <<replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, stagedSnapN1, persistedSnapN2, drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 7: LLM call rejects on abort signal while awaiting N1 or N2
\* Code: replay.ts:573-605 + routes-next.ts:412-450
\* -------------------------------------------------------------------------
ReplayLlmAbortReject ==
    /\ replayPc \in {"awaitN1", "awaitN2"}
    /\ replayAborted
    /\ replayRunStatus' = "failed"
    /\ replayApiOutcome' = "aborted"
    /\ replayPc' = "done"
    /\ UNCHANGED <<replayAborted, replayStartRev, committedHeadRev, headRev, editRev, turnActive, turnSource, turnStarted,
                   playerLockedAt, playerEditUsed, diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 8: Final commit uow.run + routes-next.ts honest post-commit check
\* Code: replay.ts:484-563 (atomically checks signal.aborted, CAS, and player-state watermark
\*       before flushing or committing)
\*       + routes-next.ts:412-419 (only emits "aborted" if result.status !== "committed")
\* -------------------------------------------------------------------------
ReplayCommit ==
    /\ replayPc = "readyCommit"
    /\ IF replayAborted \/ headRev /= replayStartRev
       THEN /\ replayRunStatus' = "failed"
            /\ replayApiOutcome' = IF replayAborted THEN "aborted" ELSE "failed"
            /\ committedHeadRev' = committedHeadRev
            /\ persistedSnapN2' = persistedSnapN2
       ELSE /\ replayRunStatus' = "committed"
            /\ committedHeadRev' = headRev
            /\ persistedSnapN2' = stagedSnapN2
            /\ replayApiOutcome' = "committed"
    /\ replayPc' = "done"
    /\ UNCHANGED <<replayAborted, replayStartRev, headRev, editRev, turnActive, turnSource, turnStarted,
                   playerLockedAt, playerEditUsed, diff0, diff1, stagedSnapN1, stagedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 9: User cancels active replay (POST /api/stories/:id/background/replay/abort)
\* Code: routes-next.ts:285-305 -> DetachedStreamHub.abortSession
\* -------------------------------------------------------------------------
UserAbortReplay ==
    /\ replayPc \in {"stagingN1", "awaitN1", "stagingN2", "awaitN2", "readyCommit"}
    /\ ~replayAborted
    /\ replayAborted' = TRUE
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 10: Player edits & locks state via POST /api/stories/:id/memory/state
\* Code: memory-state-write.ts:21-25 + edits/index.ts:320-328 (rejects with ReplayConflictError
\*       whenever getActiveStagingReplay(storyId) !== null; replay.ts:494-504 adds commit watermark)
\*       + player-edits-port.ts:104-115 (increments stories.edit_revision).
\* Writes source="player" at EffectiveGen(anchor) and sets lock; does NOT bump headRev.
\* -------------------------------------------------------------------------
PlayerEditAndLock(anchor) ==
    /\ ~playerEditUsed
    /\ playerLockedAt = "none"
    /\ replayRunStatus /= "staging"
    /\ editRev < MaxEditRev
    /\ playerEditUsed' = TRUE
    /\ playerLockedAt' = anchor
    /\ editRev' = editRev + 1
    /\ IF EffectiveGen(anchor) = 1
       THEN /\ diff1' = [diff1 EXCEPT ![anchor] = "playerVal"]
            /\ diff0' = diff0
       ELSE /\ diff0' = [diff0 EXCEPT ![anchor] = "playerVal"]
            /\ diff1' = diff1
    /\ persistedSnapN2' =
         IF anchor = "N2"
         THEN "playerVal"
         ELSE LET d2 == IF EffectiveGen("N2") = 1 THEN diff1["N2"] ELSE diff0["N2"]
              IN IF d2 /= "empty" THEN d2 ELSE "playerVal"
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, turnActive, turnSource, turnStarted, stagedSnapN1, stagedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 11: Concurrent foreground turn starts (POST /api/stories/:id/turns)
\* Code: turns.ts:218-260 (beginSession, begin & beginReplay return null while isStoryBusy(storyId))
\* Appends user node -> headRev increments atomically.
\* -------------------------------------------------------------------------
StartForegroundTurn ==
    /\ ~turnStarted
    /\ ~turnActive
    /\ replayRunStatus /= "staging"
    /\ headRev < MaxHeadRev
    /\ turnStarted' = TRUE
    /\ turnActive' = TRUE
    /\ turnSource' = "normal"
    /\ headRev' = headRev + 1
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   editRev, playerLockedAt, playerEditUsed, diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

FinishForegroundTurn ==
    /\ turnActive
    /\ turnActive' = FALSE
    /\ turnSource' = "none"
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed, d19Vars>>

\* -------------------------------------------------------------------------
\* Action 12: BackgroundScheduler runs drainBackgroundJobs on the same story
\* Code: server.ts:293 (isStoryBusy -> turns.isStoryBusy checks hub || replay)
\*       + background.ts:184 + drain.ts:221-226 (also checks store.getActiveStagingReplay)
\* -------------------------------------------------------------------------
BackgroundDrainRun ==
    /\ ~drainUsed
    /\ ~turnActive
    /\ replayRunStatus /= "staging"
    /\ drainUsed' = TRUE
    /\ drainRanDuringReplay' = (drainRanDuringReplay \/ replayRunStatus = "staging")
    /\ IF IsLockedAt("N2")
       THEN UNCHANGED <<diff0, diff1, persistedSnapN2>>
       ELSE IF EffectiveGen("N2") = 1
            THEN UNCHANGED <<diff0, diff1, persistedSnapN2>>
            ELSE /\ diff0' = [diff0 EXCEPT !["N2"] = "drainVal"]
                 /\ persistedSnapN2' = "drainVal"
                 /\ UNCHANGED <<diff1>>
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   stagedSnapN1, stagedSnapN2, d19Vars>>

\* =========================================================================
\* D19 CONCURRENT ACTIONS (Wave 2 Formal Protocol Expansion)
\* =========================================================================

\* -------------------------------------------------------------------------
\* D19-1: BranchFromHere (branch switch / fork changing stories.head_revision)
\* Code: clone-subtree.ts:164-380 (editNodeKeepDownstream -> setHead)
\*       + nodes-port.ts:666-701 (setHead bumps head_revision atomically)
\*       + routes-stories-views.ts:304 (POST /stories/:id/head)
\* May fire concurrently with staging replay; replay CAS must detect headRev change and reject commit.
\* -------------------------------------------------------------------------
BranchFromHere ==
    /\ ~branchUsed
    /\ d19OpsUsed < MaxD19Ops
    /\ ~turnActive
    /\ headRev < MaxHeadRev
    /\ branchUsed' = TRUE
    /\ d19OpsUsed' = d19OpsUsed + 1
    /\ headRev' = headRev + 1
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed,
                   queuedMsg, burstState, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                   retractUsed, purgeUsed,
                   editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                   retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* D19-2: QueueAutoSend (queued message enqueued during active turn, auto-sent only after turn finishes)
\* Code: turns.ts:218-243 (TurnCoordinator.beginSession rejects while isStoryBusy(storyId))
\*       + turns.ts:371-384 (POST /stories/:id/turns returns 409 if replay active)
\* -------------------------------------------------------------------------
QueueMessage ==
    /\ queuedMsg = "none"
    /\ turnActive
    /\ d19OpsUsed < MaxD19Ops
    /\ queuedMsg' = "queued"
    /\ d19OpsUsed' = d19OpsUsed + 1
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed,
                   burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                   retractUsed, purgeUsed,
                   editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                   retractViolatedBusy, purgeViolatedActive>>

QueueAutoSend ==
    /\ queuedMsg = "queued"
    /\ ~turnActive
    /\ IF replayRunStatus = "staging"
       THEN \* TurnCoordinator.beginSession returns null (HTTP 409) during staging replay
            /\ queuedMsg' = "done"
            /\ UNCHANGED <<turnActive, turnSource, headRev, queueOverlappedReplay>>
       ELSE /\ headRev < MaxHeadRev
            /\ queuedMsg' = "done"
            /\ turnActive' = TRUE
            /\ turnSource' = "queued"
            /\ headRev' = headRev + 1
            /\ queueOverlappedReplay' = (queueOverlappedReplay \/ replayRunStatus = "staging")
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   editRev, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed,
                   d19OpsUsed, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                   retractUsed, purgeUsed,
                   editRevCasViolation, undoPointerViolation, adoptViolatedReplay, burstDrainedUnsafe,
                   retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* D19-3: AdoptAndLock (adopt REPLACE/rewritten sibling node + lock state at N2)
\* Code: correction.ts:348-375 (nodes.editNode bumps head_revision)
\*       + edits/index.ts:320-375 (editState rejected with ReplayConflictError during staging replay;
\*         otherwise bumps edit_revision & locks state)
\* -------------------------------------------------------------------------
AdoptAndLock ==
    /\ ~adoptUsed
    /\ ~turnActive
    /\ IF replayRunStatus = "staging"
       THEN \* Rejected during active staging replay (ReplayConflictError / 409)
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ headRev < MaxHeadRev
            /\ editRev < MaxEditRev
            /\ adoptUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ headRev' = headRev + 1
            /\ editRev' = editRev + 1
            /\ adoptViolatedReplay' = (adoptViolatedReplay \/ replayRunStatus = "staging")
            \* Preserve existing ancestor lock at N1 if present (N1 locks both N1 and N2).
            /\ playerLockedAt' = IF playerLockedAt = "N1" THEN "N1" ELSE "N2"
            /\ IF EffectiveGen("N2") = 1
               THEN /\ diff1' = [diff1 EXCEPT !["N2"] = "playerVal"]
                    /\ diff0' = diff0
               ELSE /\ diff0' = [diff0 EXCEPT !["N2"] = "playerVal"]
                    /\ diff1' = diff1
            /\ persistedSnapN2' = "playerVal"
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           turnActive, turnSource, turnStarted, playerEditUsed,
                           stagedSnapN1, stagedSnapN2, drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                           retractUsed, purgeUsed,
                           editRevCasViolation, undoPointerViolation, queueOverlappedReplay, burstDrainedUnsafe,
                           retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* D19-4: UndoPointerMove (D17 Ctrl+Z tree pointer move checked against expectedHeadRev)
\* Code: nodes-port.ts:666-701 (setHead WHERE head_revision = expectedHeadRev -> CasConflictError)
\*       + routes-stories-views.ts:289-319 (handleHead with CAS guard)
\* Rejected on stale expectedHeadRev or active turn/staging replay without mutating headRev.
\* -------------------------------------------------------------------------
UndoPointerMove(expectedRev) ==
    /\ ~undoPointerUsed
    /\ expectedRev \in 1..headRev
    /\ IF expectedRev /= headRev \/ turnActive \/ replayRunStatus = "staging"
       THEN \* Rejected with 409 (CasConflictError or active turn/replay): zero state mutation
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ headRev < MaxHeadRev
            /\ undoPointerUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ headRev' = headRev + 1
            /\ undoPointerViolation' = (undoPointerViolation \/ expectedRev /= headRev \/ turnActive \/ replayRunStatus = "staging")
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                           diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                           drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, adoptUsed, editUndoUsed, syncApplyUsed,
                           retractUsed, purgeUsed,
                           editRevCasViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                           retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* D19-5: EditRevisionCas (D17 reverse player_edit undo checked against expectedEditRev)
\* Code: edits/index.ts:152-264 (appendReversePlayerEdit checks expectedEditRevision -> CasConflictError;
\*       calls applyPlayerDiffEdit -> ReplayConflictError if getActiveStagingReplay !== null)
\*       + routes-rp-actions.ts:314-378 (handleUndoEdit checks isStoryBusy + expectedEditRevision)
\* -------------------------------------------------------------------------
EditRevisionCas(expectedRev) ==
    /\ ~editUndoUsed
    /\ playerLockedAt /= "none"
    /\ expectedRev \in 0..editRev
    /\ IF expectedRev /= editRev \/ replayRunStatus = "staging" \/ turnActive
       THEN \* Rejected with 409 (CasConflictError or ReplayConflictError): zero state mutation
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ editRev < MaxEditRev
            /\ editUndoUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ editRev' = editRev + 1
            /\ editRevCasViolation' = (editRevCasViolation \/ expectedRev /= editRev \/ replayRunStatus = "staging" \/ turnActive)
            /\ playerLockedAt' = "none"
            /\ IF EffectiveGen(playerLockedAt) = 1
               THEN LET nextDiff1 == [diff1 EXCEPT ![playerLockedAt] = "empty"]
                    IN /\ diff1' = nextDiff1
                       /\ diff0' = diff0
                       /\ persistedSnapN2' =
                            IF nextDiff1["N2"] /= "empty"
                            THEN nextDiff1["N2"]
                            ELSE IF nextDiff1["N1"] /= "empty"
                                 THEN nextDiff1["N1"]
                                 ELSE "init"
               ELSE LET nextDiff0 == [diff0 EXCEPT ![playerLockedAt] = "init"]
                    IN /\ diff0' = nextDiff0
                       /\ diff1' = diff1
                       /\ persistedSnapN2' = nextDiff0["N2"]
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           headRev, turnActive, turnSource, turnStarted, playerEditUsed,
                           stagedSnapN1, stagedSnapN2, drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, syncApplyUsed,
                           retractUsed, purgeUsed,
                           undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                           retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* D19-6: BurstFinal (group-chat / multi-floor burst completing before 1 coalesced background drain)
\* Code: background.ts:110-188 (BackgroundScheduler.schedule coalesces storyId + #runQueue isStoryBusy yield)
\*       + drain.ts:221-226 (drainBackgroundJobs yields while isStoryBusy or getActiveStagingReplay !== null)
\* Never drains mid-burst, while foreground turn is active, or while staging replay is active.
\* -------------------------------------------------------------------------
BurstStep ==
    /\ burstState = "none"
    /\ d19OpsUsed < MaxD19Ops
    /\ ~turnActive
    /\ replayRunStatus /= "staging"
    /\ headRev < MaxHeadRev
    /\ burstState' = "inBurst"
    /\ d19OpsUsed' = d19OpsUsed + 1
    /\ headRev' = headRev + 1
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed,
                   queuedMsg, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                   retractUsed, purgeUsed,
                   editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                   retractViolatedBusy, purgeViolatedActive>>

BurstComplete ==
    /\ burstState = "inBurst"
    /\ burstState' = "finalReady"
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed,
                   d19OpsUsed, queuedMsg, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                   retractUsed, purgeUsed,
                   editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                   retractViolatedBusy, purgeViolatedActive>>

BurstFinal ==
    /\ burstState = "finalReady"
    /\ IF turnActive \/ replayRunStatus = "staging"
       THEN \* BackgroundScheduler & drainBackgroundJobs yield during active turn or staging replay
            UNCHANGED vars
       ELSE /\ burstState' = "drained"
            /\ drainRanDuringReplay' = (drainRanDuringReplay \/ replayRunStatus = "staging")
            /\ burstDrainedUnsafe' = (burstDrainedUnsafe \/ turnActive \/ replayRunStatus = "staging" \/ burstState /= "finalReady")
            /\ IF IsLockedAt("N2")
               THEN UNCHANGED <<diff0, diff1, persistedSnapN2>>
               ELSE IF EffectiveGen("N2") = 1
                    THEN UNCHANGED <<diff0, diff1, persistedSnapN2>>
                    ELSE /\ diff0' = [diff0 EXCEPT !["N2"] = "drainVal"]
                         /\ persistedSnapN2' = "drainVal"
                         /\ UNCHANGED <<diff1>>
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                           stagedSnapN1, stagedSnapN2, drainUsed,
                           d19OpsUsed, queuedMsg, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                           retractUsed, purgeUsed,
                           editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay,
                           retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* W4-A: SyncApplyDelta winner (POST /api/sync/apply-delta or SyncEngine.pull -> applyEncryptedSyncDelta)
\* Code: routes-sync.ts:445-491 (409 guard when turns.hasAnyActive) + sync/engine.ts:444-475 (busy check + defer on 409)
\*       + encrypted-sync.ts:541-684 (atomic assertNoActiveReplay ReplayConflictError guard,
\*         edit_revision bump for every inserted edit, and resolveWinningPlayerEditDiffs from sync-lww.ts:93-195).
\* When the newly inserted synced edit is the max-(hlc, deviceId, opId) winner for the
\* (story, anchor, path) slot, appendStateDiffs materializes it: value becomes playerVal2 and the lock
\* is on the synced edit's anchor (or keeps the inherited N1 ancestor lock).
\* -------------------------------------------------------------------------
SyncApplyDeltaIncomingWins ==
    /\ ~syncApplyUsed
    /\ ~turnActive
    /\ IF replayRunStatus = "staging"
       THEN \* Rejected atomically with ReplayConflictError / HTTP 409 during staging replay
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ editRev < MaxEditRev
            /\ syncApplyUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ editRev' = editRev + 1
            /\ playerLockedAt' = IF playerLockedAt = "N1" THEN "N1" ELSE "N2"
            /\ IF EffectiveGen("N2") = 1
               THEN /\ diff1' = [diff1 EXCEPT !["N2"] = "playerVal2"]
                    /\ diff0' = diff0
               ELSE /\ diff0' = [diff0 EXCEPT !["N2"] = "playerVal2"]
                    /\ diff1' = diff1
            /\ persistedSnapN2' = "playerVal2"
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           headRev, turnActive, turnSource, turnStarted, playerEditUsed,
                           stagedSnapN1, stagedSnapN2, drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed,
                           retractUsed, purgeUsed,
                           editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                           retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* W4-A: SyncApplyDelta loser (stale synced edit on a slot that already holds a newer local edit at N2)
\* Code: encrypted-sync.ts:659 bumps edit_revision for the inserted row, but resolveWinningPlayerEditDiffs
\*       (sync-lww.ts:93-195) returns no diff for this slot because the winner is not in newlyInsertedEditUids.
\*       No state_diff, snapshot or lock changes; the local playerVal stays effective.
\* -------------------------------------------------------------------------
SyncApplyDeltaIncomingLoses ==
    /\ ~syncApplyUsed
    /\ ~turnActive
    /\ playerLockedAt = "N2"
    /\ IF replayRunStatus = "staging"
       THEN \* Rejected atomically with ReplayConflictError / HTTP 409 during staging replay
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ editRev < MaxEditRev
            /\ syncApplyUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ editRev' = editRev + 1
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           headRev, diff0, diff1, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                           stagedSnapN1, stagedSnapN2, persistedSnapN2, drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed,
                           retractUsed, purgeUsed,
                           editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                           retractViolatedBusy, purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* ADR-0179: RetractNodeBranch (POST /api/stories/:id/nodes/:nodeId/retract)
\* Code: routes-nodes.ts:402-463 (checks turns.isStoryBusy(storyId) -> HTTP 409)
\*       + story-purge.ts:320-435 (atomically checks getActiveStagingReplay(storyId)
\*         -> ReplayConflictError / HTTP 409 and head_revision CAS before mutating
\*         head_node_id, head_revision, edit_revision, and node_flags).
\* -------------------------------------------------------------------------
RetractNodeBranch(expectedRev) ==
    /\ ~retractUsed
    /\ expectedRev \in 1..headRev
    /\ IF expectedRev /= headRev \/ turnActive \/ replayRunStatus = "staging"
       THEN \* Rejected by 409 (CasConflictError, turns.isStoryBusy, or ReplayConflictError): zero mutation
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ headRev < MaxHeadRev
            /\ editRev < MaxEditRev
            /\ retractUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ headRev' = headRev + 1
            /\ editRev' = editRev + 1
            /\ retractViolatedBusy' = (retractViolatedBusy \/ turnActive \/ replayRunStatus = "staging")
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                           diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                           drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                           purgeUsed,
                           editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                           purgeViolatedActive>>

\* -------------------------------------------------------------------------
\* ADR-0179: PurgeStoryPermanently (DELETE /api/stories/:id?permanent=true)
\* Code: routes-stories.ts:281-373 (acquires TurnCoordinator.acquireExclusiveLock(target.id)
\*         blocking concurrent turns/replays/corrects across disposeStory awaits,
\*         verifies no active session remains)
\*       + story-purge.ts:179-340 (atomically checks getActiveStagingReplay(storyId)
\*         -> ReplayConflictError / HTTP 409 before deleting replay_runs/nodes/stories).
\* -------------------------------------------------------------------------
PurgeStoryPermanently ==
    /\ ~purgeUsed
    /\ IF turnActive \/ replayRunStatus = "staging"
       THEN \* Rejected with 409 (exclusive lock / ReplayConflictError) while turn or staging replay is active
            UNCHANGED vars
       ELSE /\ d19OpsUsed < MaxD19Ops
            /\ purgeUsed' = TRUE
            /\ d19OpsUsed' = d19OpsUsed + 1
            /\ purgeViolatedActive' = (purgeViolatedActive \/ turnActive \/ replayRunStatus = "staging")
            /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                           headRev, editRev, turnActive, turnSource, turnStarted, playerLockedAt, playerEditUsed,
                           diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                           drainRanDuringReplay, drainUsed,
                           queuedMsg, burstState, branchUsed, adoptUsed, undoPointerUsed, editUndoUsed, syncApplyUsed,
                           retractUsed,
                           editRevCasViolation, undoPointerViolation, adoptViolatedReplay, queueOverlappedReplay, burstDrainedUnsafe,
                           retractViolatedBusy>>

\* Terminal stutter to avoid spurious deadlock on completed runs.
Done ==
    /\ replayPc = "done"
    /\ ~turnActive
    /\ queuedMsg /= "queued"
    /\ burstState \in {"none", "drained"}
    /\ UNCHANGED vars

Next ==
    \/ ReplayRouteCheck
    \/ ReplayBeginStaging
    \/ ReplayFloorN1Start
    \/ ReplayFloorN1Complete
    \/ ReplayFloorN2Start
    \/ ReplayFloorN2Complete
    \/ ReplayLlmAbortReject
    \/ ReplayCommit
    \/ UserAbortReplay
    \/ PlayerEditAndLock("N1")
    \/ PlayerEditAndLock("N2")
    \/ StartForegroundTurn
    \/ FinishForegroundTurn
    \/ BackgroundDrainRun
    \/ BranchFromHere
    \/ QueueMessage
    \/ QueueAutoSend
    \/ AdoptAndLock
    \/ \E r \in 1..MaxHeadRev : UndoPointerMove(r)
    \/ \E e \in 0..MaxEditRev : EditRevisionCas(e)
    \/ BurstStep
    \/ BurstComplete
    \/ BurstFinal
    \/ SyncApplyDeltaIncomingWins
    \/ SyncApplyDeltaIncomingLoses
    \/ \E r \in 1..MaxHeadRev : RetractNodeBranch(r)
    \/ PurgeStoryPermanently
    \/ Done

Spec == Init /\ [][Next]_vars

\* =========================================================================
\* SAFETY INVARIANTS (Promises Dramaticer's code & design invariants make)
\* =========================================================================

\* P1 (I12 / G5): A player-locked state edit at N1 or N2 must never be silently
\* lost or overridden by a background replay commit (neither in diffs nor snapshot).
PlayerEditNeverLost ==
    /\ (playerLockedAt = "N2" => PlayerValue(EffectiveStateAtHead) /\ PlayerValue(persistedSnapN2))
    /\ (playerLockedAt = "N1" => PlayerValue(CommittedDiff("N1")))

\* P2: The server must never commit a replay in SQLite while telling the user it was aborted.
AbortOutcomeHonest ==
    ~(replayApiOutcome = "aborted" /\ replayRunStatus = "committed")

\* P3: BackgroundScheduler must not run live drain jobs on a story while an LLM replay is staging.
NoDrainDuringStagingReplay ==
    ~drainRanDuringReplay

\* P4: Foreground turns and LLM replay staging must not run concurrently on the same story.
NoTurnOverlapWithReplay ==
    ~(turnActive /\ replayRunStatus = "staging")

\* P5: Uncommitted/failed staged replay diffs must never leak into committed reads,
\* and completed replay execution must never leave replay_runs stuck in 'staging'.
StagedWritesIsolatedOnFailure ==
    /\ (replayRunStatus \in {"none", "staging", "failed"} =>
            CommittedDiff("N1") /= "replayVal" /\ CommittedDiff("N2") /= "replayVal")
    /\ (replayPc = "done" => replayRunStatus /= "staging")

\* P6: CAS guard prevents an LLM replay from committing after head_revision changed.
CasRejectsCommittedHeadChange ==
    replayRunStatus = "committed" => committedHeadRev = replayStartRev

\* P7 (D17 / D19): Reverse player_edit undo must never mutate state on stale editRevision
\* or while a staging replay or foreground turn is active.
EditRevisionCasSafe ==
    ~editRevCasViolation

\* P8 (D19): Queued follow-up turns must never start or overlap while a staging replay holds TurnCoordinator.
QueueNeverOverlapsReplay ==
    /\ ~queueOverlappedReplay
    /\ ~(turnSource = "queued" /\ replayRunStatus = "staging")

\* P9 (D17 / D19): Ctrl+Z tree pointer move must never mutate headRev on stale expectedHeadRev
\* or while a foreground turn or staging replay is active.
UndoPointerCasSafe ==
    ~undoPointerViolation

\* P10 (D19): AdoptAndLock must never mutate state during active staging replay,
\* and any active player lock must be backed by a positive editRevision.
AdoptLockSafe ==
    /\ ~adoptViolatedReplay
    /\ (playerLockedAt /= "none" => editRev >= 1)

\* P11 (D18 / D19): BurstFinal coalesced drain must never run mid-burst or during an active turn/staging replay.
BurstFinalDrainSafe ==
    ~burstDrainedUnsafe

\* P12 (ADR-0179): RetractNodeBranch must never mutate head_revision / edit_revision / node_flags
\* while a foreground turn or staging replay is active on the story.
RetractBranchSafe ==
    ~retractViolatedBusy

\* P13 (ADR-0179): PurgeStoryPermanently must never delete stories / replay_runs while
\* a foreground turn or staging replay is active on the story.
PurgeStorySafe ==
    ~purgeViolatedActive

=============================================================================
