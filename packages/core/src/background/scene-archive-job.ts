import { z } from "zod";
import type { DomainBackgroundJobHandler } from "../domain/background.js";
import { type LlmMessage, buildPromptCacheKey } from "../domain/llm.js";
import {
	DEFAULT_MAX_SCENE_FLOORS,
	SCENE_ARCHIVE_JOB_KIND,
	assertMaxSceneFloors,
} from "../domain/scene-records.js";
import { guardBackgroundWrite, readEffectiveEdits } from "../edits/index.js";
import { isJsonObject } from "../json.js";
import {
	type GuardedLedgerProposal,
	commitGuardedLedgerWrites,
} from "../ledger/gateway.js";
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
import { AFFECTION_LEVELS } from "../ledger/schema.js";
import {
	applyNotebookPatches,
	markEntityBaseProfileDirty,
	readNotebookPages,
} from "../memory/notebook.js";
import {
	formatAuditorSkillsPrompt,
	readAuditorBannedWords,
	readAuditorSkills,
} from "../settings/skills.js";
import type { StoryStore } from "../store/story-store.js";
import {
	MAX_ACTIVE_ENTITY_ENUM,
	collectActiveEntityEnum,
	completeWithStructuredFallback,
	zodToStrictJsonSchema,
} from "./scene-log-job.js";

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

export function buildSceneArchiveZodSchema(
	options: {
		readonly activeEntities?: readonly string[];
		readonly includeInformed?: boolean;
		readonly includeClues?: boolean;
	} = {},
) {
	const active = (options.activeEntities ?? [])
		.map((n) => n.trim())
		.filter((n) => n.length > 0)
		.slice(0, MAX_ACTIVE_ENTITY_ENUM);
	const actorSchema =
		active.length > 0
			? z.enum(active as [string, ...string[]])
			: z.string().min(1);
	const shape: Record<string, z.ZodType> = {
		summary: z.string().min(1),
		present: z.array(actorSchema),
		newEntity: z.array(z.string().min(1)).optional(),
		stateChanges: z.array(
			z.object({
				path: z.array(z.string().min(1)).min(2),
				change: z.string().min(1),
			}),
		),
		notebook: z
			.array(
				z.object({
					who: z.string().min(1),
					now: z.string().nullable(),
					past: z.string().nullable(),
					base: z.string().nullable(),
				}),
			)
			.optional(),
		profiles: z
			.array(
				z.object({
					who: z.string().min(1),
					want: z.string().nullable().optional(),
					hide: z.string().nullable().optional(),
					speech: z.string().nullable().optional(),
					unresolved: z.string().nullable().optional(),
				}),
			)
			.optional(),
		emotionArcs: z
			.array(
				z.object({
					from: z.string().min(1),
					to: z.string().min(1),
					affectionInner: z.enum(AFFECTION_LEVELS).optional(),
					affectionOuter: z.enum(AFFECTION_LEVELS).optional(),
					inertia: z.number().min(0).max(1).optional(),
					turningPoint: z.string().optional(),
					reason: z.string().optional(),
				}),
			)
			.optional(),
		motivations: z
			.array(
				z.object({
					who: z.string().min(1),
					surfaceAttitude: z.string(),
					trueDesire: z.string(),
					hiding: z.string(),
				}),
			)
			.optional(),
		openThreads: z
			.array(
				z.object({
					id: z.string().optional(),
					title: z.string().min(1),
					status: z
						.enum(["open", "advancing", "resolved", "abandoned"])
						.optional(),
					entityNames: z.array(z.string()).optional(),
					locationName: z.string().nullable().optional(),
				}),
			)
			.optional(),
		entityStates: z
			.array(
				z.object({
					who: z.string().min(1),
					selfReality: z.string().nullable().optional(),
					publicReputation: z.string().nullable().optional(),
					baseProfileDirty: z.boolean().optional(),
				}),
			)
			.optional(),
	};
	if (options.includeInformed !== false) {
		shape.informed = z
			.array(
				z.object({
					who: z.string().min(1),
					factId: z.string().min(1),
					via: z.enum(["told", "relayed"]),
				}),
			)
			.optional();
	}
	if (options.includeClues !== false) {
		shape.cluesOpened = z.array(z.string().min(1)).optional();
		shape.cluesClosed = z.array(z.string().min(1)).optional();
	}
	return z.object(shape);
}

export function normalizeStructuredSceneArchiveJson(rawText: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		return rawText;
	}
	if (!isJsonObject(parsed)) return rawText;
	const copy: Record<string, unknown> = { ...parsed };
	const extraNames: string[] = [];
	for (const key of ["newEntity", "newEntities"] as const) {
		const rawVal = copy[key];
		if (typeof rawVal === "string" && rawVal.trim().length > 0) {
			extraNames.push(rawVal.trim());
		} else if (Array.isArray(rawVal)) {
			for (const item of rawVal) {
				if (typeof item === "string" && item.trim().length > 0) {
					extraNames.push(item.trim());
				}
			}
		}
		delete copy[key];
	}
	if (extraNames.length > 0 && Array.isArray(copy.present)) {
		copy.present = [...new Set([...copy.present, ...extraNames])];
	}
	if (copy.stateChanges === undefined || copy.stateChanges === null) {
		copy.stateChanges = [];
	}
	if (copy.cluesOpened === undefined || copy.cluesOpened === null) {
		copy.cluesOpened = [];
	}
	if (copy.cluesClosed === undefined || copy.cluesClosed === null) {
		copy.cluesClosed = [];
	}
	return JSON.stringify(copy);
}

function buildSystemPrompt(options: {
	readonly includeInformed: boolean;
	readonly includeClues: boolean;
}): string {
	const coreShape =
		'{"summary":"…","present":["凛"],"stateChanges":[{"path":["scene","current","place"],"change":"从教室换到走廊"}],"notebook":[{"who":"凛","now":"凛还在等那封信的下落。","past":"在教室试探玩家","base":null}]}';
	const lines = [
		"你是故事的档案员（模式：scene_review，场末精简归档）。只输出一个 JSON 对象，不要解释、前后缀或代码块标记。核心必填字段精简为 summary、present、stateChanges；其余仅在发生实质变化时按需填写，无变化直接省略。",
		coreShape,
		"- summary：这一场发生了什么与结果，写给几章后的自己看，不照抄原文、不剧透未来。",
		"- present：真正在场的人物名称；不在活跃名录中的新人物可放进 newEntity。",
		"- stateChanges：本场真正改变的硬状态（尊重玩家锁定事实），无变化给 []。",
		"- notebook（可选）：在场人物记事页补丁（now 2–3 句、past 1 句、不可逆转折才写 base 否则 null）。",
		"- 可选深线扩展（仅在本场明确发生时填写，否则省略）：profiles（人物档案变化）、emotionArcs（双轴关系情绪弧 from/to/affectionInner/affectionOuter/inertia/turningPoint/reason）、motivations（三维动机 surfaceAttitude/trueDesire/hiding）、openThreads（剧情伏笔）、entityStates（双视角实况 selfReality/publicReputation/baseProfileDirty）。",
	];
	if (options.includeInformed) {
		lines.push(
			"- informed（可选）：在场者被告知先前场次事件，factId 只能取「之前的场次」列表 id，via 取 told 或 relayed。",
		);
	}
	if (options.includeClues) {
		lines.push(
			"- cluesOpened / cluesClosed（可选）：仅填写台账 clue 中已存在的 id（cluesClosed 须为 fulfilled 状态）。",
		);
	}
	return lines.join("\n");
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
	// 1. 情绪弧（仅在场末深线写入，统一经 commitGuardedLedgerWrites 受守网关强制执行叶/祖先玩家锁与一致性守卫，零直调 appendStateDiffs）
	const emotionProposals: GuardedLedgerProposal[] = [];
	for (const arc of parsed.emotionArcs) {
		const fields: readonly (readonly [string, unknown])[] = [
			["affectionInner", arc.affectionInner],
			["affectionOuter", arc.affectionOuter],
			["inertia", arc.inertia],
			["turningPoint", arc.turningPoint],
		];
		for (const [field, value] of fields) {
			if (value === undefined) continue;
			emotionProposals.push({
				nodeId: endNodeId,
				path: ["relation", arc.from, arc.to, field],
				op: "set",
				value,
				reason: arc.reason ?? "场末深线（scene_review）双轴情绪弧沉淀",
				priority: "background_settler",
				source: "settler",
				writer: "scene_archive",
			});
		}
	}
	if (emotionProposals.length > 0) {
		commitGuardedLedgerWrites(store, {
			storyId,
			nodeId: endNodeId,
			priority: "background_settler",
			source: "settler",
			writer: "scene_archive",
			proposals: emotionProposals,
		});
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
				const existingPage = notebookPages.get(entity.id);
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
				const nbLocked = new Set(existingPage?.locked ?? []);
				const nbBaseLocked = nbLocked.has("base");
				const nbNowLocked = nbLocked.has("now");
				const nbPastLocked = nbLocked.has("past");

				const hasRep =
					state.publicReputation !== undefined &&
					state.publicReputation !== null &&
					state.publicReputation.trim().length > 0;
				const hasReality =
					state.selfReality !== undefined &&
					state.selfReality !== null &&
					state.selfReality.trim().length > 0;

				const publicLocked = wikiLeadLocked || nbBaseLocked;
				const deepLocked =
					wikiLeadLocked ||
					nbBaseLocked ||
					nbNowLocked ||
					nbPastLocked ||
					hasWikiTopicLock;

				const dynamicParts: string[] = [];
				if (hasRep && !publicLocked) {
					dynamicParts.push(`口碑：${state.publicReputation?.trim()}`);
				}
				if (hasReality && !deepLocked) {
					dynamicParts.push(`实况：${state.selfReality?.trim()}`);
				}
				const nextNow =
					dynamicParts.length > 0
						? dynamicParts.join("；")
						: (existingPage?.now ?? "");

				const notebookAllowed =
					dynamicParts.length > 0 &&
					!nbNowLocked &&
					guardBackgroundWrite(
						store,
						storyId,
						endNodeId,
						"wiki",
						`entity:${entity.id}`,
						nextNow,
						"场末深线",
					);

				if ((publicLocked && hasRep) || (deepLocked && hasReality)) {
					store.savePlayerEdit({
						storyId,
						nodeId: endNodeId,
						kind: "wiki",
						target: `${entity.id}|lead`,
						value: {
							publicProfile:
								state.publicReputation ??
								existing?.publicProfile ??
								entity.description,
							deepProfile: state.selfReality ?? existing?.deepProfile ?? "",
						},
						locked: true,
						source: "rejected",
						note: "场末深线的写入被玩家百科/记事锁定挡下",
					});
				}

				if (notebookAllowed && nextNow !== (existingPage?.now ?? "")) {
					store.appendNotebookVersion({
						storyId,
						entityId: entity.id,
						nodeId: endNodeId,
						base: existingPage?.base ?? entity.description,
						now: nextNow,
						past: existingPage?.past ?? [],
						locked: existingPage?.locked ?? [],
						source: "compile",
						note: "场末深线",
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
		const clueSnapshot = readLedger(store, scene.endNodeId, ["clue"]);
		const hasClues =
			isJsonObject(clueSnapshot) && Object.keys(clueSnapshot).length > 0;
		const hasPriorScenes = store
			.listSceneArchivesAlongPath(scene.endNodeId)
			.some((archive) => archive.endNodeId !== scene.endNodeId);
		const messages: LlmMessage[] = [
			{
				role: "system",
				content: buildSystemPrompt({
					includeInformed: hasPriorScenes,
					includeClues: hasClues,
				}),
			},
			{
				role: "user",
				content: buildUserContent(store, job.storyId, pending, floors),
			},
		];
		const activeEntities = collectActiveEntityEnum(store, job.storyId);
		const archiveSchema = zodToStrictJsonSchema(
			buildSceneArchiveZodSchema({
				activeEntities,
				includeInformed: hasPriorScenes,
				includeClues: hasClues,
			}),
		);
		const completed = await completeWithStructuredFallback(client, {
			baseRequest: {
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
			schemaName: "scene_archive",
			toolName: "submit_scene_archive",
			toolDescription: "提交场末精简归档与按需深线复盘记录",
			schema: archiveSchema,
			signal,
		});
		const parsed = parseSceneArchiveResponse(
			normalizeStructuredSceneArchiveJson(completed.text),
			clueSnapshot,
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
		});
	};
}
