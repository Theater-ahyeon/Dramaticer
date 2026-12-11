import { normalizeEntityName } from "../entity.js";

export interface MemoryEvent {
	readonly id: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly ordinal: number;
	readonly storyTime: string | null;
	readonly location: string | null;
	readonly participants: readonly string[];
	readonly importance: number;
	readonly knowers: readonly string[];
	readonly text: string;
	/** 事件由哪个后台任务写入，例如抽取或 NPC 议程推进。 */
	readonly source: string;
	readonly createdAt: string;
	/** 重放代次；0 表示初始写入，仅在 >0 时附带。 */
	readonly replayGeneration?: number;
	/** 是否属于回忆/倒叙片段（仅写入时标记，遵守 memory_events 不可变）。 */
	readonly isFlashback?: boolean;
}

export interface NewMemoryEventInput {
	readonly id?: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly ordinal: number;
	readonly storyTime?: string | null;
	readonly location?: string | null;
	readonly participants: readonly string[];
	readonly importance: number;
	readonly knowers: readonly string[];
	readonly text: string;
	/** 默认是事件抽取。 */
	readonly source?: string;
	readonly createdAt?: string;
	readonly replayGeneration?: number;
	readonly isFlashback?: boolean;
}

export interface GetEventsForPathOptions {
	readonly limit?: number;
	readonly offset?: number;
}

export const DEFAULT_MEMORY_EVENT_LIMIT = 100;
export const MAX_MEMORY_EVENT_LIMIT = 1_000;

/** 事件抽取写入的事件来源。 */
export const DEFAULT_MEMORY_EVENT_SOURCE = "events";

/** NPC 议程推进写入的事件来源。 */
export const NPC_AGENDA_EVENT_SOURCE = "npc_agenda";

/** 一次事件抽取请求最多处理的助手楼层数。 */
export const EVENT_WINDOW_FLOORS = 8;

/**
 * 导入分型：条目按运行时行为分流的结果（DESIGN §20.1）。
 * 词汇属于运行时，不属于任何内容格式；转换层负责判定，原生层按类型决定注入方式。
 */
export type ImportEntryKind =
	| "common"
	| "entity"
	| "rule"
	| "state"
	| "conditional"
	| "event"
	| "writing"
	| "presentation"
	| "options"
	| "plugin-residue"
	| "unknown";

/** 类型的固定顺序；接口与计数都按这个顺序排列。 */
export const IMPORT_ENTRY_KINDS: readonly ImportEntryKind[] = [
	"common",
	"entity",
	"rule",
	"state",
	"conditional",
	"event",
	"writing",
	"presentation",
	"options",
	"plugin-residue",
	"unknown",
];

export const IMPORT_ENTRY_KIND_SOURCES = ["rule", "model", "player"] as const;

/** 类型的来源：程序规则、后台模型建议、玩家手动指定。 */
export type ImportEntryKindSource = (typeof IMPORT_ENTRY_KIND_SOURCES)[number];

export interface ImportEntryMatch {
	readonly kind: ImportEntryKind;
	/** 命中的规则 id；分型器只输出规则命中 */
	readonly rules: readonly string[];
}

/** 一条导入条目的分型结果；原始条目正文单独保存，分型不拆分也不改写它。 */
export interface ImportAuditEntry {
	readonly storyId: string;
	/** 与 lore 条目相同的来源标记；没有导入成 lore 的条目也有一条 */
	readonly source: string;
	readonly title: string;
	readonly content: string;
	readonly matches: readonly ImportEntryMatch[];
	/** 程序规则判定的首要类型 */
	readonly rulePrimary: ImportEntryKind;
	/** 生效的类型；玩家或模型改过时与 `rulePrimary` 不同 */
	readonly kind: ImportEntryKind;
	readonly kindSource: ImportEntryKindSource;
	/** 导入时的条目是否常驻；重复导入会更新，玩家转换初始记忆不回写这一列 */
	readonly constant: boolean;
	/** 已转为初始记忆：不进入每轮的常驻集合，只在命中时按记忆注入 */
	readonly memory: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
}

/** 世界书槽位判断注入方式只需要三个字段；逐轮读取不解析命中的规则。 */
export interface ImportAuditInjectionRule {
	readonly source: string;
	readonly kind: ImportEntryKind;
	readonly memory: boolean;
}

export interface NewImportAuditEntry {
	readonly source: string;
	readonly title: string;
	readonly content: string;
	readonly matches: readonly ImportEntryMatch[];
	readonly rulePrimary: ImportEntryKind;
	readonly constant: boolean;
	readonly createdAt?: string;
}

export function isImportEntryKind(value: unknown): value is ImportEntryKind {
	return (
		typeof value === "string" &&
		(IMPORT_ENTRY_KINDS as readonly string[]).includes(value)
	);
}

export function assertImportEntryKind(
	value: unknown,
	label = "导入分型的类型",
): ImportEntryKind {
	if (!isImportEntryKind(value)) {
		throw new Error(`${label}不合法：${String(value)}`);
	}
	return value;
}

export function isImportEntryKindSource(
	value: unknown,
): value is ImportEntryKindSource {
	return (
		typeof value === "string" &&
		(IMPORT_ENTRY_KIND_SOURCES as readonly string[]).includes(value)
	);
}

export function assertImportEntryKindSource(
	value: unknown,
	label = "导入分型的类型来源",
): ImportEntryKindSource {
	if (!isImportEntryKindSource(value)) {
		throw new Error(`${label}不合法：${String(value)}`);
	}
	return value;
}

/** 校验命中的类型与依据：类型不重复，`unknown` 不能与其他类型并列。 */
export function assertImportEntryMatches(
	value: unknown,
	label = "导入分型的命中类型",
): readonly ImportEntryMatch[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error(`${label}必须是非空数组`);
	}
	const seen = new Set<ImportEntryKind>();
	const matches: ImportEntryMatch[] = [];
	for (const [index, item] of value.entries()) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) {
			throw new Error(`${label}[${index}] 必须是对象`);
		}
		const record = item as Record<string, unknown>;
		const kind = assertImportEntryKind(record.kind, `${label}[${index}].kind`);
		if (seen.has(kind)) {
			throw new Error(`${label} 里重复出现类型 ${kind}`);
		}
		seen.add(kind);
		const rules = record.rules;
		if (!Array.isArray(rules)) {
			throw new Error(`${label}[${index}].rules 必须是字符串数组`);
		}
		const ruleIds = rules.map((rule, ruleIndex) => {
			if (typeof rule !== "string" || rule.length === 0) {
				throw new Error(
					`${label}[${index}].rules[${ruleIndex}] 必须是非空字符串`,
				);
			}
			return rule;
		});
		matches.push({ kind, rules: ruleIds });
	}
	if (seen.has("unknown") && matches.length > 1) {
		throw new Error(`${label} 里的 unknown 不能与其他类型并列`);
	}
	return matches;
}

/** 世界书条目在核心模型里的通用形式；不出现任何其他生态专用字段名。 */
export interface LoreEntry {
	readonly id: string;
	readonly storyId: string;
	readonly entityId: string | null;
	readonly name: string;
	readonly content: string;
	/** 常驻条目每轮都注入，其余条目按关键词与实体命中检索。 */
	readonly constant: boolean;
	readonly keywords: readonly string[];
	/** 来源标记，同一故事里唯一，用它保证重复导入不会产生重复行。 */
	readonly source: string;
	readonly createdAt: string;
}

export interface NewLoreEntryInput {
	readonly id?: string;
	readonly storyId: string;
	readonly entityId?: string | null;
	readonly name: string;
	readonly content: string;
	readonly constant?: boolean;
	readonly keywords?: readonly string[];
	readonly source: string;
	readonly createdAt?: string;
}

/** 单条世界书条目命中当前文本的明细（用于 0-LLM 试测与溯源，I1 领域中性）。 */
export interface LoreEntryMatchDetail {
	readonly score: number;
	readonly matchedKeywords: readonly string[];
	readonly matchedAliases: readonly string[];
}

/**
 * 计算一条非恒常条目对当前文本的命中明细与分数：主关键词命中一次算一分，
 * 关联实体的名称或别名命中算两分。零分表示没有命中。
 */
export function explainLoreEntryMatch(
	entry: LoreEntry,
	normalizedQuery: string,
	entityAliases: readonly string[],
): LoreEntryMatchDetail {
	let score = 0;
	const seenKeywords = new Set<string>();
	const matchedKeywords: string[] = [];
	for (const keyword of entry.keywords) {
		const normalized = normalizeEntityName(keyword);
		if (normalized.length === 0 || seenKeywords.has(normalized)) continue;
		seenKeywords.add(normalized);
		if (normalizedQuery.includes(normalized)) {
			score += 1;
			matchedKeywords.push(keyword);
		}
	}
	const seenEntities = new Set<string>();
	const matchedAliases: string[] = [];
	for (const alias of entityAliases) {
		const normalized = normalizeEntityName(alias);
		if (normalized.length === 0 || seenEntities.has(normalized)) continue;
		seenEntities.add(normalized);
		if (normalizedQuery.includes(normalized)) {
			matchedAliases.push(alias);
		}
	}
	if (matchedAliases.length > 0) score += 2;
	return { score, matchedKeywords, matchedAliases };
}

/**
 * 计算一条非恒常条目对当前对话的命中分数：主关键词命中一次算一分，
 * 关联实体的名称或别名命中算两分。零分表示没有命中。
 */
export function loreEntryMatchScore(
	entry: LoreEntry,
	normalizedQuery: string,
	entityAliases: readonly string[],
): number {
	return explainLoreEntryMatch(entry, normalizedQuery, entityAliases).score;
}

/** 条目去重用的内容键：同一实体或同一规范化正文只保留第一次出现。 */
export function loreEntryContentKey(entry: LoreEntry): string {
	return normalizeEntityName(entry.content);
}

/** 一个楼层按 BM25 预筛后的世界书结果；只存选中的非恒常条目 id。 */
export interface LorePrefilter {
	readonly nodeId: string;
	readonly storyId: string;
	readonly entryIds: readonly string[];
	readonly createdAt: string;
}

export interface NewLorePrefilterInput {
	readonly nodeId: string;
	readonly storyId: string;
	readonly entryIds: readonly string[];
	readonly createdAt?: string;
}

export type PlotNoteStatus = "open" | "fulfilled";

export interface PlotNote {
	readonly id: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly text: string;
	readonly status: PlotNoteStatus;
	readonly createdAt: string;
	readonly fulfilledAt: string | null;
}

export interface NewPlotNoteInput {
	readonly id?: string;
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly text: string;
	readonly createdAt?: string;
}

export function isPlotNoteStatus(value: unknown): value is PlotNoteStatus {
	return value === "open" || value === "fulfilled";
}

export type SummaryLevel = "chapter" | "mainline";

export interface Summary {
	readonly id: string;
	readonly storyId: string;
	readonly level: SummaryLevel;
	/** 覆盖区间的第一楼；必须位于终点楼层所在路径上。 */
	readonly startNodeId: string;
	/** 覆盖区间的最后一楼。 */
	readonly endNodeId: string;
	readonly text: string;
	/** 由写入时的估算器计算，不接受调用方传入。 */
	readonly tokenCount: number;
	readonly createdAt: string;
}

export interface NewSummaryInput {
	readonly id?: string;
	readonly storyId: string;
	readonly level: SummaryLevel;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly text: string;
	readonly createdAt?: string;
}

/** 每 20 个已确认的助手楼层生成一条章节摘要。 */
export const DEFAULT_CHAPTER_SIZE = 20;

/** 每 5 条章节摘要生成一条主线摘要。 */
export const DEFAULT_MAINLINE_SIZE = 5;

export function isSummaryLevel(value: unknown): value is SummaryLevel {
	return value === "chapter" || value === "mainline";
}

/** 后台任务类型：在章节边界生成八段式压缩。 */
export const COMPRESSION_JOB_KIND = "compression";

export const COMPRESSION_LEVELS = ["chapter", "mainline"] as const;
export type CompressionLevel = (typeof COMPRESSION_LEVELS)[number];

export function isCompressionLevel(value: unknown): value is CompressionLevel {
	return (
		typeof value === "string" &&
		(COMPRESSION_LEVELS as readonly string[]).includes(value)
	);
}

/** 八段的固定顺序；存储与渲染都按这个顺序。 */
export const COMPRESSION_SECTION_KEYS = [
	"剧情脉络",
	"人物档案",
	"关系网",
	"世界与设定",
	"物品与资源",
	"伏笔与约定",
	"当前情况",
	"用户意志",
] as const;

export type CompressionSectionKey = (typeof COMPRESSION_SECTION_KEYS)[number];

export type CompressionSections = Readonly<
	Record<CompressionSectionKey, string>
>;

export interface ChapterCompression {
	readonly id: string;
	readonly storyId: string;
	readonly level: CompressionLevel;
	/** 覆盖区间的第一楼；必须位于终点楼层所在路径上。 */
	readonly startNodeId: string;
	/** 覆盖区间的最后一楼。 */
	readonly endNodeId: string;
	readonly sections: CompressionSections;
	/** 由写入时的估算器按渲染后的八段正文计算，不接受调用方传入。 */
	readonly tokenCount: number;
	readonly createdAt: string;
}

export interface NewChapterCompressionInput {
	readonly id?: string;
	readonly storyId: string;
	readonly level: CompressionLevel;
	readonly startNodeId: string;
	readonly endNodeId: string;
	readonly sections: CompressionSections;
	readonly createdAt?: string;
}

const SECTION_KEYS: ReadonlySet<string> = new Set(COMPRESSION_SECTION_KEYS);

/**
 * 校验八段对象并按其固定顺序重建：缺键、未知键、非字符串与空正文都抛错，
 * 错误信息带上出问题的字段名。
 */
export function assertCompressionSections(
	value: unknown,
	label: string,
): CompressionSections {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`${label}必须是对象`);
	}
	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (!SECTION_KEYS.has(key)) {
			throw new Error(`${label}包含未知字段 ${key}`);
		}
	}
	const sections = {} as Record<CompressionSectionKey, string>;
	for (const key of COMPRESSION_SECTION_KEYS) {
		if (!Object.hasOwn(record, key)) {
			throw new Error(`${label}缺少字段 ${key}`);
		}
		const text = record[key];
		if (typeof text !== "string") {
			throw new Error(`${label}的字段 ${key} 必须是字符串`);
		}
		const trimmed = text.trim();
		if (trimmed.length === 0) {
			throw new Error(`${label}的字段 ${key} 不能是空字符串`);
		}
		sections[key] = trimmed;
	}
	return sections;
}

/** 按固定顺序渲染八段正文。 */
export function formatCompressionSections(
	sections: CompressionSections,
): string {
	return COMPRESSION_SECTION_KEYS.map(
		(key) => `【${key}】\n${sections[key]}`,
	).join("\n");
}

export const SCENE_JOB_KIND = "scene";

/** 现场分析读取的最近楼层数；默认 6。 */
export const SCENE_WINDOW_FLOORS = 6;

/** 一个楼层的现场分析；与楼层绑定，同一楼层只有一行。 */
export interface SceneAnalysis {
	readonly nodeId: string;
	readonly storyId: string;
	readonly text: string;
	readonly tokenCount: number;
	readonly createdAt: string;
}

export interface NewSceneAnalysis {
	readonly nodeId: string;
	readonly storyId: string;
	readonly text: string;
	readonly tokenCount: number;
	readonly createdAt?: string;
}

/** 场末整理给一个人物的补丁；没有的字段不动。 */
export interface NotebookPatch {
	readonly who: string;
	/** 刷新「现在」，2–3 句。 */
	readonly now?: string | null;
	/** 这一场的一句经历。 */
	readonly past?: string | null;
	/** 不可逆的转折才写，追加到底色。 */
	readonly base?: string | null;
}

/** 导入体检告警：提示未自动执行、静态保留或冲突的导入项。 */
export interface ImportAuditWarning {
	readonly code: string;
	readonly severity: "info" | "warning";
	readonly title: string;
	readonly message: string;
	readonly itemNames?: readonly string[];
}

export const IMPORT_AUDIT_WARNINGS_KV_KEY = "import.audit_warnings";
