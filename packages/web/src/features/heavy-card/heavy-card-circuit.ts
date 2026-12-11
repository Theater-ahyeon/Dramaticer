/**
 * D14 熔断器 + 三档导卡授权模型 + JIT 运行时拦截 + U13 MVU 状态栏原子刷新门。
 * 零依赖 `v4/` 或 `shell/`（守 D2），绝不出现放宽同源隔离的配置（守 I18/G10）。
 */

export const DEFAULT_MAX_CONSECUTIVE_FAULTS = 3;

export type HeavyCardFaultKind =
	| "runtime_error"
	| "i17_timeout"
	| "privilege_violation";

export interface HeavyCardFaultRecord {
	readonly kind: HeavyCardFaultKind;
	readonly message: string;
	readonly source: string;
	readonly timestampMs: number;
}

export type CircuitBreakerState = "closed" | "tripped";

export interface CircuitBreakerSnapshot {
	readonly state: CircuitBreakerState;
	readonly consecutiveFaults: number;
	readonly maxConsecutiveFaults: number;
	readonly trippedReason: string | null;
	readonly fallbackMode: "sandbox" | "paper-and-ink";
	readonly history: readonly HeavyCardFaultRecord[];
}

/**
 * 重卡熔断器（D14）：
 * - 连续 3 次运行时异常 → 熔断退回纸墨；
 * - 任意 1 次超出 I17 钩子预算 → 立即熔断退回纸墨；
 * - 任意 1 次越权访问（如 `parent.document` / 未授权桥接 / `xiaobaix-tasks` 滥用）→ 立即熔断退回纸墨。
 */
export class HeavyCardCircuitBreaker {
	readonly #maxConsecutiveFaults: number;
	#state: CircuitBreakerState = "closed";
	#consecutiveFaults = 0;
	#trippedReason: string | null = null;
	readonly #history: HeavyCardFaultRecord[] = [];

	constructor(options: { readonly maxConsecutiveFaults?: number } = {}) {
		this.#maxConsecutiveFaults = Math.max(
			1,
			options.maxConsecutiveFaults ?? DEFAULT_MAX_CONSECUTIVE_FAULTS,
		);
	}

	recordSuccess(): CircuitBreakerSnapshot {
		if (this.#state === "closed") {
			this.#consecutiveFaults = 0;
		}
		return this.snapshot();
	}

	recordFault(input: {
		readonly kind: HeavyCardFaultKind;
		readonly message: string;
		readonly source: string;
		readonly timestampMs?: number;
	}): CircuitBreakerSnapshot {
		const record: HeavyCardFaultRecord = {
			kind: input.kind,
			message: input.message,
			source: input.source,
			timestampMs: input.timestampMs ?? Date.now(),
		};
		this.#history.push(record);
		if (this.#history.length > 32) this.#history.shift();

		if (input.kind === "i17_timeout" || input.kind === "privilege_violation") {
			this.#state = "tripped";
			this.#trippedReason =
				input.kind === "i17_timeout"
					? `超出 I17 钩子时间预算：${input.message}`
					: `检测到沙箱越权行为：${input.message}`;
			return this.snapshot();
		}

		this.#consecutiveFaults += 1;
		if (this.#consecutiveFaults >= this.#maxConsecutiveFaults) {
			this.#state = "tripped";
			this.#trippedReason = `连续发生 ${this.#consecutiveFaults} 次异常，已自动熔断并回退纸墨（最近：${input.message}）`;
		}
		return this.snapshot();
	}

	reset(): CircuitBreakerSnapshot {
		this.#state = "closed";
		this.#consecutiveFaults = 0;
		this.#trippedReason = null;
		return this.snapshot();
	}

	snapshot(): CircuitBreakerSnapshot {
		return {
			state: this.#state,
			consecutiveFaults: this.#consecutiveFaults,
			maxConsecutiveFaults: this.#maxConsecutiveFaults,
			trippedReason: this.#trippedReason,
			fallbackMode: this.#state === "tripped" ? "paper-and-ink" : "sandbox",
			history: [...this.#history],
		};
	}
}

/** 三档导卡授权模型（Wave 2 / D14 / I18）。 */
export type CardImportAuthTier =
	| "L1_ZERO_POPUP"
	| "HIGH_RISK_SAFE_MODE_FIRST"
	| "JIT_INTERCEPT_BAR";

export interface CardRiskSignals {
	readonly hasEmbeddedScripts: boolean;
	readonly hasEjsTemplates: boolean;
	readonly externalDomains: readonly string[];
	readonly hasXiaobaixTasks: boolean;
	readonly requestedCapabilities: readonly string[];
}

export interface CardImportAuthDecision {
	readonly tier: CardImportAuthTier;
	readonly requiresPopupOnImport: boolean;
	readonly initialMode: "sandbox" | "safe-paper-and-ink";
	readonly summary: string;
}

/** 根据卡片静态风险信号决定导入时的三档授权策略。 */
export function resolveCardImportAuthTier(
	signals: CardRiskSignals,
): CardImportAuthDecision {
	const isHighRisk =
		signals.hasEmbeddedScripts ||
		signals.hasEjsTemplates ||
		signals.externalDomains.length > 0 ||
		signals.hasXiaobaixTasks;
	if (!isHighRisk && signals.requestedCapabilities.length === 0) {
		return {
			tier: "L1_ZERO_POPUP",
			requiresPopupOnImport: false,
			initialMode: "sandbox",
			summary: "L1 声明式纯静态卡：零弹窗直接开启。",
		};
	}
	if (isHighRisk) {
		return {
			tier: "HIGH_RISK_SAFE_MODE_FIRST",
			requiresPopupOnImport: false,
			initialMode: "safe-paper-and-ink",
			summary:
				"高风险脚本/外链/定时任务卡：默认以纸墨安全模式先玩，运行时权限走 JIT 拦截条。",
		};
	}
	return {
		tier: "JIT_INTERCEPT_BAR",
		requiresPopupOnImport: false,
		initialMode: "sandbox",
		summary: "按需能力卡：运行触发高权限桥接时由 JIT 拦截条即时征询。",
	};
}

export interface JitInterceptRequest {
	readonly id: string;
	readonly capability: string;
	readonly method: string;
	readonly detail: string;
	readonly forbidden: boolean;
}

const HARD_FORBIDDEN_BRIDGE_RE =
	/\b(parent\.document|top\.document|xiaobaix[-_]?tasks?|registerTask|scheduled_tasks|eval|Function)\b/i;

/** 评估运行时桥接请求：明确禁止的越权立即拦截并触发熔断；未授权的高权限能力转入 JIT 拦截条。 */
export function evaluateJitCapabilityRequest(input: {
	readonly id: string;
	readonly capability: string;
	readonly method: string;
	readonly detail: string;
	readonly grantedCapabilities: ReadonlySet<string>;
	readonly circuitBreaker?: HeavyCardCircuitBreaker;
}):
	| { readonly allowed: true }
	| { readonly allowed: false; readonly intercept: JitInterceptRequest } {
	const hay = `${input.capability} ${input.method} ${input.detail}`;
	if (HARD_FORBIDDEN_BRIDGE_RE.test(hay)) {
		input.circuitBreaker?.recordFault({
			kind: "privilege_violation",
			source: input.method,
			message: `拦截越权调用：${input.method}（${input.detail}）`,
		});
		return {
			allowed: false,
			intercept: {
				id: input.id,
				capability: input.capability,
				method: input.method,
				detail: input.detail,
				forbidden: true,
			},
		};
	}
	if (input.grantedCapabilities.has(input.capability)) {
		return { allowed: true };
	}
	return {
		allowed: false,
		intercept: {
			id: input.id,
			capability: input.capability,
			method: input.method,
			detail: input.detail,
			forbidden: false,
		},
	};
}

/** U13：MVU 状态栏原子刷新门（仅在 `</UpdateVariable>` 闭合且经结算器与玩家锁确认后原子刷新）。 */
export interface MvuRejectedWrite {
	readonly path: string;
	readonly reason: string;
	readonly source?: string;
}

export interface MvuStatusBarDiagnostic {
	readonly id: string;
	readonly section: "sandbox_rejections";
	readonly path: string;
	readonly reason: string;
	readonly timestampMs: number;
}

export type MvuGatePhase =
	| "idle"
	| "streaming_pending"
	| "awaiting_settler"
	| "committed";

export interface MvuStatusBarGateSnapshot {
	readonly phase: MvuGatePhase;
	readonly committedState: Readonly<Record<string, unknown>>;
	readonly hasPendingUnclosedBlock: boolean;
	readonly alerts: readonly string[];
	readonly diagnostics: readonly MvuStatusBarDiagnostic[];
}

export class MvuAtomicStatusBarGate {
	#phase: MvuGatePhase = "idle";
	#committedState: Readonly<Record<string, unknown>>;
	#buffer = "";
	#closedBlockCount = 0;
	#diagCounter = 0;
	readonly #alerts: string[] = [];
	readonly #diagnostics: MvuStatusBarDiagnostic[] = [];

	constructor(initialState: Readonly<Record<string, unknown>> = {}) {
		this.#committedState = { ...initialState };
	}

	/** 接收流式片段：在 `</UpdateVariable>` 闭合与结算器确认前绝不刷新已提交的状态栏视图。 */
	ingestStreamText(
		fullOrAppendedText: string,
		replaceBuffer = true,
	): MvuStatusBarGateSnapshot {
		this.#buffer = replaceBuffer
			? fullOrAppendedText
			: `${this.#buffer}${fullOrAppendedText}`;
		const openMatches = this.#buffer.match(/<UpdateVariable>/gi) ?? [];
		const closeMatches = this.#buffer.match(/<\/UpdateVariable>/gi) ?? [];
		if (openMatches.length > closeMatches.length) {
			this.#phase = "streaming_pending";
		} else if (closeMatches.length > this.#closedBlockCount) {
			this.#phase = "awaiting_settler";
		}
		return this.snapshot();
	}

	/** 结算器与玩家锁校验完成后调用：原子切换状态栏状态，并将全部被拒写入送入告警条与检视器。 */
	confirmSettlerResult(input: {
		readonly nextState: Readonly<Record<string, unknown>>;
		readonly rejections?: readonly MvuRejectedWrite[];
		readonly timestampMs?: number;
	}): {
		readonly flushed: boolean;
		readonly snapshot: MvuStatusBarGateSnapshot;
	} {
		const ts = input.timestampMs ?? Date.now();
		const openMatches = this.#buffer.match(/<UpdateVariable>/gi) ?? [];
		const closeMatches = this.#buffer.match(/<\/UpdateVariable>/gi) ?? [];
		const hasUnclosed = openMatches.length > closeMatches.length;

		if (input.rejections && input.rejections.length > 0) {
			for (const rej of input.rejections) {
				this.#diagCounter += 1;
				this.#alerts.push(`状态栏写入被拒（${rej.path}）：${rej.reason}`);
				this.#diagnostics.push({
					id: `mvu-rej-${this.#diagCounter}`,
					section: "sandbox_rejections",
					path: rej.path,
					reason: rej.reason,
					timestampMs: ts,
				});
			}
		}

		// U13 硬门禁：未闭合 `</UpdateVariable>` 时严禁刷出半成品状态栏。
		if (hasUnclosed) {
			this.#phase = "streaming_pending";
			return { flushed: false, snapshot: this.snapshot() };
		}

		this.#closedBlockCount = closeMatches.length;
		this.#committedState = { ...input.nextState };
		this.#phase = "committed";
		return { flushed: true, snapshot: this.snapshot() };
	}

	clearAlerts(): void {
		this.#alerts.length = 0;
	}

	snapshot(): MvuStatusBarGateSnapshot {
		const openMatches = this.#buffer.match(/<UpdateVariable>/gi) ?? [];
		const closeMatches = this.#buffer.match(/<\/UpdateVariable>/gi) ?? [];
		return {
			phase: this.#phase,
			committedState: { ...this.#committedState },
			hasPendingUnclosedBlock: openMatches.length > closeMatches.length,
			alerts: [...this.#alerts],
			diagnostics: [...this.#diagnostics],
		};
	}
}
