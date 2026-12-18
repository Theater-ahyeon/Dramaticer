import type { PromptPostProcessingMode } from "@dramaticer/protocol";

export interface PromptItem {
	readonly identifier: string;
	readonly name: string;
	readonly role: "system" | "user" | "assistant";
	readonly content: string;
	readonly enabled: boolean;
	readonly marker?: boolean;
}

export interface SamplingDraft {
	readonly temperature: string;
	readonly topP: string;
	readonly topK: string;
	readonly minP: string;
	readonly frequencyPenalty: string;
	readonly presencePenalty: string;
	readonly repetitionPenalty: string;
	readonly maxTokens: string;
	readonly thinkingBudgetTokens: string;
	readonly promptPostProcessing: PromptPostProcessingMode | "";
	readonly assistantPrefill: string;
}

export interface PresetDraft {
	readonly id: string | null;
	readonly name: string;
	/** 解析或新建时的初始显示名；与原件顶层 name 分离保存。 */
	readonly initialName?: string;
	/** 编辑器是否显式改过显示名；未改时保留原件的缺失、空串或自定义 name。 */
	readonly nameEdited?: boolean;
	readonly isDefault: boolean;
	readonly prompts: readonly PromptItem[];
	readonly sampling: SamplingDraft;
	readonly rawExtra: Readonly<Record<string, unknown>>;
}

export const EMPTY_SAMPLING: SamplingDraft = {
	temperature: "",
	topP: "",
	topK: "",
	minP: "",
	frequencyPenalty: "",
	presencePenalty: "",
	repetitionPenalty: "",
	maxTokens: "",
	thinkingBudgetTokens: "",
	promptPostProcessing: "",
	assistantPrefill: "",
};

export function emptyPreset(): PresetDraft {
	return {
		id: null,
		name: "",
		initialName: "",
		nameEdited: false,
		isDefault: false,
		prompts: [
			{
				identifier: "main",
				name: "写作准则",
				role: "system",
				content: "",
				enabled: true,
			},
		],
		sampling: EMPTY_SAMPLING,
		rawExtra: { prompt_order: [{ character_id: 100001, order: [] }] },
	};
}

type RawObject = Record<string, unknown>;

function isObject(value: unknown): value is RawObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numStr(val: unknown): string {
	if (typeof val === "string" && /^-?\d+(?:\.\d+)?$/.test(val)) return val;
	return typeof val === "number" && Number.isFinite(val) ? String(val) : "";
}

function readPromptLayout(raw: RawObject) {
	const groups: unknown[] = Array.isArray(raw.prompt_order)
		? raw.prompt_order
		: [];
	const candidates = groups.filter(isObject);
	// 与 selectStPromptOrderGroup 保持一致，其他角色的顺序组原样留存。
	const group =
		candidates.find((item) => item.character_id === 100001) ??
		candidates.find((item) => (item.character_id ?? 100000) === 100000) ??
		candidates[0];
	const order: unknown[] = Array.isArray(group?.order) ? group.order : [];
	const positions = new Map<string, { index: number; entry: RawObject }>();
	order.forEach((entry, index) => {
		if (isObject(entry) && typeof entry.identifier === "string") {
			positions.set(entry.identifier, { index, entry });
		}
	});

	const items: unknown[] = Array.isArray(raw.prompts) ? raw.prompts : [];
	const definitions = items.filter(isObject).map((item, index) => {
		const identifier =
			typeof item.identifier === "string" && item.identifier
				? item.identifier
				: `prompt-${index + 1}`;
		const position = positions.get(identifier);
		const prompt: PromptItem = {
			identifier,
			name:
				typeof item.name === "string" && item.name
					? item.name
					: `条目 ${index + 1}`,
			role:
				item.role === "model" || item.role === "assistant"
					? "assistant"
					: item.role === "user"
						? "user"
						: "system",
			content: typeof item.content === "string" ? item.content : "",
			enabled: group
				? position !== undefined && position.entry.enabled !== false
				: item.enabled !== false,
			...(item.marker === true ? { marker: true } : {}),
		};
		return { item, prompt, index: position?.index ?? order.length + index };
	});
	return { groups, group, order, positions, definitions };
}

function readPostProcessing(
	value: unknown,
): SamplingDraft["promptPostProcessing"] {
	return value === "auto" ||
		value === "none" ||
		value === "merge_consecutive" ||
		value === "semi_strict" ||
		value === "strict" ||
		value === "single_user"
		? value
		: "";
}

export function parsePresetJson(
	id: string,
	name: string,
	isDefault: boolean,
	rawJson: string,
): PresetDraft {
	try {
		const obj: unknown = JSON.parse(rawJson);
		if (!isObject(obj)) return { ...emptyPreset(), id, name, isDefault };
		const { definitions } = readPromptLayout(obj);
		return {
			id,
			name,
			initialName: name,
			nameEdited: false,
			isDefault,
			prompts: definitions
				.sort((a, b) => a.index - b.index)
				.map(({ prompt }) => prompt),
			sampling: {
				temperature: numStr(obj.temperature),
				topP: numStr(obj.top_p ?? obj.topP),
				topK: numStr(obj.top_k ?? obj.topK),
				minP: numStr(obj.min_p ?? obj.minP),
				frequencyPenalty: numStr(obj.frequency_penalty ?? obj.frequencyPenalty),
				presencePenalty: numStr(obj.presence_penalty ?? obj.presencePenalty),
				repetitionPenalty: numStr(
					obj.repetition_penalty ?? obj.repetitionPenalty,
				),
				maxTokens: numStr(obj.openai_max_tokens ?? obj.max_tokens),
				thinkingBudgetTokens: numStr(
					obj.thinking_budget_tokens ?? obj.thinkingBudgetTokens,
				),
				promptPostProcessing: readPostProcessing(obj.prompt_post_processing),
				assistantPrefill:
					typeof obj.assistant_prefill === "string"
						? obj.assistant_prefill
						: typeof obj.assistantPrefill === "string"
							? obj.assistantPrefill
							: "",
			},
			rawExtra: obj,
		};
	} catch {
		return { ...emptyPreset(), id, name, isDefault };
	}
}

function writePrompts(out: RawObject, prompts: readonly PromptItem[]): void {
	const { groups, group, order, positions, definitions } =
		readPromptLayout(out);
	if (prompts.length === 0 && definitions.length === 0) return;
	const original = new Map(
		definitions.map((def) => [def.prompt.identifier, def]),
	);
	const updated = new Map<string, RawObject>();
	const entries: RawObject[] = [];
	for (const prompt of prompts) {
		const { identifier, enabled } = prompt;
		const source = original.get(identifier);
		const item: RawObject = source ? { ...source.item } : { ...prompt };
		if (source) {
			for (const key of ["name", "role", "content"] as const) {
				if (prompt[key] !== source.prompt[key]) item[key] = prompt[key];
			}
			if (!group && enabled !== source.prompt.enabled) item.enabled = enabled;
		}
		updated.set(identifier, item);

		if (!group) continue;
		const current = positions.get(identifier)?.entry;
		if (current) {
			entries.push(
				enabled === source?.prompt.enabled ? current : { ...current, enabled },
			);
		} else if (!source || enabled) {
			entries.push({ identifier, enabled });
		}
	}

	if (!group) {
		out.prompts = [...updated.values()];
		return;
	}

	// 定义数组与生效顺序互相独立，拖动只改变选中组，保留没有定义的历史标记。
	out.prompts = [
		...definitions.flatMap(
			({ prompt }) => updated.get(prompt.identifier) ?? [],
		),
		...prompts.filter((p) => !original.has(p.identifier)),
	];
	let cursor = 0;
	const nextOrder: unknown[] = [];
	for (const [index, entry] of order.entries()) {
		if (
			!isObject(entry) ||
			typeof entry.identifier !== "string" ||
			!original.has(entry.identifier)
		) {
			nextOrder.push(entry);
		} else if (updated.has(entry.identifier)) {
			if (positions.get(entry.identifier)?.index === index) {
				nextOrder.push(entries[cursor]);
				cursor += 1;
			} else {
				nextOrder.push(entry);
			}
		}
	}
	nextOrder.push(...entries.slice(cursor));
	out.prompt_order = groups.map((item) =>
		item === group ? { ...group, order: nextOrder } : item,
	);
}

export function serializePresetJson(draft: PresetDraft): string {
	const out: RawObject = { ...draft.rawExtra };
	const renamed =
		draft.nameEdited === true ||
		(draft.initialName !== undefined && draft.name !== draft.initialName);
	if (renamed || draft.initialName === undefined) {
		out.name = draft.name;
	}
	const setNum = (key: string, val: string, alias?: string) => {
		const trimmed = val.trim();
		const previous = out[key] ?? (alias ? out[alias] : undefined);
		if (trimmed === numStr(previous)) return;
		if (!trimmed) {
			out[key] = undefined;
			if (alias) out[alias] = undefined;
			return;
		}
		const n = Number(trimmed);
		if (!Number.isFinite(n)) return;
		out[key] = n;
		if (alias && alias in out) out[alias] = n;
	};
	setNum("temperature", draft.sampling.temperature);
	setNum("top_p", draft.sampling.topP, "topP");
	setNum("top_k", draft.sampling.topK, "topK");
	setNum("min_p", draft.sampling.minP, "minP");
	setNum(
		"frequency_penalty",
		draft.sampling.frequencyPenalty,
		"frequencyPenalty",
	);
	setNum("presence_penalty", draft.sampling.presencePenalty, "presencePenalty");
	setNum(
		"repetition_penalty",
		draft.sampling.repetitionPenalty,
		"repetitionPenalty",
	);
	setNum("openai_max_tokens", draft.sampling.maxTokens, "max_tokens");
	setNum(
		"thinking_budget_tokens",
		draft.sampling.thinkingBudgetTokens,
		"thinkingBudgetTokens",
	);
	if (
		draft.sampling.promptPostProcessing !==
		readPostProcessing(out.prompt_post_processing)
	) {
		out.prompt_post_processing =
			draft.sampling.promptPostProcessing || undefined;
	}
	const prefill = out.assistant_prefill ?? out.assistantPrefill;
	if (
		draft.sampling.assistantPrefill !==
		(typeof prefill === "string" ? prefill : "")
	) {
		out.assistant_prefill = draft.sampling.assistantPrefill || undefined;
		if ("assistantPrefill" in out) out.assistantPrefill = out.assistant_prefill;
	}
	writePrompts(out, draft.prompts);
	return JSON.stringify(out, null, 2);
}

export const SAMPLING_FIELDS: readonly {
	readonly key: keyof SamplingDraft;
	readonly label: string;
	readonly step?: string;
}[] = [
	{ key: "temperature", label: "温度（temperature）", step: "0.05" },
	{ key: "topP", label: "Top P", step: "0.05" },
	{ key: "topK", label: "Top K", step: "1" },
	{ key: "minP", label: "Min P", step: "0.01" },
	{ key: "frequencyPenalty", label: "频率惩罚", step: "0.05" },
	{ key: "presencePenalty", label: "存在惩罚", step: "0.05" },
	{ key: "repetitionPenalty", label: "重复惩罚", step: "0.05" },
	{ key: "maxTokens", label: "最大输出 Token", step: "64" },
	{ key: "thinkingBudgetTokens", label: "思考预算 Token", step: "128" },
];

// TauriTavern 的 presets.json 同时含有其他连接配置。只在浏览器内提取写作字段。
export function activeWritingPreset(
	settings: unknown,
): Record<string, unknown> {
	if (
		!isObject(settings) ||
		!Array.isArray(settings.prompts) ||
		!settings.prompts.length
	) {
		throw new Error(
			"当前设置缺少写作提示，请选择预设文件或含提示的 presets.json",
		);
	}
	const preset: Record<string, unknown> = {
		name:
			(typeof settings.preset_settings_openai === "string"
				? settings.preset_settings_openai.trim()
				: "") || "当前写作预设",
	};
	for (const key of [
		"prompts",
		"prompt_order",
		"assistant_prefill",
		"assistant_impersonation",
		"continue_nudge_prompt",
		"continue_postfix",
		"continue_prefill",
		"openai_max_tokens",
		"openai_max_context",
		"seed",
		"n",
		"stream_openai",
		"reasoning_effort",
		"max_context_unlocked",
		"names_behavior",
		"wi_format",
		"new_chat_prompt",
		"new_example_chat_prompt",
		"new_group_chat_prompt",
		"group_nudge_prompt",
		"impersonation_prompt",
		"scenario_format",
		"personality_format",
		"squash_system_messages",
		"prompt_post_processing",
		"thinking_budget_tokens",
	]) {
		if (Object.hasOwn(settings, key)) preset[key] = settings[key];
	}
	for (const [key, source] of Object.entries({
		temperature: "temp_openai",
		frequency_penalty: "freq_pen_openai",
		presence_penalty: "pres_pen_openai",
		repetition_penalty: "repetition_penalty_openai",
		top_p: "top_p_openai",
		top_k: "top_k_openai",
		top_a: "top_a_openai",
		min_p: "min_p_openai",
	})) {
		const value = settings[source] ?? settings[key];
		if (typeof value === "number") preset[key] = value;
	}
	if (isObject(settings.extensions)) {
		const extra: Record<string, unknown> = {};
		for (const key of [
			"SPreset",
			"baibaiToolkit",
			"regex_scripts",
			"tavern_helper",
		]) {
			if (Object.hasOwn(settings.extensions, key))
				extra[key] = settings.extensions[key];
		}
		preset.extensions = extra;
	}
	return preset;
}
