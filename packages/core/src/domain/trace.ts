/** L0 纯缓存指标契约：拆分前缀字节稳定率与实测 cached_tokens 命中率（§2.3）。 */
export interface CoreCacheMetrics {
	readonly hitTokens: number | null;
	readonly promptTokens: number | null;
	readonly source: "channel" | "none";
	/** 冷前缀字节指纹，供相邻回合比较前缀稳定率。 */
	readonly coldPrefixHash?: string | null;
	/** 与上一轮对比冷前缀是否保持字节不变。 */
	readonly prefixStable?: boolean | null;
	/** 原样模式中插等原因导致缓存降级。 */
	readonly degraded?: boolean;
	readonly breakFloor?: number | null;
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
