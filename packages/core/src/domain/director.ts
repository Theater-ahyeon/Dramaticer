import {
	type JsonObject,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import { type ContextCondition, parseContextCondition } from "./context.js";

/** 导演强度：只铺垫、自然推进、尽快引爆。 */
export const DIRECTOR_INTENSITIES = ["setup", "natural", "detonate"] as const;

export type DirectorIntensity = (typeof DIRECTOR_INTENSITIES)[number];

export function isDirectorIntensity(
	value: unknown,
): value is DirectorIntensity {
	return (
		typeof value === "string" &&
		(DIRECTOR_INTENSITIES as readonly string[]).includes(value)
	);
}

/** 非法强度就地抛错并指出字段名；单轮参数与故事设置的唯一校验口。 */
export function assertDirectorIntensity(
	value: unknown,
	label = "导演强度",
): DirectorIntensity {
	if (!isDirectorIntensity(value)) {
		throw new Error(
			`${label} 必须是 setup、natural 或 detonate，收到 ${String(value)}`,
		);
	}
	return value;
}

/**
 * 单轮强度优先于配置里的值。调用方只传已经校验过的强度，
 * 这里再校验一次，非法值仍然指出字段。
 */
export function resolveDirectorIntensity<
	Config extends { readonly intensity: DirectorIntensity },
>(config: Config, requested: DirectorIntensity | null | undefined): Config {
	if (requested === null || requested === undefined) return config;
	const intensity = assertDirectorIntensity(requested, "单轮导演强度");
	return { ...config, intensity };
}

/** 每一档强度要附带的指令层。 */
export interface DirectorIntensityLayers {
	/** 任何档位都给出的基础层。 */
	readonly setup: string;
	/** natural 与 detonate 追加的层。 */
	readonly natural?: string;
	/** detonate 追加的层。 */
	readonly detonate?: string;
}

/**
 * 按强度只渲染当前档位需要的层：setup 只有基础层，natural 再加一层，
 * detonate 三层全给。空层被跳过，各层按顺序直接拼接。
 */
export function renderByIntensity(
	intensity: DirectorIntensity,
	layers: DirectorIntensityLayers,
): string {
	const parts = [layers.setup];
	if (intensity !== "setup" && layers.natural !== undefined) {
		parts.push(layers.natural);
	}
	if (intensity === "detonate" && layers.detonate !== undefined) {
		parts.push(layers.detonate);
	}
	return parts.join("");
}

/**
 * 故事设置里旧版留下的导演组织方式。`mechanisms`（v3 的机制序列）与
 * `bits`（X2 的小品）都已经删除；读到这两个旧值时按 `lines` 运行，
 * 旧故事不需要迁移，也不会因为设置里留着旧字符串而报错。
 */
export const DIRECTOR_ORGANIZATION_KINDS = ["lines"] as const;

export type DirectorOrganizationKind =
	(typeof DIRECTOR_ORGANIZATION_KINDS)[number];

/** 旧版写进故事设置、现在按 `lines` 处理的值。 */
const RETIRED_DIRECTOR_ORGANIZATION_KINDS = ["mechanisms", "bits"] as const;

export const DEFAULT_DIRECTOR_ORGANIZATION: DirectorOrganizationKind = "lines";

export function isDirectorOrganizationKind(
	value: unknown,
): value is DirectorOrganizationKind {
	return value === "lines";
}

export function assertDirectorOrganizationKind(
	value: unknown,
	label = "导演的组织方式",
): DirectorOrganizationKind {
	if (isDirectorOrganizationKind(value)) return value;
	if (
		typeof value === "string" &&
		(RETIRED_DIRECTOR_ORGANIZATION_KINDS as readonly string[]).includes(value)
	) {
		return DEFAULT_DIRECTOR_ORGANIZATION;
	}
	throw new Error(`${label}不合法：${String(value)}`);
}

/** 导演对玩家的可见程度；`off` 完全不评估、不注入。 */
export const DIRECTOR_MODES = ["off", "transparent", "blind"] as const;

export type DirectorMode = (typeof DIRECTOR_MODES)[number];

export function isDirectorMode(value: unknown): value is DirectorMode {
	return (
		typeof value === "string" &&
		(DIRECTOR_MODES as readonly string[]).includes(value)
	);
}

export interface DirectorConfig {
	readonly mode: DirectorMode;
	/** 未兑现线索的最老年龄超过这个楼层数时建议回收。 */
	readonly clueAgeWarning: number;
	/** 当前分支上同时打开的线索达到这个数量时建议先回收最老的一条。 */
	readonly maxOpenClues: number;
	/** 当前分支上未兑现的伏笔最多保留几条；满了不再新建。 */
	readonly maxOpenPromises: number;
	/** 距上一次章末规划积累这么多助手楼层后，在间隙做一次章级规划。 */
	readonly chapterFloors: number;
	/** 最近多少个已确认助手楼层都没有进展时判定为停滞。 */
	readonly stallFloors: number;
	/** 事件池的意外频率门槛，取值 0 到 1；0 表示永不触发，1 表示停滞就触发。 */
	readonly surprise: number;
	/** 相邻节拍余弦的绝对阈值，参照小说分布的 P99。 */
	readonly similarityThreshold: number;
	/** 重复度曲线的窗口大小（相邻节拍对的数量），至少为 2。 */
	readonly similarityWindow: number;
	/** 窗口前进的步长（节拍对的数量）。 */
	readonly similarityStep: number;
	/** 判定窗口均值持续上升所需的连续窗口数。 */
	readonly similarityRiseWindows: number;
	/** 连续窗口均值至少上涨这么多才算上升。 */
	readonly similarityRiseDelta: number;
	/** 上升起点的窗口均值下限。 */
	readonly similarityRiseMinimum: number;
	/** 读取场景类型的当前状态路径；不设置时用最近事件的地点。 */
	readonly scenePath?: readonly string[];
	/** 同一场景连续出现的节拍数超过这个值时建议换场景。 */
	readonly sceneRepeatThreshold: number;
	/** 读取张力值的当前状态路径；不设置或取不到时按最近楼层推导。 */
	readonly tensionPath?: readonly string[];
	/** 张力达到这个值时允许从铺垫进入升级。 */
	readonly tensionEscalate: number;
	/** 张力达到这个值时允许从升级进入高潮。 */
	readonly tensionClimax: number;
	/** 推导张力时状态 diff 分量的权重。 */
	readonly tensionStateWeight: number;
	/** 推导张力时新建剧情笔记分量的权重。 */
	readonly tensionNoteWeight: number;
	/** 推导张力时最近事件重要度的权重。 */
	readonly tensionEventWeight: number;
	/** 一个楼层多少个状态 diff 视为该分量达到 1。 */
	readonly tensionStateDiffsPerFloor: number;
	/** 一个楼层多少条新建剧情笔记视为该分量达到 1。 */
	readonly tensionNotesPerFloor: number;
	/** 节奏快慢：越大，进入升级与高潮所需的楼层数越少。 */
	readonly pace: number;
	/** 铺垫阶段进入升级所需的基础楼层数，实际需求按 pace 缩小。 */
	readonly minSetupFloors: number;
	/** 升级阶段进入高潮所需的基础楼层数，实际需求按 pace 缩小。 */
	readonly minEscalateFloors: number;
	/** 高潮阶段持续到这个楼层数后进入喘息。 */
	readonly climaxFloors: number;
	/** 喘息阶段持续到这个楼层数后回到铺垫。 */
	readonly breatheFloors: number;
	/** 当前路径的助手楼层数小于它时启用开场导演；0 表示关闭。 */
	readonly openingFloors: number;
	/** 开场导演的强度档位。 */
	readonly openingIntensity: DirectorIntensity;
	/** 序列拍建议的强度档位；单轮参数优先。 */
	readonly intensity: DirectorIntensity;
}

export const DEFAULT_DIRECTOR_CONFIG: DirectorConfig = {
	mode: "transparent",
	clueAgeWarning: 12,
	maxOpenClues: 5,
	maxOpenPromises: 5,
	chapterFloors: 20,
	stallFloors: 3,
	surprise: 1,
	similarityThreshold: 0.73,
	similarityWindow: 20,
	similarityStep: 10,
	similarityRiseWindows: 5,
	similarityRiseDelta: 0.02,
	similarityRiseMinimum: 0.03,
	sceneRepeatThreshold: 7,
	tensionEscalate: 0.33,
	tensionClimax: 0.67,
	tensionStateWeight: 0.4,
	tensionNoteWeight: 0.3,
	tensionEventWeight: 0.3,
	tensionStateDiffsPerFloor: 2,
	tensionNotesPerFloor: 1,
	pace: 1,
	minSetupFloors: 2,
	minEscalateFloors: 2,
	climaxFloors: 7,
	breatheFloors: 6,
	openingFloors: 10,
	openingIntensity: "natural",
	intensity: "natural",
};

/**
 * 旧楼层留下的导演决策里的一条记录。新的楼层不再写决策，
 * 这个形状只用于读取历史与 `explain`。
 */
export interface DirectorMechanismRecord {
	readonly name: string;
	readonly triggered: boolean;
	readonly reason: string;
}

export interface DirectorDecision {
	readonly nodeId: string;
	readonly storyId: string;
	readonly directive: string | null;
	readonly mechanisms: readonly DirectorMechanismRecord[];
	readonly signals: JsonObject;
	readonly createdAt: string;
}

export interface NewDirectorDecisionInput {
	readonly nodeId: string;
	readonly storyId: string;
	readonly directive: string | null;
	readonly mechanisms: readonly DirectorMechanismRecord[];
	readonly signals: JsonObject;
	readonly createdAt?: string;
}

/** 校验导演配置；读取故事设置与保存设置都经过这里。 */
export function assertDirectorConfig(config: DirectorConfig): void {
	if (typeof config !== "object" || config === null) {
		throw new Error("导演配置必须是对象");
	}
	if (!isDirectorMode(config.mode)) {
		throw new Error("导演配置的 mode 必须是 off、transparent 或 blind");
	}
	if (!Number.isInteger(config.clueAgeWarning) || config.clueAgeWarning < 0) {
		throw new Error("导演配置的 clueAgeWarning 必须是非负整数");
	}
	if (!Number.isInteger(config.maxOpenClues) || config.maxOpenClues < 1) {
		throw new Error("导演配置的 maxOpenClues 必须是正整数");
	}
	if (!Number.isInteger(config.maxOpenPromises) || config.maxOpenPromises < 0) {
		throw new Error("导演配置的 maxOpenPromises 必须是非负整数");
	}
	if (!Number.isInteger(config.chapterFloors) || config.chapterFloors < 1) {
		throw new Error("导演配置的 chapterFloors 必须是正整数");
	}
	if (!Number.isInteger(config.stallFloors) || config.stallFloors < 1) {
		throw new Error("导演配置的 stallFloors 必须是正整数");
	}
	if (
		typeof config.surprise !== "number" ||
		!Number.isFinite(config.surprise) ||
		config.surprise < 0 ||
		config.surprise > 1
	) {
		throw new Error("导演配置的 surprise 必须是 0 到 1 之间的数字");
	}
	if (
		typeof config.similarityThreshold !== "number" ||
		!Number.isFinite(config.similarityThreshold) ||
		config.similarityThreshold < 0 ||
		config.similarityThreshold > 1
	) {
		throw new Error("导演配置的 similarityThreshold 必须是 0 到 1 之间的数字");
	}
	if (
		!Number.isInteger(config.similarityWindow) ||
		config.similarityWindow < 2
	) {
		throw new Error("导演配置的 similarityWindow 必须是不小于 2 的整数");
	}
	if (!Number.isInteger(config.similarityStep) || config.similarityStep < 1) {
		throw new Error("导演配置的 similarityStep 必须是正整数");
	}
	if (
		!Number.isInteger(config.similarityRiseWindows) ||
		config.similarityRiseWindows < 2
	) {
		throw new Error("导演配置的 similarityRiseWindows 必须是不小于 2 的整数");
	}
	if (
		typeof config.similarityRiseDelta !== "number" ||
		!Number.isFinite(config.similarityRiseDelta) ||
		config.similarityRiseDelta < 0
	) {
		throw new Error("导演配置的 similarityRiseDelta 必须是非负数字");
	}
	if (
		typeof config.similarityRiseMinimum !== "number" ||
		!Number.isFinite(config.similarityRiseMinimum) ||
		config.similarityRiseMinimum < 0
	) {
		throw new Error("导演配置的 similarityRiseMinimum 必须是非负数字");
	}
	if (
		config.scenePath !== undefined &&
		(!Array.isArray(config.scenePath) ||
			config.scenePath.length === 0 ||
			config.scenePath.some(
				(segment) => typeof segment !== "string" || segment.trim().length === 0,
			))
	) {
		throw new Error("导演配置的 scenePath 必须是非空的字符串数组");
	}
	if (
		!Number.isInteger(config.sceneRepeatThreshold) ||
		config.sceneRepeatThreshold < 1
	) {
		throw new Error("导演配置的 sceneRepeatThreshold 必须是正整数");
	}
	if (
		config.tensionPath !== undefined &&
		(!Array.isArray(config.tensionPath) ||
			config.tensionPath.length === 0 ||
			config.tensionPath.some(
				(segment) => typeof segment !== "string" || segment.trim().length === 0,
			))
	) {
		throw new Error("导演配置的 tensionPath 必须是非空的字符串数组");
	}
	for (const [name, value] of [
		["tensionEscalate", config.tensionEscalate],
		["tensionClimax", config.tensionClimax],
	] as const) {
		if (
			typeof value !== "number" ||
			!Number.isFinite(value) ||
			value < 0 ||
			value > 1
		) {
			throw new Error(`导演配置的 ${name} 必须是 0 到 1 之间的数字`);
		}
	}
	if (config.tensionEscalate >= config.tensionClimax) {
		throw new Error("导演配置的 tensionEscalate 必须小于 tensionClimax");
	}
	for (const [name, value] of [
		["tensionStateWeight", config.tensionStateWeight],
		["tensionNoteWeight", config.tensionNoteWeight],
		["tensionEventWeight", config.tensionEventWeight],
	] as const) {
		if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
			throw new Error(`导演配置的 ${name} 必须是非负数字`);
		}
	}
	const weightSum =
		config.tensionStateWeight +
		config.tensionNoteWeight +
		config.tensionEventWeight;
	if (weightSum <= 0) {
		throw new Error("导演配置的张力权重之和必须大于 0");
	}
	if (
		!Number.isInteger(config.tensionStateDiffsPerFloor) ||
		config.tensionStateDiffsPerFloor < 1
	) {
		throw new Error("导演配置的 tensionStateDiffsPerFloor 必须是正整数");
	}
	if (
		!Number.isInteger(config.tensionNotesPerFloor) ||
		config.tensionNotesPerFloor < 1
	) {
		throw new Error("导演配置的 tensionNotesPerFloor 必须是正整数");
	}
	if (
		typeof config.pace !== "number" ||
		!Number.isFinite(config.pace) ||
		config.pace <= 0
	) {
		throw new Error("导演配置的 pace 必须是正数");
	}
	for (const [name, value] of [
		["minSetupFloors", config.minSetupFloors],
		["minEscalateFloors", config.minEscalateFloors],
		["climaxFloors", config.climaxFloors],
		["breatheFloors", config.breatheFloors],
	] as const) {
		if (!Number.isInteger(value) || value < 1) {
			throw new Error(`导演配置的 ${name} 必须是正整数`);
		}
	}
	if (!Number.isInteger(config.openingFloors) || config.openingFloors < 0) {
		throw new Error("导演配置的 openingFloors 必须是非负整数");
	}
	if (!isDirectorIntensity(config.openingIntensity)) {
		throw new Error(
			"导演配置的 openingIntensity 必须是 setup、natural 或 detonate",
		);
	}
	if (!isDirectorIntensity(config.intensity)) {
		throw new Error("导演配置的 intensity 必须是 setup、natural 或 detonate");
	}
}

/** 事件池的一条：由卡扩展导入，剧情停滞时由导演挑选。 */
export interface EventPoolEntry {
	readonly storyId: string;
	/** 卡扩展里的事件 id，故事内唯一。 */
	readonly sourceId: string;
	readonly text: string;
	readonly preconditions: ContextCondition | null;
	/** 同一事件两次使用之间至少要隔开的楼层数。 */
	readonly cooldown: number;
	/** 为 false 时保留在池里，但导演不会选择。 */
	readonly enabled: boolean;
	/** 来源标记，例如 `card-extension`。 */
	readonly source: string;
	readonly createdAt: string;
}

export interface NewEventPoolEntryInput {
	readonly storyId: string;
	readonly sourceId: string;
	readonly text: string;
	readonly preconditions?: ContextCondition | null;
	readonly cooldown?: number;
	readonly enabled?: boolean;
	readonly source?: string;
	/** 只在首次插入时使用；重复导入保留原来的创建时间。 */
	readonly createdAt?: string;
}

export interface EventPoolUpsertResult {
	readonly inserted: number;
	readonly updated: number;
}

/** 一条 NPC 议程：目标由后台在章节边界或时钟命中时推进，进度保留在本地。 */
export interface NpcAgenda {
	readonly storyId: string;
	readonly entityId: string;
	readonly goal: string;
	/** 每隔几个章节推进一次（章末宏观兜底间隔）。 */
	readonly everyChapters: number;
	readonly importance: number;
	/** 后台模型最近一次写出的进度；尚未推进时为空字符串。 */
	readonly progress: string;
	readonly lastAdvancedNodeId: string | null;
	/** 确定性时钟触发条件：到达的故事时间（可选）。 */
	readonly dueAtStoryTime: string | null;
	/** 确定性时钟触发条件：命中的地点名称（可选）。 */
	readonly triggerLocation: string | null;
	/** 确定性时钟触发条件：命中的事件/节拍标签（可选）。 */
	readonly triggerEventTag: string | null;
	/** 第一层 0-LLM 时钟累计走过的楼层拍数。 */
	readonly clockTicks: number;
	/** 最近一次走过第一层时钟的楼层（幂等保护）。 */
	readonly lastTickNodeId: string | null;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface NewNpcAgendaInput {
	readonly storyId: string;
	readonly entityId: string;
	readonly goal: string;
	readonly everyChapters?: number;
	readonly importance?: number;
	readonly dueAtStoryTime?: string | null;
	readonly triggerLocation?: string | null;
	readonly triggerEventTag?: string | null;
	readonly createdAt?: string;
}

export interface NpcAgendaUpsertResult {
	readonly inserted: number;
	readonly updated: number;
}

/** 一次议程推进：实体与后台模型给出的进度。 */
export interface NpcAgendaAdvance {
	readonly entityId: string;
	readonly progress: string;
}

export interface AdvanceNpcAgendasInput {
	readonly storyId: string;
	/** 推进发生的楼层；同时写入议程的 `lastAdvancedNodeId` 与事件来源。 */
	readonly nodeId: string;
	readonly advances: readonly NpcAgendaAdvance[];
}

export interface DramaticerEventDefinition {
	/** 故事内唯一；事件池以它作为 `source_id`。 */
	readonly id: string;
	readonly text: string;
	readonly preconditions: ContextCondition | null;
	readonly cooldown: number;
	readonly enabled: boolean;
}

const EVENT_KEYS = ["id", "text", "preconditions", "cooldown", "enabled"];

/**
 * 解析事件定义数组。卡扩展与声明式插件共用这个入口，重复 id、空字符串与
 * 非法条件都抛错并指出 JSON 路径。
 */
export function parseDramaticerEventDefinitions(
	value: unknown,
	path: string,
): DramaticerEventDefinition[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${path} 必须是数组`);
	}
	const ids = new Set<string>();
	return value.map((item, index) => {
		const eventPath = `${path}[${index}]`;
		const event = parseEvent(item, eventPath);
		if (ids.has(event.id)) {
			throw new Error(`${eventPath}.id 重复：${event.id}`);
		}
		ids.add(event.id);
		return event;
	});
}

function parseEvent(value: unknown, path: string): DramaticerEventDefinition {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, EVENT_KEYS, path);
	const id = readNonEmptyEventString(object.id, `${path}.id`);
	const text = readNonEmptyEventString(object.text, `${path}.text`);
	const preconditions =
		object.preconditions === undefined || object.preconditions === null
			? null
			: parseContextCondition(object.preconditions, `${path}.preconditions`, {
					allowSwitch: false,
				});
	const cooldown = object.cooldown ?? 0;
	if (
		typeof cooldown !== "number" ||
		!Number.isInteger(cooldown) ||
		cooldown < 0
	) {
		throw new Error(`${path}.cooldown 必须是非负整数`);
	}
	const enabled = object.enabled ?? true;
	if (typeof enabled !== "boolean") {
		throw new Error(`${path}.enabled 必须是布尔值`);
	}
	return {
		id,
		text,
		preconditions,
		cooldown,
		enabled,
	};
}

function readNonEmptyEventString(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new Error(`${path} 必须是字符串`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new Error(`${path} 不能是空字符串`);
	}
	return trimmed;
}
