import { randomUUID } from "node:crypto";
import { type JsonObject, isJsonObject } from "../json.js";
import { ALL_STORY_REVISION_KEYS } from "../store/revisions.js";
import type {
	RawSqlRow,
	StoryPackDbSnapshot,
} from "../store/story-pack-snapshot.js";
import type { StoryStore } from "../store/story-store.js";
import type { Story } from "../timeline.js";

/** 分叉故事在 `story_kv` 中记录父故事回链的键名（零 DDL 迁移，随故事包备份导出）。 */
export const STORY_FORK_ORIGIN_KV_KEY = "story.fork_origin";

/** 故事命名存档点在 `story_kv` 中存储的键名（`Record<nodeId, { label, createdAt }>`）。 */
export const STORY_CHECKPOINTS_KV_KEY = "story.checkpoints";

/** 命名存档点标签的最大字符数。 */
export const MAX_CHECKPOINT_LABEL_LENGTH = 80;

/** 新故事记录的父故事分叉来源回链。 */
export interface StoryForkOrigin {
	readonly storyId: string;
	readonly storyTitle: string;
	readonly nodeId: string;
	readonly floor: number;
	readonly forkedAt: string;
}

/** 单个命名存档点条目。 */
export interface StoryCheckpoint {
	readonly label: string;
	readonly createdAt: string;
}

/** 故事级命名存档点映射表，键为楼层 `nodeId`。 */
export type StoryCheckpointsMap = Readonly<Record<string, StoryCheckpoint>>;

export interface ForkStoryInput {
	readonly storyId: string;
	readonly nodeId: string;
	/** 可选自定义新故事标题；省略或空白时默认 `<原故事标题>（第 <floor> 楼分支）`。 */
	readonly title?: string;
	/** 可选时间戳（便于确定性测试）；缺省取当前 UTC ISO 时间。 */
	readonly forkedAt?: string;
}

export interface ForkStoryResult {
	readonly story: Story & {
		readonly headNodeId: string | null;
		readonly headRevision: number;
	};
	readonly origin: StoryForkOrigin;
	readonly nodeCount: number;
	readonly remappedNodeIds: Readonly<Record<string, string>>;
}

const REVISION_KEY_SET: ReadonlySet<string> = new Set(ALL_STORY_REVISION_KEYS);

function parseStoryCheckpointsValue(raw: unknown): StoryCheckpointsMap {
	if (!isJsonObject(raw)) return {};
	const out: Record<string, StoryCheckpoint> = {};
	for (const [nodeId, entry] of Object.entries(raw)) {
		const trimmedNodeId = nodeId.trim();
		if (trimmedNodeId.length === 0 || !isJsonObject(entry)) continue;
		const label = typeof entry.label === "string" ? entry.label.trim() : "";
		if (label.length === 0) continue;
		const createdAt =
			typeof entry.createdAt === "string" && entry.createdAt.trim().length > 0
				? entry.createdAt.trim()
				: "";
		out[trimmedNodeId] = { label, createdAt };
	}
	return out;
}

function serializeCheckpointsMap(map: StoryCheckpointsMap): JsonObject {
	const out: Record<string, JsonObject> = {};
	for (const [nodeId, cp] of Object.entries(map)) {
		out[nodeId] = { label: cp.label, createdAt: cp.createdAt };
	}
	return out;
}

/** 校验并规范化命名存档点名称。 */
export function assertCheckpointLabel(label: unknown): string {
	if (typeof label !== "string") {
		throw new Error("存档点名称必须是字符串");
	}
	const trimmed = label.trim();
	if (trimmed.length === 0) {
		throw new Error("存档点名称不能为空");
	}
	if (trimmed.length > MAX_CHECKPOINT_LABEL_LENGTH) {
		throw new Error(`存档点名称不能超过 ${MAX_CHECKPOINT_LABEL_LENGTH} 个字符`);
	}
	return trimmed;
}

/** 读取故事已保存的命名存档点（自动忽略损坏条目）。 */
export function readStoryCheckpoints(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StoryCheckpointsMap {
	return parseStoryCheckpointsValue(
		store.getStoryValue(storyId, STORY_CHECKPOINTS_KV_KEY),
	);
}

/** 新增或重命名指定楼层的命名存档点；保留已有存档点的 `createdAt`。 */
export function upsertStoryCheckpoint(
	store: Pick<
		StoryStore,
		"getStory" | "getNode" | "getStoryValue" | "setStoryValue" | "uow"
	>,
	storyId: string,
	nodeId: string,
	label: string,
	nowIso?: string,
): {
	readonly nodeId: string;
	readonly checkpoint: StoryCheckpoint;
	readonly checkpoints: StoryCheckpointsMap;
} {
	const cleanLabel = assertCheckpointLabel(label);
	const cleanNodeId = nodeId.trim();
	if (cleanNodeId.length === 0) {
		throw new Error("楼层节点 id 不能为空");
	}
	return store.uow.run(() => {
		const story = store.getStory(storyId);
		if (story === null) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const node = store.getNode(cleanNodeId);
		if (node === null || node.storyId !== storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${cleanNodeId}`);
		}
		const current = readStoryCheckpoints(store, storyId);
		const existing = current[cleanNodeId];
		const checkpoint: StoryCheckpoint = {
			label: cleanLabel,
			createdAt:
				existing !== undefined && existing.createdAt.length > 0
					? existing.createdAt
					: (nowIso ?? new Date().toISOString()),
		};
		const next: Record<string, StoryCheckpoint> = {
			...current,
			[cleanNodeId]: checkpoint,
		};
		store.setStoryValue(
			storyId,
			STORY_CHECKPOINTS_KV_KEY,
			serializeCheckpointsMap(next),
		);
		return { nodeId: cleanNodeId, checkpoint, checkpoints: next };
	});
}

/** 删除指定楼层的命名存档点；不存在时返回 `deleted: false`。 */
export function deleteStoryCheckpoint(
	store: Pick<
		StoryStore,
		"getStory" | "getStoryValue" | "setStoryValue" | "uow"
	>,
	storyId: string,
	nodeId: string,
): {
	readonly nodeId: string;
	readonly deleted: boolean;
	readonly checkpoints: StoryCheckpointsMap;
} {
	const cleanNodeId = nodeId.trim();
	if (cleanNodeId.length === 0) {
		throw new Error("楼层节点 id 不能为空");
	}
	return store.uow.run(() => {
		const story = store.getStory(storyId);
		if (story === null) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const current = readStoryCheckpoints(store, storyId);
		if (!(cleanNodeId in current)) {
			return { nodeId: cleanNodeId, deleted: false, checkpoints: current };
		}
		const next: Record<string, StoryCheckpoint> = {};
		for (const [id, entry] of Object.entries(current)) {
			if (id !== cleanNodeId) next[id] = entry;
		}
		store.setStoryValue(
			storyId,
			STORY_CHECKPOINTS_KV_KEY,
			Object.keys(next).length === 0 ? null : serializeCheckpointsMap(next),
		);
		return { nodeId: cleanNodeId, deleted: true, checkpoints: next };
	});
}

/** 读取故事的分叉来源回链；非分叉故事或损坏记录返回 null。 */
export function readStoryForkOrigin(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StoryForkOrigin | null {
	const raw = store.getStoryValue(storyId, STORY_FORK_ORIGIN_KV_KEY);
	if (!isJsonObject(raw)) return null;
	if (
		typeof raw.storyId !== "string" ||
		raw.storyId.length === 0 ||
		typeof raw.storyTitle !== "string" ||
		typeof raw.nodeId !== "string" ||
		raw.nodeId.length === 0 ||
		typeof raw.floor !== "number" ||
		!Number.isInteger(raw.floor) ||
		raw.floor < 1 ||
		typeof raw.forkedAt !== "string" ||
		raw.forkedAt.length === 0
	) {
		return null;
	}
	return {
		storyId: raw.storyId,
		storyTitle: raw.storyTitle,
		nodeId: raw.nodeId,
		floor: raw.floor,
		forkedAt: raw.forkedAt,
	};
}

function asNodeId(value: string | number | null | undefined): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function isOnPathOrNull(
	value: string | number | null | undefined,
	pathNodeIds: ReadonlySet<string>,
): boolean {
	const id = asNodeId(value);
	return id === null || pathNodeIds.has(id);
}

function clearOffPathNodeId(
	value: string | number | null | undefined,
	pathNodeIds: ReadonlySet<string>,
): string | null {
	const id = asNodeId(value);
	return id !== null && pathNodeIds.has(id) ? id : null;
}

function remapPlayerEditRow(
	row: RawSqlRow,
	nodeIdMap: ReadonlyMap<string, string>,
	entityIdMap: ReadonlyMap<string, string>,
): RawSqlRow {
	const kind = typeof row.kind === "string" ? row.kind : "";
	const rawTarget = typeof row.target === "string" ? row.target : "";
	if (kind === "wiki") {
		const sep = rawTarget.indexOf("|");
		if (sep > 0) {
			const pageId = rawTarget.slice(0, sep);
			const remappedPageId = entityIdMap.get(pageId);
			if (remappedPageId !== undefined) {
				return {
					...row,
					target: `${remappedPageId}${rawTarget.slice(sep)}`,
				};
			}
		}
	}
	if (kind === "summary") {
		const remappedNodeId = nodeIdMap.get(rawTarget);
		if (remappedNodeId !== undefined) {
			return { ...row, target: remappedNodeId };
		}
	}
	return row;
}

function filterAndRemapStoryKv(
	rows: readonly RawSqlRow[],
	pathNodeIds: ReadonlySet<string>,
	nodeIdMap: ReadonlyMap<string, string>,
	forkedAt: string,
): RawSqlRow[] {
	const out: RawSqlRow[] = [];
	for (const row of rows) {
		const key = typeof row.key === "string" ? row.key : "";
		if (
			key.length === 0 ||
			key === STORY_FORK_ORIGIN_KV_KEY ||
			REVISION_KEY_SET.has(key)
		) {
			continue;
		}
		if (key === STORY_CHECKPOINTS_KV_KEY) {
			if (typeof row.value !== "string") continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(row.value);
			} catch {
				continue;
			}
			const existing = parseStoryCheckpointsValue(parsed);
			const remapped: Record<string, StoryCheckpoint> = {};
			for (const [oldNodeId, cp] of Object.entries(existing)) {
				if (!pathNodeIds.has(oldNodeId)) continue;
				const newNodeId = nodeIdMap.get(oldNodeId);
				if (newNodeId !== undefined) {
					remapped[newNodeId] = cp;
				}
			}
			if (Object.keys(remapped).length > 0) {
				out.push({
					...row,
					value: JSON.stringify(serializeCheckpointsMap(remapped)),
					updated_at: forkedAt,
				});
			}
			continue;
		}
		out.push(row);
	}
	return out;
}

function buildFilteredForkSnapshot(
	snapshot: StoryPackDbSnapshot,
	options: {
		readonly targetNodeId: string;
		readonly pathNodeIds: ReadonlySet<string>;
		readonly nodeIdMap: ReadonlyMap<string, string>;
		readonly entityIdMap: ReadonlyMap<string, string>;
		readonly forkedAt: string;
	},
): StoryPackDbSnapshot {
	const { targetNodeId, pathNodeIds, nodeIdMap, entityIdMap, forkedAt } =
		options;
	const keptMemoryEvents = snapshot.memoryEvents.filter((row) =>
		pathNodeIds.has(String(row.source_node_id ?? "")),
	);
	const keptEventIds = new Set(keptMemoryEvents.map((row) => String(row.id)));

	return {
		...snapshot,
		story: {
			...snapshot.story,
			createdAt: forkedAt,
			headNodeId: targetNodeId,
			headRevision: 0,
			archivedAt: null,
		},
		storyKv: filterAndRemapStoryKv(
			snapshot.storyKv,
			pathNodeIds,
			nodeIdMap,
			forkedAt,
		),
		nodes: snapshot.nodes.filter((row) =>
			pathNodeIds.has(String(row.id ?? "")),
		),
		nodeMetadata: snapshot.nodeMetadata
			.filter((row) => pathNodeIds.has(String(row.node_id ?? "")))
			.map((row) =>
				Object.hasOwn(row, "rewrite_source_node_id")
					? {
							...row,
							rewrite_source_node_id: clearOffPathNodeId(
								row.rewrite_source_node_id,
								pathNodeIds,
							),
						}
					: row,
			),
		stateDiffs: snapshot.stateDiffs.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		ledgerSettlements: snapshot.ledgerSettlements.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		ledgerChangeCards: snapshot.ledgerChangeCards.filter((row) =>
			pathNodeIds.has(String(row.source_node_id ?? row.node_id ?? "")),
		),
		traces: snapshot.traces.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		directorDecisions: snapshot.directorDecisions.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		directorLines: snapshot.directorLines.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		directorNotes: snapshot.directorNotes.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		plotNotes: snapshot.plotNotes.filter((row) =>
			pathNodeIds.has(String(row.source_node_id ?? "")),
		),
		storyBlueprints: snapshot.storyBlueprints.filter((row) =>
			isOnPathOrNull(row.node_id, pathNodeIds),
		),
		blueprintSuggestions: snapshot.blueprintSuggestions.filter((row) =>
			isOnPathOrNull(row.node_id, pathNodeIds),
		),
		memoryEvents: keptMemoryEvents,
		memoryEventQuotes: snapshot.memoryEventQuotes.filter((row) =>
			keptEventIds.has(String(row.event_id ?? "")),
		),
		summaries: snapshot.summaries.filter(
			(row) =>
				pathNodeIds.has(String(row.start_node_id ?? "")) &&
				pathNodeIds.has(String(row.end_node_id ?? "")),
		),
		chapterCompressions: snapshot.chapterCompressions.filter(
			(row) =>
				pathNodeIds.has(String(row.start_node_id ?? "")) &&
				pathNodeIds.has(String(row.end_node_id ?? "")),
		),
		sceneLogs: snapshot.sceneLogs.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		sceneArchives: snapshot.sceneArchives.filter(
			(row) =>
				pathNodeIds.has(String(row.start_node_id ?? "")) &&
				pathNodeIds.has(String(row.end_node_id ?? "")),
		),
		sceneControls: snapshot.sceneControls.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		preferenceEvents: snapshot.preferenceEvents.filter((row) =>
			pathNodeIds.has(String(row.node_id ?? "")),
		),
		entityRelations: snapshot.entityRelations.filter((row) =>
			isOnPathOrNull(row.anchor_node_id, pathNodeIds),
		),
		openThreads: snapshot.openThreads
			.filter((row) => isOnPathOrNull(row.source_node_id, pathNodeIds))
			.map((row) => {
				const resolved = asNodeId(row.resolved_node_id);
				if (resolved !== null && !pathNodeIds.has(resolved)) {
					return {
						...row,
						resolved_node_id: null,
						status: row.status === "resolved" ? "open" : row.status,
					};
				}
				return row;
			}),
		npcAgendas: snapshot.npcAgendas.map((row) => ({
			...row,
			last_advanced_node_id: clearOffPathNodeId(
				row.last_advanced_node_id,
				pathNodeIds,
			),
			...(Object.hasOwn(row, "last_tick_node_id")
				? {
						last_tick_node_id: clearOffPathNodeId(
							row.last_tick_node_id,
							pathNodeIds,
						),
					}
				: {}),
		})),
		pendingWorldBeats: snapshot.pendingWorldBeats
			.filter((row) => pathNodeIds.has(String(row.source_node_id ?? "")))
			.map((row) => {
				const surfaced = asNodeId(row.surfaced_node_id);
				if (surfaced !== null && !pathNodeIds.has(surfaced)) {
					return {
						...row,
						surfaced_node_id: null,
						status: row.status === "surfaced" ? "pending" : row.status,
					};
				}
				return row;
			}),
		directorMutedLines: snapshot.directorMutedLines.filter((row) =>
			isOnPathOrNull(row.node_id, pathNodeIds),
		),
		sandboxRejections: snapshot.sandboxRejections.filter((row) =>
			isOnPathOrNull(row.node_id, pathNodeIds),
		),
		memoryRejections: snapshot.memoryRejections.filter((row) =>
			isOnPathOrNull(row.node_id, pathNodeIds),
		),
		notebookVersions: snapshot.notebookVersions.filter((row) =>
			isOnPathOrNull(row.node_id, pathNodeIds),
		),
		playerEdits: snapshot.playerEdits
			.filter((row) => isOnPathOrNull(row.node_id, pathNodeIds))
			.map((row) => remapPlayerEditRow(row, nodeIdMap, entityIdMap)),
	};
}

/**
 * 纯核心分叉事务（R10）：
 * 在单个 SQLite 事务内，克隆故事配置、实体、世界书、台账基线及从根节点到 `nodeId`
 * 的有效主路径楼层链（逐楼只追加新节点，原文逐字不变 I4），并在新故事 `story_kv`
 * 写入父故事回链 `story.fork_origin`。
 */
export function forkStoryAtNode(
	store: StoryStore,
	input: ForkStoryInput,
): ForkStoryResult {
	const storyId = input.storyId.trim();
	const nodeId = input.nodeId.trim();
	if (storyId.length === 0) {
		throw new Error("源故事 id 不能为空");
	}
	if (nodeId.length === 0) {
		throw new Error("分叉楼层节点 id 不能为空");
	}
	const forkedAt = input.forkedAt ?? new Date().toISOString();

	return store.uow.run(() => {
		const sourceStory = store.getStory(storyId);
		if (sourceStory === null) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const targetNode = store.getNode(nodeId);
		if (targetNode === null || targetNode.storyId !== storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${nodeId}`);
		}
		const path = store.getPathToNode(nodeId);
		if (path.length === 0) {
			throw new Error(`无法解析到分叉楼层的路径：${nodeId}`);
		}
		const floor = path.length;
		const pathNodeIds = new Set(path.map((node) => node.id));

		const snapshot = store.readStoryPackSnapshot(storyId);
		const nodeIdMap = new Map<string, string>();
		for (const node of path) {
			nodeIdMap.set(node.id, randomUUID());
		}
		const entityIdMap = new Map<string, string>();
		for (const row of snapshot.entities) {
			entityIdMap.set(String(row.id), randomUUID());
		}

		const filtered = buildFilteredForkSnapshot(snapshot, {
			targetNodeId: nodeId,
			pathNodeIds,
			nodeIdMap,
			entityIdMap,
			forkedAt,
		});

		const customTitle = input.title?.trim() ?? "";
		const nextTitle =
			customTitle.length > 0
				? customTitle
				: `${sourceStory.title}（第 ${floor} 楼分支）`;

		const origin: StoryForkOrigin = {
			storyId: sourceStory.id,
			storyTitle: sourceStory.title,
			nodeId,
			floor,
			forkedAt,
		};

		const imported = store.importStoryPackSnapshot(filtered, {
			titleOverride: nextTitle,
			nodeIdMap,
			entityIdMap,
			onImported: (ports, newStoryId) => {
				ports.stories.setStoryValue(newStoryId, STORY_FORK_ORIGIN_KV_KEY, {
					storyId: origin.storyId,
					storyTitle: origin.storyTitle,
					nodeId: origin.nodeId,
					floor: origin.floor,
					forkedAt: origin.forkedAt,
				});
			},
		});

		const remappedNodeIds: Record<string, string> = {};
		for (const [oldId, newId] of nodeIdMap) {
			remappedNodeIds[oldId] = newId;
		}

		return {
			story: {
				id: imported.storyId,
				title: imported.title,
				createdAt: imported.createdAt,
				headNodeId: imported.headNodeId,
				headRevision: imported.headRevision,
			},
			origin,
			nodeCount: path.length,
			remappedNodeIds,
		};
	});
}
