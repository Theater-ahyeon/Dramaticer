import { randomUUID } from "node:crypto";
import type { HeadCasGuard } from "../domain/cas.js";
import { type JsonObject, isJsonObject } from "../json.js";
import type { RawSqlRow } from "../store/story-pack-snapshot.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";

/** 故事命名存档点在 `story_kv` 中的键名（与 `fork-story.ts` 共用）。 */
export const CHECKPOINTS_KV_KEY = "story.checkpoints";

export interface RemappedCheckpointEntry {
	readonly label: string;
	readonly createdAt: string;
}

/**
 * 规范化重映射 `player_edits` 行的 `target`（供跨故事分叉与同故事子树克隆共用）。
 * 同故事克隆时 `entityIdMap` 可省略，仅重映射 `summary` 类楼层引用。
 */
export function remapPlayerEditRow(
	row: RawSqlRow,
	nodeIdMap: ReadonlyMap<string, string>,
	entityIdMap?: ReadonlyMap<string, string>,
): RawSqlRow {
	const kind = typeof row.kind === "string" ? row.kind : "";
	const rawTarget = typeof row.target === "string" ? row.target : "";
	if (kind === "wiki" && entityIdMap !== undefined) {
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

/** 重映射 `story.checkpoints` 映射表；同故事克隆保留原映射并追加新节点键，跨故事分叉只保留路径内映射。 */
export function remapCheckpointRecords(
	existing: Readonly<Record<string, RemappedCheckpointEntry>>,
	nodeIdMap: ReadonlyMap<string, string>,
	options: { readonly keepExisting?: boolean } = {},
): Record<string, RemappedCheckpointEntry> {
	const out: Record<string, RemappedCheckpointEntry> =
		options.keepExisting === true ? { ...existing } : {};
	for (const [oldNodeId, cp] of Object.entries(existing)) {
		const newNodeId = nodeIdMap.get(oldNodeId);
		if (newNodeId !== undefined) {
			out[newNodeId] = cp;
		}
	}
	return out;
}

function parseRawCheckpoints(
	raw: unknown,
): Record<string, RemappedCheckpointEntry> {
	if (!isJsonObject(raw)) return {};
	const out: Record<string, RemappedCheckpointEntry> = {};
	for (const [nodeId, entry] of Object.entries(raw)) {
		const trimmed = nodeId.trim();
		if (trimmed.length === 0 || !isJsonObject(entry)) continue;
		const label = typeof entry.label === "string" ? entry.label.trim() : "";
		if (label.length === 0) continue;
		const createdAt =
			typeof entry.createdAt === "string" ? entry.createdAt.trim() : "";
		out[trimmed] = { label, createdAt };
	}
	return out;
}

function serializeRawCheckpoints(
	map: Readonly<Record<string, RemappedCheckpointEntry>>,
): JsonObject {
	const out: Record<string, JsonObject> = {};
	for (const [nodeId, cp] of Object.entries(map)) {
		out[nodeId] = { label: cp.label, createdAt: cp.createdAt };
	}
	return out;
}

/** 按拓扑顺序（BFS）收集 `rootNodeId` 之下全部后代节点。 */
function collectDescendantsTopological(
	allNodes: readonly TimelineNode[],
	rootNodeId: string,
): TimelineNode[] {
	const childrenByParent = new Map<string, TimelineNode[]>();
	for (const node of allNodes) {
		if (node.parentId === null) continue;
		const list = childrenByParent.get(node.parentId);
		if (list === undefined) childrenByParent.set(node.parentId, [node]);
		else list.push(node);
	}
	const out: TimelineNode[] = [];
	const queue = [...(childrenByParent.get(rootNodeId) ?? [])];
	while (queue.length > 0) {
		const cur = queue.shift();
		if (cur === undefined) break;
		out.push(cur);
		for (const child of childrenByParent.get(cur.id) ?? []) {
			queue.push(child);
		}
	}
	return out;
}

/** 构造同故事克隆后的 `message` 作用域沙箱存储键，避免与原节点发生主键碰撞。 */
function buildClonedMessageStorageKey(
	originalKey: string,
	oldNodeId: string,
	newNodeId: string,
	occupiedKeys: ReadonlySet<string>,
): string {
	if (originalKey.includes(oldNodeId)) {
		const replaced = originalKey.replaceAll(oldNodeId, newNodeId);
		if (!occupiedKeys.has(replaced)) return replaced;
	}
	const prefixed = `${newNodeId}:${originalKey}`;
	if (!occupiedKeys.has(prefixed)) return prefixed;
	return `${newNodeId}:${randomUUID()}:${originalKey}`;
}

export interface EditNodeKeepDownstreamInput {
	readonly storyId: string;
	readonly nodeId: string;
	readonly raw: string;
	/** 可选希望保持的活跃叶节点；省略时若当前 head 在子树中则映射到其克隆节点，否则指向最深克隆叶。 */
	readonly activeLeafNodeId?: string | null;
	readonly cas?: HeadCasGuard;
	readonly nowIso?: string;
}

export interface CloneSubtreeResult {
	readonly rootNode: TimelineNode;
	readonly headNode: TimelineNode;
	readonly clonedNodeCount: number;
	readonly remappedNodeIds: Readonly<Record<string, string>>;
	readonly headRevision: number;
	readonly editRevision: number;
}

/**
 * 编辑历史楼层并保留下游子树（I4 只增不改原文）：
 * 1. 为 `nodeId` 创建新兄弟节点写入新 `raw`（原节点与原下游子树完整保留）；
 * 2. 将原节点的全部下游后代按拓扑顺序克隆挂载到新兄弟节点之下；
 * 3. 在同一事务内将 `oldNodeId -> newNodeId` 映射到：
 *    - 非空 `node_id` 的 `player_edits`（显式跳过 `node_id IS NULL` 的故事级锁！）
 *    - `node_metadata`、`node_flags`、`node_attachments`
 *    - `sandbox_storage` 的 `message` 作用域键
 *    - `story.checkpoints` 命名存档点
 * 4. 移动故事 `head` 至对应的新下游叶节点，并记录 `edit` 偏好事件。
 */
export function editNodeKeepDownstream(
	store: StoryStore,
	input: EditNodeKeepDownstreamInput,
): CloneSubtreeResult {
	const storyId = input.storyId.trim();
	const nodeId = input.nodeId.trim();
	if (storyId.length === 0) {
		throw new Error("故事 id 不能为空");
	}
	if (nodeId.length === 0) {
		throw new Error("楼层节点 id 不能为空");
	}
	if (typeof input.raw !== "string" || input.raw.length === 0) {
		throw new Error("新楼层原文必须是非空字符串");
	}
	const nowIso = input.nowIso ?? new Date().toISOString();

	return store.uow.run((ports) => {
		const story = store.getStory(storyId);
		if (story === null) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const target = ports.nodes.getNode(nodeId);
		if (target === null || target.storyId !== storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${nodeId}`);
		}
		const prevHead = ports.nodes.getHead(storyId);
		const allNodes = ports.nodes.listStoryNodes(storyId);
		const descendants = collectDescendantsTopological(allNodes, target.id);

		// 1. 以不可变新兄弟节点写入编辑后的历史楼层（I4）。
		const newRoot = ports.nodes.appendNode({
			storyId,
			parentId: target.parentId,
			role: target.role,
			raw: input.raw,
			createdAt: nowIso,
			moveHead: false,
			...(input.cas === undefined ? {} : { cas: input.cas }),
		});
		const nodeIdMap = new Map<string, string>([[target.id, newRoot.id]]);

		// 2. 按拓扑顺序克隆全部下游后代节点（只追加新行，原楼层树原封不动）。
		let deepestCloned: TimelineNode = newRoot;
		for (const desc of descendants) {
			const mappedParentId =
				desc.parentId === null ? null : (nodeIdMap.get(desc.parentId) ?? null);
			if (mappedParentId === null) continue;
			const cloned = ports.nodes.appendNode({
				storyId,
				parentId: mappedParentId,
				role: desc.role,
				raw: desc.raw,
				createdAt: desc.createdAt,
				moveHead: false,
			});
			nodeIdMap.set(desc.id, cloned.id);
			deepestCloned = cloned;
		}

		const oldNodeIds = [...nodeIdMap.keys()];

		// 3a. 克隆 node_metadata（含 oocDirective / turnKind / rewriteRange 等）。
		const metadataByOldId = ports.nodes.listNodeMetadataForNodes(oldNodeIds);
		for (const [oldId, newId] of nodeIdMap) {
			const meta = metadataByOldId.get(oldId);
			if (meta === undefined) continue;
			ports.nodes.saveNodeMetadata({
				nodeId: newId,
				storyId,
				reasoningSignature: meta.reasoningSignature,
				...(meta.native === undefined ? {} : { native: meta.native }),
				...(meta.oocDirective === undefined
					? {}
					: { oocDirective: meta.oocDirective }),
				...(meta.turnKind === undefined ? {} : { turnKind: meta.turnKind }),
				rewriteSourceNodeId:
					meta.rewriteSourceNodeId != null
						? (nodeIdMap.get(meta.rewriteSourceNodeId) ??
							meta.rewriteSourceNodeId)
						: null,
				...(meta.rewriteRange === undefined
					? {}
					: { rewriteRange: meta.rewriteRange }),
				createdAt: meta.createdAt,
			});
		}

		// 3b. 克隆 node_flags（hidden_from_prompt / branch_archived）。
		const flagsByOldId = store.listNodeFlagsForNodes(oldNodeIds);
		for (const [oldId, newId] of nodeIdMap) {
			const flag = flagsByOldId.get(oldId);
			if (flag === undefined) continue;
			store.setNodeFlags(
				storyId,
				newId,
				{
					hiddenFromPrompt: flag.hiddenFromPrompt,
					branchArchived: flag.branchArchived,
					updatedAt: flag.updatedAt,
				},
				{ bumpEditRevision: false },
			);
		}

		// 3c. 克隆 node_attachments。
		const attachmentsByOldId = store.listNodeAttachmentsForNodes(oldNodeIds);
		for (const [oldId, newId] of nodeIdMap) {
			for (const att of attachmentsByOldId.get(oldId) ?? []) {
				store.addNodeAttachment({
					storyId,
					nodeId: newId,
					mediaId: att.mediaId,
					kind: att.kind,
					mimeType: att.mimeType,
					filename: att.filename,
					caption: att.caption,
					createdAt: att.createdAt,
				});
			}
		}

		// 3d. 克隆非空 node_id 的 player_edits；显式跳过 node_id IS NULL 的故事级锁！
		const storyEdits = ports.playerEdits.listPlayerEdits(storyId);
		for (const edit of storyEdits) {
			if (edit.nodeId === null) continue;
			const mappedNodeId = nodeIdMap.get(edit.nodeId);
			if (mappedNodeId === undefined) continue;
			const remapped = remapPlayerEditRow(
				{ kind: edit.kind, target: edit.target },
				nodeIdMap,
			);
			ports.playerEdits.savePlayerEdit({
				storyId,
				nodeId: mappedNodeId,
				kind: edit.kind,
				target: String(remapped.target),
				value: edit.value,
				locked: edit.locked,
				disabled: edit.disabled,
				source: edit.source,
				note: edit.note,
			});
		}

		// 3e. 克隆 sandbox_storage 的 message 作用域键。
		const messageEntries = store.listSandboxStorage(storyId, "message");
		const occupiedKeys = new Set(messageEntries.map((entry) => entry.key));
		for (const entry of messageEntries) {
			if (entry.nodeId === null) continue;
			const mappedNodeId = nodeIdMap.get(entry.nodeId);
			if (mappedNodeId === undefined) continue;
			const nextKey = buildClonedMessageStorageKey(
				entry.key,
				entry.nodeId,
				mappedNodeId,
				occupiedKeys,
			);
			occupiedKeys.add(nextKey);
			store.setSandboxStorageItem(storyId, "message", nextKey, entry.value, {
				scopeKind: "message",
				nodeId: mappedNodeId,
				...(entry.scriptId === null ? {} : { scriptId: entry.scriptId }),
			});
		}

		// 3f. 克隆命名存档点 checkpoints（保留原分支存档点，同时为克隆节点补齐存档点）。
		const existingCheckpoints = parseRawCheckpoints(
			ports.stories.getStoryValue(storyId, CHECKPOINTS_KV_KEY),
		);
		if (Object.keys(existingCheckpoints).length > 0) {
			const nextCheckpoints = remapCheckpointRecords(
				existingCheckpoints,
				nodeIdMap,
				{ keepExisting: true },
			);
			if (
				Object.keys(nextCheckpoints).length !==
				Object.keys(existingCheckpoints).length
			) {
				ports.stories.setStoryValue(
					storyId,
					CHECKPOINTS_KV_KEY,
					serializeRawCheckpoints(nextCheckpoints),
				);
			}
		}

		// 4. 移动 head 指针到对应的新下游叶节点，并记录 edit 偏好。
		const desiredOldLeaf = input.activeLeafNodeId ?? prevHead?.id ?? target.id;
		const nextHeadId = nodeIdMap.get(desiredOldLeaf) ?? deepestCloned.id;
		const headNode = ports.nodes.setHead(storyId, nextHeadId, input.cas);
		ports.preferences.recordPreference({
			storyId,
			nodeId: newRoot.id,
			kind: "edit",
			payload: {
				beforeNodeId: target.id,
				afterNodeId: newRoot.id,
			},
			createdAt: nowIso,
		});

		const remappedNodeIds: Record<string, string> = {};
		for (const [oldId, newId] of nodeIdMap) {
			remappedNodeIds[oldId] = newId;
		}
		const headState = ports.nodes.getHeadState(storyId);
		return {
			rootNode: newRoot,
			headNode,
			clonedNodeCount: descendants.length,
			remappedNodeIds,
			headRevision: headState.headRevision,
			editRevision: store.getEditRevision(storyId),
		};
	});
}
