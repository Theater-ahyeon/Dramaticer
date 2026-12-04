/** 显示策略：原生组件、沙箱 iframe 里的 HTML 模板，或者不显示。 */
export type BlockDisplayStrategy =
	| { readonly kind: "native"; readonly component: string }
	| { readonly kind: "html"; readonly template: string }
	| { readonly kind: "hidden" };

/** 上下文策略：块内容进入 prompt 的方式。压缩的具体实现留给后续任务。 */
export type BlockContextStrategy =
	| { readonly kind: "keep" }
	| { readonly kind: "drop" }
	| { readonly kind: "keep-depth"; readonly depth: number }
	| { readonly kind: "compress" };

export function assertBlockContextStrategy(
	context: BlockContextStrategy,
	name: string,
): void {
	if (context.kind === "keep-depth") {
		if (!Number.isInteger(context.depth) || context.depth < 1) {
			throw new Error(`块类型 ${name} 的 keep-depth 深度必须是正整数`);
		}
		return;
	}
	if (
		context.kind !== "keep" &&
		context.kind !== "drop" &&
		context.kind !== "compress"
	) {
		throw new Error(`块类型 ${name} 的上下文策略未知：${String(context)}`);
	}
}

/** `default` 在更早楼层省略显示类块；`full` 与改动前的历史渲染逐字节一致。 */
export const HISTORY_BLOCK_POLICY_MODES = ["default", "full"] as const;

export type HistoryBlockPolicyMode =
	(typeof HISTORY_BLOCK_POLICY_MODES)[number];

export interface HistoryBlockPolicy {
	readonly mode: HistoryBlockPolicyMode;
	/** 按块类型名覆盖上下文策略；优先于 `default` 的省略列表与块类型自带策略。 */
	readonly overrides: Readonly<Record<string, BlockContextStrategy>>;
}

export const DEFAULT_HISTORY_BLOCK_POLICY: HistoryBlockPolicy = Object.freeze({
	mode: "default",
	overrides: Object.freeze({}),
});

export const DEFAULT_RECENT_RAW_FLOORS = 1;

/** `default` 策略在更早楼层整段省略的显示类块，见 DESIGN §6。 */
export const DEFAULT_HISTORY_OMITTED_BLOCK_NAMES: readonly string[] =
	Object.freeze(["选项", "状态栏", "变量更新", "分析", "图片"]);

export function isHistoryBlockPolicyMode(
	value: unknown,
): value is HistoryBlockPolicyMode {
	return value === "default" || value === "full";
}

/** 校验策略对象；`overrides` 里的 `compress` 尚未实现，直接拒绝。 */
export function assertHistoryBlockPolicy(
	policy: unknown,
	label = "历史块策略",
): asserts policy is HistoryBlockPolicy {
	if (typeof policy !== "object" || policy === null) {
		throw new Error(`${label} 必须是对象`);
	}
	const record = policy as Record<string, unknown>;
	if (!isHistoryBlockPolicyMode(record.mode)) {
		throw new Error(
			`${label} 的 mode 必须是 default 或 full，实际为 ${String(record.mode)}`,
		);
	}
	const overrides = record.overrides;
	if (typeof overrides !== "object" || overrides === null) {
		throw new Error(`${label} 的 overrides 必须是对象`);
	}
	for (const [name, strategy] of Object.entries(overrides)) {
		if (name.length === 0) {
			throw new Error(`${label} 的 overrides 不能有空块类型名`);
		}
		try {
			assertBlockContextStrategy(strategy as BlockContextStrategy, name);
		} catch (error) {
			throw new Error(
				`${label} 的 overrides.${name} 不合法：${(error as Error).message}`,
			);
		}
		if ((strategy as BlockContextStrategy).kind === "compress") {
			throw new Error(
				`${label} 的 overrides.${name} 使用了尚未实现的 compress`,
			);
		}
	}
}

export interface HistoryViewOmission {
	readonly blockType: string;
	/** 被整段省略的原文总字符数（含标签）。 */
	readonly characters: number;
	readonly tokens: number;
}

/** 写进 Trace 的历史视图统计。 */
export interface HistoryViewTrace {
	readonly policy: HistoryBlockPolicyMode;
	readonly recentRawFloors: number;
	/** 没有省略时为空；按省略字符数从多到少排序。 */
	readonly omitted: readonly HistoryViewOmission[];
}
