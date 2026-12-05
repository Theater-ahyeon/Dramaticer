import {
	type EndScenePayload,
	type JumpTimePayload,
	type NewSceneControl,
	type PacePayload,
	SCENE_CONTROL_KINDS,
	SCENE_CONTROL_LABELS,
	SCENE_PACE_LABELS,
	SCENE_PACE_STEPS,
	SCENE_PACE_VALUES,
	type SceneControl,
	type SceneControlKind,
	type SceneControlPayload,
	type ScenePace,
	assertSceneControlKind,
	assertSceneControlPayload,
	assertScenePace,
	isSceneControlKind,
	isScenePace,
} from "../domain/scene-log.js";
import type { StorySettings } from "../store/settings.js";
import type { StoryStore } from "../store/story-store.js";
import type { StateDiff } from "../timeline.js";
import { validateLedgerDiff } from "./schema.js";

export {
	assertSceneControlKind,
	assertSceneControlPayload,
	assertScenePace,
	type EndScenePayload,
	isSceneControlKind,
	isScenePace,
	type JumpTimePayload,
	type NewSceneControl,
	type PacePayload,
	SCENE_CONTROL_KINDS,
	SCENE_CONTROL_LABELS,
	SCENE_PACE_LABELS,
	SCENE_PACE_STEPS,
	SCENE_PACE_VALUES,
	type SceneControl,
	type SceneControlKind,
	type SceneControlPayload,
	type ScenePace,
};

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label}必须是非空字符串`);
	}
	return value.trim();
}

/** 场面控制只落在当前路径的助手楼层上。 */
function requireSceneControlFloor(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): void {
	if (!store.getStory(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const node = store.getNode(nodeId);
	if (node === null) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	if (node.storyId !== storyId) {
		throw new Error(`楼层节点 ${nodeId} 属于另一个故事 ${node.storyId}`);
	}
	if (node.role !== "assistant") {
		throw new Error(`场面控制只能落在助手楼层上：${nodeId}`);
	}
	const head = store.getHead(storyId);
	if (head === null) {
		throw new Error(`故事 ${storyId} 还没有楼层`);
	}
	if (!store.getPathToNode(head.id).some((item) => item.id === nodeId)) {
		throw new Error(`楼层 ${nodeId} 不在当前路径上`);
	}
}

export interface EndSceneInput {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string;
	readonly note?: string | null;
	readonly createdAt?: string;
}

/**
 * 玩家把当前这一场的边界落在本楼：写一条场面控制记录，
 * 场次派生把这一楼当作这一场最后一楼，原文与场记都不改。
 */
export function endSceneAt(input: EndSceneInput): SceneControl {
	requireSceneControlFloor(input.store, input.storyId, input.nodeId);
	const payload = assertSceneControlPayload(
		"end-scene",
		{ note: input.note ?? null },
		"结束这一场的载荷",
	);
	return input.store.saveSceneControl({
		nodeId: input.nodeId,
		storyId: input.storyId,
		kind: "end-scene",
		payload,
		...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
	});
}

export interface JumpSceneTimeInput {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string;
	readonly time: string;
	readonly createdAt?: string;
}

/**
 * 跳到某个时间：写一条来源为玩家的 `time.current` 事实，再记一条场面控制。
 * 两次写入在同一个事务里，时间锚点与记录不会只写一半。
 */
export async function jumpSceneTime(
	input: JumpSceneTimeInput,
): Promise<{ readonly control: SceneControl; readonly diff: StateDiff }> {
	requireSceneControlFloor(input.store, input.storyId, input.nodeId);
	const time = requireNonEmptyString(input.time, "跳到的时间");
	validateLedgerDiff({
		path: ["time", "current"],
		op: "set",
		value: time,
		source: "player",
	});
	const payload = assertSceneControlPayload(
		"jump-time",
		{ time },
		"跳到某个时间的载荷",
	);
	return input.store.uow.run(({ ledgerDiffs, scenes }) => {
		const [diff] = ledgerDiffs.appendStateDiffs([
			{
				storyId: input.storyId,
				nodeId: input.nodeId,
				path: ["time", "current"],
				op: "set",
				value: time,
				source: "player",
				reason: "玩家跳到这个时间",
			},
		]);
		if (diff === undefined) {
			throw new Error("故事时间锚点写入失败");
		}
		const control = scenes.saveSceneControl({
			nodeId: input.nodeId,
			storyId: input.storyId,
			kind: "jump-time",
			payload,
			...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
		});
		return { control, diff };
	});
}

export interface CutSceneFactsInput {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string;
	readonly note?: string | null;
	readonly time?: string | null;
	readonly createdAt?: string;
}

/**
 * 一键切场（原子台账事务）：在同一 `uow.run` 中写入本场结束锚点（`end-scene`），
 * 如提供新故事时间则同步写入 `time.current` 玩家台账 diff 与 `jump-time` 记录。
 */
export function cutSceneFacts(input: CutSceneFactsInput): {
	readonly endControl: SceneControl;
	readonly jumpControl: SceneControl | null;
	readonly timeDiff: StateDiff | null;
} {
	requireSceneControlFloor(input.store, input.storyId, input.nodeId);
	const endPayload = assertSceneControlPayload(
		"end-scene",
		{ note: input.note ?? null },
		"结束这一场的载荷",
	);
	const trimmedTime = typeof input.time === "string" ? input.time.trim() : "";
	let jumpPayload: JumpTimePayload | null = null;
	if (trimmedTime.length > 0) {
		validateLedgerDiff({
			path: ["time", "current"],
			op: "set",
			value: trimmedTime,
			source: "player",
		});
		jumpPayload = assertSceneControlPayload(
			"jump-time",
			{ time: trimmedTime },
			"跳到某个时间的载荷",
		) as JumpTimePayload;
	}
	return input.store.uow.run(({ ledgerDiffs, scenes }) => {
		const endControl = scenes.saveSceneControl({
			nodeId: input.nodeId,
			storyId: input.storyId,
			kind: "end-scene",
			payload: endPayload,
			...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
		});
		if (jumpPayload === null) {
			return { endControl, jumpControl: null, timeDiff: null };
		}
		const [timeDiff] = ledgerDiffs.appendStateDiffs([
			{
				storyId: input.storyId,
				nodeId: input.nodeId,
				path: ["time", "current"],
				op: "set",
				value: trimmedTime,
				source: "player",
				reason: "玩家切场并推进时间",
			},
		]);
		if (timeDiff === undefined) {
			throw new Error("故事时间锚点写入失败");
		}
		const jumpControl = scenes.saveSceneControl({
			nodeId: input.nodeId,
			storyId: input.storyId,
			kind: "jump-time",
			payload: jumpPayload,
			...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
		});
		return { endControl, jumpControl, timeDiff };
	});
}

export interface SetScenePaceInput {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string;
	readonly pace: ScenePace;
	readonly createdAt?: string;
}

/**
 * 调整节奏：把三档换成导演配置里的 `pace`，并记一条场面控制。
 * 节奏状态机与线引擎都读这个值，下一轮开始生效。
 */
export async function setScenePace(input: SetScenePaceInput): Promise<{
	readonly control: SceneControl;
	readonly settings: StorySettings;
}> {
	requireSceneControlFloor(input.store, input.storyId, input.nodeId);
	const pace = assertScenePace(input.pace);
	const payload = assertSceneControlPayload("pace", { pace }, "调整节奏的载荷");
	return input.store.uow.run(({ stories, scenes }) => {
		const current = stories.getStorySettings(input.storyId);
		const settings = stories.updateStorySettings(input.storyId, {
			directorConfig: {
				...current.directorConfig,
				pace: SCENE_PACE_VALUES[pace],
			},
		});
		const control = scenes.saveSceneControl({
			nodeId: input.nodeId,
			storyId: input.storyId,
			kind: "pace",
			payload,
			...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
		});
		return { control, settings };
	});
}
