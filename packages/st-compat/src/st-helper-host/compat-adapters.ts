import { type StoryStore, isJsonObject, readLoreCopy } from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";

export interface StHelperLorebookEntry {
	readonly uid: number;
	readonly id: string;
	readonly comment: string;
	readonly content: string;
	readonly keys: readonly string[];
	readonly constant: boolean;
	readonly disable: boolean;
	readonly enabled: boolean;
}

export interface StHelperLorebookPatch {
	readonly uid?: number;
	readonly id?: string;
	readonly comment?: string;
	readonly name?: string;
	readonly content?: string;
	readonly keys?: readonly string[];
	readonly keywords?: readonly string[];
	readonly constant?: boolean;
	readonly disable?: boolean;
	readonly enabled?: boolean;
}

export interface StHelperCreateLorebookInput {
	readonly id?: string;
	readonly comment?: string;
	readonly name?: string;
	readonly content: string;
	readonly keys?: readonly string[];
	readonly keywords?: readonly string[];
	readonly constant?: boolean;
	readonly disable?: boolean;
	readonly enabled?: boolean;
}

export interface StHelperTavernRegexFilter {
	readonly scope?: "all" | "global" | "character";
	readonly enable_state?: "all" | "enabled" | "disabled";
}

export interface StHelperTavernRegexItem {
	readonly id: string;
	readonly scriptName: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly disabled: boolean;
	readonly enabled: boolean;
	readonly scope: "character";
}

export interface StHelperPresetView {
	readonly name: string;
	readonly prompts: readonly unknown[];
	readonly extensions: Readonly<Record<string, unknown>>;
}

export interface StHelperCharDataView {
	readonly name: string;
	readonly description: string;
	readonly personality: string;
	readonly scenario: string;
	readonly first_mes: string;
}

export class StHelperCompatAdapters {
	readonly #store: StoryStore;
	readonly #storyId: string;
	readonly #card: StCharacterCard;
	readonly #userName: string;
	readonly #characterName: string;

	constructor(input: {
		readonly store: StoryStore;
		readonly storyId: string;
		readonly card: StCharacterCard;
		readonly userName: string;
		readonly characterName: string;
	}) {
		this.#store = input.store;
		this.#storyId = input.storyId;
		this.#card = input.card;
		this.#userName = input.userName;
		this.#characterName = input.characterName;
	}

	getLorebookEntries(_worldbookName?: string): StHelperLorebookEntry[] {
		return readLoreCopy(this.#store, this.#storyId)
			.filter((item) => !item.disabled)
			.map((item, idx) => ({
				uid: idx,
				id: item.original.id,
				comment: item.entry.name,
				content: item.entry.content,
				keys: [...item.entry.keywords],
				constant: item.entry.constant,
				disable: item.disabled,
				enabled: !item.disabled,
			}));
	}

	setLorebookEntries(
		worldbookNameOrEntries: string | readonly StHelperLorebookPatch[],
		maybeEntries?: readonly StHelperLorebookPatch[],
	): void {
		const patches = Array.isArray(worldbookNameOrEntries)
			? worldbookNameOrEntries
			: (maybeEntries ?? []);
		const copy = readLoreCopy(this.#store, this.#storyId);
		const byId = new Map(copy.map((item) => [item.original.id, item] as const));
		const headId = this.#store.getHead(this.#storyId)?.id ?? null;
		for (const patch of patches) {
			const target =
				(typeof patch.id === "string" ? byId.get(patch.id) : undefined) ??
				(typeof patch.uid === "number" ? copy[patch.uid] : undefined);
			if (target === undefined || target.locked) continue;
			const nextName = patch.comment ?? patch.name ?? target.entry.name;
			const nextContent = patch.content ?? target.entry.content;
			const nextKeys = [
				...(patch.keys ?? patch.keywords ?? target.entry.keywords),
			];
			const nextConst = patch.constant ?? target.entry.constant;
			this.#store.updateLoreEntry({
				storyId: this.#storyId,
				id: target.original.id,
				name: nextName,
				content: nextContent,
				constant: nextConst,
				keywords: nextKeys,
			});
			const nextDisabled =
				patch.disable !== undefined
					? patch.disable
					: patch.enabled !== undefined
						? !patch.enabled
						: target.disabled;
			if (nextDisabled !== target.disabled || target.edited) {
				this.#store.savePlayerEdit({
					storyId: this.#storyId,
					nodeId: headId,
					kind: "lore",
					target: target.original.id,
					value: null,
					disabled: nextDisabled,
					locked: false,
					source: "ai",
					note: "st-helper-host setLorebookEntries",
				});
			}
		}
	}

	createLorebookEntries(
		worldbookNameOrEntries: string | readonly StHelperCreateLorebookInput[],
		maybeEntries?: readonly StHelperCreateLorebookInput[],
	): StHelperLorebookEntry[] {
		const items = Array.isArray(worldbookNameOrEntries)
			? worldbookNameOrEntries
			: (maybeEntries ?? []);
		const baseLen = readLoreCopy(this.#store, this.#storyId).length;
		const toInsert = items.map((entry, offset) => ({
			id: entry.id ?? `st-helper-lore-${baseLen + offset + 1}`,
			storyId: this.#storyId,
			name: entry.comment ?? entry.name ?? `条目 ${baseLen + offset + 1}`,
			content: entry.content,
			constant: entry.constant === true,
			keywords: [...(entry.keys ?? entry.keywords ?? [])],
			source: "st-helper-host",
		}));
		if (toInsert.length === 0) return [];
		this.#store.insertLoreEntries(toInsert);
		return toInsert.map((row, idx) => ({
			uid: baseLen + idx,
			id: row.id,
			comment: row.name,
			content: row.content,
			keys: [...row.keywords],
			constant: row.constant,
			disable: false,
			enabled: true,
		}));
	}

	deleteLorebookEntries(
		worldbookNameOrIds: string | readonly (number | string)[],
		maybeIds?: readonly (number | string)[],
	): void {
		const ids = Array.isArray(worldbookNameOrIds)
			? worldbookNameOrIds
			: (maybeIds ?? []);
		const copy = readLoreCopy(this.#store, this.#storyId);
		const byId = new Map(copy.map((item) => [item.original.id, item] as const));
		const headId = this.#store.getHead(this.#storyId)?.id ?? null;
		for (const idOrUid of ids) {
			const target =
				typeof idOrUid === "number" ? copy[idOrUid] : byId.get(String(idOrUid));
			if (target === undefined || target.locked) continue;
			this.#store.savePlayerEdit({
				storyId: this.#storyId,
				nodeId: headId,
				kind: "lore",
				target: target.original.id,
				value: {
					name: target.entry.name,
					content: target.entry.content,
					constant: target.entry.constant,
					keywords: [...target.entry.keywords],
				},
				disabled: true,
				locked: false,
				source: "ai",
				note: "st-helper-host deleteLorebookEntries",
			});
		}
	}

	getWorldbookNames(): readonly string[] {
		const bookName = this.getChatWorldbookName();
		return bookName ? [bookName] : [];
	}

	getCharWorldbookNames(): {
		readonly primary: string | null;
		readonly additional: readonly string[];
	} {
		return { primary: this.getChatWorldbookName(), additional: [] };
	}

	getChatWorldbookName(): string | null {
		const hasLore = readLoreCopy(this.#store, this.#storyId).length > 0;
		const book = this.#card.characterBook;
		const rawName =
			book !== null && typeof book.name === "string" ? book.name.trim() : "";
		if (rawName.length > 0) return rawName;
		return hasLore ? `${this.#characterName}-worldbook` : null;
	}

	getLoadedPresetName(): string {
		const stored = this.#store.getStoryValue(
			this.#storyId,
			"st.compat.presetName",
		);
		return typeof stored === "string" && stored.trim().length > 0
			? stored.trim()
			: "default";
	}

	getPreset(name?: string): StHelperPresetView {
		const stored = this.#store.getStoryValue(this.#storyId, "st.compat.preset");
		const targetName =
			typeof name === "string" && name.trim().length > 0
				? name.trim()
				: this.getLoadedPresetName();
		if (isJsonObject(stored)) {
			return {
				name:
					typeof stored.name === "string" && stored.name.length > 0
						? stored.name
						: targetName,
				prompts: Array.isArray(stored.prompts) ? stored.prompts : [],
				extensions: isJsonObject(stored.extensions) ? stored.extensions : {},
			};
		}
		return { name: targetName, prompts: [], extensions: {} };
	}

	getTavernRegexes(
		option: StHelperTavernRegexFilter = {},
	): readonly StHelperTavernRegexItem[] {
		const scope = option.scope ?? "all";
		if (scope === "global") return [];
		const enableState = option.enable_state ?? "all";
		const ui = this.#store.getStoryValue(this.#storyId, "st.compat.cardUi");
		const rawList =
			isJsonObject(ui) && Array.isArray(ui.regexes) ? ui.regexes : [];
		const items: StHelperTavernRegexItem[] = [];
		for (const raw of rawList) {
			if (!isJsonObject(raw)) continue;
			const disabled = raw.disabled === true;
			if (enableState === "enabled" && disabled) continue;
			if (enableState === "disabled" && !disabled) continue;
			items.push({
				id: typeof raw.id === "string" ? raw.id : `regex-${items.length}`,
				scriptName:
					typeof raw.name === "string"
						? raw.name
						: typeof raw.scriptName === "string"
							? raw.scriptName
							: "",
				findRegex: typeof raw.findRegex === "string" ? raw.findRegex : "",
				replaceString:
					typeof raw.replaceString === "string" ? raw.replaceString : "",
				disabled,
				enabled: !disabled,
				scope: "character",
			});
		}
		return items;
	}

	isCharacterTavernRegexesEnabled(): boolean {
		const ui = this.#store.getStoryValue(this.#storyId, "st.compat.cardUi");
		return isJsonObject(ui) && typeof ui.regexEnabled === "boolean"
			? ui.regexEnabled
			: true;
	}

	substitudeMacros(text: string): string {
		const path = this.#store.getPathToHead(this.#storyId);
		const lastMsg = path.at(-1)?.raw ?? "";
		const lastId = path.length > 0 ? String(path.length - 1) : "-1";
		return String(text ?? "")
			.replace(/\{\{char\}\}/gi, this.#characterName)
			.replace(/\{\{user\}\}/gi, this.#userName)
			.replace(/\{\{lastMessage\}\}/gi, lastMsg)
			.replace(/\{\{lastMessageId\}\}/gi, lastId);
	}

	formatAsDisplayedMessage(text: string): string {
		return this.substitudeMacros(text);
	}

	getCharData(name?: string): StHelperCharDataView {
		const target =
			typeof name === "string" && name.trim().length > 0
				? name.trim()
				: this.#characterName;
		return {
			name: target,
			description: this.#card.description,
			personality: this.#card.personality,
			scenario: this.#card.scenario,
			first_mes: this.#card.firstMessage,
		};
	}

	getCharacterNames(): readonly string[] {
		const trimmed = this.#characterName.trim();
		return trimmed.length > 0 ? [trimmed] : [];
	}

	getTavernHelperVersion(): string {
		return "4.13.0";
	}

	getTavernVersion(): string {
		return "1.18.0";
	}
}
