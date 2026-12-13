import {
	type ContextSlotContent,
	type JsonObject,
	type StoryExtensionPluginContext,
	type StorySlotRequest,
	type StoryStore,
	type TurnHookBudget,
	buildReadOnlyNativeProjection,
	createTokenEstimator,
	isJsonObject,
} from "@dramaticer/core";
import type { StPreset } from "../preset.js";
import { createStEjsMvuVariableBackend } from "../st-content/ejs-pipeline.js";
import { createStMacroEngine } from "../st-content/macros.js";
import {
	DEFAULT_SANDBOX_BUDGET_MS,
	StEjsRuntime,
	type StEjsSandbox,
	createStEjsSandbox,
} from "../st-ejs/index.js";
import {
	type MvuInitVarSource,
	buildMvuCardInitState,
	isMvuInitVarName,
} from "../st-mvu/initvar.js";
import { type StWorldInfo, parseWorldInfoJson } from "../world-info.js";
import { resolveStoryUserName } from "./persona-name.js";
import {
	CARD_SECTION_SPECS,
	ST_CARD_FIELDS_KV_KEY,
	type StArchivedCardRecord,
	archiveCardPromptFields,
	extractInitVarMetaBlocks,
	hasCardRecordEjs,
	hasStEjsMarkup,
	readArchivedCardFields,
	toEjsCardData,
} from "./st-card-fields.js";

export {
	ST_CARD_FIELDS_KV_KEY,
	type StArchivedCardRecord,
	archiveCardPromptFields,
	extractInitVarMetaBlocks,
	hasStEjsMarkup,
	readArchivedCardFields,
};

const WORLDBOOKS_ARCHIVE_KV_KEY = "compat.st.worldbooks";
const PRESET_RAW_KV_KEY = "st.preset.raw.v1";

export const ST_EJS_LEADER_ORDER: readonly string[] = [
	"compat.st-preset",
	"compat.st-worldbook",
	"compat.st-mvu",
	"compat.st-card-sandbox",
];

export interface StEjsTurnMessage {
	readonly role: "system" | "user" | "assistant";
	readonly content: string;
}

export interface StEjsTurnSession {
	readonly runtime: StEjsRuntime;
	readonly sandbox: StEjsSandbox;
	dispose(): Promise<void>;
}

function renderCardRecordPrompt(record: StArchivedCardRecord): string {
	const parts = [`你扮演的角色：${record.name}`];
	for (const spec of CARD_SECTION_SPECS) {
		const text = record[spec.key].trim();
		if (text.length > 0) {
			parts.push(`${spec.label}：\n${text}`);
		}
	}
	return parts.join("\n\n");
}

function readArchivedWorldsDirect(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StWorldInfo[] {
	const raw = store.getStoryValue(storyId, WORLDBOOKS_ARCHIVE_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const worlds: StWorldInfo[] = [];
	for (const item of raw) {
		if (!isJsonObject(item) || !isJsonObject(item.raw)) continue;
		try {
			const parsed = parseWorldInfoJson(JSON.stringify(item.raw));
			const name =
				typeof item.name === "string" && item.name.trim().length > 0
					? item.name.trim()
					: parsed.name;
			worlds.push({ ...parsed, name });
		} catch {
			// 忽略单个损坏归档世界书，确保其余流程不受影响。
		}
	}
	return worlds;
}

function readFallbackInitMvuState(
	worlds: readonly StWorldInfo[],
	record: StArchivedCardRecord | null,
): JsonObject {
	const entries: MvuInitVarSource[] = [];
	for (const world of worlds) {
		for (const entry of world.entries) {
			const rawName = entry.comment || entry.keys[0] || entry.sourceKey;
			const hasContentTag =
				/^\s*\[initvar\]/im.test(entry.content) ||
				/<initvar>/i.test(entry.content);
			if (!isMvuInitVarName(rawName) && !hasContentTag) continue;
			entries.push({
				name: isMvuInitVarName(rawName) ? rawName : `[initvar] ${rawName}`,
				content: entry.content.replace(/^\s*\[initvar\]\s*/i, ""),
			});
		}
	}
	if (record !== null) {
		for (let i = 0; i < record.initvarMeta.length; i += 1) {
			const metaText = record.initvarMeta[i];
			if (metaText !== undefined) {
				entries.push({ name: `[initvar] meta-${i}`, content: metaText });
			}
		}
	}
	if (
		entries.length === 0 &&
		!(record && /<initvar>/i.test(record.firstMessage))
	) {
		return {};
	}
	try {
		const init = buildMvuCardInitState({
			worldBookEntries: entries,
			firstMessage: record?.firstMessage ?? null,
		});
		return init.state?.data ?? {};
	} catch {
		return {};
	}
}

export function buildEjsTurnMessages(
	store: Pick<StoryStore, "getPathToNode">,
	nodeId: string | null,
): StEjsTurnMessage[] {
	if (nodeId === null) return [];
	const path = store.getPathToNode(nodeId);
	return path.map((node) => ({
		role:
			node.role === "system" ||
			node.role === "user" ||
			node.role === "assistant"
				? node.role
				: "assistant",
		content: node.raw,
	}));
}

export function createStEjsTurnSession(input: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly messages: readonly StEjsTurnMessage[];
	readonly worlds?: readonly StWorldInfo[];
	readonly preset?: StPreset | null;
	readonly budget?: TurnHookBudget;
	/** 仅显式开启干跑时才屏蔽变量写入；默认 `false`，合法写入经受守台账落盘（守 I12/I4）。 */
	readonly preparation?: boolean;
}): StEjsTurnSession {
	const { store, storyId, nodeId, messages } = input;
	const settings = store.getStorySettings(storyId);
	const archivedCard = readArchivedCardFields(store, storyId);
	const worlds = input.worlds ?? readArchivedWorldsDirect(store, storyId);
	const snapshot = nodeId === null ? {} : store.getStateSnapshot(nodeId).state;
	const mvuRaw =
		isJsonObject(snapshot) && isJsonObject(snapshot.mvu)
			? snapshot.mvu
			: readFallbackInitMvuState(worlds, archivedCard);
	const nativeProj = buildReadOnlyNativeProjection(store, storyId, nodeId);
	const preset = input.preset ?? null;
	const presetName = preset === null ? null : preset.name || "current";
	const backend =
		nodeId === null
			? undefined
			: createStEjsMvuVariableBackend({
					store,
					storyId,
					nodeId,
					initial: mvuRaw,
					nativeProjection: nativeProj,
				});

	const runtime = new StEjsRuntime({
		preparation: input.preparation ?? false,
		...(backend === undefined
			? {
					variables: {
						initial: {
							...mvuRaw,
							$native: nativeProj,
						},
					},
				}
			: { backend }),
		messages: messages.map((msg, idx) => ({
			id: idx,
			role: msg.role,
			content: msg.content,
		})),
		worldInfo: {
			worlds,
			currentWorld: worlds[0]?.name ?? null,
			messages: messages.map((msg) => msg.content),
		},
		data: {
			character: toEjsCardData(archivedCard, settings.cardName ?? "角色"),
			presets:
				preset !== null && presetName !== null ? { [presetName]: preset } : {},
			activePreset: presetName,
		},
	});

	const rawRemaining = input.budget?.remainingMs();
	const sandboxBudgetMs =
		rawRemaining !== undefined && Number.isFinite(rawRemaining)
			? Math.max(
					1,
					Math.min(DEFAULT_SANDBOX_BUDGET_MS, Math.floor(rawRemaining)),
				)
			: DEFAULT_SANDBOX_BUDGET_MS;
	const sandbox = createStEjsSandbox({
		runtime,
		budgetMs: sandboxBudgetMs,
		maxIdleWorkers: 1,
	});
	runtime.setExecutor(sandbox);

	return {
		runtime,
		sandbox,
		async dispose(): Promise<void> {
			await sandbox.dispose();
		},
	};
}

export async function renderOptionalEjsContent(
	text: string,
	ensureRuntime: () => StEjsRuntime,
	source: string,
	budget: TurnHookBudget | undefined,
): Promise<string> {
	if (!hasStEjsMarkup(text)) return text;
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
	const ejsRuntime = ensureRuntime();
	try {
		if (budget !== undefined) {
			return await ejsRuntime.render(text, { source, budget });
		}
		return await ejsRuntime.render(text, { source });
	} catch (error) {
		if (
			budget !== undefined &&
			error instanceof Error &&
			error.name === "StEjsSandboxTimeoutError"
		) {
			budget.recordTemplate({
				source,
				durationMs: 0,
				outcome: "timeout",
				reason: error.message,
				functions: [],
			});
			return "";
		}
		return text;
	}
}

export interface StEjsBatchItem {
	readonly id: string;
	readonly text: string;
	readonly source: string;
}

export async function renderOptionalEjsBatch(
	items: readonly StEjsBatchItem[],
	ensureRuntime: () => StEjsRuntime,
	budget: TurnHookBudget | undefined,
): Promise<Map<string, string>> {
	const results = new Map<string, string>();
	const ejsItems: StEjsBatchItem[] = [];
	for (const item of items) {
		if (!hasStEjsMarkup(item.text)) {
			results.set(item.id, item.text);
		} else {
			ejsItems.push(item);
		}
	}
	if (ejsItems.length === 0) return results;

	const hasDefine =
		ejsItems.length > 1 &&
		ejsItems.some((item) => /\bdefine\s*\(/.test(item.text));
	if (hasDefine) {
		const encoded = ejsItems.map((item) =>
			JSON.stringify(item.text)
				.replace(/<%/g, "\\u003c%")
				.replace(/%>/g, "%\\u003e"),
		);
		const batchScript = `<% const __items = [${encoded.join(",")}]; const __out = []; for (let __i = 0; __i < __items.length; __i += 1) { __out.push(await evalTemplate(__items[__i])); } print(JSON.stringify(__out)); %>`;
		const rendered = await renderOptionalEjsContent(
			batchScript,
			ensureRuntime,
			ejsItems[0]?.source ?? "st-ejs:batch",
			budget,
		);
		if (rendered !== batchScript && rendered.length > 0) {
			try {
				const parsed: unknown = JSON.parse(rendered);
				if (Array.isArray(parsed) && parsed.length === ejsItems.length) {
					for (let i = 0; i < ejsItems.length; i += 1) {
						const item = ejsItems[i];
						const val = parsed[i];
						if (item !== undefined) {
							results.set(
								item.id,
								typeof val === "string" ? val : String(val ?? ""),
							);
						}
					}
					return results;
				}
			} catch {
				// 回退逐条求值，保障坏条目不影响其余模板。
			}
		}
	}

	for (const item of ejsItems) {
		results.set(
			item.id,
			await renderOptionalEjsContent(
				item.text,
				ensureRuntime,
				item.source,
				budget,
			),
		);
	}
	return results;
}

export interface StCardEjsSlotOptions {
	readonly preset?: StPreset | null;
	readonly collectPresetBatchItems?: () => readonly StEjsBatchItem[];
	readonly commitPresetBatchResults?: (
		request: StorySlotRequest,
		results: ReadonlyMap<string, string>,
	) => void;
	readonly hasPresetEjs?: boolean;
}

export function registerStCardEjsSlotIfLeader(
	ctx: StoryExtensionPluginContext<StoryStore>,
	pluginId: string,
	options: StCardEjsSlotOptions = {},
): void {
	const activeIds = ctx.activePluginIds;
	const leaderId =
		activeIds === undefined
			? pluginId
			: ST_EJS_LEADER_ORDER.find((id) => activeIds.has(id));
	if (leaderId !== pluginId) return;

	const { store, storyId } = ctx;
	const archivedCard = readArchivedCardFields(store, storyId);
	const rawCharacterPrompt =
		typeof ctx.characterPrompt === "string" ? ctx.characterPrompt : null;
	const hasCardEjs =
		hasCardRecordEjs(archivedCard) ||
		(rawCharacterPrompt !== null && hasStEjsMarkup(rawCharacterPrompt));
	const hasPresetEjs = options.hasPresetEjs === true;
	if (!hasCardEjs && !hasPresetEjs) return;

	const estimator = createTokenEstimator();
	const rawPresetVal = store.getStoryValue(storyId, PRESET_RAW_KV_KEY);
	const hasRawPreset = isJsonObject(rawPresetVal);

	ctx.registerSlot(
		"character",
		{
			packKey: `${pluginId}:ejs-character:${storyId}`,
			async provide(
				request: StorySlotRequest,
			): Promise<ContextSlotContent | null> {
				let session: StEjsTurnSession | null = null;
				const ensureSession = (): StEjsTurnSession => {
					if (session === null) {
						session = createStEjsTurnSession({
							store,
							storyId,
							nodeId: request.nodeId,
							messages: buildEjsTurnMessages(store, request.nodeId),
							preset: options.preset ?? null,
							budget: request.budget,
						});
					}
					return session;
				};

				try {
					const presetItems = options.collectPresetBatchItems?.() ?? [];
					const cardItems: StEjsBatchItem[] = [];
					const useArchivedFields =
						hasCardEjs &&
						archivedCard !== null &&
						hasCardRecordEjs(archivedCard) &&
						(rawCharacterPrompt === null ||
							rawCharacterPrompt.trim() ===
								renderCardRecordPrompt(archivedCard).trim());

					if (hasCardEjs) {
						if (useArchivedFields && archivedCard !== null) {
							for (const spec of CARD_SECTION_SPECS) {
								const rawText = archivedCard[spec.key];
								if (rawText.trim().length === 0) continue;
								cardItems.push({
									id: `card:${spec.key}`,
									text: rawText,
									source: `st-card:${spec.key}`,
								});
							}
						} else if (
							rawCharacterPrompt !== null &&
							hasStEjsMarkup(rawCharacterPrompt)
						) {
							cardItems.push({
								id: "card:characterPrompt",
								text: rawCharacterPrompt,
								source: "st-card:characterPrompt",
							});
						}
					}

					const batchResults = await renderOptionalEjsBatch(
						[...cardItems, ...presetItems],
						() => ensureSession().runtime,
						request.budget,
					);

					if (presetItems.length > 0) {
						options.commitPresetBatchResults?.(request, batchResults);
					}

					if (!hasCardEjs) {
						return null;
					}

					const settings = store.getStorySettings(storyId);
					const macroEnabled =
						activeIds?.has("compat.st-preset") === true || hasRawPreset;
					const macroEngine = macroEnabled
						? createStMacroEngine({
								char: settings.cardName ?? archivedCard?.name ?? "角色",
								user: resolveStoryUserName(store, storyId, "玩家"),
								messages: buildEjsTurnMessages(store, request.nodeId).map(
									(msg) => ({
										text: msg.content,
										isUser: msg.role === "user",
										isSystem: msg.role === "system",
									}),
								),
								maxMacroRecursionDepth: 8,
								maxMacroExpansions: 200,
							})
						: null;
					const subst = (text: string): string =>
						macroEngine !== null && text.includes("{{")
							? macroEngine.substitute(text)
							: text;

					let renderedPrompt: string | null = null;
					if (useArchivedFields && archivedCard !== null) {
						const parts = [`你扮演的角色：${archivedCard.name}`];
						for (const spec of CARD_SECTION_SPECS) {
							const rawText = archivedCard[spec.key];
							if (rawText.trim().length === 0) continue;
							const evaluated = batchResults.get(`card:${spec.key}`) ?? rawText;
							const finalSection = subst(evaluated).trim();
							if (finalSection.length > 0) {
								parts.push(`${spec.label}：\n${finalSection}`);
							}
						}
						renderedPrompt = parts.join("\n\n");
					} else if (
						rawCharacterPrompt !== null &&
						hasStEjsMarkup(rawCharacterPrompt)
					) {
						const evaluated =
							batchResults.get("card:characterPrompt") ?? rawCharacterPrompt;
						renderedPrompt = subst(evaluated).trim();
					}

					if (renderedPrompt === null || renderedPrompt.trim().length === 0) {
						return null;
					}
					return {
						messages: [{ role: "system", content: renderedPrompt }],
						source: `character:st-ejs:${renderedPrompt.length} 字符`,
						items: [
							{
								label: "角色卡",
								tokens: estimator(renderedPrompt),
								source: { kind: "card", id: "character" },
							},
						],
					};
				} finally {
					if (session !== null) {
						await (session as StEjsTurnSession).dispose();
					}
				}
			},
		},
		{ priority: 10 },
	);
}
