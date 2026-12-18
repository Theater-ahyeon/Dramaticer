import {
	type JsonObject,
	type JsonValue,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import {
	type StMacroCardFields,
	type StMacroChatMessage,
	type StMacroEngine,
	type StMacroVariables,
	createStMacroEngine,
} from "../st-content/macros.js";
import { resolveMvuMessageVariableMacros } from "../st-mvu/legacy-v1.js";
import { resolveStoryUserName } from "./persona-name.js";
import {
	type StArchivedCardRecord,
	readArchivedCardFields,
} from "./st-card-fields.js";

export const ST_MACRO_STATE_KV_KEY = "compat.st.macroState.v1";

const MAX_MACRO_STATE_NODES = 128;

export interface StStoryMacroState {
	readonly variables: StMacroVariables;
	readonly chatId: string;
	readonly card: StMacroCardFields;
	readonly outlets: Readonly<Record<string, string>>;
}

export interface StStoryMacroRuntime {
	readonly engine: StMacroEngine;
	readonly state: StStoryMacroState;
	persist(): void;
}

interface StoryMacroEngineOptions {
	readonly messages?: readonly StMacroChatMessage[];
	readonly characterPrompt?: string | null;
	readonly persona?: string | null;
}

function emptyVariables(): StMacroVariables {
	return { local: {}, global: {} };
}

function readVariables(raw: unknown): StMacroVariables {
	if (!isJsonObject(raw)) return emptyVariables();
	const readSide = (value: unknown): Record<string, string | number> => {
		if (!isJsonObject(value)) return {};
		const out: Record<string, string | number> = {};
		for (const [key, item] of Object.entries(value)) {
			if (typeof item === "string") out[key] = item;
			else if (typeof item === "number" && Number.isFinite(item)) {
				out[key] = item;
			}
		}
		return out;
	};
	return { local: readSide(raw.local), global: readSide(raw.global) };
}

function readOutlets(raw: unknown): Record<string, string> {
	if (!isJsonObject(raw)) return {};
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "string") out[key] = value;
	}
	return out;
}

function readCard(raw: unknown): StMacroCardFields {
	if (!isJsonObject(raw)) return {};
	const card: Record<string, string> = {};
	for (const key of [
		"charPrompt",
		"charInstruction",
		"charJailbreak",
		"description",
		"personality",
		"scenario",
		"persona",
		"mesExamples",
		"mesExamplesRaw",
		"charVersion",
		"charDepthPrompt",
		"creatorNotes",
	] as const) {
		const value = raw[key];
		if (typeof value === "string") card[key] = value;
	}
	return card;
}

function cardFieldsFromArchive(
	record: StArchivedCardRecord | null,
	persona: string,
	characterPrompt: string | null | undefined,
): StMacroCardFields {
	if (record === null) {
		return {
			charPrompt: characterPrompt ?? "",
			persona,
		};
	}
	return {
		charPrompt: record.systemPrompt || characterPrompt || "",
		charInstruction: record.systemPrompt,
		charJailbreak: record.postHistoryInstructions,
		description: record.description,
		personality: record.personality,
		scenario: record.scenario,
		persona,
		mesExamples: record.messageExample,
		mesExamplesRaw: record.messageExample,
		charDepthPrompt: record.postHistoryInstructions,
		creatorNotes: record.creatorNotes,
		charVersion: record.characterVersion,
	};
}

function defaultChatId(
	store: Pick<StoryStore, "getPathToNode" | "getPathToHead">,
	storyId: string,
	nodeId: string | null,
): string {
	const path =
		nodeId === null
			? store.getPathToHead(storyId)
			: store.getPathToNode(nodeId);
	const rootId = path[0]?.id ?? "head";
	return `${storyId}:${rootId}`;
}

function defaultMessages(
	store: Pick<StoryStore, "getPathToNode" | "getPathToHead">,
	storyId: string,
	nodeId: string | null,
): StMacroChatMessage[] {
	const path =
		nodeId === null
			? store.getPathToHead(storyId)
			: store.getPathToNode(nodeId);
	return path.map((node) => ({
		text: node.raw,
		isUser: node.role === "user",
		isSystem: node.role === "system",
	}));
}

export function readStStoryMacroState(
	store: Pick<
		StoryStore,
		"getStoryValue" | "getStorySettings" | "getPathToNode" | "getPathToHead"
	>,
	storyId: string,
	nodeId: string | null,
): StStoryMacroState {
	const raw = store.getStoryValue(storyId, ST_MACRO_STATE_KV_KEY);
	const path =
		nodeId === null
			? store.getPathToHead(storyId)
			: store.getPathToNode(nodeId);
	let stored: JsonObject | null = null;
	for (let index = path.length - 1; index >= 0; index -= 1) {
		const node = path[index];
		if (node === undefined || !isJsonObject(raw)) continue;
		const candidate = raw[node.id];
		if (isJsonObject(candidate)) {
			stored = candidate;
			break;
		}
	}
	const settings = store.getStorySettings(storyId);
	const record = readArchivedCardFields(store, storyId);
	return {
		variables: readVariables(stored?.variables),
		chatId:
			typeof stored?.chatId === "string" && stored.chatId.length > 0
				? stored.chatId
				: defaultChatId(store, storyId, nodeId),
		card: {
			...readCard(stored?.card),
			...cardFieldsFromArchive(
				record,
				settings.persona ?? "",
				settings.characterPrompt,
			),
		},
		outlets: readOutlets(stored?.outlets),
	};
}

export function writeStStoryMacroState(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	nodeId: string,
	state: StStoryMacroState,
): void {
	const raw = store.getStoryValue(storyId, ST_MACRO_STATE_KV_KEY);
	const next: JsonObject = {};
	if (isJsonObject(raw)) {
		const entries = Object.entries(raw).filter(([key]) => key !== nodeId);
		const sliceStart = Math.max(
			0,
			entries.length - (MAX_MACRO_STATE_NODES - 1),
		);
		for (let index = sliceStart; index < entries.length; index += 1) {
			const entry = entries[index];
			if (entry !== undefined) next[entry[0]] = entry[1];
		}
	}
	const variables: JsonObject = {
		local: { ...state.variables.local },
		global: { ...state.variables.global },
	};
	next[nodeId] = {
		variables,
		chatId: state.chatId,
		card: { ...state.card },
		outlets: { ...state.outlets },
	} satisfies JsonValue;
	store.setStoryValue(storyId, ST_MACRO_STATE_KV_KEY, next);
}

export function createStStoryMacroRuntime(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	options: StoryMacroEngineOptions = {},
): StStoryMacroRuntime {
	const state = readStStoryMacroState(store, storyId, nodeId);
	const settings = store.getStorySettings(storyId);
	const base = createStMacroEngine({
		char: settings.cardName ?? "角色",
		user: resolveStoryUserName(store, storyId, "玩家"),
		card: state.card,
		variables: state.variables,
		outlets: state.outlets,
		chatId: state.chatId,
		messages: options.messages ?? defaultMessages(store, storyId, nodeId),
		maxMacroRecursionDepth: 8,
		maxMacroExpansions: 200,
	});
	const readVariables = () => {
		if (nodeId === null) return {};
		const snapshot = store.getStateSnapshot(nodeId).state;
		return isJsonObject(snapshot) && isJsonObject(snapshot.mvu)
			? snapshot.mvu
			: {};
	};
	// 变量值在普通宏执行完后插入，避免把台账里的字面量当作写入指令反复执行。
	const engine: StMacroEngine = {
		...base,
		substitute(text, options) {
			const expanded = base.substitute(text, options);
			if (!expanded.includes("{{")) return expanded;
			return resolveMvuMessageVariableMacros(expanded, readVariables, {
				postProcess: options?.postProcess,
			});
		},
	};
	return {
		engine,
		state,
		persist() {
			const targetNodeId = nodeId ?? store.getHead(storyId)?.id;
			if (targetNodeId === null || targetNodeId === undefined) return;
			writeStStoryMacroState(store, storyId, targetNodeId, {
				variables: engine.variables,
				chatId: state.chatId,
				card: state.card,
				outlets: state.outlets,
			});
		},
	};
}
