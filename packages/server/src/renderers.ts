// 楼层渲染：直接复用故事作用域装配好的内核（StoryPluginAssembler），不再逐请求新建/销毁 LiteKernel。
// 渲染只产出显示内容，楼层原文不动（I8）；没有渲染器认领或渲染失败时返回空结果，
// 前端按原生方式显示正文。
import {
	type FloorBridgeCapability,
	type FloorRenderFailure,
	type FloorRendererWritePolicy,
	type HostExtensions,
	type StoryAssembledScope,
	StoryPluginAssembler,
	type StoryStore,
	buildReadOnlyNativeProjection,
	emptyHostExtensions,
	isJsonObject,
	readLedger,
	readStoryFloorRenderers,
	readStoryPluginScopeState,
} from "@dramaticer/core";
import type {
	FloorRenderFailureView,
	FloorRenderView,
	StoryRenderView,
} from "@dramaticer/protocol";

export interface RenderStoryFloorsOptions {
	readonly extensions?: HostExtensions<StoryStore>;
	readonly scope?: StoryAssembledScope;
}

function isHostExtensions(value: unknown): value is HostExtensions<StoryStore> {
	return (
		typeof value === "object" &&
		value !== null &&
		"content" in value &&
		"floorRenderers" in value
	);
}

export async function renderStoryFloors(
	store: StoryStore,
	storyId: string,
	nodeIds: readonly string[],
	extensionsOrOptions:
		| HostExtensions<StoryStore>
		| RenderStoryFloorsOptions = emptyHostExtensions(),
): Promise<StoryRenderView> {
	const options: RenderStoryFloorsOptions = isHostExtensions(
		extensionsOrOptions,
	)
		? { extensions: extensionsOrOptions }
		: extensionsOrOptions;
	const extensions = options.extensions ?? emptyHostExtensions<StoryStore>();
	const providedScope = options.scope;
	const scope =
		providedScope ??
		(await new StoryPluginAssembler().assemble({
			store,
			storyId,
			characterPrompt: null,
			extensions,
		}));
	const loadFailures: FloorRenderFailureView[] = scope.rendererLoadFailures.map(
		(failure) => ({ renderer: failure.renderer, error: failure.error }),
	);
	try {
		if (scope.kernel.floorRenderers().length === 0) {
			return {
				storyId,
				floors: nodeIds.map((nodeId) => ({
					...emptyFloorView(nodeId),
					failures: loadFailures,
				})),
			};
		}
		const floors: FloorRenderView[] = [];
		for (const nodeId of nodeIds) {
			const node = store.getNode(nodeId);
			if (
				node === null ||
				node.storyId !== storyId ||
				node.role !== "assistant"
			) {
				floors.push({ ...emptyFloorView(nodeId), failures: loadFailures });
				continue;
			}
			const ledgerState = readLedger(store, nodeId);
			const nativeProjection = buildReadOnlyNativeProjection(
				store,
				storyId,
				nodeId,
			);
			const stateWithProjection = isJsonObject(ledgerState)
				? { ...ledgerState, $native: nativeProjection }
				: { $native: nativeProjection };
			const outcome = await scope.kernel.renderFloor({
				nodeId,
				raw: node.raw,
				state: stateWithProjection,
			});
			floors.push({
				nodeId,
				renderer: outcome.floor?.renderer ?? null,
				name: outcome.floor?.name ?? null,
				html: outcome.floor?.html ?? null,
				script: outcome.floor?.script ?? null,
				style: outcome.floor?.style ?? null,
				permissions: outcome.floor?.permissions ?? [],
				failures: [...loadFailures, ...outcome.failures.map(toFailureView)],
			});
		}
		return { storyId, floors };
	} finally {
		if (providedScope === undefined) {
			await scope.dispose();
		}
	}
}

export type StoryRendererWritePolicy = FloorRendererWritePolicy;

/** 交互桥写状态前的权限与写域策略查询：遵循故事作用域门控（compat.st-card-sandbox 关闭时不放行 st-card-ui）。 */
export function storyRendererWritePolicy(
	store: StoryStore,
	storyId: string,
	id: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
	scope?: StoryAssembledScope,
): StoryRendererWritePolicy | null {
	if (scope !== undefined) {
		return scope.getWritePolicy(id);
	}
	const stored = readStoryFloorRenderers(store, storyId).find(
		(entry) => entry.id === id,
	);
	if (stored !== undefined) {
		const scopeState = readStoryPluginScopeState(store, storyId);
		if (
			scopeState.resolved.ok &&
			!scopeState.resolved.enabledIds.includes("native.stage-panel")
		) {
			return null;
		}
		if (!stored.enabled) return null;
		const prefixes = stored.definition.payload.allowedStatePrefixes;
		return {
			permissions: stored.definition.payload.permissions,
			...(prefixes === undefined ? {} : { allowedStatePrefixes: prefixes }),
		};
	}
	const stProvider = extensions.floorRenderers.providers.find(
		(provider) => provider.id === "st-card-ui",
	);
	if (stProvider?.ownsRendererId(id)) {
		const scopeState = readStoryPluginScopeState(store, storyId);
		if (
			!scopeState.resolved.ok ||
			!scopeState.resolved.enabledIds.includes("compat.st-card-sandbox")
		) {
			return null;
		}
	}
	return extensions.floorRenderers.getWritePolicy(store, storyId, id);
}

/** 交互桥写状态前的权限查询：声明式渲染器与宿主扩展渲染器共用一条路径。 */
export function storyRendererPermissions(
	store: StoryStore,
	storyId: string,
	id: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
	scope?: StoryAssembledScope,
): readonly FloorBridgeCapability[] | null {
	return (
		storyRendererWritePolicy(store, storyId, id, extensions, scope)
			?.permissions ?? null
	);
}

function emptyFloorView(nodeId: string): FloorRenderView {
	return {
		nodeId,
		renderer: null,
		name: null,
		html: null,
		script: null,
		style: null,
		permissions: [],
		failures: [],
	};
}

function toFailureView(failure: FloorRenderFailure): FloorRenderFailureView {
	return { renderer: failure.renderer, error: failure.error };
}
