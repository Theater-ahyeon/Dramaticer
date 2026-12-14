import {
	SCENE_MOTIVATIONS_KV_PREFIX,
	type StoryStore,
	isJsonObject,
	normalizeEntityName,
	readStoryPluginScopeState,
} from "@dramaticer/core";
import type {
	BackgroundAssetRecord,
	StageCharacterLayerView,
	StageModeStateView,
} from "@dramaticer/protocol";
import {
	buildStoryExpressionIndex,
	collectLiveVisualContext,
	findLiveCharacterState,
	resolveEffectiveLockedFields,
	resolveStageCharacterPortraitUrl,
} from "@dramaticer/visual-stage";
import { normalizeSceneKey } from "./repo-backgrounds.js";
import { STAGE_BACKGROUND_JOB_KIND } from "./stage-background-job.js";
import { VISUAL_STAGE_PLUGIN_ID } from "./types.js";
import { visualStageStore } from "./visual-stage-store.js";

function readSurfaceAttitudeMap(
	store: StoryStore,
	storyId: string,
	endNodeId: string | null,
): Map<string, string> {
	const map = new Map<string, string>();
	if (endNodeId === null) return map;
	const raw = store.getStoryValue(
		storyId,
		`${SCENE_MOTIVATIONS_KV_PREFIX}${endNodeId}`,
	);
	if (!Array.isArray(raw)) return map;
	for (const item of raw) {
		if (!isJsonObject(item)) continue;
		const who = typeof item.who === "string" ? item.who.trim() : "";
		const surfaceAttitude =
			typeof item.surfaceAttitude === "string"
				? item.surfaceAttitude.trim()
				: "";
		if (who.length === 0 || surfaceAttitude.length === 0) continue;
		map.set(normalizeEntityName(who), surfaceAttitude);
	}
	return map;
}

function selectActiveBackground(
	assets: readonly BackgroundAssetRecord[],
	sceneKey: string,
	location: string | null,
): BackgroundAssetRecord | null {
	if (assets.length === 0) return null;
	const exact = assets.find((item) => item.sceneKey === sceneKey);
	if (exact !== undefined) return exact;

	if (location !== null && location.trim().length > 0) {
		const normLoc = normalizeSceneKey(location, null, null);
		const sameLocation = assets.find(
			(item) => normalizeSceneKey(item.location, null, null) === normLoc,
		);
		if (sameLocation !== undefined) return sameLocation;
	}

	const fallbackDefault = assets.find((item) => item.sceneKey === "default");
	if (fallbackDefault !== undefined) return fallbackDefault;
	return assets[0] ?? null;
}

/**
 * 零主模型开销舞台模式投影构建器：
 * 仅读取 `collectLiveVisualContext`（`state_snapshots` + `entity_profiles` 公开字段）、
 * `scene_logs`、`scene_archives`、`story_kv["memory.scene_motivations:*"]` 与 `background_assets`。
 * 严禁调用任何 LLM 或读取 `deepProfile` / `secrets` / `trueDesire` / `hiding`。
 */
export function buildStageModeStateView(
	store: StoryStore,
	storyId: string,
	options: { readonly nodeId?: string } = {},
): StageModeStateView {
	const scope = readStoryPluginScopeState(store, storyId);
	if (scope.resolved.switches[VISUAL_STAGE_PLUGIN_ID] !== true) {
		return {
			enabled: false,
			storyId,
			nodeId: null,
			sceneKey: null,
			location: null,
			weather: null,
			atmosphere: null,
			moodTag: null,
			sceneSummary: null,
			sceneReviewNodeId: null,
			activeBackground: null,
			availableBackgrounds: [],
			characters: [],
			pendingBackgroundJob: false,
		};
	}

	let targetNodeId: string | null = null;
	if (options.nodeId !== undefined && options.nodeId.trim().length > 0) {
		const node = store.getNode(options.nodeId);
		if (node === null || node.storyId !== storyId) {
			throw new Error(`楼层不属于当前故事或不存在：${options.nodeId}`);
		}
		targetNodeId = node.id;
	} else {
		targetNodeId = store.getHead(storyId)?.id ?? null;
	}

	const vsStore = visualStageStore(store.extensionDb);
	const availableBackgrounds = vsStore.listBackgroundAssets(storyId);
	const live =
		targetNodeId !== null
			? collectLiveVisualContext(store, storyId, targetNodeId)
			: null;
	const latestLog =
		targetNodeId !== null ? store.getLatestSceneLogOnPath(targetNodeId) : null;
	const latestArchive =
		targetNodeId !== null
			? (store.listSceneArchivesAlongPath(targetNodeId).at(-1) ?? null)
			: null;

	const location = live?.scene.place ?? null;
	const weather = live?.scene.weather ?? null;
	const atmosphere = live?.scene.atmosphere ?? null;
	const moodTag = atmosphere ?? weather ?? latestLog?.beat ?? null;
	const sceneKey = normalizeSceneKey(location, moodTag);
	const activeBackground = selectActiveBackground(
		availableBackgrounds,
		sceneKey,
		location,
	);

	const attitudeMap = readSurfaceAttitudeMap(
		store,
		storyId,
		latestArchive?.endNodeId ?? null,
	);

	const rawPresent =
		latestLog !== null && latestLog.present.length > 0
			? latestLog.present
			: latestArchive !== null && latestArchive.present.length > 0
				? latestArchive.present
				: Object.keys(live?.characters ?? {});

	const characterEntities = store.listEntities(storyId, { kind: "character" });
	const entityByNorm = new Map<string, (typeof characterEntities)[number]>();
	for (const entity of characterEntities) {
		entityByNorm.set(normalizeEntityName(entity.name), entity);
		for (const alias of entity.aliases) {
			const normAlias = normalizeEntityName(alias);
			if (normAlias.length > 0 && !entityByNorm.has(normAlias)) {
				entityByNorm.set(normAlias, entity);
			}
		}
	}

	const expressionIndex = buildStoryExpressionIndex(store, storyId, {
		characterEntities,
		visualProfiles: vsStore
			.listCharacterVisualProfiles(storyId)
			.map((record) => record.profile),
	});
	const seenActors = new Set<string>();
	const characters: StageCharacterLayerView[] = [];
	for (const rawName of rawPresent) {
		const trimmed = rawName.trim();
		if (trimmed.length === 0) continue;
		const norm = normalizeEntityName(trimmed);
		if (norm.length === 0) continue;

		const entity =
			entityByNorm.get(norm) ??
			store.findEntityByName(storyId, trimmed) ??
			null;
		const charEntity =
			entity !== null && entity.kind === "character" ? entity : null;
		const displayName = charEntity?.name ?? trimmed;
		const dedupeNorm = normalizeEntityName(displayName);
		if (dedupeNorm.length === 0 || seenActors.has(dedupeNorm)) continue;
		seenActors.add(dedupeNorm);

		const liveChar = findLiveCharacterState(live ?? undefined, displayName);
		const vpRecord = vsStore.getCharacterVisualProfile(storyId, displayName);
		const portraitUrl = resolveStageCharacterPortraitUrl(expressionIndex, {
			storyId,
			characterName: displayName,
			aliases: charEntity?.aliases ?? [],
			mood: liveChar?.mood ?? null,
		});

		let surfaceAttitude =
			attitudeMap.get(normalizeEntityName(displayName)) ?? null;
		if (surfaceAttitude === null && charEntity !== null) {
			for (const alias of charEntity.aliases) {
				const hit = attitudeMap.get(normalizeEntityName(alias));
				if (hit !== undefined) {
					surfaceAttitude = hit;
					break;
				}
			}
		}

		characters.push({
			name: displayName,
			entityId: charEntity?.id ?? null,
			portraitUrl,
			outfit: liveChar?.outfit ?? vpRecord?.profile.defaultOutfit ?? null,
			mood: liveChar?.mood ?? null,
			posture: liveChar?.posture ?? null,
			status: liveChar?.status ?? null,
			injuries: liveChar?.injuries ?? null,
			surfaceAttitude,
			lockedFields:
				vpRecord !== null ? resolveEffectiveLockedFields(vpRecord.profile) : [],
		});
	}

	const jobCounts = store.countBackgroundJobs({
		storyId,
		kinds: [STAGE_BACKGROUND_JOB_KIND],
	});

	return {
		enabled: true,
		storyId,
		nodeId: targetNodeId,
		sceneKey,
		location,
		weather,
		atmosphere,
		moodTag,
		sceneSummary: latestArchive?.summary ?? null,
		sceneReviewNodeId: latestArchive?.endNodeId ?? null,
		activeBackground,
		availableBackgrounds,
		characters,
		pendingBackgroundJob: jobCounts.pending > 0 || jobCounts.running > 0,
	};
}
