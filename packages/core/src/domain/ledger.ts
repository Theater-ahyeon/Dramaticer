/** 台账事实的来源：正文模型写入、结算器补写、玩家修改、导入。 */
export const LEDGER_SOURCES = ["model", "settler", "player", "import"] as const;

export type LedgerSource = (typeof LEDGER_SOURCES)[number];

const LEDGER_SOURCE_SET: ReadonlySet<string> = new Set(LEDGER_SOURCES);

export function isLedgerSource(value: unknown): value is LedgerSource {
	return typeof value === "string" && LEDGER_SOURCE_SET.has(value);
}

/** 结算置信度：0 到 1 的数字；空表示未结算。 */
export function assertLedgerConfidence(
	value: unknown,
	label: string,
): number | null {
	if (value === undefined || value === null) return null;
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < 0 ||
		value > 1
	) {
		throw new Error(`${label} 必须是 0 到 1 之间的数字或 null`);
	}
	return value;
}

/** 四级静态写入仲裁优先级（§2.2），数值越小优先级越高。 */
export const LEDGER_WRITE_PRIORITIES = [
	"player_lock",
	"player_edit",
	"rule_extension",
	"background_settler",
] as const;

export type LedgerWritePriority = (typeof LEDGER_WRITE_PRIORITIES)[number];

/** 写入方受限的命名空间/路径前缀作用域（核心零特定生态概念，I1/I15）。 */
export interface LedgerWriteScope {
	readonly allowedPrefixes?: readonly string[];
}
