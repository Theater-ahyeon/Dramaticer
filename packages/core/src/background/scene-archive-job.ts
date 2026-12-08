import type { DomainBackgroundJobHandler } from "../domain/background.js";
import {
	type LlmMessage,
	NO_CONTINUATION,
	buildPromptCacheKey,
} from "../domain/llm.js";
import {
	DEFAULT_MAX_SCENE_FLOORS,
	SCENE_ARCHIVE_JOB_KIND,
	assertMaxSceneFloors,
} from "../domain/scene-records.js";
import { guardBackgroundWrite, readEffectiveEdits } from "../edits/index.js";
import { readLedger } from "../ledger/read.js";
import {
	type PendingScene,
	type SceneActorMotivation,
	type SceneEmotionArcUpdate,
	type SceneEntityStateUpdate,
	type SceneOpenThreadUpdate,
	findSceneNeedingArchive,
	parseSceneArchiveResponse,
} from "../ledger/scene-archive.js";
import { validateLedgerDiff } from "../ledger/schema.js";
import {
	applyNotebookPatches,
	markEntityBaseProfileDirty,
	readNotebookPages,
	rebuildEntitySummaryCache,
} from "../memory/notebook.js";
import {
	formatAuditorSkillsPrompt,
	readAuditorBannedWords,
	readAuditorSkills,
} from "../settings/skills.js";
import type { StoryStore } from "../store/story-store.js";

export { SCENE_ARCHIVE_JOB_KIND } from "../domain/scene-records.js";

export const SCENE_MOTIVATIONS_KV_PREFIX = "memory.scene_motivations:";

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
		'{"summary":"…","notebook":[{"who":"凛","now":"凛还在等那封信的下落。","past":"在教室试探玩家，没拿回信","base":null}],"present":["凛"],"profiles":[{"who":"凛","want":"拿回那封信","hide":null,"speech":"「把书还我。」","unresolved":"信还在老师手里"}],"informed":[{"who":"老师","factId":"a2","via":"told"}],"stateChanges":[{"path":["scene","current","place"],"change":"从教室换到走廊"}],"cluesOpened":["旧信"],"cluesClosed":[],"emotionArcs":[{"from":"凛","to":"主角","affectionInner":"亲近","affectionOuter":"冷淡","inertia":0.7,"turningPoint":"坦白借信原因","reason":"嘴硬心软"}],"motivations":[{"who":"凛","surfaceAttitude":"防备试探","trueDesire":"拿回旧信","hiding":"其实知道对方不是恶意"}],"openThreads":[{"title":"旧信下落","status":"advancing","entityNames":["凛"]}],"entityStates":[{"who":"凛","selfReality":"表面镇定实则焦急","publicReputation":"冷静克制","baseProfileDirty":false}]}';
	return [
		"你是故事的档案员（模式：scene_review，Track B-Deep 场末深线复盘）。一场戏结束时，你把这一场归档成一条结构化复盘记录。只输出一个 JSON 对象，不要解释、前后缀或代码块标记。",
		shape,
		"- summary：这一场发生了什么、结果如何，写给几章之后的自己看；不要照抄原文，不要写未来会发生的事。",
		"- present：这一场里真正在场的人物名称，用卡里的写法。",
		"- profiles：这一场里档案有变化的人物。who 必须出现在 present 里；want 是他想要什么，hide 是他瞒着什么，speech 是他在这一场里说过的一句话（逐字取原文），unresolved 是尚未了结的事；没有变化的字段写 null，每个字段不超过 500 字。没有档案变化就给空数组。",
		"- informed：这一场里有人被明确告知以前某一场发生的事。who 必须在这一场的 present 里；factId 只能写「之前的场次」列表里的场次 id；via 取 told（当面被告知）或 relayed（听人转述）。没有就给空数组。",
		"- stateChanges：这一场真正改变的硬状态（需尊重玩家已锁定事实，不推翻玩家改写的硬状态），每条写台账路径与变化内容；没有变化就给空数组。",
		"- cluesOpened：这一场里新开或继续推进的线索 id，只能写台账 clue 命名空间里已经存在的 id。",
		"- cluesClosed：这一场里已经收束的线索 id，必须是台账里状态为 fulfilled 的线索。",
		"- notebook：在场人物的记事页补丁。now 用 2–3 句写他此刻的处境与打算（会替换旧的「现在」）；past 用一句话写他在这一场的经历；base 只在发生不可逆的转折（身份、生死、立场彻底改变）时写一句，否则 null。who 必须在 present 里。",
		"- emotionArcs（可选）：这一场沉淀下来的双轴关系情绪弧更新（from -> to），含 affectionInner（敌对/冷淡/平常/亲近/倾心）、affectionOuter、inertia（0–1）、turningPoint 与一句话 reason。",
		"- motivations（可选）：这一场在场人物的三维动机（who、surfaceAttitude 表面态度、trueDesire 真实诉求、hiding 正在隐瞒什么）。",
		"- openThreads（可选）：需要登记或推进的剧情未解线（id 可选，更新已有未解线时优先复用既有的 id 或原标题；title、status 取 open/advancing/resolved/abandoned、entityNames、locationName）。",
		"- entityStates（可选）：角色双视角实况更新（selfReality 自身实况、publicReputation 外界口碑、baseProfileDirty 是否触发核心底色重整）。",
	].join("\n");
}

function buildUserContent(
	store: StoryStore,
	storyId: string,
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
	const activeThreads = store
		.listOpenThreads(storyId)
		.filter(
			(thread) => thread.status === "open" || thread.status === "advancing",
		);
	lines.push(
		"",
		"当前未收束的开放伏笔（openThreads 更新已有伏笔时优先复用 id 或原 title）：",
	);
	if (activeThreads.length === 0) {
		lines.push("没有。");
	} else {
		for (const thread of activeThreads) {
			lines.push(
				`- id=${thread.id} | status=${thread.status} | title=${thread.title}`,
			);
		}
	}
	const auditorGuidance = formatAuditorSkillsPrompt(
		readAuditorSkills(store, storyId),
		readAuditorBannedWords(store, storyId),
	);
	if (auditorGuidance !== null) {
		lines.push("", auditorGuidance);
	}
	return lines.join("\n");
}

function applyDeepSceneReviewOutputs(
	store: StoryStore,
	storyId: string,
	endNodeId: string,
	parsed: {
		readonly emotionArcs: readonly SceneEmotionArcUpdate[];
		readonly motivations: readonly SceneActorMotivation[];
		readonly openThreads: readonly SceneOpenThreadUpdate[];
		readonly entityStates: readonly SceneEntityStateUpdate[];
	},
): void {
	// 1. 情绪弧（仅在场末深线写入，受 player_edits 锁定保护）
	const diffsToWrite: {
		readonly storyId: string;
		readonly nodeId: string;
		readonly path: readonly string[];
		readonly op: "set";
		readonly value: unknown;
		readonly reason: string | null;
		readonly source: "settler";
	}[] = [];
	for (const arc of parsed.emotionArcs) {
		const fields: readonly (readonly [string, unknown])[] = [
			["affectionInner", arc.affectionInner],
			["affectionOuter", arc.affectionOuter],
			["inertia", arc.inertia],
			["turningPoint", arc.turningPoint],
		];
		for (const [field, value] of fields) {
			if (value === undefined) continue;
			const path = ["relation", arc.from, arc.to, field];
			try {
				validateLedgerDiff({ path, op: "set", value, source: "settler" });
			} catch {
				continue;
			}
			const allowed = guardBackgroundWrite(
				store,
				storyId,
				endNodeId,
				"state",
				JSON.stringify(path),
				value as never,
				"场末深线",
			);
			if (!allowed) continue;
			diffsToWrite.push({
				storyId,
				nodeId: endNodeId,
				path,
				op: "set",
				value,
				reason: arc.reason ?? "场末深线（scene_review）双轴情绪弧沉淀",
				source: "settler",
			});
		}
	}
	if (diffsToWrite.length > 0) {
		store.appendStateDiffs(diffsToWrite);
	}

	// 2. 局面卡三维角色动机（表面态度 / 真实诉求 / 正在隐瞒什么）
	if (parsed.motivations.length > 0) {
		store.setStoryValue(
			storyId,
			`${SCENE_MOTIVATIONS_KV_PREFIX}${endNodeId}`,
			parsed.motivations.map((item) => ({
				who: item.who,
				surfaceAttitude: item.surfaceAttitude,
				trueDesire: item.trueDesire,
				hiding: item.hiding,
			})),
		);
	}

	// 3. 实体双视角实况（自身实况 deepProfile / 外界口碑 publicProfile + base_profile_dirty）与未解线（Ticket 02 WorldCodexUowPort）
	if (parsed.entityStates.length > 0 || parsed.openThreads.length > 0) {
		const codex = store.ports.worldCodex;
		const normalizeThreadTitle = (title: string) =>
			title.trim().replace(/\s+/g, "").toLowerCase();
		store.uow.run(() => {
			const wikiEdits = readEffectiveEdits(store, storyId, endNodeId, "wiki");
			const notebookPages = new Map(
				readNotebookPages(store, storyId, endNodeId).map((page) => [
					page.entityId,
					page,
				]),
			);
			for (const state of parsed.entityStates) {
				const entity = store.findEntityByName(storyId, state.who);
				if (entity === null) continue;
				const existing = codex.getEntityProfile(entity.id);
				const editTarget = `entity:${entity.id}`;
				const leadEdit = wikiEdits.get(`${entity.id}|lead`);
				const wikiLeadLocked =
					leadEdit?.locked === true && leadEdit.disabled !== true;
				let hasWikiTopicLock = false;
				for (const [target, edit] of wikiEdits) {
					if (
						target.startsWith(`${entity.id}|`) &&
						edit.locked &&
						edit.disabled !== true
					) {
						hasWikiTopicLock = true;
						break;
					}
				}
				const nbLocked = new Set(notebookPages.get(entity.id)?.locked ?? []);
				const nbBaseLocked = nbLocked.has("base");
				const nbNowLocked = nbLocked.has("now");
				const nbPastLocked = nbLocked.has("past");

				const attemptedPublic =
					state.publicReputation !== undefined &&
					state.publicReputation !== null
						? state.publicReputation
						: (existing?.publicProfile ?? entity.description);
				const attemptedDeep =
					state.selfReality !== undefined && state.selfReality !== null
						? state.selfReality
						: (existing?.deepProfile ?? "");
				const entityEditAllowed = guardBackgroundWrite(
					store,
					storyId,
					endNodeId,
					"wiki",
					editTarget,
					{
						publicProfile: attemptedPublic,
						deepProfile: attemptedDeep,
					},
					"场末深线",
				);
				const publicLocked =
					wikiLeadLocked || nbBaseLocked || !entityEditAllowed;
				const deepLocked =
					wikiLeadLocked ||
					nbBaseLocked ||
					nbNowLocked ||
					nbPastLocked ||
					hasWikiTopicLock ||
					!entityEditAllowed;

				const nextPublic = publicLocked
					? (existing?.publicProfile ?? entity.description)
					: attemptedPublic;
				const nextDeep = deepLocked
					? (existing?.deepProfile ?? "")
					: attemptedDeep;

				if (
					entityEditAllowed &&
					((publicLocked &&
						state.publicReputation !== undefined &&
						state.publicReputation !== null) ||
						(deepLocked &&
							state.selfReality !== undefined &&
							state.selfReality !== null))
				) {
					store.savePlayerEdit({
						storyId,
						nodeId: endNodeId,
						kind: "wiki",
						target: `${entity.id}|lead`,
						value: {
							publicProfile: attemptedPublic,
							deepProfile: attemptedDeep,
						},
						locked: true,
						source: "rejected",
						note: "场末深线的写入被玩家百科/记事锁定挡下",
					});
				}

				if (!(publicLocked && deepLocked)) {
					codex.upsertEntityProfile({
						entityId: entity.id,
						storyId,
						roleInStory: existing?.roleInStory ?? "supporting",
						summary: existing?.summary ?? "",
						publicProfile: nextPublic,
						deepProfile: nextDeep,
						secrets: existing?.secrets ?? [],
						habits: existing?.habits ?? [],
					});
				}
				if (state.baseProfileDirty === true && !publicLocked) {
					markEntityBaseProfileDirty(store, storyId, entity.id, endNodeId);
				}
			}

			const existingThreads = codex.listOpenThreads(storyId);
			const threadsById = new Map(
				existingThreads.map((thread) => [thread.id, thread]),
			);
			const threadsByTitle = new Map(
				existingThreads.map((thread) => [
					normalizeThreadTitle(thread.title),
					thread,
				]),
			);
			for (const thread of parsed.openThreads) {
				const entityIds = (thread.entityNames ?? [])
					.map((name) => store.findEntityByName(storyId, name)?.id ?? null)
					.filter((id): id is string => id !== null);
				const locationEntityId =
					thread.locationName === undefined || thread.locationName === null
						? null
						: (store.findEntityByName(storyId, thread.locationName)?.id ??
							null);
				const matched =
					(thread.id !== undefined ? threadsById.get(thread.id) : undefined) ??
					threadsByTitle.get(normalizeThreadTitle(thread.title));
				const nextStatus = thread.status ?? matched?.status ?? "open";
				const upserted = codex.upsertOpenThread({
					...(matched !== undefined
						? { id: matched.id }
						: thread.id === undefined
							? {}
							: { id: thread.id }),
					storyId,
					title: thread.title,
					status: nextStatus,
					entityIds:
						entityIds.length > 0 ? entityIds : (matched?.entityIds ?? []),
					locationEntityId:
						locationEntityId ?? matched?.locationEntityId ?? null,
					sourceNodeId: matched?.sourceNodeId ?? endNodeId,
					resolvedNodeId:
						nextStatus === "resolved" || nextStatus === "abandoned"
							? (matched?.resolvedNodeId ?? endNodeId)
							: null,
				});
				threadsById.set(upserted.id, upserted);
				threadsByTitle.set(normalizeThreadTitle(upserted.title), upserted);
			}
		});
	}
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
	return async ({ store, client, job, isStale, signal }) => {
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
		const rawFloors = path.slice(startIndex);
		const metaById = store.listNodeMetadataForNodes(
			rawFloors.map((node) => node.id),
		);
		const floors = rawFloors.filter(
			(node) => metaById.get(node.id)?.turnKind !== "director_cue",
		);
		if (floors.length === 0) return;
		const messages: LlmMessage[] = [
			{ role: "system", content: buildSystemPrompt() },
			{
				role: "user",
				content: buildUserContent(store, job.storyId, pending, floors),
			},
		];
		const result = await client.complete(
			{
				messages,
				model: options.model,
				temperature: 0,
				cacheBreakpoints: {
					bp1MessageIndex: 0,
					bp2MessageIndex: null,
					bp3MessageIndex: null,
				},
				promptCacheKey: buildPromptCacheKey(job.storyId, "planner"),
				signal,
			},
			NO_CONTINUATION,
		);
		const parsed = parseSceneArchiveResponse(
			result.text,
			readLedger(store, scene.endNodeId, ["clue"]),
		);
		if (isStale?.() === true) return;
		store.uow.run(() => {
			if (isStale?.() === true) return;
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
			applyDeepSceneReviewOutputs(store, job.storyId, scene.endNodeId, parsed);
			rebuildEntitySummaryCache(store, job.storyId, scene.endNodeId);
		});
	};
}
