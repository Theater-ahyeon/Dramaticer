import type {
	ChatProfile,
	LlmModelRole,
	LlmStopReason,
	LlmToolTransport,
	LlmTruncationReason,
	StructuredOutputMode,
	TurnMode,
	TurnTrace,
} from "@dramaticer/core";
import { describeRerollReason } from "./reroll";

export interface TraceRow {
	readonly label: string;
	readonly value: string;
}

export interface TraceOmissionView {
	readonly blockType: string;
	readonly characters: number;
	readonly tokens: number;
}

export interface TraceHistoryView {
	readonly policy: string;
	readonly recentRawFloors: number;
	readonly omitted: readonly TraceOmissionView[];
}

export interface TraceContextEntryView {
	readonly segmentId: string;
	readonly kindLabel: string;
	readonly source: string;
	readonly tokens: number;
	readonly statusLabel: string;
	readonly appendedTo: string | null;
	readonly history: TraceHistoryView | null;
}

export interface TraceContextView {
	readonly budgetTokens: number;
	readonly totalTokens: number;
	readonly entries: readonly TraceContextEntryView[];
	readonly dropped: readonly string[];
	readonly missingSlots: readonly string[];
	readonly conditionFalse: readonly string[];
}

export interface TraceView {
	readonly turnRows: readonly TraceRow[];
	readonly llmRows: readonly TraceRow[];
	readonly cacheRows: readonly TraceRow[];
	readonly toolsRows: readonly TraceRow[];
	readonly structuredRows: readonly TraceRow[];
	readonly timingRows: readonly TraceRow[];
	readonly context: TraceContextView;
}

function describePrefixRebuildReason(
	reason: NonNullable<TurnTrace["cache"]>["prefixRebuildReason"],
): string {
	switch (reason) {
		case "initial":
			return "首轮建立";
		case "cold_prefix_changed":
			return "冷前缀变更";
		case "chapter_archive_roll":
			return "章摘要滚动切换";
		case "chapter_archive_changed":
			return "章摘要变更";
		case "history_evicted":
			return "历史窗口截断";
		case "history_mutated":
			return "历史楼层变更";
		case "degraded_layout":
			return "缓存布局降级";
		default:
			return "无重建";
	}
}

function buildCacheRows(trace: TurnTrace): readonly TraceRow[] {
	const cache = trace.cache;
	const hitTokens = cache?.hitTokens ?? trace.llm.usage.cachedTokens;
	const promptTokens = cache?.promptTokens ?? trace.llm.usage.promptTokens;
	const cachedRate =
		cache?.cachedTokensRate !== undefined
			? cache.cachedTokensRate
			: hitTokens !== null && promptTokens !== null && promptTokens > 0
				? Math.min(1, hitTokens / promptTokens)
				: null;
	const stabilityText =
		cache?.prefixStabilityRate !== undefined &&
		cache.prefixStabilityRate !== null
			? `${(cache.prefixStabilityRate * 100).toFixed(1)}%（${cache.stablePrefixBytes ?? 0} / ${cache.previousPrefixBytes ?? 0} B）`
			: cache?.prefixBytes !== undefined
				? `首轮基准（${cache.prefixBytes} B）`
				: "没有记录";
	const hitText =
		cachedRate !== null
			? `${(cachedRate * 100).toFixed(1)}%（${hitTokens ?? 0} / ${promptTokens ?? 0} token）`
			: cache?.source === "none"
				? "渠道未报告"
				: "没有记录";
	const layoutText =
		cache?.degraded === true
			? `已降级${cache.breakFloor === null || cache.breakFloor === undefined ? "" : `（第 ${cache.breakFloor} 楼）`}`
			: "冷热分离正常";
	const rows: TraceRow[] = [
		{ label: "前缀字节稳定率", value: stabilityText },
		{
			label: "前缀重建原因",
			value: describePrefixRebuildReason(cache?.prefixRebuildReason),
		},
		{ label: "实测 cached_tokens 命中率", value: hitText },
		{ label: "缓存布局", value: layoutText },
	];
	if (cache?.zoneTokens !== undefined) {
		const z = cache.zoneTokens;
		rows.push({
			label: "分段 token",
			value: `冷前缀 ${z.coldPrefix} · 章归档 ${z.chapterArchives} · 历史 ${z.historyBlocks} · 热后缀 ${z.hotSuffix} · 契约 ${z.contract}`,
		});
	}
	return rows;
}

export function buildTraceView(trace: TurnTrace): TraceView {
	return {
		turnRows: [
			{ label: "楼层", value: trace.nodeId },
			{ label: "回合模式", value: describeTurnMode(trace.turnMode) },
			{ label: "对话档位", value: describeChatProfile(trace.profile) },
			{
				label: "重 roll 原因",
				value: describeRerollReason(trace.rerollReason),
			},
			{ label: "模板", value: trace.templateId },
			{ label: "生成时间", value: trace.createdAt },
		],
		llmRows: [
			{ label: "模型", value: trace.llm.model },
			{ label: "角色", value: describeLlmRole(trace.llm.role) },
			{ label: "渠道", value: trace.llm.channel ?? "没有记录" },
			{
				label: "结束原因",
				value: describeStopReason(trace.llm.stopReason),
			},
			{ label: "finishReason", value: trace.llm.finishReason ?? "没有记录" },
			{
				label: "截断",
				value:
					trace.llm.truncations.length === 0
						? "没有"
						: trace.llm.truncations
								.map((reason) => describeTruncation(reason))
								.join("、"),
			},
			{ label: "输入 token", value: tokenText(trace.llm.usage.promptTokens) },
			{
				label: "输出 token",
				value: tokenText(trace.llm.usage.completionTokens),
			},
			{ label: "合计 token", value: tokenText(trace.llm.usage.totalTokens) },
			{
				label: "思考 token",
				value: tokenText(trace.llm.usage.reasoningTokens),
			},
			{ label: "缓存 token", value: tokenText(trace.llm.usage.cachedTokens) },
			{ label: "请求次数", value: String(trace.llm.attempts) },
			{ label: "模型轮次", value: String(trace.llm.rounds) },
			{ label: "缓存命中", value: trace.llm.cached ? "是" : "否" },
		],
		cacheRows: buildCacheRows(trace),
		toolsRows: [
			{ label: "传输", value: describeTransport(trace.tools.transport) },
			{
				label: "读取轮次",
				value: `${trace.tools.rounds} / 软上限 ${trace.tools.maxRounds}`,
			},
			{
				label: "达到软上限",
				value: trace.tools.capped ? "是，本轮按上限收束" : "否",
			},
			{ label: "调用", value: describeToolCalls(trace.tools.calls) },
			{ label: "被拒绝", value: describeToolRejections(trace.tools.rejected) },
		],
		structuredRows: [
			{
				label: "模式",
				value: describeStructuredMode(trace.structured.mode),
			},
			{
				label: "接受 state_update",
				value: String(trace.structured.acceptedStateUpdates),
			},
			{
				label: "接受 plot_note",
				value: String(trace.structured.acceptedNotes),
			},
			{
				label: "问题",
				value:
					trace.structured.issues.length === 0
						? "没有"
						: String(trace.structured.issues.length),
			},
		],
		timingRows: [
			{
				label: "首字",
				value:
					trace.timing.firstTokenMs === null
						? "没有记录"
						: `${trace.timing.firstTokenMs} 毫秒`,
			},
			{ label: "总耗时", value: `${trace.timing.durationMs} 毫秒` },
		],
		context: {
			budgetTokens: trace.context.budgetTokens,
			totalTokens: trace.context.totalTokens,
			entries: trace.context.entries.map((entry) => ({
				segmentId: entry.segmentId,
				kindLabel: describeContextKind(entry),
				source: entry.source,
				tokens: entry.tokens,
				statusLabel: describeContextStatus(entry.status),
				appendedTo:
					entry.appendedTo === undefined ? null : "最后一条 user 消息",
				history:
					entry.history === undefined
						? null
						: {
								policy: describeBlockPolicy(entry.history.policy),
								recentRawFloors: entry.history.recentRawFloors,
								omitted: entry.history.omitted.map((omission) => ({
									blockType: omission.blockType,
									characters: omission.characters,
									tokens: omission.tokens,
								})),
							},
			})),
			dropped: trace.context.entries
				.filter((entry) => entry.status === "budget-dropped")
				.map((entry) => entry.segmentId),
			missingSlots: trace.context.entries
				.filter((entry) => entry.status === "missing-slot")
				.map((entry) => entry.segmentId),
			conditionFalse: trace.context.entries
				.filter((entry) => entry.status === "condition-false")
				.map((entry) => entry.segmentId),
		},
	};
}

export function tokenText(value: number | null): string {
	return value === null ? "没有记录" : `${value} token`;
}

export function describeTurnMode(mode: TurnMode): string {
	return mode === "fast" ? "快回合" : "深回合";
}

export function describeChatProfile(profile: ChatProfile): string {
	return profile === "native" ? "原生（全部槽位）" : "基线（naive）";
}

export function describeLlmRole(role: LlmModelRole): string {
	switch (role) {
		case "writer":
			return "正文";
		case "settler":
			return "结算";
		case "planner":
			return "规划";
		case "judge":
			return "裁判";
	}
}

export function describeStopReason(reason: LlmStopReason): string {
	switch (reason) {
		case "stop":
			return "正常结束";
		case "length":
			return "达到长度上限";
		case "toolUse":
			return "请求工具调用";
		case "error":
			return "错误";
		case "aborted":
			return "中止";
	}
}

export function describeTruncation(reason: LlmTruncationReason): string {
	switch (reason) {
		case "length":
			return "达到长度上限";
		case "unclosed_tag":
			return "标签未闭合";
		case "abrupt_end":
			return "正文突然中断";
	}
}

export function describeTransport(transport: LlmToolTransport): string {
	return transport === "native" ? "原生函数调用" : "文本协议";
}

export function describeStructuredMode(mode: StructuredOutputMode): string {
	return mode === "function-call" ? "函数调用" : "文本标签";
}

export function describeBlockPolicy(policy: string): string {
	return policy === "full" ? "完整原文" : "默认（省略显示类块）";
}

export function describeContextStatus(status: string): string {
	switch (status) {
		case "included":
			return "已注入";
		case "budget-dropped":
			return "预算裁掉";
		case "missing-slot":
			return "槽位缺失";
		case "condition-false":
			return "条件不满足";
		default:
			return status;
	}
}

function describeContextKind(
	entry: TurnTrace["context"]["entries"][number],
): string {
	if (entry.kind === "slot") {
		return entry.slot === null ? "槽位" : `槽位 ${entry.slot}`;
	}
	return "静态段";
}

function describeToolCalls(calls: TurnTrace["tools"]["calls"]): string {
	if (calls.length === 0) return "没有";
	return calls
		.map(
			(call) =>
				`${call.name} ${call.ok ? "成功" : `失败（${call.error ?? "没有原因"}）`}`,
		)
		.join("；");
}

function describeToolRejections(
	rejected: TurnTrace["tools"]["rejected"],
): string {
	if (rejected.length === 0) return "没有";
	return rejected.map((item) => `${item.name}（${item.reason}）`).join("；");
}
