import { parseBlocks } from "../blocks/parser.js";
import { DEFAULT_NATIVE_HOT_SUFFIX_TOKEN_BUDGET } from "../context/compiler.js";
import { assertTurnHookBudgetMs } from "../domain/extensions.js";
import type { FloorCommitHookToolTrace } from "../domain/host-extensions.js";
import type { LedgerNumericClampEvent } from "../domain/ledger-bounds.js";
import { buildPromptCacheKey } from "../domain/llm.js";
import {
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import { commitGuardedLedgerWrites } from "../ledger/gateway.js";
import { assertToolTransport } from "../llm/channels.js";
import { detectTruncations } from "../llm/truncation.js";
import { assertRerollReason } from "../preferences/reroll.js";
import { readStoryPluginScopeState } from "../settings/story-plugins.js";
import {
	collectStructuredOutputFromText,
	collectStructuredOutputFromToolCalls,
} from "../structured/collect.js";
import { STRUCTURED_OUTPUT_TOOLS } from "../structured/schema.js";
import {
	createTokenEstimator,
	resolveModelFamilyTokenOptions,
} from "../tokens.js";
import {
	type ExternalToolBridge,
	externalToolBridgeToDeepTools,
	filterFastTurnToolsForAvailableData,
	formatWorkspaceGuide,
	resolveStoreExternalToolBridge,
} from "../tools/index.js";
import type { TurnTrace } from "../trace.js";
import { type DeepTurnResult, runDeepTurn } from "./deep-turn.js";
import {
	type ModelTurnResult,
	TurnAbortedError,
	runModelTurns,
} from "./executor.js";
import {
	PLAN_PREP_PHASES,
	type PlanTurnTrace,
	buildSelfCheckList,
	formatSelfCheckList,
	isPlanPrepareEnabled,
	isPlanWritingMode,
	readPreparedPlan,
	runPlanPhases,
} from "./plan-turn.js";
import { DEFAULT_CHAT_PROFILE, assertChatProfile } from "./profile.js";
import { detectContextLayout } from "./template.js";
import {
	appendAssistantNodeWithSwipe,
	buildTurnCacheTrace,
	clearQueuedContextReinjects,
	describeTurnRunError,
	emptyStructuredCollection,
	resolveTurnAssembledContext,
	toTurnStateDiffs,
	withProposedStateUpdates,
} from "./turn-cache.js";
import { compileChatTurn } from "./turn-compiler.js";
import {
	applyTemplateDeepTurn,
	describeMissingCommit,
	failDeepTurnRun,
	finishRunWithTrace,
	persistAbortedTurn,
	resolveTurnBody,
	resolveTurnMode,
	resolveTurnTools,
	setupDeepTurnControllers,
} from "./turn-lifecycle.js";
import {
	type ChatTurnOptions,
	type ChatTurnResult,
	DeepTurnWithoutCommitError,
	type GenerateAssistantTurnOptions,
	type RegenerateAssistantTurnOptions,
	TRUNCATION_OPTIONS,
	WRITE_BLOCK_TAGS,
} from "./turn-types.js";

export {
	type ChatTurnOptions,
	type ChatTurnResult,
	DeepTurnWithoutCommitError,
	type GenerateAssistantTurnOptions,
	type RegenerateAssistantTurnOptions,
	type ResolvedDeepTurnMode,
	type ResolvedDeepTurnSettings,
	type ResolvedFastTurnMode,
	type ResolvedTurnMode,
} from "./turn-types.js";
export { resolveTurnMode } from "./turn-lifecycle.js";

/** 可选外部工具桥注入参数（领域中性，由宿主层提供已授权的外部工具，如 MCP）。 */
export interface TurnExternalToolOptions {
	readonly externalToolBridge?: ExternalToolBridge | null;
}

/**
 * 单轮生成：追加用户楼层，组装上下文，流式生成并解析块，
 * 把回复、状态 diff 与 Trace 一起写进楼层树。
 */
export async function runChatTurn(
	options: ChatTurnOptions & TurnExternalToolOptions,
): Promise<ChatTurnResult> {
	const turnKind = options.turnKind ?? "normal";
	const oocDirective =
		typeof options.oocDirective === "string" &&
		options.oocDirective.trim().length > 0
			? options.oocDirective.trim()
			: null;
	const rawUserText =
		turnKind === "director_cue"
			? (oocDirective ?? options.userText.trim())
			: options.userText;
	if (typeof rawUserText !== "string" || rawUserText.length === 0)
		throw new Error("用户消息必须是非空字符串");
	if (!Number.isInteger(options.budgetTokens) || options.budgetTokens < 0)
		throw new Error("token 预算必须是非负整数");
	if (!options.store.getStory(options.storyId))
		throw new Error(`故事不存在：${options.storyId}`);
	const resolved = resolveTurnMode(
		options.store,
		options.storyId,
		options.turnMode,
		options.maxReadRounds,
	);
	const head = options.store.getHead(options.storyId);
	const userNode = options.store.appendNode({
		storyId: options.storyId,
		parentId: head?.id ?? null,
		role: "user",
		raw: rawUserText,
		...(turnKind !== "normal" || oocDirective !== null
			? {
					metadata: {
						turnKind,
						...(oocDirective !== null ? { oocDirective } : {}),
					},
				}
			: {}),
	});
	return generateAssistantTurn({
		...options,
		// 推进档位给规划准备用，生成过程不再按它重建槽位。
		directorPush: options.directorPush ?? null,
		userNodeId: userNode.id,
		turnMode: resolved.mode,
		maxReadRounds: resolved.maxReadRounds,
	});
}

/**
 * 基于一个已存在的用户楼层生成助手回复：不追加用户楼层，
 * 新回复作为该用户楼层的子节点写入，并把 head 移过去。
 */
export async function generateAssistantTurn(
	options: GenerateAssistantTurnOptions & TurnExternalToolOptions,
): Promise<ChatTurnResult> {
	const { storyId, userNodeId } = options;
	const budget = options.budgetTokens;
	if (!Number.isInteger(budget) || budget < 0)
		throw new Error("token 预算必须是非负整数");
	if (!options.store.getStory(storyId))
		throw new Error(`故事不存在：${storyId}`);
	const userNode = options.store.getNode(userNodeId);
	if (!userNode) throw new Error(`用户楼层不存在：${userNodeId}`);
	if (userNode.storyId !== storyId)
		throw new Error(
			`用户楼层 ${userNode.id} 属于另一个故事 ${userNode.storyId}`,
		);
	if (userNode.role !== "user")
		throw new Error(
			`助手楼层需要以用户楼层为父节点：${userNode.id} 的角色是 ${userNode.role}`,
		);
	const rerollReason =
		options.rerollReason == null
			? null
			: assertRerollReason(options.rerollReason);
	if (rerollReason !== null && !options.swipeFromNodeId)
		throw new Error("重 roll 的原因只用于重新生成，普通生成不能带原因");
	const resolved = applyTemplateDeepTurn(
		options.template,
		resolveTurnMode(
			options.store,
			options.storyId,
			options.turnMode,
			options.maxReadRounds,
		),
	);
	const profile = options.profile ?? DEFAULT_CHAT_PROFILE;
	assertChatProfile(profile);
	if (options.hookBudgetMs !== undefined)
		assertTurnHookBudgetMs(options.hookBudgetMs);
	const writesLedger = profile === "native";
	const now = options.now ?? Date.now;
	const providers = options.providers;
	const assembled = await resolveTurnAssembledContext({
		store: options.store,
		storyId: options.storyId,
		userNodeId: userNode.id,
		template: options.template,
		budgetTokens: options.budgetTokens,
		profile,
		providers,
		hookBudgetMs: options.hookBudgetMs,
		featureOverrides: options.featureOverrides ?? null,
		directorPush: options.directorPush ?? null,
	});
	const turnHooks = assembled.hooks ?? [];

	const startedAt = now();
	const functionCall =
		writesLedger && options.structuredOutput === "function-call";
	const transport = assertToolTransport(options.toolTransport ?? "native");
	const { tools: resolvedTools, disabledTools } = resolveTurnTools({
		store: options.store,
		storyId: options.storyId,
		resolved,
		writesLedger,
		functionCall,
		transport,
		featureOverrides: options.featureOverrides,
		activePluginIds: options.activePluginIds,
		pluginTools: options.pluginTools,
		disabledPluginTools: options.disabledPluginTools,
	});
	const tools =
		resolved.mode === "fast"
			? filterFastTurnToolsForAvailableData(
					options.store,
					options.storyId,
					userNode.id,
					resolvedTools,
				)
			: resolvedTools;
	const { runId, onRunEvent, draft, notes, guidance } =
		setupDeepTurnControllers({
			store: options.store,
			storyId: options.storyId,
			userNodeId: userNode.id,
			resolved,
			onDraftReplace: options.onDraftReplace,
			onTurnStarted: options.onTurnStarted,
		});
	// 规划写法：需手动开启 `native.plan-mode` 实验插件（I6），固定准备阶段先理清材料，再交给主编译器统一纳入预算。
	const planPluginActive =
		options.activePluginIds !== undefined && options.activePluginIds !== null
			? options.activePluginIds.has("native.plan-mode")
			: readStoryPluginScopeState(options.store, options.storyId).resolved
					.switches["native.plan-mode"] === true;
	let planTrace: PlanTurnTrace | null = null;
	let planPreparationText: string | null = null;
	if (
		resolved.mode === "fast" &&
		writesLedger &&
		planPluginActive &&
		isPlanWritingMode(options.store, options.storyId)
	) {
		const anchorNodeId = userNode.parentId ?? userNode.id;
		const progress = (phase: string, detail: string): void =>
			options.onToolProgress?.({ type: "progress", phase, detail });
		let preparation = isPlanPrepareEnabled(options.store, options.storyId)
			? readPreparedPlan(
					options.store,
					options.storyId,
					anchorNodeId,
					userNode.raw,
					options.directorPush ?? null,
				)
			: null;
		if (preparation !== null) {
			for (const name of PLAN_PREP_PHASES) progress(name, "");
		} else {
			preparation = await runPlanPhases({
				store: options.store,
				client: options.client,
				storyId: options.storyId,
				anchorNodeId,
				playerMessage: userNode.raw,
				push: options.directorPush ?? null,
				signal: options.signal,
				onProgress: progress,
			});
		}
		planTrace = preparation.trace;
		if (preparation.text !== "") {
			planPreparationText = preparation.text;
		}
	}
	// 深度写法：自查清单与工作区说明统一交主编译器纳入预算与 CompiledTurnIR。
	let deepChecklistText: string | null = null;
	let deepWorkspaceGuideText: string | null = null;
	if (resolved.mode === "deep") {
		const checks = buildSelfCheckList(
			options.store,
			options.storyId,
			userNode.id,
		);
		deepChecklistText = formatSelfCheckList(checks);
		if (deepChecklistText !== null) {
			for (const item of checks) {
				options.onToolProgress?.({
					type: "progress",
					phase: "自查清单",
					detail: item.length > 60 ? `${item.slice(0, 60)}…` : item,
				});
			}
		}
		deepWorkspaceGuideText = formatWorkspaceGuide({
			store: options.store,
			storyId: options.storyId,
			anchorNodeId: userNode.id,
			draft,
			notes,
		});
	}
	const isCompatActive =
		options.activePluginIds?.has("compat.st-worldbook") === true ||
		options.activePluginIds?.has("compat.st-preset") === true ||
		options.activePluginIds?.has("compat.st-mvu") === true;
	const directorSegment = assembled.segments.find(
		(segment) =>
			segment.slot === "director" || segment.segmentId === "director",
	);
	const hasExtendedDirectorWindow =
		directorSegment?.messages.some((msg) =>
			/\n原文（第\s*\d+/.test(msg.content),
		) === true;
	const isPlanMode =
		planPreparationText !== null ||
		(resolved.mode === "fast" &&
			writesLedger &&
			planPluginActive &&
			isPlanWritingMode(options.store, options.storyId));
	const hotSuffixBudgetTokens =
		writesLedger &&
		!isCompatActive &&
		(options.transportRewriter === undefined ||
			options.transportRewriter === null)
			? hasExtendedDirectorWindow
				? 2_000
				: resolved.mode === "deep" || isPlanMode
					? DEFAULT_NATIVE_HOT_SUFFIX_TOKEN_BUDGET * 2
					: DEFAULT_NATIVE_HOT_SUFFIX_TOKEN_BUDGET
			: undefined;
	const tokenEstimator = createTokenEstimator(
		resolveModelFamilyTokenOptions(options.model),
	);
	const compiled = compileChatTurn({
		store: options.store,
		storyId: options.storyId,
		userNodeId: userNode.id,
		assembled,
		budgetTokens: options.budgetTokens,
		...(hotSuffixBudgetTokens === undefined ? {} : { hotSuffixBudgetTokens }),
		writesLedger,
		includeDirectorNotes: notes !== null,
		planPreparationText,
		deepChecklistText,
		deepWorkspaceGuideText,
		rerollReason,
		activePluginIds: options.activePluginIds,
		assistantPrefill: options.assistantPrefill,
		supportsPrefill: options.supportsPrefill,
		prefillFallback: options.prefillFallback,
		transportRewriter: options.transportRewriter,
		transportRewriterPlugin: options.transportRewriterPlugin,
		rewriterBudgetMs: options.rewriterBudgetMs ?? options.hookBudgetMs,
		tokenEstimator,
	});
	const turnHooksAll =
		compiled.hookTrace === undefined
			? [...turnHooks]
			: [...turnHooks, compiled.hookTrace];
	const contextTrace = compiled.trace;
	const messages = compiled.messages;
	const externalBridge =
		options.externalToolBridge === undefined
			? resolveStoreExternalToolBridge(options.store)
			: options.externalToolBridge;
	const allowExternalTools =
		writesLedger &&
		externalBridge !== null &&
		(resolved.mode === "deep" ||
			isPlanMode ||
			(tools !== undefined && tools.length > 0));
	let mergedTools = tools;
	if (allowExternalTools && externalBridge !== null) {
		const externalTools = await externalToolBridgeToDeepTools(externalBridge, {
			storyId: options.storyId,
			beforeNodeId: userNode.id,
			...(options.hookBudgetMs === undefined
				? {}
				: { defaultTimeoutMs: options.hookBudgetMs }),
			...(options.signal === undefined ? {} : { signal: options.signal }),
			onTrace: (entry) => {
				onRunEvent?.({
					kind: "tool.result",
					payload: {
						source: "external",
						sourceId: entry.sourceId,
						toolName: entry.toolName,
						ok: entry.ok,
						timedOut: entry.timedOut,
						durationMs: entry.durationMs,
						timeoutMs: entry.timeoutMs,
						...(entry.error === undefined ? {} : { error: entry.error }),
					},
				});
			},
		});
		if (externalTools.length > 0) {
			const existingNames = new Set((tools ?? []).map((t) => t.name));
			const uniqueExternal = externalTools.filter(
				(t) => !existingNames.has(t.name),
			);
			if (uniqueExternal.length > 0) {
				mergedTools = [...(tools ?? []), ...uniqueExternal];
			}
		}
	}
	const turnOptions = {
		client: options.client,
		messages,
		cacheBreakpoints: compiled.cache.breakpoints ?? null,
		promptCacheKey: buildPromptCacheKey(options.storyId, "writer"),
		structuredTools: functionCall ? STRUCTURED_OUTPUT_TOOLS : undefined,
		tools: mergedTools,
		disabledTools,
		toolTransport: transport,
		toolContext: {
			store: options.store,
			storyId: options.storyId,
			beforeNodeId: userNode.id,
			embedder: options.embedder ?? null,
			reranker: options.reranker ?? null,
			viewpoint: options.viewpoint ?? null,
			notes,
			draft,
		},
		model: options.model,
		maxTokens: options.maxTokens,
		temperature: options.temperature,
		seed: options.seed,
		reasoning: options.reasoning,
		signal: options.signal,
		continuation: {
			expectedTags: WRITE_BLOCK_TAGS,
			terminators: TRUNCATION_OPTIONS.terminators,
			continueOn: ["length", "unclosed_tag"],
			extraOutputTokensPerRound: Math.min(2_048, options.maxTokens ?? 4_096),
		},
		onTextDelta: options.onTextDelta,
		onThinkingDelta: options.onThinkingDelta,
		onToolCall: options.onToolCall,
		onToolProgress: options.onToolProgress,
		onRunEvent,
		draft,
		notes,
		guidance,
		now,
	} as const;
	let turn: ModelTurnResult;
	let deepTurn: DeepTurnResult | null = null;
	try {
		if (resolved.mode === "deep") {
			deepTurn = await runDeepTurn({
				...turnOptions,
				maxToolCalls: resolved.deep.maxToolCalls,
				maxDurationMs: resolved.deep.maxDurationMs,
				contextTokenLimit: resolved.deep.contextTokenLimit,
				recentToolSteps: resolved.deep.recentToolSteps,
			});
			turn = deepTurn.turn;
		} else {
			turn = await runModelTurns({
				...turnOptions,
				maxReadRounds: resolved.maxReadRounds,
			});
		}
	} catch (error) {
		failDeepTurnRun(
			options.store,
			runId,
			guidance,
			error instanceof TurnAbortedError ? "aborted" : "failed",
			{ message: describeTurnRunError(error) },
		);
		if (error instanceof TurnAbortedError) {
			if (resolved.mode === "deep" && draft?.text.trim()) {
				Object.assign(error, { partialText: draft.text });
			}
			if (error.partialText.trim()) {
				return persistAbortedTurn({
					options,
					userNode,
					contextTrace,
					compiledCache: compiled.cache,
					hooks: turnHooksAll,
					startedAt,
					error,
					now,
					mode: resolved,
					profile,
					transport,
				});
			}
		}
		throw error;
	}
	const result = turn.result;
	const completedAt = now();
	const completion = resolveTurnBody({
		mode: resolved.mode,
		draft,
		turn,
	});
	if (completion.text === null) {
		const message = describeMissingCommit(turn.stopReason);
		const failedRunId = runId as string;
		failDeepTurnRun(options.store, failedRunId, guidance, "failed", {
			message,
			reason: turn.stopReason,
		});
		throw new DeepTurnWithoutCommitError(message, failedRunId, turn.stopReason);
	}
	const finalText = completion.text;
	const blocks =
		finalText === result.text ? turn.blocks : parseBlocks(finalText);
	const truncations = detectTruncations(
		{ text: finalText, stopReason: result.stopReason },
		TRUNCATION_OPTIONS,
	);

	const structured = !writesLedger
		? emptyStructuredCollection(options.structuredOutput)
		: withProposedStateUpdates(
				functionCall
					? collectStructuredOutputFromToolCalls(turn.toolCalls)
					: collectStructuredOutputFromText(finalText),
				turn.proposedStateUpdates,
			);
	try {
		const committed = options.store.uow.run((ports) => {
			const node = appendAssistantNodeWithSwipe(
				{ ...options, store: ports },
				userNode,
				finalText,
				writesLedger,
				result.native,
			);
			for (const beatId of compiled.surfacedWorldBeatIds)
				ports.directorPlan.updatePendingWorldBeatStatus(
					options.storyId,
					beatId,
					"surfaced",
					node.id,
				);
			if (notes !== null && notes.pending.length > 0)
				ports.directorLines.saveDirectorNotes({
					storyId: options.storyId,
					nodeId: node.id,
					diffs: notes.pending,
				});
			const turnClamps: LedgerNumericClampEvent[] = [];
			const rawTurnDiffs = writesLedger
				? toTurnStateDiffs(options.storyId, node.id, structured.stateUpdates)
				: [];
			const turnGateway =
				rawTurnDiffs.length > 0
					? commitGuardedLedgerWrites(
							{
								ports: {
									ledgerDiffs: ports.ledgerDiffs,
									playerEdits: ports.playerEdits,
									worldCodex: ports.worldCodex,
								},
								recordMemoryRejection: ports.scenes.recordMemoryRejection,
								listEntities: (sid) => options.store.listEntities(sid),
							},
							{
								storyId: options.storyId,
								nodeId: node.id,
								priority: "background_settler",
								source: "model",
								writer: "model",
								proposals: rawTurnDiffs.map((d) => ({
									...d,
									source: "model" as const,
								})),
								allowCustomNamespaces: true,
								onClamp: (e) => turnClamps.push(e),
							},
						)
					: { accepted: [], rejected: [], clamped: [] };
			const savedDiffs = [...turnGateway.accepted];
			const gatewayIssues = turnGateway.rejected.map((rej) => ({
				payload: "state_update" as const,
				raw: {
					path: rej.path,
					op: rej.op,
					...(rej.op === "set" ? { value: rej.value } : {}),
					code: rej.code,
				},
				reason: `[${rej.code}] ${rej.reason}`,
			}));
			const plotNotes = writesLedger
				? ports.directorLines.insertPlotNotes(
						structured.notes.map((note) => ({
							storyId: options.storyId,
							sourceNodeId: node.id,
							text: note.text,
						})),
					)
				: [];
			const guardPorts =
				(options.worldGuards?.length ?? 0) === 0
					? ports
					: {
							...ports,
							ledgerDiffs: {
								...ports.ledgerDiffs,
								notifyLedgerClamp: (event: LedgerNumericClampEvent) => {
									turnClamps.push(event);
								},
							},
						};
			for (const guard of options.worldGuards ?? []) {
				const guardStart = performance.now();
				try {
					const guardOutcome = guard.onAfterAssistantTurn({
						storyId: options.storyId,
						nodeId: node.id,
						parentNodeId: userNode.id,
						raw: finalText,
						ports: guardPorts,
					});
					turnHooksAll.push({
						extension: "world.schemaAndGuard",
						plugin: guardOutcome.plugin,
						hook: "onAfterAssistantTurn",
						durationMs: guardOutcome.durationMs,
						outcome: guardOutcome.outcome,
						reason: guardOutcome.reason,
					});
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					turnHooksAll.push({
						extension: "world.schemaAndGuard",
						plugin: guard.pluginId,
						hook: "onAfterAssistantTurn",
						durationMs: Math.max(0, Math.round(performance.now() - guardStart)),
						outcome: "timeout",
						reason: `规则守卫执行失败：${message}`,
					});
				}
			}
			const hookHandledToolNames = new Set<string>();
			const hookToolTraces: FloorCommitHookToolTrace[] = [];
			let acceptedImages = 0;
			const rejectedImages: string[] = [];
			for (const commitHook of options.turnCommitHooks ?? []) {
				const hookOutcome = commitHook.onFloorCommit?.({
					storyId: options.storyId,
					userNodeId: userNode.id,
					assistantNodeId: node.id,
					raw: finalText,
					ports,
					toolCalls: turn.toolCalls,
					writesLedger,
				});
				if (!hookOutcome) continue;
				for (const name of hookOutcome.handledToolNames ?? [])
					hookHandledToolNames.add(name);
				for (const toolTrace of hookOutcome.toolTraces ?? []) {
					hookHandledToolNames.add(toolTrace.name);
					hookToolTraces.push(toolTrace);
				}
				if (hookOutcome.images) {
					acceptedImages += hookOutcome.images.accepted;
					rejectedImages.push(...hookOutcome.images.rejected);
				}
			}
			const imageResult = {
				accepted: acceptedImages,
				rejected: rejectedImages,
			};
			guidance?.close();
			const runTrace = finishRunWithTrace(
				ports.turns,
				runId,
				"completed",
				node.id,
			);
			const trace: TurnTrace = {
				storyId: options.storyId,
				nodeId: node.id,
				parentNodeId: userNode.id,
				templateId: options.template.id,
				turnMode: resolved.mode,
				...(planTrace === null ? {} : { plan: planTrace }),
				profile,
				rerollReason,
				createdAt: node.createdAt,
				context: contextTrace,
				layout: detectContextLayout(options.template),
				segmentOrder: contextTrace.entries.map((entry) => entry.segmentId),
				llm: {
					role: "writer",
					model: result.model,
					channel: result.channel,
					stopReason: result.stopReason,
					finishReason: result.finishReason,
					truncations,
					usage: turn.usage,
					attempts: turn.attempts,
					rounds: turn.modelRounds,
					cached: turn.cached,
					...(result.droppedParams !== undefined &&
					result.droppedParams.length > 0
						? { droppedParams: result.droppedParams }
						: {}),
				},
				cache: buildTurnCacheTrace(ports, userNode, turn.usage, compiled.cache),
				tools: {
					transport,
					rounds: turn.rounds,
					maxRounds: resolved.maxReadRounds,
					capped: turn.capped,
					calls: [
						...turn.calls
							.filter((call) => !hookHandledToolNames.has(call.name))
							.map((call) => ({
								name: call.name,
								ok: call.ok,
								error: call.error,
								permission: call.permission,
							})),
						...hookToolTraces,
					],
					rejected: turn.rejected.map((rejection) => ({
						name: rejection.name,
						reason: rejection.reason,
					})),
				},
				images: {
					accepted: imageResult.accepted,
					rejected: imageResult.rejected,
				},
				structured: {
					mode: structured.mode,
					acceptedStateUpdates: savedDiffs.length,
					acceptedNotes: structured.notes.length,
					issues: [...structured.issues, ...gatewayIssues],
				},
				timing: {
					firstTokenMs: turn.firstTokenMs,
					durationMs: completedAt - startedAt,
				},
				deep:
					deepTurn === null
						? null
						: {
								maxToolCalls: deepTurn.maxToolCalls,
								maxDurationMs: deepTurn.maxDurationMs,
								toolCallCount: deepTurn.toolCallCount,
								durationMs: deepTurn.durationMs,
								stopReason: deepTurn.stopReason,
								commit: draft?.commitMethod ?? "none",
								drift: completion.drift,
								contextOmitted: deepTurn.contextOmitted ?? undefined,
							},
				run: runTrace,
				...(turnHooksAll.length === 0 ? {} : { hooks: turnHooksAll }),
				...(turnClamps.length === 0 ? {} : { ledgerClamps: turnClamps }),
			};
			ports.turns.saveTurnTrace(trace);
			const resolvedUsage = resolveLlmUsageTokens(turn.usage, {
				promptTokens: Math.max(
					contextTrace.totalTokens,
					estimateLlmMessagesTokens(messages),
				),
				completionTokens: estimateLlmOutputTokens(finalText, result.reasoning),
			});
			const writerCalls = turn.cached
				? 0
				: Math.max(1, turn.modelRounds, turn.attempts);
			const defaultModel = result.model || options.model || "unknown";
			ports.usage.recordLlmUsage({
				createdAt: node.createdAt,
				role: "writer",
				source: "turn",
				mode: planTrace !== null ? "plan" : resolved.mode,
				model: defaultModel,
				channel: result.channel,
				calls: writerCalls,
				promptTokens: resolvedUsage.promptTokens,
				completionTokens: resolvedUsage.completionTokens,
				totalTokens: resolvedUsage.totalTokens,
				cachedTokens: resolvedUsage.cachedTokens,
				firstTokenMs: turn.firstTokenMs,
				durationMs: Math.max(0, completedAt - startedAt),
				estimated: resolvedUsage.estimated,
				sourceRef: `trace:${node.id}`,
			});
			if (planTrace !== null && !planTrace.prepared) {
				for (const [i, phase] of planTrace.phases.entries()) {
					const promptTokens = phase.promptTokens ?? 0;
					const completionTokens = phase.completionTokens ?? 0;
					const calls = phase.calls ?? 1;
					if (calls === 0 && promptTokens === 0 && completionTokens === 0)
						continue;
					ports.usage.recordLlmUsage({
						createdAt: node.createdAt,
						role: "planner",
						source: "plan_phase",
						mode: null,
						model: phase.model ?? defaultModel,
						channel: phase.channel ?? result.channel,
						calls,
						promptTokens,
						completionTokens,
						totalTokens: promptTokens + completionTokens,
						cachedTokens: phase.cachedTokens ?? null,
						firstTokenMs: null,
						durationMs: Math.max(0, Math.round(phase.durationMs)),
						estimated: false,
						sourceRef: `plan_phase:${node.id}:${i}`,
					});
				}
			}
			clearQueuedContextReinjects(ports.stories, options.storyId);
			return {
				userNode,
				node,
				stateDiffs: savedDiffs,
				plotNotes,
				structured,
				blocks,
				reasoning: result.reasoning,
				trace,
			};
		});
		for (const hook of options.afterTurnHooks ?? []) {
			await hook.onAfterTurn({
				storyId: options.storyId,
				userNodeId: userNode.id,
				assistantNodeId: committed.node.id,
				raw: finalText,
			});
		}
		return committed;
	} catch (error) {
		failDeepTurnRun(options.store, runId, guidance, "failed", {
			message: describeTurnRunError(error),
		});
		throw error;
	}
}

/**
 * 重新生成一条助手回复：以原回复的父用户楼层为输入，
 * 在父节点下新建助手兄弟节点并把 head 移过去；旧回复与旧 Trace 保持不变。
 */
export async function regenerateAssistantTurn(
	options: RegenerateAssistantTurnOptions & TurnExternalToolOptions,
): Promise<ChatTurnResult> {
	const { storyId, assistantNodeId } = options;
	if (!options.store.getStory(storyId))
		throw new Error(`故事不存在：${storyId}`);
	const n = options.store.getNode(assistantNodeId);
	if (!n) throw new Error(`助手楼层不存在：${assistantNodeId}`);
	if (n.storyId !== storyId)
		throw new Error(`助手楼层 ${n.id} 属于另一个故事 ${n.storyId}`);
	if (n.role !== "assistant")
		throw new Error(`只能重新生成助手楼层：${n.id} 的角色是 ${n.role}`);
	if (n.parentId === null) throw new Error(`助手楼层没有父用户楼层：${n.id}`);
	return generateAssistantTurn({
		...options,
		userNodeId: n.parentId,
		swipeFromNodeId: n.id,
	});
}
