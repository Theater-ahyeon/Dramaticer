import type {
	CharacterKnowledge,
	KnowledgeCastEntry,
	KnowledgeView,
	StoryEntitiesView,
	StoryMemoryView,
} from "@dramaticer/protocol";

type Entity = StoryEntitiesView["entities"][number];
type MemoryStateItem = StoryMemoryView["state"][number];

export interface ActorKnowledgeProjection {
	readonly who: string;
	readonly castEntry: KnowledgeCastEntry | null;
	readonly knowledge: CharacterKnowledge | null;
}

export interface QuickCardStateField {
	readonly key: string;
	readonly label: string;
	readonly path: readonly string[];
	readonly value: unknown;
	readonly displayText: string;
	readonly locked: boolean;
}

export function normalizeActorKey(value: string): string {
	return value
		.normalize("NFKC")
		.replace(/[\p{P}\p{S}\s]+/gu, "")
		.toLowerCase();
}

function matchesActor(
	candidate: string,
	targetRaw: string,
	targetNorm: string,
): boolean {
	if (candidate === targetRaw) return true;
	if (targetNorm === "") return false;
	return normalizeActorKey(candidate) === targetNorm;
}

/**
 * 纯函数：从 `KnowledgeView` 中投影指定人物的认知边界与出场摘要（零网络、零 LLM）。
 * 供正文 `EntityQuickCard`（B1）与 `KnowledgePanel`（B2）共同消费。
 */
export function projectActorKnowledge(
	data: KnowledgeView | null,
	actorNameOrId: string,
): ActorKnowledgeProjection {
	const trimmed = actorNameOrId.trim();
	if (data === null || trimmed === "") {
		return { who: trimmed, castEntry: null, knowledge: null };
	}
	const norm = normalizeActorKey(trimmed);
	const castEntry =
		data.cast.find((entry) => entry.who === trimmed) ??
		data.cast.find((entry) => matchesActor(entry.who, trimmed, norm)) ??
		null;
	const selected = data.selected;
	const knowledge =
		selected !== null &&
		(matchesActor(selected.who, trimmed, norm) ||
			(castEntry !== null &&
				matchesActor(
					selected.who,
					castEntry.who,
					normalizeActorKey(castEntry.who),
				)))
			? selected
			: null;
	return {
		who: knowledge?.who ?? castEntry?.who ?? trimmed,
		castEntry,
		knowledge,
	};
}

const CHAR_FIELDS = [
	["location", "位置"],
	["outfit", "衣着"],
	["mood", "情绪"],
	["status", "状态"],
] as const;
const ITEM_FIELDS = [
	["holder", "持有者"],
	["location", "位置"],
	["origin", "来历"],
] as const;

export function matchesEntityIdentity(
	candidate: string,
	entity: Entity,
): boolean {
	if (candidate === entity.id || candidate === entity.name) return true;
	const n = normalizeActorKey(candidate);
	return (
		n !== "" &&
		(normalizeActorKey(entity.name) === n ||
			entity.aliases.some((a) => normalizeActorKey(a) === n))
	);
}

/** 提取实体在台账中的可编辑字段与当前状态（纯计算，供浮卡与单元测试使用）。 */
export function projectEntityQuickState(
	entity: Entity,
	stateItems: readonly MemoryStateItem[],
	formatValue: (item: MemoryStateItem) => string,
	localizeLabel: (field: string) => string,
): readonly QuickCardStateField[] {
	const ns = entity.kind === "item" ? "item" : "character";
	const byField = new Map<string, MemoryStateItem>();
	for (const item of stateItems) {
		if (
			item.path[0] === ns &&
			(matchesEntityIdentity(item.path[1] ?? "", entity) ||
				matchesEntityIdentity(item.owner, entity))
		) {
			const field = item.path.at(-1) ?? item.item;
			if (!byField.has(field)) byField.set(field, item);
		}
	}
	const specs =
		entity.kind === "item"
			? ITEM_FIELDS
			: entity.kind === "character" || entity.kind === "unknown"
				? CHAR_FIELDS
				: [];
	const out: QuickCardStateField[] = specs.map(([field, label]) => {
		const hit = byField.get(field);
		byField.delete(field);
		return {
			key: field,
			label,
			path: hit?.path ?? [ns, entity.name, field],
			value: hit?.value ?? "",
			displayText: hit ? formatValue(hit) : "",
			locked: hit?.locked === true,
		};
	});
	for (const [field, hit] of byField) {
		out.push({
			key: field,
			label: localizeLabel(hit.itemLabel ?? field),
			path: hit.path,
			value: hit.value,
			displayText: formatValue(hit),
			locked: hit.locked,
		});
	}
	return out;
}
