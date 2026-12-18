import {
	type CompiledTurnIR,
	type JsonObject,
	type JsonValue,
	type LlmMessage,
	type LlmRole,
	type TransportRewriterResult,
	insertHistoryPrompts,
	isJsonObject,
	serializeCompiledTurnIR,
	toPromptMessage,
} from "@dramaticer/core";
import type { mapPresetToWritingDials } from "../preset-dials.js";
import {
	type StPreset,
	type StRegexScript,
	selectStPromptOrderGroup,
} from "../preset.js";
import type { StMacroSubstitute } from "./macros.js";
import {
	ST_REGEX_PLACEMENT,
	applyStRegexScripts,
	resolveStPromptRegexPlacement,
	runStRegexScript,
} from "./regex.js";

export interface SPresetMessageInjection {
	readonly identifier: string;
	readonly role: LlmRole;
	readonly content: string;
	readonly position: "top" | "bottom" | "depth";
	readonly depth: number;
}

export interface SPresetOutputRule {
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly disabled?: boolean;
	readonly trimStrings?: readonly string[];
	readonly substituteRegex?: number | null;
	readonly placement?: readonly number[];
}

export interface SPresetConfig {
	readonly detected: boolean;
	readonly chatSquash: boolean;
	readonly macroNest: boolean;
	readonly messageInjections: readonly SPresetMessageInjection[];
	readonly regexBindings: readonly StRegexScript[];
	readonly outputPreprocessing: readonly SPresetOutputRule[];
}

export interface StPresetCompatReport {
	readonly presetName: string | null;
	readonly importedAt: string;
	readonly totalEntries: number;
	readonly enabledEntries: number;
	readonly nativeMappedEntries: number;
	readonly keptInHistoryEntries: number;
	readonly macroFallbackCount: number;
	readonly regexRulesCount: number;
	readonly spresetDetected: boolean;
	readonly directives: {
		readonly chatSquash: boolean;
		readonly macroNest: boolean;
		readonly messageInjections: number;
		readonly regexBindings: number;
		readonly outputPreprocessing: number;
	};
	readonly conflicts: readonly string[];
	readonly unresolvedMacros: readonly string[];
	readonly diagnostics: readonly {
		readonly identifier: string;
		readonly name: string;
		readonly status:
			| "mapped"
			| "in-history"
			| "macro-fallback"
			| "dropped"
			| "conflict";
		readonly reason: string;
		readonly target?: string | null;
	}[];
	readonly macroRecursionLimitHits?: number;
	readonly macroExpansionLimitHits?: number;
}

function readRole(raw: unknown): LlmRole {
	if (raw === "user") return "user";
	if (raw === "assistant" || raw === "model") return "assistant";
	return "system";
}

function readBoolOption(value: unknown, fallback: boolean): boolean {
	if (typeof value === "boolean") return value;
	if (isJsonObject(value) && typeof value.enabled === "boolean") {
		return value.enabled;
	}
	return fallback;
}

function findSPresetNode(raw: JsonObject): JsonObject | null {
	const extensions = isJsonObject(raw.extensions) ? raw.extensions : null;
	const candidates: (JsonValue | undefined)[] = [
		extensions?.SPreset,
		extensions?.spreset,
		raw.SPreset,
		raw.spreset,
	];
	for (const candidate of candidates) {
		if (isJsonObject(candidate)) return candidate;
	}
	return null;
}

function parseRegexBindings(rawList: unknown): StRegexScript[] {
	if (!Array.isArray(rawList)) return [];
	const out: StRegexScript[] = [];
	for (let i = 0; i < rawList.length; i += 1) {
		const item = rawList[i];
		if (!isJsonObject(item)) continue;
		const findRegex =
			typeof item.findRegex === "string"
				? item.findRegex
				: typeof item.pattern === "string"
					? item.pattern
					: "";
		if (findRegex.length === 0) continue;
		const replaceString =
			typeof item.replaceString === "string"
				? item.replaceString
				: typeof item.replacement === "string"
					? item.replacement
					: "";
		const placement = Array.isArray(item.placement)
			? item.placement.filter((p): p is number => typeof p === "number")
			: [ST_REGEX_PLACEMENT.userInput, ST_REGEX_PLACEMENT.aiOutput];
		out.push({
			id:
				typeof item.id === "string" && item.id.length > 0
					? item.id
					: `spreset-regex-${i}`,
			scriptName:
				typeof item.scriptName === "string"
					? item.scriptName
					: typeof item.name === "string"
						? item.name
						: `SPreset 正则 ${i + 1}`,
			findRegex,
			replaceString,
			trimStrings: Array.isArray(item.trimStrings)
				? item.trimStrings.filter((s): s is string => typeof s === "string")
				: [],
			placement,
			disabled: item.disabled === true,
			markdownOnly: item.markdownOnly === true,
			promptOnly: item.promptOnly === true,
			runOnEdit: item.runOnEdit === true,
			substituteRegex:
				typeof item.substituteRegex === "number" ? item.substituteRegex : null,
			minDepth: typeof item.minDepth === "number" ? item.minDepth : null,
			maxDepth: typeof item.maxDepth === "number" ? item.maxDepth : null,
			raw: item,
		});
	}
	return out;
}

/** 防御性解析预设中的 `SPreset`（ChatSquash / MacroNest / MessageInjections / RegexBinding / OutputPreprocessing）。 */
export function parseSPresetConfig(preset: StPreset): SPresetConfig {
	const raw = preset.raw;
	const node = findSPresetNode(raw);
	const squashRaw = node?.ChatSquash ?? node?.chatSquash ?? raw.ChatSquash;
	const chatSquash =
		raw.squash_system_messages === true || readBoolOption(squashRaw, false);

	const macroNestRaw = node?.MacroNest ?? node?.macroNest ?? raw.MacroNest;
	const hasNestedMacroText = preset.prompts.some((p) =>
		/\{\{[^{}]*\{\{[^{}]*\}\}[^{}]*\}\}/.test(p.content),
	);
	const macroNest = readBoolOption(
		macroNestRaw,
		node !== null || hasNestedMacroText,
	);

	const messageInjections: SPresetMessageInjection[] = [];
	const injRaw =
		node?.MessageInjections ?? node?.messageInjections ?? raw.MessageInjections;
	if (Array.isArray(injRaw)) {
		for (let i = 0; i < injRaw.length; i += 1) {
			const entry = injRaw[i];
			if (!isJsonObject(entry)) continue;
			const content =
				typeof entry.content === "string" ? entry.content.trim() : "";
			if (content.length === 0) continue;
			const rawPos = entry.position;
			const position: SPresetMessageInjection["position"] =
				rawPos === "top" ? "top" : rawPos === "bottom" ? "bottom" : "depth";
			const depth =
				typeof entry.depth === "number" && Number.isFinite(entry.depth)
					? Math.max(0, Math.trunc(entry.depth))
					: 4;
			messageInjections.push({
				identifier:
					typeof entry.identifier === "string" && entry.identifier.length > 0
						? entry.identifier
						: `spreset-inj-${i}`,
				role: readRole(entry.role),
				content,
				position,
				depth,
			});
		}
	}

	const binding = node?.RegexBinding ?? node?.regexBindings ?? raw.RegexBinding;
	// 部分预设在两个扩展字段镜像保存相同规则，显式禁用的主规则也不能被镜像重新激活。
	const ids = new Set(preset.regexScripts.map((script) => script.id));
	const regexBindings = parseRegexBindings(
		isJsonObject(binding) ? (binding.scripts ?? binding.regexes) : binding,
	).filter(({ id }) => {
		if (ids.has(id)) return false;
		ids.add(id);
		return true;
	});

	const outputPreprocessing: SPresetOutputRule[] = [];
	const outRawContainer =
		node?.OutputPreprocessing ??
		node?.outputPreprocessing ??
		raw.OutputPreprocessing;
	const outRaw = isJsonObject(outRawContainer)
		? (outRawContainer.rules ?? outRawContainer.scripts)
		: outRawContainer;
	if (Array.isArray(outRaw)) {
		for (let i = 0; i < outRaw.length; i += 1) {
			const rule = outRaw[i];
			if (!isJsonObject(rule)) continue;
			const findRegex =
				typeof rule.findRegex === "string"
					? rule.findRegex
					: typeof rule.pattern === "string"
						? rule.pattern
						: "";
			if (findRegex.length === 0) continue;
			outputPreprocessing.push({
				name: typeof rule.name === "string" ? rule.name : `OutputRule-${i + 1}`,
				findRegex,
				replaceString:
					typeof rule.replaceString === "string"
						? rule.replaceString
						: typeof rule.replacement === "string"
							? rule.replacement
							: "",
				...(rule.disabled === true ? { disabled: true } : {}),
				...(Array.isArray(rule.trimStrings)
					? {
							trimStrings: rule.trimStrings.filter(
								(s): s is string => typeof s === "string",
							),
						}
					: {}),
				...(typeof rule.substituteRegex === "number"
					? { substituteRegex: rule.substituteRegex }
					: {}),
				...(Array.isArray(rule.placement)
					? {
							placement: rule.placement.filter(
								(p): p is number => typeof p === "number",
							),
						}
					: {}),
			});
		}
	}

	const detected =
		node !== null ||
		chatSquash ||
		hasNestedMacroText ||
		messageInjections.length > 0 ||
		regexBindings.length > 0 ||
		outputPreprocessing.length > 0;

	return {
		detected,
		chatSquash,
		macroNest,
		messageInjections,
		regexBindings,
		outputPreprocessing,
	};
}

export function applyChatSquash(messages: readonly LlmMessage[]): LlmMessage[] {
	const squashed: LlmMessage[] = [];
	for (const msg of messages) {
		if (msg.role === "tool") {
			squashed.push(msg);
			continue;
		}
		const prev = squashed[squashed.length - 1];
		if (
			prev !== undefined &&
			prev.role === msg.role &&
			!prev.attachments?.length &&
			!msg.attachments?.length
		) {
			const combined = [prev.content.trim(), msg.content.trim()]
				.filter((s) => s.length > 0)
				.join("\n\n");
			squashed[squashed.length - 1] = {
				role: prev.role,
				content: combined,
			};
		} else {
			squashed.push(msg);
		}
	}
	return squashed;
}

export function applySPresetOutputPreprocessing(
	text: string,
	rules: readonly SPresetOutputRule[],
	options: {
		readonly characterName?: string | null;
		readonly substitute?: StMacroSubstitute;
		readonly role?: LlmRole;
	} = {},
): string {
	if (text.length === 0 || rules.length === 0) return text;
	let current = text;
	const targetPlacement =
		options.role === undefined
			? null
			: resolveStPromptRegexPlacement(options.role);
	if (options.role !== undefined && targetPlacement === null) return text;
	for (let i = 0; i < rules.length; i += 1) {
		const rule = rules[i];
		if (rule === undefined || rule.disabled === true) continue;
		if (
			targetPlacement !== null &&
			rule.placement !== undefined &&
			rule.placement.length > 0 &&
			!rule.placement.includes(targetPlacement)
		) {
			continue;
		}
		const script: StRegexScript = {
			id: `spreset-output-${i}`,
			scriptName: rule.name,
			findRegex: rule.findRegex,
			replaceString: rule.replaceString,
			trimStrings: rule.trimStrings ?? [],
			placement: rule.placement ?? [
				ST_REGEX_PLACEMENT.userInput,
				ST_REGEX_PLACEMENT.aiOutput,
			],
			disabled: false,
			markdownOnly: false,
			promptOnly: false,
			runOnEdit: false,
			substituteRegex: rule.substituteRegex ?? null,
			minDepth: null,
			maxDepth: null,
			raw: {},
		};
		current = runStRegexScript(script, current, {
			characterName: options.characterName ?? undefined,
			substitute: options.substitute,
		});
	}
	return current;
}

export interface ApplyPromptOrderInput {
	readonly baseIR: CompiledTurnIR;
	readonly preset: StPreset;
	readonly spreset: SPresetConfig;
	readonly substitute: StMacroSubstitute;
	readonly characterName?: string | null;
	readonly maxMacroRecursionDepth?: number;
	readonly maxMacroExpansions?: number;
}

export interface ApplyPromptOrderResult extends TransportRewriterResult {
	readonly degraded: true;
}

export function getPresetRegexScripts(
	preset: StPreset,
	config = parseSPresetConfig(preset),
): readonly StRegexScript[] {
	return [...preset.regexScripts, ...config.regexBindings];
}

/**
 * 按 ST 预设 `prompt_order` + `SPreset` 指令（MacroNest / ChatSquash / MessageInjections / RegexBinding）
 * 重排并改写 `CompiledTurnIR`。绝不吞掉原生地基历史或结构化契约消息。
 */
export function applyPromptOrderAndSPreset(
	input: ApplyPromptOrderInput,
): ApplyPromptOrderResult {
	const { baseIR, preset, spreset, substitute } = input;
	const subOpts = {
		maxMacroRecursionDepth: input.maxMacroRecursionDepth ?? 8,
		maxMacroExpansions: input.maxMacroExpansions ?? 200,
	};
	const expand = (text: string): string =>
		spreset.macroNest || text.includes("{{") ? substitute(text, subOpts) : text;

	const baseMessages = serializeCompiledTurnIR(baseIR);
	const depthItems: {
		readonly depth: number;
		readonly order: number;
		readonly role: LlmRole;
		readonly content: string;
	}[] = [];

	const group = selectStPromptOrderGroup(preset);
	const orderIndex =
		group === undefined
			? null
			: new Map(
					group.order.map(
						(item, idx) =>
							[item.identifier, { enabled: item.enabled, idx }] as const,
					),
				);
	const orderedPrompts = preset.prompts
		.map((prompt, index) => ({ prompt, index }))
		.filter(({ prompt }) =>
			orderIndex === null
				? prompt.enabled
				: orderIndex.get(prompt.identifier)?.enabled === true,
		)
		.sort((left, right) => {
			const lPos = orderIndex?.get(left.prompt.identifier)?.idx ?? left.index;
			const rPos = orderIndex?.get(right.prompt.identifier)?.idx ?? right.index;
			return lPos - rPos;
		});

	const beforeHistory: LlmMessage[] = [];
	const afterHistory: LlmMessage[] = [];
	let seenHistory = false;
	let earliestBreakFloor: number | null = baseIR.cache.breakFloor;
	const recordBreakFloor = (floor: number): void => {
		earliestBreakFloor =
			earliestBreakFloor === null ? floor : Math.min(earliestBreakFloor, floor);
	};

	const markerConsumed = orderedPrompts.some(
		({ prompt }) => prompt.marker && prompt.identifier === "chatHistory",
	);

	for (const { prompt } of orderedPrompts) {
		if (prompt.marker) {
			if (prompt.identifier === "chatHistory") {
				seenHistory = true;
			}
			continue;
		}
		const content = expand(prompt.content).trim();
		if (content.length === 0) continue;
		const role = readRole(prompt.role);
		if (prompt.injectionPosition === 1) {
			const depth = Math.max(0, Math.trunc(prompt.injectionDepth ?? 4));
			depthItems.push({
				depth,
				order: prompt.injectionOrder ?? 100,
				role,
				content,
			});
			continue;
		}
		if (seenHistory || !markerConsumed) {
			afterHistory.push({ role, content });
		} else {
			beforeHistory.push({ role, content });
			recordBreakFloor(1);
		}
	}

	for (const inj of spreset.messageInjections) {
		const content = expand(inj.content).trim();
		if (content.length === 0) continue;
		if (inj.position === "top") {
			beforeHistory.unshift({ role: inj.role, content });
			recordBreakFloor(1);
		} else if (inj.position === "bottom") {
			afterHistory.push({ role: inj.role, content });
		} else {
			depthItems.push({
				depth: inj.depth,
				order: 150,
				role: inj.role,
				content,
			});
		}
	}

	const history = insertHistoryPrompts(
		baseIR.historyBlocks.map((block) =>
			block.kind === "insertion" && block.nodeId === "insertion:character:depth"
				? { ...block, content: expand(block.content) }
				: block,
		),
		depthItems.map((item, index) => ({
			id: `preset:${index}`,
			order: item.order,
			depth: item.depth,
			message: { role: item.role, content: item.content },
		})),
	);
	if (history.breakFloor !== null) recordBreakFloor(history.breakFloor);

	// 组装最终序列：冷前缀 + 预设历史前段 + 章摘要 + 带深插历史 + 预设历史后段 + 原生热尾缀与契约
	const coldAndArchives: LlmMessage[] = [
		...baseIR.coldPrefix.map((m) => ({
			...m,
			content: expand(m.content),
		})),
		...baseIR.chapterArchives.map((a) => ({
			role: "system" as const,
			content: a.content,
		})),
	];

	const trailingHot: LlmMessage[] = [];
	const hotStartIdx =
		baseIR.coldPrefix.length +
		baseIR.chapterArchives.length +
		baseIR.historyBlocks.length;
	for (let i = hotStartIdx; i < baseMessages.length; i += 1) {
		const m = baseMessages[i];
		if (m !== undefined) {
			trailingHot.push(m);
		}
	}

	let assembled: LlmMessage[] = [
		...coldAndArchives,
		...beforeHistory,
		...history.blocks.map(toPromptMessage),
		...afterHistory,
		...trailingHot,
	];

	const promptRegexes = getPresetRegexScripts(preset, spreset).filter(
		(script) => !script.disabled && !script.markdownOnly,
	);
	if (promptRegexes.length > 0) {
		assembled = assembled.map((msg, idx) => {
			const placement = resolveStPromptRegexPlacement(msg.role);
			if (placement === null) return msg;
			const depthFromEnd = assembled.length - 1 - idx;
			const updated = applyStRegexScripts(msg.content, placement, {
				scripts: promptRegexes,
				isPrompt: true,
				depth: depthFromEnd,
				characterName: input.characterName ?? undefined,
				substitute,
			});
			return updated === msg.content ? msg : { ...msg, content: updated };
		});
	}

	if (spreset.outputPreprocessing.length > 0) {
		assembled = assembled.map((msg) => {
			if (msg.role !== "assistant") return msg;
			const updated = applySPresetOutputPreprocessing(
				msg.content,
				spreset.outputPreprocessing,
				{
					characterName: input.characterName,
					substitute,
					role: "assistant",
				},
			);
			return updated === msg.content ? msg : { ...msg, content: updated };
		});
	}

	if (spreset.chatSquash) {
		assembled = applyChatSquash(assembled);
		recordBreakFloor(1);
	}

	return {
		messages: Object.freeze(assembled),
		...(spreset.chatSquash
			? {}
			: {
					history: {
						start: coldAndArchives.length + beforeHistory.length,
						blocks: history.blocks,
					},
				}),
		degraded: true,
		degradationReason:
			spreset.outputPreprocessing.length > 0
				? "启用兼容预设编排（promptOrder / MacroNest / ChatSquash / OutputPreprocessing）"
				: "启用兼容预设编排（promptOrder / MacroNest / ChatSquash）",
		breakFloor: earliestBreakFloor,
	};
}

export function buildPresetCompatReport(input: {
	readonly preset: StPreset;
	readonly mappingResult: ReturnType<typeof mapPresetToWritingDials>;
	readonly spreset: SPresetConfig;
	readonly unresolvedMacros: readonly string[];
	readonly conflicts: readonly string[];
	readonly importedAt: string;
	readonly matchedIdentifiers: ReadonlyMap<string, string>;
}): StPresetCompatReport {
	const group = selectStPromptOrderGroup(input.preset);
	const orderMap =
		group === undefined
			? null
			: new Map(group.order.map((e) => [e.identifier, e.enabled] as const));

	const diagnostics: StPresetCompatReport["diagnostics"][number][] = [];
	let enabledEntries = 0;
	let nativeMappedEntries = 0;
	let macroFallbackCount = 0;

	for (const prompt of input.preset.prompts) {
		if (prompt.marker) continue;
		const enabled =
			orderMap === null
				? prompt.enabled
				: orderMap.get(prompt.identifier) === true;
		if (!enabled) {
			diagnostics.push({
				identifier: prompt.identifier,
				name: prompt.name || prompt.identifier,
				status: "dropped",
				reason: "在预设顺序中已停用",
			});
			continue;
		}
		enabledEntries += 1;
		const matchedTarget = input.matchedIdentifiers.get(prompt.identifier);
		if (matchedTarget !== undefined) {
			nativeMappedEntries += 1;
			diagnostics.push({
				identifier: prompt.identifier,
				name: prompt.name || prompt.identifier,
				status: "mapped",
				reason: "已映射为原生写作选项",
				target: matchedTarget,
			});
			continue;
		}
		const hasMacros = /\{\{[^{}]*\}\}/.test(prompt.content);
		if (prompt.injectionPosition === 1) {
			diagnostics.push({
				identifier: prompt.identifier,
				name: prompt.name || prompt.identifier,
				status: "in-history",
				reason: `深度注入（depth=${prompt.injectionDepth ?? 4}）`,
				target: "writing_entries",
			});
		} else if (hasMacros) {
			macroFallbackCount += 1;
			diagnostics.push({
				identifier: prompt.identifier,
				name: prompt.name || prompt.identifier,
				status: "macro-fallback",
				reason: "包含动态宏，保留供 compat.st-preset 运行期展开",
				target: "compat.st-preset",
			});
		} else {
			diagnostics.push({
				identifier: prompt.identifier,
				name: prompt.name || prompt.identifier,
				status: "mapped",
				reason: "导入为写作条目",
				target: "writing_entries",
			});
		}
	}

	return {
		presetName: input.preset.name,
		importedAt: input.importedAt,
		totalEntries: input.preset.prompts.filter((p) => !p.marker).length,
		enabledEntries,
		nativeMappedEntries,
		keptInHistoryEntries: input.mappingResult.report.inHistory,
		macroFallbackCount,
		regexRulesCount:
			input.preset.regexScripts.length + input.spreset.regexBindings.length,
		spresetDetected: input.spreset.detected,
		directives: {
			chatSquash: input.spreset.chatSquash,
			macroNest: input.spreset.macroNest,
			messageInjections: input.spreset.messageInjections.length,
			regexBindings: input.spreset.regexBindings.length,
			outputPreprocessing: input.spreset.outputPreprocessing.length,
		},
		conflicts: input.conflicts,
		unresolvedMacros: input.unresolvedMacros,
		diagnostics,
	};
}
