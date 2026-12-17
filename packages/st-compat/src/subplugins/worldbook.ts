import {
	type CompiledTurnIR,
	HookBudgetExceededError,
	type JsonObject,
	type LlmMessage,
	type StoryExtensionPluginFactory,
	type StorySlotRequest,
	type StoryStore,
	type TransportRewriterResult,
	createTokenEstimator,
	insertHistoryPrompts,
	isHistoryFloor,
	isJsonObject,
	readCharacterDepthPrompt,
	serializeCompiledTurnIR,
	toPromptMessage,
} from "@dramaticer/core";
import { ST_CHAT_HEADER_KV_KEY } from "../chat-import.js";
import { parsePresetJson } from "../preset.js";
import { readStAuthorNote } from "../st-content/author-note.js";
import { ST_REGEX_PLACEMENT } from "../st-content/regex.js";
import {
	EMPTY_ST_WORLD_INFO_TIMED_EFFECTS,
	ST_WORLD_INFO_POSITION,
	type StWorldInfoActivation,
	type StWorldInfoTimedEffectsState,
	activateStWorldInfo,
	parseTimedEffectsState,
	serializeTimedEffectsState,
} from "../st-content/world-info-activation.js";
import type { StWorldInfo, StWorldInfoEntry } from "../world-info.js";
import {
	ST_PRESET_RAW_KV_KEY,
	readArchivedCardRegexScripts,
	readArchivedWorldBooks,
} from "./importer.js";
import { readArchivedCardFields } from "./st-card-fields.js";
import {
	type StEjsTurnMessage,
	type StEjsTurnSession,
	buildEjsTurnMessages,
	createStEjsTurnSession,
	registerStCardEjsSlotIfLeader,
	renderOptionalEjsContent,
} from "./st-ejs-plugin.js";
import {
	createStStoryMacroRuntime,
	readStStoryMacroState,
	writeStStoryMacroState,
} from "./story-macros.js";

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

interface WorldbookInjectionAnchors {
	readonly characterPrompt: string | null;
	readonly authorNote: string | null;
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

function saveOutletsForNode(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	outlets: Readonly<Record<string, readonly string[]>>,
): void {
	const targetNodeId = nodeId ?? store.getHead(storyId)?.id;
	if (targetNodeId === null || targetNodeId === undefined) return;
	const state = readStStoryMacroState(store, storyId, targetNodeId);
	const flattened: Record<string, string> = {};
	for (const [name, contents] of Object.entries(outlets)) {
		flattened[name] = contents.join("\n");
	}
	writeStStoryMacroState(store, storyId, targetNodeId, {
		...state,
		outlets: flattened,
	});
}

function readWorldbookRegexScripts(store: StoryStore, storyId: string) {
	const rawPreset = store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY);
	const presetScripts = isJsonObject(rawPreset)
		? parsePresetJson(JSON.stringify(rawPreset)).regexScripts
		: [];
	return [
		...readArchivedCardRegexScripts(store, storyId),
		...presetScripts,
	].filter((script) => script.placement.includes(ST_REGEX_PLACEMENT.worldInfo));
}

function readAuthorNoteAnchor(
	store: StoryStore,
	storyId: string,
): string | null {
	const raw = store.getStoryValue(storyId, ST_CHAT_HEADER_KV_KEY);
	return readStAuthorNote(raw ?? undefined)?.text ?? null;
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

function applyWorldbookToCompiledIR(
	baseIR: CompiledTurnIR,
	prepared: PreparedWorldbookTurn,
	anchors: WorldbookInjectionAnchors,
): TransportRewriterResult {
	const messages = [...serializeCompiledTurnIR(baseIR)];
	let historyStart = baseIR.coldPrefix.length + baseIR.chapterArchives.length;
	if (prepared.timedOut || prepared.activation === null) {
		return {
			messages,
			history: { start: historyStart, blocks: baseIR.historyBlocks },
			degraded: baseIR.cache.degraded,
			degradationReason: prepared.timedOut
				? "兼容世界书槽位超时跳过，已保留原生编译序列"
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

	const nextMessages: LlmMessage[] = messages;
	const hasDynamicPrefixMutation = baseIR.cache.degraded;
	const { blocks, breakFloor: depthBreak } = insertHistoryPrompts(
		baseIR.historyBlocks,
		activation.depth
			.map((group, index) => ({
				id: `worldbook:${index}`,
				depth: group.depth,
				order: index,
				message: { role: group.role, content: group.contents.join("\n") },
			}))
			.filter((item) => item.message.content.length > 0),
	);
	const hasDepthInjection = depthBreak !== null;
	if (hasDepthInjection) {
		nextMessages.splice(
			historyStart,
			historyCount,
			...blocks.map(toPromptMessage),
		);
		recordBreak(depthBreak);
	}

	let hasAnchorInjection = false;
	const injectAnchor = (
		contents: readonly string[],
		anchorText: string | null,
		side: "before" | "after",
		fallbackIndex: number,
	): void => {
		const content = contents.join("\n");
		if (content.length === 0) return;
		let index = fallbackIndex;
		if (anchorText !== null && anchorText.length > 0) {
			const anchorIndex = nextMessages.findIndex((message) =>
				message.content.includes(anchorText),
			);
			if (anchorIndex >= 0) {
				index = side === "before" ? anchorIndex : anchorIndex + 1;
			}
		}
		index = Math.max(0, Math.min(index, nextMessages.length));
		const message = { role: "system" as const, content };
		nextMessages.splice(index, 0, message);
		if (index <= historyStart) historyStart++;
		else if (index < historyStart + blocks.length) {
			blocks.splice(index - historyStart, 0, {
				...message,
				kind: "insertion",
				nodeId: `insertion:anchor:${index}`,
			});
		}
		hasAnchorInjection = true;
		recordBreak(1);
	};

	injectAnchor(activation.extensionTop, null, "before", 0);
	injectAnchor(
		activation.after,
		anchors.characterPrompt,
		"after",
		Math.min(historyStart, nextMessages.length),
	);
	injectAnchor(
		activation.extensionBottom,
		baseIR.coldPrefix.at(-1)?.content ?? null,
		"after",
		0,
	);
	injectAnchor(
		activation.authorNoteTop,
		anchors.authorNote,
		"before",
		historyStart,
	);
	injectAnchor(
		activation.authorNoteBottom,
		anchors.authorNote,
		"after",
		Math.min(historyStart + blocks.length, nextMessages.length),
	);

	const degraded =
		hasDepthInjection || hasAnchorInjection || hasDynamicPrefixMutation;
	return {
		messages: Object.freeze(nextMessages),
		history: { start: historyStart, blocks },
		degraded,
		degradationReason: degraded
			? hasDepthInjection || hasAnchorInjection
				? "兼容世界书按 ST 八位置锚点与深度动态插入"
				: (baseIR.cache.degradationReason ?? "兼容世界书动态前缀改写")
			: "兼容世界书静态追加未破坏冷前缀",
		breakFloor: degraded ? breakFloor : null,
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
			registerStCardEjsSlotIfLeader(ctx, ST_WORLDBOOK_PLUGIN_ID);
			const estimator = createTokenEstimator();
			const preparedByNode = new Map<string, PreparedWorldbookTurn>();
			const preparedPromiseByNode = new Map<
				string,
				Promise<PreparedWorldbookTurn>
			>();
			const startedPrepKeys = new Set<string>();
			let lastPreparedKey: string | null = null;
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
				readonly ejsMessages: readonly StEjsTurnMessage[];
				readonly worlds: readonly StWorldInfo[];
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
						worlds: [],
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

				const ejsMessages = buildEjsTurnMessages(store, nodeId);
				const scanMessages = [...ejsMessages]
					.reverse()
					.map((entry) => entry.content);
				const settings = store.getStorySettings(storyId);
				const card = readArchivedCardFields(store, storyId);
				const macroRuntime = createStStoryMacroRuntime(store, storyId, nodeId, {
					characterPrompt: ctx.characterPrompt,
					persona: settings.persona || ctx.persona,
				});
				const regexScripts = readWorldbookRegexScripts(store, storyId);

				const timedEffects = readTimedEffectsByBranch(store, storyId, nodeId);
				const activation = activateStWorldInfo({
					worlds,
					messages: scanMessages,
					chatLength: ejsMessages.length,
					settings: {
						recursive: true,
						estimateTokens: estimator,
						budgetTokens: Math.max(
							800,
							Math.floor((budgetTokens ?? 4096) * 0.5),
						),
					},
					globalScanData: {
						personaDescription: settings.persona || ctx.persona || "",
						characterDescription:
							card?.description || settings.characterPrompt || "",
						characterPersonality: card?.personality ?? "",
						characterDepthPrompt:
							readCharacterDepthPrompt(store, storyId)?.message.content ?? "",
						scenario: card?.scenario ?? "",
						creatorNotes: card?.creatorNotes ?? "",
					},
					timedEffects,
					deadline,
					substitute: macroRuntime.engine.substitute,
					regex:
						regexScripts.length > 0
							? {
									scripts: regexScripts,
									substitute: macroRuntime.engine.substitute,
								}
							: undefined,
				});
				if (macroRuntime.engine.getFuelStats().totalExpansions > 0) {
					macroRuntime.persist();
				}

				return {
					activation,
					constantKeys,
					entryNameByKey,
					ejsMessages,
					worlds,
				};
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
					if (
						entry.position !== ST_WORLD_INFO_POSITION.before ||
						entry.content.trim().length === 0
					) {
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
				saveOutletsForNode(store, storyId, nodeId, activation.outlets);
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

				const {
					activation,
					constantKeys,
					entryNameByKey,
					ejsMessages,
					worlds,
				} = runSyncActivation(request.nodeId, request.budgetTokens, deadline);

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

				let ejsSession: StEjsTurnSession | null = null;
				const ensureEjsRuntime = () => {
					if (ejsSession === null) {
						ejsSession = createStEjsTurnSession({
							store,
							storyId,
							nodeId: request.nodeId,
							messages: ejsMessages,
							worlds,
							budget: request.budget,
						});
					}
					return ejsSession.runtime;
				};

				try {
					const constantEntries: PreparedWorldbookEntry[] = [];
					const dynamicEntries: PreparedWorldbookEntry[] = [];
					for (const entry of activation.entries) {
						if (entry.position !== ST_WORLD_INFO_POSITION.before) {
							continue;
						}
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

					const evaluateList = async (
						contents: readonly string[],
						source: string,
					): Promise<string[]> => {
						const rendered: string[] = [];
						for (let index = 0; index < contents.length; index += 1) {
							rendered.push(
								await renderOptionalEjsContent(
									contents[index] ?? "",
									ensureEjsRuntime,
									`${source}:${index}`,
									request.budget,
								),
							);
						}
						return rendered;
					};
					const evaluatedOutlets: Record<string, string[]> = {};
					for (const [name, contents] of Object.entries(activation.outlets)) {
						evaluatedOutlets[name] = await evaluateList(
							contents,
							`st-worldbook:outlet:${name}`,
						);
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
						authorNoteTop: await evaluateList(
							activation.authorNoteTop,
							"st-worldbook:author-note-top",
						),
						authorNoteBottom: await evaluateList(
							activation.authorNoteBottom,
							"st-worldbook:author-note-bottom",
						),
						extensionTop: await evaluateList(
							activation.extensionTop,
							"st-worldbook:extension-top",
						),
						extensionBottom: await evaluateList(
							activation.extensionBottom,
							"st-worldbook:extension-bottom",
						),
						depth: evaluatedDepth,
						outlets: evaluatedOutlets,
					};
					if (request.nodeId !== null) {
						activationEffectsByUserNode.set(cacheKey, activation.timedEffects);
					}
					saveOutletsForNode(
						store,
						storyId,
						request.nodeId,
						finalActivation.outlets,
					);

					const prepared: PreparedWorldbookTurn = {
						timedOut: false,
						activation: finalActivation,
						constantEntries,
						dynamicEntries,
					};
					preparedByNode.set(cacheKey, prepared);
					return prepared;
				} finally {
					if (ejsSession !== null) {
						await (ejsSession as StEjsTurnSession).dispose();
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
					lastPreparedKey = cacheKey;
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
					const lastBlock = baseIR.historyBlocks.findLast(isHistoryFloor);
					const nodeId = lastBlock?.nodeId ?? null;
					const key = `${storyId}:${nodeId ?? "-"}`;
					let prepared =
						preparedByNode.get(key) ??
						(lastPreparedKey !== null
							? preparedByNode.get(lastPreparedKey)
							: undefined);
					if (prepared === undefined) {
						const headNodeId = store.getHead(storyId)?.id ?? null;
						const fallbackNodeId = headNodeId ?? nodeId;
						const fallbackKey = `${storyId}:${fallbackNodeId ?? "-"}`;
						prepared = preparedByNode.get(fallbackKey);
						if (prepared === undefined) {
							if (
								startedPrepKeys.has(key) ||
								startedPrepKeys.has(fallbackKey)
							) {
								prepared = {
									timedOut: true,
									activation: null,
									constantEntries: [],
									dynamicEntries: [],
								};
							} else if (
								fallbackNodeId !== null &&
								!fallbackNodeId.startsWith("stage-msg-")
							) {
								prepared = prepareSyncFallbackForNode(fallbackNodeId);
								preparedByNode.set(fallbackKey, prepared);
							} else {
								prepared = {
									timedOut: false,
									activation: null,
									constantEntries: [],
									dynamicEntries: [],
								};
							}
						}
					}
					return applyWorldbookToCompiledIR(baseIR, prepared, {
						characterPrompt: ctx.characterPrompt,
						authorNote: readAuthorNoteAnchor(store, storyId),
					});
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
