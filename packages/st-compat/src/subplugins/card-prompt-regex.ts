import {
	type CompiledTurnIR,
	type LlmMessage,
	type TransportRewriterResult,
	serializeCompiledTurnIR,
} from "@dramaticer/core";
import type { StRegexScript } from "../preset.js";
import {
	ST_REGEX_PLACEMENT,
	applyStRegexScripts,
	resolveStPromptRegexPlacement,
} from "../st-content/regex.js";

interface CardPromptRegexOptions {
	readonly characterName?: string | null;
	readonly substitute?: Parameters<typeof applyStRegexScripts>[2]["substitute"];
}

/** 主回合与角色卡导入共用同一套提示词正则语义。 */
export function applyCardPromptRegexesToMessages(
	baseMessages: readonly LlmMessage[],
	scripts: readonly StRegexScript[],
	options: CardPromptRegexOptions,
): readonly LlmMessage[] {
	const promptScripts = scripts.filter(
		(script) => !script.disabled && !script.markdownOnly,
	);
	if (promptScripts.length === 0) return baseMessages;
	let changed = false;
	const messages = baseMessages.map((message, index) => {
		const placement =
			resolveStPromptRegexPlacement(message.role) ??
			(message.role === "system" ? ST_REGEX_PLACEMENT.userInput : null);
		const regexOptions = {
			scripts: promptScripts,
			isPrompt: true,
			characterName: options.characterName ?? undefined,
			substitute: options.substitute,
		};
		let content = message.content;
		if (placement !== null) {
			content = applyStRegexScripts(content, placement, {
				...regexOptions,
				depth: baseMessages.length - 1 - index,
			});
		}
		if (content === message.content) return message;
		changed = true;
		return { ...message, content };
	});
	return changed ? Object.freeze(messages) : baseMessages;
}

export function applyCardPromptRegexesToIR(
	baseIR: CompiledTurnIR,
	scripts: readonly StRegexScript[],
	options: CardPromptRegexOptions,
): TransportRewriterResult {
	const baseMessages = serializeCompiledTurnIR(baseIR);
	const messages = applyCardPromptRegexesToMessages(
		baseMessages,
		scripts,
		options,
	);
	const changed = messages !== baseMessages;
	return {
		messages,
		degraded: changed || baseIR.cache.degraded,
		degradationReason: changed
			? "compat.st-card-sandbox: 应用角色卡提示词正则"
			: (baseIR.cache.degradationReason ?? "角色卡提示词正则未改变上下文"),
		breakFloor: changed ? 1 : baseIR.cache.breakFloor,
	};
}
