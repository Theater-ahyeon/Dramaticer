/** 有状态扩展卸载时的数据留存策略（M5 契约）。 */
export type ExtensionUninstallPolicy = "retain" | "purge";

/** 插件来源：原生次世代能力、兼容适配扩展、社区/第三方扩展。 */
export const PLUGIN_ORIGINS = ["native", "compat", "community"] as const;
export type PluginOrigin = (typeof PLUGIN_ORIGINS)[number];

/** 插件作用域：全局（无单故事状态）与故事级（每故事独立装配并随切换回收）。 */
export const PLUGIN_SCOPES = ["global", "story"] as const;
export type PluginScope = (typeof PLUGIN_SCOPES)[number];

/** 正交能力分组（§1.4.2）；同组若存在 `exclusive` 插件则互相排斥。 */
export const CAPABILITY_GROUPS = [
	"world-knowledge",
	"prompt-preset",
	"memory-settler",
	"state-extension",
	"living-world",
	"narrative-craft",
	"stage-renderer",
	"canon",
	"importer",
] as const;
export type CapabilityGroup = (typeof CAPABILITY_GROUPS)[number];

export const CAPABILITY_GROUP_LABELS: Readonly<
	Record<CapabilityGroup, string>
> = Object.freeze({
	"world-knowledge": "世界知识",
	"prompt-preset": "提示词预设",
	"memory-settler": "记忆与结算",
	"state-extension": "状态扩展",
	"living-world": "活体世界",
	"narrative-craft": "叙事工艺",
	"stage-renderer": "舞台与渲染",
	canon: "原著窗口",
	importer: "导入导出",
});

/** 能力叠加策略：互斥或可叠加共存。 */
export const PLUGIN_EXCLUSIVITIES = ["exclusive", "additive"] as const;
export type PluginExclusivity = (typeof PLUGIN_EXCLUSIVITIES)[number];

/** Cordis 双作用域能力包元数据描述符（L0 纯契约）。 */
export interface CordisPluginDescriptor {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly origin: PluginOrigin;
	readonly scope: PluginScope;
	readonly capabilityGroup: CapabilityGroup;
	readonly exclusivity: PluginExclusivity;
	readonly conflictsWith?: readonly string[];
	readonly requires?: readonly string[];
	readonly defaultEnabled: boolean;
	readonly uninstallPolicy: ExtensionUninstallPolicy;
}

/** 4 套开箱故事插件组合（§1.4.3）。 */
export const STORY_PLUGIN_PROFILE_IDS = [
	"next-gen-native",
	"native-brain-card-ui",
	"minimalist-pure-write",
	"full-st-verbatim",
] as const;
export type StoryPluginProfileId = (typeof STORY_PLUGIN_PROFILE_IDS)[number];

export const DEFAULT_STORY_PLUGIN_PROFILE_ID: StoryPluginProfileId =
	"next-gen-native";

export interface StoryPluginProfile {
	readonly id: StoryPluginProfileId;
	readonly title: string;
	readonly description: string;
	readonly recommended?: boolean;
	readonly switches: Readonly<Record<string, boolean>>;
}

/** 存在 `story_kv["plugins.scope_overrides"]` 的故事级插件开关覆写。 */
export interface StoryPluginOverrides {
	readonly profileId?: StoryPluginProfileId | null;
	readonly switches?: Readonly<Record<string, boolean>>;
	readonly options?: Readonly<
		Record<string, Readonly<Record<string, boolean | number | string | null>>>
	>;
}

/** 原生次世代能力包元数据清单。 */
export const NATIVE_CORDIS_PLUGIN_CATALOG: readonly CordisPluginDescriptor[] =
	Object.freeze([
		{
			id: "native.world-codex",
			title: "原生世界图谱",
			description: "统一世界设定与角色花名册，按当前出场与因果按需供给上下文。",
			origin: "native",
			scope: "story",
			capabilityGroup: "world-knowledge",
			exclusivity: "exclusive",
			conflictsWith: ["compat.st-worldbook"],
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
		{
			id: "native.memory-scene",
			title: "双速记忆与结算",
			description: "每楼轻量硬事实提取、场次深度复盘、语义检索与台账整理。",
			origin: "native",
			scope: "story",
			capabilityGroup: "memory-settler",
			exclusivity: "additive",
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
		{
			id: "native.narrative-craft",
			title: "叙事工艺与写作控制",
			description: "写作拨盘、文风控制、局部改写与正文演出基础能力。",
			origin: "native",
			scope: "story",
			capabilityGroup: "narrative-craft",
			exclusivity: "additive",
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
		{
			id: "native.living-world",
			title: "活体世界与剧情走向",
			description: "离场人物动向、剧情线追踪、走向建议与推进方向生成。",
			origin: "native",
			scope: "story",
			capabilityGroup: "living-world",
			exclusivity: "additive",
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
		{
			id: "native.stage-panel",
			title: "原生声明式舞台面板",
			description: "零代码安全状态面板与原生块视图展示。",
			origin: "native",
			scope: "story",
			capabilityGroup: "stage-renderer",
			exclusivity: "additive",
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
		{
			id: "native.visual-stage",
			title: "视觉舞台与插图",
			description:
				"角色视觉档案、服装标签、画面整理与楼层插图功能（默认关闭）。",
			origin: "native",
			scope: "story",
			capabilityGroup: "stage-renderer",
			exclusivity: "additive",
			defaultEnabled: false,
			uninstallPolicy: "retain",
		},
		{
			id: "native.plan-mode",
			title: "规划写法（实验）",
			description: "多阶段规划写法的实验开关，仅由玩家手动切换（默认关闭）。",
			origin: "native",
			scope: "story",
			capabilityGroup: "narrative-craft",
			exclusivity: "additive",
			defaultEnabled: false,
			uninstallPolicy: "retain",
		},
		{
			id: "native.canon",
			title: "原著窗口与时间线",
			description: "原著拆章抽取、全书汇编、防剧透实体底色与动态事件游标窗口。",
			origin: "native",
			scope: "story",
			capabilityGroup: "canon",
			exclusivity: "additive",
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
	]);

/** 兼容生态能力包元数据（具体兼容运行时由兼容包挂载）。 */
export const COMPAT_CORDIS_PLUGIN_CATALOG: readonly CordisPluginDescriptor[] =
	Object.freeze([
		{
			id: "compat.st-importer",
			title: "经典卡与预设导入",
			description: "全局编解码器：导入经典角色卡、设定书、预设与聊天记录。",
			origin: "compat",
			scope: "global",
			capabilityGroup: "importer",
			exclusivity: "additive",
			defaultEnabled: true,
			uninstallPolicy: "retain",
		},
		{
			id: "compat.st-worldbook",
			title: "原样设定书触发",
			description: "按关键词与常驻规则激活经典设定条目，与原生世界图谱二选一。",
			origin: "compat",
			scope: "story",
			capabilityGroup: "world-knowledge",
			exclusivity: "exclusive",
			conflictsWith: ["native.world-codex"],
			defaultEnabled: false,
			uninstallPolicy: "retain",
		},
		{
			id: "compat.st-preset",
			title: "原样提示词预设",
			description: "按经典预设结构与宏规则原样展开提示词。",
			origin: "compat",
			scope: "story",
			capabilityGroup: "prompt-preset",
			exclusivity: "additive",
			defaultEnabled: false,
			uninstallPolicy: "retain",
		},
		{
			id: "compat.st-mvu",
			title: "兼容变量扩展",
			description: "隔离命名空间的变量规则写入扩展，可与原生大脑叠加使用。",
			origin: "compat",
			scope: "story",
			capabilityGroup: "state-extension",
			exclusivity: "additive",
			defaultEnabled: false,
			uninstallPolicy: "retain",
		},
		{
			id: "compat.st-card-sandbox",
			title: "原卡前端渲染沙箱",
			description:
				"隔离运行角色卡自带前端美化与楼层渲染，可与原生引擎自由混搭。",
			origin: "compat",
			scope: "story",
			capabilityGroup: "stage-renderer",
			exclusivity: "additive",
			defaultEnabled: false,
			uninstallPolicy: "retain",
		},
	]);

/** 内置 13 个正交粗粒度能力包完整目录。 */
export const CORDIS_PLUGIN_CATALOG: readonly CordisPluginDescriptor[] =
	Object.freeze([
		...NATIVE_CORDIS_PLUGIN_CATALOG,
		...COMPAT_CORDIS_PLUGIN_CATALOG,
	]);

/** 允许在全局设置页配置默认开关的叠加型按需原生插件。 */
export const GLOBAL_DEFAULT_STORY_PLUGIN_IDS: readonly string[] = Object.freeze(
	["native.visual-stage", "native.living-world", "native.canon"],
);

/** 4 套开箱预设组合。 */
export const STORY_PLUGIN_PROFILES: readonly StoryPluginProfile[] =
	Object.freeze([
		{
			id: "next-gen-native",
			title: "次世代原生",
			description: "全套原生世界、双速记忆、活体世界与声明式面板（默认推荐）。",
			recommended: true,
			switches: Object.freeze({
				"native.world-codex": true,
				"native.memory-scene": true,
				"native.narrative-craft": true,
				"native.living-world": true,
				"native.stage-panel": true,
				"native.visual-stage": false,
				"native.plan-mode": false,
				"native.canon": true,
				"compat.st-worldbook": false,
				"compat.st-preset": false,
				"compat.st-mvu": false,
				"compat.st-card-sandbox": false,
			}),
		},
		{
			id: "native-brain-card-ui",
			title: "原生引擎 + 原卡前端",
			description: "保留原生大脑与缓存优势，同时叠加原卡前端沙箱演出。",
			switches: Object.freeze({
				"native.world-codex": true,
				"native.memory-scene": true,
				"native.narrative-craft": true,
				"native.living-world": true,
				"native.stage-panel": true,
				"native.visual-stage": false,
				"native.plan-mode": false,
				"native.canon": true,
				"compat.st-worldbook": false,
				"compat.st-preset": false,
				"compat.st-mvu": false,
				"compat.st-card-sandbox": true,
			}),
		},
		{
			id: "minimalist-pure-write",
			title: "极简纯写",
			description: "只保留基础世界观与叙事控制，关闭离场推演与后台记忆开销。",
			switches: Object.freeze({
				"native.world-codex": true,
				"native.memory-scene": false,
				"native.narrative-craft": true,
				"native.living-world": false,
				"native.stage-panel": false,
				"native.visual-stage": false,
				"native.plan-mode": false,
				"native.canon": true,
				"compat.st-worldbook": false,
				"compat.st-preset": false,
				"compat.st-mvu": false,
				"compat.st-card-sandbox": false,
			}),
		},
		{
			id: "full-st-verbatim",
			title: "酒馆全原样兼容",
			description: "单故事按需开启全部原样兼容插件，不影响其他故事。",
			switches: Object.freeze({
				"native.world-codex": false,
				"native.memory-scene": false,
				"native.narrative-craft": true,
				"native.living-world": false,
				"native.stage-panel": false,
				"native.visual-stage": false,
				"native.plan-mode": false,
				"native.canon": true,
				"compat.st-worldbook": true,
				"compat.st-preset": true,
				"compat.st-mvu": true,
				"compat.st-card-sandbox": true,
			}),
		},
	]);
