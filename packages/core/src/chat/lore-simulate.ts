import {
	type ImportEntryKind,
	type LoreEntry,
	explainLoreEntryMatch,
	loreEntryContentKey,
} from "../domain/memory.js";
import {
	type ImportMode,
	compileExcludedLoreMatchers,
	matchesExcludedLore,
} from "../domain/story-settings.js";
import { readLoreCopy } from "../edits/index.js";
import { normalizeEntityName } from "../entity.js";
import type { ImportAuditInjectionRule } from "../memory/import-audit.js";
import { readMigratedLoreEntries } from "../memory/lore-migrate.js";
import { readStoryFeatureState } from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import {
	DEFAULT_LORE_TOKEN_LIMIT,
	resolveLoreInjectionRole,
} from "./lore-providers.js";

export type LoreSimulationMatchKind =
	| "constant"
	| "index"
	| "keyword"
	| "entity";

export interface SimulateStoryLoreOptions {
	/** 待测试的对话、行动或关键词文本。 */
	readonly text: string;
	/** 是否把当前故事最近几楼正文一并纳入扫描（默认 false，仅检测输入文本）。 */
	readonly includeRecentFloors?: boolean;
	/** `includeRecentFloors` 为 true 时附带的最近楼层数，默认 4。 */
	readonly recentFloorCount?: number;
	/** 预算裁切模拟上限（token）；缺省沿用默认世界书槽位上限 800。 */
	readonly tokenLimit?: number;
	readonly tokenEstimator?: TokenEstimator;
}

export interface SimulatedLoreHit {
	readonly id: string;
	readonly name: string;
	readonly kind: ImportEntryKind;
	readonly constant: boolean;
	readonly matchKind: LoreSimulationMatchKind;
	readonly matchedKeywords: readonly string[];
	readonly matchedAliases: readonly string[];
	readonly score: number;
	readonly tokens: number;
	readonly budgetDropped: boolean;
	readonly reason: string;
}

export interface StoryLoreSimulationResult {
	readonly storyId: string;
	readonly importMode: ImportMode;
	readonly totalEntries: number;
	readonly activeEntries: number;
	readonly disabledEntries: number;
	readonly excludedEntries: number;
	readonly scannedRecentFloors: number;
	readonly tokenLimit: number;
	readonly totalTokens: number;
	readonly keptTokens: number;
	readonly droppedCount: number;
	readonly hits: readonly SimulatedLoreHit[];
}

interface CandidateHit {
	readonly id: string;
	readonly name: string;
	readonly kind: ImportEntryKind;
	readonly constant: boolean;
	readonly base: boolean;
	readonly matchKind: LoreSimulationMatchKind;
	readonly matchedKeywords: readonly string[];
	readonly matchedAliases: readonly string[];
	readonly score: number;
	readonly tokens: number;
	readonly baseReason: string;
}

function simulationPrefix(
	mode: ImportMode,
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

function describeBaseReason(
	mode: ImportMode,
	rule: ImportAuditInjectionRule | undefined,
	baseType: "full" | "index",
): string {
	if (baseType === "index") {
		return "每轮固定带入标题与关键词索引";
	}
	if (mode === "upgrade" && rule !== undefined) {
		if (rule.kind === "writing") return "文风类常驻条目（每轮固定带入）";
		if (rule.kind === "common") return "常识类常驻条目（每轮固定带入）";
	}
	return "常驻条目（每轮固定带入）";
}

function describeMatchReason(
	matchedKeywords: readonly string[],
	matchedAliases: readonly string[],
	upgradedFromIndex: boolean,
): string {
	const parts: string[] = [];
	if (matchedKeywords.length > 0) {
		parts.push(`命中关键词「${matchedKeywords.join("、")}」`);
	}
	if (matchedAliases.length > 0) {
		parts.push(`命中关联实体「${matchedAliases.join("、")}」`);
	}
	const joined = parts.join("，并");
	return upgradedFromIndex ? `${joined}（由索引展开为全文）` : joined;
}

function lastActiveIndexWhere<T>(
	items: readonly T[],
	dropped: readonly boolean[],
	predicate: (item: T) => boolean,
): number {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		if (dropped[index]) continue;
		const item = items[index];
		if (item !== undefined && predicate(item)) return index;
	}
	return -1;
}

/**
 * 纯 0-LLM 世界书/设定触发干跑模拟器：
 * 复用与实际上下文组装一致的导入分型、启用状态、排除正则、关键词/实体别名匹配
 * 及预算裁切顺序，返回命中条目、具体命中词、预计 token 占用与激活原因。
 */
export function simulateStoryLore(
	store: StoryStore,
	storyId: string,
	options: SimulateStoryLoreOptions,
): StoryLoreSimulationResult {
	const tokenLimit = options.tokenLimit ?? DEFAULT_LORE_TOKEN_LIMIT;
	if (!Number.isInteger(tokenLimit) || tokenLimit < 1) {
		throw new Error("tokenLimit 必须是正整数");
	}
	const estimator = options.tokenEstimator ?? createTokenEstimator();
	const settings = store.getStorySettings(storyId);
	const importMode = settings.importMode;
	const style = readStoryFeatureState(store, storyId).values.style === true;
	const excludedMatchers = compileExcludedLoreMatchers(
		settings.excludedLorePatterns,
	);
	const migratedMap = readMigratedLoreEntries(store, storyId);
	const copy = readLoreCopy(store, storyId);
	const rules = new Map(
		store
			.listImportAuditInjectionRules(storyId)
			.map((rule) => [rule.source, rule] as const),
	);

	let scannedRecentFloors = 0;
	let scanSource = options.text;
	if (options.includeRecentFloors === true) {
		const head = store.getHead(storyId);
		if (head !== null) {
			const count = options.recentFloorCount ?? 4;
			const recent = store.getPathToNode(head.id).slice(-Math.max(1, count));
			scannedRecentFloors = recent.length;
			const recentText = recent.map((node) => node.raw).join("\n");
			scanSource =
				recentText.length > 0 && options.text.length > 0
					? `${recentText}\n${options.text}`
					: `${recentText}${options.text}`;
		}
	}
	const normalizedQuery = normalizeEntityName(scanSource);

	let disabledEntries = 0;
	let excludedEntries = 0;
	const activeEntriesList: LoreEntry[] = [];
	const roles = new Map<
		string,
		{
			readonly rule: ImportAuditInjectionRule | undefined;
			readonly role: ReturnType<typeof resolveLoreInjectionRole>;
		}
	>();

	for (const item of copy) {
		if (item.disabled) {
			disabledEntries += 1;
			continue;
		}
		if (
			matchesExcludedLore(excludedMatchers, [
				item.entry.name,
				item.entry.content,
				item.entry.keywords.join(" "),
			])
		) {
			excludedEntries += 1;
			continue;
		}
		activeEntriesList.push(item.entry);
		const rule = rules.get(item.entry.source);
		roles.set(item.entry.id, {
			rule,
			role: resolveLoreInjectionRole(item.entry, importMode, rule, { style }),
		});
	}

	const selected: CandidateHit[] = [];
	const selectedByEntryId = new Map<string, number>();
	const seenEntities = new Set<string>();
	const seenContents = new Set<string>();

	for (const entry of activeEntriesList) {
		const resolved = roles.get(entry.id);
		if (resolved === undefined || resolved.role.base === null) continue;
		if (entry.entityId !== null) {
			if (seenEntities.has(entry.entityId)) continue;
			seenEntities.add(entry.entityId);
		}
		const contentKey = loreEntryContentKey(entry);
		if (seenContents.has(contentKey)) continue;
		seenContents.add(contentKey);
		const prefix = simulationPrefix(importMode, resolved.rule, true);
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
			name: entry.name,
			kind: resolved.rule?.kind ?? "unknown",
			constant: entry.constant,
			base: true,
			matchKind: resolved.role.base === "index" ? "index" : "constant",
			matchedKeywords: [],
			matchedAliases: [],
			score: 0,
			tokens: estimator(line),
			baseReason: describeBaseReason(
				importMode,
				resolved.rule,
				resolved.role.base,
			),
		});
	}

	const scored: {
		readonly entry: LoreEntry;
		readonly score: number;
		readonly matchedKeywords: readonly string[];
		readonly matchedAliases: readonly string[];
	}[] = [];
	if (normalizedQuery.length > 0) {
		for (const entry of activeEntriesList) {
			if (!(roles.get(entry.id)?.role.matched ?? false)) continue;
			let entityAliases: readonly string[] = [];
			if (entry.entityId !== null) {
				const entity = store.getEntity(entry.entityId);
				if (entity !== null) entityAliases = entity.aliases;
			}
			const detail = explainLoreEntryMatch(
				entry,
				normalizedQuery,
				entityAliases,
			);
			if (detail.score > 0) {
				scored.push({
					entry,
					score: detail.score,
					matchedKeywords: detail.matchedKeywords,
					matchedAliases: detail.matchedAliases,
				});
			}
		}
		scored.sort((left, right) => right.score - left.score);
	}

	for (const match of scored) {
		const { entry } = match;
		const resolved = roles.get(entry.id);
		if (resolved === undefined) continue;
		const prefix = simulationPrefix(importMode, resolved.rule, false);
		const line = `${prefix}${entry.name}：${entry.content}`;
		const matchKind: LoreSimulationMatchKind =
			match.matchedKeywords.length > 0 ? "keyword" : "entity";
		const existingIndex = selectedByEntryId.get(entry.id);
		if (existingIndex !== undefined) {
			selected[existingIndex] = {
				id: entry.id,
				name: entry.name,
				kind: resolved.rule?.kind ?? "unknown",
				constant: entry.constant,
				base: true,
				matchKind,
				matchedKeywords: match.matchedKeywords,
				matchedAliases: match.matchedAliases,
				score: match.score,
				tokens: estimator(line),
				baseReason: describeMatchReason(
					match.matchedKeywords,
					match.matchedAliases,
					true,
				),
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
			name: entry.name,
			kind: resolved.rule?.kind ?? "unknown",
			constant: entry.constant,
			base: false,
			matchKind,
			matchedKeywords: match.matchedKeywords,
			matchedAliases: match.matchedAliases,
			score: match.score,
			tokens: estimator(line),
			baseReason: describeMatchReason(
				match.matchedKeywords,
				match.matchedAliases,
				false,
			),
		});
	}

	const droppedFlags = selected.map(() => false);
	const headerTokens = selected.length === 0 ? 0 : estimator("世界书条目：");
	let runningTokens =
		headerTokens + selected.reduce((sum, item) => sum + item.tokens, 0);
	while (runningTokens > tokenLimit) {
		let victim = lastActiveIndexWhere(
			selected,
			droppedFlags,
			(item) => !item.base,
		);
		if (victim < 0) {
			victim = lastActiveIndexWhere(selected, droppedFlags, () => true);
		}
		if (victim < 0) break;
		droppedFlags[victim] = true;
		runningTokens -= selected[victim]?.tokens ?? 0;
	}

	let totalTokens = 0;
	let keptTokens = 0;
	let droppedCount = 0;
	const hits: SimulatedLoreHit[] = selected.map((item, index) => {
		const budgetDropped = droppedFlags[index] === true;
		const migratedRecord =
			importMode === "upgrade" ? migratedMap[item.id] : undefined;
		const migratedSuffix =
			migratedRecord !== undefined && migratedRecord.destination !== "skipped"
				? "（已迁入世界图谱）"
				: "";
		totalTokens += item.tokens;
		if (budgetDropped) droppedCount += 1;
		else keptTokens += item.tokens;
		return {
			id: item.id,
			name: item.name,
			kind: item.kind,
			constant: item.constant,
			matchKind: item.matchKind,
			matchedKeywords: item.matchedKeywords,
			matchedAliases: item.matchedAliases,
			score: item.score,
			tokens: item.tokens,
			budgetDropped,
			reason: budgetDropped
				? `${item.baseReason}${migratedSuffix}（超出 ${tokenLimit} token 槽位预算，可能被裁切）`
				: `${item.baseReason}${migratedSuffix}`,
		};
	});

	return {
		storyId,
		importMode,
		totalEntries: copy.length,
		activeEntries: activeEntriesList.length,
		disabledEntries,
		excludedEntries,
		scannedRecentFloors,
		tokenLimit,
		totalTokens,
		keptTokens,
		droppedCount,
		hits,
	};
}
