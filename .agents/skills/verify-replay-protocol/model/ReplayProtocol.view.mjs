export const title =
	"Dramaticer Background Replay and Concurrent Story State (D19)";

export const colors = {
	idle: "blue",
	staging: "orange",
	committed: "teal",
	failed: "purple",
};

export function group(v) {
	if (v.replayRunStatus === "committed") return "committed";
	if (v.replayRunStatus === "failed" || v.replayPc === "done") return "failed";
	if (v.replayRunStatus === "staging") return "staging";
	return "idle";
}

export function state(v) {
	const tags = [];
	if (v.turnActive) {
		tags.push(v.turnSource === "queued" ? "queued turn active" : "turn active");
	}
	if (v.queuedMsg === "queued") tags.push("message queued");
	if (v.burstState === "inBurst") tags.push("burst in progress");
	if (v.burstState === "finalReady") tags.push("burst ready to drain");
	if (v.replayAborted && v.replayPc !== "done") tags.push("abort requested");
	if (v.drainRanDuringReplay) tags.push("drain overlapped");

	let base;
	if (v.replayPc === "idle") {
		base = v.turnActive
			? v.turnSource === "queued"
				? "Queued turn running"
				: "Foreground turn running"
			: "Idle";
		if (v.turnActive) tags.shift();
	} else if (v.replayPc === "routeChecked") {
		base = "Replay awaiting client";
	} else if (v.replayPc === "done") {
		if (v.replayRunStatus === "committed") {
			base =
				v.replayApiOutcome === "aborted"
					? "Committed in DB, reported aborted"
					: "Replay committed";
		} else {
			base = "Replay aborted or rejected";
		}
	} else {
		base = "Staging replay";
	}
	return tags.length > 0 ? `${base} (${tags.join(", ")})` : base;
}

export function step(action, _from, to) {
	switch (action) {
		case "ReplayRouteCheck":
			return "start replay (passes busy check)";
		case "ReplayBeginStaging":
			return to.replayPc === "done"
				? "reject replay (turn started during await)"
				: "open staging generation";
		case "ReplayFloorN1Start":
		case "ReplayFloorN2Start":
			return to.replayPc === "done"
				? to.replayApiOutcome === "aborted"
					? "abort stops replay before DB commit"
					: "CAS conflict rejects commit"
				: "advance floor replay";
		case "ReplayFloorN1Complete":
		case "ReplayFloorN2Complete":
			return "floor LLM stages diff";
		case "ReplayLlmAbortReject":
			return "abort stops replay before DB commit";
		case "ReplayCommit":
			return to.replayRunStatus === "committed"
				? to.replayApiOutcome === "aborted"
					? "commit to DB, route reports aborted"
					: "commit generation 1 atomically"
				: to.replayApiOutcome === "aborted"
					? "abort stops replay before DB commit"
					: "CAS conflict rejects commit";
		case "UserAbortReplay":
			return "player cancels replay";
		case "PlayerEditAndLock":
			return "player edits and locks state";
		case "StartForegroundTurn":
			return "player sends a new turn";
		case "FinishForegroundTurn":
			return "foreground turn finishes";
		case "BackgroundDrainRun":
			return "scheduler drains background jobs";
		case "BranchFromHere":
			return "branch switch advances headRev";
		case "QueueMessage":
			return "player queues follow-up message during turn";
		case "QueueAutoSend":
			return to.turnActive
				? "queued message auto-sends after turn"
				: "queued auto-send rejected (replay active)";
		case "AdoptAndLock":
			return "adopt rewritten sibling and lock state";
		case "UndoPointerMove":
			return "Ctrl+Z tree pointer move (CAS checked)";
		case "EditRevisionCas":
			return "reverse player_edit undo (editRevision CAS checked)";
		case "BurstStep":
			return "group-chat burst appends floors";
		case "BurstComplete":
			return "group-chat burst completes (awaiting coalesced drain)";
		case "BurstFinal":
			return "coalesced burstFinal background drain runs";
		case "SyncApplyDelta":
			return "apply encrypted sync delta (CAS/replay guarded, bumps editRev & materializes lock)";
		case "RetractNodeBranch":
			return "retract branch & archive tail nodes (ADR-0179)";
		case "PurgeStoryPermanently":
			return "permanently purge story & replay tables (ADR-0179)";
		case "Done":
			return null;
		default:
			return action;
	}
}
