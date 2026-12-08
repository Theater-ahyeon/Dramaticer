import {
	type CompiledTurnIR,
	HookBudgetExceededError,
	type JsonObject,
	type LlmMessage,
	type StoryExtensionPluginFactory,
	type StorySlotRequest,
	type StoryStore,
	type TransportRewriterResult,
	buildReadOnlyNativeProjection,
	createTokenEstimator,
	isJsonObject,
	serializeCompiledTurnIR,
} from "@dramaticer/core";
import { createStMacroEngine } from "../st-content/macros.js";
import {
	EMPTY_ST_WORLD_INFO_TIMED_EFFECTS,
	type StWorldInfoActivation,
	type StWorldInfoTimedEffectsState,
	activateStWorldInfo,
	injectStWorldInfoDepthMessages,
	parseTimedEffectsState,
	serializeTimedEffectsState,
} from "../st-content/world-info-activation.js";
import {
	StEjsRuntime,
	type StEjsSandbox,
	createStEjsSandbox,
} from "../st-ejs/index.js";
import type { StWorldInfo, StWorldInfoEntry } from "../world-info.js";
import { readArchivedWorldBooks } from "./importer.js";
import { resolveStoryUserName } from "./persona-name.js";

export const ST_WORLDBOOK_PLUGIN_ID = "compat.st-worldbook";
export const ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY =
	"compat.st.worldbook.timed_effects";

const MAX_TIMED_EFFECT_NODES = 128;

interface PreparedWorldbookEntry {
	readonly sourceKey: string;
	readonly name: string;
	readonly content: string;
}

interface PreparedWorldbookTurn {
	readonly timedOut: boolean;
	readonly activation: StWorldInfoActivation | null;
	readonly constantEntries: readonly PreparedWorldbookEntry[];
	readonly dynamicEntries: readonly PreparedWorldbookEntry[];
}

function readTimedEffectsByBranch(
	store: Pick<StoryStore, "getStoryValue" | "getPathToNode">,
	storyId: string,
	nodeId: string | null,
): StWorldInfoTimedEffectsState {
	const raw = store.getStoryValue(storyId, ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY);
	if (!isJsonObject(raw) || nodeId === null) {
		return EMPTY_ST_WORLD_INFO_TIMED_EFFECTS;
	}
	const path = [...store.getPathToNode(nodeId)].reverse();
	for (const node of path) {
		const candidate = raw[node.id];
		if (candidate !== undefined) {
			return parseTimedEffectsState(candidate);
		}
	}
	return EMPTY_ST_WORLD_INFO_TIMED_EFFECTS;
}

function saveTimedEffectsForNode(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	nodeId: string,
	timedEffects: StWorldInfoTimedEffectsState,
): void {
	const raw = store.getStoryValue(storyId, ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY);
	const next: JsonObject = {};
	if (isJsonObject(raw)) {
		const entries = Object.entries(raw);
		const sliceStart = Math.max(
			0,
			entries.length - (MAX_TIMED_EFFECT_NODES - 1),
		);
		for (let i = sliceStart; i < entries.length; i += 1) {
			const entry = entries[i];
			if (entry !== undefined && entry[1] !== undefined) {
				next[entry[0]] = entry[1];
			}
		}
	}
	next[nodeId] = serializeTimedEffectsState(timedEffects);
	store.setStoryValue(storyId, ST_WORLDBOOK_TIMED_EFFECTS_KV_KEY, next);
}

function buildFallbackWorldInfoFromLore(
	store: StoryStore,
	storyId: string,
): StWorldInfo[] {
	const loreEntries = store.listLoreEntries(storyId);
	if (loreEntries.length === 0) return [];
	const entries: StWorldInfoEntry[] = loreEntries.map((entry, idx) => ({
		sourceKey: entry.id,
		uid: idx + 1,
		keys: [...entry.keywords],
		secondaryKeys: [],
		comment: entry.name,
		content: entry.content,
		constant: entry.constant,
		selective: false,
		selectiveLogic: 0,
		insertionOrder: 100 + idx,
		position: entry.constant ? 0 : 4,
		depth: 4,
		probability: 100,
		useProbability: false,
		disabled: false,
		excludeRecursion: false,
		preventRecursion: false,
		delayUntilRecursion: false,
		group: null,
		groupOverride: null,
		groupWeight: null,
		scanDepth: null,
		caseSensitive: false,
		matchWholeWords: false,
		useGroupScoring: false,
		automationId: null,
		role: 0,
		sticky: null,
		cooldown: null,
		delay: null,
		displayIndex: idx,
		vectorized: false,
		ignoreBudget: false,
		outletName: null,
		triggers: null,
		matchPersonaDescription: false,
		matchCharacterDescription: false,
		matchCharacterPersonality: false,
		matchCharacterDepthPrompt: false,
		matchScenario: false,
		matchCreatorNotes: false,
		extensions: null,
		raw: {},
	}));
	return [
		{
			name: "fallback-lore",
			entries,
			originalData: null,
			raw: {},
		},
	];
}

async function renderOptionalEjsContent(
	text: string,
	ensureEjsRuntime: () => StEjsRuntime,
	source: string,
	budget: StorySlotRequest["budget"],
): Promise<string> {
	if (!text.includes("<%")) return text;
	if (budget !== undefined && budget.remainingMs() <= 0) {
		budget.recordTemplate({
			source,
			durationMs: 0,
			outcome: "timeout",
			reason: "槽位剩余时间不足，跳过模板求值",
			functions: [],
		});
		return "";
	}
	const ejsRuntime = ensureEjsRuntime();
	try {
		if (budget !== undefined) {
			return await ejsRuntime.render(text, { source, budget });
		}
		return await ejsRuntime.render(text, { source });
	} catch {
		return text;
	}
}

interface EjsTurnMessage {
	readonly role: "system" | "user" | "assistant";
	readonly content: string;
}

function buildEjsRuntimeForTurn(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	messages: readonly EjsTurnMessage[],
): StEjsRuntime | null {
	const snapshot = nodeId === null ? {} : store.getStateSnapshot(nodeId).state;
	const mvuRaw =
		isJsonObject(snapshot) && isJsonObject(snapshot.mvu) ? snapshot.mvu : {};
	const nativeProj = buildReadOnlyNativeProjection(store, storyId, nodeId);
	return new StEjsRuntime({
		preparation: true,
		variables: {
			initial: {
				...mvuRaw,
				$native: nativeProj,
			},
		},
		messages: messages.map((msg, idx) => ({
			id: idx,
			role: msg.role,
			content: msg.content,
		})),
	});
}

function applyWorldbookToCompiledIR(
	baseIR: CompiledTurnIR,
	prepared: PreparedWorldbookTurn,
): TransportRewriterResult {
	const messages = [...serializeCompiledTurnIR(baseIR)];
	if (prepared.timedOut || prepared.activation === null) {
		return {
			messages,
			degraded: true,
			degradationReason: prepared.timedOut
				? "兼容世界书槽位超时跳过，已保留正文与原生安全序列"
				: "兼容世界书未命中激活条目",
			breakFloor: baseIR.cache.breakFloor,
		};
	}

	const activation = prepared.activation;
	const historyCount = baseIR.historyBlocks.length;
	let breakFloor: number | null = baseIR.cache.breakFloor;
	const recordBreak = (floor: number): void => {
		breakFloor = breakFloor === null ? floor : Math.min(breakFloor, floor);
	};

	const nextMessages: LlmMessage[] = [...messages];

	// 将 depth (atDepth) 条目精确插入历史区对应倒数深度
	if (activation.depth.length > 0) {
		const historyStart =
			baseIR.coldPrefix.length + baseIR.chapterArchives.length;
		const historySlice = nextMessages.slice(
			historyStart,
			historyStart + historyCount,
		);
		const injectedHistory = injectStWorldInfoDepthMessages(
			historySlice.map((m) => ({
				role:
					m.role === "system" || m.role === "user" || m.role === "assistant"
						? m.role
						: "system",
				content: m.content,
			})),
			activation.depth,
		);
		nextMessages.splice(
			historyStart,
			historyCount,
			...injectedHistory.map((m) => ({ role: m.role, content: m.content })),
		);
		for (const group of activation.depth) {
			if (historyCount > 0) {
				recordBreak(Math.max(1, historyCount - group.depth + 1));
			} else {
				recordBreak(1);
			}
		}
	} else if (prepared.dynamicEntries.length > 0 && breakFloor === null) {
		recordBreak(historyCount > 0 ? historyCount : 1);
	}

	return {
		messages: Object.freeze(nextMessages),
		degraded: true,
		degradationReason: "兼容世界书按 ST 位置与深度（atDepth）动态插入",
		breakFloor,
	};
}

/**
 * 兼容世界书子插件（`compat.st-worldbook`，故事级 / 默认关 / 仅与 `native.world-codex` 互斥）：
 * - 在 `context.slot` (`lore`) 下受 `TurnHookBudget` 保护执行 ST 世界书递归扫描 + EJS 求值；
 * - 通过 `StoryTransportRewriterContribution(order=200)` 执行 `before` / `after` / `atDepth` 注入与 `breakFloor` 归因；
 * - 回合落盘后将 `timedEffects`（sticky/cooldown/delay）按 `nodeId` 持久化至 `story_kv`。
 */
export function createStWorldbookPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_WORLDBOOK_PLUGIN_ID,
		apply(ctx) {
			const { store, storyId } = ctx;
			const estimator = createTokenEstimator();
			const preparedByNode = new Map<string, PreparedWorldbookTurn>();
			const preparedPromiseByNode = new Map<
				string,
				Promise<PreparedWorldbookTurn>
			>();
			const startedPrepKeys = new Set<string>();
			const activationEffectsByUserNode = new Map<
				string,
				StWorldInfoTimedEffectsState
			>();

			type WorldbookSlotKind = "lore" | "lore_constant" | "lore_dynamic";

			const buildSlotContent = (
				prepared: PreparedWorldbookTurn,
				slotKind: WorldbookSlotKind,
			) => {
				if (prepared.timedOut || prepared.activation === null) {
					return null;
				}
				const selected =
					slotKind === "lore_constant"
						? prepared.constantEntries
						: slotKind === "lore_dynamic"
							? prepared.dynamicEntries
							: [...prepared.constantEntries, ...prepared.dynamicEntries];
				if (selected.length === 0) {
					return null;
				}
				const content = selected.map((entry) => entry.content).join("\n");
				const source =
					slotKind === "lore_constant"
						? `compat.st-worldbook:常驻 ${selected.length} 条`
						: slotKind === "lore_dynamic"
							? `compat.st-worldbook:触发 ${selected.length} 条`
							: `compat.st-worldbook:激活 ${selected.length} 条`;
				return {
					messages: [{ role: "system" as const, content }],
					source,
					items: selected.map((entry) => ({
						label: entry.name,
						tokens: estimator(entry.content),
						source: {
							kind: "lore" as const,
							id: entry.sourceKey,
							name: entry.name,
						},
					})),
				};
			};

			const runSyncActivation = (
				nodeId: string | null,
				budgetTokens: number | undefined,
				deadline: number | undefined,
			): {
				readonly activation: StWorldInfoActivation | null;
				readonly constantKeys: ReadonlySet<string>;
				readonly entryNameByKey: ReadonlyMap<string, string>;
				readonly ejsMessages: readonly EjsTurnMessage[];
			} => {
				const archived = readArchivedWorldBooks(store, storyId);
				const worlds =
					archived.length > 0
						? archived
						: buildFallbackWorldInfoFromLore(store, storyId);
				if (worlds.length === 0) {
					return {
						activation: null,
						constantKeys: new Set(),
						entryNameByKey: new Map(),
						ejsMessages: [],
					};
				}

				const constantKeys = new Set<string>();
				const entryNameByKey = new Map<string, string>();
				for (const world of worlds) {
					for (const entry of world.entries) {
						if (entry.constant) constantKeys.add(entry.sourceKey);
						const label =
							entry.comment.trim() || entry.keys[0]?.trim() || entry.sourceKey;
						entryNameByKey.set(entry.sourceKey, label);
					}
				}

				const path = nodeId === null ? [] : store.getPathToNode(nodeId);
				const scanMessages = [...path].reverse().map((node) => node.raw);
				const ejsMessages: EjsTurnMessage[] = path.map((node) => ({
					role:
						node.role === "system" ||
						node.role === "user" ||
						node.role === "assistant"
							? node.role
							: "assistant",
					content: node.raw,
				}));
				const settings = store.getStorySettings(storyId);
				const macroEngine = createStMacroEngine({
					char: settings.cardName ?? "角色",
					user: resolveStoryUserName(store, storyId, "玩家"),
					maxMacroRecursionDepth: 8,
					maxMacroExpansions: 200,
				});

				const timedEffects = readTimedEffectsByBranch(store, storyId, nodeId);
				const activation = activateStWorldInfo({
					worlds,
					messages: scanMessages,
					chatLength: path.length,
					settings: {
						recursive: true,
						estimateTokens: estimator,
						budgetTokens: Math.max(
							800,
							Math.floor((budgetTokens ?? 4096) * 0.5),
						),
					},
					timedEffects,
					deadline,
					substitute: macroEngine.substitute,
				});

				return { activation, constantKeys, entryNameByKey, ejsMessages };
			};

			const prepareSyncFallbackForNode = (
				nodeId: string,
			): PreparedWorldbookTurn => {
				const cacheKey = `${storyId}:${nodeId}`;
				const { activation, constantKeys, entryNameByKey } = runSyncActivation(
					nodeId,
					undefined,
					undefined,
				);
				if (activation === null) {
					return {
						timedOut: false,
						activation: null,
						constantEntries: [],
						dynamicEntries: [],
					};
				}
				const constantEntries: PreparedWorldbookEntry[] = [];
				const dynamicEntries: PreparedWorldbookEntry[] = [];
				for (const entry of activation.entries) {
					if (entry.position === 4 || entry.content.trim().length === 0) {
						continue;
					}
					const preparedEntry: PreparedWorldbookEntry = {
						sourceKey: entry.sourceKey,
						name: entryNameByKey.get(entry.sourceKey) ?? entry.sourceKey,
						content: entry.content,
					};
					if (constantKeys.has(entry.sourceKey)) {
						constantEntries.push(preparedEntry);
					} else {
						dynamicEntries.push(preparedEntry);
					}
				}
				activationEffectsByUserNode.set(cacheKey, activation.timedEffects);
				return {
					timedOut: false,
					activation,
					constantEntries,
					dynamicEntries,
				};
			};

			const computePreparedWorldbookTurn = async (
				request: StorySlotRequest,
				cacheKey: string,
			): Promise<PreparedWorldbookTurn> => {
				const remainingBudget = request.budget?.remainingMs();
				if (remainingBudget !== undefined && remainingBudget <= 0) {
					const skipped: PreparedWorldbookTurn = {
						timedOut: true,
						activation: null,
						constantEntries: [],
						dynamicEntries: [],
					};
					preparedByNode.set(cacheKey, skipped);
					throw new HookBudgetExceededError(
						request.budget?.budgetMs ?? 0,
						"兼容世界书槽位剩余时间不足，已跳过",
					);
				}

				const deadline =
					remainingBudget !== undefined && Number.isFinite(remainingBudget)
						? Date.now() + Math.max(1, remainingBudget - 5)
						: undefined;

				const { activation, constantKeys, entryNameByKey, ejsMessages } =
					runSyncActivation(request.nodeId, request.budgetTokens, deadline);

				if (activation === null) {
					const empty: PreparedWorldbookTurn = {
						timedOut: false,
						activation: null,
						constantEntries: [],
						dynamicEntries: [],
					};
					preparedByNode.set(cacheKey, empty);
					return empty;
				}

				if (activation.deadlineExceeded) {
					const timedOut: PreparedWorldbookTurn = {
						timedOut: true,
						activation: null,
						constantEntries: [],
						dynamicEntries: [],
					};
					preparedByNode.set(cacheKey, timedOut);
					throw new HookBudgetExceededError(
						request.budget?.budgetMs ?? 0,
						"兼容世界书激活扫描超时，已跳过",
					);
				}

				let ejsRuntime: StEjsRuntime | null = null;
				let ejsSandbox: StEjsSandbox | null = null;
				const ensureEjsRuntime = (): StEjsRuntime => {
					if (ejsRuntime === null) {
						ejsRuntime = buildEjsRuntimeForTurn(
							store,
							storyId,
							request.nodeId,
							ejsMessages,
						);
						if (ejsRuntime !== null && request.budget !== undefined) {
							ejsSandbox = createStEjsSandbox({ runtime: ejsRuntime });
							ejsRuntime.setExecutor(ejsSandbox);
						}
					}
					if (ejsRuntime === null) {
						throw new Error("无法创建 EJS 运行时");
					}
					return ejsRuntime;
				};

				try {
					const constantEntries: PreparedWorldbookEntry[] = [];
					const dynamicEntries: PreparedWorldbookEntry[] = [];
					for (const entry of activation.entries) {
						if (entry.position === 4) continue;
						const rendered = await renderOptionalEjsContent(
							entry.content,
							ensureEjsRuntime,
							`st-worldbook:${entry.sourceKey}`,
							request.budget,
						);
						if (rendered.trim().length === 0) continue;
						const preparedEntry: PreparedWorldbookEntry = {
							sourceKey: entry.sourceKey,
							name: entryNameByKey.get(entry.sourceKey) ?? entry.sourceKey,
							content: rendered,
						};
						if (constantKeys.has(entry.sourceKey)) {
							constantEntries.push(preparedEntry);
						} else {
							dynamicEntries.push(preparedEntry);
						}
					}

					const evaluatedDepth = [];
					for (const group of activation.depth) {
						const contents: string[] = [];
						for (let idx = 0; idx < group.contents.length; idx += 1) {
							const item = group.contents[idx] ?? "";
							contents.push(
								await renderOptionalEjsContent(
									item,
									ensureEjsRuntime,
									`st-worldbook:depth:${group.depth}:${idx}`,
									request.budget,
								),
							);
						}
						evaluatedDepth.push({ ...group, contents });
					}

					const finalActivation: StWorldInfoActivation = {
						...activation,
						depth: evaluatedDepth,
					};
					if (request.nodeId !== null) {
						activationEffectsByUserNode.set(cacheKey, activation.timedEffects);
					}

					const prepared: PreparedWorldbookTurn = {
						timedOut: false,
						activation: finalActivation,
						constantEntries,
						dynamicEntries,
					};
					preparedByNode.set(cacheKey, prepared);
					return prepared;
				} finally {
					if (ejsSandbox !== null) {
						await (ejsSandbox as StEjsSandbox).dispose();
					}
				}
			};

			const runLorePrep = async (
				request: StorySlotRequest,
				slotKind: WorldbookSlotKind,
			) => {
				const cacheKey = `${request.storyId}:${request.nodeId ?? "-"}`;
				let inFlight = preparedPromiseByNode.get(cacheKey);
				if (inFlight === undefined) {
					const existingPrepared = preparedByNode.get(cacheKey);
					if (existingPrepared !== undefined && !existingPrepared.timedOut) {
						return buildSlotContent(existingPrepared, slotKind);
					}
					startedPrepKeys.add(cacheKey);
					inFlight = computePreparedWorldbookTurn(request, cacheKey).finally(
						() => {
							queueMicrotask(() => {
								if (preparedPromiseByNode.get(cacheKey) === inFlight) {
									preparedPromiseByNode.delete(cacheKey);
								}
							});
						},
					);
					preparedPromiseByNode.set(cacheKey, inFlight);
				}
				const prepared = await inFlight;
				return buildSlotContent(prepared, slotKind);
			};

			ctx.registerSlot("lore", {
				packKey: `${ST_WORLDBOOK_PLUGIN_ID}:${storyId}`,
				provide: (request) => runLorePrep(request, "lore"),
			});
			ctx.registerSlot("lore_constant", {
				packKey: `${ST_WORLDBOOK_PLUGIN_ID}:${storyId}:const`,
				provide: (request) => runLorePrep(request, "lore_constant"),
			});
			ctx.registerSlot("lore_dynamic", {
				packKey: `${ST_WORLDBOOK_PLUGIN_ID}:${storyId}:dynamic`,
				provide: (request) => runLorePrep(request, "lore_dynamic"),
			});

			ctx.registerTransportRewriter({
				pluginId: ST_WORLDBOOK_PLUGIN_ID,
				order: 200,
				rewriter(baseIR) {
					const lastBlock =
						baseIR.historyBlocks[baseIR.historyBlocks.length - 1];
					const nodeId = lastBlock?.nodeId ?? null;
					const key = `${storyId}:${nodeId ?? "-"}`;
					let prepared = preparedByNode.get(key);
					if (prepared === undefined) {
						if (startedPrepKeys.has(key)) {
							prepared = {
								timedOut: true,
								activation: null,
								constantEntries: [],
								dynamicEntries: [],
							};
						} else if (nodeId !== null && !nodeId.startsWith("stage-msg-")) {
							prepared = prepareSyncFallbackForNode(nodeId);
							preparedByNode.set(key, prepared);
						} else {
							prepared = {
								timedOut: false,
								activation: null,
								constantEntries: [],
								dynamicEntries: [],
							};
						}
					}
					return applyWorldbookToCompiledIR(baseIR, prepared);
				},
			});

			ctx.registerAfterTurnHook({
				pluginId: ST_WORLDBOOK_PLUGIN_ID,
				onAfterTurn(input) {
					const key = `${input.storyId}:${input.userNodeId}`;
					const effects = activationEffectsByUserNode.get(key);
					if (effects === undefined) return;
					saveTimedEffectsForNode(
						store,
						input.storyId,
						input.assistantNodeId,
						effects,
					);
				},
			});

			ctx.onDispose(() => {
				preparedByNode.clear();
				preparedPromiseByNode.clear();
				startedPrepKeys.clear();
				activationEffectsByUserNode.clear();
			});
		},
	};
}
