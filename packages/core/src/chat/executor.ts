import { BlockParser, parseBlocks } from "../blocks/parser.js";
import type { ParsedContent } from "../blocks/types.js";
import type { JsonObject } from "../json.js";
import { assertToolTransport } from "../llm/channels.js";
import type {
	LlmMessage,
	LlmResult,
	LlmToolCall,
	LlmToolDefinition,
} from "../llm/types.js";
import type { AcceptedStateUpdate } from "../structured/types.js";
import {
	type DeepContextOmission,
	addContextOmission,
	pruneToolRoundTrips,
} from "./context-window.js";
import {
	addUsage,
	emptyUsage,
	insertToolProtocol,
	runTool,
	shiftBreakpointsAfterInsert,
	throwIfAborted,
} from "./executor-tools.js";
import {
	type ModelTurnOptions,
	type ModelTurnResult,
	type ModelTurnStopReason,
	type RoundToolCall,
	type ToolCallRejection,
	type ToolCallTrace,
	TurnAbortedError,
} from "./executor-types.js";
import { formatGuidanceMessage } from "./guidance.js";
import { DEFAULT_MAX_READ_ROUNDS, assertMaxReadRounds } from "./mode.js";
import { TextToolStreamFilter, extractTextToolCalls } from "./tool-protocol.js";

export {
	type ModelTurnOptions,
	type ModelTurnResult,
	type ModelTurnStopReason,
	type ToolCallRejection,
	type ToolCallTrace,
	TurnAbortedError,
} from "./executor-types.js";

/**
 * 无状态单轮执行器：组装好的上下文先发一次主请求；模型请求工具时，
 * 按注册表声明的权限校验并执行：只读工具直接执行，待提交写入只收集，
 * 侧效应工具只登记，结果作为工具消息发回去。快回合按 `maxReadRounds`
 * 收束，深回合按工具调用总次数与运行时长收束。工具传输可以是原生函数
 * 调用，也可以是正文里的 `<tool>` 文本协议，两种方式共用这里的校验、
 * 执行与上限。
 */
export async function runModelTurns(
	options: ModelTurnOptions,
): Promise<ModelTurnResult> {
	const maxReadRounds = options.maxReadRounds ?? DEFAULT_MAX_READ_ROUNDS;
	assertMaxReadRounds(maxReadRounds, "读取工具软上限");
	const transport = assertToolTransport(
		options.toolTransport ?? "native",
		"工具传输方式",
	);
	if (options.messages.length === 0) {
		throw new Error("上下文消息不能为空");
	}
	const now = options.now ?? Date.now;
	const startedAt = now();
	const enabledTools = options.tools ?? [];
	const disabledTools = options.disabledTools ?? [];
	const tools = [
		...(options.structuredTools ?? []),
		...(enabledTools as readonly LlmToolDefinition[]),
	];
	const toolNames = new Set(tools.map((tool) => tool.name));
	const structuredNames = new Set(
		(options.structuredTools ?? []).map((tool) => tool.name),
	);
	const definitions = new Map(
		enabledTools.map((tool) => [tool.name, tool] as const),
	);
	const disabledDefinitions = new Map(
		disabledTools.map((tool) => [tool.name, tool] as const),
	);
	for (const name of disabledDefinitions.keys()) {
		if (definitions.has(name)) {
			throw new Error(`工具 ${name} 不能同时启用与停用`);
		}
	}
	const messages: LlmMessage[] = [...options.messages];
	let activeBreakpoints = options.cacheBreakpoints ?? null;
	if (transport === "text" && tools.length > 0) {
		const insertedAt = insertToolProtocol(messages, tools);
		activeBreakpoints = shiftBreakpointsAfterInsert(
			activeBreakpoints,
			insertedAt,
		);
	}
	const allToolCalls: LlmToolCall[] = [];
	const calls: ToolCallTrace[] = [];
	const rejected: ToolCallRejection[] = [];
	const proposedStateUpdates: AcceptedStateUpdate[] = [];
	let lastProgressPhase: string | null = null;
	let rounds = 0;
	let capped = false;
	let firstTokenMs: number | null = null;
	let blocks: readonly ParsedContent[] = [];
	let last: LlmResult | null = null;
	let finalText = "";
	let usage = emptyUsage();
	let attempts = 0;
	let modelRounds = 0;
	let cached = true;
	let roundText = "";
	let roundReasoning = "";
	let roundIndex = 0;
	let toolCallCount = 0;
	let stopReason: ModelTurnStopReason = "completed";
	/** 工具往返的成对省略；只累计，不记录被省略的正文。 */
	let contextOmitted: DeepContextOmission | null = null;
	/** 最近一轮的非空正文；上限收束时没有新正文就沿用它。 */
	let lastBody = "";
	/** 达到读取工具软上限且尚未产出正文时，禁用工具再做一次收束生成，避免直接抛错。 */
	let forcedNoTools = false;

	try {
		for (;;) {
			throwIfAborted(options.signal);
			if (
				options.maxDurationMs !== undefined &&
				now() - startedAt >= options.maxDurationMs
			) {
				stopReason = "timeout";
				options.onRunEvent?.({
					kind: "limit",
					payload: {
						reason: "timeout",
						maxDurationMs: options.maxDurationMs,
						durationMs: now() - startedAt,
					},
				});
				finalText =
					lastBody.trim().length > 0
						? lastBody
						: (options.draft?.text.trim().length ?? 0) > 0
							? (options.draft?.text ?? "")
							: lastBody;
				blocks = parseBlocks(finalText);
				break;
			}
			if (options.contextWindow !== undefined) {
				const pruned = pruneToolRoundTrips(messages, options.contextWindow);
				if (pruned.omitted !== null) {
					messages.splice(0, messages.length, ...pruned.messages);
					contextOmitted = addContextOmission(contextOmitted, pruned.omitted);
				}
			}
			// 指引在成对省略之后追加，保证不会被当作较早的工具往返省略掉。
			for (const text of options.guidance?.drain() ?? []) {
				messages.push({ role: "user", content: formatGuidanceMessage(text) });
			}
			const request = {
				messages,
				...(activeBreakpoints === null
					? {}
					: { cacheBreakpoints: activeBreakpoints }),
				...(options.promptCacheKey === undefined
					? {}
					: { promptCacheKey: options.promptCacheKey }),
				tools:
					!forcedNoTools && transport === "native" && tools.length > 0
						? tools
						: undefined,
				model: options.model,
				maxTokens: options.maxTokens,
				temperature: options.temperature,
				seed: options.seed,
				reasoning: options.reasoning,
				signal: options.signal,
			};
			const roundNumber = roundIndex + 1;
			options.onRunEvent?.({
				kind: "model.request",
				payload: {
					round: roundNumber,
					model: options.model ?? null,
					messages: messages.length,
					tools: tools.length,
					transport,
				},
			});
			const requestStartedAt = now();
			const parser = new BlockParser();
			const filter = transport === "text" ? new TextToolStreamFilter() : null;
			roundText = "";
			roundReasoning = "";
			const stream = options.client.stream(
				request,
				options.continuation === undefined
					? undefined
					: { continuation: options.continuation },
			);
			for await (const event of stream) {
				if (event.type === "thinking_delta") {
					roundReasoning += event.delta;
					options.onThinkingDelta?.(event.delta);
					continue;
				}
				if (firstTokenMs === null) firstTokenMs = now() - startedAt;
				roundText += event.delta;
				const visible =
					filter === null ? event.delta : filter.push(event.delta);
				if (visible.length === 0) continue;
				parser.push(visible);
				options.onTextDelta?.(visible, parser.snapshot());
			}
			if (filter !== null) {
				const tail = filter.finish();
				if (tail.length > 0) {
					parser.push(tail);
					options.onTextDelta?.(tail, parser.snapshot());
				}
			}
			const result = await stream.result();
			if (roundText !== result.text) {
				throw new Error(
					"流式增量拼接后的正文与生成结果不一致，无法保存楼层原文",
				);
			}
			last = result;
			usage = addUsage(usage, result.usage);
			attempts += result.attempts;
			modelRounds += result.rounds;
			cached &&= result.cached;

			const extraction =
				transport === "text" ? extractTextToolCalls(result.text) : null;
			const body = extraction === null ? result.text : extraction.body;
			const roundCalls: RoundToolCall[] =
				extraction === null
					? result.toolCalls.map((call) => ({
							id: call.id,
							name: call.name,
							arguments: call.arguments,
							native: call.native,
							error: null,
						}))
					: extraction.calls.map((call, index) => ({
							id: `text-${roundIndex}-${index}`,
							name: call.name,
							arguments: call.arguments,
							error: call.error,
						}));
			roundIndex += 1;
			options.onRunEvent?.({
				kind: "model.response",
				payload: {
					round: roundNumber,
					stopReason: result.stopReason,
					finishReason: result.finishReason,
					textLength: body.length,
					usage: {
						promptTokens: result.usage.promptTokens,
						completionTokens: result.usage.completionTokens,
						totalTokens: result.usage.totalTokens,
						reasoningTokens: result.usage.reasoningTokens,
						cachedTokens: result.usage.cachedTokens,
					},
					attempts: result.attempts,
					cached: result.cached,
					durationMs: now() - requestStartedAt,
				},
			});
			for (const call of roundCalls) {
				if (call.error === null && call.arguments !== null) {
					allToolCalls.push({
						id: call.id,
						name: call.name,
						arguments: call.arguments,
						...(call.native === undefined ? {} : { native: call.native }),
					});
				}
			}

			// 未知工具在任何传输下都拒绝并记录；原生传输同样不回放它。
			for (const call of roundCalls) {
				if (!toolNames.has(call.name) && !disabledDefinitions.has(call.name)) {
					rejected.push({
						name: call.name,
						reason: `未知工具：${call.name}`,
					});
				}
			}

			const drivingCalls = roundCalls.filter((call) => {
				if (disabledDefinitions.has(call.name)) return true;
				const definition = definitions.get(call.name);
				return (
					definition !== undefined && definition.permission !== "side_effect"
				);
			});
			const respondableCalls = roundCalls.filter(
				(call) =>
					definitions.has(call.name) || disabledDefinitions.has(call.name),
			);
			const followUp = drivingCalls.length > 0;
			if (body.length > 0) lastBody = body;
			if (
				followUp &&
				options.maxToolCalls === undefined &&
				rounds >= maxReadRounds
			) {
				capped = true;
				options.onRunEvent?.({
					kind: "limit",
					payload: { reason: "max_read_rounds", maxReadRounds },
				});
				if (body.trim().length > 0) {
					finalText = body;
					blocks = transport === "text" ? parseBlocks(body) : parser.finish();
					break;
				}
				if (forcedNoTools) {
					if (lastBody.trim().length > 0) {
						finalText = lastBody;
						blocks = parseBlocks(lastBody);
						break;
					}
					throw new Error("模型在工具轮数用完后仍只请求读取工具，没有生成正文");
				}
				forcedNoTools = true;
				if (transport === "native" && respondableCalls.length > 0) {
					messages.push({
						role: "assistant",
						content: result.text,
						toolCalls: respondableCalls.map((call) => ({
							id: call.id,
							name: call.name,
							arguments: call.arguments as JsonObject,
							...(call.native === undefined ? {} : { native: call.native }),
						})),
						...(result.native === undefined ? {} : { native: result.native }),
					});
					for (const call of respondableCalls) {
						messages.push({
							role: "tool",
							toolCallId: call.id,
							toolName: call.name,
							content:
								"读取工具轮数已达上限，请直接基于已获取信息撰写本楼正文，不再调用工具。",
							isError: true,
						});
					}
				} else {
					if (result.text.trim().length > 0) {
						messages.push({ role: "assistant", content: result.text });
					}
					messages.push({
						role: "user",
						content:
							"读取工具轮数已达上限，请直接基于已获取信息输出本楼正文，不要再调用工具。",
					});
				}
				continue;
			}

			if (followUp) rounds += 1;
			let hitToolCallLimit = false;
			if (respondableCalls.length > 0) {
				if (transport === "native") {
					messages.push({
						role: "assistant",
						content: result.text,
						toolCalls: respondableCalls.map((call) => ({
							id: call.id,
							name: call.name,
							arguments: call.arguments as JsonObject,
							...(call.native === undefined ? {} : { native: call.native }),
						})),
						...(result.native === undefined ? {} : { native: result.native }),
					});
				} else {
					messages.push({ role: "assistant", content: result.text });
				}
			}
			for (const call of roundCalls) {
				const alreadyCommitted = options.draft?.committed === true;
				if (!alreadyCommitted) throwIfAborted(options.signal);
				const definition = definitions.get(call.name);
				const disabled = disabledDefinitions.get(call.name);
				if (definition !== undefined || disabled !== undefined) {
					options.onRunEvent?.({
						kind: "tool.call",
						payload: {
							round: roundNumber,
							name: call.name,
							permission:
								definition?.permission ?? disabled?.permission ?? null,
						},
					});
				}
				if (definition === undefined) {
					if (disabled !== undefined) {
						const error =
							disabled.disabledReason === undefined
								? `工具未启用：${call.name}`
								: `工具未启用：${call.name}（${disabled.disabledReason}）`;
						const trace: ToolCallTrace = {
							name: call.name,
							ok: false,
							error,
							permission: disabled.permission,
						};
						calls.push(trace);
						options.onToolCall?.(trace);
						options.onRunEvent?.({
							kind: "tool.result",
							payload: {
								round: roundNumber,
								name: call.name,
								permission: disabled.permission,
								ok: false,
								error,
								resultLength: 0,
							},
						});
						messages.push({
							role: "tool",
							toolCallId: call.id,
							toolName: call.name,
							content: `工具调用失败：${error}`,
							isError: true,
						});
						continue;
					}
					if (transport !== "text") continue;
					const structured = structuredNames.has(call.name);
					const resultContent = structured
						? "已记录，正文输出结束后由结算器校验。"
						: `工具调用失败：未知工具：${call.name}`;
					messages.push({
						role: "tool",
						toolCallId: call.id,
						toolName: call.name,
						content: resultContent,
						isError: !structured,
					});
					options.onRunEvent?.({
						kind: "tool.result",
						payload: {
							round: roundNumber,
							name: call.name,
							permission: null,
							ok: structured,
							error: structured ? null : `未知工具：${call.name}`,
							resultLength: resultContent.length,
						},
					});
					continue;
				}
				let content: string;
				let ok = true;
				let error: string | null = null;
				if (alreadyCommitted && definition.permission !== "control") {
					ok = false;
					error = "草稿已经提交，运行已经结束";
					content = `工具调用失败：${error}`;
				} else if (
					options.maxToolCalls !== undefined &&
					toolCallCount >= options.maxToolCalls
				) {
					hitToolCallLimit = true;
					error = `工具调用次数已达上限（${options.maxToolCalls}）`;
					ok = false;
					content = `工具调用失败：${error}`;
				} else if (call.error !== null || call.arguments === null) {
					ok = false;
					error = call.error ?? "参数缺失";
					content = `工具调用失败：${error}`;
				} else {
					toolCallCount += 1;
					if (definition.progressLabel !== lastProgressPhase) {
						lastProgressPhase = definition.progressLabel;
						options.onToolProgress?.({
							type: "progress",
							phase: definition.progressLabel,
							detail: definition.name,
						});
					}
					try {
						const outcome = await runTool(
							definition,
							call.arguments,
							options.toolContext,
							proposedStateUpdates,
							options.draft ?? null,
							options.notes ?? null,
						);
						content = outcome.content;
						ok = outcome.ok;
						error = outcome.error;
					} catch (caught) {
						ok = false;
						error = caught instanceof Error ? caught.message : String(caught);
						content = `工具调用失败：${error}`;
					}
				}
				const trace: ToolCallTrace = {
					name: call.name,
					ok,
					error,
					permission: definition.permission,
				};
				calls.push(trace);
				options.onToolCall?.(trace);
				options.onRunEvent?.({
					kind: "tool.result",
					payload: {
						round: roundNumber,
						name: call.name,
						permission: definition.permission,
						ok,
						error,
						resultLength: content.length,
					},
				});
				messages.push({
					role: "tool",
					toolCallId: call.id,
					toolName: call.name,
					content,
					isError: !ok,
				});
			}
			if (options.draft?.committed === true) {
				if ((options.guidance?.pendingCount ?? 0) > 0) {
					options.draft.reopenForGuidance();
					continue;
				}
				stopReason = "completed";
				finalText = options.draft.text;
				blocks = parseBlocks(finalText);
				break;
			}
			if (hitToolCallLimit) {
				stopReason = "max_tool_calls";
				options.onRunEvent?.({
					kind: "limit",
					payload: {
						reason: "max_tool_calls",
						maxToolCalls: options.maxToolCalls ?? null,
					},
				});
				finalText =
					body.length > 0
						? body
						: lastBody.length > 0
							? lastBody
							: (options.draft?.text ?? "");
				blocks = parseBlocks(finalText);
				break;
			}
			if (!followUp) {
				if (
					body.trim().length === 0 &&
					(options.guidance?.pendingCount ?? 0) > 0
				) {
					continue;
				}
				finalText = body;
				blocks = transport === "text" ? parseBlocks(body) : parser.finish();
				break;
			}
		}
	} catch (error) {
		if (options.signal?.aborted) {
			throw new TurnAbortedError(
				options.signal.reason,
				roundText,
				roundReasoning,
				firstTokenMs,
				toolCallCount,
			);
		}
		throw error;
	}

	if (last === null) {
		throw new Error("模型没有返回任何结果");
	}
	return {
		result: { ...last, text: finalText },
		toolCalls: allToolCalls,
		blocks,
		rounds,
		capped,
		calls,
		rejected,
		usage,
		attempts,
		modelRounds,
		cached,
		firstTokenMs,
		toolCallCount,
		stopReason,
		contextOmitted,
		proposedStateUpdates,
	};
}
