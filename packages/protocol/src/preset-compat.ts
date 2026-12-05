export type PresetCompatEntryStatus =
	| "mapped"
	| "in-history"
	| "macro-fallback"
	| "dropped"
	| "conflict";

export interface PresetCompatEntryDiagnostic {
	readonly identifier: string;
	readonly name: string;
	readonly status: PresetCompatEntryStatus;
	readonly reason: string;
	readonly target?: string | null;
}

export interface PresetCompatDirectivesReport {
	readonly chatSquash: boolean;
	readonly macroNest: boolean;
	readonly messageInjections: number;
	readonly regexBindings: number;
	readonly outputPreprocessing: number;
}

/**
 * 经典预设与 SPreset 扩展导入兼容报告（`G9` 跨端唯一权威 DTO）。
 * 储存在 `story_kv["st.preset.compatReport.v1"]`，由 `GET /api/stories/:id/writing/preset/report` 返回。
 */
export interface PresetCompatReport {
	readonly presetName: string | null;
	readonly importedAt: string;
	readonly totalEntries: number;
	readonly enabledEntries: number;
	readonly nativeMappedEntries: number;
	readonly keptInHistoryEntries: number;
	readonly macroFallbackCount: number;
	readonly regexRulesCount: number;
	readonly spresetDetected: boolean;
	readonly directives: PresetCompatDirectivesReport;
	readonly conflicts: readonly string[];
	readonly unresolvedMacros: readonly string[];
	readonly diagnostics: readonly PresetCompatEntryDiagnostic[];
	readonly macroRecursionLimitHits?: number;
	readonly macroExpansionLimitHits?: number;
}

export interface PresetCompatReportView {
	readonly report: PresetCompatReport | null;
}
