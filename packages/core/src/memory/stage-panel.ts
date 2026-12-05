import {
	DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD,
	type StagePanelEntityCardsWidget,
	type StagePanelInventoryListWidget,
	type StagePanelKvGridWidget,
	type StagePanelPayload,
	type StagePanelRelationListWidget,
	type StagePanelStatBarsWidget,
	type StagePanelTone,
	type StagePanelWidgetDefinition,
} from "../domain/stage-panel.js";
import {
	CODEX_ROLE_LABELS,
	OPEN_THREAD_STATUS_LABELS,
} from "../domain/world-codex.js";
import { type JsonValue, isJsonObject } from "../json.js";
import { readLedger } from "../ledger/read.js";
import type { StoryStore } from "../store/story-store.js";
import {
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerSegment,
} from "./ledger-labels.js";
import { collectBranchRelations, resolveCodexEntities } from "./world-codex.js";

export interface StagePanelStatBarItemView {
	readonly key: string;
	readonly label: string;
	readonly value: number;
	readonly max: number;
	readonly displayValue: string;
	readonly tone?: StagePanelTone;
}

export interface StagePanelKvItemView {
	readonly label: string;
	readonly value: string;
	readonly hint?: string;
}

export interface StagePanelEntityCardItemView {
	readonly id: string;
	readonly name: string;
	readonly role: string;
	readonly summary: string;
	readonly dynamicNow?: string | null;
}

export interface StagePanelInventoryItemView {
	readonly id: string;
	readonly name: string;
	readonly holder?: string;
	readonly location?: string;
	readonly detail?: string;
}

export interface StagePanelRelationItemView {
	readonly fromName: string;
	readonly toName: string;
	readonly label: string;
	readonly tension?: string;
}

export type StagePanelWidgetViewData =
	| {
			readonly id: string;
			readonly kind: "stat_bars";
			readonly title: string;
			readonly items: readonly StagePanelStatBarItemView[];
	  }
	| {
			readonly id: string;
			readonly kind: "kv_grid";
			readonly title: string;
			readonly items: readonly StagePanelKvItemView[];
	  }
	| {
			readonly id: string;
			readonly kind: "entity_cards";
			readonly title: string;
			readonly items: readonly StagePanelEntityCardItemView[];
	  }
	| {
			readonly id: string;
			readonly kind: "inventory_list";
			readonly title: string;
			readonly items: readonly StagePanelInventoryItemView[];
	  }
	| {
			readonly id: string;
			readonly kind: "relation_list";
			readonly title: string;
			readonly items: readonly StagePanelRelationItemView[];
	  };

export interface StagePanelSectionViewData {
	readonly id: string;
	readonly title: string;
	readonly widgets: readonly StagePanelWidgetViewData[];
}

export interface StagePanelRenderedView {
	readonly panelId: string;
	readonly title: string;
	readonly placement: "dock" | "stage_top";
	readonly sections: readonly StagePanelSectionViewData[];
}

const INTERNAL_KEY_PATTERN =
	/^(?:mvu|nodeid|raw|token|budget-dropped|missing-slot|condition-false|note_prompt|turnmode|replay_generation|branch_path_hash|needs_replay|exempt_replay|staging|committed|failed|deterministic|llm)$/i;

function isForbiddenSegment(segment: string): boolean {
	const trimmed = segment.trim();
	if (INTERNAL_KEY_PATTERN.test(trimmed)) return true;
	return trimmed
		.split(".")
		.some((part) => INTERNAL_KEY_PATTERN.test(part.trim()));
}

function normalizeLedgerPath(
	path: readonly string[] | undefined,
	fallback: readonly string[],
): string[] {
	const raw = path === undefined || path.length === 0 ? fallback : path;
	const [head, ...rest] = raw;
	if (head === "inventory") return ["item", ...rest];
	if (head === "actors") return ["character", ...rest];
	return [...raw];
}

function readLedgerAtPath(
	ledgerRoot: JsonValue | undefined,
	path: readonly string[],
): JsonValue | undefined {
	let current: JsonValue | undefined = ledgerRoot;
	for (const segment of path) {
		if (!isJsonObject(current)) return undefined;
		current = current[segment];
	}
	return current;
}

function readMergedAliasScopes(
	ledgerRoot: JsonValue | undefined,
	path: readonly string[],
): JsonValue | undefined {
	const head = path[0];
	const rest = path.slice(1);
	const candidateHeads: readonly string[] =
		head === "item" || head === "inventory"
			? ["item", "inventory"]
			: head === "character" || head === "actors"
				? ["character", "actors"]
				: head !== undefined
					? [head]
					: [];
	if (candidateHeads.length <= 1) {
		return readLedgerAtPath(ledgerRoot, path);
	}
	const merged: Record<string, JsonValue> = {};
	let foundScalar: JsonValue | undefined;
	let hasObject = false;
	for (const candidate of candidateHeads) {
		const slice = readLedgerAtPath(ledgerRoot, [candidate, ...rest]);
		if (slice === undefined) continue;
		if (isJsonObject(slice)) {
			hasObject = true;
			for (const [k, v] of Object.entries(slice)) {
				if (!Object.hasOwn(merged, k)) merged[k] = v;
			}
		} else if (foundScalar === undefined) {
			foundScalar = slice;
		}
	}
	if (hasObject) return merged;
	return foundScalar;
}

function formatDisplayScalar(value: JsonValue): string {
	const translated = translateLedgerDisplayValue(value);
	if (typeof translated === "string") return translated;
	if (typeof translated === "number" || typeof translated === "boolean") {
		return String(translated);
	}
	if (Array.isArray(value)) {
		return value
			.map((item) => String(translateLedgerDisplayValue(item)))
			.filter((text) => text.length > 0)
			.join("、");
	}
	return "";
}

function translatePathLabel(path: readonly string[]): string {
	return path
		.map((seg, idx) => {
			if (idx === 0) return translateLedgerSegment(seg);
			return translateLedgerField(seg);
		})
		.join(" · ");
}

function resolveNumericMetric(
	value: JsonValue,
): { readonly value: number; readonly max: number } | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		const max = value > 100 ? Math.max(100, Math.ceil(value)) : 100;
		return { value, max };
	}
	if (isJsonObject(value)) {
		const current =
			typeof value.current === "number"
				? value.current
				: typeof value.value === "number"
					? value.value
					: null;
		const max =
			typeof value.max === "number" && value.max > 0 ? value.max : 100;
		if (current !== null && Number.isFinite(current)) {
			return { value: current, max };
		}
	}
	return null;
}

function findValueByKeyPath(
	root: JsonValue | undefined,
	key: string,
): JsonValue | undefined {
	if (!isJsonObject(root)) return undefined;
	if (Object.hasOwn(root, key)) return root[key];
	const parts = key.split(".");
	if (parts.length > 1) {
		const direct = readLedgerAtPath(root, parts);
		if (direct !== undefined) return direct;
	}
	for (const child of Object.values(root)) {
		if (!isJsonObject(child)) continue;
		const nested = findValueByKeyPath(child, key);
		if (nested !== undefined) return nested;
	}
	return undefined;
}

function projectStatBars(
	widget: StagePanelStatBarsWidget,
	ledgerRoot: JsonValue | undefined,
): readonly StagePanelStatBarItemView[] {
	const path = normalizeLedgerPath(widget.path, ["character"]);
	const scope = readMergedAliasScopes(ledgerRoot, path);
	const items: StagePanelStatBarItemView[] = [];

	if (widget.bars.length > 0) {
		for (const bar of widget.bars) {
			if (isForbiddenSegment(bar.key)) continue;
			const rawVal = findValueByKeyPath(scope, bar.key);
			if (rawVal === undefined) continue;
			const metric = resolveNumericMetric(rawVal);
			if (metric === null) continue;
			let max = bar.max ?? metric.max;
			if (bar.maxKey !== undefined) {
				const maxRaw = findValueByKeyPath(scope, bar.maxKey);
				if (
					typeof maxRaw === "number" &&
					Number.isFinite(maxRaw) &&
					maxRaw > 0
				) {
					max = maxRaw;
				}
			}
			const clamped = Math.max(0, metric.value);
			items.push({
				key: bar.key,
				label: bar.label,
				value: clamped,
				max,
				displayValue: `${clamped} / ${max}`,
				...(bar.tone === undefined ? {} : { tone: bar.tone }),
			});
		}
		return items;
	}

	if (!isJsonObject(scope)) return items;
	for (const [subject, entry] of Object.entries(scope)) {
		if (isForbiddenSegment(subject)) continue;
		if (isJsonObject(entry)) {
			for (const [field, val] of Object.entries(entry)) {
				if (isForbiddenSegment(field)) continue;
				const metric = resolveNumericMetric(val);
				if (metric === null) continue;
				const fieldLabel = translateLedgerField(field);
				const label =
					fieldLabel === field
						? `${subject} · ${field}`
						: `${subject} · ${fieldLabel}`;
				items.push({
					key: `${subject}.${field}`,
					label,
					value: Math.max(0, metric.value),
					max: metric.max,
					displayValue: `${metric.value} / ${metric.max}`,
				});
			}
		} else {
			const metric = resolveNumericMetric(entry);
			if (metric === null) continue;
			const label = translateLedgerField(subject);
			items.push({
				key: subject,
				label,
				value: Math.max(0, metric.value),
				max: metric.max,
				displayValue: `${metric.value} / ${metric.max}`,
			});
		}
	}
	return items;
}

function flattenKvEntries(
	value: JsonValue | undefined,
	prefix: readonly string[],
	out: StagePanelKvItemView[],
	limit: number,
): void {
	if (out.length >= limit || value === undefined || value === null) return;
	if (!isJsonObject(value)) {
		const text = formatDisplayScalar(value);
		if (text.length === 0) return;
		const label = prefix.length === 0 ? "当前" : translatePathLabel(prefix);
		out.push({ label, value: text });
		return;
	}
	for (const [key, child] of Object.entries(value)) {
		if (out.length >= limit) break;
		if (isForbiddenSegment(key)) continue;
		flattenKvEntries(child, [...prefix, key], out, limit);
	}
}

function projectKvGrid(
	widget: StagePanelKvGridWidget,
	store: StoryStore,
	storyId: string,
	ledgerRoot: JsonValue | undefined,
): readonly StagePanelKvItemView[] {
	const limit = widget.maxItems ?? 16;
	if (widget.source === "codex_axioms") {
		return store
			.listWorldAxioms(storyId, { enabledOnly: true })
			.slice(0, limit)
			.map((axiom) => ({
				label: axiom.title,
				value: axiom.content,
			}));
	}
	if (widget.source === "codex_threads") {
		return store
			.listOpenThreads(storyId)
			.filter(
				(thread) => thread.status === "open" || thread.status === "advancing",
			)
			.slice(0, limit)
			.map((thread) => ({
				label: thread.title,
				value: OPEN_THREAD_STATUS_LABELS[thread.status],
			}));
	}
	const path = normalizeLedgerPath(widget.path, ["scene"]);
	const scope = readMergedAliasScopes(ledgerRoot, path);
	if (widget.fields !== undefined && widget.fields.length > 0) {
		const items: StagePanelKvItemView[] = [];
		for (const field of widget.fields) {
			if (isForbiddenSegment(field.key)) continue;
			const raw = findValueByKeyPath(scope, field.key);
			if (raw === undefined || raw === null) continue;
			const text = formatDisplayScalar(raw);
			if (text.length === 0) continue;
			items.push({ label: field.label, value: text });
			if (items.length >= limit) break;
		}
		return items;
	}
	const items: StagePanelKvItemView[] = [];
	flattenKvEntries(scope, [], items, limit);
	return items;
}

function projectEntityCards(
	widget: StagePanelEntityCardsWidget,
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	ledgerRoot: JsonValue | undefined,
): readonly StagePanelEntityCardItemView[] {
	const limit = widget.maxItems ?? 12;
	if (widget.source === "codex_entities") {
		const includeFallback = widget.includeFallback !== false;
		const entities = resolveCodexEntities(store, storyId, nodeId).filter(
			(item) =>
				(includeFallback || !item.isFallback) &&
				(widget.entityKind === undefined ||
					item.entity.kind === widget.entityKind),
		);
		return entities.slice(0, limit).map((item) => ({
			id: item.entity.id,
			name: item.entity.name,
			role: CODEX_ROLE_LABELS[item.roleInStory],
			summary: item.summary.trim() || item.publicProfile.trim() || "暂无简介",
			...(item.dynamicNow.trim().length > 0
				? { dynamicNow: item.dynamicNow.trim() }
				: {}),
		}));
	}
	const charScope = readMergedAliasScopes(ledgerRoot, ["character"]);
	if (!isJsonObject(charScope)) return [];
	const out: StagePanelEntityCardItemView[] = [];
	for (const [name, entry] of Object.entries(charScope)) {
		if (isForbiddenSegment(name)) continue;
		if (!isJsonObject(entry)) continue;
		const statusText =
			typeof entry.status === "string"
				? entry.status
				: typeof entry.identity === "string"
					? entry.identity
					: "";
		out.push({
			id: name,
			name,
			role: "在场人物",
			summary: statusText.length > 0 ? statusText : "当前在场",
		});
		if (out.length >= limit) break;
	}
	return out;
}

function projectInventoryList(
	widget: StagePanelInventoryListWidget,
	ledgerRoot: JsonValue | undefined,
): readonly StagePanelInventoryItemView[] {
	const path = normalizeLedgerPath(widget.path, ["item"]);
	const scope = readMergedAliasScopes(ledgerRoot, path);
	if (!isJsonObject(scope)) return [];
	const limit = widget.maxItems ?? 20;
	const out: StagePanelInventoryItemView[] = [];
	for (const [itemName, entry] of Object.entries(scope)) {
		if (isForbiddenSegment(itemName)) continue;
		if (isJsonObject(entry)) {
			const holder =
				typeof entry.holder === "string"
					? entry.holder
					: typeof entry.owner === "string"
						? entry.owner
						: undefined;
			if (widget.holderFilter !== undefined && holder !== widget.holderFilter) {
				continue;
			}
			const location =
				typeof entry.location === "string" ? entry.location : undefined;
			const details: string[] = [];
			for (const [k, v] of Object.entries(entry)) {
				if (
					k === "holder" ||
					k === "owner" ||
					k === "location" ||
					isForbiddenSegment(k)
				) {
					continue;
				}
				const text = formatDisplayScalar(v);
				if (text.length > 0) {
					details.push(`${translateLedgerField(k)}：${text}`);
				}
			}
			out.push({
				id: itemName,
				name: itemName,
				...(holder === undefined ? {} : { holder }),
				...(location === undefined ? {} : { location }),
				...(details.length > 0 ? { detail: details.join("；") } : {}),
			});
		} else {
			const detail = formatDisplayScalar(entry);
			out.push({
				id: itemName,
				name: itemName,
				...(detail.length > 0 ? { detail } : {}),
			});
		}
		if (out.length >= limit) break;
	}
	return out;
}

function projectRelationList(
	widget: StagePanelRelationListWidget,
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	ledgerRoot: JsonValue | undefined,
): readonly StagePanelRelationItemView[] {
	const limit = widget.maxItems ?? 16;
	if (widget.source === "codex_relations") {
		const entityNames = new Map(
			store
				.listEntities(storyId)
				.map((entity) => [entity.id, entity.name] as const),
		);
		const relations =
			nodeId === null
				? store.listEntityRelations(storyId)
				: collectBranchRelations(store, storyId, nodeId);
		return relations.slice(0, limit).map((rel) => ({
			fromName: entityNames.get(rel.sourceEntityId) ?? rel.sourceEntityId,
			toName: entityNames.get(rel.targetEntityId) ?? rel.targetEntityId,
			label: rel.relationType,
			...(rel.note.trim().length > 0 ? { tension: rel.note.trim() } : {}),
		}));
	}
	const relScope = readLedgerAtPath(ledgerRoot, ["relation"]);
	if (!isJsonObject(relScope)) return [];
	const out: StagePanelRelationItemView[] = [];
	for (const [pairKey, entry] of Object.entries(relScope)) {
		if (isForbiddenSegment(pairKey)) continue;
		if (isJsonObject(entry)) {
			const relType =
				typeof entry.type === "string"
					? entry.type
					: typeof entry.stage === "string"
						? entry.stage
						: "关系";
			const note =
				typeof entry.attitude === "string"
					? entry.attitude
					: typeof entry.note === "string"
						? entry.note
						: undefined;
			out.push({
				fromName: pairKey,
				toName: "对方",
				label: String(translateLedgerDisplayValue(relType)),
				...(note === undefined ? {} : { tension: note }),
			});
		} else {
			const text = formatDisplayScalar(entry);
			if (text.length > 0) {
				out.push({
					fromName: pairKey,
					toName: "关联",
					label: text,
				});
			}
		}
		if (out.length >= limit) break;
	}
	return out;
}

function projectWidget(
	widget: StagePanelWidgetDefinition,
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	ledgerRoot: JsonValue | undefined,
): StagePanelWidgetViewData {
	switch (widget.kind) {
		case "stat_bars":
			return {
				id: widget.id,
				kind: "stat_bars",
				title: widget.title,
				items: projectStatBars(widget, ledgerRoot),
			};
		case "kv_grid":
			return {
				id: widget.id,
				kind: "kv_grid",
				title: widget.title,
				items: projectKvGrid(widget, store, storyId, ledgerRoot),
			};
		case "entity_cards":
			return {
				id: widget.id,
				kind: "entity_cards",
				title: widget.title,
				items: projectEntityCards(widget, store, storyId, nodeId, ledgerRoot),
			};
		case "inventory_list":
			return {
				id: widget.id,
				kind: "inventory_list",
				title: widget.title,
				items: projectInventoryList(widget, ledgerRoot),
			};
		case "relation_list":
			return {
				id: widget.id,
				kind: "relation_list",
				title: widget.title,
				items: projectRelationList(widget, store, storyId, nodeId, ledgerRoot),
			};
	}
}

/**
 * 将 `stage-panel` 声明式定义只读投影为纯中文舞台面板视图（绑定 `world-codex` 与台账快照）。
 * 绝不执行 JS、绝不生成 HTML/iframe，并过滤所有内部英文 schema 键（I8 / I16 / I18 / G7）。
 */
export function resolveStoryStagePanels(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	definitions: readonly StagePanelPayload[] = [
		DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD,
	],
): readonly StagePanelRenderedView[] {
	const ledgerRoot = nodeId === null ? undefined : readLedger(store, nodeId);
	const sorted = [...definitions].sort(
		(left, right) => (left.priority ?? 0) - (right.priority ?? 0),
	);
	return sorted.map((panel) => ({
		panelId: panel.panelId,
		title: panel.title,
		placement: panel.placement ?? "dock",
		sections: panel.sections.map((section) => ({
			id: section.id,
			title: section.title,
			widgets: section.widgets.map((widget) =>
				projectWidget(widget, store, storyId, nodeId, ledgerRoot),
			),
		})),
	}));
}
