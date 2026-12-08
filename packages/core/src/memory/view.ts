import { randomUUID } from "node:crypto";
import type { MemoryEventsUowPort } from "../domain/ports.js";
import type {
	SceneBoundary,
	SceneInformedVia,
} from "../domain/scene-records.js";
import {
	editState,
	readEffectiveEdits,
	stateTargetOf,
} from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import { type JsonValue, isJsonObject } from "../json.js";
import { userWillStableId } from "../ledger/user-will.js";
import type { StoryStore } from "../store/story-store.js";
import type { StateDiff } from "../timeline.js";
import { readAllPathEvents } from "./epistemic.js";
import {
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerOwner,
} from "./ledger-labels.js";
import {
	NON_STATE_NAMESPACES,
	REFLECTION_EVENT_SOURCE,
	indexPath,
	requireAnchor,
	show,
} from "./view-shared.js";

export * from "./epistemic.js";
export * from "./view-context.js";
export { REFLECTION_EVENT_SOURCE } from "./view-shared.js";
export * from "./view-wiki.js";

/**
 * 记忆页与停靠栏读的视图。记录只追加；状态、秘密、百科页面都是从记录与
 * 台账算出来的投影，再叠上玩家在当前路径上的修改。
 */

export interface MemoryRecord {
	readonly id: string;
	/** event 来自自动记录，fact 来自结算写入台账的事实，reflection 是章末反思。 */
	readonly kind: "event" | "fact" | "reflection";
	readonly nodeId: string;
	readonly floorNo: number;
	readonly text: string;
	readonly entities: readonly string[];
	readonly storyTime: string | null;
	readonly importance: number | null;
	/** 逐字出处；旧记录没有。 */
	readonly quote: string | null;
	readonly source: string;
}

export interface MemoryStateVersion {
	readonly value: JsonValue | null;
	readonly nodeId: string;
	readonly floorNo: number;
	readonly source: string;
}

export interface MemoryStateItem {
	readonly target: string;
	readonly path: readonly string[];
	readonly owner: string;
	readonly item: string;
	readonly ownerLabel?: string;
	readonly itemLabel?: string;
	readonly valueLabel?: JsonValue;
	readonly value: JsonValue;
	readonly nodeId: string;
	readonly floorNo: number;
	readonly source: string;
	readonly locked: boolean;
	readonly history: readonly MemoryStateVersion[];
}

export interface MemoryTimelineScene {
	readonly id: string;
	readonly startNodeId: string;
	readonly boundary: SceneBoundary;
	readonly title: string;
	readonly floors: number;
	readonly startFloorNo?: number | null;
	readonly endFloorNo?: number | null;
	readonly chapterNo?: number;
	readonly summary: string;
	readonly present: readonly string[];
	readonly changes: readonly string[];
	readonly cluesOpened: readonly {
		readonly id: string;
		readonly text: string;
		readonly sourceNodeId: string | null;
	}[];
	readonly cluesClosed: readonly {
		readonly id: string;
		readonly text: string;
		readonly sourceNodeId: string | null;
	}[];
	readonly informed: readonly {
		readonly who: string;
		readonly factId: string;
		readonly factText: string;
		readonly via: SceneInformedVia;
		readonly sourceNodeId: string | null;
	}[];
	readonly locked: boolean;
}

export interface MemoryPref {
	readonly id: string;
	readonly text: string;
	readonly kind: string;
	readonly origin: string;
	readonly disabled: boolean;
	readonly locked: boolean;
}

const formatPathPrefix = (path: readonly string[]): string => {
	const owner = translateLedgerOwner(path);
	const field = translateLedgerField(path.at(-1) ?? "");
	return path.length > 1 ? `${owner} · ${field}` : owner;
};

/** 当前路径上的全部记录：自动记录的事件、结算写下的事实、章末反思。 */
export function readMemoryRecords(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
	limit = 400,
): MemoryRecord[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const { floorOf } = indexPath(store, anchor);
	const quotes = store.getMemoryEventQuotes(storyId);
	const records: MemoryRecord[] = store
		.getEventsForPath(anchor, { limit: 1000 })
		.map((e) => ({
			id: e.id,
			kind: e.source === REFLECTION_EVENT_SOURCE ? "reflection" : "event",
			nodeId: e.sourceNodeId,
			floorNo: floorOf.get(e.sourceNodeId) ?? 0,
			text: e.text,
			entities: e.participants,
			storyTime: e.storyTime,
			importance: e.importance,
			quote: quotes.get(e.id) ?? null,
			source: e.source,
		}));
	for (const diff of store.getStateDiffsAlongPath(anchor)) {
		if (NON_STATE_NAMESPACES.has(diff.path[0] ?? "")) continue;
		const prefix = formatPathPrefix(diff.path);
		records.push({
			id: `fact:${diff.id}`,
			kind: "fact",
			nodeId: diff.nodeId,
			floorNo: floorOf.get(diff.nodeId) ?? 0,
			text:
				diff.op === "delete"
					? `${prefix}：不再成立`
					: `${prefix}：${show(translateLedgerDisplayValue(diff.value))}`,
			entities: diff.path.slice(1, 2),
			storyTime: diff.storyTime?.start ?? null,
			importance: null,
			quote: null,
			source: diff.source,
		});
	}
	records.sort((a, b) => a.floorNo - b.floorNo);
	return records.slice(-limit);
}

/** 追加一条章末反思；与其他记录一样不可改、不可删。 */
export function appendReflectionRecord(
	store: Pick<MemoryEventsUowPort, "getEventsForPath" | "insertMemoryEvents">,
	storyId: string,
	nodeId: string,
	text: string,
): void {
	const trimmed = text.trim();
	if (trimmed.length === 0) return;
	store.insertMemoryEvents([
		{
			id: randomUUID(),
			storyId,
			sourceNodeId: nodeId,
			ordinal: 1000 + store.getEventsForPath(nodeId, { limit: 1000 }).length,
			participants: [],
			knowers: [],
			importance: 0.8,
			text: trimmed,
			source: REFLECTION_EVENT_SOURCE,
		},
	]);
}

/** 状态：每个键取当前路径上的最新值，历史按先后列出。 */
export function readMemoryState(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): MemoryStateItem[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const { floorOf } = indexPath(store, anchor);
	const edits = readEffectiveEdits(store, storyId, anchor, "state");
	const byKey = new Map<string, StateDiff[]>();
	for (const diff of store.getStateDiffsAlongPath(anchor)) {
		if (NON_STATE_NAMESPACES.has(diff.path[0] ?? "")) continue;
		const key = stateTargetOf(diff.path);
		const list = byKey.get(key);
		if (list === undefined) byKey.set(key, [diff]);
		else list.push(diff);
	}
	const items: MemoryStateItem[] = [];
	for (const [target, diffs] of byKey) {
		const latest = diffs.at(-1);
		if (latest === undefined || latest.op === "delete") continue;
		const { path } = latest;
		const field = path.at(-1) ?? "";
		items.push({
			target,
			path,
			owner: path.slice(0, -1).join(" · ") || (path[0] ?? ""),
			item: field,
			ownerLabel: translateLedgerOwner(path),
			itemLabel: translateLedgerField(field),
			valueLabel: translateLedgerDisplayValue(latest.value) as JsonValue,
			value: latest.value as JsonValue,
			nodeId: latest.nodeId,
			floorNo: floorOf.get(latest.nodeId) ?? 0,
			source: latest.source,
			locked: edits.get(target)?.locked === true,
			history: diffs.map((d) => ({
				value: d.op === "delete" ? null : (d.value as JsonValue),
				nodeId: d.nodeId,
				floorNo: floorOf.get(d.nodeId) ?? 0,
				source: d.source,
			})),
		});
	}
	return items.sort((a, b) =>
		a.owner === b.owner
			? a.item.localeCompare(b.item)
			: a.owner.localeCompare(b.owner),
	);
}

/** 时间线：当前路径上每一场的摘要；玩家改过的摘要以修改为准。 */
/** 时间线：当前路径上每一场的可导航场次脊柱；玩家改过的摘要以修改为准。 */
export function readMemoryTimeline(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): MemoryTimelineScene[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const archives = store.listSceneArchivesAlongPath(anchor);
	if (archives.length === 0) return [];
	const { floorOf } = indexPath(store, anchor);
	const edits = readEffectiveEdits(store, storyId, anchor, "summary");
	const reviewFloors = store
		.listDirectorChapterReviewsAlongPath(anchor)
		.flatMap((r) => {
			const no = floorOf.get(r.nodeId);
			return no === undefined ? [] : [no];
		});
	const hasClues = archives.some(
		(a) => a.cluesOpened.length > 0 || a.cluesClosed.length > 0,
	);
	const hasInformed = archives.some((a) => a.informed.length > 0);
	const summaryOf = (archive: (typeof archives)[number]): string => {
		const edit = edits.get(archive.endNodeId);
		return isJsonObject(edit?.value)
			? str(edit.value.text, archive.summary)
			: archive.summary;
	};
	const summaries = new Map(
		archives.map((a) => [a.endNodeId, summaryOf(a)] as const),
	);
	const pathNodes =
		hasClues || hasInformed ? store.getPathToNode(anchor).map((n) => n.id) : [];
	const pathNodeIds = new Set(pathNodes);
	const positionOf = new Map(pathNodes.map((id, index) => [id, index]));
	const snapshotState =
		hasClues || hasInformed ? store.getStateSnapshot(anchor).state : null;
	const clues =
		isJsonObject(snapshotState) && isJsonObject(snapshotState.clue)
			? snapshotState.clue
			: null;
	const knowledgeTexts = new Map<string, Map<string, string>>();
	if (isJsonObject(snapshotState) && isJsonObject(snapshotState.knowledge)) {
		for (const [who, known] of Object.entries(snapshotState.knowledge)) {
			if (!isJsonObject(known)) continue;
			const byFact = new Map<string, string>();
			for (const fact of Object.values(known)) {
				if (
					isJsonObject(fact) &&
					typeof fact.factId === "string" &&
					typeof fact.text === "string"
				) {
					byFact.set(fact.factId, fact.text);
				}
			}
			knowledgeTexts.set(normalizeEntityName(who), byFact);
		}
	}
	const eventFacts = hasInformed
		? new Map(
				readAllPathEvents(store, anchor).map(
					(event) =>
						[
							event.id,
							{ text: event.text, sourceNodeId: event.sourceNodeId },
						] as const,
				),
			)
		: new Map<string, { text: string; sourceNodeId: string }>();
	const clueWriteNode = new Map<string, string>();
	if (hasClues) {
		for (const diff of store.getStateDiffsAlongPath(anchor)) {
			if (
				diff.op !== "set" ||
				diff.path[0] !== "clue" ||
				diff.path.length !== 3
			) {
				continue;
			}
			const id = diff.path[1];
			const field = diff.path[2];
			if (typeof id !== "string" || typeof field !== "string") continue;
			if (field === "openedAt") clueWriteNode.set(`${id}:opened`, diff.nodeId);
			else if (field === "status" && diff.value === "fulfilled") {
				clueWriteNode.set(`${id}:closed`, diff.nodeId);
			}
		}
	}
	const readClue = (
		id: string,
		kind: "opened" | "closed",
		archive: (typeof archives)[number],
	) => {
		if (clues === null) return null;
		const entry = clues[id];
		const from = positionOf.get(archive.startNodeId);
		const to = positionOf.get(archive.endNodeId);
		const written = clueWriteNode.get(`${id}:${kind}`);
		const legacy = isJsonObject(entry)
			? kind === "opened"
				? entry.openedAt
				: entry.updatedAt
			: null;
		const candidate =
			written ??
			(typeof legacy === "string" && pathNodeIds.has(legacy) ? legacy : null);
		const at = candidate === null ? undefined : positionOf.get(candidate);
		return {
			id,
			text:
				isJsonObject(entry) && typeof entry.text === "string" ? entry.text : id,
			sourceNodeId:
				at !== undefined &&
				from !== undefined &&
				to !== undefined &&
				at >= from &&
				at <= to
					? candidate
					: null,
		};
	};
	return archives.map((archive, pos) => {
		const edit = edits.get(archive.endNodeId);
		const startFloorNo = floorOf.get(archive.startNodeId) ?? null;
		const endFloorNo = floorOf.get(archive.endNodeId) ?? null;
		const ref = startFloorNo ?? endFloorNo ?? 0;
		return {
			id: archive.endNodeId,
			startNodeId: archive.startNodeId,
			boundary: archive.boundary,
			title: `第 ${pos + 1} 场`,
			floors: archive.floorCount,
			startFloorNo,
			endFloorNo,
			chapterNo: 1 + reviewFloors.filter((f) => f < ref).length,
			summary: summaryOf(archive),
			present: archive.present,
			changes: archive.stateChanges.map(
				(c) =>
					`${formatPathPrefix(c.path)}：${String(translateLedgerDisplayValue(c.change))}`,
			),
			cluesOpened: archive.cluesOpened
				.map((id) => readClue(id, "opened", archive))
				.filter((clue) => clue !== null),
			cluesClosed: archive.cluesClosed
				.map((id) => readClue(id, "closed", archive))
				.filter((clue) => clue !== null),
			informed: archive.informed.map((entry) => {
				const eventFact = eventFacts.get(entry.factId);
				const sourceNodeId = pathNodeIds.has(entry.factId)
					? entry.factId
					: eventFact !== undefined && pathNodeIds.has(eventFact.sourceNodeId)
						? eventFact.sourceNodeId
						: null;
				return {
					who: entry.who,
					factId: entry.factId,
					factText:
						knowledgeTexts
							.get(normalizeEntityName(entry.who))
							?.get(entry.factId) ??
						summaries.get(entry.factId) ??
						eventFact?.text ??
						entry.factId,
					via: entry.via,
					sourceNodeId,
				};
			}),
			locked: edit?.locked === true,
		};
	});
}

const USER_WILL_KIND_LABELS: Readonly<Record<string, string>> = {
	preference: "你的偏好",
	boundary: "你的底线",
	correction: "你纠正过",
};

const str = (v: unknown, fallback = ""): string =>
	typeof v === "string" ? v : fallback;

const readWillTable = (store: StoryStore, anchor: string) => {
	const state = store.getStateSnapshot(anchor).state;
	return isJsonObject(state.userWill) ? state.userWill : null;
};

/** 偏好：台账里的用户意志；停用的条目从台账移除，但留在修改表里可以恢复。 */
export function readMemoryPrefs(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): MemoryPref[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const { floorOf } = indexPath(store, anchor);
	const prefs: MemoryPref[] = [];
	const active = new Set<string>();
	const edits = readEffectiveEdits(store, storyId, anchor, "pref");
	for (const [id, entry] of Object.entries(
		readWillTable(store, anchor) ?? {},
	)) {
		if (!isJsonObject(entry) || typeof entry.text !== "string") continue;
		active.add(id);
		const floor =
			typeof entry.sourceNodeId === "string"
				? floorOf.get(entry.sourceNodeId)
				: undefined;
		const kind = str(entry.kind, "correction");
		prefs.push({
			id,
			text: entry.text,
			kind,
			origin: `${USER_WILL_KIND_LABELS[kind] ?? "偏好"}${floor === undefined ? "" : ` · 第 ${floor} 楼`}`,
			disabled: false,
			locked: edits.get(id)?.locked === true,
		});
	}
	for (const [target, edit] of edits) {
		if (
			active.has(target) ||
			!edit.disabled ||
			!isJsonObject(edit.value) ||
			typeof edit.value.text !== "string"
		) {
			continue;
		}
		prefs.push({
			id: target,
			text: edit.value.text,
			kind: str(edit.value.kind, "correction"),
			origin: "已停用",
			disabled: true,
			locked: edit.locked,
		});
	}
	return prefs;
}

/** 加一条、改一条、停用或恢复一条偏好。偏好始终带入上下文，所以直接写台账。 */
export function writeMemoryPref(
	store: StoryStore,
	storyId: string,
	input: { id?: string; text?: string; disabled?: boolean },
): void {
	const anchor = store.getHead(storyId)?.id ?? null;
	if (anchor === null) throw new Error("故事还没有楼层，无法记录偏好");
	const wills = readWillTable(store, anchor) ?? {};
	const id = input.id ?? userWillStableId(input.text ?? "");
	const stored =
		wills[id] ??
		readEffectiveEdits(store, storyId, anchor, "pref").get(id)?.value;
	const base = isJsonObject(stored) ? stored : null;
	const text = (input.text ?? str(base?.text)).trim();
	if (text.length === 0) throw new Error("偏好不能为空");
	const value = {
		kind: str(base?.kind, "correction"),
		text,
		sourceNodeId: str(base?.sourceNodeId, anchor),
		createdAt: str(base?.createdAt, new Date().toISOString()),
	};
	const disabled = input.disabled === true;
	editState(store, storyId, anchor, ["userWill", id], disabled ? null : value);
	store.savePlayerEdit({
		storyId,
		nodeId: anchor,
		kind: "pref",
		target: id,
		value,
		locked: true,
		disabled,
	});
}
