import type {
	TurnHookExtension,
	TurnHookOutcome,
	TurnHookTemplateTraceEntry,
	TurnHookTraceEntry,
} from "../domain/extensions.js";

export type {
	TurnHookExtension,
	TurnHookOutcome,
	TurnHookTemplateTraceEntry,
	TurnHookTraceEntry,
};

/**
 * 钩子在本次运行里可用的时间预算。模板执行按剩余时间决定做到哪里，
 * 每次执行都通过 `recordTemplate` 写进 Trace；钩子结束后不再接收记录。
 */
export interface TurnHookBudget {
	readonly budgetMs: number;
	/** 可供子任务使用的剩余毫秒，已扣除收尾预留；钩子结束后为 0。 */
	remainingMs(): number;
	recordTemplate(entry: TurnHookTemplateTraceEntry): void;
}

/**
 * 回合内钩子的默认时间预算。内置记忆槽位会在回合内调用 embedding 与重排序渠道，
 * 预算要留出这些调用的时间；超时的提供者按缺失处理，所以不能设得太短。
 */
export const DEFAULT_TURN_HOOK_BUDGET_MS = 5_000;

/**
 * 钩子收尾预留：模板等子任务按 `remainingMs()` 启动自己的超时，
 * 必须在外层截止之前结束，才有时间终止沙箱、记录 Trace 并返回结果。
 */
const TURN_HOOK_FINISH_RESERVE_MS = 50;

export interface TurnHookRun<T> {
	/** 超时被跳过时为 null。 */
	readonly value: T | null;
	readonly trace: TurnHookTraceEntry;
}

class HookBudgetExceededError extends Error {
	constructor(budgetMs: number) {
		super(`超过时间预算 ${budgetMs} 毫秒`);
		this.name = "HookBudgetExceededError";
	}
}

export function assertTurnHookBudgetMs(value: number): void {
	if (!Number.isInteger(value) || value <= 0) {
		throw new Error(
			`回合钩子的时间预算必须是正整数毫秒，实际为 ${String(value)}`,
		);
	}
}

/**
 * 在预算内运行一个钩子：超时后返回 null，调用方按缺失处理；
 * 钩子抛出的其它错误原样抛出，不做静默放行。
 */
export async function runTurnHook<T>(input: {
	readonly extension: TurnHookExtension;
	readonly hook: string;
	readonly plugin: string;
	readonly budgetMs?: number;
	run(budget: TurnHookBudget): T | PromiseLike<T>;
}): Promise<TurnHookRun<T>> {
	const budgetMs = input.budgetMs ?? DEFAULT_TURN_HOOK_BUDGET_MS;
	assertTurnHookBudgetMs(budgetMs);
	const startedAt = performance.now();
	const templates: TurnHookTemplateTraceEntry[] = [];
	let closed = false;
	const budget: TurnHookBudget = {
		budgetMs,
		remainingMs: () =>
			closed
				? 0
				: Math.max(
						0,
						budgetMs -
							TURN_HOOK_FINISH_RESERVE_MS -
							(performance.now() - startedAt),
					),
		recordTemplate: (entry) => {
			if (closed) return;
			templates.push({ ...entry, functions: [...entry.functions] });
		},
	};
	const traceFor = (
		outcome: TurnHookOutcome,
		reason: string | null,
	): TurnHookTraceEntry => {
		closed = true;
		const captured = templates.slice();
		return {
			extension: input.extension,
			plugin: input.plugin,
			hook: input.hook,
			durationMs: Math.round(performance.now() - startedAt),
			outcome,
			reason,
			...(captured.length === 0 ? {} : { templates: captured }),
		};
	};
	const { promise: deadline, reject: rejectDeadline } =
		Promise.withResolvers<never>();
	const timer = setTimeout(
		() => rejectDeadline(new HookBudgetExceededError(budgetMs)),
		budgetMs,
	);
	try {
		const value = await Promise.race([
			Promise.resolve().then(() => input.run(budget)),
			deadline,
		]);
		return { value, trace: traceFor("ok", null) };
	} catch (error) {
		if (!(error instanceof HookBudgetExceededError)) throw error;
		return { value: null, trace: traceFor("timeout", error.message) };
	} finally {
		clearTimeout(timer);
	}
}
