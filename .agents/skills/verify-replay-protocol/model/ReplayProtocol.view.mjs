export const title = "Dramaticer Background Replay and Concurrent Story State";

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
	if (v.turnActive) tags.push("turn active");
	if (v.replayAborted && v.replayPc !== "done") tags.push("abort requested");
	if (v.drainRanDuringReplay) tags.push("drain overlapped");

	let base;
	if (v.replayPc === "idle") {
		base = v.turnActive ? "Foreground turn running" : "Idle";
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
		case "Done":
			return null;
		default:
			return action;
	}
}
