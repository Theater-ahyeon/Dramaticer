import {
	MAX_STYLE_EXEMPLARS,
	MAX_STYLE_EXEMPLAR_CHARS,
	type SessionZeroCalibration,
	type SessionZeroUpdateInput,
	WRITING_DIAL_CATALOG,
	WRITING_DIAL_CHOICES,
	WRITING_DIAL_LABELS,
	WRITING_DIAL_SWITCH_META,
	WRITING_MODE_DESCRIPTORS,
	type WritingDialChoiceMeta,
	type WritingDialId,
	type WritingDialMeta,
	type WritingDials,
	type WritingPresetMapping,
	type WritingView,
} from "../domain/writing.js";
import { type JsonObject, isJsonObject } from "../json.js";
import { bumpWritingRevision } from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";
import { readWritingEntries } from "./writing-entries.js";

export {
	MAX_STYLE_EXEMPLARS,
	MAX_STYLE_EXEMPLAR_CHARS,
	type SessionZeroCalibration,
	type SessionZeroUpdateInput,
	WRITING_DIAL_CATALOG,
	WRITING_DIAL_CHOICES,
	WRITING_DIAL_LABELS,
	WRITING_DIAL_SWITCH_META,
	WRITING_MODE_DESCRIPTORS,
	type WritingDialChoiceMeta,
	type WritingDialId,
	type WritingDialMeta,
	type WritingDials,
	type WritingPresetMapping,
	type WritingView,
};

/** 故事级配置里记「玩家选了规划写法」的键；存储层的回合模式仍是快速或深度。 */
export const WRITING_MODE_KEY = "writingMode";

export const DEFAULT_WRITING_DIALS: WritingDials = {
	style: "card",
	person: "second",
	protagonistPerson: "inherit",
	characterPerson: "third",
	length: "medium",
	pace: "medium",
	rating: "card",
	thinking: "low",
	inputHandling: "strict",
	actForMe: false,
	antiSycophancy: false,
	antiGrease: false,
	stylePack: true,
};

const DIAL_SENTENCES: {
	readonly [K in WritingDialId]?: Readonly<Record<string, string>>;
} = {
	style: {
		cold: "文风：冷叙述。少形容词，多写动作与物件，不替人物解释心情。",
		rich: "文风：细腻。把感官细节与人物的细微反应写出来。",
		spoken: "文风：口语。句子短，像当面讲故事。",
	},
	person: {
		first: "人称：用第一人称「我」叙述玩家角色。",
		third: "人称：用第三人称叙述玩家角色，称呼其名字或「他/她」。",
	},
	characterPerson: {
		first: "角色人称：叙述其他主要角色视角时，可用多视角第一人称展开。",
	},
	length: {
		short: "长度：这一楼写短，两三段以内。",
		long: "长度：这一楼写长，把场面完整展开。",
	},
	pace: {
		slow: "节奏：慢。停在眼前的场面里，不急着推进。",
		fast: "节奏：快。少铺垫，每一楼都让局面有变化。",
	},
	rating: {
		restrained: "尺度：收敛。亲密与暴力的内容点到为止，不做露骨描写。",
	},
	thinking: {
		off: "思考：不用在正文前推理，直接写眼前的场面。",
		high: "思考：动笔前多想一步，理清人物的动机与这一楼的因果。",
	},
};

const KV_OVERRIDES = "writing.overrides";
const KV_RECOMMENDED = "writing.recommended";
const KV_PRESET = "writing.preset";
export const KV_EXEMPLARS = "writing.exemplars";
export const KV_SESSION_ZERO = "craft.session_zero";
export const KV_ASSISTANT_PREFILL = "writing.assistant_prefill";

/** 只留下合法的选项值；来历不明的字段直接丢掉。 */
export function sanitizeWritingDials(value: unknown): Partial<WritingDials> {
	if (!isJsonObject(value)) return {};
	const result: Record<string, unknown> = {};
	for (const id of Object.keys(WRITING_DIAL_CHOICES) as WritingDialId[]) {
		const choice = value[id];
		if (
			typeof choice === "string" &&
			(WRITING_DIAL_CHOICES[id] as readonly string[]).includes(choice)
		) {
			result[id] = choice;
		}
	}
	if (typeof value.actForMe === "boolean") result.actForMe = value.actForMe;
	if (typeof value.antiSycophancy === "boolean") {
		result.antiSycophancy = value.antiSycophancy;
	}
	if (typeof value.antiGrease === "boolean") {
		result.antiGrease = value.antiGrease;
	}
	if (typeof value.stylePack === "boolean") result.stylePack = value.stylePack;
	return result as Partial<WritingDials>;
}

function readPreset(
	store: StoryStore,
	storyId: string,
): WritingPresetMapping | null {
	const value = store.getStoryValue(storyId, KV_PRESET);
	if (!isJsonObject(value) || typeof value.packText !== "string") return null;
	return {
		name: typeof value.name === "string" ? value.name : "",
		total: typeof value.total === "number" ? value.total : 0,
		mapped: typeof value.mapped === "number" ? value.mapped : 0,
		packCount: typeof value.packCount === "number" ? value.packCount : 0,
		packText: value.packText,
	};
}

export function sanitizeStyleExemplars(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (trimmed.length === 0) continue;
		out.push(trimmed.slice(0, MAX_STYLE_EXEMPLAR_CHARS));
		if (out.length >= MAX_STYLE_EXEMPLARS) break;
	}
	return out;
}

export function readStyleExemplars(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): string[] {
	return sanitizeStyleExemplars(store.getStoryValue(storyId, KV_EXEMPLARS));
}

export function writeStyleExemplars(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	exemplars: readonly string[],
): string[] {
	const clean = sanitizeStyleExemplars(exemplars);
	store.setStoryValue(
		storyId,
		KV_EXEMPLARS,
		clean.length === 0 ? null : [...clean],
	);
	bumpWritingRevision(store, storyId);
	return clean;
}

export function readSessionZero(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): SessionZeroCalibration | null {
	const raw = store.getStoryValue(storyId, KV_SESSION_ZERO);
	if (!isJsonObject(raw)) return null;
	const entryPoint =
		typeof raw.entryPoint === "string" ? raw.entryPoint.trim() : "";
	const initialTension =
		typeof raw.initialTension === "string" ? raw.initialTension.trim() : "";
	const boundaries =
		typeof raw.boundaries === "string" ? raw.boundaries.trim() : "";
	const completedAt =
		typeof raw.completedAt === "string" && raw.completedAt.trim().length > 0
			? raw.completedAt.trim()
			: null;
	if (
		entryPoint.length === 0 &&
		initialTension.length === 0 &&
		boundaries.length === 0 &&
		completedAt === null
	) {
		return null;
	}
	return { entryPoint, initialTension, boundaries, completedAt };
}

export function writeSessionZero(
	store: Pick<StoryStore, "getStoryValue" | "setStoryValue">,
	storyId: string,
	input: SessionZeroUpdateInput,
): {
	readonly sessionZero: SessionZeroCalibration | null;
	readonly exemplars: readonly string[];
} {
	if (input.skipped === true) {
		const completedAt = new Date().toISOString();
		const existing = readSessionZero(store, storyId);
		const saved: SessionZeroCalibration = {
			entryPoint: existing?.entryPoint ?? "",
			initialTension: existing?.initialTension ?? "",
			boundaries: existing?.boundaries ?? "",
			completedAt,
		};
		store.setStoryValue(storyId, KV_SESSION_ZERO, {
			entryPoint: saved.entryPoint,
			initialTension: saved.initialTension,
			boundaries: saved.boundaries,
			completedAt: saved.completedAt,
		});
		bumpWritingRevision(store, storyId);
		return {
			sessionZero: saved,
			exemplars: readStyleExemplars(store, storyId),
		};
	}
	const existing = readSessionZero(store, storyId);
	const entryPoint =
		input.entryPoint !== undefined
			? input.entryPoint.trim().slice(0, 400)
			: (existing?.entryPoint ?? "");
	const initialTension =
		input.initialTension !== undefined
			? input.initialTension.trim().slice(0, 400)
			: (existing?.initialTension ?? "");
	const boundaries =
		input.boundaries !== undefined
			? input.boundaries.trim().slice(0, 400)
			: (existing?.boundaries ?? "");
	const saved: SessionZeroCalibration = {
		entryPoint,
		initialTension,
		boundaries,
		completedAt: existing?.completedAt ?? new Date().toISOString(),
	};
	store.setStoryValue(storyId, KV_SESSION_ZERO, {
		entryPoint: saved.entryPoint,
		initialTension: saved.initialTension,
		boundaries: saved.boundaries,
		completedAt: saved.completedAt,
	});
	if (input.exemplars !== undefined) {
		const clean = sanitizeStyleExemplars(input.exemplars);
		store.setStoryValue(
			storyId,
			KV_EXEMPLARS,
			clean.length === 0 ? null : [...clean],
		);
	}
	bumpWritingRevision(store, storyId);
	return {
		sessionZero: saved,
		exemplars: readStyleExemplars(store, storyId),
	};
}

/** 生效的写作选项：默认值、卡的推荐、玩家的调整，后面的盖住前面的。 */
export function readWritingView(
	store: StoryStore,
	storyId: string,
): WritingView {
	const recommendedRaw = store.getStoryValue(storyId, KV_RECOMMENDED);
	const recommended =
		recommendedRaw === null ? null : sanitizeWritingDials(recommendedRaw);
	const overrides = sanitizeWritingDials(
		store.getStoryValue(storyId, KV_OVERRIDES),
	);
	const preset = readPreset(store, storyId);
	const merged = {
		...DEFAULT_WRITING_DIALS,
		...(recommended ?? {}),
		...overrides,
	};
	const resolvedInputHandling =
		overrides.inputHandling ??
		(overrides.actForMe !== undefined
			? overrides.actForMe
				? "followthrough"
				: "strict"
			: (recommended?.inputHandling ??
				(recommended?.actForMe !== undefined
					? recommended.actForMe
						? "followthrough"
						: "strict"
					: merged.inputHandling)));
	const resolvedActForMe = resolvedInputHandling === "followthrough";
	return {
		dials: {
			...merged,
			inputHandling: resolvedInputHandling,
			actForMe: resolvedActForMe,
		},
		recommended,
		overrides,
		preset:
			preset === null
				? null
				: {
						name: preset.name,
						total: preset.total,
						mapped: preset.mapped,
						packCount: preset.packCount,
					},
		entries: readWritingEntries(store, storyId),
		exemplars: readStyleExemplars(store, storyId),
		sessionZero: readSessionZero(store, storyId),
	};
}

/** 玩家调整几个选项；传 null 表示清掉全部调整，回到卡的推荐。 */
export function writeWritingOverrides(
	store: StoryStore,
	storyId: string,
	patch: unknown,
): WritingView {
	if (patch === null) {
		store.setStoryValue(storyId, KV_OVERRIDES, null);
		bumpWritingRevision(store, storyId);
		return readWritingView(store, storyId);
	}
	const prev = sanitizeWritingDials(store.getStoryValue(storyId, KV_OVERRIDES));
	const sanitizedPatch = sanitizeWritingDials(patch);
	const next = writingDialsToJson({
		...prev,
		...sanitizedPatch,
	});
	if (sanitizedPatch.inputHandling !== undefined) {
		next.actForMe = sanitizedPatch.inputHandling === "followthrough";
	} else if (sanitizedPatch.actForMe !== undefined) {
		next.inputHandling = sanitizedPatch.actForMe
			? "followthrough"
			: prev.inputHandling === "polish"
				? "polish"
				: "strict";
	}
	store.setStoryValue(storyId, KV_OVERRIDES, next);
	bumpWritingRevision(store, storyId);
	return readWritingView(store, storyId);
}

function writingDialsToJson(dials: Partial<WritingDials>): JsonObject {
	const serialized: JsonObject = {};
	for (const [key, value] of Object.entries(dials)) {
		if (typeof value === "string" || typeof value === "boolean") {
			serialized[key] = value;
		}
	}
	return serialized;
}

/** 卡的推荐写作选项；载入卡时写一次，升级卡时更新。 */
export function saveRecommendedWriting(
	store: StoryStore,
	storyId: string,
	recommended: unknown,
): void {
	const clean = sanitizeWritingDials(recommended);
	store.setStoryValue(
		storyId,
		KV_RECOMMENDED,
		Object.keys(clean).length === 0 ? null : writingDialsToJson(clean),
	);
	bumpWritingRevision(store, storyId);
}

/** 保存一次预设导入的对应结果；预设里对应到选项的部分同时成为玩家的调整。 */
export function saveWritingPreset(
	store: StoryStore,
	storyId: string,
	mapping: WritingPresetMapping,
	dials: Partial<WritingDials>,
): WritingView {
	store.setStoryValue(storyId, KV_PRESET, {
		name: mapping.name,
		total: mapping.total,
		mapped: mapping.mapped,
		packCount: mapping.packCount,
		packText: mapping.packText,
	});
	return writeWritingOverrides(store, storyId, dials);
}

/**
 * 把写作选项换成紧贴生成位置的一段要求。取默认值的选项不产生文字；
 * 「替我行动」关闭或「严格防抢话」时固定附一条不替玩家行动的要求。
 */
export function formatWritingDials(
	store: StoryStore,
	storyId: string,
): string | null {
	const view = readWritingView(store, storyId);
	const lines: string[] = [];
	const effectivePerson =
		view.dials.protagonistPerson !== "inherit"
			? view.dials.protagonistPerson
			: view.dials.person;
	if (view.dials.style !== "card") {
		const sentence = DIAL_SENTENCES.style?.[view.dials.style];
		if (sentence !== undefined) lines.push(sentence);
	}
	if (effectivePerson !== "second") {
		const sentence = DIAL_SENTENCES.person?.[effectivePerson];
		if (sentence !== undefined) lines.push(sentence);
	}
	if (view.dials.characterPerson !== "third") {
		const sentence =
			DIAL_SENTENCES.characterPerson?.[view.dials.characterPerson];
		if (sentence !== undefined) lines.push(sentence);
	}
	for (const id of ["length", "pace", "rating", "thinking"] as const) {
		const sentence = DIAL_SENTENCES[id]?.[view.dials[id]];
		if (sentence !== undefined) lines.push(sentence);
	}
	const handling = view.dials.inputHandling;
	if (handling === "strict") {
		lines.push(
			"不要替玩家角色说话、行动或做决定；写到需要玩家回应的地方就停。",
		);
	} else if (handling === "polish") {
		lines.push(
			"输入处理：仅润色或补足玩家输入里的神态与画面细节，不替玩家做新决定或推进未输入的行动。",
		);
	}
	if (view.dials.antiSycophancy) {
		lines.push(
			"关系边界：角色保持各自立场、利益与尊严，不无条件顺从或强行讨好玩家角色。",
		);
	}
	if (view.dials.antiGrease) {
		lines.push(
			"行文质地：用具体动作与感官细节表达情绪，语言克制自然，不使用油腻套话与空洞排比。",
		);
	}
	// 有写作条目时，预设里对应不上的内容已经按条目各自的位置放进上下文，不再拼成文风包。
	const preset =
		view.dials.stylePack && readWritingEntries(store, storyId).length === 0
			? readPreset(store, storyId)
			: null;
	if (preset !== null && preset.packText.trim().length > 0) {
		lines.push(`文风包（${preset.name}）：\n${preset.packText}`);
	}
	if (lines.length === 0) return null;
	return `【写作要求】\n${lines.join("\n")}`;
}

export function formatStyleExemplars(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
	maxTotalChars = 700,
): string | null {
	const exemplars = readStyleExemplars(store, storyId);
	if (exemplars.length === 0) return null;
	const parts: string[] = [];
	let used = 0;
	for (let i = 0; i < exemplars.length; i += 1) {
		const text = exemplars[i] ?? "";
		const remaining = maxTotalChars - used;
		if (remaining <= 40) break;
		const clipped =
			text.length > remaining ? `${text.slice(0, remaining - 1)}…` : text;
		parts.push(`片段 ${i + 1}：${clipped}`);
		used += clipped.length;
	}
	if (parts.length === 0) return null;
	return `【文风示范（模仿节奏与语感，不抄具体情节）】\n${parts.join("\n")}`;
}

export function formatSessionZero(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): string | null {
	const sz = readSessionZero(store, storyId);
	if (sz === null) return null;
	const lines: string[] = [];
	if (sz.entryPoint.length > 0) lines.push(`主角切入点：${sz.entryPoint}`);
	if (sz.initialTension.length > 0) {
		lines.push(`初始关系张力：${sz.initialTension}`);
	}
	if (sz.boundaries.length > 0) lines.push(`创作边界：${sz.boundaries}`);
	if (lines.length === 0) return null;
	return `【开局校准】\n${lines.join("\n")}`;
}

export function readAssistantPrefill(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): string | null {
	const raw = store.getStoryValue(storyId, KV_ASSISTANT_PREFILL);
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? raw : null;
}

export function writeAssistantPrefill(
	store: Pick<StoryStore, "setStoryValue">,
	storyId: string,
	prefill: string | null,
): void {
	const value =
		typeof prefill === "string" && prefill.trim().length > 0 ? prefill : null;
	store.setStoryValue(storyId, KV_ASSISTANT_PREFILL, value);
}
