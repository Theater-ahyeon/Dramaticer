import type {
	CharacterOutfit,
	CharacterVisualProfile,
	VisualSlotPart,
	VisualSlotView,
} from "@dramaticer/protocol";

export const VISUAL_EXPAND_STATES = ["clothed", "bare", "hidden"] as const;

export type VisualExpandState = (typeof VISUAL_EXPAND_STATES)[number];

export function isVisualExpandState(
	value: unknown,
): value is VisualExpandState {
	return (
		typeof value === "string" &&
		(VISUAL_EXPAND_STATES as readonly string[]).includes(value)
	);
}

export interface ExpandVisualProfileInput {
	readonly profile: CharacterVisualProfile;
	readonly view: VisualSlotView;
	readonly visiblePart: VisualSlotPart;
	readonly state: VisualExpandState;
	/** 着装状态下附带的独立服装；缺省时不附带服装标签。 */
	readonly outfit?: CharacterOutfit | null;
}

export interface ExpandedVisualProfile {
	readonly tags: readonly string[];
	readonly usedBase: boolean;
}

function appendUnique(target: string[], tags: readonly string[]): void {
	const seen = new Set(target);
	for (const raw of tags) {
		const tag = raw.trim();
		if (tag.length === 0 || seen.has(tag)) continue;
		seen.add(tag);
		target.push(tag);
	}
}

/**
 * 按视角、可见部位与着装状态展开角色分格视觉档案，并结合独立服装的上身/全身可见性拼标签。
 */
export function expandVisualProfile(
	input: ExpandVisualProfileInput,
): ExpandedVisualProfile {
	if (
		input.outfit !== undefined &&
		input.outfit !== null &&
		input.outfit.character !== input.profile.character
	) {
		throw new Error(
			`服装 ${input.outfit.name} 属于 ${input.outfit.character}，不能用在 ${input.profile.character} 身上`,
		);
	}
	if (input.state === "hidden") {
		return { tags: [], usedBase: false };
	}
	const cell = input.profile.slots[input.visiblePart][input.view][input.state];
	const tags: string[] = [];
	let usedBase = false;
	if (cell.length > 0) {
		appendUnique(tags, cell);
	} else {
		appendUnique(tags, input.profile.base);
		usedBase = true;
	}
	if (
		input.state === "clothed" &&
		input.outfit !== undefined &&
		input.outfit !== null
	) {
		const upperTags =
			input.visiblePart === "upper" || input.visiblePart === "full"
				? input.outfit.upperVisible
				: input.outfit.upperHidden;
		const fullTags =
			input.visiblePart === "full"
				? input.outfit.fullVisible
				: input.outfit.fullHidden;
		appendUnique(tags, upperTags);
		appendUnique(tags, fullTags);
	}
	return { tags, usedBase };
}
