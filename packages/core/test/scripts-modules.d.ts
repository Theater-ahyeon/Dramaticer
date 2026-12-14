declare module "*/scripts/check-agent-hygiene.mjs" {
	export const HANDOFF_MAX_LINES: number;
	export const WEB_MINIDOM_CLASS_CEILING: number;
	export const TEST_TYPE_ESCAPE_CEILING: number;
	export const FROZEN_WEB_SILENT_CATCH_BASELINE: Readonly<
		Record<string, number>
	>;
	export function checkAgentHygiene(root: string): {
		ok: boolean;
		failures: string[];
		silentCatchCount: number;
		miniDomClassCount: number;
		testTypeEscapeCount: number;
	};
}

declare module "*/scripts/check-live-wiring.mjs" {
	export interface LiveAssetEntry {
		readonly name: string;
		readonly kind?: "table" | "kv";
		readonly definitionFile?: string;
		readonly kvKey?: string;
		readonly consumerSymbols: readonly string[];
		readonly excludeDefinitionFiles?: readonly string[];
		readonly requiredRuntimePrefixes?: readonly string[];
	}
	export const CORE_LIVE_ASSET_TABLES: readonly LiveAssetEntry[];
	export const FROZEN_UNCONSUMED_WRITE_API_BASELINE: readonly string[];
	export const FROZEN_DEAD_STATIC_ASSET_BASELINE: readonly string[];
	export const FROZEN_WEB_EMPTY_CATCH_BASELINE: Readonly<
		Record<string, number>
	>;
	export function checkLiveTables(
		root: string,
		failures: string[],
		assets?: readonly LiveAssetEntry[],
	): { checkedTables: number };
	export function checkLiveWriteApis(
		root: string,
		failures: string[],
		baseline?: readonly string[],
	): { checkedWriteApis: number; unconsumedWriteApis: number };
	export function checkStaticAssetLinks(
		root: string,
		failures: string[],
		baseline?: readonly string[],
	): { checkedStaticRefs: number; deadStaticRefs: number };
	export function checkEmptyCatchBlocks(
		root: string,
		failures: string[],
		baseline?: Readonly<Record<string, number>>,
	): { emptyCatchCount: number; localStorageEmptyCatchCount: number };
	export function checkLiveWiring(
		root?: string,
		options?: {
			coreAssets?: readonly LiveAssetEntry[];
			unconsumedWriteApiBaseline?: readonly string[];
			deadStaticAssetBaseline?: readonly string[];
			emptyCatchBaseline?: Readonly<Record<string, number>>;
		},
	): {
		ok: boolean;
		failures: string[];
		stats: {
			checkedTables: number;
			checkedWriteApis: number;
			unconsumedWriteApis: number;
			checkedStaticRefs: number;
			deadStaticRefs: number;
			emptyCatchCount: number;
			localStorageEmptyCatchCount: number;
		};
	};
}

declare module "*/scripts/check-st-vocab-ratchet.mjs" {
	export const HARD_ZERO_ST_TERMS: readonly string[];
	export const FROZEN_MVU_FILE_BASELINE: Readonly<Record<string, number>>;
	export function checkStVocabRatchet(root: string): {
		failures: string[];
		checkedFiles: number;
		mvuCounts: Record<string, number>;
	};
}

declare module "*/scripts/sqlite-table-classification.mjs" {
	export type SqliteTableKind = "fact" | "derived" | "diagnostic";
	export const SQLITE_TABLE_CLASSIFICATION: Readonly<
		Record<string, SqliteTableKind>
	>;
	export const STORY_DOMAIN_FACT_TABLES: readonly string[];
	export const STORY_PACK_FACT_FIELDS: Readonly<Record<string, string>>;
	export function collectSqliteTables(
		storeDir: string,
		legacyDir?: string,
	): Map<string, string[]>;
	export function auditSqliteTableClassification(
		root: string,
		fail: (code: string, message: string) => void,
	): void;
}

declare module "*/scripts/check-commit-discipline.mjs" {
	export function parseCommitDiscipline(
		message: string,
		files?: readonly string[],
		readFile?: (relPath: string) => string | null,
	): string[];
	export function checkCommitDiscipline(options?: {
		root?: string;
		since?: string;
		maxCommits?: number;
	}): { ok: boolean; failures: string[]; checkedCommits: number };
}

declare module "*/scripts/check-scripts-loadable.mjs" {
	export const IMPORT_UNSAFE: readonly string[];
	export function collectLoadableScripts(root?: string): string[];
	export function checkScriptsLoadable(root?: string): {
		ok: boolean;
		failures: string[];
		checkedFiles: number;
	};
}
