import {
	CHARACTER_DEPTH_PROMPT_KEY,
	type JsonObject,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";

export const ST_CARD_FIELDS_KV_KEY = "compat.st.cardFields";

export const CARD_SECTION_SPECS = [
	{ key: "description", label: "角色描述" },
	{ key: "personality", label: "性格" },
	{ key: "scenario", label: "场景" },
	{ key: "systemPrompt", label: "系统提示" },
	{ key: "messageExample", label: "对话示例" },
	{ key: "postHistoryInstructions", label: "补充要求" },
] as const;

export interface StArchivedCardRecord {
	readonly name: string;
	readonly description: string;
	readonly personality: string;
	readonly scenario: string;
	readonly systemPrompt: string;
	readonly messageExample: string;
	readonly postHistoryInstructions: string;
	readonly firstMessage: string;
	readonly creatorNotes: string;
	readonly characterVersion: string;
	readonly initvarMeta: readonly string[];
}

export function hasStEjsMarkup(text: string): boolean {
	return text.includes("<%") || text.includes("<#escape-ejs>");
}

export function extractInitVarMetaBlocks(card: StCharacterCard): string[] {
	const blocks: string[] = [];
	const pushCandidate = (value: unknown): void => {
		if (typeof value === "string") {
			if (value.trim().length > 0) blocks.push(value);
			return;
		}
		if (isJsonObject(value)) {
			blocks.push(JSON.stringify(value));
		}
	};
	pushCandidate(card.extensions.initvar);
	if (isJsonObject(card.extensions.mvu)) {
		pushCandidate(card.extensions.mvu.initvar);
	}
	const dataNode = isJsonObject(card.raw.data) ? card.raw.data : card.raw;
	if (isJsonObject(dataNode)) {
		pushCandidate(dataNode.initvar);
	}
	return blocks;
}

export function archiveCardPromptFields(
	store: Pick<StoryStore, "setStoryValue">,
	storyId: string,
	card: StCharacterCard,
): void {
	const initvarMeta = extractInitVarMetaBlocks(card);
	const payload: JsonObject = {
		version: 1,
		name: card.name,
		description: card.description,
		personality: card.personality,
		scenario: card.scenario,
		systemPrompt: card.systemPrompt,
		messageExample: card.messageExample,
		postHistoryInstructions: card.postHistoryInstructions,
		firstMessage: card.firstMessage,
		creatorNotes: card.creatorNotes,
		characterVersion: card.characterVersion,
		...(initvarMeta.length > 0 ? { initvarMeta } : {}),
	};
	const depthPrompt = card.extensions.depth_prompt;
	store.setStoryValue(
		storyId,
		CHARACTER_DEPTH_PROMPT_KEY,
		isJsonObject(depthPrompt) ? depthPrompt : null,
	);
	store.setStoryValue(storyId, ST_CARD_FIELDS_KV_KEY, payload);
}

export function readArchivedCardFields(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StArchivedCardRecord | null {
	const raw = store.getStoryValue(storyId, ST_CARD_FIELDS_KV_KEY);
	if (!isJsonObject(raw)) return null;
	const str = (key: string): string => {
		const v = raw[key];
		return typeof v === "string" ? v : "";
	};
	const initvarMeta = Array.isArray(raw.initvarMeta)
		? raw.initvarMeta.filter((item): item is string => typeof item === "string")
		: [];
	return {
		name: str("name"),
		description: str("description"),
		personality: str("personality"),
		scenario: str("scenario"),
		systemPrompt: str("systemPrompt"),
		messageExample: str("messageExample"),
		postHistoryInstructions: str("postHistoryInstructions"),
		firstMessage: str("firstMessage"),
		creatorNotes: str("creatorNotes"),
		characterVersion: str("characterVersion"),
		initvarMeta,
	};
}

export function hasCardRecordEjs(record: StArchivedCardRecord | null): boolean {
	if (record === null) return false;
	return CARD_SECTION_SPECS.some((spec) => hasStEjsMarkup(record[spec.key]));
}

export function toEjsCardData(
	record: StArchivedCardRecord | null,
	fallbackName: string,
): StCharacterCard {
	return {
		spec: "chara_card_v2",
		specVersion: "2.0",
		name: record?.name || fallbackName,
		description: record?.description ?? "",
		personality: record?.personality ?? "",
		scenario: record?.scenario ?? "",
		firstMessage: record?.firstMessage ?? "",
		messageExample: record?.messageExample ?? "",
		creatorNotes: "",
		systemPrompt: record?.systemPrompt ?? "",
		postHistoryInstructions: record?.postHistoryInstructions ?? "",
		alternateGreetings: [],
		groupOnlyGreetings: [],
		nickname: null,
		tags: [],
		creator: "",
		characterVersion: "",
		characterBook: null,
		extensions: {},
		raw: {},
	};
}
