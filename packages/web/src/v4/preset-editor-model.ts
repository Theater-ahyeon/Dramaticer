export type PresetSamplingKey =
	| "temperature"
	| "top_p"
	| "max_tokens"
	| "presence_penalty"
	| "frequency_penalty";

export interface PresetSamplingSpec {
	readonly key: PresetSamplingKey;
	readonly label: string;
	readonly min: number;
	readonly max: number;
	readonly step: number;
	readonly integer: boolean;
	readonly hint: string;
}

export const PRESET_SAMPLING_SPECS: readonly PresetSamplingSpec[] = [
	{
		key: "temperature",
		label: "温度 (temperature)",
		min: 0,
		max: 2,
		step: 0.05,
		integer: false,
		hint: "0 – 2",
	},
	{
		key: "top_p",
		label: "核采样 (top_p)",
		min: 0,
		max: 1,
		step: 0.05,
		integer: false,
		hint: "0 – 1",
	},
	{
		key: "max_tokens",
		label: "最大输出 (max_tokens)",
		min: 1,
		max: 131072,
		step: 64,
		integer: true,
		hint: "1 – 131072 整数",
	},
	{
		key: "presence_penalty",
		label: "话题惩罚 (presence_penalty)",
		min: -2,
		max: 2,
		step: 0.05,
		integer: false,
		hint: "-2 – 2",
	},
	{
		key: "frequency_penalty",
		label: "频率惩罚 (frequency_penalty)",
		min: -2,
		max: 2,
		step: 0.05,
		integer: false,
		hint: "-2 – 2",
	},
];

export interface PresetPromptEntry {
	readonly entryKey: string;
	readonly originalIndex: number;
	readonly identifier: string | null;
	readonly name: string;
	readonly role: string | null;
	readonly content: string;
	readonly enabled: boolean;
}

export type PresetSamplingValues = Readonly<
	Record<PresetSamplingKey, number | null>
>;

export interface ParsedPresetModel {
	readonly sampling: PresetSamplingValues;
	readonly prompts: readonly PresetPromptEntry[];
	readonly hasPromptsArray: boolean;
	readonly activeOrderGroupIndex: number | null;
}

export interface PresetEditorDraft {
	readonly name: string;
	readonly sampling: Readonly<Record<PresetSamplingKey, string>>;
	readonly promptEnabled: Readonly<Record<string, boolean>>;
}

export interface PresetValidationResult {
	readonly valid: boolean;
	readonly nameError: string | null;
	readonly fieldErrors: Readonly<Partial<Record<PresetSamplingKey, string>>>;
	readonly parsedSampling: PresetSamplingValues;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFiniteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function selectActiveOrderGroupIndex(
	parsed: Record<string, unknown>,
): number | null {
	const rawOrder = parsed.prompt_order;
	if (!Array.isArray(rawOrder) || rawOrder.length === 0) return null;
	const validIndices: number[] = [];
	for (let i = 0; i < rawOrder.length; i += 1) {
		const entry = rawOrder[i];
		if (isPlainObject(entry) && Array.isArray(entry.order)) {
			validIndices.push(i);
		}
	}
	if (validIndices.length === 0) return null;
	const findChar = (targetId: number) =>
		validIndices.find((idx) => {
			const group = rawOrder[idx];
			return isPlainObject(group) && group.character_id === targetId;
		});
	return (
		findChar(100001) ??
		findChar(100000) ??
		validIndices[validIndices.length - 1] ??
		null
	);
}

function readOrderInfo(
	parsed: Record<string, unknown>,
	groupIndex: number | null,
): ReadonlyMap<string, { readonly rank: number; readonly enabled: boolean }> {
	const map = new Map<
		string,
		{ readonly rank: number; readonly enabled: boolean }
	>();
	if (groupIndex === null || !Array.isArray(parsed.prompt_order)) return map;
	const group = parsed.prompt_order[groupIndex];
	if (!isPlainObject(group) || !Array.isArray(group.order)) return map;
	let rank = 0;
	for (const item of group.order) {
		if (!isPlainObject(item) || typeof item.identifier !== "string") continue;
		map.set(item.identifier, { rank, enabled: item.enabled !== false });
		rank += 1;
	}
	return map;
}

/** 解析预设 JSON 为可编辑结构（不丢弃未知字段，过滤结构性 marker 占位）。 */
export function parsePresetForEditor(
	rawJson: string,
):
	| { readonly ok: true; readonly model: ParsedPresetModel }
	| { readonly ok: false; readonly error: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return { ok: false, error: "预设不是合法 JSON，无法可视化编辑" };
	}
	if (!isPlainObject(parsed)) {
		return { ok: false, error: "预设根节点必须是 JSON 对象" };
	}

	const sampling: PresetSamplingValues = {
		temperature: readFiniteNumber(parsed.temperature),
		top_p: readFiniteNumber(parsed.top_p),
		max_tokens:
			readFiniteNumber(parsed.openai_max_tokens) ??
			readFiniteNumber(parsed.max_tokens),
		presence_penalty: readFiniteNumber(parsed.presence_penalty),
		frequency_penalty: readFiniteNumber(parsed.frequency_penalty),
	};

	const activeOrderGroupIndex = selectActiveOrderGroupIndex(parsed);
	const orderInfo = readOrderInfo(parsed, activeOrderGroupIndex);
	const hasPromptsArray = Array.isArray(parsed.prompts);
	const prompts: PresetPromptEntry[] = [];

	if (Array.isArray(parsed.prompts)) {
		for (let i = 0; i < parsed.prompts.length; i += 1) {
			const item = parsed.prompts[i];
			if (!isPlainObject(item) || item.marker === true) continue;
			const identifier =
				typeof item.identifier === "string" && item.identifier.trim().length > 0
					? item.identifier.trim()
					: null;
			const name =
				typeof item.name === "string" && item.name.trim().length > 0
					? item.name.trim()
					: (identifier ?? `条目 ${i + 1}`);
			const role =
				typeof item.role === "string" && item.role.trim().length > 0
					? item.role.trim()
					: null;
			const content = typeof item.content === "string" ? item.content : "";
			const fromOrder =
				identifier !== null ? orderInfo.get(identifier) : undefined;
			prompts.push({
				entryKey: identifier !== null ? `id:${identifier}#${i}` : `idx:${i}`,
				originalIndex: i,
				identifier,
				name,
				role,
				content,
				enabled:
					fromOrder !== undefined ? fromOrder.enabled : item.enabled !== false,
			});
		}
		if (orderInfo.size > 0) {
			prompts.sort((a, b) => {
				const ra =
					a.identifier !== null
						? (orderInfo.get(a.identifier)?.rank ?? Number.MAX_SAFE_INTEGER)
						: Number.MAX_SAFE_INTEGER;
				const rb =
					b.identifier !== null
						? (orderInfo.get(b.identifier)?.rank ?? Number.MAX_SAFE_INTEGER)
						: Number.MAX_SAFE_INTEGER;
				return ra !== rb ? ra - rb : a.originalIndex - b.originalIndex;
			});
		}
	}

	return {
		ok: true,
		model: { sampling, prompts, hasPromptsArray, activeOrderGroupIndex },
	};
}

export function createPresetEditorDraft(
	name: string,
	model: ParsedPresetModel,
): PresetEditorDraft {
	const sampling: Record<PresetSamplingKey, string> = {
		temperature:
			model.sampling.temperature === null
				? ""
				: String(model.sampling.temperature),
		top_p: model.sampling.top_p === null ? "" : String(model.sampling.top_p),
		max_tokens:
			model.sampling.max_tokens === null
				? ""
				: String(model.sampling.max_tokens),
		presence_penalty:
			model.sampling.presence_penalty === null
				? ""
				: String(model.sampling.presence_penalty),
		frequency_penalty:
			model.sampling.frequency_penalty === null
				? ""
				: String(model.sampling.frequency_penalty),
	};
	const promptEnabled: Record<string, boolean> = {};
	for (const entry of model.prompts) {
		promptEnabled[entry.entryKey] = entry.enabled;
	}
	return { name, sampling, promptEnabled };
}

export function validatePresetEditorDraft(
	draft: PresetEditorDraft,
): PresetValidationResult {
	const nameError = draft.name.trim().length === 0 ? "预设名称不能为空" : null;
	const fieldErrors: Partial<Record<PresetSamplingKey, string>> = {};
	const parsed: Record<PresetSamplingKey, number | null> = {
		temperature: null,
		top_p: null,
		max_tokens: null,
		presence_penalty: null,
		frequency_penalty: null,
	};

	for (const spec of PRESET_SAMPLING_SPECS) {
		const raw = draft.sampling[spec.key].trim();
		if (raw === "") continue;
		const num = Number(raw);
		if (!Number.isFinite(num)) {
			fieldErrors[spec.key] = `${spec.label} 必须是有效数字`;
		} else if (spec.integer && !Number.isInteger(num)) {
			fieldErrors[spec.key] = `${spec.label} 必须是整数`;
		} else if (num < spec.min || num > spec.max) {
			fieldErrors[spec.key] =
				`${spec.label} 需在 ${spec.min} 到 ${spec.max} 之间`;
		} else {
			parsed[spec.key] = num;
		}
	}

	return {
		valid: nameError === null && Object.keys(fieldErrors).length === 0,
		nameError,
		fieldErrors,
		parsedSampling: parsed,
	};
}

export function isPresetDraftDirty(
	initial: PresetEditorDraft,
	current: PresetEditorDraft,
): boolean {
	if (initial.name.trim() !== current.name.trim()) return true;
	for (const spec of PRESET_SAMPLING_SPECS) {
		const a = initial.sampling[spec.key].trim();
		const b = current.sampling[spec.key].trim();
		if (a !== b) {
			const na = a === "" ? null : Number(a);
			const nb = b === "" ? null : Number(b);
			if (na !== nb || (na !== null && Number.isNaN(na))) return true;
		}
	}
	for (const key of Object.keys(initial.promptEnabled)) {
		if (initial.promptEnabled[key] !== current.promptEnabled[key]) return true;
	}
	return false;
}

/** 将校验通过的参数微调与条目启停无损回写原始 JSON，完整保留未知字段与 marker。 */
export function applyPresetDraftToRawJson(
	originalRawJson: string,
	model: ParsedPresetModel,
	initialDraft: PresetEditorDraft,
	currentDraft: PresetEditorDraft,
): string {
	const validation = validatePresetEditorDraft(currentDraft);
	if (!validation.valid) {
		const firstFieldErr = Object.values(validation.fieldErrors)[0];
		throw new Error(validation.nameError ?? firstFieldErr ?? "预设参数不合法");
	}
	const root = JSON.parse(originalRawJson) as Record<string, unknown>;
	if (!isPlainObject(root)) {
		throw new Error("预设根节点必须是 JSON 对象");
	}

	for (const spec of PRESET_SAMPLING_SPECS) {
		const prevVal = model.sampling[spec.key];
		const nextVal = validation.parsedSampling[spec.key];
		if (prevVal === nextVal) continue;
		if (spec.key === "max_tokens") {
			const hasOpenAi = Object.hasOwn(root, "openai_max_tokens");
			const hasGeneric = Object.hasOwn(root, "max_tokens");
			if (nextVal === null) {
				if (hasOpenAi) root.openai_max_tokens = undefined;
				if (hasGeneric) root.max_tokens = undefined;
			} else if (hasOpenAi && hasGeneric) {
				root.openai_max_tokens = nextVal;
				root.max_tokens = nextVal;
			} else if (hasGeneric && !hasOpenAi) {
				root.max_tokens = nextVal;
			} else {
				root.openai_max_tokens = nextVal;
			}
			continue;
		}
		if (nextVal === null) {
			if (Object.hasOwn(root, spec.key)) root[spec.key] = undefined;
		} else {
			root[spec.key] = nextVal;
		}
	}

	const changedById = new Map<string, boolean>();
	if (Array.isArray(root.prompts)) {
		for (const entry of model.prompts) {
			const initialOn = initialDraft.promptEnabled[entry.entryKey];
			const nextOn = currentDraft.promptEnabled[entry.entryKey];
			if (nextOn === undefined || initialOn === nextOn) continue;
			const target = root.prompts[entry.originalIndex];
			if (isPlainObject(target)) target.enabled = nextOn;
			if (entry.identifier !== null) changedById.set(entry.identifier, nextOn);
		}
	}

	if (
		changedById.size > 0 &&
		model.activeOrderGroupIndex !== null &&
		Array.isArray(root.prompt_order)
	) {
		const group = root.prompt_order[model.activeOrderGroupIndex];
		if (isPlainObject(group) && Array.isArray(group.order)) {
			for (const item of group.order) {
				if (!isPlainObject(item) || typeof item.identifier !== "string") {
					continue;
				}
				const nextOn = changedById.get(item.identifier);
				if (nextOn !== undefined) item.enabled = nextOn;
			}
		}
	}

	return JSON.stringify(root, null, 2);
}

/** 生成预设列表卡片的简明多行摘要预览（复用 parsePresetForEditor）。 */
export function buildPresetPreviewText(rawJson: string): string {
	const parsed = parsePresetForEditor(rawJson);
	if (parsed.ok && parsed.model.prompts.length > 0) {
		const shown = parsed.model.prompts.slice(0, 8);
		const lines = shown.map((entry) => {
			const snippet = entry.content.replace(/\s+/g, " ").trim().slice(0, 80);
			return snippet.length > 0
				? `• ${entry.name}：${snippet}`
				: `• ${entry.name}`;
		});
		if (parsed.model.prompts.length > shown.length) {
			lines.push(
				`… 其余 ${parsed.model.prompts.length - shown.length} 条提示词`,
			);
		}
		return lines.join("\n");
	}
	try {
		return JSON.stringify(JSON.parse(rawJson), null, 2).slice(0, 1200);
	} catch {
		return rawJson.slice(0, 1200);
	}
}

/** 从预设列表中挑选一对互异的对比目标。 */
export function pickComparePresetPair(
	presets: readonly { readonly id: string }[],
	preferredLeft: string | null,
	preferredRight: string | null,
): readonly [string | null, string | null] {
	const ids = new Set(presets.map((p) => p.id));
	const left =
		preferredLeft !== null && ids.has(preferredLeft)
			? preferredLeft
			: (presets[0]?.id ?? null);
	const right =
		preferredRight !== null &&
		preferredRight !== left &&
		ids.has(preferredRight)
			? preferredRight
			: (presets.find((p) => p.id !== left)?.id ?? null);
	return [left, right];
}
