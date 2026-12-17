import {
	CHARACTER_DEPTH_PROMPT_KEY,
	type CardContentExportOptions,
	type CardContentExportResult,
	type CardExportMediaAsset,
	type Entity,
	type EntityProfile,
	type JsonObject,
	type JsonValue,
	type StoryStore,
	isJsonObject,
	readStoryGreetings,
	readStyleExemplars,
} from "@dramaticer/core";
import { zipSync } from "fflate";
import { readCharacterBookSources } from "./card-book.js";
import {
	buildDefaultCardPng,
	injectPngCharacterCardChunks,
	isPngBytes,
} from "./png-card-chunks.js";

export { buildDefaultCardPng, injectPngCharacterCardChunks };

function sanitizeFileStem(raw: string, fallback: string): string {
	const cleaned = Array.from(raw.trim(), (ch) =>
		(ch.codePointAt(0) ?? 0) < 32 ? "_" : ch,
	)
		.join("")
		.replace(/[\\/:*?"<>|]+/g, "_")
		.replace(/^_+|_+$/g, "");
	return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}

function extensionForMediaType(mediaType: string): string {
	switch (mediaType.toLowerCase().trim()) {
		case "image/jpeg":
		case "image/jpg":
			return "jpg";
		case "image/webp":
			return "webp";
		case "image/gif":
			return "gif";
		case "image/avif":
			return "avif";
		default:
			return "png";
	}
}

function formatProfileContent(entity: Entity, profile: EntityProfile): string {
	const sections: string[] = [];
	if (profile.summary.trim().length > 0) {
		sections.push(profile.summary.trim());
	}
	if (profile.publicProfile.trim().length > 0) {
		sections.push(`公开形象：${profile.publicProfile.trim()}`);
	}
	if (profile.deepProfile.trim().length > 0) {
		sections.push(`深层设定：${profile.deepProfile.trim()}`);
	}
	if (profile.habits.length > 0) {
		sections.push(`习惯与特征：${profile.habits.join("；")}`);
	}
	if (sections.length === 0 && entity.aliases.length > 0) {
		sections.push(`别名：${entity.aliases.join("、")}`);
	}
	return sections.join("\n");
}

function pickPrimaryEntity(
	entities: readonly Entity[],
	profilesByEntity: ReadonlyMap<string, EntityProfile>,
	preferredName: string | null,
): Entity | null {
	if (preferredName !== null && preferredName.trim().length > 0) {
		const target = preferredName.trim().toLowerCase();
		const matched = entities.find(
			(item) =>
				item.name.trim().toLowerCase() === target ||
				item.aliases.some((alias) => alias.trim().toLowerCase() === target),
		);
		if (matched !== undefined) return matched;
	}
	const rolePriority: Readonly<Record<EntityProfile["roleInStory"], number>> = {
		protagonist: 0,
		main: 1,
		supporting: 2,
		background: 3,
	};
	const characters = entities.filter((item) => item.kind === "character");
	if (characters.length === 0) return null;
	const sorted = [...characters].sort((a, b) => {
		const pa = profilesByEntity.get(a.id);
		const pb = profilesByEntity.get(b.id);
		const ra = pa === undefined ? 9 : rolePriority[pa.roleInStory];
		const rb = pb === undefined ? 9 : rolePriority[pb.roleInStory];
		return ra - rb;
	});
	return sorted[0] ?? null;
}

function collectStoryGreetings(store: StoryStore, storyId: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const push = (text: string | null | undefined) => {
		const trimmed = text?.trim() ?? "";
		if (trimmed.length === 0 || seen.has(trimmed)) return;
		seen.add(trimmed);
		out.push(trimmed);
	};

	for (const greeting of readStoryGreetings(store, storyId)) {
		push(greeting);
	}
	const path = store.getPathToHead(storyId);
	const firstAssistantOnPath = path.find((node) => node.role === "assistant");
	push(firstAssistantOnPath?.raw);

	for (const node of store.listStoryNodes(storyId)) {
		if (node.parentId === null && node.role === "assistant") {
			push(node.raw);
		}
	}
	return out;
}

function readArchivedRegexScripts(
	store: StoryStore,
	storyId: string,
): readonly JsonValue[] {
	const raw = store.getStoryValue(storyId, "compat.st.cardAssets");
	if (!isJsonObject(raw) || !Array.isArray(raw.regexScripts)) return [];
	return raw.regexScripts;
}

function buildCharacterBook(
	store: StoryStore,
	storyId: string,
	entities: readonly Entity[],
	profilesByEntity: ReadonlyMap<string, EntityProfile>,
	name: string,
): JsonObject | undefined {
	const { embedded, additionalLore, migratedAxioms, migratedEntities } =
		readCharacterBookSources(store, storyId, profilesByEntity);
	const entries = embedded?.entries ?? [];
	let nextId = entries.length;
	const seenSignatures = new Set<string>();

	const appendEntry = (input: {
		readonly title: string;
		readonly content: string;
		readonly keys: readonly string[];
		readonly constant: boolean;
		readonly enabled: boolean;
		readonly insertionOrder: number;
	}) => {
		const title = input.title.trim();
		const content = input.content.trim();
		if (title.length === 0 || content.length === 0) return;
		const normalizedKeys = [
			...new Set(input.keys.map((k) => k.trim()).filter((k) => k.length > 0)),
		];
		const keys =
			normalizedKeys.length > 0 || input.constant ? normalizedKeys : [title];
		const signature = JSON.stringify([
			title.toLowerCase(),
			content,
			keys,
			input.constant,
			input.enabled,
		]);
		if (seenSignatures.has(signature)) return;
		seenSignatures.add(signature);
		while (embedded?.usedIds.has(String(nextId))) nextId++;
		entries.push({
			id: nextId++,
			keys,
			secondary_keys: [],
			comment: title,
			name: title,
			content,
			constant: input.constant,
			selective: false,
			insertion_order: input.insertionOrder,
			enabled: input.enabled,
			position: "before_char",
			extensions: {
				position: 0,
				depth: 4,
				probability: 100,
				useProbability: true,
			},
		});
	};

	const axioms = store.listWorldAxioms(storyId, { enabledOnly: true });
	for (const [index, axiom] of axioms.entries()) {
		const original = migratedAxioms.get(axiom.id);
		if (original?.name === axiom.title && original.content === axiom.content)
			continue;
		appendEntry({
			title: axiom.title,
			content: axiom.content,
			keys: [axiom.title],
			constant: true,
			enabled: true,
			insertionOrder: 10 + index,
		});
	}

	for (const [index, entity] of entities.entries()) {
		if (migratedEntities.has(entity.id)) continue;
		const profile = profilesByEntity.get(entity.id);
		if (profile === undefined) continue;
		const content = formatProfileContent(entity, profile);
		if (content.length === 0) continue;
		appendEntry({
			title: entity.name,
			content,
			keys: [entity.name, ...entity.aliases],
			constant:
				profile.roleInStory === "protagonist" || profile.roleInStory === "main",
			enabled: true,
			insertionOrder: 50 + index,
		});
	}

	for (const [index, { entry, disabled }] of additionalLore.entries()) {
		appendEntry({
			title: entry.name,
			content: entry.content,
			keys: entry.keywords,
			constant: entry.constant,
			enabled: !disabled,
			insertionOrder: 100 + index,
		});
	}

	if (embedded === undefined && entries.length === 0) return undefined;
	return { ...(embedded?.book ?? { name }), entries };
}

export interface BuiltCharacterCardPayloads {
	readonly cardName: string;
	readonly ccv2: JsonObject;
	readonly ccv3: JsonObject;
}

/**
 * 将 Dramaticer 原生故事（角色、世界公理、人物档案、开场白、规则、文风示范与世界书）
 * 尽力映射为标准 CCv2 + CCv3 角色卡 JSON（严守 I15：仅收口于 `st-compat`）。
 */
export function buildStoryCharacterCardPayloads(
	store: StoryStore,
	storyId: string,
	options: {
		readonly declaredAssets?: readonly JsonObject[];
	} = {},
): BuiltCharacterCardPayloads {
	const story = store.getStory(storyId);
	if (story === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const settings = store.getStorySettings(storyId);
	const entities = store.listEntities(storyId);
	const profiles = store.listEntityProfiles(storyId);
	const profilesByEntity = new Map(profiles.map((p) => [p.entityId, p]));
	const primaryEntity = pickPrimaryEntity(
		entities,
		profilesByEntity,
		settings?.cardName ?? null,
	);
	const primaryProfile =
		primaryEntity === null ? undefined : profilesByEntity.get(primaryEntity.id);

	const cardName =
		settings?.cardName?.trim() ||
		primaryEntity?.name.trim() ||
		story.title.trim() ||
		"未命名角色";

	const descriptionParts: string[] = [];
	const rawPrompt = settings?.characterPrompt?.trim() ?? "";
	if (rawPrompt.length > 0) {
		descriptionParts.push(rawPrompt);
	} else if (primaryEntity !== null && primaryProfile !== undefined) {
		const formatted = formatProfileContent(primaryEntity, primaryProfile);
		if (formatted.length > 0) descriptionParts.push(formatted);
	}
	const description =
		descriptionParts.length > 0
			? descriptionParts.join("\n\n")
			: `故事标题：${story.title}`;

	const personality =
		primaryProfile !== undefined && primaryProfile.habits.length > 0
			? primaryProfile.habits.join("；")
			: "";

	const axioms = store.listWorldAxioms(storyId, { enabledOnly: true });
	const scenario =
		axioms.length > 0
			? axioms
					.slice(0, 4)
					.map((item) => `【${item.title}】${item.content.trim()}`)
					.join("\n")
			: story.title;

	const greetings = collectStoryGreetings(store, storyId);
	const firstMessage = greetings[0] ?? "";
	const alternateGreetings = greetings.slice(1);

	const exemplars = readStyleExemplars(store, storyId);
	const mesExample = exemplars.join("\n\n");

	const rules = store.listStoryRules(storyId).map((rule) => {
		const resourceNote =
			rule.resource !== null
				? `，消耗 ${rule.resource.path.join(".")} × ${rule.resource.cost}`
				: "";
		return `检定规则「${rule.label}」：目标 ${rule.target}，难度 d20>=${rule.difficulty}${resourceNote}`;
	});
	const systemPrompt = rules.join("\n");

	const characterBook = buildCharacterBook(
		store,
		storyId,
		entities,
		profilesByEntity,
		story.title || cardName,
	);

	const regexScripts = readArchivedRegexScripts(store, storyId);
	const extensions: JsonObject =
		regexScripts.length > 0 ? { regex_scripts: [...regexScripts] } : {};

	const depthPrompt = store.getStoryValue(storyId, CHARACTER_DEPTH_PROMPT_KEY);
	if (isJsonObject(depthPrompt)) extensions.depth_prompt = depthPrompt;
	const sharedData: JsonObject = {
		name: cardName,
		description,
		personality,
		scenario,
		first_mes: firstMessage,
		mes_example: mesExample,
		creator_notes: `由 Dramaticer 从故事《${story.title}》导出`,
		system_prompt: systemPrompt,
		post_history_instructions: "",
		alternate_greetings: alternateGreetings,
		tags: ["Dramaticer"],
		creator: "Dramaticer",
		character_version: "1.0",
		extensions,
		...(characterBook === undefined ? {} : { character_book: characterBook }),
	};

	const ccv2: JsonObject = {
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: sharedData,
	};

	const ccv3Data: JsonObject = {
		...sharedData,
		group_only_greetings: [],
		...(options.declaredAssets !== undefined &&
		options.declaredAssets.length > 0
			? { assets: [...options.declaredAssets] }
			: {}),
	};

	const ccv3: JsonObject = {
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: ccv3Data,
	};

	return { cardName, ccv2, ccv3 };
}

function buildCharxExport(
	store: StoryStore,
	storyId: string,
	options: CardContentExportOptions,
): CardContentExportResult {
	const coverBytes =
		options.cover !== undefined &&
		options.cover !== null &&
		options.cover.bytes.byteLength > 0
			? options.cover.bytes
			: buildDefaultCardPng();
	const coverMediaType =
		options.cover !== undefined &&
		options.cover !== null &&
		options.cover.bytes.byteLength > 0
			? options.cover.mediaType
			: "image/png";
	const coverExt = extensionForMediaType(coverMediaType);
	const coverPath = `assets/icon/main.${coverExt}`;

	const declaredAssets: JsonObject[] = [
		{
			type: "icon",
			uri: `embeded://${coverPath}`,
			name: "main",
			ext: coverExt,
		},
	];

	const zipFiles: Record<string, [Uint8Array, { level: 0 | 6 }]> = {
		[coverPath]: [new Uint8Array(coverBytes), { level: 0 }],
	};

	const portraits: readonly CardExportMediaAsset[] = options.portraits ?? [];
	const seenPortraitNames = new Set<string>();
	let portraitSeq = 1;
	for (const portrait of portraits) {
		const name = portrait.name.trim();
		if (
			name.length === 0 ||
			seenPortraitNames.has(name.toLowerCase()) ||
			portrait.bytes.byteLength === 0
		) {
			continue;
		}
		seenPortraitNames.add(name.toLowerCase());
		const ext = extensionForMediaType(portrait.mediaType);
		const archivePath = `assets/portrait/portrait-${portraitSeq}.${ext}`;
		portraitSeq += 1;
		declaredAssets.push({
			type: "portrait",
			uri: `embeded://${archivePath}`,
			name,
			ext,
		});
		zipFiles[archivePath] = [new Uint8Array(portrait.bytes), { level: 0 }];
	}

	const { cardName, ccv3 } = buildStoryCharacterCardPayloads(store, storyId, {
		declaredAssets,
	});
	const cardJsonBytes = new Uint8Array(
		Buffer.from(`${JSON.stringify(ccv3, null, 2)}\n`, "utf8"),
	);
	zipFiles["card.json"] = [cardJsonBytes, { level: 6 }];

	const bytes = zipSync(zipFiles);
	const stem = sanitizeFileStem(cardName, storyId);
	return {
		format: "charx",
		fileName: `${stem}.charx`,
		mediaType: "application/zip",
		bytes,
	};
}

/** 导出故事为标准 ST 角色卡 `.png`（双写 `chara` + `ccv3`）或 `.charx`（CCv3 ZIP）。 */
export function exportStoryCharacterCard(
	store: StoryStore,
	storyId: string,
	options: CardContentExportOptions,
): CardContentExportResult {
	if (options.format === "charx") {
		return buildCharxExport(store, storyId, options);
	}
	const { cardName, ccv2, ccv3 } = buildStoryCharacterCardPayloads(
		store,
		storyId,
	);
	const basePng =
		options.cover !== undefined &&
		options.cover !== null &&
		options.cover.bytes.byteLength > 0 &&
		isPngBytes(options.cover.bytes)
			? options.cover.bytes
			: buildDefaultCardPng();
	const bytes = injectPngCharacterCardChunks(
		basePng,
		JSON.stringify(ccv2),
		JSON.stringify(ccv3),
	);
	const stem = sanitizeFileStem(cardName, storyId);
	return {
		format: "png",
		fileName: `${stem}.png`,
		mediaType: "image/png",
		bytes,
	};
}
