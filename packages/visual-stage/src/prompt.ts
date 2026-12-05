import { type JsonObject, readStateValue } from "@dramaticer/core";
import {
	type CharacterVisualProfile,
	type CompileImagePromptInput,
	type CompiledImagePrompt,
	DEFAULT_IMAGE_NEGATIVE_PROMPT,
	DEFAULT_IMAGE_NEGATIVE_TAGS,
	IMAGE_SHOTS,
	type ImagePromptRequest,
	type ImageShot,
	MAX_IMAGE_PROMPT_CHARACTERS,
	isImagePromptStyle,
	isImageShot,
} from "@dramaticer/protocol";
import { resolveEffectiveLockedFields } from "./domain-profiles.js";
import {
	type LiveVisualContext,
	resolveUnlockedLiveTraitsForCharacter,
} from "./live-state.js";

export {
	type CharacterVisualProfile,
	type CompileImagePromptInput,
	type CompiledImagePrompt,
	DEFAULT_IMAGE_NEGATIVE_PROMPT,
	DEFAULT_IMAGE_NEGATIVE_TAGS,
};

export interface CompileImagePromptOptions extends CompileImagePromptInput {
	readonly liveContext?: LiveVisualContext;
}

const SHOT_LABELS: Readonly<Record<ImageShot, string>> = {
	"close-up": "特写",
	medium: "中景",
	wide: "远景",
	scenery: "风景",
};

function requireText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}

function normalizeRequest(request: ImagePromptRequest): {
	readonly characters: readonly string[];
	readonly scene: string;
	readonly shot: ImageShot | null;
	readonly mood: string | null;
} {
	const scene = requireText(request.scene, "生图请求的 scene");
	const characters: string[] = [];
	const seen = new Set<string>();
	if (request.characters !== undefined) {
		if (!Array.isArray(request.characters)) {
			throw new Error("生图请求的 characters 必须是字符串数组");
		}
		if (request.characters.length > MAX_IMAGE_PROMPT_CHARACTERS) {
			throw new Error(
				`生图请求的 characters 最多 ${MAX_IMAGE_PROMPT_CHARACTERS} 个`,
			);
		}
		for (const [index, item] of request.characters.entries()) {
			const name = requireText(item, `生图请求的 characters[${index}]`);
			if (seen.has(name)) continue;
			seen.add(name);
			characters.push(name);
		}
	}
	let shot: ImageShot | null = null;
	if (request.shot !== undefined) {
		if (!isImageShot(request.shot)) {
			throw new Error(`生图请求的 shot 必须是 ${IMAGE_SHOTS.join("、")} 之一`);
		}
		shot = request.shot;
	}
	const mood =
		request.mood === undefined
			? null
			: requireText(request.mood, "生图请求的 mood");
	return { characters, scene, shot, mood };
}

function findProfile(
	profiles: readonly CharacterVisualProfile[],
	character: string,
): CharacterVisualProfile | null {
	return profiles.find((profile) => profile.character === character) ?? null;
}

function resolveOutfit(
	profile: CharacterVisualProfile,
	state: JsonObject,
	outfitOverride: string | null,
): string {
	const locks = new Set(resolveEffectiveLockedFields(profile));
	if (locks.has("outfit")) {
		return profile.defaultOutfit;
	}
	if (profile.outfitPath !== null) {
		const value = readStateValue(state, profile.outfitPath);
		if (typeof value === "string" && value.trim().length > 0) {
			return value.trim();
		}
	}
	if (outfitOverride !== null && outfitOverride.trim().length > 0) {
		return outfitOverride.trim();
	}
	return profile.defaultOutfit;
}

function appendLiveSceneExtras(
	liveContext: LiveVisualContext | undefined,
	addPart: (value: string) => void,
): void {
	if (liveContext === undefined) return;
	if (liveContext.scene.place) addPart(liveContext.scene.place);
	if (liveContext.scene.weather) addPart(liveContext.scene.weather);
	if (liveContext.scene.atmosphere) addPart(liveContext.scene.atmosphere);
}

function compileTags(
	input: CompileImagePromptOptions,
	request: ReturnType<typeof normalizeRequest>,
): CompiledImagePrompt {
	const tags: string[] = [];
	const seen = new Set<string>();
	const addTag = (value: string): void => {
		const tag = value.trim();
		if (tag.length === 0 || seen.has(tag)) return;
		seen.add(tag);
		tags.push(tag);
	};
	const negativeTags: string[] = [];
	const seenNegative = new Set<string>();
	const addNegative = (value: string): void => {
		const tag = value.trim();
		if (tag.length === 0 || seenNegative.has(tag)) return;
		seenNegative.add(tag);
		negativeTags.push(tag);
	};
	const missingProfiles: string[] = [];
	for (const character of request.characters) {
		const profile = findProfile(input.profiles, character);
		if (profile === null) {
			missingProfiles.push(character);
			addTag(character);
			continue;
		}
		for (const tag of profile.base) addTag(tag);
		const live = resolveUnlockedLiveTraitsForCharacter(
			profile,
			input.liveContext,
		);
		addTag(resolveOutfit(profile, input.state, live.outfitOverride));
		for (const trait of live.extraTraits) addTag(trait);
		for (const tag of profile.negative) addNegative(tag);
	}
	addTag(request.scene);
	appendLiveSceneExtras(input.liveContext, addTag);
	if (request.shot !== null) addTag(request.shot);
	if (request.mood !== null) addTag(request.mood);
	for (const tag of DEFAULT_IMAGE_NEGATIVE_TAGS) addNegative(tag);
	return {
		prompt: tags.join(", "),
		negativePrompt: negativeTags.join(", "),
		missingProfiles,
	};
}

function compileNatural(
	input: CompileImagePromptOptions,
	request: ReturnType<typeof normalizeRequest>,
): CompiledImagePrompt {
	const missingProfiles: string[] = [];
	const descriptions: string[] = [];
	for (const character of request.characters) {
		const profile = findProfile(input.profiles, character);
		if (profile === null) {
			missingProfiles.push(character);
			descriptions.push(character);
			continue;
		}
		const live = resolveUnlockedLiveTraitsForCharacter(
			profile,
			input.liveContext,
		);
		const traits = [
			...profile.base,
			resolveOutfit(profile, input.state, live.outfitOverride),
			...live.extraTraits,
		];
		descriptions.push(`${character}（${traits.join("，")}）`);
	}
	const sentences: string[] = [request.scene];
	if (input.liveContext !== undefined) {
		const sceneParts: string[] = [];
		appendLiveSceneExtras(input.liveContext, (value) => {
			if (!request.scene.includes(value)) sceneParts.push(value);
		});
		if (sceneParts.length > 0) {
			sentences.push(`环境：${sceneParts.join("，")}`);
		}
	}
	if (descriptions.length > 0) {
		sentences.push(`人物：${descriptions.join("；")}`);
	}
	if (request.shot !== null) {
		sentences.push(`镜头：${SHOT_LABELS[request.shot]}`);
	}
	if (request.mood !== null) sentences.push(`气氛：${request.mood}`);
	const negativeTags: string[] = [];
	const seenNegative = new Set<string>();
	const addNegative = (value: string): void => {
		const tag = value.trim();
		if (tag.length === 0 || seenNegative.has(tag)) return;
		seenNegative.add(tag);
		negativeTags.push(tag);
	};
	for (const character of request.characters) {
		const profile = findProfile(input.profiles, character);
		if (profile === null) continue;
		for (const tag of profile.negative) addNegative(tag);
	}
	for (const tag of DEFAULT_IMAGE_NEGATIVE_TAGS) addNegative(tag);
	return {
		prompt: `${sentences.join("。")}。`,
		negativePrompt: negativeTags.join(", "),
		missingProfiles,
	};
}

/**
 * 把视觉档案、台账状态与可选实时上下文编译成生图提示词。
 * 未传 `liveContext` 时为纯函数：同一输入逐字节相同，且尊重 `lockedFields`。
 */
export function compileImagePrompt(
	input: CompileImagePromptOptions,
): CompiledImagePrompt {
	if (!isImagePromptStyle(input.style)) {
		throw new Error("生图提示词风格必须是 tags 或 natural");
	}
	const request = normalizeRequest(input.request);
	return input.style === "tags"
		? compileTags(input, request)
		: compileNatural(input, request);
}
