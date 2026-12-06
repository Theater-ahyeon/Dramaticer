import {
	type PendingWorldBeat,
	type RhythmLockStatus,
	type StoryRhythmPhase,
	isLivingWorldPaused,
} from "../domain/living-world.js";
import { readSceneSegments } from "../ledger/scenes.js";
import type { StoryStore } from "../store/story-store.js";

const INTIMACY_RE = /亲密|吻|拥抱|温存|缠绵|低语|告白|相拥|intimacy|romance/i;
const CLIMAX_RE =
	/高潮|决战|爆发|对峙|危机|生死|厮杀|揭穿|崩塌|climax|confrontation/i;

/**
 * 第三层：0-LLM 确定性节奏锁。
 * 结合最近场记节拍、场次边界、状态与事件密度及导演张力阈值，
 * 判断当前是否处于高潮或亲密场次，避免活体世界幕后提案生硬打断或抢戏。
 */
export function evaluateStoryRhythmLock(
	store: StoryStore,
	storyId: string,
	headNodeId: string | null,
): RhythmLockStatus {
	if (isLivingWorldPaused(store, storyId)) {
		return {
			phase: headNodeId === null ? "setup" : "breathe",
			throttled: true,
			paused: true,
			reason: "已手动暂停幕后事件，当前仅保留主动推到台前的动态",
			sceneEnds: false,
		};
	}
	if (headNodeId === null) {
		return {
			phase: "setup",
			throttled: false,
			reason: "故事尚未展开，可正常参考幕后动态",
			sceneEnds: false,
		};
	}
	const latestLog = store.getLatestSceneLogOnPath(headNodeId);
	if (latestLog?.sceneEnds === true) {
		return {
			phase: "breathe",
			throttled: false,
			reason: "当前场次已收尾，可自然引出幕后动态",
			sceneEnds: true,
		};
	}
	const beatAndCard = [
		latestLog?.beat ?? "",
		latestLog?.sceneCard?.change ?? "",
		...(latestLog?.sceneCard?.present ?? []).map((actor) => actor.want),
	].join("\n");
	if (INTIMACY_RE.test(beatAndCard)) {
		return {
			phase: "intimacy",
			throttled: true,
			reason: "当前处于亲密交互场次，幕后提案暂缓打断",
			sceneEnds: false,
		};
	}
	if (CLIMAX_RE.test(beatAndCard)) {
		return {
			phase: "climax",
			throttled: true,
			reason: "当前处于高潮冲突场次，幕后提案暂缓抢戏",
			sceneEnds: false,
		};
	}

	const settings = store.getStorySettings(storyId);
	const cfg = settings.directorConfig;
	const segments = readSceneSegments(store, headNodeId);
	const currentSegment = segments.at(-1);
	const sceneFloors = currentSegment?.floorIds.length ?? 0;

	const diffCount = store.getStateDiffs(headNodeId).length;
	const noteCount = store.countPlotNotesForNode(headNodeId);
	const eventCount = store.getEventsForNode(headNodeId).length;
	const totalWeight =
		cfg.tensionStateWeight + cfg.tensionNoteWeight + cfg.tensionEventWeight;
	const tension =
		totalWeight <= 0
			? 0
			: (cfg.tensionStateWeight *
					Math.min(1, diffCount / Math.max(1, cfg.tensionStateDiffsPerFloor)) +
					cfg.tensionNoteWeight *
						Math.min(1, noteCount / Math.max(1, cfg.tensionNotesPerFloor)) +
					cfg.tensionEventWeight * Math.min(1, eventCount / 2)) /
				totalWeight;

	if (tension >= cfg.tensionClimax) {
		return {
			phase: "climax",
			throttled: true,
			reason: "场内张力达到高潮阈值，幕后提案暂缓介入",
			sceneEnds: false,
		};
	}

	let phase: StoryRhythmPhase = "setup";
	if (tension >= cfg.tensionEscalate || sceneFloors > cfg.minSetupFloors) {
		phase = "escalate";
	} else if (cfg.pace < 1) {
		phase = "breathe";
	}
	return {
		phase,
		throttled: false,
		reason: "当前节奏允许温和引入幕后动向",
		sceneEnds: false,
	};
}

export function selectReleasableWorldBeats(
	store: StoryStore,
	storyId: string,
	headNodeId: string | null,
	limit = 2,
): {
	readonly lock: RhythmLockStatus;
	readonly beats: readonly PendingWorldBeat[];
} {
	const lock = evaluateStoryRhythmLock(store, storyId, headNodeId);
	if (limit <= 0) {
		return { lock, beats: [] };
	}
	const queued = store.listPendingWorldBeats(storyId, { status: "queued" });
	if (lock.throttled) {
		// 玩家主动「推到台前」(queued) 可穿透节奏缓行，未排队的 pending 仍受节流。
		return { lock, beats: queued.slice(0, limit) };
	}
	const pending = store.listPendingWorldBeats(storyId, { status: "pending" });
	return { lock, beats: [...queued, ...pending].slice(0, limit) };
}

export interface FormattedWorldBeatsSupplement {
	readonly text: string;
	readonly includedBeatIds: readonly string[];
}

export function formatWorldBeatsSupplementWithIds(
	beats: readonly PendingWorldBeat[],
	maxChars = 360,
): FormattedWorldBeatsSupplement | null {
	if (beats.length === 0) return null;
	const lines: string[] = [];
	const includedBeatIds: string[] = [];
	let used = 0;
	for (const beat of beats) {
		const tag =
			beat.visibility === "approach"
				? "临近"
				: beat.visibility === "rumor"
					? "传闻"
					: "幕后";
		const hook =
			beat.suggestedHook.length > 0
				? `（切入建议：${beat.suggestedHook}）`
				: "";
		const line = `- [${tag}] ${beat.title}：${beat.summary}${hook}`;
		if (used + line.length > maxChars && lines.length > 0) break;
		lines.push(line.slice(0, maxChars));
		includedBeatIds.push(beat.id);
		used += line.length;
	}
	if (lines.length === 0) return null;
	return {
		text: `【背景动向（可选参考，不要生硬打断当前场次）】\n${lines.join("\n")}`,
		includedBeatIds,
	};
}

export function formatWorldBeatsSupplement(
	beats: readonly PendingWorldBeat[],
	maxChars = 360,
): string | null {
	return formatWorldBeatsSupplementWithIds(beats, maxChars)?.text ?? null;
}
