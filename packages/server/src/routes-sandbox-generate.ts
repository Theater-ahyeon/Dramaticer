// server 沙箱后台静默生成端点：校验高权限能力、I11 后台调用预算计数与用量入账（/generate）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type LlmMessage,
	type StoryStore,
	appendBackgroundBudgetEvents,
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	isJsonObject,
	readBackgroundBudgetSnapshot,
	readStoryHiddenFloorIds,
	recordSandboxRejection,
	resolveLlmUsageTokens,
} from "@dramaticer/core";
import type {
	SandboxBackgroundGenerateMessage,
	SandboxBackgroundGenerateRequest,
	SandboxBackgroundGenerateResult,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
} from "./routes-common.js";
import {
	boundedText,
	requireDeclaredRenderer,
	requireSandboxBridgeCapability,
} from "./routes-sandbox-policy.js";
import type { ApiRouteOptions } from "./routes.js";

const MAX_SANDBOX_GENERATE_TOKENS = 2_048;
const DEFAULT_SANDBOX_GENERATE_TOKENS = 512;
const MAX_SANDBOX_GENERATE_INPUT_CHARS = 16_000;
const MAX_SANDBOX_GENERATE_HISTORY_FLOORS = 10;
const inFlightSandboxGenerates = new Map<string, number>();

export async function handleSandboxGenerateRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireMethod(method, ["POST"]);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"renderer",
		"mode",
		"prompt",
		"systemPrompt",
		"orderedPrompts",
		"maxTokens",
	]);
	const renderer = boundedText(body.renderer, "renderer", 200);
	const declaredPolicy = requireDeclaredRenderer(options, storyId, renderer);
	requireSandboxBridgeCapability({
		store: options.store,
		storyId,
		renderer,
		capability: "backgroundGenerate",
		permissions: declaredPolicy.permissions,
		nodeId: options.store.getHead(storyId)?.id ?? null,
	});
	const parsedReq = parseBackgroundGenerateRequest(body, renderer);
	const budget = readBackgroundBudgetSnapshot(
		options.store,
		storyId,
		options.backgroundRegistry ?? undefined,
	);
	const inFlight = inFlightSandboxGenerates.get(storyId) ?? 0;
	if (budget.remainingRegular - inFlight <= 0) {
		const reason = `后台模型调用已达 I11 预算上限（已用 ${budget.regularUsed + inFlight} / 上限 ${budget.regularLimit}）`;
		const headId = options.store.getHead(storyId)?.id ?? null;
		appendBackgroundBudgetEvents(options.store, storyId, [
			{
				kind: "sandbox_generate",
				nodeId: headId,
				category: "regular",
				code: "budget_exhausted",
				reason,
				regularUsed: budget.regularUsed + inFlight,
				regularLimit: budget.regularLimit,
				at: new Date().toISOString(),
			},
		]);
		recordSandboxRejection(options.store, {
			storyId,
			nodeId: headId,
			renderer,
			kind: "bridge",
			target: "backgroundGenerate",
			reason,
		});
		throw new HttpError(429, "too_many_requests", reason);
	}
	const messages = buildSandboxGenerateMessages(
		options.store,
		storyId,
		parsedReq,
	);
	if (messages.length === 0) {
		throw fieldError("prompt", "静默生成至少需要非空 prompt 或 orderedPrompts");
	}
	if (options.runtime === null) {
		throw new HttpError(
			400,
			"bad_request",
			"还没有连接模型，请先前往「全局设置」配置模型与渠道",
			{ code: "NO_CHANNEL" },
		);
	}
	let client = await options.runtime.backgroundClient(storyId);
	if (client === null) {
		try {
			client = (await options.runtime.get(storyId)).chatClient;
		} catch (error) {
			if (error instanceof HttpError) throw error;
			throw new HttpError(
				400,
				"bad_request",
				"没有可用的后台模型，请先前往「全局设置」配置渠道",
				{ code: "NO_CHANNEL" },
			);
		}
	}
	const maxTokens = Math.max(
		16,
		Math.min(
			MAX_SANDBOX_GENERATE_TOKENS,
			Math.trunc(parsedReq.maxTokens ?? DEFAULT_SANDBOX_GENERATE_TOKENS),
		),
	);
	inFlightSandboxGenerates.set(storyId, inFlight + 1);
	let tokensUsed = 0;
	const startedAt = Date.now();
	try {
		const completion = await client.complete({
			messages,
			maxTokens,
		});
		const resolvedUsage = resolveLlmUsageTokens(completion.usage, {
			promptTokens: estimateLlmMessagesTokens(messages),
			completionTokens: estimateLlmOutputTokens(
				completion.text,
				completion.reasoning,
			),
		});
		tokensUsed = resolvedUsage.totalTokens;
		recordSandboxGenerateBudgetUsage(options.store, storyId, tokensUsed);
		const sandboxCalls =
			completion.cached === true ? 0 : Math.max(1, completion.attempts ?? 1);
		options.store.recordLlmUsage({
			role: "settler",
			source: "sandbox_generate",
			mode: null,
			model: completion.model || "unknown",
			channel: completion.channel,
			calls: sandboxCalls,
			promptTokens: resolvedUsage.promptTokens,
			completionTokens: resolvedUsage.completionTokens,
			totalTokens: resolvedUsage.totalTokens,
			cachedTokens: resolvedUsage.cachedTokens,
			firstTokenMs: null,
			durationMs: Math.max(0, Date.now() - startedAt),
			estimated: resolvedUsage.estimated,
		});
		const afterBudget = readBackgroundBudgetSnapshot(
			options.store,
			storyId,
			options.backgroundRegistry ?? undefined,
		);
		const result: SandboxBackgroundGenerateResult = {
			storyId,
			text: completion.text,
			model: completion.model,
			budgetRemaining: afterBudget.remainingRegular,
		};
		sendJson(res, 200, result);
	} catch (error) {
		if (tokensUsed === 0) {
			recordSandboxGenerateBudgetUsage(options.store, storyId, 0);
		}
		if (error instanceof HttpError) throw error;
		throw new HttpError(
			502,
			"upstream_error",
			error instanceof Error ? error.message : String(error),
		);
	} finally {
		const current = inFlightSandboxGenerates.get(storyId) ?? 1;
		if (current <= 1) inFlightSandboxGenerates.delete(storyId);
		else inFlightSandboxGenerates.set(storyId, current - 1);
	}
}

function parseBackgroundGenerateRequest(
	body: Record<string, unknown>,
	renderer: string,
): SandboxBackgroundGenerateRequest {
	const mode =
		body.mode === undefined
			? "generate"
			: body.mode === "generate" || body.mode === "raw" || body.mode === "quiet"
				? body.mode
				: (() => {
						throw fieldError("mode", "mode 只能是 generate、raw 或 quiet");
					})();
	if (body.prompt !== undefined && typeof body.prompt !== "string") {
		throw fieldError("prompt", "prompt 必须是字符串");
	}
	if (
		body.systemPrompt !== undefined &&
		typeof body.systemPrompt !== "string"
	) {
		throw fieldError("systemPrompt", "systemPrompt 必须是字符串");
	}
	if (
		body.maxTokens !== undefined &&
		(typeof body.maxTokens !== "number" ||
			!Number.isFinite(body.maxTokens) ||
			body.maxTokens <= 0)
	) {
		throw fieldError("maxTokens", "maxTokens 必须是正数");
	}
	let orderedPrompts: SandboxBackgroundGenerateMessage[] | undefined;
	if (body.orderedPrompts !== undefined) {
		if (!Array.isArray(body.orderedPrompts)) {
			throw fieldError("orderedPrompts", "orderedPrompts 必须是数组");
		}
		orderedPrompts = body.orderedPrompts.map((item, idx) => {
			if (!isJsonObject(item)) {
				throw fieldError(`orderedPrompts[${idx}]`, "消息项必须是对象");
			}
			const role = item.role;
			if (role !== "system" && role !== "user" && role !== "assistant") {
				throw fieldError(
					`orderedPrompts[${idx}].role`,
					"role 只能是 system、user 或 assistant",
				);
			}
			if (typeof item.content !== "string") {
				throw fieldError(
					`orderedPrompts[${idx}].content`,
					"content 必须是字符串",
				);
			}
			return { role, content: item.content };
		});
	}
	return {
		renderer,
		mode,
		...(body.prompt === undefined ? {} : { prompt: body.prompt }),
		...(body.systemPrompt === undefined
			? {}
			: { systemPrompt: body.systemPrompt }),
		...(orderedPrompts === undefined ? {} : { orderedPrompts }),
		...(body.maxTokens === undefined ? {} : { maxTokens: body.maxTokens }),
	};
}

function buildSandboxGenerateMessages(
	store: StoryStore,
	storyId: string,
	request: SandboxBackgroundGenerateRequest,
): LlmMessage[] {
	const out: LlmMessage[] = [];
	let remaining = MAX_SANDBOX_GENERATE_INPUT_CHARS;
	const pushBounded = (role: "system" | "user" | "assistant", raw: string) => {
		const trimmed = raw.trim();
		if (trimmed.length === 0 || remaining <= 0) return;
		const content = trimmed.slice(0, remaining);
		remaining -= content.length;
		out.push({ role, content });
	};
	if (
		request.orderedPrompts !== undefined &&
		request.orderedPrompts.length > 0
	) {
		for (const msg of request.orderedPrompts) {
			pushBounded(msg.role, msg.content);
		}
		return out;
	}
	if (request.systemPrompt !== undefined) {
		pushBounded("system", request.systemPrompt);
	}
	if (request.mode !== "raw") {
		const hidden = new Set(readStoryHiddenFloorIds(store, storyId));
		const visible = store
			.getPathToHead(storyId)
			.filter((node) => !hidden.has(node.id))
			.slice(-MAX_SANDBOX_GENERATE_HISTORY_FLOORS);
		for (const node of visible) {
			pushBounded(node.role, node.raw);
		}
	}
	if (request.prompt !== undefined) {
		pushBounded("user", request.prompt);
	}
	return out;
}

function recordSandboxGenerateBudgetUsage(
	store: StoryStore,
	storyId: string,
	tokens: number,
): void {
	const [job] = store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: ["sandbox_generate"],
	});
	if (job === undefined) return;
	if (job.status === "pending") {
		store.startBackgroundJob(job.id);
	}
	store.addBackgroundJobUsage(job.id, { calls: 1, tokens });
	if (store.getBackgroundJob(job.id)?.status === "running") {
		store.finishBackgroundJob(job.id);
	}
}
