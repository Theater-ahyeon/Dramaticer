import {
	type LlmChannelsConfig,
	type LlmModelRole,
	resolveModelForRole,
} from "./channels.js";
import { createEventStream } from "./event-stream.js";
import {
	LlmAllChannelsFailedError,
	type LlmCallOptions,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
} from "./types.js";

// 后台保底（refactor/03，DESIGN §10.2）：路由器只在同一个模型的渠道之间切换
// （ADR-0042），跨模型的保底由调用方显式包一层。这里只给后台岗位用：主模型的
// 所有渠道都失败后改用 `fallback` 指向的模型，正文写作不隐式换模型。

export interface FallbackClientOptions {
	readonly primary: LlmStreamingClient;
	readonly fallback: LlmStreamingClient;
	/** 切到保底时回调一次，服务端用它写日志；参数是主模型的失败。 */
	readonly onFallback?: (error: LlmAllChannelsFailedError) => void;
}

/** 只有「所有渠道都失败」才切保底；参数错误、取消等照常抛出。 */
function shouldFallBack(
	error: unknown,
	signal: AbortSignal | undefined,
): error is LlmAllChannelsFailedError {
	return error instanceof LlmAllChannelsFailedError && signal?.aborted !== true;
}

/** 保底模型用自己的默认别名；请求里点名的主模型别名要去掉。 */
function forFallback(request: LlmRequest): LlmRequest {
	const { model: _primaryModel, ...rest } = request;
	return rest;
}

function remainingCallOptions(
	callOptions: LlmCallOptions | undefined,
	usedAttempts: number,
): LlmCallOptions | undefined {
	if (callOptions === undefined) return undefined;
	const maxAttempts =
		callOptions.maxAttempts !== undefined &&
		Number.isInteger(callOptions.maxAttempts) &&
		callOptions.maxAttempts > 0
			? Math.max(1, callOptions.maxAttempts - usedAttempts)
			: callOptions.maxAttempts;
	const maxRounds =
		callOptions.continuation?.maxRounds !== undefined &&
		maxAttempts !== undefined
			? Math.min(
					callOptions.continuation.maxRounds,
					Math.max(0, maxAttempts - 1),
				)
			: callOptions.continuation?.maxRounds;
	return {
		...callOptions,
		...(maxAttempts === undefined ? {} : { maxAttempts }),
		...(callOptions.continuation === undefined
			? {}
			: {
					continuation: {
						...callOptions.continuation,
						...(maxRounds === undefined ? {} : { maxRounds }),
					},
				}),
	};
}

export function createFallbackClient(
	options: FallbackClientOptions,
): LlmStreamingClient {
	const { primary, fallback, onFallback } = options;
	return {
		async complete(
			request: LlmRequest,
			callOptions?: LlmCallOptions,
		): Promise<LlmResult> {
			try {
				return await primary.complete(request, callOptions);
			} catch (error) {
				if (!shouldFallBack(error, request.signal)) throw error;
				const primaryAttempts = Math.max(1, error.totalAttempts);
				if (
					callOptions?.maxAttempts !== undefined &&
					Number.isInteger(callOptions.maxAttempts) &&
					callOptions.maxAttempts > 0 &&
					callOptions.maxAttempts <= primaryAttempts
				) {
					throw error;
				}
				onFallback?.(error);
				try {
					const result = await fallback.complete(
						forFallback(request),
						remainingCallOptions(callOptions, primaryAttempts),
					);
					return result.cached === true
						? { ...result, cached: false, attempts: primaryAttempts }
						: {
								...result,
								attempts:
									primaryAttempts +
									(typeof result.attempts === "number" ? result.attempts : 1),
							};
				} catch (fallbackError) {
					if (fallbackError instanceof LlmAllChannelsFailedError) {
						throw new LlmAllChannelsFailedError(
							fallbackError.model,
							fallbackError.failures,
							primaryAttempts + fallbackError.totalAttempts,
						);
					}
					throw fallbackError;
				}
			}
		},
		stream(request: LlmRequest, callOptions?: LlmCallOptions): LlmStream {
			return createEventStream<LlmStreamEvent, LlmResult>(async (emit) => {
				let emitted = false;
				try {
					const stream = primary.stream(request, callOptions);
					for await (const event of stream) {
						emitted = true;
						emit(event);
					}
					return await stream.result();
				} catch (error) {
					// 已经推送过内容就不能换模型重来，否则下游会收到两段拼起来的文本。
					if (emitted || !shouldFallBack(error, request.signal)) throw error;
					const primaryAttempts = Math.max(1, error.totalAttempts);
					if (
						callOptions?.maxAttempts !== undefined &&
						Number.isInteger(callOptions.maxAttempts) &&
						callOptions.maxAttempts > 0 &&
						callOptions.maxAttempts <= primaryAttempts
					) {
						throw error;
					}
					onFallback?.(error);
					try {
						const stream = fallback.stream(
							forFallback(request),
							remainingCallOptions(callOptions, primaryAttempts),
						);
						for await (const event of stream) emit(event);
						const result = await stream.result();
						return result.cached === true
							? { ...result, cached: false, attempts: primaryAttempts }
							: {
									...result,
									attempts:
										primaryAttempts +
										(typeof result.attempts === "number" ? result.attempts : 1),
								};
					} catch (fallbackError) {
						if (fallbackError instanceof LlmAllChannelsFailedError) {
							throw new LlmAllChannelsFailedError(
								fallbackError.model,
								fallbackError.failures,
								primaryAttempts + fallbackError.totalAttempts,
							);
						}
						throw fallbackError;
					}
				}
			});
		},
	};
}

/** 后台岗位：结算与规划；没有单独配置时回落到 background 模型。 */
export const BACKGROUND_ROLES = [
	"settler",
	"planner",
] as const satisfies readonly LlmModelRole[];

const ROLE_DISPLAY_NAMES: Readonly<Record<LlmModelRole, string>> = {
	writer: "正文",
	settler: "记忆整理",
	planner: "规划",
	judge: "评测",
};

/**
 * 渠道配置里值得提醒的地方，启动日志与设置页的模型分页都显示。只看配置，
 * 不发请求，不碰密钥。
 */
export function readChannelWarnings(config: LlmChannelsConfig): string[] {
	const warnings: string[] = [];
	for (const model of config.models.values()) {
		const fallbackAlias = model.fallback ?? null;
		if (fallbackAlias === null) continue;
		const fallback = config.models.get(fallbackAlias);
		if (fallback === undefined) continue;
		const shared = model.channels.filter((id) =>
			fallback.channels.includes(id),
		);
		if (shared.length > 0) {
			warnings.push(
				`模型 ${model.id} 的保底模型 ${fallback.id} 与其共用渠道 ${shared.join("、")}：该渠道额度耗尽或停用时两者会同时中断，建议将保底配置到其他供应商`,
			);
		}
		if (!fallback.enabled) {
			warnings.push(`模型 ${model.id} 的保底模型 ${fallback.id} 已被停用`);
		}
	}
	const reported = new Map<string, string[]>();
	for (const role of BACKGROUND_ROLES) {
		let alias: string;
		try {
			alias = resolveModelForRole(config, role);
		} catch {
			continue;
		}
		const roles = reported.get(alias) ?? [];
		roles.push(ROLE_DISPLAY_NAMES[role]);
		reported.set(alias, roles);
	}
	for (const [alias, roleNames] of reported) {
		const model = config.models.get(alias);
		if (model === undefined || (model.fallback ?? null) !== null) continue;
		const rolePrefix = roleNames.join(" / ");
		const conventional = `${alias}-fallback`;
		warnings.push(
			config.models.has(conventional)
				? `${rolePrefix}岗位模型 ${model.id} 未绑定保底模型：已存在备用配置 ${conventional}，但尚未设为保底`
				: `${rolePrefix}岗位模型 ${model.id} 没有配置保底模型：主渠道失败时后台任务会中断`,
		);
	}
	return warnings;
}
