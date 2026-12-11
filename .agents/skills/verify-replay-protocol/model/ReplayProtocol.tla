--------------------------- MODULE ReplayProtocol ---------------------------
(*
 * Formal model of Dramaticer's Background Replay-from-Node and Concurrent Story State Protocol.
 *
 * Sync commit: fe42676b38d707cfac7ee33cbd94a7ec34afdea4
 * Covered source code:
 *   - packages/core/src/background/replay.ts (replayBackgroundFromNode, assertReplayCas, signal.aborted & player-state watermark guards)
 *   - packages/core/src/background/replay-staging.ts (createReplayStagingStore)
 *   - packages/core/src/store/ports/ledger-diffs-port.ts (SqliteLedgerDiffsPort, effectiveDiffGenSql, #dropLockedStateDiffs)
 *   - packages/core/src/store/ports/player-edits-port.ts (SqlitePlayerEditsPort.listLockedStatePaths)
 *   - packages/core/src/store/repos/replay.ts (ReplayRepo.commitReplayRun, failReplayRun)
 *   - packages/core/src/edits/index.ts (applyPlayerDiffEdit active-staging ReplayConflictError guard, editState)
 *   - packages/core/src/background/drain.ts (drainBackgroundJobs isStoryBusy & getActiveStagingReplay preemption)
 *   - packages/server/src/memory-state-write.ts (applyMemoryStateWrite active-staging ReplayConflictError guard)
 *   - packages/server/src/routes-next.ts (POST /background/replay via turns.beginReplay, honest post-commit abort check, /background/replay/abort)
 *   - packages/server/src/turns.ts (TurnCoordinator.isActive, isStoryBusy, beginSession, begin, beginReplay)
 *   - packages/server/src/server.ts (BackgroundScheduler isStoryBusy: turns.isStoryBusy)
 *   - packages/server/src/background.ts (BackgroundScheduler.#startPump & #runQueue)
 *
 * Scope and bounds:
 *   - Single story with initial committed 2-floor path N1 -> N2 (headRev = 1).
 *   - Single ledger key ("mvu.hp") with values {"init", "playerVal", "replayVal", "drainVal"}.
 *   - At most 1 LLM replay run (generation 0 -> 1), 1 foreground turn (headRev 1 -> 2),
 *     1 player direct state edit + lock (at N1 or N2), 1 background drain step, and 1 abort request.
 *)
EXTENDS Naturals

VARIABLES
    replayPc,             \* Replay request & worker program counter
    replayRunStatus,      \* SQLite replay_runs.status: "none" | "staging" | "committed" | "failed"
    replayApiOutcome,     \* API / SSE outcome reported by routes-next.ts: "none" | "committed" | "aborted" | "failed"
    replayAborted,        \* DetachedStreamSession AbortController.signal.aborted
    replayStartRev,       \* initialHead.headRevision captured in replay.ts:228
    committedHeadRev,     \* headRev observed at the moment ReplayCommit commits in SQLite
    headRev,              \* SQLite stories.head_revision (1 initially; 2 after foreground turn)
    turnActive,           \* TurnCoordinator.#hub.isActive(storyId)
    turnStarted,          \* Bound: at most 1 foreground turn starts
    playerLockedAt,       \* SQLite player_edits lock anchor: "none" | "N1" | "N2"
    diff0,                \* SQLite state_diffs at replay_generation = 0: [ {"N1","N2"} -> {"init","playerVal","drainVal"} ]
    diff1,                \* SQLite state_diffs at replay_generation = 1: [ {"N1","N2"} -> {"empty","playerVal","replayVal"} ]
    stagedSnapN1,         \* In-memory stagedSnapshots.get("N1") in replay.ts:287
    stagedSnapN2,         \* In-memory stagedSnapshots.get("N2") in replay.ts:287
    persistedSnapN2,      \* SQLite state_snapshots["N2"]
    drainRanDuringReplay, \* True if BackgroundScheduler ran drainBackgroundJobs while replayRunStatus = "staging"
    drainUsed             \* Bound: at most 1 background drain step

vars == <<
    replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
    headRev, turnActive, turnStarted, playerLockedAt,
    diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
    drainRanDuringReplay, drainUsed
>>

Nodes == {"N1", "N2"}

\* Ancestor lock semantics from SqlitePlayerEditsPort.listLockedStatePaths (player-edits-port.ts:165-175):
\* N1 is an ancestor of N2, so a lock at N1 locks both N1 and N2; a lock at N2 locks only N2.
IsLockedAt(n) ==
    (playerLockedAt = "N1") \/ (playerLockedAt = "N2" /\ n = "N2")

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
    /\ replayStartRev \in {0, 1, 2}
    /\ committedHeadRev \in {0, 1, 2}
    /\ headRev \in {1, 2}
    /\ turnActive \in BOOLEAN
    /\ turnStarted \in BOOLEAN
    /\ playerLockedAt \in {"none", "N1", "N2"}
    /\ diff0 \in [Nodes -> {"init", "playerVal", "drainVal"}]
    /\ diff1 \in [Nodes -> {"empty", "playerVal", "replayVal"}]
    /\ stagedSnapN1 \in {"none", "init", "playerVal", "replayVal"}
    /\ stagedSnapN2 \in {"none", "init", "playerVal", "replayVal"}
    /\ persistedSnapN2 \in {"init", "playerVal", "replayVal", "drainVal"}
    /\ drainRanDuringReplay \in BOOLEAN
    /\ drainUsed \in BOOLEAN

Init ==
    /\ replayPc = "idle"
    /\ replayRunStatus = "none"
    /\ replayApiOutcome = "none"
    /\ replayAborted = FALSE
    /\ replayStartRev = 0
    /\ committedHeadRev = 0
    /\ headRev = 1
    /\ turnActive = FALSE
    /\ turnStarted = FALSE
    /\ playerLockedAt = "none"
    /\ diff0 = [n \in Nodes |-> "init"]
    /\ diff1 = [n \in Nodes |-> "empty"]
    /\ stagedSnapN1 = "none"
    /\ stagedSnapN2 = "none"
    /\ persistedSnapN2 = "init"
    /\ drainRanDuringReplay = FALSE
    /\ drainUsed = FALSE

\* -------------------------------------------------------------------------
\* Action 1: POST /api/stories/:id/background/replay pre-check before async await
\* Code: routes-next.ts:221-258 (checks getActiveStagingReplay & turns.isActive, then awaits backgroundClient)
\* -------------------------------------------------------------------------
ReplayRouteCheck ==
    /\ replayPc = "idle"
    /\ replayRunStatus /= "staging"
    /\ ~turnActive
    /\ replayPc' = "routeChecked"
    /\ UNCHANGED <<replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, turnActive, turnStarted, playerLockedAt,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 2: Replay atomically acquires TurnCoordinator.beginReplay and opens 'staging' in uow.run
\* Code: routes-next.ts:270-283 + turns.ts:153-162 (rejects with 409 if foreground turn started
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
    /\ UNCHANGED <<replayAborted, committedHeadRev, headRev, turnActive, turnStarted,
                   playerLockedAt, diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 3: Start floor N1 in replay loop (abort check, CAS check, copy carried non-settler diffs, start LLM await)
\* Code: replay.ts:329-387
\* -------------------------------------------------------------------------
ReplayFloorN1Start ==
    /\ replayPc = "stagingN1"
    /\ IF replayAborted \/ headRev /= replayStartRev
       THEN /\ replayRunStatus' = "failed"
            /\ replayApiOutcome' = IF replayAborted THEN "aborted" ELSE "failed"
            /\ replayPc' = "done"
            /\ UNCHANGED <<diff1>>
       ELSE /\ diff1' = [diff1 EXCEPT !["N1"] = IF diff0["N1"] = "playerVal" THEN "playerVal" ELSE "empty"]
            /\ replayPc' = "awaitN1"
            /\ UNCHANGED <<replayRunStatus, replayApiOutcome>>
    /\ UNCHANGED <<replayAborted, replayStartRev, committedHeadRev, headRev, turnActive, turnStarted,
                   playerLockedAt, diff0, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 4: Floor N1 LLM resolves and stages settler diff (guarded by #dropLockedStateDiffs)
\* Code: replay.ts:387-465 + ledger-diffs-port.ts:683-745
\* -------------------------------------------------------------------------
ReplayFloorN1Complete ==
    /\ replayPc = "awaitN1"
    /\ LET nextDiff1N1 == IF IsLockedAt("N1") THEN diff1["N1"] ELSE "replayVal"
           nextSnapN1  == IF nextDiff1N1 /= "empty" THEN nextDiff1N1 ELSE "init"
       IN /\ diff1' = [diff1 EXCEPT !["N1"] = nextDiff1N1]
          /\ stagedSnapN1' = nextSnapN1
          /\ replayPc' = "stagingN2"
    /\ UNCHANGED <<replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, turnActive, turnStarted, playerLockedAt,
                   diff0, stagedSnapN2, persistedSnapN2, drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 5: Start floor N2 in replay loop (abort check, CAS check, copy carried non-settler diffs, start LLM await)
\* Code: replay.ts:329-387
\* -------------------------------------------------------------------------
ReplayFloorN2Start ==
    /\ replayPc = "stagingN2"
    /\ IF replayAborted \/ headRev /= replayStartRev
       THEN /\ replayRunStatus' = "failed"
            /\ replayApiOutcome' = IF replayAborted THEN "aborted" ELSE "failed"
            /\ replayPc' = "done"
            /\ UNCHANGED <<diff1>>
       ELSE /\ diff1' = [diff1 EXCEPT !["N2"] = IF diff0["N2"] = "playerVal" THEN "playerVal" ELSE "empty"]
            /\ replayPc' = "awaitN2"
            /\ UNCHANGED <<replayRunStatus, replayApiOutcome>>
    /\ UNCHANGED <<replayAborted, replayStartRev, committedHeadRev, headRev, turnActive, turnStarted,
                   playerLockedAt, diff0, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 6: Floor N2 LLM resolves and stages settler diff (guarded by #dropLockedStateDiffs)
\* Code: replay.ts:387-465 + ledger-diffs-port.ts:683-745
\* -------------------------------------------------------------------------
ReplayFloorN2Complete ==
    /\ replayPc = "awaitN2"
    /\ LET nextDiff1N2 == IF IsLockedAt("N2") THEN diff1["N2"] ELSE "replayVal"
           nextSnapN2  == IF nextDiff1N2 /= "empty" THEN nextDiff1N2 ELSE stagedSnapN1
       IN /\ diff1' = [diff1 EXCEPT !["N2"] = nextDiff1N2]
          /\ stagedSnapN2' = nextSnapN2
          /\ replayPc' = "readyCommit"
    /\ UNCHANGED <<replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, turnActive, turnStarted, playerLockedAt,
                   diff0, stagedSnapN1, persistedSnapN2, drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 7: LLM call rejects on abort signal while awaiting N1 or N2
\* Code: replay.ts:544-575 + routes-next.ts:321-342
\* -------------------------------------------------------------------------
ReplayLlmAbortReject ==
    /\ replayPc \in {"awaitN1", "awaitN2"}
    /\ replayAborted
    /\ replayRunStatus' = "failed"
    /\ replayApiOutcome' = "aborted"
    /\ replayPc' = "done"
    /\ UNCHANGED <<replayAborted, replayStartRev, committedHeadRev, headRev, turnActive, turnStarted,
                   playerLockedAt, diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 8: Final commit uow.run + routes-next.ts honest post-commit check
\* Code: replay.ts:484-563 (atomically checks signal.aborted, CAS, and player-state watermark
\*       before flushing or committing)
\*       + routes-next.ts:307-326 (only emits "aborted" if result.status !== "committed")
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
    /\ UNCHANGED <<replayAborted, replayStartRev, headRev, turnActive, turnStarted,
                   playerLockedAt, diff0, diff1, stagedSnapN1, stagedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 9: User cancels active replay (POST /api/stories/:id/background/replay/abort)
\* Code: routes-next.ts:168-193 -> DetachedStreamHub.abortSession
\* -------------------------------------------------------------------------
UserAbortReplay ==
    /\ replayPc \in {"stagingN1", "awaitN1", "stagingN2", "awaitN2", "readyCommit"}
    /\ ~replayAborted
    /\ replayAborted' = TRUE
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayStartRev, committedHeadRev,
                   headRev, turnActive, turnStarted, playerLockedAt,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 10: Player edits & locks state via POST /api/stories/:id/memory/state
\* Code: memory-state-write.ts:21-25 + edits/index.ts:184-192 (rejects with ReplayConflictError
\*       whenever getActiveStagingReplay(storyId) !== null; replay.ts:494-504 adds commit watermark)
\* Writes source="player" at EffectiveGen(anchor) and sets lock; does NOT bump headRev.
\* -------------------------------------------------------------------------
PlayerEditAndLock(anchor) ==
    /\ playerLockedAt = "none"
    /\ replayRunStatus /= "staging"
    /\ playerLockedAt' = anchor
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
                   headRev, turnActive, turnStarted, stagedSnapN1, stagedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 11: Concurrent foreground turn starts (POST /api/stories/:id/turns)
\* Code: turns.ts:133-150 (beginSession & begin return null while turns.replay.isActive(storyId))
\* Appends user node -> headRev increments atomically.
\* -------------------------------------------------------------------------
StartForegroundTurn ==
    /\ ~turnStarted
    /\ ~turnActive
    /\ replayRunStatus /= "staging"
    /\ turnStarted' = TRUE
    /\ turnActive' = TRUE
    /\ headRev' = 2
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   playerLockedAt, diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

FinishForegroundTurn ==
    /\ turnActive
    /\ turnActive' = FALSE
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, turnStarted, playerLockedAt,
                   diff0, diff1, stagedSnapN1, stagedSnapN2, persistedSnapN2,
                   drainRanDuringReplay, drainUsed>>

\* -------------------------------------------------------------------------
\* Action 12: BackgroundScheduler runs drainBackgroundJobs on the same story
\* Code: server.ts:281 (isStoryBusy -> turns.isStoryBusy checks hub || replay)
\*       + background.ts:179 + drain.ts:221-226 (also checks store.getActiveStagingReplay)
\* -------------------------------------------------------------------------
BackgroundDrainRun ==
    /\ ~drainUsed
    /\ ~turnActive
    /\ replayRunStatus /= "staging"
    /\ drainUsed' = TRUE
    /\ drainRanDuringReplay' = (replayRunStatus = "staging")
    /\ IF IsLockedAt("N2")
       THEN UNCHANGED <<diff0, diff1, persistedSnapN2>>
       ELSE IF EffectiveGen("N2") = 1
            THEN UNCHANGED <<diff0, diff1, persistedSnapN2>>
            ELSE /\ diff0' = [diff0 EXCEPT !["N2"] = "drainVal"]
                 /\ persistedSnapN2' = "drainVal"
                 /\ UNCHANGED <<diff1>>
    /\ UNCHANGED <<replayPc, replayRunStatus, replayApiOutcome, replayAborted, replayStartRev, committedHeadRev,
                   headRev, turnActive, turnStarted, playerLockedAt, stagedSnapN1, stagedSnapN2>>

\* Terminal stutter to avoid spurious deadlock on completed runs.
Done ==
    /\ replayPc = "done"
    /\ ~turnActive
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
    \/ Done

Spec == Init /\ [][Next]_vars

\* =========================================================================
\* SAFETY INVARIANTS (Promises Dramaticer's code & design invariants make)
\* =========================================================================

\* P1 (I12 / G5): A player-locked state edit at N1 or N2 must never be silently
\* lost or overridden by a background replay commit (neither in diffs nor snapshot).
PlayerEditNeverLost ==
    /\ (playerLockedAt = "N2" => EffectiveStateAtHead = "playerVal" /\ persistedSnapN2 = "playerVal")
    /\ (playerLockedAt = "N1" => CommittedDiff("N1") = "playerVal")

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

=============================================================================
