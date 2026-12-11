export interface BudgetLimits {
	readonly jsKb?: number;
	readonly initialCssKb?: number;
	readonly residentCssKb?: number;
	readonly totalCssKb?: number;
	readonly maxLazyCssKb?: number;
	readonly playChunkKb?: number;
	readonly cssKb?: number;
}

export interface BudgetResult {
	readonly jsKb: number;
	readonly initialCssKb: number;
	readonly totalCssKb: number;
	readonly maxLazyCssKb: number;
	readonly cssKb: number;
	readonly fonts: number;
	readonly failures: string[];
}

export interface EntryBudgetOptions {
	readonly entry?: string;
	readonly htmlFile?: string;
	readonly manifestPath?: string;
	readonly limits?: BudgetLimits;
	readonly residentCssPattern?: RegExp | null;
	readonly playChunkPattern?: RegExp;
	readonly sandboxRuntimePattern?: RegExp;
}

export interface EntryBudgetResult extends BudgetResult {
	readonly entry: string;
	readonly source: "manifest" | "html";
	readonly residentCssKb: number;
	readonly playChunkKb: number;
	readonly sandboxRuntimeKb: number;
	readonly limits: BudgetLimits;
}

export const DEFAULT_LIMITS: {
	readonly jsKb: number;
	readonly initialCssKb: number;
	readonly totalCssKb: number;
	readonly maxLazyCssKb: number;
};

export const NEXT_ENTRY_LIMITS: {
	readonly jsKb: number;
	readonly initialCssKb: number;
	readonly residentCssKb: number;
	readonly maxLazyCssKb: number;
	readonly totalCssKb: number;
	readonly playChunkKb: number;
};

export function checkBudget(
	distDir: string,
	limits?: BudgetLimits,
): BudgetResult;

export function checkEntryBudget(
	distDir: string,
	options?: EntryBudgetOptions,
): EntryBudgetResult;
