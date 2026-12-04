import { assertPlainObject } from "../json.js";
import {
	DEFAULT_FEATURE_TIER,
	EMPTY_FEATURE_SWITCH_OVERRIDES,
	FEATURE_CAPABILITIES,
	FEATURE_SWITCHES,
	FEATURE_SWITCH_GROUPS,
	FEATURE_SWITCH_GROUP_LABELS,
	FEATURE_TIERS,
	FEATURE_TIER_LABELS,
	type FeatureCapabilities,
	type FeatureCapability,
	type FeatureDirectorValue,
	type FeatureDrawValue,
	type FeatureSwitchChoice,
	type FeatureSwitchDefinition,
	type FeatureSwitchGroup,
	type FeatureSwitchId,
	type FeatureSwitchOverrides,
	type FeatureSwitchState,
	type FeatureSwitchValue,
	type FeatureSwitchValueMap,
	type FeatureThinkValue,
	type FeatureTier,
	HIDDEN_FEATURE_SWITCHES,
	NO_FEATURE_CAPABILITIES,
	WIRED_FEATURE_SWITCHES,
	assertFeatureTier,
	isFeatureTier,
} from "./features-catalog.js";
import type { ImportEntryKind } from "./memory.js";

export {
	DEFAULT_FEATURE_TIER,
	EMPTY_FEATURE_SWITCH_OVERRIDES,
	FEATURE_CAPABILITIES,
	FEATURE_SWITCHES,
	FEATURE_SWITCH_GROUPS,
	FEATURE_SWITCH_GROUP_LABELS,
	FEATURE_TIERS,
	FEATURE_TIER_LABELS,
	type FeatureCapabilities,
	type FeatureCapability,
	type FeatureDirectorValue,
	type FeatureDrawValue,
	type FeatureSwitchChoice,
	type FeatureSwitchDefinition,
	type FeatureSwitchGroup,
	type FeatureSwitchId,
	type FeatureSwitchOverrides,
	type FeatureSwitchState,
	type FeatureSwitchValue,
	type FeatureSwitchValueMap,
	type FeatureThinkValue,
	type FeatureTier,
	HIDDEN_FEATURE_SWITCHES,
	NO_FEATURE_CAPABILITIES,
	WIRED_FEATURE_SWITCHES,
	assertFeatureTier,
	isFeatureTier,
};

const FEATURE_SWITCH_BY_ID: ReadonlyMap<
	FeatureSwitchId,
	FeatureSwitchDefinition
> = new Map(FEATURE_SWITCHES.map((definition) => [definition.id, definition]));

export function getFeatureSwitch(id: FeatureSwitchId): FeatureSwitchDefinition {
	const definition = FEATURE_SWITCH_BY_ID.get(id);
	if (definition === undefined) {
		throw new Error(`没有这个功能开关：${id}`);
	}
	return definition;
}

export function isFeatureSwitchId(value: unknown): value is FeatureSwitchId {
	return (
		typeof value === "string" &&
		FEATURE_SWITCH_BY_ID.has(value as FeatureSwitchId)
	);
}

/** 合法的覆盖值；类型或取值不对时返回 null。 */
function readFeatureSwitchValue(
	definition: FeatureSwitchDefinition,
	value: unknown,
): FeatureSwitchValue | null {
	switch (definition.kind) {
		case "toggle":
			return typeof value === "boolean" ? value : null;
		case "choice": {
			const allowed = definition.choices.map((choice) => choice.value);
			return typeof value === "string" && allowed.includes(value)
				? (value as FeatureSwitchValue)
				: null;
		}
		case "number": {
			const { minimum, maximum } = definition;
			if (minimum === null || maximum === null) return null;
			return typeof value === "number" &&
				Number.isInteger(value) &&
				value >= minimum &&
				value <= maximum
				? value
				: null;
		}
	}
}

/** 校验一条覆盖值；错误信息带上开关 id，服务端据此返回字段路径。 */
function assertFeatureSwitchValue(
	definition: FeatureSwitchDefinition,
	value: unknown,
	path: string,
): FeatureSwitchValue {
	const resolved = readFeatureSwitchValue(definition, value);
	if (resolved !== null) return resolved;
	switch (definition.kind) {
		case "toggle":
			throw new Error(`${path} 必须是布尔值，实际为 ${JSON.stringify(value)}`);
		case "choice":
			throw new Error(
				`${path} 必须是 ${definition.choices.map((choice) => choice.value).join("、")} 之一，实际为 ${JSON.stringify(value)}`,
			);
		case "number":
			throw new Error(
				`${path} 必须是 ${definition.minimum} 到 ${definition.maximum} 之间的整数，实际为 ${JSON.stringify(value)}`,
			);
	}
}

/** 卡带来的开关推荐：不认识的开关与非法值跳过，不阻塞导入。 */
export function sanitizeFeatureSwitchOverrides(
	value: unknown,
): FeatureSwitchOverrides {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return {};
	}
	const result: Partial<Record<FeatureSwitchId, FeatureSwitchValue>> = {};
	for (const [id, raw] of Object.entries(value)) {
		if (!isFeatureSwitchId(id)) continue;
		const resolved = readFeatureSwitchValue(getFeatureSwitch(id), raw);
		if (resolved !== null) result[id] = resolved;
	}
	return result as FeatureSwitchOverrides;
}

/** 解析并校验一份部分覆盖表；未出现的开关不进入结果。 */
export function assertFeatureSwitchOverrides(
	value: unknown,
	label = "功能开关覆盖",
): FeatureSwitchOverrides {
	const object = assertPlainObject(value, label);
	const overrides: Partial<Record<FeatureSwitchId, FeatureSwitchValue>> = {};
	for (const [id, raw] of Object.entries(object)) {
		if (!isFeatureSwitchId(id)) {
			throw new Error(`${label}.${id} 不是已知的功能开关`);
		}
		const definition = getFeatureSwitch(id);
		overrides[id] = assertFeatureSwitchValue(definition, raw, `${label}.${id}`);
	}
	return overrides as FeatureSwitchOverrides;
}

/** 没有覆盖、也没有能力限制时的值。 */
export function readFeatureTierDefaults(tier: FeatureTier): FeatureSwitchState {
	const resolved = assertFeatureTier(tier);
	const values: Record<string, FeatureSwitchValue> = {};
	for (const definition of FEATURE_SWITCHES) {
		values[definition.id] = definition.tierValues[resolved];
	}
	return values as FeatureSwitchState;
}

export function isFeatureSwitchVisible(
	definition: FeatureSwitchDefinition,
	capabilities: FeatureCapabilities,
): boolean {
	return definition.capability === null || capabilities[definition.capability];
}

export interface FeatureStateInput {
	readonly tier: FeatureTier;
	readonly overrides?: FeatureSwitchOverrides;
	readonly capabilities: FeatureCapabilities;
	/** 单轮临时开关；只参与这一次解析，不写故事设置。 */
	readonly turnOverrides?: FeatureSwitchOverrides;
}

export interface FeatureState {
	readonly values: FeatureSwitchState;
	/** 按目录顺序列出当前卡片实际可用的开关。 */
	readonly visible: readonly FeatureSwitchId[];
}

/**
 * 档位默认值 → 故事覆盖 → 单轮覆盖，逐层替换。能力缺失的开关不显示，
 * 固定取其关闭值，故事里的旧覆盖被忽略；未知开关与非法值直接抛错。
 */
export function resolveFeatureState(input: FeatureStateInput): FeatureState {
	const tier = assertFeatureTier(input.tier);
	const overrides =
		input.overrides === undefined
			? EMPTY_FEATURE_SWITCH_OVERRIDES
			: assertFeatureSwitchOverrides(input.overrides, "功能开关覆盖");
	const turnOverrides =
		input.turnOverrides === undefined
			? EMPTY_FEATURE_SWITCH_OVERRIDES
			: assertFeatureSwitchOverrides(input.turnOverrides, "单轮功能开关");
	const visible: FeatureSwitchId[] = [];
	const values: Record<string, FeatureSwitchValue> = {};
	for (const definition of FEATURE_SWITCHES) {
		if (!isFeatureSwitchVisible(definition, input.capabilities)) {
			values[definition.id] = definition.disabledValue;
			continue;
		}
		visible.push(definition.id);
		const override = turnOverrides[definition.id] ?? overrides[definition.id];
		values[definition.id] =
			override === undefined
				? definition.tierValues[tier]
				: (override as FeatureSwitchValue);
	}
	return { values: values as FeatureSwitchState, visible };
}

export interface StoryFeatureSwitchView {
	readonly id: FeatureSwitchId;
	readonly label: string;
	readonly description: string;
	readonly kind: "toggle" | "choice" | "number";
	readonly value: FeatureSwitchValue;
	readonly choices: readonly FeatureSwitchChoice[];
	readonly minimum: number | null;
	readonly maximum: number | null;
	/** 运行时是否已经读取这个开关；为 false 时界面标「尚未生效」。 */
	readonly wired: boolean;
}

export interface StoryFeatureGroupView {
	readonly group: FeatureSwitchGroup;
	readonly label: string;
	readonly switches: readonly StoryFeatureSwitchView[];
}

/** 功能开关页需要的全部数据；只列出当前卡片可用的开关。 */
export interface StoryFeatureView {
	readonly storyId: string;
	readonly tier: FeatureTier;
	readonly groups: readonly StoryFeatureGroupView[];
}

export function buildStoryFeatureView(
	storyId: string,
	tier: FeatureTier,
	state: FeatureState,
): StoryFeatureView {
	const visible = new Set(state.visible);
	const groups = FEATURE_SWITCH_GROUPS.map((group) => ({
		group,
		label: FEATURE_SWITCH_GROUP_LABELS[group],
		switches: FEATURE_SWITCHES.filter(
			(definition) =>
				definition.group === group &&
				visible.has(definition.id) &&
				!HIDDEN_FEATURE_SWITCHES.has(definition.id),
		).map((definition) => ({
			id: definition.id,
			label: definition.label,
			description: definition.description,
			kind: definition.kind,
			value: state.values[definition.id],
			choices: definition.choices,
			minimum: definition.minimum,
			maximum: definition.maximum,
			wired: WIRED_FEATURE_SWITCHES.has(definition.id),
		})),
	}));
	return { storyId, tier: assertFeatureTier(tier), groups };
}

export interface StoryFeatureCapabilityInput {
	readonly auditEntries: readonly { readonly kind: ImportEntryKind }[];
	readonly loreCount: number;
	readonly entityCount: number;
	readonly ruleCount: number;
}

/** 纯计算：从导入分型、实体、规则声明与世界书数量推出这张卡自带的能力。 */
export function computeStoryFeatureCapabilities(
	input: StoryFeatureCapabilityInput,
): FeatureCapabilities {
	const kinds = new Set(input.auditEntries.map((entry) => entry.kind));
	return {
		entities: input.entityCount > 0 || kinds.has("entity"),
		rules: input.ruleCount > 0,
		state: kinds.has("state"),
		writing: kinds.has("writing"),
		presentation: kinds.has("presentation"),
		importedContent: input.auditEntries.length > 0 || input.loreCount > 0,
	};
}

/** 纯计算：从档位、覆盖项与能力求出未兑现伏笔上限。 */
export function computeStoryPromiseLimit(input: FeatureStateInput): number {
	const value = resolveFeatureState(input).values.promiseLimit;
	return typeof value === "number" ? value : 1;
}
