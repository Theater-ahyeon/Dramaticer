import type { DirectorLine } from "../domain/director-lines.js";
import type { StoryStore } from "../store/story-store.js";
import { readMemorySecrets } from "./epistemic.js";
import { indexPath, requireAnchor } from "./view-shared.js";
import { readMemoryState } from "./view.js";

export interface StructuralCompareSide {
	readonly nodeId: string;
	readonly floorNo: number | null;
}

/** 一条状态差异；某侧没有该路径时为 null。 */
export interface StructuralStateDiff {
	readonly path: readonly string[];
	readonly label: string;
	readonly a: unknown;
	readonly b: unknown;
}

/** 一条剧情线差异；文本为格式化后的「谁想要什么，阻碍是什么」。 */
export interface StructuralLineDiff {
	readonly id: string;
	readonly a: DirectorLine | null;
	readonly b: DirectorLine | null;
}

/** 一条秘密的知情范围差异；某侧没有该秘密时为 null。 */
export interface StructuralSecretDiff {
	readonly id: string;
	readonly text: string;
	readonly a: readonly string[] | null;
	readonly b: readonly string[] | null;
}

export interface StructuralCompareView {
	readonly storyId: string;
	readonly a: StructuralCompareSide;
	readonly b: StructuralCompareSide;
	/** 两支的最近共同祖先；没有共同祖先时为 null。 */
	readonly ancestor: StructuralCompareSide | null;
	readonly state: readonly StructuralStateDiff[];
	readonly lines: readonly StructuralLineDiff[];
	readonly secrets: readonly StructuralSecretDiff[];
}

function sameJson(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 对照两个楼层各自路径上的结构化后果：状态、剧情线、知情范围。
 * 只比较既有事实，不预测尚未生成的后续内容；纯派生、不写数据。
 */
export function readStructuralCompare(
	store: StoryStore,
	storyId: string,
	aNodeId: string,
	bNodeId: string,
): StructuralCompareView {
	const a =
		store.getNode(aNodeId) === null
			? null
			: requireAnchor(store, storyId, aNodeId);
	const b =
		store.getNode(bNodeId) === null
			? null
			: requireAnchor(store, storyId, bNodeId);
	const side = (
		nodeId: string,
		anchor: string | null,
	): StructuralCompareSide => ({
		nodeId,
		floorNo:
			anchor === null
				? null
				: (indexPath(store, anchor).floorOf.get(anchor) ?? null),
	});
	const empty: StructuralCompareView = {
		storyId,
		a: side(aNodeId, a),
		b: side(bNodeId, b),
		ancestor: null,
		state: [],
		lines: [],
		secrets: [],
	};
	if (a === null || b === null) return empty;

	const pathA = store.getPathToNode(a).map((node) => node.id);
	const pathB = store.getPathToNode(b).map((node) => node.id);
	let common = 0;
	while (
		common < pathA.length &&
		common < pathB.length &&
		pathA[common] === pathB[common]
	) {
		common += 1;
	}
	const ancestorId = common === 0 ? null : (pathA[common - 1] ?? null);
	const ancestor =
		ancestorId === null
			? null
			: {
					nodeId: ancestorId,
					floorNo: indexPath(store, a).floorOf.get(ancestorId) ?? null,
				};

	const stateA = new Map(
		readMemoryState(store, storyId, a).map((item) => [
			item.path.join("/"),
			item,
		]),
	);
	const stateB = new Map(
		readMemoryState(store, storyId, b).map((item) => [
			item.path.join("/"),
			item,
		]),
	);
	const state: StructuralStateDiff[] = [];
	for (const key of [...new Set([...stateA.keys(), ...stateB.keys()])].sort()) {
		const left = stateA.get(key);
		const right = stateB.get(key);
		if (
			left !== undefined &&
			right !== undefined &&
			sameJson(left.value, right.value)
		) {
			continue;
		}
		const sample = left ?? right;
		state.push({
			path: sample?.path ?? key.split("/"),
			label:
				sample === undefined
					? key
					: `${sample.ownerLabel ?? sample.owner} · ${sample.itemLabel ?? sample.item}`,
			a: left === undefined ? null : left.value,
			b: right === undefined ? null : right.value,
		});
	}

	const linesA = new Map(
		store.readDirectorLineStates(a).map((s) => [s.line.id, s.line]),
	);
	const linesB = new Map(
		store.readDirectorLineStates(b).map((s) => [s.line.id, s.line]),
	);
	const lines: StructuralLineDiff[] = [];
	for (const id of [...new Set([...linesA.keys(), ...linesB.keys()])].sort()) {
		const left = linesA.get(id) ?? null;
		const right = linesB.get(id) ?? null;
		if (sameJson(left, right)) continue;
		lines.push({ id, a: left, b: right });
	}

	const secretsA = new Map(
		readMemorySecrets(store, storyId, a, { allEvents: true }).map((s) => [
			s.id,
			s,
		]),
	);
	const secretsB = new Map(
		readMemorySecrets(store, storyId, b, { allEvents: true }).map((s) => [
			s.id,
			s,
		]),
	);
	const secrets: StructuralSecretDiff[] = [];
	for (const id of [
		...new Set([...secretsA.keys(), ...secretsB.keys()]),
	].sort()) {
		const left = secretsA.get(id);
		const right = secretsB.get(id);
		const knowersA = left === undefined ? null : [...left.knowers].sort();
		const knowersB = right === undefined ? null : [...right.knowers].sort();
		if (
			left !== undefined &&
			right !== undefined &&
			left.text === right.text &&
			sameJson(knowersA, knowersB)
		) {
			continue;
		}
		secrets.push({
			id,
			text: (left ?? right)?.text ?? id,
			a: knowersA,
			b: knowersB,
		});
	}

	return {
		storyId,
		a: side(aNodeId, a),
		b: side(bNodeId, b),
		ancestor,
		state,
		lines,
		secrets,
	};
}
