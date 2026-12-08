import type {
	ContextItemSource,
	ContextTraceItem,
} from "../domain/context-trace.js";
import {
	CODEX_ROLE_LABELS,
	type CodexRoleInStory,
	type CodexSecret,
	type EntityRelation,
	OPEN_THREAD_STATUS_LABELS,
	codexRolePriority,
} from "../domain/world-codex.js";
import { type Entity, normalizeEntityName } from "../entity.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import { readLedger } from "../ledger/read.js";
import { readStoryPluginScopeState } from "../settings/story-plugins.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import {
	collectPositiveBeliefLines,
	formatKnowerOnlySecretLine,
	readMemorySecrets,
} from "./epistemic.js";
import {
	translateLedgerDisplayValue,
	translateLedgerField,
} from "./ledger-labels.js";
import { readMigratedLoreEntries } from "./lore-migrate.js";
import { readNotebookPages } from "./notebook.js";
import { formatRelativeStoryTime } from "./time-format.js";
import { readMemoryState } from "./view.js";

export const CODEX_DIRECTORY_MAX_CHARS = 600;
export const CODEX_L2_MAX_TOKENS = 400;
export const CODEX_L2_MAX_PROFILES = 3;
export const CODEX_L2_MAX_THREADS = 4;

export interface ResolvedCodexEntity {
	readonly entity: Entity;
	readonly roleInStory: CodexRoleInStory;
	readonly summary: string;
	/** 仅由静态设定派生的稳定简述（绝不含 `dynamicNow`），供 BP1 冷前缀使用防缓存击穿。 */
	readonly staticSummary: string;
	readonly publicProfile: string;
	readonly deepProfile: string;
	readonly secrets: readonly CodexSecret[];
	readonly habits: readonly string[];
	readonly dynamicNow: string;
	readonly isFallback: boolean;
}

export interface CodexSlotRenderResult {
	readonly text: string;
	readonly source: string;
	readonly items: readonly ContextTraceItem[];
	readonly coveredEntityIds: readonly string[];
}

function firstSentence(text: string, maxLen = 48): string {
	const trimmed = text.trim().replace(/\s+/g, " ");
	if (trimmed.length === 0) return "";
	const end = trimmed.search(/[。！？!?\n]/);
	const sentence = end < 0 ? trimmed : trimmed.slice(0, end);
	return sentence.length > maxLen ? `${sentence.slice(0, maxLen)}…` : sentence;
}

export function clipText(text: string, maxLen: number): string {
	const trimmed = text.trim();
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

/** 判断故事当前是否处于 `native.world-codex` 启用状态。 */
export function isWorldCodexEnabled(
	store: StoryStore,
	storyId: string,
): boolean {
	return (
		readStoryPluginScopeState(store, storyId).resolved.switches[
			"native.world-codex"
		] === true
	);
}

/** 结合 `entities`、`entity_profiles` 与 `notebook_versions` 解析全量实体视图（含存量惰性回退）。 */
export function resolveCodexEntities(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): ResolvedCodexEntity[] {
	const entities = store.listEntities(storyId);
	const profiles = new Map(
		store
			.listEntityProfiles(storyId)
			.map((profile) => [profile.entityId, profile] as const),
	);
	const notebooks = new Map(
		(nodeId === null ? [] : readNotebookPages(store, storyId, nodeId)).map(
			(page) => [page.entityId, page] as const,
		),
	);
	const settings = store.getStorySettings(storyId);
	const cardNameNorm = settings.cardName
		? normalizeEntityName(settings.cardName)
		: "";
	const migratedLore = readMigratedLoreEntries(store, storyId);
	const activeLoreEntityIds = new Set<string>();
	const nonEntityMigratedLoreEntityIds = new Set<string>();
	for (const entry of store.listLoreEntries(storyId)) {
		if (entry.entityId === null) continue;
		const mig = migratedLore[entry.id];
		if (mig === undefined || mig.destination === "entity") {
			activeLoreEntityIds.add(entry.entityId);
		} else {
			nonEntityMigratedLoreEntityIds.add(entry.entityId);
		}
	}

	const resolved: ResolvedCodexEntity[] = [];
	for (const entity of entities) {
		const profile = profiles.get(entity.id);
		if (
			profile === undefined &&
			entity.kind === "lore" &&
			nonEntityMigratedLoreEntityIds.has(entity.id) &&
			!activeLoreEntityIds.has(entity.id)
		) {
			continue;
		}
		const notebook = notebooks.get(entity.id);
		const dynamicNow = notebook?.now.trim() ?? "";
		if (profile !== undefined) {
			const staticFallback = firstSentence(
				profile.publicProfile || entity.description,
			);
			const staticSummary = profile.summary.trim() || staticFallback;
			const fallbackSummary = firstSentence(
				dynamicNow || profile.publicProfile || entity.description,
			);
			resolved.push({
				entity,
				roleInStory: profile.roleInStory,
				summary: profile.summary.trim() || fallbackSummary,
				staticSummary,
				publicProfile: profile.publicProfile,
				deepProfile: profile.deepProfile,
				secrets: profile.secrets,
				habits: profile.habits,
				dynamicNow,
				isFallback: false,
			});
			continue;
		}
		const isCardMain =
			entity.source === "character-card" ||
			(cardNameNorm.length > 0 &&
				normalizeEntityName(entity.name) === cardNameNorm);
		const roleInStory: CodexRoleInStory = isCardMain ? "main" : "supporting";
		const publicProfile = entity.description.trim();
		const deepProfile = notebook?.base.trim() ?? "";
		const staticSummary = firstSentence(deepProfile || publicProfile);
		const summary = firstSentence(dynamicNow || deepProfile || publicProfile);
		resolved.push({
			entity,
			roleInStory,
			summary,
			staticSummary,
			publicProfile,
			deepProfile,
			secrets: [],
			habits: [],
			dynamicNow,
			isFallback: true,
		});
	}
	return resolved;
}

export function hasNativeMainProfiles(
	store: StoryStore,
	storyId: string,
): boolean {
	return store
		.listEntityProfiles(storyId)
		.some(
			(profile) =>
				profile.roleInStory === "protagonist" || profile.roleInStory === "main",
		);
}

export function hasCodexL0Content(store: StoryStore, storyId: string): boolean {
	if (store.listWorldAxioms(storyId, { enabledOnly: true }).length > 0) {
		return true;
	}
	if (store.listEntities(storyId).length > 0) return true;
	return store
		.listOpenThreads(storyId)
		.some(
			(thread) => thread.status === "open" || thread.status === "advancing",
		);
}

/** L0 角色槽位：存在原生主角/主要角色档案时优先渲染并抑制原始 `characterPrompt` 防双注入；否则惰性回退。 */
export function renderCodexCharacterL0(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	characterPrompt: string | null,
	estimator: TokenEstimator = createTokenEstimator(),
): CodexSlotRenderResult | null {
	const resolved = resolveCodexEntities(store, storyId, nodeId);
	const coreCast = resolved.filter(
		(item) =>
			!item.isFallback &&
			(item.roleInStory === "protagonist" || item.roleInStory === "main"),
	);
	if (coreCast.length > 0) {
		coreCast.sort(
			(left, right) =>
				codexRolePriority(left.roleInStory) -
					codexRolePriority(right.roleInStory) ||
				left.entity.name.localeCompare(right.entity.name),
		);
		const blocks: string[] = [];
		const items: ContextTraceItem[] = [];
		for (const item of coreCast) {
			const parts: string[] = [
				`【${CODEX_ROLE_LABELS[item.roleInStory]}】${item.entity.name}`,
			];
			if (item.staticSummary.length > 0)
				parts.push(`简述：${item.staticSummary}`);
			if (item.publicProfile.length > 0) {
				parts.push(`公开设定：${item.publicProfile}`);
			}
			if (item.habits.length > 0) {
				parts.push(`生活习惯：${item.habits.join("；")}`);
			}
			const block = parts.join("\n");
			blocks.push(block);
			items.push({
				label: item.entity.name,
				tokens: estimator(block),
				source: {
					kind: "codex",
					section: "profile",
					id: item.entity.id,
					name: item.entity.name,
				},
			});
		}
		return {
			text: `核心角色花名册：\n${blocks.join("\n\n")}`,
			source: `world_codex:核心角色 ${coreCast.length} 位`,
			items,
			coveredEntityIds: coreCast.map((item) => item.entity.id),
		};
	}
	if (characterPrompt !== null && characterPrompt.trim().length > 0) {
		return {
			text: characterPrompt,
			source: `character:${characterPrompt.length} 字符`,
			items: [
				{
					label: "角色卡",
					tokens: estimator(characterPrompt),
					source: { kind: "card", id: "character" },
				},
			],
			coveredEntityIds: [],
		};
	}
	return null;
}

export interface RenderCodexConstantOptions {
	/** 是否把动态开放伏笔拼进 L0；BP1 冷前缀槽位应传 `false`，改由 L1 热尾缀承载防缓存击穿。 */
	readonly includeThreads?: boolean;
}

/** L0 冷前缀骨架：启用中的世界公理 + 全世界实体一句话静态目录（200–600字）。 */
export function renderCodexConstantL0(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	estimator: TokenEstimator = createTokenEstimator(),
	options?: RenderCodexConstantOptions,
): CodexSlotRenderResult | null {
	const includeThreads = options?.includeThreads ?? true;
	const axioms = store.listWorldAxioms(storyId, { enabledOnly: true });
	const entities = resolveCodexEntities(store, storyId, nodeId);
	const threads = includeThreads
		? store
				.listOpenThreads(storyId)
				.filter(
					(thread) => thread.status === "open" || thread.status === "advancing",
				)
		: [];
	if (axioms.length === 0 && entities.length === 0 && threads.length === 0) {
		return null;
	}

	const sections: string[] = [];
	const items: ContextTraceItem[] = [];

	if (axioms.length > 0) {
		const axiomLines = axioms.map((axiom) => {
			const line = `【世界法则·${axiom.title}】${axiom.content}`;
			items.push({
				label: axiom.title,
				tokens: estimator(line),
				source: {
					kind: "codex",
					section: "axiom",
					id: axiom.id,
					name: axiom.title,
				},
			});
			return line;
		});
		sections.push(`世界公理：\n${axiomLines.join("\n")}`);
	}

	if (entities.length > 0) {
		const sorted = [...entities].sort(
			(left, right) =>
				codexRolePriority(left.roleInStory) -
					codexRolePriority(right.roleInStory) ||
				left.entity.name.localeCompare(right.entity.name),
		);
		const dirLines: string[] = [];
		let usedChars = 0;
		for (const item of sorted) {
			const roleTag = CODEX_ROLE_LABELS[item.roleInStory];
			const line =
				item.staticSummary.length > 0
					? `- [${roleTag}] ${item.entity.name}：${item.staticSummary}`
					: `- [${roleTag}] ${item.entity.name}`;
			if (
				dirLines.length > 0 &&
				usedChars + line.length > CODEX_DIRECTORY_MAX_CHARS
			) {
				break;
			}
			dirLines.push(line);
			usedChars += line.length;
			items.push({
				label: item.entity.name,
				tokens: estimator(line),
				source: {
					kind: "codex",
					section: "profile",
					id: item.entity.id,
					name: item.entity.name,
				},
			});
		}
		if (dirLines.length > 0) {
			sections.push(`世界花名册目录：\n${dirLines.join("\n")}`);
		}
	}

	if (threads.length > 0) {
		const threadLines: string[] = [];
		for (const thread of threads.slice(0, 10)) {
			const line = `- [${OPEN_THREAD_STATUS_LABELS[thread.status]}] ${thread.title}`;
			threadLines.push(line);
			items.push({
				label: thread.title,
				tokens: estimator(line),
				source: {
					kind: "codex",
					section: "thread",
					id: thread.id,
					name: thread.title,
				},
			});
		}
		sections.push(`开放伏笔索引：\n${threadLines.join("\n")}`);
	}

	if (sections.length === 0) return null;
	return {
		text: sections.join("\n\n"),
		source: `world_codex:公理 ${axioms.length} 条、实体 ${entities.length} 项、伏笔 ${threads.length} 条`,
		items,
		coveredEntityIds: [],
	};
}

function matchEntityByNameOrAlias(
	entities: readonly ResolvedCodexEntity[],
	rawName: string,
): ResolvedCodexEntity | undefined {
	const norm = normalizeEntityName(rawName);
	if (norm.length === 0) return undefined;
	return entities.find(
		(item) =>
			normalizeEntityName(item.entity.name) === norm ||
			item.entity.aliases.some((alias) => normalizeEntityName(alias) === norm),
	);
}

function collectActiveSceneSeedNames(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): {
	readonly location: string | null;
	readonly presentNames: readonly string[];
	readonly itemNames: readonly string[];
} {
	const log = store.getLatestSceneLogOnPath(nodeId);
	const archives = store.listSceneArchivesAlongPath(nodeId);
	const latestArchive = archives[archives.length - 1];
	const presentNames = log?.present ?? latestArchive?.present ?? [];

	const state = store.getStateSnapshot(nodeId).state;
	let sceneLocation: string | null = null;
	if (isJsonObject(state)) {
		if (
			isJsonObject(state.scene) &&
			isJsonObject(state.scene.current) &&
			typeof state.scene.current.place === "string"
		) {
			sceneLocation = state.scene.current.place;
		} else if (
			isJsonObject(state.scene) &&
			typeof state.scene.place === "string"
		) {
			sceneLocation = state.scene.place;
		} else if (typeof state.place === "string") {
			sceneLocation = state.place;
		}
	}
	const location = sceneLocation;

	const itemNames: string[] = [];
	if (isJsonObject(state) && isJsonObject(state.item)) {
		for (const itemName of Object.keys(state.item)) {
			if (itemName.trim().length > 0) itemNames.push(itemName.trim());
		}
	}
	return { location, presentNames, itemNames };
}

export function collectBranchRelations(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): EntityRelation[] {
	const pathIds = new Set(store.getPathToNode(nodeId).map((node) => node.id));
	return store
		.listEntityRelations(storyId)
		.filter(
			(relation) =>
				relation.anchorNodeId === null || pathIds.has(relation.anchorNodeId),
		);
}

/** L1（0-LLM 确定性场景加载）：当前地点、在场人物与互动物品的公开设定/动态状态/生活习惯/局部认知 + 1-hop 关系边。 */
export function renderCodexSceneL1(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	estimator: TokenEstimator = createTokenEstimator(),
): CodexSlotRenderResult | null {
	const resolved = resolveCodexEntities(store, storyId, nodeId);
	if (resolved.length === 0) return null;
	const byId = new Map(resolved.map((item) => [item.entity.id, item] as const));

	const seeds = collectActiveSceneSeedNames(store, storyId, nodeId);
	const activeMap = new Map<string, ResolvedCodexEntity>();
	const addMatched = (name: string | null | undefined): void => {
		if (typeof name !== "string" || name.trim().length === 0) return;
		const hit = matchEntityByNameOrAlias(resolved, name);
		if (hit !== undefined) activeMap.set(hit.entity.id, hit);
	};
	addMatched(seeds.location);
	for (const name of seeds.presentNames) addMatched(name);
	for (const name of seeds.itemNames) addMatched(name);
	if (activeMap.size === 0) return null;

	const memoryState = readMemoryState(store, storyId, nodeId);
	const secrets = readMemorySecrets(store, storyId, nodeId);
	const pathNodes = store.getPathToNode(nodeId);
	const floorById = new Map(pathNodes.map((n, idx) => [n.id, idx + 1]));
	const nodeById = new Map(pathNodes.map((n) => [n.id, n]));
	const headNode = pathNodes[pathNodes.length - 1];
	const eventTimeByNode = new Map<string, string>();
	for (const event of store.getEventsForPath(nodeId, { limit: 1000 })) {
		if (event.storyTime && !eventTimeByNode.has(event.sourceNodeId)) {
			eventTimeByNode.set(event.sourceNodeId, event.storyTime);
		}
	}
	const timeCurrentByNode = new Map<string, string>();
	const diffStoryTimeByNode = new Map<string, string>();
	for (const diff of store.getStateDiffsAlongPath(nodeId)) {
		if (
			diff.path.length === 2 &&
			diff.path[0] === "time" &&
			diff.path[1] === "current" &&
			diff.op === "set" &&
			typeof diff.value === "string"
		) {
			timeCurrentByNode.set(diff.nodeId, diff.value);
		}
		if (diff.storyTime?.start && !diffStoryTimeByNode.has(diff.nodeId)) {
			diffStoryTimeByNode.set(diff.nodeId, diff.storyTime.start);
		}
	}
	const runningTimeByNode = new Map<string, string>();
	let runningStoryTime: string | null = null;
	for (const pNode of pathNodes) {
		const explicitTime = timeCurrentByNode.get(pNode.id);
		if (explicitTime !== undefined) runningStoryTime = explicitTime;
		if (runningStoryTime !== null) {
			runningTimeByNode.set(pNode.id, runningStoryTime);
		}
	}
	const ledgerHeadTime = readLedger(store, nodeId, ["time", "current"]);
	const headStoryTime =
		typeof ledgerHeadTime === "string" ? ledgerHeadTime : runningStoryTime;
	const notebookPages = new Map(
		readNotebookPages(store, storyId, nodeId).map((page) => [
			page.entityId,
			page,
		]),
	);
	const coveredEntityIds = new Set<string>(activeMap.keys());
	const blocks: string[] = [];
	const items: ContextTraceItem[] = [];

	for (const active of activeMap.values()) {
		const isL0Main =
			!active.isFallback &&
			(active.roleInStory === "protagonist" || active.roleInStory === "main");
		const lines: string[] = [];
		if (!isL0Main && active.publicProfile.trim().length > 0) {
			lines.push(`设定：${active.publicProfile.trim()}`);
		}
		if (active.dynamicNow.length > 0) {
			const pageNodeId = notebookPages.get(active.entity.id)?.nodeId ?? nodeId;
			const targetStoryTime =
				eventTimeByNode.get(pageNodeId) ??
				diffStoryTimeByNode.get(pageNodeId) ??
				runningTimeByNode.get(pageNodeId) ??
				null;
			const relTime = formatRelativeStoryTime({
				floorNo: floorById.get(pageNodeId) ?? pathNodes.length,
				targetTime: targetStoryTime,
				nowTime: headStoryTime,
				fallbackTargetTime: nodeById.get(pageNodeId)?.createdAt ?? null,
				fallbackNowTime: headNode?.createdAt ?? null,
			});
			lines.push(`当下（${relTime}）：${active.dynamicNow}`);
		}
		const actorNorm = normalizeEntityName(active.entity.name);
		const actorState = memoryState
			.filter((stateItem) =>
				stateItem.path
					.slice(0, -1)
					.some((segment) => normalizeEntityName(segment) === actorNorm),
			)
			.slice(0, 4)
			.map((stateItem) => {
				const fieldLabel = translateLedgerField(stateItem.item);
				const translated = translateLedgerDisplayValue(stateItem.value);
				const renderedVal =
					typeof translated === "string"
						? clipText(translated, 40)
						: JSON.stringify(translated);
				return `${fieldLabel}：${renderedVal}`;
			});
		if (actorState.length > 0) {
			lines.push(`状态：${actorState.join("；")}`);
		}
		if (!isL0Main && active.habits.length > 0) {
			lines.push(`习惯：${active.habits.join("；")}`);
		}
		if (lines.length === 0) continue;
		const block = `【在场/相关·${active.entity.name}】\n${lines.join("\n")}`;
		blocks.push(block);
		items.push({
			label: active.entity.name,
			tokens: estimator(block),
			source: {
				kind: "codex",
				section: "profile",
				id: active.entity.id,
				name: active.entity.name,
			},
		});
	}

	const relations = collectBranchRelations(store, storyId, nodeId);
	const relationLines: string[] = [];
	for (const rel of relations) {
		const srcActive = activeMap.has(rel.sourceEntityId);
		const tgtActive = activeMap.has(rel.targetEntityId);
		if (!srcActive && !tgtActive) continue;
		const src = byId.get(rel.sourceEntityId);
		const tgt = byId.get(rel.targetEntityId);
		if (src === undefined || tgt === undefined) continue;
		coveredEntityIds.add(src.entity.id);
		coveredEntityIds.add(tgt.entity.id);
		const other = srcActive ? tgt : src;
		const summarySuffix =
			!activeMap.has(other.entity.id) && other.summary.length > 0
				? `（${other.entity.name}：${other.summary}）`
				: "";
		const noteSuffix = rel.note.length > 0 ? `：${rel.note}` : "";
		const line = `- ${src.entity.name} —(${rel.relationType})→ ${tgt.entity.name}${noteSuffix}${summarySuffix}`;
		relationLines.push(line);
		items.push({
			label: `${src.entity.name}→${tgt.entity.name}`,
			tokens: estimator(line),
			source: {
				kind: "codex",
				section: "relation",
				id: rel.id,
				name: `${src.entity.name}→${tgt.entity.name}`,
			},
		});
	}
	if (relationLines.length > 0) {
		blocks.push(`【一跳关联】\n${relationLines.join("\n")}`);
	}

	const sceneActorFilter = new Set<string>();
	for (const name of seeds.presentNames) {
		const trimmed = name.trim();
		if (trimmed.length === 0) continue;
		sceneActorFilter.add(trimmed);
		sceneActorFilter.add(normalizeEntityName(trimmed));
	}
	for (const active of activeMap.values()) {
		sceneActorFilter.add(active.entity.name);
		sceneActorFilter.add(normalizeEntityName(active.entity.name));
		for (const alias of active.entity.aliases) {
			sceneActorFilter.add(alias);
			sceneActorFilter.add(normalizeEntityName(alias));
		}
	}
	const sceneBeliefs = collectPositiveBeliefLines(secrets, sceneActorFilter);
	const sceneSecrets = secrets.filter(
		(secret) =>
			secret.knowers.some(
				(knower) =>
					sceneActorFilter.has(knower) ||
					sceneActorFilter.has(normalizeEntityName(knower)),
			) ||
			Object.keys(secret.mistakenBeliefs).some(
				(actor) =>
					sceneActorFilter.has(actor) ||
					sceneActorFilter.has(normalizeEntityName(actor)),
			),
	);
	if (sceneBeliefs.length > 0 || sceneSecrets.length > 0) {
		const epistemicLines = [
			...sceneBeliefs.map((item) => `- ${item.line}`),
			...sceneSecrets.map(
				(secret) => `- ${formatKnowerOnlySecretLine(secret)}`,
			),
		];
		const epistemicBlock = `【当前场景认知与私密边界】\n${epistemicLines.join("\n")}`;
		blocks.push(epistemicBlock);
		items.push({
			label: "场景认知边界",
			tokens: estimator(epistemicBlock),
			source: {
				kind: "codex",
				section: "profile",
				id: [...activeMap.keys()][0] ?? "scene",
				name: "场景认知边界",
			},
		});
	}

	const activeThreads = store
		.listOpenThreads(storyId)
		.filter(
			(thread) => thread.status === "open" || thread.status === "advancing",
		)
		.slice(0, 6);
	if (activeThreads.length > 0) {
		const threadLines = activeThreads.map(
			(thread) =>
				`- [${OPEN_THREAD_STATUS_LABELS[thread.status]}] ${clipText(thread.title, 36)}`,
		);
		const threadBlock = `【开放伏笔】\n${threadLines.join("\n")}`;
		blocks.push(threadBlock);
		items.push({
			label: "开放伏笔",
			tokens: estimator(threadBlock),
			source: {
				kind: "codex",
				section: "thread",
				id: activeThreads[0]?.id ?? "threads",
				name: "开放伏笔",
			},
		});
	}

	if (blocks.length === 0) return null;
	return {
		text: `当前场景图谱：\n${blocks.join("\n\n")}`,
		source: `world_codex:L1 场景 ${activeMap.size} 项、关联 ${relationLines.length} 条`,
		items,
		coveredEntityIds: [...coveredEntityIds],
	};
}

function deepFreezeJsonValue(value: JsonValue): JsonValue {
	if (Array.isArray(value)) {
		const copy: JsonValue[] = value.map((item) => deepFreezeJsonValue(item));
		Object.freeze(copy);
		return copy;
	}
	if (isJsonObject(value)) {
		const out: JsonObject = {};
		for (const [key, entry] of Object.entries(value)) {
			if (entry !== undefined) {
				out[key] = deepFreezeJsonValue(entry);
			}
		}
		Object.freeze(out);
		return out;
	}
	return value;
}

/**
 * 构建只读单向 `$native` 投影（仅从原生台账与世界图谱派生，冻结不可写回）。
 * 排除 `mvu` 命名空间自身以免循环覆盖。
 */
export function buildReadOnlyNativeProjection(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): JsonObject {
	const ledgerRoot: JsonObject = {};
	const rawLedger = nodeId === null ? undefined : readLedger(store, nodeId);
	if (isJsonObject(rawLedger)) {
		for (const [key, value] of Object.entries(rawLedger)) {
			if (key === "mvu" || value === undefined) continue;
			ledgerRoot[key] = deepFreezeJsonValue(value);
		}
	}

	const entitiesByName: JsonObject = {};
	const entityList: JsonValue[] = [];
	for (const item of resolveCodexEntities(store, storyId, nodeId)) {
		const habitsCopy: JsonValue[] = [...item.habits];
		Object.freeze(habitsCopy);
		const summaryObj: JsonObject = {
			id: item.entity.id,
			name: item.entity.name,
			roleInStory: item.roleInStory,
			summary: item.summary,
			publicProfile: item.publicProfile,
			dynamicNow: item.dynamicNow,
			habits: habitsCopy,
		};
		Object.freeze(summaryObj);
		entitiesByName[item.entity.name] = summaryObj;
		entityList.push(summaryObj);
	}
	Object.freeze(entitiesByName);
	Object.freeze(entityList);

	const axioms: JsonValue[] = store
		.listWorldAxioms(storyId, { enabledOnly: true })
		.map((axiom) => {
			const obj: JsonObject = {
				id: axiom.id,
				title: axiom.title,
				content: axiom.content,
			};
			Object.freeze(obj);
			return obj;
		});
	Object.freeze(axioms);

	const openThreads: JsonValue[] = store
		.listOpenThreads(storyId)
		.filter(
			(thread) => thread.status === "open" || thread.status === "advancing",
		)
		.map((thread) => {
			const obj: JsonObject = {
				id: thread.id,
				title: thread.title,
				status: thread.status,
			};
			Object.freeze(obj);
			return obj;
		});
	Object.freeze(openThreads);

	const codexObj: JsonObject = {
		entities: entitiesByName,
		entityList,
		axioms,
		openThreads,
	};
	Object.freeze(codexObj);

	const result: JsonObject = {
		...ledgerRoot,
		codex: codexObj,
	};
	Object.freeze(result);
	return result;
}
