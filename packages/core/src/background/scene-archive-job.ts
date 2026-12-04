import type { DomainBackgroundJobHandler } from "../domain/background.js";
import { type LlmMessage, NO_CONTINUATION } from "../domain/llm.js";
import {
	DEFAULT_MAX_SCENE_FLOORS,
	SCENE_ARCHIVE_JOB_KIND,
	assertMaxSceneFloors,
} from "../domain/scene-records.js";
import { readLedger } from "../ledger/read.js";
import {
	type PendingScene,
	findSceneNeedingArchive,
	parseSceneArchiveResponse,
} from "../ledger/scene-archive.js";
import { applyNotebookPatches } from "../memory/notebook.js";
import type { StoryStore } from "../store/story-store.js";

export { SCENE_ARCHIVE_JOB_KIND } from "../domain/scene-records.js";

/** 归档提示词里带上的之前场次数量上限；informed 只能引用这些 id。 */
const PRIOR_SCENE_LIMIT = 6;

export interface SceneArchiveHandlerOptions {
	/** 一场的楼层数上限；默认 12。 */
	readonly maxSceneFloors?: number;
	/** 覆盖客户端默认模型；不设置时使用客户端的默认模型（settler 角色）。 */
	readonly model?: string;
}

/**
 * 是否还有没归档（或划分已经变化）的已结束场次；当前路径上没有结束时返回
 * false。供故事级后台任务的 needsRun 使用。
 */
export function createSceneArchiveNeedsRun(
	options: SceneArchiveHandlerOptions = {},
): (store: StoryStore, storyId: string) => boolean {
	const maxSceneFloors = assertMaxSceneFloors(
		options.maxSceneFloors ?? DEFAULT_MAX_SCENE_FLOORS,
		"场次归档的楼层数上限",
	);
	return (store, storyId) =>
		findSceneNeedingArchive(store, storyId, maxSceneFloors) !== null;
}

function buildSystemPrompt(): string {
	const shape =
		'{"summary":"…","notebook":[{"who":"凛","now":"凛还在等那封信的下落。","past":"在教室试探玩家，没拿回信","base":null}],"present":["凛"],"profiles":[{"who":"凛","want":"拿回那封信","hide":null,"speech":"「把书还我。」","unresolved":"信还在老师手里"}],"informed":[{"who":"老师","factId":"a2","via":"told"}],"stateChanges":[{"path":["scene","current","place"],"change":"从教室换到走廊"}],"cluesOpened":["旧信"],"cluesClosed":[]}';
	return [
		"你是故事的档案员。一场戏结束时，你把这一场归档成一条记录。只输出一个 JSON 对象，不要解释、前后缀或代码块标记。",
		shape,
		"- summary：这一场发生了什么、结果如何，写给几章之后的自己看；不要照抄原文，不要写未来会发生的事。",
		"- present：这一场里真正在场的人物名称，用卡里的写法。",
		"- profiles：这一场里档案有变化的人物。who 必须出现在 present 里；want 是他想要什么，hide 是他瞒着什么，speech 是他在这一场里说过的一句话（逐字取原文），unresolved 是尚未了结的事；没有变化的字段写 null，每个字段不超过 500 字。没有档案变化就给空数组。",
		"- informed：这一场里有人被明确告知以前某一场发生的事。who 必须在这一场的 present 里；factId 只能写「之前的场次」列表里的场次 id；via 取 told（当面被告知）或 relayed（听人转述）。没有就给空数组。",
		"- stateChanges：这一场真正改变的硬状态，每条写台账路径与变化内容；没有变化就给空数组。",
		"- cluesOpened：这一场里新开或继续推进的线索 id，只能写台账 clue 命名空间里已经存在的 id。",
		"- cluesClosed：这一场里已经收束的线索 id，必须是台账里状态为 fulfilled 的线索。",
		"- notebook：在场人物的记事页补丁。now 用 2–3 句写他此刻的处境与打算（会替换旧的「现在」）；past 用一句话写他在这一场的经历；base 只在发生不可逆的转折（身份、生死、立场彻底改变）时写一句，否则 null。who 必须在 present 里。",
	].join("\n");
}

function buildUserContent(
	store: StoryStore,
	scene: PendingScene,
	floors: readonly {
		readonly id: string;
		readonly role: string;
		readonly raw: string;
	}[],
): string {
	const boundary =
		scene.segment.boundary === "player-ends"
			? "玩家直接结束了这一场"
			: scene.segment.boundary === "scene-ends"
				? "场记判定这一场结束"
				: `达到 ${scene.segment.floorIds.length} 楼上限，强制结束这一场`;
	const lines: string[] = [
		`这一场从楼层 ${scene.segment.startNodeId} 到 ${scene.segment.endNodeId}，共 ${scene.segment.floorIds.length} 个助手楼层（${boundary}）。`,
		"",
		"这一场的原文：",
	];
	for (const node of floors) {
		lines.push(`<楼层 id="${node.id}" 角色="${node.role}">`);
		lines.push(node.raw);
		lines.push("</楼层>");
	}
	const diffs = floors.flatMap((node) => store.getStateDiffs(node.id));
	lines.push("", "这一场写下的台账变更：");
	if (diffs.length === 0) {
		lines.push("没有。");
	} else {
		for (const diff of diffs) {
			const value = diff.op === "set" ? ` = ${JSON.stringify(diff.value)}` : "";
			lines.push(`- ${diff.path.join(".")} ${diff.op}${value}`);
		}
	}
	const clues = readLedger(store, scene.segment.endNodeId, ["clue"]);
	lines.push("", "这一场结束时的线索：");
	lines.push(JSON.stringify(clues ?? {}));
	const priorScenes = store
		.listSceneArchivesAlongPath(scene.segment.endNodeId)
		.filter((archive) => archive.endNodeId !== scene.segment.endNodeId)
		.slice(-PRIOR_SCENE_LIMIT);
	lines.push("", "之前的场次（informed 的 factId 只能从这里取）：");
	if (priorScenes.length === 0) {
		lines.push("没有。");
	} else {
		for (const archive of priorScenes) {
			lines.push(
				`- ${archive.endNodeId}（起于 ${archive.startNodeId}，在场者：${archive.present.join("、")}）：${archive.summary}`,
			);
		}
	}
	return lines.join("\n");
}

/**
 * 场次归档的后台任务：取当前路径上最早一个已结束、还没有归档（或场次划分
 * 已经变化）的场次，一次调用写一条归档；同一场次重跑覆盖同一行。
 */
export function createSceneArchiveHandler(
	options: SceneArchiveHandlerOptions = {},
): DomainBackgroundJobHandler<StoryStore> {
	const maxSceneFloors = assertMaxSceneFloors(
		options.maxSceneFloors ?? DEFAULT_MAX_SCENE_FLOORS,
		"场次归档的楼层数上限",
	);
	return async ({ store, client, job, signal }) => {
		const pending = findSceneNeedingArchive(store, job.storyId, maxSceneFloors);
		if (pending === null) return;
		const scene = pending.segment;
		const path = store.getPathToNode(scene.endNodeId);
		const startIndex = path.findIndex((node) => node.id === scene.startNodeId);
		if (startIndex === -1) {
			throw new Error(
				`场次归档的起始楼层 ${scene.startNodeId} 不在楼层 ${scene.endNodeId} 的路径上`,
			);
		}
		const floors = path.slice(startIndex);
		const messages: LlmMessage[] = [
			{ role: "system", content: buildSystemPrompt() },
			{
				role: "user",
				content: buildUserContent(store, pending, floors),
			},
		];
		const result = await client.complete(
			{
				messages,
				model: options.model,
				temperature: 0,
				signal,
			},
			NO_CONTINUATION,
		);
		const parsed = parseSceneArchiveResponse(
			result.text,
			readLedger(store, scene.endNodeId, ["clue"]),
		);
		store.saveSceneArchive({
			endNodeId: scene.endNodeId,
			storyId: job.storyId,
			startNodeId: scene.startNodeId,
			floorCount: scene.floorIds.length,
			boundary: scene.boundary,
			summary: parsed.summary,
			present: parsed.present,
			profiles: parsed.profiles,
			informed: parsed.informed,
			stateChanges: parsed.stateChanges,
			cluesOpened: parsed.cluesOpened,
			cluesClosed: parsed.cluesClosed,
		});
		// 同一次调用顺带的记事页补丁：刷新现在、追加经历，锁定的节跳过。
		applyNotebookPatches(
			store,
			job.storyId,
			{ endNodeId: scene.endNodeId, startNodeId: scene.startNodeId },
			parsed.notebook,
		);
	};
}
