import { randomUUID } from "node:crypto";
import type { MemoryEventsUowPort } from "../domain/ports.js";
import {
	editState,
	readEffectiveEdits,
	stateTargetOf,
} from "../edits/index.js";
import { type JsonValue, isJsonObject } from "../json.js";
import { userWillStableId } from "../ledger/user-will.js";
import type { StoryStore } from "../store/story-store.js";
import type { StateDiff } from "../timeline.js";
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

export { REFLECTION_EVENT_SOURCE } from "./view-shared.js";
export {
	type ContextBreakdownCategory,
	type ContextBreakdownItem,
	readContextBreakdown,
} from "./view-context.js";
export {
	type MemorySecret,
	collectPositiveBeliefLines,
	formatKnowerOnlySecretLine,
	readMemorySecrets,
} from "./epistemic.js";
export {
	type WikiPage,
	type WikiStatement,
	type WikiStatementEdit,
	compileWikiPage,
	compileWikiPages,
	editWikiStatement,
} from "./view-wiki.js";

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
	readonly title: string;
	readonly floors: number;
	readonly summary: string;
	readonly present: readonly string[];
	readonly changes: readonly string[];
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

/** 当前路径上的全部记录：自动记录的事件、结算写下的事实、章末反思。 */
export function readMemoryRecords(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
	limit = 400,
): MemoryRecord[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const index = indexPath(store, anchor);
	const quotes = store.getMemoryEventQuotes(storyId);
	const records: MemoryRecord[] = [];
	for (const event of store.getEventsForPath(anchor, { limit: 1000 })) {
		records.push({
			id: event.id,
			kind: event.source === REFLECTION_EVENT_SOURCE ? "reflection" : "event",
			nodeId: event.sourceNodeId,
			floorNo: index.floorOf.get(event.sourceNodeId) ?? 0,
			text: event.text,
			entities: event.participants,
			storyTime: event.storyTime,
			importance: event.importance,
			quote: quotes.get(event.id) ?? null,
			source: event.source,
		});
	}
	for (const diff of store.getStateDiffsAlongPath(anchor)) {
		if (NON_STATE_NAMESPACES.has(diff.path[0] ?? "")) continue;
		const owner = translateLedgerOwner(diff.path);
		const field = translateLedgerField(diff.path[diff.path.length - 1] ?? "");
		const prefix = diff.path.length > 1 ? `${owner} · ${field}` : owner;
		const displayValue = translateLedgerDisplayValue(diff.value);
		records.push({
			id: `fact:${diff.id}`,
			kind: "fact",
			nodeId: diff.nodeId,
			floorNo: index.floorOf.get(diff.nodeId) ?? 0,
			text:
				diff.op === "delete"
					? `${prefix}：不再成立`
					: `${prefix}：${show(displayValue)}`,
			entities: diff.path.slice(1, 2),
			storyTime: diff.storyTime?.start ?? null,
			importance: null,
			quote: null,
			source: diff.source,
		});
	}
	records.sort((left, right) => left.floorNo - right.floorNo);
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
	const index = indexPath(store, anchor);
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
		const latest = diffs[diffs.length - 1];
		if (latest === undefined || latest.op === "delete") continue;
		const path = latest.path;
		items.push({
			target,
			path,
			owner: path.slice(0, -1).join(" · ") || (path[0] ?? ""),
			item: path[path.length - 1] ?? "",
			ownerLabel: translateLedgerOwner(path),
			itemLabel: translateLedgerField(path[path.length - 1] ?? ""),
			valueLabel: translateLedgerDisplayValue(latest.value) as JsonValue,
			value: latest.value as JsonValue,
			nodeId: latest.nodeId,
			floorNo: index.floorOf.get(latest.nodeId) ?? 0,
			source: latest.source,
			locked: edits.get(target)?.locked === true,
			history: diffs.map((diff) => ({
				value: diff.op === "delete" ? null : (diff.value as JsonValue),
				nodeId: diff.nodeId,
				floorNo: index.floorOf.get(diff.nodeId) ?? 0,
				source: diff.source,
			})),
		});
	}
	items.sort((left, right) =>
		left.owner === right.owner
			? left.item.localeCompare(right.item)
			: left.owner.localeCompare(right.owner),
	);
	return items;
}

/** 时间线：当前路径上每一场的摘要；玩家改过的摘要以修改为准。 */
export function readMemoryTimeline(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): MemoryTimelineScene[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const edits = readEffectiveEdits(store, storyId, anchor, "summary");
	return store.listSceneArchivesAlongPath(anchor).map((archive, position) => {
		const edit = edits.get(archive.endNodeId);
		const override =
			isJsonObject(edit?.value) && typeof edit.value.text === "string"
				? edit.value.text
				: null;
		return {
			id: archive.endNodeId,
			title: `第 ${position + 1} 场`,
			floors: archive.floorCount,
			summary: override ?? archive.summary,
			present: archive.present,
			changes: archive.stateChanges.map((change) => {
				const owner = translateLedgerOwner(change.path);
				const field = translateLedgerField(
					change.path[change.path.length - 1] ?? "",
				);
				const prefix = change.path.length > 1 ? `${owner} · ${field}` : owner;
				const changeText = String(translateLedgerDisplayValue(change.change));
				return `${prefix}：${changeText}`;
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

/** 偏好：台账里的用户意志；停用的条目从台账移除，但留在修改表里可以恢复。 */
export function readMemoryPrefs(
	store: StoryStore,
	storyId: string,
	nodeId: string | null = null,
): MemoryPref[] {
	const anchor = requireAnchor(store, storyId, nodeId);
	if (anchor === null) return [];
	const index = indexPath(store, anchor);
	const prefs: MemoryPref[] = [];
	const active = new Set<string>();
	const edits = readEffectiveEdits(store, storyId, anchor, "pref");
	const state = store.getStateSnapshot(anchor).state as unknown;
	const wills = isJsonObject(state) ? state.userWill : undefined;
	if (isJsonObject(wills)) {
		for (const [id, entry] of Object.entries(wills)) {
			if (!isJsonObject(entry) || typeof entry.text !== "string") continue;
			active.add(id);
			const floor =
				typeof entry.sourceNodeId === "string"
					? index.floorOf.get(entry.sourceNodeId)
					: undefined;
			const kind = typeof entry.kind === "string" ? entry.kind : "correction";
			prefs.push({
				id,
				text: entry.text,
				kind,
				origin: `${USER_WILL_KIND_LABELS[kind] ?? "偏好"}${floor === undefined ? "" : ` · 第 ${floor} 楼`}`,
				disabled: false,
				locked: edits.get(id)?.locked === true,
			});
		}
	}
	for (const [target, edit] of edits) {
		if (active.has(target) || !edit.disabled || !isJsonObject(edit.value))
			continue;
		if (typeof edit.value.text !== "string") continue;
		prefs.push({
			id: target,
			text: edit.value.text,
			kind:
				typeof edit.value.kind === "string" ? edit.value.kind : "correction",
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
	const state = store.getStateSnapshot(anchor).state as unknown;
	const wills =
		isJsonObject(state) && isJsonObject(state.userWill) ? state.userWill : {};
	const previous = readEffectiveEdits(store, storyId, anchor, "pref");
	const id = input.id ?? userWillStableId(input.text ?? "");
	const stored = isJsonObject(wills[id])
		? wills[id]
		: (previous.get(id)?.value ?? null);
	const base = isJsonObject(stored) ? stored : null;
	const text = input.text ?? (typeof base?.text === "string" ? base.text : "");
	if (text.trim().length === 0) throw new Error("偏好不能为空");
	const value = {
		kind: typeof base?.kind === "string" ? base.kind : "correction",
		text: text.trim(),
		sourceNodeId:
			typeof base?.sourceNodeId === "string" ? base.sourceNodeId : anchor,
		createdAt:
			typeof base?.createdAt === "string"
				? base.createdAt
				: new Date().toISOString(),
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
