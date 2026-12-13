import type { JsonValue } from "../json.js";

/**
 * 5 点核心扩展总线清单（§1.3，经 Deletion Test 收敛）。
 * 大型一方垂类（st-compat / 原著扩展 / 视觉舞台等）按独立可选工作区包挂接，不膨胀总线。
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
export type { ExtensionUninstallPolicy } from "./cordis-plugins.js";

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

const HIGH_PRIVILEGE_CAPABILITY_SET: ReadonlySet<string> = new Set(
	HIGH_PRIVILEGE_SANDBOX_CAPABILITIES,
);

const ALL_SANDBOX_CAPABILITY_SET: ReadonlySet<string> = new Set(
	SANDBOX_BRIDGE_CAPABILITIES,
);

export function isHighPrivilegeSandboxCapability(
	capability: SandboxBridgeCapability | string,
): boolean {
	return HIGH_PRIVILEGE_CAPABILITY_SET.has(capability);
}

export function isSandboxBridgeCapability(
	value: unknown,
): value is SandboxBridgeCapability {
	return typeof value === "string" && ALL_SANDBOX_CAPABILITY_SET.has(value);
}

export function assertSandboxBridgeCapability(
	value: unknown,
	label: string,
): SandboxBridgeCapability {
	if (!isSandboxBridgeCapability(value)) {
		throw new Error(
			`${label} 只能是 ${SANDBOX_BRIDGE_CAPABILITIES.join("、")}，实际为 ${String(value)}`,
		);
	}
	return value;
}

/** 沙箱能力列表：允许省略，出现时不能重复。 */
export function assertSandboxBridgeCapabilities(
	value: unknown,
	label: string,
): SandboxBridgeCapability[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<SandboxBridgeCapability>();
	return value.map((item, index) => {
		const capability = assertSandboxBridgeCapability(
			item,
			`${label}[${index}]`,
		);
		if (seen.has(capability)) {
			throw new Error(`${label} 重复声明了 ${capability}`);
		}
		seen.add(capability);
		return capability;
	});
}

/** 解析沙箱实际开放的能力列表：高权限能力默认关闭，须显式授予才生效（I18）。 */
export function resolveSandboxBridgeCapabilities(
	declared: readonly SandboxBridgeCapability[],
	grantedHighPrivilege: readonly SandboxBridgeCapability[] = [],
): SandboxBridgeCapability[] {
	const granted = new Set<string>(grantedHighPrivilege);
	const resolved: SandboxBridgeCapability[] = [];
	for (const capability of declared) {
		if (!ALL_SANDBOX_CAPABILITY_SET.has(capability)) continue;
		if (
			HIGH_PRIVILEGE_CAPABILITY_SET.has(capability) &&
			!granted.has(capability)
		) {
			continue;
		}
		if (!resolved.includes(capability)) resolved.push(capability);
	}
	return resolved;
}

export function assertSandboxBridgeCapabilityAllowed(
	capability: string,
	declared: readonly SandboxBridgeCapability[],
	grantedHighPrivilege: readonly SandboxBridgeCapability[] = [],
):
	| { readonly allowed: true }
	| { readonly allowed: false; readonly reason: string } {
	if (!ALL_SANDBOX_CAPABILITY_SET.has(capability)) {
		return { allowed: false, reason: `未声明的沙箱交互桥能力：${capability}` };
	}
	if (!declared.includes(capability as SandboxBridgeCapability)) {
		return { allowed: false, reason: `渲染器未声明 ${capability} 权限` };
	}
	if (
		HIGH_PRIVILEGE_CAPABILITY_SET.has(capability) &&
		!grantedHighPrivilege.includes(capability as SandboxBridgeCapability)
	) {
		return {
			allowed: false,
			reason: `高权限沙箱能力 ${capability} 默认关闭，尚未获得玩家显式授权`,
		};
	}
	return { allowed: true };
}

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

export function assertRegisteredBusEvent(name: string): CoreBusEventName {
	if (!isRegisteredBusEvent(name)) {
		throw new Error(`未注册的核心总线事件：${String(name)}`);
	}
	return name;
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

export function assertRegisteredBusService(name: string): CoreBusServiceName {
	if (!isRegisteredBusService(name)) {
		throw new Error(`未注册的核心总线服务：${String(name)}`);
	}
	return name;
}

/** 回合内扩展点：上下文槽位提供者、显式传输改写器与世界守卫。 */
export type TurnHookExtension =
	| "context.slot"
	| "transport.rewriter"
	| "world.schemaAndGuard";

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

/**
 * 钩子在本次运行里可用的时间预算。模板执行按剩余时间决定做到哪里，
 * 每次执行都通过 `recordTemplate` 写进 Trace；钩子结束后不再接收记录。
 */
export interface TurnHookBudget {
	readonly budgetMs: number;
	/** 可供子任务使用的剩余毫秒，已扣除收尾预留；钩子结束后为 0。 */
	remainingMs(): number;
	recordTemplate(entry: TurnHookTemplateTraceEntry): void;
}

/**
 * 回合内钩子的默认时间预算。内置记忆槽位会在回合内调用 embedding 与重排序渠道，
 * 预算要留出这些调用的时间；超时的提供者按缺失处理，所以不能设得太短。
 */
export const DEFAULT_TURN_HOOK_BUDGET_MS = 5_000;

/**
 * 钩子收尾预留：模板等子任务按 `remainingMs()` 启动自己的超时，
 * 必须在外层截止之前结束，才有时间终止沙箱、记录 Trace 并返回结果。
 */
const TURN_HOOK_FINISH_RESERVE_MS = 50;

export interface TurnHookRun<T> {
	/** 超时被跳过时为 null。 */
	readonly value: T | null;
	readonly trace: TurnHookTraceEntry;
}

export class HookBudgetExceededError extends Error {
	constructor(budgetMs: number, message?: string) {
		super(message ?? `超过时间预算 ${budgetMs} 毫秒`);
		this.name = "HookBudgetExceededError";
	}
}

export function assertTurnHookBudgetMs(value: number): void {
	if (!Number.isInteger(value) || value <= 0) {
		throw new Error(
			`回合钩子的时间预算必须是正整数毫秒，实际为 ${String(value)}`,
		);
	}
}

/**
 * 在预算内运行一个钩子：超时后返回 null，调用方按缺失处理；
 * 钩子抛出的其它错误原样抛出，不做静默放行。
 */
export async function runTurnHook<T>(input: {
	readonly extension: TurnHookExtension;
	readonly hook: string;
	readonly plugin: string;
	readonly budgetMs?: number;
	run(budget: TurnHookBudget): T | PromiseLike<T>;
}): Promise<TurnHookRun<T>> {
	const budgetMs = input.budgetMs ?? DEFAULT_TURN_HOOK_BUDGET_MS;
	assertTurnHookBudgetMs(budgetMs);
	const startedAt = performance.now();
	const templates: TurnHookTemplateTraceEntry[] = [];
	let closed = false;
	const budget: TurnHookBudget = {
		budgetMs,
		remainingMs: () =>
			closed
				? 0
				: Math.max(
						0,
						budgetMs -
							TURN_HOOK_FINISH_RESERVE_MS -
							(performance.now() - startedAt),
					),
		recordTemplate: (entry) => {
			if (closed) return;
			templates.push({ ...entry, functions: [...entry.functions] });
		},
	};
	const traceFor = (
		outcome: TurnHookOutcome,
		reason: string | null,
	): TurnHookTraceEntry => {
		closed = true;
		const captured = templates.slice();
		return {
			extension: input.extension,
			plugin: input.plugin,
			hook: input.hook,
			durationMs: Math.round(performance.now() - startedAt),
			outcome,
			reason,
			...(captured.length === 0 ? {} : { templates: captured }),
		};
	};
	const { promise: deadline, reject: rejectDeadline } =
		Promise.withResolvers<never>();
	const timer = setTimeout(
		() => rejectDeadline(new HookBudgetExceededError(budgetMs)),
		budgetMs,
	);
	try {
		const value = await Promise.race([
			Promise.resolve().then(() => input.run(budget)),
			deadline,
		]);
		return { value, trace: traceFor("ok", null) };
	} catch (error) {
		if (!(error instanceof HookBudgetExceededError)) throw error;
		return { value: null, trace: traceFor("timeout", error.message) };
	} finally {
		clearTimeout(timer);
	}
}

/** 楼层里的一块：只给渲染器名字与块内原文，原文本身不交给它改写。 */
export interface FloorRenderBlock {
	readonly name: string;
	readonly raw: string;
}

export interface FloorRenderRequest {
	readonly nodeId: string;
	readonly raw: string;
	/** 当前楼层的可见状态（台账）；没有状态时为空。 */
	readonly state?: JsonValue;
}

export interface FloorRenderInput {
	readonly nodeId: string;
	readonly raw: string;
	readonly blocks: readonly FloorRenderBlock[];
	readonly state: JsonValue | undefined;
}

/** 渲染出的显示内容；只派生，楼层原文永远不变（I8）。 */
export interface FloorRenderedContent {
	readonly html: string;
	readonly script?: string | null;
	readonly style?: string | null;
}

export interface FloorRendererDefinition {
	/** 渲染器 id，在同一个内核里唯一。 */
	readonly id: string;
	/** 设置页与检视器里展示的名字。 */
	readonly name: string;
	/** 认领的块类型名；楼层里出现任意一个就认领。 */
	readonly blockTypes?: readonly string[];
	/** 认领的正则；与 blockTypes 是「或」的关系。 */
	readonly patterns?: readonly RegExp[];
	/** 这个渲染器要用的交互桥能力。 */
	readonly permissions?: readonly SandboxBridgeCapability[];
	/** 可选的台账写域前缀白名单（领域中性，缺省不附加额外写域限制）。 */
	readonly allowedStatePrefixes?: readonly string[];
	render(
		input: FloorRenderInput,
	): FloorRenderedContent | null | Promise<FloorRenderedContent | null>;
}

export interface RegisteredFloorRenderer {
	readonly plugin: string;
	readonly definition: FloorRendererDefinition;
}

export interface FloorRenderedFloor {
	readonly renderer: string;
	readonly name: string;
	readonly html: string;
	readonly script: string | null;
	readonly style: string | null;
	readonly permissions: readonly SandboxBridgeCapability[];
}

export interface FloorRenderFailure {
	readonly renderer: string;
	readonly error: string;
}

/** 一个楼层的渲染结果；没有渲染器认领时 `floor` 为 null，正文按原生方式显示。 */
export interface FloorRenderOutcome {
	readonly floor: FloorRenderedFloor | null;
	readonly failures: readonly FloorRenderFailure[];
}

/** 楼层渲染的默认时间预算；超时的渲染器跳过，正文照常显示。 */
export const DEFAULT_FLOOR_RENDER_BUDGET_MS = 500;

export {
	CAPABILITY_GROUPS,
	CAPABILITY_GROUP_LABELS,
	COMPAT_CORDIS_PLUGIN_CATALOG,
	CORDIS_PLUGIN_CATALOG,
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	GLOBAL_DEFAULT_STORY_PLUGIN_IDS,
	NATIVE_CORDIS_PLUGIN_CATALOG,
	PLUGIN_EXCLUSIVITIES,
	PLUGIN_ORIGINS,
	PLUGIN_SCOPES,
	STORY_PLUGIN_PROFILES,
	STORY_PLUGIN_PROFILE_IDS,
	type CapabilityGroup,
	type CordisPluginDescriptor,
	type PluginExclusivity,
	type PluginOrigin,
	type PluginScope,
	type StoryPluginOverrides,
	type StoryPluginProfile,
	type StoryPluginProfileId,
} from "./cordis-plugins.js";
export {
	type ResolvedStoryPluginSet,
	type StoryPluginConflict,
	type StoryPluginConflictKind,
	type StoryPluginSwitchSuggestion,
	getStoryPluginProfile,
	isStoryPluginProfileId,
	resolveStoryPluginSet,
} from "./cordis-resolver.js";
