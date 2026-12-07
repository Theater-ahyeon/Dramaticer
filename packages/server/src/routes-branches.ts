// server 路由：只读双分支 / 双存档点差异对比（0-LLM，复用 getPathToNode 与 getStateSnapshot）。
import type { ServerResponse } from "node:http";
import {
	type JsonObject,
	type JsonValue,
	type StoryStore,
	type TimelineNode,
	isJsonObject,
	readStoryCheckpoints,
} from "@dramaticer/core";
import type {
	BranchCompareFloorNode,
	BranchCompareSide,
	BranchCompareView,
	BranchStateDiffItem,
	BranchStateUnchangedItem,
	StoryCheckpointView,
} from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import {
	fieldError,
	requireMethod,
	requireStory,
	requireStoryNode,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const EXCERPT_MAX_CHARS = 140;
const MAX_FLOORS_PER_SIDE = 120;
const MAX_UNCHANGED_ITEMS = 200;

/** 对比结构化台账时自动屏蔽的内部/时间戳/元数据字段名。 */
const IGNORED_META_KEYS: ReadonlySet<string> = new Set([
	"_meta",
	"_updatedAt",
	"_createdAt",
	"_nodeId",
	"_source",
	"_revision",
	"_hash",
	"_internal",
	"computedAt",
	"updatedAt",
	"createdAt",
	"lastUpdatedAt",
	"lastModifiedAt",
	"replayGeneration",
]);

interface FlattenedLeaf {
	readonly key: string;
	readonly path: readonly string[];
	readonly namespace: string;
	readonly value: JsonValue;
}

/** 屏蔽以 `$`、`__` 开头或命中内部元数据白名单的字段。 */
export function isIgnoredStateMetaKey(key: string): boolean {
	return (
		key.startsWith("$") || key.startsWith("__") || IGNORED_META_KEYS.has(key)
	);
}

function stripIgnoredMeta(value: JsonValue): JsonValue {
	if (Array.isArray(value)) return value.map(stripIgnoredMeta);
	if (!isJsonObject(value)) return value;
	const out: Record<string, JsonValue> = {};
	for (const key of Object.keys(value)) {
		if (isIgnoredStateMetaKey(key)) continue;
		const child = value[key];
		if (child !== undefined) out[key] = stripIgnoredMeta(child);
	}
	return out;
}

function flattenStateLeaves(
	root: JsonObject,
): ReadonlyMap<string, FlattenedLeaf> {
	const map = new Map<string, FlattenedLeaf>();
	const visit = (obj: JsonObject, prefix: readonly string[]): void => {
		for (const key of Object.keys(obj)) {
			if (isIgnoredStateMetaKey(key)) continue;
			const child = obj[key];
			if (child === undefined) continue;
			const nextPath = [...prefix, key];
			if (isJsonObject(child)) {
				visit(child, nextPath);
				continue;
			}
			map.set(JSON.stringify(nextPath), {
				key: nextPath.join("."),
				path: nextPath,
				namespace: nextPath[0] ?? "",
				value: stripIgnoredMeta(child),
			});
		}
	};
	visit(root, []);
	return map;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
	const minLen = Math.min(a.length, b.length);
	for (let i = 0; i < minLen; i += 1) {
		const left = a[i] ?? "";
		const right = b[i] ?? "";
		if (left !== right) return left < right ? -1 : 1;
	}
	return a.length - b.length;
}

function jsonValuesEqual(a: JsonValue, b: JsonValue): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, idx) => {
				const other = b[idx];
				return other !== undefined && jsonValuesEqual(item, other);
			})
		);
	}
	if (!isJsonObject(a) || !isJsonObject(b)) return false;
	const keysA = Object.keys(a);
	if (keysA.length !== Object.keys(b).length) return false;
	return keysA.every((key) => {
		if (!Object.hasOwn(b, key)) return false;
		const av = a[key];
		const bv = b[key];
		return av !== undefined && bv !== undefined && jsonValuesEqual(av, bv);
	});
}

/** 计算两份结构化台账快照的确定性字段差异（自动屏蔽无关元数据）。 */
export function diffStructuredStates(
	leftState: JsonObject,
	rightState: JsonObject,
): {
	readonly stateDiffs: readonly BranchStateDiffItem[];
	readonly unchangedStates: readonly BranchStateUnchangedItem[];
	readonly stateSummary: BranchCompareView["stateSummary"];
} {
	const leftLeaves = flattenStateLeaves(leftState);
	const rightLeaves = flattenStateLeaves(rightState);
	const keys = [...new Set([...leftLeaves.keys(), ...rightLeaves.keys()])];
	const sorted = keys
		.map((k) => {
			const left = leftLeaves.get(k);
			const right = rightLeaves.get(k);
			return { left, right, meta: (left ?? right) as FlattenedLeaf };
		})
		.sort((a, b) => comparePaths(a.meta.path, b.meta.path));

	const stateDiffs: BranchStateDiffItem[] = [];
	const unchangedStates: BranchStateUnchangedItem[] = [];
	let added = 0;
	let removed = 0;
	let changed = 0;
	let unchangedKeys = 0;

	for (const { left, right, meta } of sorted) {
		const base = {
			key: meta.key,
			path: meta.path,
			namespace: meta.namespace,
		};
		if (left === undefined && right !== undefined) {
			added += 1;
			stateDiffs.push({ ...base, kind: "added", rightValue: right.value });
		} else if (left !== undefined && right === undefined) {
			removed += 1;
			stateDiffs.push({ ...base, kind: "removed", leftValue: left.value });
		} else if (left !== undefined && right !== undefined) {
			if (!jsonValuesEqual(left.value, right.value)) {
				changed += 1;
				stateDiffs.push({
					...base,
					kind: "changed",
					leftValue: left.value,
					rightValue: right.value,
				});
			} else {
				unchangedKeys += 1;
				if (unchangedStates.length < MAX_UNCHANGED_ITEMS) {
					unchangedStates.push({ ...base, value: left.value });
				}
			}
		}
	}
	return {
		stateDiffs,
		unchangedStates,
		stateSummary: {
			total: stateDiffs.length,
			added,
			removed,
			changed,
			unchangedKeys,
		},
	};
}

function makeExcerpt(raw: string): string {
	const text = raw.replace(/\s+/g, " ").trim();
	return text.length <= EXCERPT_MAX_CHARS
		? text
		: `${text.slice(0, EXCERPT_MAX_CHARS - 1)}…`;
}

function toCompareFloorNode(
	node: TimelineNode,
	floorNo: number,
	checkpoints: Readonly<Record<string, StoryCheckpointView>>,
): BranchCompareFloorNode {
	const cp = checkpoints[node.id];
	return {
		nodeId: node.id,
		floorNo,
		role: node.role,
		excerpt: makeExcerpt(node.raw),
		charCount: node.raw.length,
		createdAt: node.createdAt,
		...(cp ? { checkpointLabel: cp.label } : {}),
	};
}

function buildBranchSide(
	path: readonly TimelineNode[],
	lcaIndex: number,
	checkpoints: Readonly<Record<string, StoryCheckpointView>>,
): BranchCompareSide {
	const target = path[path.length - 1] as TimelineNode;
	const targetCp = checkpoints[target.id];
	const diverged = path.slice(lcaIndex + 1);
	const totalChars = diverged.reduce((sum, node) => sum + node.raw.length, 0);
	const truncatedFloors = Math.max(0, diverged.length - MAX_FLOORS_PER_SIDE);
	const visible =
		truncatedFloors > 0 ? diverged.slice(truncatedFloors) : diverged;
	const startFloorNo = lcaIndex + 2 + truncatedFloors;
	return {
		targetNodeId: target.id,
		targetFloorNo: path.length,
		targetRole: target.role,
		targetExcerpt: makeExcerpt(target.raw),
		...(targetCp ? { checkpointLabel: targetCp.label } : {}),
		divergedSteps: diverged.length,
		totalChars,
		floors: visible.map((n, i) =>
			toCompareFloorNode(n, startFloorNo + i, checkpoints),
		),
		...(truncatedFloors > 0 ? { truncatedFloors } : {}),
	};
}

/** 复用 `getPathToNode` 与 `getStateSnapshot` 计算双分支 LCA、分叉剧情摘要与台账差异。 */
export function computeBranchComparison(
	store: StoryStore,
	storyId: string,
	leftNodeId: string,
	rightNodeId: string,
): BranchCompareView {
	const leftPath = store.getPathToNode(leftNodeId);
	const rightPath = store.getPathToNode(rightNodeId);
	const leftSnap = store.getStateSnapshot(leftNodeId);
	const rightSnap = store.getStateSnapshot(rightNodeId);
	const checkpoints = readStoryCheckpoints(store, storyId);

	let commonLen = 0;
	const maxCommon = Math.min(leftPath.length, rightPath.length);
	while (
		commonLen < maxCommon &&
		leftPath[commonLen]?.id === rightPath[commonLen]?.id
	) {
		commonLen += 1;
	}
	const lcaIndex = commonLen - 1;
	const lcaNode = lcaIndex >= 0 ? leftPath[lcaIndex] : undefined;
	const diff = diffStructuredStates(leftSnap.state, rightSnap.state);
	return {
		storyId,
		leftNodeId,
		rightNodeId,
		lca: lcaNode
			? toCompareFloorNode(lcaNode, lcaIndex + 1, checkpoints)
			: null,
		leftBranch: buildBranchSide(leftPath, lcaIndex, checkpoints),
		rightBranch: buildBranchSide(rightPath, lcaIndex, checkpoints),
		stateDiffs: diff.stateDiffs,
		unchangedStates: diff.unchangedStates,
		stateSummary: diff.stateSummary,
	};
}

/** 处理只读双分支对比路由：`GET /api/stories/:id/branches/compare?left=&right=`。 */
export function handleBranchesRoute(
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
	url: URL,
): boolean {
	const [, , third, fourth] = parts;
	if (third !== "branches" || parts.length !== 4 || fourth !== "compare") {
		return false;
	}
	requireMethod(method, ["GET"]);
	requireStory(options.store, storyId);
	const left = url.searchParams.get("left")?.trim() ?? "";
	if (!left) throw fieldError("left", "缺少对比参数 left");
	const right = url.searchParams.get("right")?.trim() ?? "";
	if (!right) throw fieldError("right", "缺少对比参数 right");
	requireStoryNode(options.store, storyId, left);
	requireStoryNode(options.store, storyId, right);

	const response: BranchCompareView = computeBranchComparison(
		options.store,
		storyId,
		left,
		right,
	);
	sendJson(res, 200, response);
	return true;
}
