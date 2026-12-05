import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { BlockTypeDefinition } from "../blocks/types.js";
import type {
	ContextSlotProvider,
	ContextSlotRequest,
} from "../context/assembler.js";
import type { ContextSlotContent } from "../domain/context-trace.js";
import type { ContextSlotName } from "../domain/context.js";
import type {
	CoreBusEventName,
	CoreBusServiceName,
	FloorRenderOutcome,
	FloorRenderRequest,
	FloorRendererDefinition,
	RegisteredFloorRenderer,
} from "../domain/extensions.js";
import type { DeepToolDefinition, ToolPhase } from "../domain/tools.js";
import type {
	BackgroundJobEntry,
	BackgroundJobType,
} from "./background-contracts.js";

export type PluginState =
	| "active"
	| "loading"
	| "blocked"
	| "failed"
	| "disposed";

export interface PluginStatus {
	readonly name: string;
	readonly state: PluginState;
	readonly reason: string | null;
	/** 尚未就绪的服务名。 */
	readonly missing: readonly CoreBusServiceName[];
}

export interface KernelSnapshot {
	readonly plugins: readonly PluginStatus[];
	/** 所有阻塞插件缺少的服务；已经由某个插件声明的服务不算缺失。 */
	readonly missingServices: readonly CoreBusServiceName[];
	readonly slots: Readonly<Record<string, readonly string[]>>;
	readonly blockTypes: readonly string[];
	readonly backgroundJobs: readonly string[];
	readonly tools: readonly string[];
	readonly floorRenderers: readonly string[];
	readonly services: readonly CoreBusServiceName[];
}

/** 插件注册的后台任务类型；由内核在装载成功后归一化。 */
export interface RegisteredBackgroundJob {
	readonly plugin: string;
	readonly kind: string;
	readonly type: BackgroundJobType;
}

/** 监听器参数按扩展点各自声明，注册时不做双向兼容检查。 */
export type EventListener = {
	bivarianceHack(...args: unknown[]): unknown;
}["bivarianceHack"];

export interface PluginContext {
	readonly name: string;
	slot(
		name: ContextSlotName,
		provider: ContextSlotProvider,
		options?: { readonly priority?: number },
	): void;
	blockType(definition: BlockTypeDefinition): void;
	provide<T>(name: CoreBusServiceName, value: T): void;
	service<T>(name: CoreBusServiceName): T | undefined;
	on(name: CoreBusEventName, listener: EventListener): void;
	backgroundJob(kind: string, entry: BackgroundJobEntry): void;
	/** 注册一个模型可调用的工具；阶段决定快回合与深回合是否开放。 */
	tool(definition: DeepToolDefinition, phases: readonly ToolPhase[]): void;
	/** 注册一个楼层渲染器；卸载或重载时自动回收。 */
	floorRenderer(definition: FloorRendererDefinition): void;
	/** 一次性定时器；卸载或重载时自动清除。 */
	timeout(callback: () => void, delayMs: number): () => void;
	/** 周期定时器；卸载或重载时自动清除。 */
	interval(callback: () => void, delayMs: number): () => void;
	onDispose(cleanup: () => void | Promise<void>): void;
}

export interface PluginDefinition {
	readonly name: string;
	readonly inject?: readonly CoreBusServiceName[];
	readonly provide?: readonly CoreBusServiceName[];
	readonly Config?: StandardSchemaV1<unknown, unknown>;
	apply(context: PluginContext, config: unknown): void;
}

export interface SlotRunResult {
	readonly plugin: string;
	readonly content: ContextSlotContent | null;
}

/** 槽位注册项：插件名、提供者与可选优先级。 */
export interface SlotProviderEntry {
	readonly plugin: string;
	readonly provider: ContextSlotProvider;
	readonly priority?: number;
}

/** 插件内核的对外接口，运行环境与测试按这个接口取用。 */
export interface PluginKernel {
	load(definition: PluginDefinition, config?: unknown): Promise<PluginStatus>;
	unload(name: string): Promise<void>;
	reload(definition: PluginDefinition, config?: unknown): Promise<PluginStatus>;
	status(name: string): PluginStatus;
	snapshot(): KernelSnapshot;
	runSlot(request: ContextSlotRequest): Promise<readonly SlotRunResult[]>;
	/** 槽位当前注册的第一个提供者；没有注册时返回 null。 */
	slotProvider(name: ContextSlotName): ContextSlotProvider | null;
	/** 槽位当前注册的第一项，带插件名；没有注册时返回 null。 */
	slotProviderEntry(name: ContextSlotName): SlotProviderEntry | null;
	/** 槽位已注册的全部提供者项（按优先级降序、注册顺序稳定）。 */
	slotProviderEntries(name: ContextSlotName): readonly SlotProviderEntry[];
	blockType(name: string): BlockTypeDefinition | null;
	/** 已注册的块类型名，按注册顺序。 */
	blockTypes(): readonly string[];
	backgroundJob(kind: string): BackgroundJobType | null;
	backgroundJobs(): readonly RegisteredBackgroundJob[];
	tool(name: string): DeepToolDefinition | null;
	/** 某个回合模式开放的工具，按注册顺序。 */
	tools(phase: ToolPhase): readonly DeepToolDefinition[];
	/** 已注册的楼层渲染器，按注册顺序；先注册的优先认领。 */
	floorRenderers(): readonly RegisteredFloorRenderer[];
	/** 按注册顺序匹配并渲染一个楼层；抛错或超时的渲染器跳过。 */
	renderFloor(
		request: FloorRenderRequest,
		budgetMs?: number,
	): Promise<FloorRenderOutcome>;
	service<T>(name: CoreBusServiceName): T | undefined;
	on(name: CoreBusEventName, listener: EventListener): () => void;
	emit(name: CoreBusEventName, ...args: unknown[]): void;
	parallel(
		name: CoreBusEventName,
		...args: unknown[]
	): Promise<readonly unknown[]>;
	serial(
		name: CoreBusEventName,
		...args: unknown[]
	): Promise<readonly unknown[]>;
	bail(name: CoreBusEventName, ...args: unknown[]): unknown;
	waterfall<T>(name: CoreBusEventName, value: T): T;
	dispose(): Promise<void>;
}
