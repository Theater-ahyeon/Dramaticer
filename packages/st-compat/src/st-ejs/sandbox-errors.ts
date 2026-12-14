export class StEjsSecurityError extends Error {
	readonly code = "server_ejs_disabled" as const;
	readonly reason: string;

	constructor(reason: string) {
		super(reason);
		this.name = "StEjsSecurityError";
		this.reason = reason;
	}
}

export class StEjsSandboxTimeoutError extends Error {
	readonly source: string;
	readonly durationMs: number;
	readonly budgetMs: number;
	readonly functions: readonly string[];
	readonly terminationSignal = "WASM_INTERRUPT" as const;

	constructor(input: {
		source: string;
		durationMs: number;
		budgetMs: number;
		functions: readonly string[];
	}) {
		super(
			`模板 ${input.source} 执行超过时间预算 ${input.budgetMs} 毫秒（已执行 ${input.durationMs} 毫秒）`,
		);
		this.name = "StEjsSandboxTimeoutError";
		this.source = input.source;
		this.durationMs = input.durationMs;
		this.budgetMs = input.budgetMs;
		this.functions = input.functions;
	}
}
