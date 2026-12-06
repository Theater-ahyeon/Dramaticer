import type { Streaming } from "./play-session-types";

export interface FriendlyModelError {
	/** 面向玩家的简洁中文错误说明。 */
	readonly summary: string;
	/** 是否建议引导玩家前往全局设置核对模型渠道配置。 */
	readonly needsModelConfig: boolean;
	/** 与摘要不同时保留原始错误信息供展开排查。 */
	readonly detail: string | null;
}

const MODEL_ERROR_RULES: readonly {
	readonly test: RegExp;
	readonly summary: string;
	readonly needsModelConfig: boolean;
}[] = [
	{
		test: /vertex\s*ai\s*requires\s*a\s*project\s*id|google_cloud_project|missing\s+project\s*id/i,
		summary:
			"Vertex AI 尚未填写项目 ID（Project ID），请前往模型设置补全渠道配置。",
		needsModelConfig: true,
	},
	{
		test: /尚未配置|未配置.*模型|没有可用.*渠道|no_channel|writer.*未配置/i,
		summary: "尚未连接写作模型，请先前往模型设置完成渠道配置。",
		needsModelConfig: true,
	},
	{
		test: /\b401\b|\b403\b|invalid[_\s-]*api[_\s-]*key|incorrect\s+api\s+key|unauthorized|unauthenticated|permission[_\s-]*denied|密钥变量.*未设置|could\s+not\s+load\s+the\s+default\s+credentials|application\s+default\s+credentials/i,
		summary: "模型密钥或凭证无效、缺失或权限不足，请前往模型设置检查配置。",
		needsModelConfig: true,
	},
	{
		test: /\b404\b|model[_\s-]*not[_\s-]*found|does\s+not\s+exist|not\s+found\s+for\s+api\s+version|unknown\s+model|invalid\s+model/i,
		summary: "所选模型不存在或当前渠道无权调用，请前往模型设置核对模型 ID。",
		needsModelConfig: true,
	},
	{
		test: /\b429\b|resource[_\s-]*exhausted|rate[\s-]*limit|too\s+many\s+requests|quota\s+exceeded|insufficient[_\s-]*quota/i,
		summary: "模型接口触发限流或配额不足，请稍后重试，或在模型设置中切换渠道。",
		needsModelConfig: true,
	},
	{
		test: /econnrefused|enotfound|etimedout|econnreset|fetch\s+failed|network\s*error|socket\s+hang\s+up|timed?\s*out|\b502\b|\b503\b|\b504\b|bad\s+gateway|service\s+unavailable/i,
		summary: "连接模型服务超时或网络中断，请检查网络、代理地址或稍后重试。",
		needsModelConfig: true,
	},
];

/** 把底层 SDK / HTTP / 渠道报错转成玩家看得懂的中文提示与配置跳转信号。 */
export function formatFriendlyModelError(raw: string): FriendlyModelError {
	const cleaned = raw.trim();
	if (cleaned === "") {
		return {
			summary: "本轮生成失败，请重试或检查模型配置。",
			needsModelConfig: true,
			detail: null,
		};
	}
	for (const rule of MODEL_ERROR_RULES) {
		if (rule.test.test(cleaned)) {
			return {
				summary: rule.summary,
				needsModelConfig: rule.needsModelConfig,
				detail: cleaned === rule.summary ? null : cleaned,
			};
		}
	}
	return {
		summary: cleaned,
		needsModelConfig: false,
		detail: null,
	};
}

/**
 * 判断是否仍需渲染流式阶段乐观展示的用户气泡。
 * 服务端在调用模型前已将用户楼层落库，若 path 末尾已经出现同一条用户发言（含错误刷新后），
 * 则立即去重，防止首条或重试消息出现双用户气泡。
 */
export function shouldRenderOptimisticSaid(
	nodes: readonly {
		readonly role: string;
		readonly raw: string;
		readonly oocDirective?: string | null;
	}[],
	streaming: Streaming | null,
): boolean {
	if (streaming === null || streaming.said === null) return false;
	const last = nodes.at(-1);
	if (last === undefined || last.role !== "user") return true;
	const expected = (streaming.rawSaid ?? streaming.said).trim();
	if (expected === "") return false;
	const lastRaw = last.raw.trim();
	const lastOoc = last.oocDirective?.trim() ?? "";
	if (lastRaw === expected || lastOoc === expected) return false;
	if (
		streaming.said.startsWith("[导演提示] ") &&
		lastRaw === streaming.said.slice("[导演提示] ".length).trim()
	) {
		return false;
	}
	return true;
}
