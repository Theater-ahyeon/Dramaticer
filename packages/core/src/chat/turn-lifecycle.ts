import { parseBlocks } from "../blocks/parser.js";
import type { ContextTrace } from "../context/assembler.js";
import type { ContextTemplate } from "../context/template.js";
import type { CompiledCacheMeta } from "../domain/compiled-turn.js";
import type { TurnHookTraceEntry } from "../domain/extensions.js";
import type { DeepToolDefinition, ToolPhase } from "../domain/tools.js";
import { estimateLlmOutputTokens } from "../domain/usage-stats.js";
import type { JsonObject } from "../json.js";
import type { LlmToolTransport } from "../llm/channels.js";
import type { TurnRunEventInput, TurnRunFinalStatus } from "../run-log.js";
import {
	type FeatureSwitchOverrides,
	readStoryFeatureState,
} from "../settings/features.js";
import { readStoryPluginScopeState } from "../settings/story-plugins.js";
import type { StoryStore } from "../store/story-store.js";
import type { TimelineNode } from "../timeline.js";
import {
	AUDIT_DRAFT_TOOL_NAME,
	DEEP_TURN_TOOLS,
	FAST_TURN_TOOLS,
	NOTE_READ_TOOL_NAME,
	NOTE_WRITE_TOOL_NAME,
	RULE_CHECK_TOOL,
	RULE_CHECK_TOOL_NAME,
} from "../tools/index.js";
import type { TurnTrace, TurnTraceRun } from "../trace.js";
import { TurnDraftController, type TurnDraftSnapshot } from "./draft.js";
import type { ModelTurnResult, TurnAbortedError } from "./executor.js";
import { TurnGuidanceController, type TurnStartedInfo } from "./guidance.js";
import {
	type TurnMode,
	assertDeepContextTokenLimit,
	assertDeepMaxToolCalls,
	assertDeepRecentToolSteps,
	assertDeepTimeoutMs,
	assertMaxReadRounds,
} from "./mode.js";
import { TurnNoteController } from "./notes.js";
import type { ChatProfile } from "./profile.js";
import { detectContextLayout } from "./template.js";
import {
	appendAssistantNodeWithSwipe,
	buildTurnCacheTrace,
	emptyLlmUsage,
	emptyStructuredCollection,
} from "./turn-cache.js";
import type {
	ChatTurnResult,
	GenerateAssistantTurnOptions,
	ResolvedDeepTurnSettings,
	ResolvedTurnMode,
} from "./turn-types.js";

/**
 * 模式与读取工具软上限的唯一解析口：单轮参数优先于故事设置。
 * 深回合只解析防失控上限；没有按任何运行状况切换模式的路径。
 * 服务端在写楼层之前调用它，配置非法时请求不会留下用户楼层。
 */
export function resolveTurnMode(
	store: StoryStore,
	storyId: string,
	requestedMode: TurnMode | null | undefined,
	requestedRounds: number | null | undefined,
): ResolvedTurnMode {
	const settings = store.getStorySettings(storyId);
	const mode = requestedMode ?? settings.turnMode;
	const maxReadRounds = requestedRounds ?? settings.maxReadRounds;
	assertMaxReadRounds(maxReadRounds, "读取工具软上限");
	if (mode === "fast") return { mode, maxReadRounds, deep: null };
	assertDeepMaxToolCalls(
		settings.deepMaxToolCalls,
		"故事设置的 deepMaxToolCalls",
	);
	assertDeepTimeoutMs(settings.deepTimeoutMs, "故事设置的 deepTimeoutMs");
	assertDeepContextTokenLimit(
		settings.deepContextTokenLimit,
		"故事设置的 deepContextTokenLimit",
	);
	assertDeepRecentToolSteps(
		settings.deepRecentToolSteps,
		"故事设置的 deepRecentToolSteps",
	);
	return {
		mode,
		maxReadRounds,
		deep: {
			maxToolCalls: settings.deepMaxToolCalls,
			maxDurationMs: settings.deepTimeoutMs,
			contextTokenLimit: settings.deepContextTokenLimit,
			recentToolSteps: settings.deepRecentToolSteps,
			tools: null,
			notesEnabled: true,
		},
	};
}

/**
 * 模板里的深回合配置覆盖故事设置，故事设置覆盖默认值。
 * 快回合忽略 deepTurn，模板缺省的字段保持解析出的故事设置。
 */
export function applyTemplateDeepTurn(
	template: ContextTemplate,
	resolved: ResolvedTurnMode,
): ResolvedTurnMode {
	const config = template.deepTurn;
	if (resolved.mode !== "deep" || config === undefined) return resolved;
	return {
		...resolved,
		deep: {
			...resolved.deep,
			maxToolCalls: config.maxToolCalls ?? resolved.deep.maxToolCalls,
			maxDurationMs: config.maxDurationMs ?? resolved.deep.maxDurationMs,
			tools: config.tools ?? null,
			notesEnabled: config.notesEnabled ?? true,
		},
	};
}

/**
 * 深回合只暴露模板放开的工具；手记关闭时两个手记工具一并排除，
 * 名单之外的工具调用由执行器按未知工具拒绝并记录。
 */
function selectDeepTurnTools(
	deep: ResolvedDeepTurnSettings,
): readonly DeepToolDefinition[] {
	const whitelist = deep.tools === null ? null : new Set(deep.tools);
	return DEEP_TURN_TOOLS.tools.filter(
		(tool) =>
			(whitelist === null || whitelist.has(tool.name)) &&
			(deep.notesEnabled ||
				(tool.name !== NOTE_READ_TOOL_NAME &&
					tool.name !== NOTE_WRITE_TOOL_NAME)),
	);
}

export interface ResolvedTurnToolSet {
	readonly tools: readonly DeepToolDefinition[] | undefined;
	readonly disabledTools: readonly DeepToolDefinition[];
}

const ALWAYS_ON_TOOL_NAMES: ReadonlySet<string> = new Set([
	"state_get",
	"ledger_read",
	"history_read",
	NOTE_READ_TOOL_NAME,
]);

function isTurnToolEnabledByPlugins(
	toolName: string,
	enabledPluginIds: ReadonlySet<string>,
): boolean {
	if (ALWAYS_ON_TOOL_NAMES.has(toolName)) return true;
	if (toolName === "codex_lookup") {
		return enabledPluginIds.has("native.world-codex");
	}
	if (toolName === "lore_lookup") {
		return enabledPluginIds.has("compat.st-worldbook");
	}
	if (toolName === "memory_search") {
		return enabledPluginIds.has("native.memory-scene");
	}
	if (toolName === AUDIT_DRAFT_TOOL_NAME) {
		return enabledPluginIds.has("native.narrative-craft");
	}
	return enabledPluginIds.has("native.narrative-craft");
}

/** 计算本轮暴露给模型的工具清单与禁用声明。 */
export function resolveTurnTools(input: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly resolved: ResolvedTurnMode;
	readonly writesLedger: boolean;
	readonly functionCall: boolean;
	readonly transport: LlmToolTransport;
	readonly featureOverrides?: FeatureSwitchOverrides | null;
	readonly activePluginIds?: ReadonlySet<string> | null;
	readonly pluginTools?: Readonly<
		Record<ToolPhase, readonly DeepToolDefinition[]>
	>;
	readonly disabledPluginTools?: Readonly<
		Record<ToolPhase, readonly DeepToolDefinition[]>
	>;
}): ResolvedTurnToolSet {
	const enabledPluginIds =
		input.activePluginIds ??
		new Set(
			readStoryPluginScopeState(input.store, input.storyId).resolved.enabledIds,
		);
	const featureValues = input.writesLedger
		? readStoryFeatureState(
				input.store,
				input.storyId,
				input.featureOverrides ?? undefined,
			).values
		: null;
	const exposeReadTools =
		input.resolved.mode === "deep"
			? input.writesLedger
			: input.writesLedger && featureValues?.tools === true;
	const declaredRuleCount =
		featureValues?.rules === true
			? input.store.listStoryRules(input.storyId).length
			: 0;
	const builtinReadTools = exposeReadTools
		? (input.resolved.mode === "deep"
				? selectDeepTurnTools(input.resolved.deep)
				: FAST_TURN_TOOLS.tools
			).filter(
				(tool) =>
					isTurnToolEnabledByPlugins(tool.name, enabledPluginIds) &&
					(tool.name !== RULE_CHECK_TOOL_NAME || declaredRuleCount > 0),
			)
		: [];
	const modeKey: ToolPhase = input.resolved.mode === "deep" ? "deep" : "fast";
	const candidatePluginTools = input.pluginTools?.[modeKey] ?? [];
	const extraPluginTools = candidatePluginTools.filter(
		(tool) =>
			(tool.permission === "read" && exposeReadTools) ||
			(tool.permission === "side_effect" && input.writesLedger),
	);
	const seenToolNames = new Set(builtinReadTools.map((tool) => tool.name));
	const enabledTools = [
		...builtinReadTools,
		...extraPluginTools.filter((tool) => {
			if (seenToolNames.has(tool.name)) return false;
			seenToolNames.add(tool.name);
			return true;
		}),
	];
	const tools = enabledTools.length === 0 ? undefined : enabledTools;
	const advertiseDisabled = tools !== undefined || input.transport === "text";
	const disabledFromPlugins = advertiseDisabled
		? [
				...(input.disabledPluginTools?.[modeKey] ?? []),
				...candidatePluginTools
					.filter(
						(tool) => tool.permission === "side_effect" && !input.writesLedger,
					)
					.map((tool) => ({
						...tool,
						disabledReason: tool.disabledReason ?? "本回合不写入楼层，不能调用",
					})),
			].filter((tool) => !seenToolNames.has(tool.name))
		: [];
	const disabledTools = [
		...disabledFromPlugins,
		...(advertiseDisabled && !(exposeReadTools && declaredRuleCount > 0)
			? [
					{
						...RULE_CHECK_TOOL,
						disabledReason:
							declaredRuleCount === 0 ? "卡没有声明规则" : "本回合没有开放工具",
					},
				]
			: []),
	];
	return { tools, disabledTools };
}

export interface DeepTurnControllers {
	readonly runId: string | null;
	readonly onRunEvent: ((event: TurnRunEventInput) => void) | undefined;
	readonly draft: TurnDraftController | null;
	readonly notes: TurnNoteController | null;
	readonly guidance: TurnGuidanceController | null;
}

/** 初始化深回合运行行、草稿控制器、手记与实时指引句柄，并通知启动回调。 */
export function setupDeepTurnControllers(input: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly userNodeId: string;
	readonly resolved: ResolvedTurnMode;
	readonly onDraftReplace?: (draft: TurnDraftSnapshot) => void;
	readonly onTurnStarted?: (started: TurnStartedInfo) => void;
}): DeepTurnControllers {
	// 运行表只记录深回合；快回合保持现有 Trace 语义，不写运行行。
	const runId =
		input.resolved.mode === "deep"
			? input.store.startTurnRun({
					storyId: input.storyId,
					userNodeId: input.userNodeId,
					mode: "deep",
				}).runId
			: null;
	const onRunEvent =
		runId === null
			? undefined
			: (event: TurnRunEventInput): void => {
					input.store.appendTurnRunEvent({ runId, ...event });
				};
	const draft =
		input.resolved.mode === "deep"
			? new TurnDraftController({
					onReplace: (snapshot) => {
						onRunEvent?.({
							kind: "draft.replace",
							payload: {
								version: snapshot.version,
								textLength: snapshot.text.length,
							},
						});
						input.onDraftReplace?.(snapshot);
					},
					onCommit: (snapshot, method) => {
						onRunEvent?.({
							kind: "draft.commit",
							payload: {
								version: snapshot.version,
								textLength: snapshot.text.length,
								method,
							},
						});
					},
				})
			: null;
	const notes =
		input.resolved.mode === "deep" && input.resolved.deep.notesEnabled
			? new TurnNoteController()
			: null;
	const guidance =
		input.resolved.mode === "deep"
			? new TurnGuidanceController(runId as string, (text) => {
					onRunEvent?.({
						kind: "steering",
						payload: { textLength: text.length },
					});
				})
			: null;
	input.onTurnStarted?.({
		runId,
		handle:
			guidance === null
				? null
				: {
						runId: guidance.runId,
						pushGuidance: (text) => guidance.push(text),
					},
	});
	return { runId, onRunEvent, draft, notes, guidance };
}

/** 运行结束却没有提交草稿时的原因。 */
export function describeMissingCommit(
	reason: ModelTurnResult["stopReason"],
): string {
	if (reason === "timeout") return "深回合超过时长上限，没有提交草稿";
	if (reason === "max_tool_calls") {
		return "深回合达到工具调用上限，没有提交草稿";
	}
	return "模型没有生成正文，运行没有提交草稿";
}

/**
 * 运行结束后的楼层正文：显式提交用草稿；正常结束但没有提交时，
 * 把最后一次输出当作草稿自动提交并记漂移；达到上限、超时或没有正文
 * 且没有提交时返回 null，调用方不写助手楼层。
 */
export function resolveTurnBody(input: {
	readonly mode: TurnMode;
	readonly draft: TurnDraftController | null;
	readonly turn: ModelTurnResult;
}): { readonly text: string | null; readonly drift: "missing_commit" | null } {
	if (input.mode !== "deep") {
		const { text, stopReason } = input.turn.result;
		if (!text.trim()) {
			throw new Error(
				stopReason === "length"
					? "模型已达到输出上限，尚未生成正文。请提高预设的输出上限或关闭思考。"
					: "模型没有生成正文，请检查模型与预设。",
			);
		}
		return { text, drift: null };
	}
	const draft = input.draft;
	if (draft === null) throw new Error("深回合缺少草稿控制器");
	if (draft.committed) return { text: draft.text, drift: null };
	if (input.turn.stopReason !== "completed") {
		return { text: null, drift: null };
	}
	const body = input.turn.result.text;
	if (body.trim().length > 0 && body !== draft.text) draft.replace(body);
	if (draft.version > 0) {
		draft.commit("auto");
		return { text: draft.text, drift: "missing_commit" };
	}
	return { text: null, drift: null };
}

/** 中止时保存已经生成的部分正文；没有正文时不创建楼层。 */
export async function persistAbortedTurn(input: {
	readonly options: GenerateAssistantTurnOptions;
	readonly userNode: TimelineNode;
	readonly contextTrace: ContextTrace;
	readonly compiledCache: CompiledCacheMeta;
	readonly hooks: readonly TurnHookTraceEntry[];
	readonly startedAt: number;
	readonly error: TurnAbortedError;
	readonly now: () => number;
	readonly mode: ResolvedTurnMode;
	readonly profile: ChatProfile;
	readonly transport: LlmToolTransport;
}): Promise<ChatTurnResult> {
	const { options, userNode, contextTrace, error } = input;
	const completedAt = input.now();
	return options.store.uow.run((ports) => {
		const node = appendAssistantNodeWithSwipe(
			{ ...options, store: ports },
			userNode,
			error.partialText,
			input.profile === "native",
		);
		const durationMs = completedAt - input.startedAt;
		const trace: TurnTrace = {
			storyId: options.storyId,
			nodeId: node.id,
			parentNodeId: userNode.id,
			templateId: options.template.id,
			turnMode: input.mode.mode,
			profile: input.profile,
			rerollReason: options.rerollReason ?? null,
			createdAt: node.createdAt,
			context: contextTrace,
			layout: detectContextLayout(options.template),
			segmentOrder: contextTrace.entries.map((e) => e.segmentId),
			llm: {
				role: "writer",
				model: options.model ?? "unknown",
				channel: null,
				stopReason: "aborted",
				finishReason: null,
				truncations: [],
				usage: emptyLlmUsage(),
				attempts: 0,
				rounds: 0,
				cached: false,
			},
			cache: buildTurnCacheTrace(
				ports,
				userNode,
				emptyLlmUsage(),
				input.compiledCache,
			),
			tools: {
				transport: input.transport,
				rounds: 0,
				maxRounds: input.mode.maxReadRounds,
				capped: false,
				calls: [],
				rejected: [],
			},
			structured: {
				mode: options.structuredOutput,
				acceptedStateUpdates: 0,
				acceptedNotes: 0,
				issues: [],
			},
			timing: { firstTokenMs: error.firstTokenMs, durationMs },
			deep:
				input.mode.deep === null
					? null
					: {
							maxToolCalls: input.mode.deep.maxToolCalls,
							maxDurationMs: input.mode.deep.maxDurationMs,
							toolCallCount: error.toolCallCount,
							durationMs,
							stopReason: "aborted",
							commit: "none",
							drift: null,
						},
			run: null,
			...(input.hooks.length === 0 ? {} : { hooks: input.hooks }),
		};
		ports.turns.saveTurnTrace(trace);
		const estimatedPrompt = Math.max(0, Math.round(contextTrace.totalTokens));
		const estimatedCompletion = estimateLlmOutputTokens(
			error.partialText,
			error.partialReasoning,
		);
		ports.usage.recordLlmUsage({
			createdAt: node.createdAt,
			role: "writer",
			source: "turn_aborted",
			mode: input.mode.mode,
			model: options.model ?? "unknown",
			channel: null,
			calls: 1,
			promptTokens: estimatedPrompt,
			completionTokens: estimatedCompletion,
			totalTokens: estimatedPrompt + estimatedCompletion,
			cachedTokens: null,
			firstTokenMs: error.firstTokenMs,
			durationMs: Math.max(0, durationMs),
			estimated: true,
			sourceRef: `trace:${node.id}`,
		});
		return {
			userNode,
			node,
			stateDiffs: [],
			plotNotes: [],
			structured: emptyStructuredCollection(options.structuredOutput),
			blocks: parseBlocks(error.partialText),
			reasoning: error.partialReasoning,
			trace,
		};
	});
}

/** 深回合出错或未提交时在事务外收尾运行状态并关闭指引句柄。 */
export function failDeepTurnRun(
	store: StoryStore,
	runId: string | null,
	guidance: TurnGuidanceController | null,
	status: TurnRunFinalStatus,
	payload: JsonObject,
): void {
	if (runId === null) return;
	store.appendTurnRunEvent({ runId, kind: "error", payload });
	store.finishTurnRun({ runId, status });
	guidance?.close();
}

/** 结束运行并把最终状态与事件条数写进 Trace；快回合没有运行行。 */
export function finishRunWithTrace(
	store: Pick<StoryStore, "finishTurnRun" | "countTurnRunEvents">,
	runId: string | null,
	status: TurnRunFinalStatus,
	nodeId: string,
): TurnTraceRun | null {
	if (runId === null) return null;
	const run = store.finishTurnRun({ runId, status, nodeId });
	return {
		runId: run.runId,
		status: run.status,
		eventCount: store.countTurnRunEvents(run.runId),
	};
}
