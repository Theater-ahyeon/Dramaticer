import type {
	DirectorPlanMergeResult,
	EventPoolUpsertResult,
	NewNpcAgendaInput,
	NpcAgendaUpsertResult,
	StoryStore,
} from "@dramaticer/core";
import {
	mergePlannedArcs,
	normalizeEntityName,
	parseDramaticerCardExtension,
} from "@dramaticer/core";
import type { StCharacterCard } from "./character-card.js";

export interface DramaticerExtensionImportOptions {
	/** 事件池的来源标记，默认 `card-extension`。 */
	readonly source?: string;
}

export interface DramaticerExtensionImportResult {
	readonly events: EventPoolUpsertResult;
	readonly npcAgendas: NpcAgendaUpsertResult;
	readonly bits: { readonly replaced: number };
	readonly rules: { readonly replaced: number };
	readonly arcs: DirectorPlanMergeResult;
	/** 卡带的默认蓝图：导入后写进故事级起点，已有条目整批替换。 */
	readonly blueprint: { readonly entries: number };
}

/**
 * 把卡的 `extensions.dramaticer` 导入事件池、NPC 议程与导演计划。NPC 名称或别名先
 * 解析成角色实体，找不到或对应多个实体都抛错；重复导入只更新内容，不产生重复行。
 */
export function importDramaticerExtension(
	store: StoryStore,
	storyId: string,
	card: StCharacterCard,
	_options: DramaticerExtensionImportOptions = {},
): DramaticerExtensionImportResult {
	if (!store.getStory(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const extension = parseDramaticerCardExtension(card.extensions.dramaticer);
	const agendaInputs: NewNpcAgendaInput[] = extension.npcAgendas.map(
		(agenda, index) => {
			if (normalizeEntityName(agenda.npc).length === 0) {
				throw new Error(
					`extensions.dramaticer.npcAgendas[${index}].npc 去掉标点与空白后为空`,
				);
			}
			const candidates = store
				.resolveEntities(agenda.npc, { storyId })
				.filter((entity) => entity.kind === "character");
			const [entity, ...rest] = candidates;
			if (entity === undefined) {
				throw new Error(
					`extensions.dramaticer.npcAgendas[${index}].npc 找不到角色实体：${agenda.npc}`,
				);
			}
			if (rest.length > 0) {
				throw new Error(
					`extensions.dramaticer.npcAgendas[${index}].npc 对应多个角色实体：${agenda.npc}`,
				);
			}
			return {
				storyId,
				entityId: entity.id,
				goal: agenda.goal,
				everyChapters: agenda.everyChapters,
				importance: agenda.importance,
			};
		},
	);

	return {
		events: { inserted: 0, updated: 0 },
		npcAgendas: store.upsertNpcAgendas(agendaInputs),
		bits: { replaced: 0 },
		rules: {
			replaced: store.replaceStoryRules({ storyId, rules: extension.rules }),
		},
		arcs: mergePlannedArcs(store, storyId, { arcs: extension.arcs }, "import"),
		blueprint: {
			entries: store.saveStoryBlueprintBaseline(storyId, extension.blueprint)
				.length,
		},
	};
}
