import type { ContextTraceEntry } from "../context/assembler.js";
import { SCENE_BOUNDARY_LABELS } from "../ledger/scenes.js";
import type { TurnTrace, TurnTraceCache } from "../trace.js";
import type { ExplainReport } from "./explain-types.js";

function statusLabel(status: ContextTraceEntry["status"]): string {
	switch (status) {
		case "included":
			return "已注入";
		case "budget-dropped":
			return "预算裁掉";
		case "missing-slot":
			return "槽位缺失";
		case "condition-false":
			return "条件不满足";
	}
}

function describePrefixRebuildReason(
	reason: TurnTraceCache["prefixRebuildReason"],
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

function describeCache(cache: TurnTraceCache | undefined): string {
	if (cache === undefined) return "   缓存：没有记录。";
	const rate =
		cache.cachedTokensRate !== undefined
			? cache.cachedTokensRate
			: cache.hitTokens !== null &&
					cache.promptTokens !== null &&
					cache.promptTokens > 0
				? Math.min(1, cache.hitTokens / cache.promptTokens)
				: null;
	const hitPart =
		cache.source === "none"
			? `实测 cached_tokens 命中率 未报告（输入 ${cache.promptTokens ?? "没有记录"} token）`
			: `实测 cached_tokens 命中率 ${rate === null ? "没有记录" : `${(rate * 100).toFixed(1)}%`}（命中 ${cache.hitTokens ?? "没有记录"} / 输入 ${cache.promptTokens ?? "没有记录"} token，来源 ${cache.source}）`;
	const stabilityPart =
		cache.prefixStabilityRate !== undefined &&
		cache.prefixStabilityRate !== null
			? `前缀字节稳定率 ${(cache.prefixStabilityRate * 100).toFixed(1)}%（稳定 ${cache.stablePrefixBytes ?? 0} / 上轮 ${cache.previousPrefixBytes ?? 0} B，${describePrefixRebuildReason(cache.prefixRebuildReason)}）`
			: cache.prefixBytes !== undefined
				? `前缀字节稳定率 首轮基准（${cache.prefixBytes} B，${describePrefixRebuildReason(cache.prefixRebuildReason)}）`
				: "前缀字节稳定率 没有记录";
	const degradedPart =
		cache.degraded === true
			? `；布局已降级${cache.breakFloor === null || cache.breakFloor === undefined ? "" : `（第 ${cache.breakFloor} 楼）`}`
			: "";
	return `   缓存：${stabilityPart}；${hitPart}${degradedPart}。`;
}

function describeSegmentOrder(trace: TurnTrace | null): string {
	if (
		trace === null ||
		trace.layout === undefined ||
		trace.segmentOrder === undefined
	) {
		return "   段落顺序：没有记录。";
	}
	return `   段落顺序：${trace.layout}（${trace.segmentOrder.join(" → ")}）`;
}

/** 把排障报告渲染成中文文本；字段顺序与 `ExplainReport` 一致。 */
export function renderExplainReport(report: ExplainReport): string {
	const lines: string[] = [];
	const roleLabel =
		report.role === "assistant"
			? "助手楼层"
			: report.role === "user"
				? "消息楼层"
				: "系统楼层";
	lines.push(`楼层 ${report.nodeId}（${roleLabel}，故事 ${report.storyId}）`);

	lines.push("");
	lines.push("1. 这一轮用的模型与结果");
	const trace = report.trace;
	if (trace === null) {
		lines.push("   没有记录（该楼层没有 Trace）。");
	} else {
		const toolCalls =
			trace.tools.calls.length === 0
				? "没有"
				: trace.tools.calls
						.map(
							(call) =>
								`${call.name} ${call.ok ? "成功" : `失败（${call.error ?? "没有原因"}）`}`,
						)
						.join("、");
		lines.push(
			`   模型：${trace.llm.model}（角色 ${trace.llm.role}，渠道 ${trace.llm.channel ?? "没有记录"}）`,
		);
		lines.push(
			`   模板：${trace.templateId}；模式：${trace.turnMode}；档位：${trace.profile}`,
		);
		if (trace.run !== null) {
			lines.push(
				`   运行：${trace.run.runId}（${trace.run.status}，事件 ${trace.run.eventCount} 条）`,
			);
		}
		lines.push(
			`   结束原因：${trace.llm.stopReason}（${trace.llm.finishReason ?? "没有记录"}）；截断：${
				trace.llm.truncations.length === 0
					? "没有"
					: trace.llm.truncations.join("、")
			}`,
		);
		lines.push(
			`   用量：输入 ${trace.llm.usage.promptTokens ?? "没有记录"} / 输出 ${trace.llm.usage.completionTokens ?? "没有记录"} / 合计 ${trace.llm.usage.totalTokens ?? "没有记录"} token；请求 ${trace.llm.attempts} 次，模型轮次 ${trace.llm.rounds}`,
		);
		lines.push(describeCache(trace.cache));
		lines.push(
			`   耗时：首字 ${trace.timing.firstTokenMs === null ? "没有记录" : `${trace.timing.firstTokenMs} 毫秒`}，总计 ${trace.timing.durationMs} 毫秒`,
		);
		lines.push(
			`   工具：传输 ${trace.tools.transport}，读取 ${trace.tools.rounds}/${trace.tools.maxRounds} 轮${trace.tools.capped ? "（达到软上限）" : ""}；调用 ${toolCalls}；拒绝 ${trace.tools.rejected.length} 次`,
		);
		lines.push(
			`   结构化输出：${trace.structured.mode}，接受 state_update ${trace.structured.acceptedStateUpdates} 条、plot_note ${trace.structured.acceptedNotes} 条，问题 ${trace.structured.issues.length} 条`,
		);
	}

	lines.push("");
	lines.push("2. 上下文分段与 token");
	const context = report.context;
	if (context === null) {
		lines.push("   没有记录。");
	} else {
		lines.push(
			`   合计 ${context.totalTokens} token，预算 ${context.budgetTokens} token`,
		);
		lines.push(describeSegmentOrder(trace));
		if (context.entries.length === 0) lines.push("   没有记录。");
		for (const entry of context.entries) {
			const kindLabel =
				entry.kind === "slot"
					? `槽位 ${entry.slot}`
					: entry.kind === "static"
						? "静态段"
						: entry.kind;
			const history =
				entry.history === undefined
					? ""
					: `；块视图 ${entry.history.policy}，最近 ${entry.history.recentRawFloors} 楼保留原文，省略 ${entry.history.omitted.length} 类块`;
			const appended =
				entry.appendedTo === undefined
					? ""
					: `；拼接到最后一条 user 消息（appendedTo: ${entry.appendedTo}）`;
			lines.push(
				`   - ${entry.segmentId}（${kindLabel}）${entry.tokens} token，${statusLabel(entry.status)}，来源 ${entry.source}${appended}${history}`,
			);
			if (entry.history !== undefined) {
				for (const omission of entry.history.omitted) {
					lines.push(
						`       省略块 ${omission.blockType} ${omission.characters} 字符、约 ${omission.tokens} token`,
					);
				}
			}
		}
	}

	lines.push("");
	lines.push("3. 被裁剪的段落与缺失槽位");
	if (context === null) {
		lines.push("   没有记录。");
	} else {
		const describe = (entries: readonly ContextTraceEntry[]): string =>
			entries.length === 0
				? "没有"
				: entries
						.map(
							(entry) =>
								`${entry.segmentId}（${entry.tokens} token，来源 ${entry.source}）`,
						)
						.join("、");
		lines.push(`   预算裁剪：${describe(context.dropped)}`);
		lines.push(`   缺失槽位：${describe(context.missingSlots)}`);
		lines.push(`   条件不满足：${describe(context.conditionFalse)}`);
	}

	lines.push("");
	lines.push("   回合钩子（时间预算与跳过原因）：");
	if (report.hooks.length === 0) {
		lines.push("     没有记录。");
	} else {
		const skipped = report.hooks.filter(
			(hook) => hook.outcome === "timeout",
		).length;
		lines.push(`     运行 ${report.hooks.length} 个，超时跳过 ${skipped} 个`);
		for (const hook of report.hooks) {
			const label =
				(hook.extension as string) === "context.slot"
					? `槽位 ${hook.hook}`
					: `钩子 ${hook.hook}`;
			const outcome = hook.outcome === "ok" ? "正常" : "超时跳过，按缺失处理";
			lines.push(
				`     - ${label}（插件 ${hook.plugin}）：${outcome}，${hook.durationMs} 毫秒${hook.reason === null ? "" : `，原因：${hook.reason}`}`,
			);
			for (const template of hook.templates ?? []) {
				const templateOutcome =
					template.outcome === "ok" ? "正常" : "超时跳过，按空内容处理";
				const functions =
					template.functions.length === 0
						? ""
						: `，调用函数：${template.functions.join("、")}`;
				lines.push(
					`       模板 ${template.source}：${templateOutcome}，${template.durationMs} 毫秒${functions}${template.reason === null ? "" : `，原因：${template.reason}`}`,
				);
			}
		}
	}

	lines.push("");
	lines.push("4. 记忆检索的每一路名次与融合结果");
	if (report.retrieval.length === 0) {
		lines.push("   没有记录（本轮没有记忆检索，或者记忆槽位没有返回内容）。");
	}
	for (const section of report.retrieval) {
		lines.push(`   分段 ${section.segmentId}：`);
		for (const route of section.routes) {
			const items =
				route.items.length === 0
					? "没有候选"
					: route.items
							.map(
								(item, index) =>
									`${item.nodeId}（${item.kind}，第 ${index + 1}）`,
							)
							.join("、");
			lines.push(`     路 ${route.route}：${items}`);
		}
		if (section.hits.length === 0) lines.push("     融合：没有命中");
		for (const hit of section.hits) {
			const sources = hit.sources
				.map((source) => `${source.route} 第 ${source.rank}`)
				.join("、");
			const injection = section.injected.find(
				(item) => item.nodeId === hit.nodeId,
			);
			const scope =
				injection === undefined
					? ""
					: injection.scope === "segment"
						? "，注入父段"
						: "，注入整楼";
			lines.push(
				`     融合：${hit.nodeId}（${hit.kind}）分数 ${hit.score.toFixed(4)}，来自 ${sources}${scope}${section.injectedNodeIds.includes(hit.nodeId) ? "，已注入" : "，未注入"}`,
			);
		}
	}

	lines.push("");
	lines.push("5. 台账快照与本楼写入");
	lines.push(`   快照事实 ${report.ledger.facts.length} 条：`);
	if (report.ledger.facts.length === 0) lines.push("     没有记录。");
	for (const fact of report.ledger.facts) {
		const time =
			fact.storyTime === null
				? ""
				: `，故事时间 ${fact.storyTime.start ?? "?"} 到 ${fact.storyTime.end ?? "?"}`;
		lines.push(
			`     - ${fact.path.join(".")} = ${JSON.stringify(fact.value)}（来源 ${fact.source}，写入楼层 ${fact.nodeId}${time}）`,
		);
	}
	lines.push(`   本楼写入 ${report.ledger.diffs.length} 条：`);
	if (report.ledger.diffs.length === 0) lines.push("     没有记录。");
	for (const diff of report.ledger.diffs) {
		const value = diff.op === "set" ? ` ${JSON.stringify(diff.value)}` : "";
		const reason = diff.reason === null ? "" : `，原因 ${diff.reason}`;
		const confidence =
			diff.confidence === null ? "" : `，置信度 ${diff.confidence}`;
		lines.push(
			`     - ${diff.path.join(".")} ${diff.op}${value}（来源 ${diff.source}${confidence}${reason}）`,
		);
	}

	lines.push("");
	lines.push("6. 导演决策");
	if (report.director === null) {
		lines.push("   没有记录。");
	} else {
		lines.push(`   决策写在楼层 ${report.director.nodeId}`);
		lines.push(
			`   指令：${report.director.decision.directive ?? "没有建议（没有机制触发）"}`,
		);
		lines.push("   机制：");
		for (const mechanism of report.director.decision.mechanisms) {
			lines.push(
				`     - ${mechanism.name}：${mechanism.triggered ? "触发" : "未触发"}，${mechanism.reason}`,
			);
		}
		lines.push(`   信号：${JSON.stringify(report.director.decision.signals)}`);
	}

	lines.push("");
	lines.push("7. 当前拍与落拍记录");
	const beats = report.beats;
	if (beats.planBeats === 0) {
		lines.push("   没有记录（故事还没有导演计划）。");
	} else if (beats.current === null) {
		lines.push(`   当前拍：没有（计划里的 ${beats.planBeats} 拍已经走完）。`);
	} else {
		lines.push(
			`   当前拍：${beats.current.beat.id}（弧线 ${beats.current.arc.id}，序列 ${beats.current.sequence.id}）目标：${beats.current.beat.goal}`,
		);
		lines.push(
			`   计划里共 ${beats.planBeats} 拍，已完成 ${beats.records.filter((record) => record.completed).length} 条记录。`,
		);
	}
	if (beats.records.length === 0) {
		lines.push("   落拍记录：没有记录。");
	} else {
		lines.push("   落拍记录：");
		for (const record of beats.records) {
			lines.push(
				`     - 楼层 ${record.nodeId}，节拍 ${record.beatId}，${record.completed ? "已完成" : "未完成"}，${record.advanced ? "已前进到下一拍" : "停在原地"}（写下于 ${record.createdAt}）`,
			);
		}
	}

	lines.push("");
	lines.push("8. 修正建议");
	if (report.suggestions.length === 0) {
		lines.push("   没有需要修正的地方。");
	}
	for (const suggestion of report.suggestions) {
		lines.push(`   - ${suggestion.advice}`);
		lines.push(`     证据：${suggestion.evidence}`);
	}

	lines.push("");
	lines.push("9. 运行时间线");
	if (report.run === null) {
		lines.push(
			"   没有记录（快回合不写运行日志，或者这一楼不是深回合提交的助手楼层）。",
		);
	} else {
		const run = report.run.run;
		lines.push(
			`   运行 ${run.runId}：模式 ${run.mode}，状态 ${run.status}，开始 ${run.startedAt}，结束 ${run.finishedAt ?? "没有结束"}`,
		);
		if (report.run.events.length === 0) {
			lines.push("   没有事件。");
		}
		for (const event of report.run.events) {
			lines.push(
				`   - #${event.seq} ${event.kind}：${JSON.stringify(event.payload)}`,
			);
		}
	}

	lines.push("");
	lines.push("10. 场次划分与归档");
	const sceneSection = report.scenes;
	const openScenes = sceneSection.scenes.filter(
		(scene) => scene.endNodeId === null,
	).length;
	lines.push(
		`   每场最多 ${sceneSection.maxSceneFloors} 楼，共 ${sceneSection.scenes.length} 场，其中 ${openScenes} 场进行中。`,
	);
	if (sceneSection.scenes.length === 0) {
		lines.push("   没有记录（当前路径上没有助手楼层）。");
	}
	for (const [index, scene] of sceneSection.scenes.entries()) {
		const range =
			scene.endNodeId === null
				? `楼层 ${scene.startNodeId} 起`
				: `楼层 ${scene.startNodeId} 到 ${scene.endNodeId}`;
		const boundary =
			scene.boundary === null
				? "进行中"
				: SCENE_BOUNDARY_LABELS[scene.boundary];
		let status: string;
		if (scene.endNodeId === null) {
			status = "还没有归档";
		} else if (scene.archive === null) {
			status = "待归档";
		} else if (scene.stale) {
			status = "归档与当前划分不一致，待重新归档";
		} else {
			status = `已归档（摘要 ${scene.archive.summary.length} 字，状态变化 ${scene.archive.stateChanges} 条，开了线索 ${scene.archive.cluesOpened} 条、收了 ${scene.archive.cluesClosed} 条，写于 ${scene.archive.createdAt}）`;
		}
		lines.push(
			`   - 场次 ${index + 1}：${range}（${scene.floorCount} 楼，${boundary}），${status}`,
		);
	}

	lines.push("");
	lines.push("11. 后台预算与延后记录");
	if (report.backgroundBudgetEvents.length === 0) {
		lines.push("   没有记录。");
	} else {
		for (const event of report.backgroundBudgetEvents) {
			lines.push(
				`   - ${event.kind}（${event.code}）：${event.reason}（常规配额 ${event.regularUsed}/${event.regularLimit}，记录于 ${event.at}）`,
			);
		}
	}

	if (report.notes.length > 0) {
		lines.push("");
		for (const note of report.notes) lines.push(`注：${note}`);
	}
	return lines.join("\n");
}
