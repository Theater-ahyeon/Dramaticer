export interface BudgetLimits {
	readonly jsKb?: number;
	readonly initialCssKb?: number;
	readonly totalCssKb?: number;
	readonly maxLazyCssKb?: number;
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

export const DEFAULT_LIMITS: {
	readonly jsKb: number;
	readonly initialCssKb: number;
	readonly totalCssKb: number;
	readonly maxLazyCssKb: number;
};

export function checkBudget(distDir: string, limits?: BudgetLimits): BudgetResult;
