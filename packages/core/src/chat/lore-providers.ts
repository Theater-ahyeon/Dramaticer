import type {
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
} from "../context/assembler.js";
import type { LoreLibraryEntry } from "../domain/assets.js";
import { readEffectiveLore } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import type { ImportAuditInjectionRule } from "../memory/import-audit.js";
import { readLoreRouting } from "../memory/lore-migrate.js";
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
	/** 原生图谱按本轮输入激活动态条目，不让父节点旧预筛替代本轮关键词。 */
	readonly inheritParentPrefilter?: boolean;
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

type LoreProviderScope = "all" | "constant" | "dynamic";

interface BoundLibraryCandidate {
	readonly entry: LoreEntry;
	readonly raw: LoreLibraryEntry;
	readonly linkPriority: number;
	readonly libraryName: string;
}

function escapeRegExpLiteral(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchLibraryKeyword(
	rawText: string,
	normalizedText: string,
	keyword: string,
	options: { readonly caseSensitive: boolean; readonly wholeWord: boolean },
): boolean {
	const trimmed = keyword.trim();
	if (trimmed.length === 0) return false;
	if (options.wholeWord && /^[\w\s-]+$/.test(trimmed)) {
		const flags = options.caseSensitive ? "" : "i";
		return new RegExp(`\\b${escapeRegExpLiteral(trimmed)}\\b`, flags).test(
			rawText,
		);
	}
	if (options.caseSensitive) {
		return rawText.includes(trimmed);
	}
	const needle = normalizeEntityName(trimmed);
	return needle.length > 0 && normalizedText.includes(needle);
}

function scoreBoundLibraryEntry(
	candidate: BoundLibraryCandidate,
	rawText: string,
	normalizedText: string,
): number {
	const { raw } = candidate;
	const matchOpts = {
		caseSensitive: raw.caseSensitive,
		wholeWord: raw.wholeWord,
	};
	let primaryHits = 0;
	for (const kw of raw.keywords) {
		if (matchLibraryKeyword(rawText, normalizedText, kw, matchOpts)) {
			primaryHits += 1;
		}
	}
	if (primaryHits === 0) return 0;

	const secondary = raw.secondaryKeywords.filter((k) => k.trim().length > 0);
	if (secondary.length > 0) {
		let secHits = 0;
		for (const kw of secondary) {
			if (matchLibraryKeyword(rawText, normalizedText, kw, matchOpts)) {
				secHits += 1;
			}
		}
		if (raw.keywordLogic === "any" && secHits === 0) return 0;
		if (raw.keywordLogic === "and" && secHits < secondary.length) return 0;
		if (raw.keywordLogic === "not" && secHits > 0) return 0;
		if (raw.keywordLogic === "not_all" && secHits === secondary.length)
			return 0;
	}
	return candidate.linkPriority * 10_000 + raw.priority * 10 + primaryHits;
}

function loadBoundLibraryCandidates(
	store: StoryStore,
	storyId: string,
): readonly BoundLibraryCandidate[] {
	if (
		typeof store.listLoreLibraryLinks !== "function" ||
		typeof store.listLoreLibraries !== "function"
	) {
		return [];
	}
	const links = store
		.listLoreLibraryLinks(storyId)
		.filter((link) => link.enabled);
	if (links.length === 0) return [];
	const librariesById = new Map(
		store.listLoreLibraries().map((lib) => [lib.id, lib] as const),
	);
	const out: BoundLibraryCandidate[] = [];
	for (const link of links) {
		const library = librariesById.get(link.libraryId);
		if (library === undefined) continue;
		const orderedEntries = library.entries
			.map((raw, index) => ({ raw, index }))
			.filter(
				({ raw }) =>
					raw.enabled && raw.probability > 0 && raw.content.trim().length > 0,
			)
			.sort(
				(left, right) =>
					right.raw.priority - left.raw.priority || left.index - right.index,
			);
		for (const { raw } of orderedEntries) {
			const isConstant =
				raw.ext.constant === true ||
				raw.keywords.every((k) => k.trim().length === 0);
			out.push({
				entry: {
					id: `lib:${library.id}:${raw.id}`,
					storyId,
					name: raw.name,
					keywords: raw.keywords,
					content: raw.content,
					constant: isConstant,
					entityId: null,
					source: `lore-library:${library.id}`,
					createdAt: library.createdAt,
				},
				raw,
				linkPriority: link.priority,
				libraryName: library.name,
			});
		}
	}
	return out;
}

function resolveLibraryScanText(
	store: StoryStore,
	nodeId: string,
	baseRaw: string,
	scanDepth: number | null,
	pathCache: { nodes: readonly { readonly raw: string }[] | null },
): string {
	if (scanDepth === null || scanDepth <= 1) return baseRaw;
	if (pathCache.nodes === null) {
		pathCache.nodes = store.getPathToNode(nodeId);
	}
	return pathCache.nodes
		.slice(-scanDepth)
		.map((item) => item.raw)
		.join("\n");
}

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
			let prefilter: LorePrefilter | null = null;
			let rawQuery = "";
			let normalizedQuery = "";
			if (nodeId !== null) {
				const node = store.getNode(nodeId);
				if (!node) throw new Error(`楼层节点不存在：${nodeId}`);
				if (node.storyId !== request.storyId) {
					throw new Error(`楼层节点 ${nodeId} 属于另一个故事 ${node.storyId}`);
				}
				if (scope !== "constant") {
					rawQuery = node.raw;
					normalizedQuery = normalizeEntityName(node.raw);
					prefilter = store.getLorePrefilter(nodeId);
					if (
						!prefilter &&
						node.parentId !== null &&
						options.inheritParentPrefilter !== false
					) {
						const parent = store.getLorePrefilter(node.parentId);
						if (parent?.storyId === request.storyId) prefilter = parent;
					}
				}
			}
			const { migrated, conditional } = readLoreRouting(store, request.storyId);
			const storyEntries: LoreEntry[] = [];
			for (const entry of readEffectiveLore(store, request.storyId, nodeId)) {
				if (conditional.has(entry.id)) {
					// 旧实体别名可能包含其他条目的关键词，按当前副本独立匹配。
					storyEntries.push({ ...entry, entityId: null });
				} else if (!Object.hasOwn(migrated, entry.id)) {
					storyEntries.push(entry);
				}
			}
			const boundLibraryCandidates = loadBoundLibraryCandidates(
				store,
				request.storyId,
			);
			const entries: LoreEntry[] = [
				...storyEntries,
				...boundLibraryCandidates.map((item) => item.entry),
			];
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
					const effective =
						rule && conditional.has(entry.id)
							? { ...rule, kind: "rule" as const }
							: rule;
					return [
						entry.id,
						{
							rule: effective,
							role: resolveLoreInjectionRole(entry, mode, effective, { style }),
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
				const matchedEntries: LoreEntry[] = [];
				if (prefilter !== null) {
					const byId = new Map(
						storyEntries.map((entry) => [entry.id, entry] as const),
					);
					for (const id of prefilter.entryIds) {
						if (conditional.has(id)) continue;
						const entry = byId.get(id);
						if (entry === undefined) continue;
						if (!(roles.get(entry.id)?.role.matched ?? false)) continue;
						matchedEntries.push(entry);
					}
				}
				if (!prefilter || conditional.size) {
					const scored: { entry: LoreEntry; score: number }[] = [];
					for (const entry of storyEntries) {
						if (prefilter && !conditional.has(entry.id)) continue;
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

				if (nodeId !== null && boundLibraryCandidates.length > 0) {
					const pathCache: {
						nodes: readonly { readonly raw: string }[] | null;
					} = { nodes: null };
					const scoredLibraries: {
						readonly candidate: BoundLibraryCandidate;
						readonly score: number;
					}[] = [];
					const dynamicCandidates = boundLibraryCandidates.filter(
						(candidate) => !candidate.entry.constant,
					);
					for (const candidate of dynamicCandidates) {
						const scanRaw = resolveLibraryScanText(
							store,
							nodeId,
							rawQuery,
							candidate.raw.scanDepth,
							pathCache,
						);
						const scanNormalized =
							scanRaw === rawQuery
								? normalizedQuery
								: normalizeEntityName(scanRaw);
						const score = scoreBoundLibraryEntry(
							candidate,
							scanRaw,
							scanNormalized,
						);
						if (score > 0) scoredLibraries.push({ candidate, score });
					}
					scoredLibraries.sort((left, right) => right.score - left.score);
					const matchedLibraryIds = new Set(
						scoredLibraries.map((item) => item.candidate.entry.id),
					);
					const recursionSources = scoredLibraries
						.filter(
							(item) =>
								item.candidate.raw.useRecursion &&
								!item.candidate.raw.preventRecursion,
						)
						.map((item) => item.candidate.entry.content);
					if (recursionSources.length > 0) {
						const recursionRaw = recursionSources.join("\n");
						const recursionNorm = normalizeEntityName(recursionRaw);
						const recursiveMatches: {
							readonly candidate: BoundLibraryCandidate;
							readonly score: number;
						}[] = [];
						for (const candidate of dynamicCandidates) {
							if (
								matchedLibraryIds.has(candidate.entry.id) ||
								candidate.raw.preventRecursion
							) {
								continue;
							}
							const score = scoreBoundLibraryEntry(
								candidate,
								recursionRaw,
								recursionNorm,
							);
							if (score > 0) recursiveMatches.push({ candidate, score });
						}
						recursiveMatches.sort((left, right) => right.score - left.score);
						scoredLibraries.push(...recursiveMatches);
					}
					matchedEntries.push(
						...scoredLibraries.map((item) => item.candidate.entry),
					);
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
