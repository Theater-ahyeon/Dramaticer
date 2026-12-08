import { readEffectiveEdits, stateTargetOf } from "../edits/index.js";
import { type JsonValue, isJsonObject } from "../json.js";
import { readSceneSegments } from "../ledger/scenes.js";
import type { StoryStore } from "../store/story-store.js";
import { readAllPathEvents } from "./epistemic.js";
import { indexPath, requireAnchor } from "./view-shared.js";
import { readMemoryState } from "./view.js";

/** 状态列表中的一条事实；target 与路径均以 `/` 连接，匹配时逐段完全相等，label 使用台账可读名称。 */
export interface EvidenceItem {
	readonly target: string;
	readonly path: readonly string[];
	readonly label: string;
	readonly value: JsonValue;
	readonly floorNo: number;
}

/** 当前路径上的一次状态写入或删除，按楼层升序，保留完整历史。 */
export interface EvidenceVersion {
	readonly nodeId: string;
	readonly floorNo: number;
	readonly op: "set" | "delete";
	readonly value: JsonValue | null;
	readonly reason: string | null;
	readonly source: string;
}

export interface EvidenceRelated {
	readonly id: string;
	readonly text: string;
	readonly nodeId: string;
	readonly floorNo: number;
}

export interface EvidenceEdit {
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly text: string;
	readonly locked: boolean;
}

export interface EvidenceDetail {
	readonly path: readonly string[];
	readonly label: string;
	readonly current: {
		readonly value: JsonValue;
		readonly nodeId: string;
		readonly floorNo: number;
	};
	readonly quote: {
		readonly text: string;
		readonly nodeId: string;
		readonly floorNo: number;
	} | null;
	readonly history: readonly EvidenceVersion[];
	readonly related: readonly EvidenceRelated[];
	readonly edits: readonly EvidenceEdit[];
}

export interface EvidenceView {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly items: readonly EvidenceItem[];
	readonly selected: EvidenceDetail | null;
}

function samePath(left: readonly string[], right: readonly string[]): boolean {
	return (
		left.length === right.length &&
		left.every((part, index) => part === right[index])
	);
}

/** 从状态台账、场记与事件投影事证；同场事件按来源楼层属于当前事实来源场次筛选。 */
export function readEvidenceView(
	store: StoryStore,
	storyId: string,
	nodeId?: string | null,
	target?: string | null,
): EvidenceView {
	const anchor = requireAnchor(store, storyId, nodeId ?? null);
	const state = readMemoryState(store, storyId, anchor);
	const items = state.map((item) => ({
		target: item.path.join("/"),
		path: item.path,
		label: [item.ownerLabel, item.itemLabel].filter(Boolean).join(" · "),
		value: item.value,
		floorNo: item.floorNo,
	}));
	const base = { storyId, nodeId: anchor, items };
	if (anchor === null || target === undefined || target === null) {
		return { ...base, selected: null };
	}
	const item = state.find((entry) => entry.path.join("/") === target);
	if (item === undefined) return { ...base, selected: null };

	const { floorOf } = indexPath(store, anchor);
	const history: EvidenceVersion[] = store
		.getStateDiffsAlongPath(anchor)
		.filter((diff) => samePath(diff.path, item.path))
		.sort(
			(left, right) =>
				(floorOf.get(left.nodeId) ?? 0) - (floorOf.get(right.nodeId) ?? 0),
		)
		.map((diff) => ({
			nodeId: diff.nodeId,
			floorNo: floorOf.get(diff.nodeId) ?? 0,
			op: diff.op,
			value: diff.op === "delete" ? null : (diff.value as JsonValue),
			reason: diff.reason,
			source: diff.source,
		}));
	const lastSet = history.findLast((version) => version.op === "set");
	const quotedState =
		lastSet === undefined
			? undefined
			: store
					.getSceneLog(lastSet.nodeId)
					?.states.find((entry) => samePath(entry.path, item.path));
	const quote =
		lastSet !== undefined && quotedState !== undefined
			? {
					text: quotedState.sourceQuote,
					nodeId: lastSet.nodeId,
					floorNo: lastSet.floorNo,
				}
			: null;

	const scene = readSceneSegments(store, anchor).find((segment) =>
		segment.floorIds.includes(item.nodeId),
	);
	const sceneFloors = new Set(scene?.floorIds ?? []);
	const related = readAllPathEvents(store, anchor)
		.filter((event) => sceneFloors.has(event.sourceNodeId))
		.sort(
			(left, right) =>
				(floorOf.get(left.sourceNodeId) ?? 0) -
				(floorOf.get(right.sourceNodeId) ?? 0),
		)
		.map((event) => ({
			id: event.id,
			text: event.text,
			nodeId: event.sourceNodeId,
			floorNo: floorOf.get(event.sourceNodeId) ?? 0,
		}));
	const edits = [
		...readEffectiveEdits(store, storyId, anchor, "state").values(),
	]
		.filter((edit) => stateTargetOf(item.path) === edit.target)
		.map((edit) => ({
			nodeId: edit.nodeId,
			floorNo: edit.nodeId === null ? null : (floorOf.get(edit.nodeId) ?? null),
			text: isJsonObject(edit.value)
				? JSON.stringify(edit.value)
				: String(edit.value),
			locked: edit.locked,
		}));
	return {
		...base,
		selected: {
			path: item.path,
			label: [item.ownerLabel, item.itemLabel].filter(Boolean).join(" · "),
			current: {
				value: item.value,
				nodeId: item.nodeId,
				floorNo: item.floorNo,
			},
			quote,
			history,
			related,
			edits,
		},
	};
}
