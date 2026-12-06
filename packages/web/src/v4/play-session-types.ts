import type { RerollReason } from "@dramaticer/core";
import type {
	DisplayedContent,
	FloorCost,
	WritingMode,
} from "@dramaticer/protocol";

export interface FloorNote {
	readonly tone: "gold" | "plain";
	readonly title: string;
	readonly text: string;
	readonly undoLineId?: string;
	readonly hintAction?: {
		readonly kind: "suspectedInfoLeak" | "suspectedOoc" | "bannedWords";
		readonly reason: string;
		readonly excerpt?: string;
	};
}

export interface FloorMeta {
	readonly nodeId: string;
	readonly role: string;
	readonly no: number;
	readonly slate: {
		readonly scene: number;
		readonly present: readonly string[];
		readonly change: string | null;
	} | null;
	readonly notes: readonly FloorNote[];
	readonly cost: FloorCost | null;
}

export interface FloorsView {
	readonly headNodeId: string | null;
	readonly floors: readonly FloorMeta[];
}

export type Mode = WritingMode;
export type Step = "advance" | "quick" | "jump";

export const STEP_LABEL: Record<Step, string> = {
	advance: "单段",
	quick: "本场",
	jump: "跳转",
};

export const STEP_HINT: Record<Step, string> = {
	advance: "生成一段剧情",
	quick: "推进完当前场景",
	jump: "跳至下一关键事件",
};

/** 每种写法在写作期间依次点亮的阶段；快速写法只有正文一段。 */
export const MODE_STAGES: Record<Mode, readonly string[]> = {
	fast: ["写正文"],
	plan: ["挑记忆", "角色意图", "定计划", "正文"],
	deep: ["起草", "自查", "修改", "交稿"],
};

/** 深度写法的服务端进度按工具标签发出，映射回阶段条上的位置。 */
const DEEP_PROGRESS_STAGES: readonly {
	readonly needle: string;
	readonly stage: number;
}[] = [
	{ needle: "自查", stage: 1 },
	{ needle: "草稿", stage: 2 },
	{ needle: "手记", stage: 2 },
	{ needle: "提交", stage: 3 },
];

export function reachedStage(
	mode: Mode,
	phases: readonly string[],
	writing: boolean,
): number {
	const stages = MODE_STAGES[mode];
	if (mode === "fast") return writing ? 0 : -1;
	if (mode === "plan") {
		const settled = stages.length - 1;
		let reached = writing ? settled : -1;
		for (const phase of phases) {
			const index = stages.indexOf(phase);
			if (index >= 0 && index < settled) reached = Math.max(reached, index);
		}
		return reached;
	}
	let reached = writing ? 0 : -1;
	for (const phase of phases) {
		for (const rule of DEEP_PROGRESS_STAGES) {
			if (phase.includes(rule.needle)) reached = Math.max(reached, rule.stage);
		}
	}
	// 自查之后还在出的正文就是改过的稿子，所以「修改」也亮了。
	if (writing && reached >= 1) reached = Math.max(reached, 2);
	return reached;
}

export const WHY: readonly { reason: RerollReason; label: string }[] = [
	{ reason: "not-progressed", label: "没推进" },
	{ reason: "ignored-instruction", label: "没听我的" },
	{ reason: "too-short", label: "太短" },
	{ reason: "off-character", label: "人设不对" },
	{ reason: "format", label: "格式乱" },
	{ reason: "avoid-line", label: "别推这条线" },
];

/** 一楼写作过程里界面看到的东西：阶段、自查项、草稿与正文。 */
export interface Streaming {
	readonly mode: Mode;
	readonly said: string | null;
	/** 原始发送文本，用于与落库后的 path 末尾用户楼层去重，避免出现双用户气泡。 */
	readonly rawSaid?: string | null;
	readonly pushLabel: string | null;
	readonly text: string;
	readonly thinking?: string;
	readonly startedAt?: number;
	readonly blocks: readonly DisplayedContent[] | null;
	readonly stages: readonly string[];
	readonly checks: readonly string[];
	readonly error: string | null;
	/** 报错是因为尚未配置写作模型时，显示直达全局设置的引导按钮。 */
	readonly noChannel?: boolean;
	/** 失败后可一键重试上次请求。 */
	readonly retry?: () => void;
	/** 运行 id；有它才能在运行中追加要求。 */
	readonly runId: string | null;
}

/** 与样式表里手机布局的断点一致。 */
export function narrowScreen(): boolean {
	return window.matchMedia("(max-width: 760px)").matches;
}

export function findCompatTimeoutHook<
	T extends {
		readonly outcome: string;
		readonly templates?: readonly { readonly outcome: string }[];
	},
>(hooks: readonly T[] | undefined): T | undefined {
	return (hooks ?? []).find(
		(hook) =>
			hook.outcome === "timeout" ||
			(hook.templates ?? []).some((t) => t.outcome === "timeout"),
	);
}

export const PAGE = 60;
