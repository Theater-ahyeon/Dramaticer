import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type CardContentCodec,
	type JsonValue,
	type ParsedCardHandle,
	type StoryStore,
	applyCardRecommendedConfig,
	installStoryFloorRenderer,
	installStorySkill,
	isJsonObject,
	parseCardRecommendedConfig,
	parseDramaticerCardExtension,
	readLoreCopy,
	readMemorySecrets,
	readStoryCardSnapshot,
	readStoryFeatureState,
	recordStorySandboxDetectedDomains,
	saveStoryCardSnapshot,
	saveStoryGreetings,
	scanSandboxDomains,
	storyCardVersion,
	writingPresetJsonSourceDigest,
} from "@dramaticer/core";
import type {
	ImportWritingPresetResult,
	PresetCompatReport,
	PresetCompatReportView,
	StoryCardDiffResult,
	StoryCardView,
	StoryFeatureStatsView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";

function parsePresetCompatReport(
	raw: JsonValue | null,
): PresetCompatReport | null {
	if (!isJsonObject(raw)) return null;
	const directivesRaw = isJsonObject(raw.directives) ? raw.directives : {};
	const diagnosticsRaw = Array.isArray(raw.diagnostics) ? raw.diagnostics : [];
	const diagnostics: PresetCompatReport["diagnostics"][number][] = [];
	for (const entry of diagnosticsRaw) {
		if (!isJsonObject(entry)) continue;
		const status =
			entry.status === "mapped" ||
			entry.status === "in-history" ||
			entry.status === "macro-fallback" ||
			entry.status === "dropped" ||
			entry.status === "conflict"
				? entry.status
				: "dropped";
		diagnostics.push({
			identifier: typeof entry.identifier === "string" ? entry.identifier : "",
			name: typeof entry.name === "string" ? entry.name : "",
			status,
			reason: typeof entry.reason === "string" ? entry.reason : "",
			...(typeof entry.target === "string" || entry.target === null
				? { target: entry.target }
				: {}),
		});
	}
	return {
		presetName: typeof raw.presetName === "string" ? raw.presetName : null,
		importedAt: typeof raw.importedAt === "string" ? raw.importedAt : "",
		totalEntries: typeof raw.totalEntries === "number" ? raw.totalEntries : 0,
		enabledEntries:
			typeof raw.enabledEntries === "number" ? raw.enabledEntries : 0,
		nativeMappedEntries:
			typeof raw.nativeMappedEntries === "number" ? raw.nativeMappedEntries : 0,
		keptInHistoryEntries:
			typeof raw.keptInHistoryEntries === "number"
				? raw.keptInHistoryEntries
				: 0,
		macroFallbackCount:
			typeof raw.macroFallbackCount === "number" ? raw.macroFallbackCount : 0,
		regexRulesCount:
			typeof raw.regexRulesCount === "number" ? raw.regexRulesCount : 0,
		spresetDetected: raw.spresetDetected === true,
		directives: {
			chatSquash: directivesRaw.chatSquash === true,
			macroNest: directivesRaw.macroNest === true,
			messageInjections:
				typeof directivesRaw.messageInjections === "number"
					? directivesRaw.messageInjections
					: 0,
			regexBindings:
				typeof directivesRaw.regexBindings === "number"
					? directivesRaw.regexBindings
					: 0,
			outputPreprocessing:
				typeof directivesRaw.outputPreprocessing === "number"
					? directivesRaw.outputPreprocessing
					: 0,
		},
		conflicts: Array.isArray(raw.conflicts)
			? raw.conflicts.filter((c): c is string => typeof c === "string")
			: [],
		unresolvedMacros: Array.isArray(raw.unresolvedMacros)
			? raw.unresolvedMacros.filter((m): m is string => typeof m === "string")
			: [],
		diagnostics,
		...(typeof raw.macroRecursionLimitHits === "number"
			? { macroRecursionLimitHits: raw.macroRecursionLimitHits }
			: {}),
		...(typeof raw.macroExpansionLimitHits === "number"
			? { macroExpansionLimitHits: raw.macroExpansionLimitHits }
			: {}),
	};
}
import {
	fieldError,
	readObjectBody,
	requireExtensionCodec,
	requireMethod,
	requireStory,
} from "./routes-common.js";
import { handleLoreBatch } from "./routes-lore-batch.js";
import { resolveDefaultPersonaId } from "./routes-personas.js";
import { CARD_IMPORT_MAX_BODY_BYTES } from "./routes-stories.js";
import type { ApiRouteOptions } from "./routes.js";
import { seedStoryTagsFromCard } from "./story-library-meta.js";

/** 每个功能开关每轮在后台大约多花的 token；只用于设置页的合计。 */
const FEATURE_COSTS: Readonly<Record<string, number>> = {
	scribe: 600,
	archive: 200,
	search: 100,
	prepare: 900,
	choices: 120,
	tools: 300,
};

function parseCard(
	payload: unknown,
	cardCodec: CardContentCodec<StoryStore>,
): { card: ParsedCardHandle; data: string } {
	if (!isJsonObject(payload) || typeof payload.data !== "string") {
		throw fieldError("card", "必须提供卡片内容");
	}
	const format =
		payload.format === "png"
			? "png"
			: payload.format === "charx"
				? "charx"
				: "json";
	try {
		const card = cardCodec.parseCard({
			format,
			data:
				format === "png" || format === "charx"
					? Buffer.from(payload.data, "base64")
					: payload.data,
		});
		return { card, data: payload.data };
	} catch (error) {
		throw fieldError(
			"card",
			error instanceof Error ? error.message : String(error),
		);
	}
}

function keywordsMatch(
	left: readonly string[],
	right: readonly string[],
): boolean {
	if (left.length !== right.length) return false;
	const sortedLeft = [...left].sort();
	const sortedRight = [...right].sort();
	return sortedLeft.every((item, index) => item === sortedRight[index]);
}

/** 升级差异比名称、正文、常驻与关键词；顺序不影响判断。 */
function sameCardLoreEntry(
	existing: {
		readonly name: string;
		readonly content: string;
		readonly constant: boolean;
		readonly keywords: readonly string[];
	},
	incoming: {
		readonly name: string;
		readonly content: string;
		readonly constant: boolean;
		readonly keywords: readonly string[];
	},
): boolean {
	return (
		existing.name === incoming.name &&
		existing.content.trim() === incoming.content &&
		existing.constant === incoming.constant &&
		keywordsMatch(existing.keywords, incoming.keywords)
	);
}

/**
 * 载入卡之后：记下故事固定的卡版本，并记下卡带的推荐配置。
 * 写法只能由玩家切换（I6），卡推荐的三档写法只供界面展示；
 * 写作选项与功能开关的推荐只在第一次载入时应用，之后玩家的选择不被覆盖；
 * 升级只更新推荐本身，「回到推荐」时才重新应用。
 */
export function afterCardImport(
	store: StoryStore,
	storyId: string,
	card: ParsedCardHandle,
	data: string,
	cardCodec: CardContentCodec<StoryStore>,
): void {
	const firstLoad = readStoryCardSnapshot(store, storyId) === null;
	const extension = parseDramaticerCardExtension(card.nativeExtension);
	const config = extension.config ?? null;
	const recommendation = parseCardRecommendedConfig(config);
	for (const plugin of extension.plugins) {
		if (plugin.kind === "floor-renderer") {
			installStoryFloorRenderer(store, storyId, plugin, "card");
		} else if (plugin.kind === "skill") {
			installStorySkill(store, storyId, plugin, "card");
		}
	}
	const defaultPersonaId = resolveDefaultPersonaId(store);
	const playerName =
		defaultPersonaId === null ? null : store.getPersona(defaultPersonaId)?.name;
	const greetings = card.greetings.map((text) =>
		fillGreetingNames(text, card.name, playerName ?? "你"),
	);
	saveStoryGreetings(store, storyId, greetings);
	// 空故事导卡后，第一条开场白立即成为开场楼层；换开场白、选候选都在开玩之前。
	const first = greetings[0];
	if (first !== undefined && store.getHead(storyId) === null) {
		store.appendNode({
			storyId,
			parentId: null,
			role: "assistant",
			raw: first,
		});
	}
	// 扩展包负责把随卡携带的前端呈现配置转成渲染扩展，并在 Floor 1 落定后播种 MVU 初始变量（I8/I12/I16）。
	const codecOutcome = cardCodec.afterImport(store, storyId, card);
	// 沙箱默认不联网；卡里出现的外部域名先列出来，玩家逐个允许。
	recordStorySandboxDetectedDomains(store, storyId, [
		...scanSandboxDomains(JSON.stringify(card.raw)),
		...codecOutcome.detectedDomains,
	]);
	saveStoryCardSnapshot(store, storyId, {
		name: card.name,
		version: storyCardVersion(data),
		recommendedMode: recommendation.mode,
	});
	seedStoryTagsFromCard(store, storyId, card.raw);
	applyCardRecommendedConfig(store, storyId, config, {
		applySettings: firstLoad,
	});
}

/** 开场白里的角色名占位换成卡名，玩家名占位换成当前默认人设名；其余原样保留。 */
function fillGreetingNames(
	text: string,
	cardName: string,
	playerName: string,
): string {
	return text
		.replace(/\{\{char\}\}/gi, cardName)
		.replace(/\{\{user\}\}/gi, playerName)
		.trim();
}

export async function handleCardRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	const [, , third, fourth] = parts;
	const store = options.store;

	if (third === "card" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const card = readStoryCardSnapshot(store, storyId);
		const view: StoryCardView = {
			storyId,
			cardId: store.getStoryCardId(storyId),
			card,
			recommendedMode: card?.recommendedMode ?? null,
		};
		sendJson(res, 200, view);
		return true;
	}

	if (third === "card" && fourth === "diff" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const cardCodec = requireExtensionCodec(
			options.extensions.content.card,
			"角色卡",
			options.store,
		);
		const body = await readObjectBody(
			req,
			Math.max(options.maxJsonBodyBytes, CARD_IMPORT_MAX_BODY_BYTES),
		);
		const { card, data } = parseCard(body.card, cardCodec);
		const current = readStoryCardSnapshot(store, storyId);
		const same = current !== null && current.version === storyCardVersion(data);
		const incoming = new Map<
			string,
			{
				name: string;
				content: string;
				constant: boolean;
				keywords: readonly string[];
			}
		>();
		if (card.hasEmbeddedWorld) {
			for (const entry of cardCodec.listEmbeddedWorldEntries(card)) {
				if (entry.content.trim() === "") continue;
				incoming.set(`character-book:${card.name}:${entry.sourceKey}`, {
					name: entry.name,
					content: entry.content.trim(),
					constant: entry.constant,
					keywords: [...entry.keywords],
				});
			}
		}
		const copy = readLoreCopy(store, storyId).filter((item) =>
			item.original.source.startsWith("character-book:"),
		);
		const known = new Map(
			copy.map((item) => [item.original.source, item] as const),
		);
		const added: string[] = [];
		const changed: string[] = [];
		const head = store.getHead(storyId)?.id ?? null;
		for (const [source, entry] of incoming) {
			const existing = known.get(source);
			if (existing === undefined) {
				added.push(entry.name);
				continue;
			}
			// 和故事里现在生效的条目比；上次升级叠上去的修改也算。
			if (sameCardLoreEntry(existing.entry, entry)) continue;
			changed.push(existing.entry.name);
			// 升级时把新版内容叠到副本上；玩家锁定的条目保持玩家的内容。
			if (body.apply === true && !existing.locked) {
				store.savePlayerEdit({
					storyId,
					nodeId: head,
					kind: "lore",
					target: existing.original.id,
					value: {
						name: entry.name,
						content: entry.content,
						constant: entry.constant,
						keywords: [...entry.keywords],
					},
					source: "ai",
					note: "卡升级到新版",
				});
			}
		}
		const removed = copy
			.filter((item) => !incoming.has(item.original.source))
			.map((item) => item.original.name);
		if (body.apply === true) {
			if (card.hasEmbeddedWorld) {
				cardCodec.importEmbeddedWorld(store, storyId, card);
			}
			for (const item of copy) {
				if (incoming.has(item.original.source)) continue;
				if (item.locked || item.disabled) continue;
				store.savePlayerEdit({
					storyId,
					nodeId: head,
					kind: "lore",
					target: item.original.id,
					value: {
						name: item.entry.name,
						content: item.entry.content,
						constant: item.entry.constant,
						keywords: [...item.entry.keywords],
					},
					disabled: true,
					source: "ai",
					note: "卡升级后不再包含这条",
				});
			}
			afterCardImport(store, storyId, card, data, cardCodec);
		}
		const view: StoryCardDiffResult = {
			storyId,
			same,
			added,
			changed,
			removed,
		};
		sendJson(res, 200, view);
		return true;
	}

	if (third === "writing" && fourth === "preset" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const presetCodec = requireExtensionCodec(
			options.extensions.content.preset,
			"预设",
			options.store,
		);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		if (typeof body.preset !== "string")
			throw fieldError("preset", "必须提供预设文件的内容");
		const rawLibraryId = body.presetLibraryId;
		if (
			rawLibraryId !== undefined &&
			rawLibraryId !== null &&
			typeof rawLibraryId !== "string"
		) {
			throw fieldError(
				"presetLibraryId",
				"presetLibraryId 必须是字符串或 null",
			);
		}
		let libraryId: string | null = null;
		if (typeof rawLibraryId === "string") {
			const trimmed = rawLibraryId.trim();
			if (trimmed.length === 0) {
				throw fieldError("presetLibraryId", "presetLibraryId 必须是非空字符串");
			}
			const record = store.getWritingPreset(trimmed);
			if (record === null) {
				throw new HttpError(404, "not_found", `预设不存在：${trimmed}`);
			}
			let submittedDigest: string;
			try {
				submittedDigest = writingPresetJsonSourceDigest(body.preset, "preset");
			} catch (error) {
				throw fieldError(
					"preset",
					error instanceof Error ? error.message : String(error),
				);
			}
			if (
				submittedDigest !==
				writingPresetJsonSourceDigest(record.rawJson, "presetLibraryId")
			) {
				throw fieldError("presetLibraryId", "提交的预设原件与所选库预设不一致");
			}
			libraryId = trimmed;
		}
		try {
			const imported = presetCodec.importPreset(store, storyId, {
				preset: body.preset,
				...(typeof body.name === "string" ? { name: body.name } : {}),
			});
			if (libraryId !== null) {
				store.setStoryValue(storyId, "writing.preset_library_id", libraryId);
			} else if (rawLibraryId === null) {
				store.setStoryValue(storyId, "writing.preset_library_id", null);
			}
			const view: ImportWritingPresetResult = {
				...imported.view,
				report: imported.report,
			};
			sendJson(res, 200, view);
		} catch (error) {
			throw fieldError(
				"preset",
				error instanceof Error ? error.message : String(error),
			);
		}
		return true;
	}

	if (
		third === "writing" &&
		fourth === "preset" &&
		parts[4] === "report" &&
		parts.length === 5
	) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const raw = store.getStoryValue(storyId, "st.preset.compatReport.v1");
		const report = parsePresetCompatReport(raw);
		const view: PresetCompatReportView = { report };
		sendJson(res, 200, view);
		return true;
	}

	if (third === "lore" && fourth === "batch" && parts.length === 4) {
		await handleLoreBatch(req, res, method, options, storyId);
		return true;
	}

	if (third === "features" && fourth === "stats" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const view: StoryFeatureStatsView = {
			storyId,
			costs: FEATURE_COSTS,
			uses: featureUses(store, storyId),
		};
		sendJson(res, 200, view);
		return true;
	}

	return false;
}

/** 每项功能起过几次作用；只统计读得到、算得快的几项。 */
function featureUses(
	store: StoryStore,
	storyId: string,
): Record<string, string> {
	const uses: Record<string, string> = {};
	const head = store.getHead(storyId);
	if (head === null) return uses;
	const path = store.getPathToNode(head.id);
	const assistants = path.filter((node) => node.role === "assistant");
	let scribed = 0;
	for (const node of assistants.slice(-200)) {
		if (store.getSceneLog(node.id) !== null) scribed += 1;
	}
	uses.scribe = `记了 ${scribed} 楼`;
	uses.archive = `${store.listSceneArchivesAlongPath(head.id).length} 场`;
	const decisions = store.getDirectorDecisionsAlongPath(head.id);
	const arranged = decisions.filter(
		(decision) => decision.directive !== null,
	).length;
	const muted = store.listMutedDirectorLines(storyId).length;
	uses.director = `安排过 ${arranged} 次，你撤回 ${muted} 次`;
	uses.knows = `标了 ${readMemorySecrets(store, storyId).length} 条`;
	uses.choices = `你点过 ${store.listPreferenceEvents(storyId, { kind: "choice" }).length} 次`;
	const prepared = assistants.filter(
		(node) => store.getTurnTrace(node.id)?.plan?.prepared === true,
	).length;
	const planned = assistants.filter(
		(node) => store.getTurnTrace(node.id)?.plan !== undefined,
	).length;
	if (planned > 0) uses.prepare = `命中 ${prepared} / ${planned} 次`;
	const writing = store
		.listImportAuditInjectionRules(storyId)
		.filter((rule) => rule.kind === "writing" && rule.memory !== true).length;
	if (writing > 0) uses.style = `每轮带 ${writing} 条文风`;
	// 关着的开关不显示「起过作用」，免得看起来还在生效（refactor/02）。
	const values = readStoryFeatureState(store, storyId).values as Readonly<
		Record<string, unknown>
	>;
	for (const id of Object.keys(uses)) {
		const value = values[id];
		if (value === false || value === "off" || value === 0) delete uses[id];
	}
	return uses;
}

export type { JsonValue };
