/** 编译产物的分段估算 token 统计，供 G4 预算护栏与 Trace 展示。 */
export interface CompiledZoneTokens {
	readonly coldPrefix: number;
	readonly chapterArchives: number;
	readonly historyBlocks: number;
	readonly hotSuffix: number;
	readonly contract: number;
}

export type PrefixRebuildReason =
	| "initial"
	| "cold_prefix_changed"
	| "chapter_archive_roll"
	| "chapter_archive_changed"
	| "history_evicted"
	| "history_mutated"
	| "degraded_layout";

/** L0 纯缓存指标契约：拆分前缀字节稳定率与实测 cached_tokens 命中率（§2.3）。 */
export interface CoreCacheMetrics {
	readonly hitTokens: number | null;
	readonly promptTokens: number | null;
	readonly source: "channel" | "none";
	/** 冷前缀字节指纹，供相邻回合比较前缀稳定率。 */
	readonly coldPrefixHash?: string | null;
	/** 与上一轮对比冷前缀是否保持字节不变。 */
	readonly prefixStable?: boolean | null;
	/** 本轮框架可控前缀（coldPrefix + chapterArchives + historyBlocks）总字节数。 */
	readonly prefixBytes?: number;
	/** 同分支上一助手轮次的前缀总字节数；首轮为 null。 */
	readonly previousPrefixBytes?: number | null;
	/** 本轮中与上一轮字节完全一致的前缀字节数。 */
	readonly stablePrefixBytes?: number;
	/** 框架可控的前缀字节稳定率（0..1）；首轮为 null。 */
	readonly prefixStabilityRate?: number | null;
	/** 发生前缀重建时的原因分类；零重建时为 null。 */
	readonly prefixRebuildReason?: PrefixRebuildReason | null;
	/** 实测渠道 cached_tokens 命中率（hitTokens / promptTokens，0..1）；未知时为 null。 */
	readonly cachedTokensRate?: number | null;
	/** 原样模式中插等原因导致缓存降级。 */
	readonly degraded?: boolean;
	readonly degradationReason?: string | null;
	readonly breakFloor?: number | null;
	/** 各分区估算 token 数（coldPrefix / chapterArchives / historyBlocks / hotSuffix / contract）。 */
	readonly zoneTokens?: CompiledZoneTokens;
}

/** 回合内扩展点执行结果（I17）。 */
export type CoreHookOutcome = "ok" | "timeout" | "error" | "skipped";

export interface CoreHookTraceEntry {
	readonly extension: string;
	readonly hook: string;
	readonly plugin: string;
	readonly outcome: CoreHookOutcome;
	readonly durationMs: number;
	readonly budgetMs: number;
	readonly reason?: string | null;
}
