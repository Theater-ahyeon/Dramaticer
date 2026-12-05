import type {
	CanonChapterKind,
	CanonEntityKind,
	CanonVoiceKind,
} from "./canon-records.js";

/** 全书汇编任务：一本原著一条，idle → running → done / failed。 */
export type CanonCompilationStatus = "idle" | "running" | "done" | "failed";

export const CANON_COMPILATION_STATUSES: readonly CanonCompilationStatus[] = [
	"idle",
	"running",
	"done",
	"failed",
];

export function isCanonCompilationStatus(
	value: unknown,
): value is CanonCompilationStatus {
	return (
		value === "idle" ||
		value === "running" ||
		value === "done" ||
		value === "failed"
	);
}

export interface CanonCompilationRecord {
	readonly bookId: string;
	readonly status: CanonCompilationStatus;
	readonly model: string | null;
	readonly llmCalls: number;
	readonly llmTokens: number;
	readonly lastError: string | null;
	readonly startedAt: string | null;
	readonly updatedAt: string;
}

/** 底色条目带章节锚点，防剧透切片就是按它过滤（v5 §5.4）。 */
export interface CanonBaseEntry {
	readonly chapterOrdinal: number;
	readonly text: string;
}

/** 汇编后的实体页：标准名、合并后的别名、一行简介与带锚点的底色。 */
export interface CanonCompiledEntityRecord {
	readonly bookId: string;
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: CanonEntityKind;
	readonly lead: string;
	readonly base: string;
	readonly baseEntries: readonly CanonBaseEntry[];
	readonly firstChapterOrdinal: number;
	readonly lastChapterOrdinal: number;
}

/** 汇编第一步的合并结果：把 `mergedFrom` 里的名字都归到 `canonicalName`。 */
export interface CanonEntityMerge {
	readonly canonicalName: string;
	readonly aliases: readonly string[];
	readonly mergedFrom: readonly string[];
}

/** 开局用的实体页：底色只含不晚于游标的条目，现在与经历为空。 */
export interface CanonStartingPage {
	readonly name: string;
	readonly kind: CanonEntityKind;
	readonly aliases: readonly string[];
	readonly lead: string;
	readonly base: string;
	readonly entries: readonly CanonBaseEntry[];
	readonly now: string;
	readonly past: readonly string[];
}

export interface CanonWorldIndexLine {
	readonly text: string;
	readonly entityName: string;
}

export interface CanonWorldIndex {
	readonly text: string;
	readonly lines: readonly CanonWorldIndexLine[];
}

export interface CanonPricing {
	readonly currency: "CNY" | "USD";
	readonly inputPerMillion: number;
	/** 输出单价；按参考费率估算时按每块输出上限计算。 */
	readonly outputPerMillion: number;
	readonly reference: boolean;
}

export interface CanonExtractionEstimate {
	readonly bookId: string;
	readonly model: string | null;
	readonly chapterCount: number;
	readonly charCount: number;
	readonly chunkCount: number;
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly totalTokens: number;
	readonly pricing: CanonPricing;
	readonly estimatedCost: number;
	readonly note: string;
}

/** 原著故事包（v5 §5.3、§5.6）：默认不含原文，导入后直接可玩。 */
export const CANON_PACKAGE_FORMAT = "dramaticer-canon-package";
export const CANON_PACKAGE_VERSION = 1;

export interface CanonPackageBook {
	readonly title: string;
	readonly filename: string | null;
	readonly encoding: string;
	readonly charCount: number;
	readonly chapterCount: number;
	readonly hasText: boolean;
}

export interface CanonPackageChapter {
	readonly ordinal: number;
	readonly volumeTitle: string | null;
	readonly title: string;
	readonly kind: CanonChapterKind;
	readonly charCount: number;
	readonly paragraphCount: number;
	/** 只有导出时选择「包含原文」才有。 */
	readonly paragraphs?: readonly string[];
}

export interface CanonPackageEvent {
	readonly chapterOrdinal: number;
	readonly seq: number;
	readonly title: string;
	readonly summary: string;
	readonly digest: string;
	readonly participants: readonly string[];
	readonly location: string | null;
	readonly timeText: string | null;
	readonly paragraphStart: number;
	readonly paragraphEnd: number;
	readonly isInterlude: boolean;
	readonly timelineOrder: number | null;
	readonly isTurningPoint: boolean;
}

export interface CanonPackageVoice {
	readonly chapterOrdinal: number;
	readonly ordinal: number;
	readonly character: string;
	readonly kind: CanonVoiceKind;
	readonly text: string;
}

export interface CanonPackageFact {
	readonly chapterOrdinal: number;
	readonly entityName: string;
	readonly aliases: readonly string[];
	readonly entityKind: CanonEntityKind;
	readonly fact: string;
}

export interface CanonPackageEntity {
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: CanonEntityKind;
	readonly lead: string;
	readonly base: string;
	readonly baseEntries: readonly CanonBaseEntry[];
	readonly firstChapterOrdinal: number;
	readonly lastChapterOrdinal: number;
}

export interface CanonPackage {
	readonly format: typeof CANON_PACKAGE_FORMAT;
	readonly version: typeof CANON_PACKAGE_VERSION;
	readonly exportedAt: string;
	readonly book: CanonPackageBook;
	readonly chapters: readonly CanonPackageChapter[];
	readonly entities: readonly CanonPackageEntity[];
	readonly events: readonly CanonPackageEvent[];
	readonly voices: readonly CanonPackageVoice[];
	readonly facts: readonly CanonPackageFact[];
}

/** 模型对一块原文返回的结构；校验通过后才落库。 */
export interface CanonExtractedEvent {
	readonly title: string;
	readonly summary: string;
	readonly digest: string;
	readonly participants: readonly string[];
	readonly location: string | null;
	readonly timeText: string | null;
	readonly paragraphStart: number;
	readonly paragraphEnd: number;
	readonly isInterlude: boolean;
}

export interface CanonExtractedVoice {
	readonly character: string;
	readonly kind: CanonVoiceKind;
	readonly text: string;
}

export interface CanonExtractedFact {
	readonly name: string;
	readonly aliases: readonly string[];
	readonly kind: CanonEntityKind;
	readonly fact: string;
}

export interface CanonChunkExtraction {
	readonly events: readonly CanonExtractedEvent[];
	readonly voices: readonly CanonExtractedVoice[];
	readonly facts: readonly CanonExtractedFact[];
}

/** 玩家扮演谁：原著里已有的人物，或自创一个人物。 */
export type CanonIdentityKind = "canon" | "custom";

export const CANON_IDENTITY_KINDS: readonly CanonIdentityKind[] = [
	"canon",
	"custom",
];

export function isCanonIdentityKind(
	value: unknown,
): value is CanonIdentityKind {
	return value === "canon" || value === "custom";
}

/** 开局时截取到的扮演人物页；只含开局章节前的底色，作为玩家角色资料存着。 */
export interface CanonPlayerPage {
	readonly name: string;
	readonly kind: CanonEntityKind;
	readonly aliases: readonly string[];
	readonly lead: string;
	readonly base: string;
	readonly entries: readonly CanonBaseEntry[];
}

/** 原著窗口的叠加方式（v5 §5.5）：默认概要加话术。 */
export const CANON_WINDOW_MODES = [
	"summary_only",
	"summary_voice",
	"full_text",
] as const;

export type CanonWindowMode = (typeof CANON_WINDOW_MODES)[number];

export function isCanonWindowMode(value: unknown): value is CanonWindowMode {
	return (
		value === "summary_only" ||
		value === "summary_voice" ||
		value === "full_text"
	);
}

/** 一个故事与一本原著的绑定；每个故事最多一条。 */
export interface CanonStoryBindingRecord {
	readonly storyId: string;
	readonly bookId: string;
	readonly startEventId: number;
	readonly startChapterOrdinal: number;
	readonly identityKind: CanonIdentityKind;
	readonly playerEntityName: string;
	/** 扮演原著人物时的资料；自创人物时为 null。 */
	readonly playerPage: CanonPlayerPage | null;
	/** 默认关；打开后上下文才能取到游标之后的内容。 */
	readonly allowFullBookSpoilers: boolean;
	readonly windowMode: CanonWindowMode;
	/** 玩家点了「推进 N 件」后还没被这一轮消费的件数；回合结束清零。 */
	readonly pendingAdvance: number;
	readonly createdAt: string;
}

/** 某一楼层演到的原著位置；游标是主时间线的事件序号。 */
export interface CanonCursorRecord {
	readonly storyId: string;
	readonly nodeId: string;
	readonly eventId: number;
	readonly eventOrdinal: number;
	readonly chapterOrdinal: number;
	/** 「从这里开始」刚写入、还没被一楼演过；这一楼不自动前进。 */
	readonly fromHere: boolean;
	readonly createdAt: string;
}

export const CANON_EVENT_FIELDS = [
	"title",
	"summary",
	"digest",
	"voices",
	"passage",
] as const;

export type CanonEventField = (typeof CANON_EVENT_FIELDS)[number];

export function isCanonEventField(value: unknown): value is CanonEventField {
	return (
		typeof value === "string" &&
		(CANON_EVENT_FIELDS as readonly string[]).includes(value)
	);
}

export type CanonEventEditSource = "player" | "rollback";

export function isCanonEventEditSource(
	value: unknown,
): value is CanonEventEditSource {
	return value === "player" || value === "rollback";
}

/** 玩家版话术：一句话是谁说的、说还是想。 */
export interface CanonEventVoiceEdit {
	readonly character: string;
	readonly kind: CanonVoiceKind;
	readonly text: string;
}

/** 每格的取值：文本格是字符串，话术格是数组，原文格是段落数组。 */
export type CanonEventFieldValue =
	| string
	| readonly CanonEventVoiceEdit[]
	| readonly string[];

export interface CanonEventEditRecord {
	readonly id: number;
	readonly storyId: string;
	readonly eventId: number;
	/** 产生这一版的楼层；null 表示对所有分支都可见。 */
	readonly nodeId: string | null;
	readonly field: CanonEventField;
	readonly value: CanonEventFieldValue;
	readonly source: CanonEventEditSource;
	readonly note: string | null;
	readonly createdAt: string;
}

function requiredText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label}不能为空`);
	}
	return value.trim();
}

/** 写入与读取都走这里：校验并按格归一化，拒绝多余字段。 */
export function assertCanonEventFieldValue(
	field: CanonEventField,
	value: unknown,
): CanonEventFieldValue {
	switch (field) {
		case "title":
			return requiredText(value, "标题");
		case "summary":
			return requiredText(value, "概要");
		case "digest":
			if (typeof value !== "string") {
				throw new Error("缩写必须是字符串");
			}
			return value.trim();
		case "voices": {
			if (!Array.isArray(value)) {
				throw new Error("话术必须是数组");
			}
			return value.map((item, index): CanonEventVoiceEdit => {
				const label = `第 ${index + 1} 条话术`;
				if (typeof item !== "object" || item === null) {
					throw new Error(`${label}必须是对象`);
				}
				const record = item as Record<string, unknown>;
				if (!onlyVoiceKeys(record)) {
					throw new Error(`${label}有无法识别的字段`);
				}
				if (record.kind !== "speech" && record.kind !== "thought") {
					throw new Error(`${label}的类型必须是 speech 或 thought`);
				}
				return {
					character: requiredText(record.character, `${label}的人物`),
					kind: record.kind,
					text: requiredText(record.text, `${label}的内容`),
				};
			});
		}
		case "passage": {
			if (!Array.isArray(value)) {
				throw new Error("原文必须是段落数组");
			}
			return value.map((paragraph, index) =>
				requiredText(paragraph, `第 ${index + 1} 段原文`),
			);
		}
	}
}

function onlyVoiceKeys(record: Record<string, unknown>): boolean {
	return Object.keys(record).every(
		(key) => key === "character" || key === "kind" || key === "text",
	);
}
