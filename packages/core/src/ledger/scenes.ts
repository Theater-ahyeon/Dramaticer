import {
	DEFAULT_MAX_SCENE_FLOORS,
	SCENE_BOUNDARIES,
	SCENE_BOUNDARY_LABELS,
	type SceneBoundary,
	type SceneSegment,
	assertMaxSceneFloors,
	deriveSceneSegments,
	isSceneBoundary,
} from "../domain/scene-records.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";

export {
	assertMaxSceneFloors,
	DEFAULT_MAX_SCENE_FLOORS,
	deriveSceneSegments,
	isSceneBoundary,
	SCENE_BOUNDARIES,
	SCENE_BOUNDARY_LABELS,
	type SceneBoundary,
	type SceneSegment,
};

export type ScenePathSource = Pick<
	StoryStore,
	"getNode" | "getPathToNode" | "getSceneLog" | "listSceneControlKindsOnPath"
> &
	Partial<Pick<StoryStore, "listSceneEndNodeIdsOnPath">>;

/**
 * 读出节点所在路径的场次划分；场记没有记录过的楼层按未结束处理。
 * 玩家结束这一场的记录与场记判定同等对待，两者同时出现时按场记判定。
 */
export function readSceneSegments(
	store: ScenePathSource,
	nodeId: string,
	maxSceneFloors = DEFAULT_MAX_SCENE_FLOORS,
): readonly SceneSegment[] {
	if (!store.getNode(nodeId)) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const path = store.getPathToNode(nodeId);
	const playerEnds = store.listSceneControlKindsOnPath(nodeId, "end-scene");
	const sceneEnds =
		typeof store.listSceneEndNodeIdsOnPath === "function"
			? store.listSceneEndNodeIdsOnPath(nodeId)
			: null;
	return deriveSceneSegments(
		path,
		sceneEnds === null
			? (id) => store.getSceneLog(id)?.sceneEnds === true
			: (id) => sceneEnds.has(id),
		maxSceneFloors,
		(id) => playerEnds.has(id),
	);
}
