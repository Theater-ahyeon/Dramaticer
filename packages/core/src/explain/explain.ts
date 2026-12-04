import {
	BACKGROUND_BUDGET_EVENTS_KV_KEY,
	parseStoredBackgroundBudgetEvents,
} from "../domain/background.js";
import {
	readDirectorPlan,
	resolveCurrentBeat,
} from "../domain/director-plan-resolve.js";
import { readLedgerFacts } from "../ledger/read.js";
import {
	DEFAULT_MAX_SCENE_FLOORS,
	readSceneSegments,
} from "../ledger/scenes.js";
import type { TurnRunDetail } from "../run-log.js";
import type { StoryStore } from "../store/story-store.js";
import type { TurnTrace } from "../trace.js";
import type {
	ExplainBeatRecord,
	ExplainBeatSection,
	ExplainContextSection,
	ExplainReport,
	ExplainRetrievalSection,
	ExplainSceneRecord,
	ExplainSceneSection,
	ExplainSuggestion,
} from "./explain-types.js";

export { renderExplainReport } from "./explain-render.js";
export type {
	ExplainBeatRecord,
	ExplainBeatSection,
	ExplainContextSection,
	ExplainDirectorSection,
	ExplainLedgerSection,
	ExplainReport,
	ExplainRetrievalSection,
	ExplainSceneArchiveState,
	ExplainSceneRecord,
	ExplainSceneSection,
	ExplainSuggestion,
} from "./explain-types.js";

/**
 * 只读排障：解释一个楼层的 Trace、上下文分段与检索、台账与导演决策。
 * 不写楼层、不改变 head、不调用模型。
 */
export function explainNode(
	store: Pick<
		StoryStore,
		| "getNode"
		| "getTurnTrace"
		| "getStateDiffs"
		| "getDirectorDecision"
		| "getStateSnapshot"
		| "getStateDiffsAlongPath"
		| "getTurnRunForNode"
		| "listTurnRunEvents"
		| "listDirectorPlanEntries"
		| "listDirectorBeatStatesAlongPath"
		| "getPathToNode"
		| "getSceneLog"
		| "getSceneArchive"
		| "listSceneControlKindsOnPath"
	> &
		Partial<Pick<StoryStore, "getStoryValue">>,
	nodeId: string,
): ExplainReport {
	if (typeof nodeId !== "string" || nodeId.length === 0) {
		throw new Error("排障必须指定楼层节点 id");
	}
	const node = store.getNode(nodeId);
	if (!node) {
		throw new Error(`楼层节点不存在：${nodeId}`);
	}
	const trace = store.getTurnTrace(nodeId);
	const runRecord = store.getTurnRunForNode(nodeId);
	const run: TurnRunDetail | null =
		runRecord === null
			? null
			: {
					run: runRecord,
					events: store.listTurnRunEvents(runRecord.runId),
				};
	const context = trace === null ? null : buildContextSection(trace);
	const retrieval =
		context === null
			? []
			: context.entries.flatMap((entry): ExplainRetrievalSection[] => {
					if (entry.retrieval === undefined) return [];
					return [
						{
							segmentId: entry.segmentId,
							routes: entry.retrieval.routes,
							hits: entry.retrieval.hits,
							injectedNodeIds: entry.retrieval.injectedNodeIds,
							injected: entry.retrieval.injected ?? [],
						},
					];
				});
	const decisionNodeId =
		node.role === "assistant" ? (node.parentId ?? node.id) : node.id;
	const decision = store.getDirectorDecision(decisionNodeId);
	const notes: string[] = [];
	if (trace === null) {
		notes.push(
			node.role === "assistant"
				? `楼层 ${nodeId} 没有 Trace：这一楼不是生成出来的助手楼层，或者生成被中止；上下文与检索无法解释。`
				: `楼层 ${nodeId} 是消息楼层，不保存 Trace；请指定它之后的助手楼层查看生成记录。`,
		);
	}
	if (decision === null) {
		notes.push(
			`楼层 ${decisionNodeId} 没有导演决策记录：导演关闭，或者这一轮没有评估导演。`,
		);
	}
	const backgroundBudgetEvents = parseStoredBackgroundBudgetEvents(
		store.getStoryValue?.(node.storyId, BACKGROUND_BUDGET_EVENTS_KV_KEY) ??
			null,
	).filter((event) => event.nodeId === nodeId || event.nodeId === null);
	const report: ExplainReport = {
		nodeId,
		storyId: node.storyId,
		role: node.role,
		trace,
		run,
		context,
		hooks: trace?.hooks ?? [],
		retrieval,
		ledger: {
			facts: readLedgerFacts(store, nodeId),
			diffs: store.getStateDiffs(nodeId),
		},
		director: decision === null ? null : { nodeId: decisionNodeId, decision },
		beats: buildBeatSection(store, node.storyId, nodeId),
		scenes: buildSceneSection(store, nodeId),
		backgroundBudgetEvents,
		notes,
		suggestions: [],
	};
	return { ...report, suggestions: buildSuggestions(report) };
}

function buildSceneSection(
	store: Pick<
		StoryStore,
		| "getNode"
		| "getPathToNode"
		| "getSceneLog"
		| "getSceneArchive"
		| "listSceneControlKindsOnPath"
	>,
	nodeId: string,
): ExplainSceneSection {
	const segments = readSceneSegments(store, nodeId, DEFAULT_MAX_SCENE_FLOORS);
	const scenes = segments.map((segment): ExplainSceneRecord => {
		if (segment.endNodeId === null) {
			return {
				startNodeId: segment.startNodeId,
				endNodeId: null,
				floorCount: segment.floorIds.length,
				boundary: null,
				archive: null,
				stale: false,
			};
		}
		const archive = store.getSceneArchive(segment.endNodeId);
		if (archive === null) {
			return {
				startNodeId: segment.startNodeId,
				endNodeId: segment.endNodeId,
				floorCount: segment.floorIds.length,
				boundary: segment.boundary,
				archive: null,
				stale: false,
			};
		}
		const stale =
			archive.startNodeId !== segment.startNodeId ||
			archive.floorCount !== segment.floorIds.length ||
			archive.boundary !== segment.boundary;
		return {
			startNodeId: segment.startNodeId,
			endNodeId: segment.endNodeId,
			floorCount: segment.floorIds.length,
			boundary: segment.boundary,
			archive: {
				summary: archive.summary,
				stateChanges: archive.stateChanges.length,
				cluesOpened: archive.cluesOpened.length,
				cluesClosed: archive.cluesClosed.length,
				createdAt: archive.createdAt,
			},
			stale,
		};
	});
	return { maxSceneFloors: DEFAULT_MAX_SCENE_FLOORS, scenes };
}

function buildBeatSection(
	store: Pick<
		StoryStore,
		"getNode" | "listDirectorPlanEntries" | "listDirectorBeatStatesAlongPath"
	>,
	storyId: string,
	nodeId: string,
): ExplainBeatSection {
	const plan = readDirectorPlan(store, storyId);
	const order: string[] = [];
	for (const arc of plan.arcs) {
		for (const sequence of arc.sequences) {
			for (const beat of sequence.beats) {
				order.push(beat.id);
			}
		}
	}
	if (order.length === 0) {
		return { current: null, planBeats: 0, exhausted: false, records: [] };
	}
	const current = resolveCurrentBeat(store, storyId, nodeId);
	const currentIndex = current === null ? null : order.indexOf(current.beat.id);
	const rows = [...store.listDirectorBeatStatesAlongPath(nodeId)].reverse();
	const records = rows.map((row, index): ExplainBeatRecord => {
		const beatIndex = order.indexOf(row.beatId);
		const laterBeats = rows
			.slice(index + 1)
			.map((later) => order.indexOf(later.beatId));
		const advanced =
			beatIndex !== -1 &&
			((currentIndex !== null && currentIndex > beatIndex) ||
				laterBeats.some((later) => later > beatIndex) ||
				(current === null && index === rows.length - 1 && row.completed));
		return {
			nodeId: row.nodeId,
			beatId: row.beatId,
			completed: row.completed,
			createdAt: row.createdAt,
			advanced,
		};
	});
	return {
		current,
		planBeats: order.length,
		exhausted: current === null,
		records,
	};
}

function buildContextSection(trace: TurnTrace): ExplainContextSection {
	const entries = trace.context.entries;
	return {
		budgetTokens: trace.context.budgetTokens,
		totalTokens: trace.context.totalTokens,
		entries,
		dropped: entries.filter((entry) => entry.status === "budget-dropped"),
		missingSlots: entries.filter((entry) => entry.status === "missing-slot"),
		conditionFalse: entries.filter(
			(entry) => entry.status === "condition-false",
		),
	};
}

function buildSuggestions(report: ExplainReport): ExplainSuggestion[] {
	const suggestions: ExplainSuggestion[] = [];
	const trace = report.trace;
	const context = report.context;
	if (trace === null) {
		suggestions.push({
			advice:
				report.role === "assistant"
					? "重新生成这一楼，或者改用有 Trace 的助手楼层排障。"
					: "排障请指定消息楼层之后的助手楼层。",
			evidence: `楼层 ${report.nodeId} 没有 traces 记录`,
		});
	} else {
		if (trace.llm.truncations.length > 0) {
			suggestions.push({
				advice: `本楼回复被截断（${trace.llm.truncations.join("、")}）；可提高故事设置 maxTokens，或缩短要求的篇幅后重新生成。`,
				evidence: `Trace llm.stopReason=${trace.llm.stopReason}、llm.truncations=${JSON.stringify(trace.llm.truncations)}`,
			});
		}
		if (trace.tools.capped) {
			suggestions.push({
				advice: `读取工具达到软上限 ${trace.tools.maxRounds} 轮并提前收束；可在故事设置里提高 maxReadRounds。`,
				evidence: `Trace tools.rounds=${trace.tools.rounds}、tools.maxRounds=${trace.tools.maxRounds}、tools.capped=true`,
			});
		}
		if (trace.structured.issues.length > 0) {
			suggestions.push({
				advice:
					"结构化输出有被拒绝的条目，对应事实没有写进台账；修正输出格式后重新生成，或运行后台结算器补写。",
				evidence: `Trace structured.issues=${JSON.stringify(trace.structured.issues)}`,
			});
		}
	}
	if (context !== null) {
		if (context.dropped.length > 0) {
			const candidate = context.entries.reduce(
				(total, entry) => total + entry.tokens,
				0,
			);
			suggestions.push({
				advice: `预算裁剪丢掉了 ${context.dropped.length} 段（${context.dropped
					.map((entry) => entry.segmentId)
					.join(
						"、",
					)}）；可提高 budgetTokens，或降低这些段落的优先级、压缩内容。`,
				evidence: `Trace context.budgetTokens=${context.budgetTokens}，候选合计 ${candidate} token，实际注入 ${context.totalTokens} token`,
			});
		}
		if (context.missingSlots.length > 0 && trace?.profile !== "naive") {
			suggestions.push({
				advice: `槽位 ${context.missingSlots
					.map((entry) => entry.segmentId)
					.join(
						"、",
					)} 没有内容；检查素材是否已导入，并运行 \`dramaticer work\` 补齐后台任务。`,
				evidence: "Trace context.entries 里这些片段的 status=missing-slot",
			});
		}
	}
	for (const hook of report.hooks) {
		if (hook.outcome !== "timeout") continue;
		const label =
			(hook.extension as string) === "context.slot"
				? `槽位 ${hook.hook}`
				: `钩子 ${hook.hook}`;
		suggestions.push({
			advice: `${label} 的钩子（插件 ${hook.plugin}）超过时间预算被跳过，这一轮按缺失处理；检查该插件的耗时，或提高回合钩子的时间预算。`,
			evidence: `Trace hooks 里 outcome=timeout，耗时 ${hook.durationMs} 毫秒，原因：${hook.reason ?? "没有记录"}`,
		});
	}
	for (const hook of report.hooks) {
		for (const template of hook.templates ?? []) {
			if (template.outcome !== "timeout") continue;
			suggestions.push({
				advice: `${hook.plugin} 的模板「${template.source}」超过时间预算被跳过，这一条按空内容处理；检查模板里的循环与远程调用，或提高回合钩子的时间预算。`,
				evidence: `Trace hooks 里模板 outcome=timeout，耗时 ${template.durationMs} 毫秒，调用函数：${template.functions.length === 0 ? "无" : template.functions.join("、")}，原因：${template.reason ?? "没有记录"}`,
			});
		}
	}
	for (const section of report.retrieval) {
		if (section.hits.length === 0) {
			const routes =
				section.routes.length === 0
					? "无"
					: section.routes
							.map((route) => `${route.route} ${route.items.length} 条`)
							.join("、");
			suggestions.push({
				advice:
					"记忆检索没有命中任何条目；可把关键事实写进台账，或让它在最近的正文里再次出现。",
				evidence: `分段 ${section.segmentId} 的 retrieval.hits 为空，各路候选：${routes}`,
			});
			continue;
		}
		const injected = new Set(section.injectedNodeIds);
		const skipped = section.hits.filter((hit) => !injected.has(hit.nodeId));
		if (skipped.length > 0) {
			suggestions.push({
				advice: `检索命中但没有注入 ${skipped.length} 条（${skipped
					.map((hit) => hit.nodeId)
					.join("、")}）；这些楼层的 prompt 视图是空的，可检查楼层原文。`,
				evidence: `分段 ${section.segmentId} 的 retrieval.injectedNodeIds 少于 retrieval.hits`,
			});
		}
	}
	if (trace !== null && report.ledger.diffs.length === 0) {
		suggestions.push({
			advice:
				"本楼没有台账写入；如果模型本该输出状态，检查结构化输出模式，或运行后台结算器补写。",
			evidence: `getStateDiffs(${report.nodeId}) 返回 0 条`,
		});
	}
	if (trace !== null && report.director === null) {
		suggestions.push({
			advice:
				"本轮没有导演决策；检查故事设置的导演开关，或模板里是否保留了 director 槽位。",
			evidence: `楼层 ${report.nodeId} 有 Trace，但它对应的消息楼层没有 director_decisions 记录`,
		});
	}
	if (trace?.cache?.degraded === true) {
		suggestions.push({
			advice: `本轮前缀缓存已降级（${trace.cache.degradationReason ?? "冷热分离布局被破坏"}），如需高缓存命中请关闭历史中插或调整易变槽位位置。`,
			evidence: `trace.cache.degraded = true${trace.cache.breakFloor === null || trace.cache.breakFloor === undefined ? "" : `，breakFloor = ${trace.cache.breakFloor}`}`,
		});
	} else if (trace?.cache?.prefixRebuildReason === "cold_prefix_changed") {
		suggestions.push({
			advice:
				"本轮冷前缀发生变化并触发整段重建；如非刻意修改角色卡/常驻世界书，可检查是否误改了冷前缀内容。",
			evidence: "trace.cache.prefixRebuildReason = cold_prefix_changed",
		});
	}
	return suggestions;
}
