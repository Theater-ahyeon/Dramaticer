import type {
	BackgroundHealth,
	BackgroundHealthLight,
} from "../domain/background.js";
import type { StoryStore } from "../store/story-store.js";
import type { BackgroundJob } from "./types.js";

export type { BackgroundHealth, BackgroundHealthLight };

// 后台失败可见（refactor/03 + p1a/06）：从任务表与重放台账计算健康灯与失败详情。

export const BACKGROUND_PAUSE_THRESHOLD = 3;
const RECENT_JOBS = 30;
const SUMMARY_CHARS = 120;
const CHANNEL_FAILURE = /模型 (\S+) 的所有渠道都失败了：(.+)$/s;
/** 条件未触发或纯本地初始化时可在 0 LLM 调用下完成、不能代表模型渠道已恢复的任务类型。 */
const ZERO_LLM_NOOP_KINDS: ReadonlySet<string> = new Set([
	"summary",
	"compression",
	"npc_agenda",
	"offscreen_tick",
	"lore_prefilter",
	"scene_log",
	"candidate_actions",
	"events",
	"settle",
	"scene",
	"user_will",
	"memory_revision",
	"notebook_init",
	"scene_archive",
	"rolling_archive",
	"director_plan",
	"chapter_plan",
	"blueprint_suggestion",
	"plan_prepare",
	"plan_review",
	"image_organizer",
	"import_kind",
	"visual_profile",
	"opening",
	"opening_candidates",
	"embeddings",
	"illustrate",
]);

/** 截短并去掉像密钥、令牌的长串；错误信息里不该出现，但保险起见。 */
export function summarizeBackgroundError(message: string): string {
	const redacted = message
		.replace(/\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{8,}/g, "…")
		.replace(/[A-Za-z0-9_-]{32,}/g, "…")
		.replace(/\s+/g, " ")
		.trim();
	return redacted.length > SUMMARY_CHARS
		? `${redacted.slice(0, SUMMARY_CHARS)}…`
		: redacted;
}

function startedOrder(job: BackgroundJob): string {
	return job.startedAt ?? job.finishedAt ?? job.createdAt;
}

function compareJobsDesc(left: BackgroundJob, right: BackgroundJob): number {
	const byStarted = startedOrder(right).localeCompare(startedOrder(left));
	if (byStarted !== 0) return byStarted;
	const byFinished = (right.finishedAt ?? "").localeCompare(
		left.finishedAt ?? "",
	);
	if (byFinished !== 0) return byFinished;
	return right.id - left.id;
}

export function readBackgroundHealth(
	store: StoryStore,
	storyId: string,
	threshold = BACKGROUND_PAUSE_THRESHOLD,
): BackgroundHealth {
	const headPath = store.getPathToHead(storyId);
	const headPathIds = new Set(headPath.map((node) => node.id));
	const floorNoById = new Map(
		headPath.map((node, index) => [node.id, index + 1] as const),
	);
	const allJobs = store.listBackgroundJobs({ storyId });
	const replayedNodeCommittedAt = store.listCommittedReplayedNodes(storyId);
	const isRelevant = (job: BackgroundJob): boolean =>
		job.nodeId === null ||
		headPathIds.size === 0 ||
		headPathIds.has(job.nodeId);
	const isSupersededFloorFailure = (job: BackgroundJob): boolean => {
		if (job.status !== "failed" || job.nodeId === null) return false;
		const committedAt = replayedNodeCommittedAt.get(job.nodeId);
		if (committedAt === undefined) return false;
		const jobAt = job.finishedAt ?? job.startedAt ?? job.createdAt;
		return committedAt >= jobAt;
	};

	const recent = allJobs
		.filter(
			(job) =>
				job.attempts > 0 &&
				job.status !== "discarded" &&
				job.status !== "stale" &&
				!isSupersededFloorFailure(job),
		)
		.sort(compareJobsDesc)
		.slice(0, RECENT_JOBS);
	let failures = 0;
	let latest: { job: BackgroundJob; match: RegExpExecArray } | null = null;
	let latestFloorFailureNodeId: string | null = null;
	for (const job of recent) {
		if (job.status === "done") {
			if (job.llmCalls === 0 && ZERO_LLM_NOOP_KINDS.has(job.kind)) continue;
			break;
		}
		const match =
			job.lastError === null ? null : CHANNEL_FAILURE.exec(job.lastError);
		// 不是渠道失败（例如解析出错）不算暂停，也不打断计数之外的判断。
		if (match === null) {
			if (job.status === "running" || job.status === "pending") continue;
			break;
		}
		failures += 1;
		latest ??= { job, match };
		if (latestFloorFailureNodeId === null && job.nodeId !== null) {
			latestFloorFailureNodeId = job.nodeId;
		}
	}

	const pendingCount = allJobs.filter(
		(job) => job.status === "pending" && isRelevant(job),
	).length;
	const runningCount = allJobs.filter(
		(job) => job.status === "running" && isRelevant(job),
	).length;
	const activeFailedJobs = allJobs
		.filter(
			(job) =>
				job.status === "failed" &&
				isRelevant(job) &&
				!isSupersededFloorFailure(job),
		)
		.sort(compareJobsDesc);

	const staleBranches = store.listReplayStaleBranches(storyId).map((branch) => {
		const staleBranchPath =
			store.getNode(branch.branchHeadId) !== null
				? store.getPathToNode(branch.branchHeadId)
				: [];
		const staleStartIdx = staleBranchPath.findIndex(
			(node) => node.id === branch.startNodeId,
		);
		const startFloorNo =
			floorNoById.get(branch.startNodeId) ??
			(staleStartIdx >= 0
				? staleStartIdx + 1
				: store.getNode(branch.startNodeId) !== null
					? store.getPathToNode(branch.startNodeId).length
					: null);
		const branchStartNodeId =
			staleStartIdx >= 0
				? (staleBranchPath[staleStartIdx + 1]?.id ?? branch.startNodeId)
				: branch.startNodeId;
		return {
			...branch,
			startFloorNo,
			branchStartNodeId,
			onCurrentBranch: headPathIds.has(branch.branchHeadId),
		};
	});
	const stagingReplay = store.getActiveStagingReplay(storyId);
	const failedReplay =
		stagingReplay === null
			? store.getLatestUnresolvedFailedReplay(storyId)
			: null;
	const activeReplay = stagingReplay ?? failedReplay;

	const paused = latest !== null && failures >= threshold;
	const replayFailed = activeReplay?.status === "failed";
	const light: BackgroundHealthLight =
		paused || activeFailedJobs.length > 0 || replayFailed
			? "red"
			: pendingCount > 0 ||
					runningCount > 0 ||
					staleBranches.length > 0 ||
					activeReplay?.status === "staging"
				? "yellow"
				: "green";

	if (replayFailed && !paused) {
		const failedNodeId = activeReplay.failedNodeId;
		const failedFloorNo =
			failedNodeId === null ? null : (floorNoById.get(failedNodeId) ?? null);
		return {
			light,
			paused: false,
			failures,
			failedNodeId,
			failedFloorNo,
			kind: "replay",
			model: null,
			channel: null,
			error: activeReplay.error,
			at: activeReplay.createdAt,
			pendingCount,
			runningCount,
			staleBranches,
			activeReplay,
		};
	}

	const failedNodeId =
		latest?.job.nodeId ??
		latestFloorFailureNodeId ??
		(replayFailed ? activeReplay.failedNodeId : null) ??
		activeFailedJobs.find((job) => job.nodeId !== null)?.nodeId ??
		null;
	const failedFloorNo =
		failedNodeId === null ? null : (floorNoById.get(failedNodeId) ?? null);

	if (latest !== null) {
		const detail = latest.match[2] ?? "";
		const channelMatch = /^([^：；]+)：/.exec(detail);
		return {
			light,
			paused,
			failures,
			failedNodeId,
			failedFloorNo,
			kind: latest.job.kind,
			model: latest.match[1] ?? null,
			channel: channelMatch?.[1]?.trim() ?? null,
			error: summarizeBackgroundError(
				channelMatch === null ? detail : detail.slice(channelMatch[0].length),
			),
			at: latest.job.finishedAt ?? latest.job.startedAt,
			pendingCount,
			runningCount,
			staleBranches,
			activeReplay,
		};
	}

	const fallbackJob = activeFailedJobs[0] ?? null;
	return {
		light,
		paused: false,
		failures: 0,
		failedNodeId,
		failedFloorNo,
		kind: fallbackJob?.kind ?? null,
		model: null,
		channel: null,
		error:
			fallbackJob?.lastError != null
				? summarizeBackgroundError(fallbackJob.lastError)
				: null,
		at: fallbackJob?.finishedAt ?? fallbackJob?.startedAt ?? null,
		pendingCount,
		runningCount,
		staleBranches,
		activeReplay,
	};
}
