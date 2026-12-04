/**
 * 5 点核心扩展总线清单（§1.3，经 Deletion Test 收敛）。
 * 大型一方垂类（st-compat / canon / visual-stage）按独立可选工作区包挂接，不膨胀总线。
 */
export const CORE_EXTENSION_POINTS = [
	"content.codec",
	"context.contributor",
	"world.schemaAndGuard",
	"world.gapJob",
	"view.stageAndBlock",
] as const;

export type CoreExtensionPoint = (typeof CORE_EXTENSION_POINTS)[number];

/** context.contributor 贡献段的冷热属性声明。 */
export type ContextVolatility = "cold" | "hot";

/** 有状态扩展自有表的分支锚定语义（M5 契约）。 */
export type ExtensionStorageAnchor = "story-level" | "path-anchored";

/** 有状态扩展卸载时的数据留存策略（M5 契约）。 */
export type ExtensionUninstallPolicy = "retain" | "purge";

/**
 * 领域中性的沙箱交互桥通用原语（§1.3、§2.7，核心零特定生态概念 I1/I15）。
 * 拆分为标准展示/只读能力与默认关闭的高权限写入/开销能力（I18）。
 */
export const SANDBOX_BRIDGE_CAPABILITIES = [
	"readState",
	"openImage",
	"storage",
	"events",
	"overlay",
	"readFloors",
	"readLore",
	"fillInput",
	"sendMessage",
	"writeState",
	"mutateFloors",
	"writeLore",
	"backgroundGenerate",
] as const;

export type SandboxBridgeCapability =
	(typeof SANDBOX_BRIDGE_CAPABILITIES)[number];

/** 默认关闭、须玩家显式授权的高权限沙箱能力（I18）。 */
export const HIGH_PRIVILEGE_SANDBOX_CAPABILITIES: readonly SandboxBridgeCapability[] =
	Object.freeze([
		"sendMessage",
		"writeState",
		"mutateFloors",
		"writeLore",
		"backgroundGenerate",
	]);

/**
 * 强类型核心事件命名空间注册表（G10）。
 * 总线 emit/on/parallel/serial/bail/waterfall 只允许消费此处声明的常量。
 */
export const CORE_BUS_EVENTS = Object.freeze({
	TURN_BEFORE_COMPILE: "core:turn.beforeCompile",
	TURN_AFTER_COMMIT: "core:turn.afterCommit",
	FLOOR_ADDED: "core:floor.added",
	FLOOR_UPDATED: "core:floor.updated",
	BRANCH_SWITCHED: "core:branch.switched",
	STATE_CHANGED: "core:state.changed",
	LORE_CHANGED: "core:lore.changed",
	BACKGROUND_JOB_FAILED: "core:background.jobFailed",
} as const);

export type CoreBusEventName =
	(typeof CORE_BUS_EVENTS)[keyof typeof CORE_BUS_EVENTS];

const REGISTERED_BUS_EVENTS: ReadonlySet<string> = new Set(
	Object.values(CORE_BUS_EVENTS),
);

export function isRegisteredBusEvent(name: string): name is CoreBusEventName {
	return REGISTERED_BUS_EVENTS.has(name);
}

/**
 * 强类型核心服务命名空间注册表（G10）。
 * 插件 provide/service 只允许使用注册表内声明的服务名。
 */
export const CORE_BUS_SERVICES = Object.freeze({
	CONTENT_CODEC_REGISTRY: "core:service.contentCodecRegistry",
	CONTEXT_CONTRIBUTORS: "core:service.contextContributors",
	WORLD_GUARD_REGISTRY: "core:service.worldGuardRegistry",
	GAP_JOB_REGISTRY: "core:service.gapJobRegistry",
	STAGE_BLOCK_REGISTRY: "core:service.stageBlockRegistry",
	DISPLAY_STATE: "core:service.displayState",
	TRANSPORT_REWRITER: "core:service.transportRewriter",
} as const);

export type CoreBusServiceName =
	(typeof CORE_BUS_SERVICES)[keyof typeof CORE_BUS_SERVICES];

const REGISTERED_BUS_SERVICES: ReadonlySet<string> = new Set(
	Object.values(CORE_BUS_SERVICES),
);

export function isRegisteredBusService(
	name: string,
): name is CoreBusServiceName {
	return REGISTERED_BUS_SERVICES.has(name);
}

/** 回合内扩展点：上下文槽位提供者（通用 request.rewrite 旁路已废除，见 §2.3）。 */
export type TurnHookExtension = "context.slot";

export type TurnHookOutcome = "ok" | "timeout";

/** 钩子里执行过一次的模板：来源、耗时、结果与调用过的函数。 */
export interface TurnHookTemplateTraceEntry {
	readonly source: string;
	readonly durationMs: number;
	readonly outcome: TurnHookOutcome;
	readonly reason: string | null;
	/** 模板调用过的函数名，按首次调用顺序去重。 */
	readonly functions: readonly string[];
}

/**
 * 一次钩子运行。超时的钩子被跳过，扩展点、插件、耗时与原因都写进 Trace（I17）。
 */
export interface TurnHookTraceEntry {
	readonly extension: TurnHookExtension;
	readonly plugin: string;
	/** 扩展点内的具体位置：槽位名，或者请求改写的事件名。 */
	readonly hook: string;
	readonly durationMs: number;
	readonly outcome: TurnHookOutcome;
	readonly reason: string | null;
	/** 钩子内各次模板执行的记录；没有执行模板时不写。 */
	readonly templates?: readonly TurnHookTemplateTraceEntry[];
}
