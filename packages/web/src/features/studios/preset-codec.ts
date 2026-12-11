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
		rawExtra: {},
	};
}

function numStr(val: unknown): string {
	return typeof val === "number" && Number.isFinite(val) ? String(val) : "";
}

export function parsePresetJson(
	id: string,
	name: string,
	isDefault: boolean,
	rawJson: string,
): PresetDraft {
	try {
		const obj = JSON.parse(rawJson) as Record<string, unknown>;
		if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
			return { ...emptyPreset(), id, name, isDefault };
		}
		const rawPrompts = Array.isArray(obj.prompts) ? obj.prompts : [];
		const prompts: PromptItem[] = rawPrompts
			.filter(
				(item): item is Record<string, unknown> =>
					typeof item === "object" && item !== null,
			)
			.map((item, idx) => ({
				identifier:
					typeof item.identifier === "string" && item.identifier
						? item.identifier
						: `prompt-${idx + 1}`,
				name:
					typeof item.name === "string" && item.name
						? item.name
						: `条目 ${idx + 1}`,
				role:
					item.role === "user" || item.role === "assistant"
						? item.role
						: "system",
				content: typeof item.content === "string" ? item.content : "",
				enabled: item.enabled !== false,
				...(item.marker === true ? { marker: true } : {}),
			}));
		const pp = obj.prompt_post_processing;
		const postProcessing: PromptPostProcessingMode | "" =
			pp === "auto" ||
			pp === "none" ||
			pp === "merge_consecutive" ||
			pp === "semi_strict" ||
			pp === "strict" ||
			pp === "single_user"
				? pp
				: "";
		return {
			id,
			name,
			isDefault,
			prompts,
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
				promptPostProcessing: postProcessing,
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

export function serializePresetJson(draft: PresetDraft): string {
	const out: Record<string, unknown> = { ...draft.rawExtra, name: draft.name };
	const setNum = (key: string, val: string) => {
		const trimmed = val.trim();
		if (!trimmed) {
			out[key] = undefined;
			return;
		}
		const n = Number(trimmed);
		if (Number.isFinite(n)) out[key] = n;
	};
	setNum("temperature", draft.sampling.temperature);
	setNum("top_p", draft.sampling.topP);
	setNum("top_k", draft.sampling.topK);
	setNum("min_p", draft.sampling.minP);
	setNum("frequency_penalty", draft.sampling.frequencyPenalty);
	setNum("presence_penalty", draft.sampling.presencePenalty);
	setNum("repetition_penalty", draft.sampling.repetitionPenalty);
	setNum("openai_max_tokens", draft.sampling.maxTokens);
	setNum("thinking_budget_tokens", draft.sampling.thinkingBudgetTokens);
	out.prompt_post_processing = draft.sampling.promptPostProcessing || undefined;
	out.assistant_prefill = draft.sampling.assistantPrefill || undefined;
	out.prompts = draft.prompts.map((p) => ({
		identifier: p.identifier,
		name: p.name,
		role: p.role,
		content: p.content,
		enabled: p.enabled,
		...(p.marker ? { marker: true } : {}),
	}));
	out.prompt_order = [
		{
			character_id: 100001,
			order: draft.prompts.map((p) => ({
				identifier: p.identifier,
				enabled: p.enabled,
			})),
		},
	];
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
