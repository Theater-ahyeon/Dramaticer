import type {
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
} from "../context/assembler.js";
import { readEffectiveLore } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import type { ImportAuditInjectionRule } from "../memory/import-audit.js";
import { readMigratedLoreEntries } from "../memory/lore-migrate.js";
import {
	type LoreEntry,
	type LorePrefilter,
	loreEntryContentKey,
	loreEntryMatchScore,
} from "../memory/lore.js";
import { readStoryFeatureState } from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";

export interface LoreSlotProviderOptions {
	/** 世界书段占用的 token 上限，默认 800。 */
	readonly tokenLimit?: number;
	readonly tokenEstimator?: TokenEstimator;
}

export const DEFAULT_LORE_TOKEN_LIMIT = 800;

interface SelectedLoreLine {
	readonly id: string;
	/** 每轮都注入的常驻集合；超出预算时先删命中条目。 */
	readonly base: boolean;
	readonly line: string;
	readonly tokens: number;
}

export interface LoreInjectionRole {
	/** 每轮都注入的行；`index` 只带标题与关键词。 */
	readonly base: "full" | "index" | null;
	/** 命中当前楼层时是否再注入一条。 */
	readonly matched: boolean;
}

/**
 * 一条世界书条目在本轮的注入方式。没有分型记录的条目（不是从导入来的）与
 * 原样模式都按导入时的常驻标记处理；升级模式按生效类型决定，已转成初始记忆
 * 的条目只按命中注入。
 */
export function resolveLoreInjectionRole(
	entry: LoreEntry,
	mode: "upgrade" | "raw",
	rule: ImportAuditInjectionRule | undefined,
	options: { readonly style?: boolean } = {},
): LoreInjectionRole {
	if (rule?.memory === true) return { base: null, matched: true };
	if (rule === undefined || mode === "raw") {
		return entry.constant
			? { base: "full", matched: false }
			: { base: null, matched: true };
	}
	switch (rule.kind) {
		case "common":
			return { base: "full", matched: false };
		case "entity":
			return { base: "index", matched: true };
		case "rule":
			return { base: null, matched: true };
		case "writing":
			return options.style === true
				? { base: "full", matched: false }
				: { base: null, matched: false };
		default:
			return { base: null, matched: false };
	}
}

function loreInjectionPrefix(
	mode: "upgrade" | "raw",
	rule: ImportAuditInjectionRule | undefined,
	base: boolean,
): string {
	if (!base) {
		if (rule?.memory === true) return "【记忆】";
		if (mode === "upgrade" && rule !== undefined) {
			if (rule.kind === "entity") return "【实体】";
			if (rule.kind === "rule") return "【规则】";
		}
		return "【检索】";
	}
	if (mode === "upgrade" && rule !== undefined) {
		if (rule.kind === "writing") return "【文风】";
		return rule.kind === "entity" ? "【索引】" : "【常识】";
	}
	return "【常驻】";
}

function lastIndexWhere<T>(
	items: readonly T[],
	predicate: (item: T) => boolean,
): number {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index];
		if (item !== undefined && predicate(item)) return index;
	}
	return -1;
}

function readLorePrefilterForRequest(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): LorePrefilter | null {
	const node = store.getNode(nodeId);
	if (!node) throw new Error(`楼层节点不存在：${nodeId}`);
	if (node.storyId !== storyId) {
		throw new Error(`楼层节点 ${nodeId} 属于另一个故事 ${node.storyId}`);
	}
	const own = store.getLorePrefilter(nodeId);
	if (own !== null) return own;
	if (node.parentId === null) return null;
	const parent = store.getLorePrefilter(node.parentId);
	return parent !== null && parent.storyId === storyId ? parent : null;
}

type LoreProviderScope = "all" | "constant" | "dynamic";

function createScopedLoreSlotProvider(
	store: StoryStore,
	scope: LoreProviderScope,
	options: LoreSlotProviderOptions = {},
): ContextSlotProvider {
	const tokenLimit = options.tokenLimit ?? DEFAULT_LORE_TOKEN_LIMIT;
	if (!Number.isInteger(tokenLimit) || tokenLimit < 1) {
		throw new Error("世界书槽位的 token 上限必须是正整数");
	}
	const estimator = options.tokenEstimator ?? createTokenEstimator();
	const header =
		scope === "constant"
			? "常驻世界书条目："
			: scope === "dynamic"
				? "动态命中世界书条目："
				: "世界书条目：";
	const packKeyPrefix =
		scope === "constant"
			? "lore_constant"
			: scope === "dynamic"
				? "lore_dynamic"
				: "lore";

	return {
		packKey: `${packKeyPrefix}:${tokenLimit}`,
		provide(request): ContextSlotContent | null {
			const nodeId = request.nodeId;
			let normalizedQuery = "";
			if (nodeId !== null) {
				const node = store.getNode(nodeId);
				if (!node) throw new Error(`楼层节点不存在：${nodeId}`);
				if (node.storyId !== request.storyId) {
					throw new Error(`楼层节点 ${nodeId} 属于另一个故事 ${node.storyId}`);
				}
				if (scope !== "constant") {
					normalizedQuery = normalizeEntityName(node.raw);
				}
			}
			const migratedMap = readMigratedLoreEntries(store, request.storyId);
			const entries = readEffectiveLore(store, request.storyId, nodeId).filter(
				(entry) => !Object.hasOwn(migratedMap, entry.id),
			);
			if (entries.length === 0) return null;

			const mode = store.getStorySettings(request.storyId).importMode;
			const style =
				readStoryFeatureState(store, request.storyId, request.featureOverrides)
					.values.style === true;
			const rules = new Map(
				store
					.listImportAuditInjectionRules(request.storyId)
					.map((rule) => [rule.source, rule] as const),
			);
			const roles = new Map(
				entries.map((entry) => {
					const rule = rules.get(entry.source);
					return [
						entry.id,
						{
							rule,
							role: resolveLoreInjectionRole(entry, mode, rule, { style }),
						},
					] as const;
				}),
			);

			const selected: SelectedLoreLine[] = [];
			const selectedByEntryId = new Map<string, number>();
			const seenEntities = new Set<string>();
			const seenContents = new Set<string>();

			if (scope === "all" || scope === "constant") {
				for (const entry of entries) {
					const resolved = roles.get(entry.id);
					if (resolved === undefined || resolved.role.base === null) continue;
					if (entry.entityId !== null) {
						if (seenEntities.has(entry.entityId)) continue;
						seenEntities.add(entry.entityId);
					}
					const contentKey = loreEntryContentKey(entry);
					if (seenContents.has(contentKey)) continue;
					seenContents.add(contentKey);
					const prefix = loreInjectionPrefix(mode, resolved.rule, true);
					const body =
						resolved.role.base === "index"
							? entry.keywords.length === 0
								? entry.name
								: `${entry.name}：${entry.keywords.join("、")}`
							: `${entry.name}：${entry.content}`;
					const line = `${prefix}${body}`;
					selectedByEntryId.set(entry.id, selected.length);
					selected.push({
						id: entry.id,
						base: true,
						line,
						tokens: estimator(line),
					});
				}
			}

			if (scope === "all" || scope === "dynamic") {
				const prefilter =
					nodeId === null
						? null
						: readLorePrefilterForRequest(store, request.storyId, nodeId);
				const matchedEntries: LoreEntry[] = [];
				if (prefilter !== null) {
					const byId = new Map(
						entries.map((entry) => [entry.id, entry] as const),
					);
					for (const id of prefilter.entryIds) {
						const entry = byId.get(id);
						if (entry === undefined) continue;
						if (!(roles.get(entry.id)?.role.matched ?? false)) continue;
						matchedEntries.push(entry);
					}
				} else {
					const scored: { entry: LoreEntry; score: number }[] = [];
					for (const entry of entries) {
						if (!(roles.get(entry.id)?.role.matched ?? false)) continue;
						let entityAliases: readonly string[] = [];
						if (entry.entityId !== null) {
							const entity = store.getEntity(entry.entityId);
							if (!entity) {
								throw new Error(
									`世界书条目 ${entry.id} 关联的实体不存在：${entry.entityId}`,
								);
							}
							entityAliases = entity.aliases;
						}
						const score = loreEntryMatchScore(
							entry,
							normalizedQuery,
							entityAliases,
						);
						if (score > 0) scored.push({ entry, score });
					}
					scored.sort((left, right) => right.score - left.score);
					matchedEntries.push(...scored.map((match) => match.entry));
				}

				for (const entry of matchedEntries) {
					const resolved = roles.get(entry.id);
					if (resolved === undefined) continue;
					const prefix = loreInjectionPrefix(mode, resolved.rule, false);
					const line = `${prefix}${entry.name}：${entry.content}`;
					const existing = selectedByEntryId.get(entry.id);
					if (existing !== undefined) {
						selected[existing] = {
							id: entry.id,
							base: true,
							line,
							tokens: estimator(line),
						};
						continue;
					}
					if (entry.entityId !== null) {
						if (seenEntities.has(entry.entityId)) continue;
						seenEntities.add(entry.entityId);
					}
					const contentKey = loreEntryContentKey(entry);
					if (seenContents.has(contentKey)) continue;
					seenContents.add(contentKey);
					selected.push({
						id: entry.id,
						base: false,
						line,
						tokens: estimator(line),
					});
				}
			}

			if (selected.length === 0) return null;

			let total = estimator(header);
			for (const item of selected) total += item.tokens;
			while (total > tokenLimit) {
				let index = lastIndexWhere(selected, (item) => !item.base);
				if (index < 0) index = selected.length - 1;
				if (index < 0) break;
				total -= selected[index]?.tokens ?? 0;
				selected.splice(index, 1);
			}
			if (selected.length === 0) return null;

			const baseKept = selected.filter((item) => item.base).length;
			const retrievedKept = selected.length - baseKept;
			const modeTag =
				rules.size === 0 ? "" : mode === "raw" ? "原样 " : "升级 ";
			const entryById = new Map(
				entries.map((entry) => [entry.id, entry] as const),
			);
			const items: ContextTraceItem[] = [];
			for (const item of selected) {
				const entry = entryById.get(item.id);
				if (entry === undefined) continue;
				items.push({
					label: item.line,
					tokens: item.tokens,
					source: { kind: "lore", id: entry.id, name: entry.name },
				});
			}
			const source =
				scope === "constant"
					? `lore_constant:${modeTag}常驻 ${baseKept} 条`
					: scope === "dynamic"
						? `lore_dynamic:${modeTag}检索 ${retrievedKept} 条`
						: `lore:${modeTag}常驻 ${baseKept} 条、检索 ${retrievedKept} 条`;
			return {
				messages: [
					{
						role: "system",
						content: [header, ...selected.map((item) => item.line)].join("\n"),
					},
				],
				source,
				references: {
					loreEntryIds: selected.map((item) => item.id),
				},
				items,
			};
		},
	};
}

/** 仅注入常驻/基础世界书条目，严格位于冷前缀（history 之前），不受动态检索影响。 */
export function createLoreConstantSlotProvider(
	store: StoryStore,
	options: LoreSlotProviderOptions = {},
): ContextSlotProvider {
	return createScopedLoreSlotProvider(store, "constant", options);
}

/** 仅注入关键词/条件动态命中的世界书条目，位于热尾缀（history 之后），保冷前缀零变动。 */
export function createLoreDynamicSlotProvider(
	store: StoryStore,
	options: LoreSlotProviderOptions = {},
): ContextSlotProvider {
	return createScopedLoreSlotProvider(store, "dynamic", options);
}

/** 兼容量身定制模板的合并世界书槽位；默认模板已拆分为 lore_constant 与 lore_dynamic。 */
export function createLoreSlotProvider(
	store: StoryStore,
	options: LoreSlotProviderOptions = {},
): ContextSlotProvider {
	return createScopedLoreSlotProvider(store, "all", options);
}
