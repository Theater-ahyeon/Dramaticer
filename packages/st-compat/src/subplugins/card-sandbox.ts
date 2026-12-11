import {
	type CompiledTurnIR,
	DEFAULT_SANDBOX_PROMPT_INJECTION_BUDGET_TOKENS,
	type LlmMessage,
	type SandboxPromptInjection,
	type StoryExtensionPluginFactory,
	type StoryStore,
	type TransportRewriterResult,
	clearEphemeralStorySandboxPromptInjections,
	createTokenEstimator,
	serializeCompiledTurnIR,
} from "@dramaticer/core";
import type { StRegexScript } from "../preset.js";
import {
	ST_REGEX_PLACEMENT,
	applyStRegexScripts,
} from "../st-content/regex.js";
import {
	type SandboxPromptPlan,
	type SandboxPromptPlanItem,
	readLazySandboxPromptPlan,
} from "../st-renderer/config.js";
import { readArchivedCardRegexScripts } from "./importer.js";
import { registerStCardEjsSlotIfLeader } from "./st-ejs-plugin.js";
import { createStStoryMacroRuntime } from "./story-macros.js";

export const ST_CARD_SANDBOX_PLUGIN_ID = "compat.st-card-sandbox";

export function applyCardPromptRegexesToIR(
	baseIR: CompiledTurnIR,
	scripts: readonly StRegexScript[],
	options: {
		readonly characterName?: string | null;
		readonly substitute?: Parameters<
			typeof applyStRegexScripts
		>[2]["substitute"];
	},
): TransportRewriterResult {
	const promptScripts = scripts.filter(
		(script) => script.promptOnly && !script.disabled && !script.markdownOnly,
	);
	const baseMessages = serializeCompiledTurnIR(baseIR);
	if (promptScripts.length === 0) {
		return {
			messages: baseMessages,
			degraded: baseIR.cache.degraded,
			degradationReason:
				baseIR.cache.degradationReason ?? "无角色卡 promptOnly 正则",
			breakFloor: baseIR.cache.breakFloor,
		};
	}
	let changed = false;
	const messages = baseMessages.map((message, index) => {
		if (message.role === "tool") return message;
		const placement =
			message.role === "assistant"
				? ST_REGEX_PLACEMENT.aiOutput
				: ST_REGEX_PLACEMENT.userInput;
		const content = applyStRegexScripts(message.content, placement, {
			scripts: promptScripts,
			isPrompt: true,
			depth: baseMessages.length - 1 - index,
			characterName: options.characterName ?? undefined,
			substitute: options.substitute,
		});
		if (content === message.content) return message;
		changed = true;
		return { role: message.role, content };
	});
	return {
		messages: changed ? Object.freeze(messages) : baseMessages,
		degraded: changed || baseIR.cache.degraded,
		degradationReason: changed
			? "compat.st-card-sandbox: 应用角色卡 promptOnly 正则"
			: (baseIR.cache.degradationReason ??
				"角色卡 promptOnly 正则未改变上下文"),
		breakFloor: changed ? 1 : baseIR.cache.breakFloor,
	};
}

/**
 * 将故事级沙箱临时注入池条目按位置与深度安全编入 CompiledTurnIR：
 * - 受有界 token 预算限制（默认 2000 tokens），超出预算的条目按顺序丢弃并在原因中标注；
 * - 由 `compileTurnContext` 包裹 `rewriterBudgetMs` 时间预算（I17），超时或异常自动跳过回退并写入 Trace。
 */
export function applySandboxPromptInjectionsToIR(
	baseIR: CompiledTurnIR,
	injections: readonly SandboxPromptInjection[] | SandboxPromptPlan,
	budgetTokens: number = DEFAULT_SANDBOX_PROMPT_INJECTION_BUDGET_TOKENS,
): TransportRewriterResult {
	const baseMessages = [...serializeCompiledTurnIR(baseIR)];
	let planItems: readonly SandboxPromptPlanItem[];
	if (Array.isArray(injections)) {
		const estimator = createTokenEstimator();
		planItems = injections
			.filter(
				(item) => item.position !== "none" && item.content.trim().length > 0,
			)
			.map((item, idx) => ({ item, idx }))
			.sort((a, b) => a.item.order - b.item.order || a.idx - b.idx)
			.map(({ item }) => ({
				injection: item,
				tokens: estimator(item.content),
			}));
	} else {
		planItems = (injections as SandboxPromptPlan).items;
	}

	if (planItems.length === 0) {
		return {
			messages: Object.freeze(baseMessages),
			degraded: baseIR.cache.degraded,
			degradationReason:
				baseIR.cache.degradationReason ??
				"compat.st-card-sandbox: 无待注入提示词",
			breakFloor: baseIR.cache.breakFloor,
		};
	}

	const budget = Math.max(0, Math.trunc(budgetTokens));
	const kept: SandboxPromptInjection[] = [];
	let usedTokens = 0;
	let dropped = 0;
	for (const { injection, tokens } of planItems) {
		if (usedTokens + tokens > budget) {
			dropped += 1;
			continue;
		}
		usedTokens += tokens;
		kept.push(injection);
	}

	if (kept.length === 0) {
		return {
			messages: Object.freeze(baseMessages),
			degraded: true,
			degradationReason: `compat.st-card-sandbox: 临时注入超出预算上限（${budget} tokens），跳过 ${dropped} 条`,
			breakFloor: baseIR.cache.breakFloor,
		};
	}

	const historyStart = baseIR.coldPrefix.length + baseIR.chapterArchives.length;
	const historyCount = baseIR.historyBlocks.length;
	let breakFloor: number | null = baseIR.cache.breakFloor;
	const recordBreak = (floor: number): void => {
		breakFloor = breakFloor === null ? floor : Math.min(breakFloor, floor);
	};

	const beforeMsgs: LlmMessage[] = [];
	const afterMsgs: LlmMessage[] = [];
	const inChatByDepth = new Map<number, LlmMessage[]>();

	for (const item of kept) {
		const msg: LlmMessage = { role: item.role, content: item.content };
		if (item.position === "before_prompt") {
			beforeMsgs.push(msg);
			recordBreak(1);
		} else if (item.position === "after_prompt") {
			afterMsgs.push(msg);
			recordBreak(historyCount > 0 ? historyCount : 1);
		} else {
			const depth = Math.max(0, item.depth);
			const list = inChatByDepth.get(depth);
			if (list === undefined) {
				inChatByDepth.set(depth, [msg]);
			} else {
				list.push(msg);
			}
			recordBreak(historyCount > 0 ? Math.max(1, historyCount - depth + 1) : 1);
		}
	}

	// 先对历史区执行 @depth 倒数深度插入（深度从大到小插入以保持下标稳定）
	const historySlice = baseMessages.slice(
		historyStart,
		historyStart + historyCount,
	);
	if (inChatByDepth.size > 0) {
		const depths = [...inChatByDepth.keys()].sort((a, b) => b - a);
		for (const depth of depths) {
			const group = inChatByDepth.get(depth);
			if (group === undefined || group.length === 0) continue;
			const insertAt = Math.max(0, historySlice.length - depth);
			historySlice.splice(insertAt, 0, ...group);
		}
	}

	const nextMessages: LlmMessage[] = [
		...beforeMsgs,
		...baseMessages.slice(0, historyStart),
		...historySlice,
		...baseMessages.slice(historyStart + historyCount),
	];

	if (afterMsgs.length > 0) {
		const lastMsg = nextMessages[nextMessages.length - 1];
		if (lastMsg !== undefined && lastMsg.role === "user") {
			nextMessages.splice(nextMessages.length - 1, 0, ...afterMsgs);
		} else {
			nextMessages.push(...afterMsgs);
		}
	}

	const droppedText = dropped > 0 ? `，超预算跳过 ${dropped} 条` : "";
	return {
		messages: Object.freeze(nextMessages),
		degraded: true,
		degradationReason: `compat.st-card-sandbox: 注入 ${kept.length} 条临时提示词（${usedTokens} tokens${droppedText}）`,
		breakFloor,
	};
}

/**
 * Cordis 故事级 `compat.st-card-sandbox` 子插件（additive，可与全套原生大脑自由混搭）。
 * - 楼层渲染器 `st-card-ui` 与故事级常驻宿主 `StorySandboxHost` 均受该插件开关门控；
 * - 存在沙箱临时提示词注入时，经 `registerTransportRewriter(order=300)` 以有界预算参与本轮提示词组装并受 I17 预算保护；
 * - 回合落盘后通过 `registerAfterTurnHook` 自动清理一次性（`ephemeral`）注入；
 * - 停用时保持 `retain` 策略保留 `sandbox_storage` 与渲染配置不丢失。
 */
export function createStCardSandboxPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_CARD_SANDBOX_PLUGIN_ID,
		apply(ctx) {
			const { store, storyId } = ctx;
			registerStCardEjsSlotIfLeader(ctx, ST_CARD_SANDBOX_PLUGIN_ID);
			ctx.registerTransportRewriter({
				pluginId: ST_CARD_SANDBOX_PLUGIN_ID,
				order: 90,
				rewriter(baseIR) {
					const scripts = readArchivedCardRegexScripts(store, storyId).filter(
						(script) => script.promptOnly,
					);
					if (scripts.length === 0) {
						return {
							messages: serializeCompiledTurnIR(baseIR),
							degraded: baseIR.cache.degraded,
							degradationReason:
								baseIR.cache.degradationReason ?? "无角色卡 promptOnly 正则",
							breakFloor: baseIR.cache.breakFloor,
						};
					}
					const headNodeId = store.getHead(storyId)?.id ?? null;
					const runtime = createStStoryMacroRuntime(
						store,
						storyId,
						headNodeId,
						{
							characterPrompt: ctx.characterPrompt,
							persona: ctx.persona,
						},
					);
					const result = applyCardPromptRegexesToIR(baseIR, scripts, {
						characterName: store.getStorySettings(storyId).cardName,
						substitute: runtime.engine.substitute,
					});
					if (runtime.engine.getFuelStats().totalExpansions > 0) {
						runtime.persist();
					}
					return result;
				},
			});
			ctx.registerTransportRewriter({
				pluginId: ST_CARD_SANDBOX_PLUGIN_ID,
				order: 300,
				rewriter(baseIR) {
					return applySandboxPromptInjectionsToIR(
						baseIR,
						readLazySandboxPromptPlan(store, storyId),
					);
				},
			});
			ctx.registerAfterTurnHook({
				pluginId: ST_CARD_SANDBOX_PLUGIN_ID,
				onAfterTurn(input) {
					clearEphemeralStorySandboxPromptInjections(store, input.storyId);
				},
			});
			ctx.onDispose(() => {
				// 故事卸载或插件热切换时无需破坏已持久化的 sandbox_storage（M5 retain 契约）。
			});
		},
	};
}
