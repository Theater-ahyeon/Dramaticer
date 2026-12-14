import { randomUUID } from "node:crypto";
import type { StoryStore } from "@dramaticer/core";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
	CreateMessageRequestSchema,
	type CreateMessageResult,
	ErrorCode,
	McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { listMcpSamplingTraces, recordMcpSamplingTrace } from "./registry.js";
import { recordMcpInvocationTrace } from "./trace.js";
import {
	McpSamplingBudgetExceededError,
	McpSamplingDeniedError,
	type McpSamplingMessageInput,
	type McpSamplingPolicyConfig,
	type McpSamplingRequestPayload,
	type McpSamplingResponder,
	type McpSamplingTraceEntry,
	type McpSamplingTraceStatus,
} from "./types.js";

function estimateTextTokens(text: string): number {
	const trimmed = text.trim();
	if (trimmed.length === 0) return 0;
	return Math.max(1, Math.ceil(trimmed.length / 3));
}

function extractMessageText(content: unknown): string {
	if (Array.isArray(content)) {
		return content.map(extractMessageText).filter(Boolean).join("\n");
	}
	if (typeof content !== "object" || content === null) return "";
	const obj = content as Record<string, unknown>;
	if (obj.type === "text" && typeof obj.text === "string") return obj.text;
	if (typeof obj.data === "string") return `[${String(obj.type ?? "blob")}]`;
	return "";
}

export interface McpSamplingWallOptions {
	readonly store: StoryStore;
	readonly serverId: string;
	readonly config: McpSamplingPolicyConfig;
	readonly responder?: McpSamplingResponder;
	readonly onTrace?: (trace: McpSamplingTraceEntry) => void;
}

/**
 * MCP Sampling Token 预算墙与 Trace 记录器：
 * - Sampling 默认关闭（`enabled: false`），收到请求直接拒绝并落 Trace；
 * - 显式开启后严守单次 maxTokens 上限、累计总 Token 预算墙与请求次数上限。
 */
export class McpSamplingBudgetWall {
	readonly #store: StoryStore;
	readonly #serverId: string;
	readonly #config: McpSamplingPolicyConfig;
	readonly #responder: McpSamplingResponder | null;
	readonly #onTrace: ((trace: McpSamplingTraceEntry) => void) | undefined;
	#usedTokens = 0;
	#requestCount = 0;

	constructor(options: McpSamplingWallOptions) {
		this.#store = options.store;
		this.#serverId = options.serverId;
		this.#config = options.config;
		this.#responder = options.responder ?? null;
		this.#onTrace = options.onTrace;
		const previous = listMcpSamplingTraces(this.#store, options.serverId, 1).at(
			-1,
		);
		this.#usedTokens = previous?.cumulativeTokens ?? 0;
		this.#requestCount = previous?.requestCount ?? 0;
	}

	get usedTokens(): number {
		return this.#usedTokens;
	}

	get requestCount(): number {
		return this.#requestCount;
	}

	#record(input: {
		readonly status: McpSamplingTraceStatus;
		readonly requestedMaxTokens: number;
		readonly estimatedPromptTokens: number;
		readonly completionTokens: number;
		readonly totalTokens: number;
		readonly durationMs: number;
		readonly model?: string;
		readonly reason?: string;
	}): McpSamplingTraceEntry {
		const entry: McpSamplingTraceEntry = {
			id: `smp_${randomUUID()}`,
			serverId: this.#serverId,
			timestamp: new Date().toISOString(),
			status: input.status,
			requestedMaxTokens: input.requestedMaxTokens,
			estimatedPromptTokens: input.estimatedPromptTokens,
			completionTokens: input.completionTokens,
			totalTokens: input.totalTokens,
			cumulativeTokens: this.#usedTokens,
			budgetLimitTokens: this.#config.maxTotalTokens,
			requestCount: this.#requestCount,
			maxRequests: this.#config.maxRequests,
			durationMs: input.durationMs,
			...(input.model === undefined ? {} : { model: input.model }),
			...(input.reason === undefined ? {} : { reason: input.reason }),
		};
		recordMcpSamplingTrace(this.#store, entry);
		recordMcpInvocationTrace(this.#store, {
			serverId: this.#serverId,
			primitive: "sampling",
			operation: "createMessage",
			status:
				input.status === "denied"
					? "denied"
					: input.status === "ok"
						? "ok"
						: "error",
			durationMs: input.durationMs,
			...(input.reason === undefined ? {} : { error: input.reason }),
		});
		this.#onTrace?.(entry);
		return entry;
	}

	async handleRequest(params: {
		readonly messages: readonly {
			readonly role: "user" | "assistant";
			readonly content: unknown;
		}[];
		readonly systemPrompt?: string;
		readonly maxTokens: number;
		readonly temperature?: number;
		readonly stopSequences?: readonly string[];
	}): Promise<CreateMessageResult> {
		const startedAt = Date.now();
		const normalizedMessages: McpSamplingMessageInput[] = params.messages.map(
			(msg) => ({
				role: msg.role,
				text: extractMessageText(msg.content),
			}),
		);
		const estimatedPromptTokens =
			estimateTextTokens(params.systemPrompt ?? "") +
			normalizedMessages.reduce(
				(sum, msg) => sum + estimateTextTokens(msg.text),
				0,
			);
		const requestedMaxTokens = Number.isFinite(params.maxTokens)
			? Math.floor(params.maxTokens)
			: 0;

		if (!this.#config.enabled) {
			const trace = this.#record({
				status: "denied",
				requestedMaxTokens,
				estimatedPromptTokens,
				completionTokens: 0,
				totalTokens: 0,
				durationMs: Math.max(0, Date.now() - startedAt),
				reason: `MCP Sampling 默认关闭，服务器「${this.#serverId}」未获 Sampling 授权`,
			});
			throw new McpSamplingDeniedError(trace);
		}

		if (
			requestedMaxTokens <= 0 ||
			requestedMaxTokens > this.#config.maxTokensPerRequest
		) {
			const trace = this.#record({
				status: "budget_exceeded",
				requestedMaxTokens,
				estimatedPromptTokens,
				completionTokens: 0,
				totalTokens: 0,
				durationMs: Math.max(0, Date.now() - startedAt),
				reason: `单次 Sampling maxTokens=${requestedMaxTokens} 超出上限 ${this.#config.maxTokensPerRequest}`,
			});
			throw new McpSamplingBudgetExceededError(trace);
		}

		if (this.#requestCount + 1 > this.#config.maxRequests) {
			const trace = this.#record({
				status: "budget_exceeded",
				requestedMaxTokens,
				estimatedPromptTokens,
				completionTokens: 0,
				totalTokens: 0,
				durationMs: Math.max(0, Date.now() - startedAt),
				reason: `Sampling 调用次数已达上限（${this.#requestCount}/${this.#config.maxRequests}）`,
			});
			throw new McpSamplingBudgetExceededError(trace);
		}

		const worstCaseTotal =
			this.#usedTokens + estimatedPromptTokens + requestedMaxTokens;
		if (worstCaseTotal > this.#config.maxTotalTokens) {
			const trace = this.#record({
				status: "budget_exceeded",
				requestedMaxTokens,
				estimatedPromptTokens,
				completionTokens: 0,
				totalTokens: 0,
				durationMs: Math.max(0, Date.now() - startedAt),
				reason: `Sampling 预估总用量 ${worstCaseTotal} 超出 Token 预算墙 ${this.#config.maxTotalTokens}`,
			});
			throw new McpSamplingBudgetExceededError(trace);
		}

		if (this.#responder === null) {
			const trace = this.#record({
				status: "error",
				requestedMaxTokens,
				estimatedPromptTokens,
				completionTokens: 0,
				totalTokens: 0,
				durationMs: Math.max(0, Date.now() - startedAt),
				reason: "未注入 Sampling 模型响应器，无法完成采样调用",
			});
			throw new McpError(ErrorCode.InternalError, trace.reason ?? "采样不可用");
		}

		const payload: McpSamplingRequestPayload = {
			serverId: this.#serverId,
			messages: normalizedMessages,
			...(params.systemPrompt === undefined
				? {}
				: { systemPrompt: params.systemPrompt }),
			maxTokens: requestedMaxTokens,
			...(params.temperature === undefined
				? {}
				: { temperature: params.temperature }),
			...(params.stopSequences === undefined
				? {}
				: { stopSequences: params.stopSequences }),
		};

		try {
			const result = await this.#responder(payload);
			const promptTokens = result.promptTokens ?? estimatedPromptTokens;
			const completionTokens =
				result.completionTokens ?? estimateTextTokens(result.text);
			const totalTokens = promptTokens + completionTokens;
			this.#usedTokens += totalTokens;
			this.#requestCount += 1;
			this.#record({
				status: "ok",
				requestedMaxTokens,
				estimatedPromptTokens: promptTokens,
				completionTokens,
				totalTokens,
				durationMs: Math.max(0, Date.now() - startedAt),
				model: result.model,
			});
			return {
				role: "assistant",
				content: { type: "text", text: result.text },
				model: result.model,
				stopReason: result.stopReason ?? "endTurn",
			};
		} catch (error) {
			if (
				error instanceof McpSamplingDeniedError ||
				error instanceof McpSamplingBudgetExceededError
			) {
				throw error;
			}
			const msg = error instanceof Error ? error.message : String(error);
			this.#record({
				status: "error",
				requestedMaxTokens,
				estimatedPromptTokens,
				completionTokens: 0,
				totalTokens: 0,
				durationMs: Math.max(0, Date.now() - startedAt),
				reason: msg,
			});
			throw error;
		}
	}
}

/** 将 Sampling 预算墙处理器绑定到官方 SDK `Client`。 */
export function attachSamplingHandler(
	client: Client,
	wall: McpSamplingBudgetWall,
): void {
	client.setRequestHandler(CreateMessageRequestSchema, async (request) => {
		try {
			return await wall.handleRequest({
				messages: request.params.messages,
				...(request.params.systemPrompt === undefined
					? {}
					: { systemPrompt: request.params.systemPrompt }),
				maxTokens: request.params.maxTokens,
				...(request.params.temperature === undefined
					? {}
					: { temperature: request.params.temperature }),
				...(request.params.stopSequences === undefined
					? {}
					: { stopSequences: request.params.stopSequences }),
			});
		} catch (error) {
			if (
				error instanceof McpSamplingDeniedError ||
				error instanceof McpSamplingBudgetExceededError
			) {
				throw new McpError(ErrorCode.InvalidRequest, error.message, {
					code: error.code,
					trace: error.trace,
				});
			}
			throw error;
		}
	});
}
