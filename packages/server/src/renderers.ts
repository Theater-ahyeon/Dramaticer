// 楼层渲染：直接复用故事作用域装配好的内核（StoryPluginAssembler），不再逐请求新建/销毁 LiteKernel。
// 渲染只产出显示内容，楼层原文不动（I8）；高权限能力默认关闭，须玩家显式授权（I18）。
import {
	type FloorRenderFailure,
	type FloorRendererWritePolicy,
	type HostExtensions,
	type SandboxBridgeCapability,
	type StoryAssembledScope,
	StoryPluginAssembler,
	type StoryStore,
	buildReadOnlyNativeProjection,
	emptyHostExtensions,
	isJsonObject,
	readLedger,
	readStoryFloorRenderers,
	readStoryHiddenFloorIds,
	readStoryPluginScopeState,
	readStorySandboxDynamicEval,
	readStorySandboxGrantedCapabilities,
	resolveSandboxBridgeCapabilities,
} from "@dramaticer/core";
import type {
	FloorRenderFailureView,
	FloorRenderView,
	SandboxAssetLinkView,
	StoryRenderView,
} from "@dramaticer/protocol";
import {
	FLOOR_INLINE_SCRIPT_EXTERNALIZE_THRESHOLD,
	type SandboxAssetsContext,
	ensureSandboxAsset,
} from "./sandbox-assets.js";

export interface RenderStoryFloorsOptions {
	readonly extensions?: HostExtensions<StoryStore>;
	readonly scope?: StoryAssembledScope;
	readonly sandboxAssets?: SandboxAssetsContext;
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
	const grantedCapabilities = readStorySandboxGrantedCapabilities(
		store,
		storyId,
	);
	const allowDynamicEval = readStorySandboxDynamicEval(store, storyId);
	const hiddenSet = new Set(readStoryHiddenFloorIds(store, storyId));
	const loadFailures: FloorRenderFailureView[] = scope.rendererLoadFailures.map(
		(failure) => ({ renderer: failure.renderer, error: failure.error }),
	);
	try {
		if (scope.kernel.floorRenderers().length === 0) {
			return {
				storyId,
				floors: nodeIds.map((nodeId) => ({
					...emptyFloorView(nodeId, hiddenSet.has(nodeId)),
					failures: loadFailures,
				})),
			};
		}
		const floors: FloorRenderView[] = [];
		for (const nodeId of nodeIds) {
			const isHidden = hiddenSet.has(nodeId);
			const node = store.getNode(nodeId);
			if (
				node === null ||
				node.storyId !== storyId ||
				node.role !== "assistant"
			) {
				floors.push({
					...emptyFloorView(nodeId, isHidden),
					failures: loadFailures,
				});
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
			const resolvedPermissions = outcome.floor
				? resolveSandboxBridgeCapabilities(
						outcome.floor.permissions,
						grantedCapabilities,
					)
				: [];

			let script = outcome.floor?.script ?? null;
			const externalAssets: SandboxAssetLinkView[] = [];
			if (
				options.sandboxAssets !== undefined &&
				script !== null &&
				Buffer.byteLength(script, "utf8") >
					FLOOR_INLINE_SCRIPT_EXTERNALIZE_THRESHOLD
			) {
				const stored = await ensureSandboxAsset(
					options.sandboxAssets.dir,
					options.sandboxAssets.bootNonce,
					script,
					"js",
				);
				externalAssets.push({ kind: "js", url: stored.urlPath });
				script = null;
			}

			floors.push({
				nodeId,
				renderer: outcome.floor?.renderer ?? null,
				name: outcome.floor?.name ?? null,
				html: outcome.floor?.html ?? null,
				script,
				style: outcome.floor?.style ?? null,
				permissions: resolvedPermissions,
				failures: [...loadFailures, ...outcome.failures.map(toFailureView)],
				...(isHidden ? { isHidden: true } : {}),
				...(allowDynamicEval && outcome.floor !== null
					? { allowDynamicEval: true }
					: {}),
				...(options.sandboxAssets !== undefined && outcome.floor !== null
					? {
							bootNonce: options.sandboxAssets.bootNonce,
							vendorAssets: options.sandboxAssets.vendorUrls,
						}
					: {}),
				...(externalAssets.length > 0 ? { externalAssets } : {}),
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

/** 查询渲染器声明的原始权限（未过滤高权限开关）；用于向玩家展示能力需求与错误原因。 */
export function storyRendererDeclaredPolicy(
	store: StoryStore,
	storyId: string,
	id: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
): StoryRendererWritePolicy | null {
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

/** 交互桥写状态前的权限与写域策略查询：遵循故事作用域门控与 I18 高权限默认关闭。 */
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
	const rawPolicy = storyRendererDeclaredPolicy(store, storyId, id, extensions);
	if (rawPolicy === null) return null;
	const granted = readStorySandboxGrantedCapabilities(store, storyId);
	return {
		...rawPolicy,
		permissions: resolveSandboxBridgeCapabilities(
			rawPolicy.permissions,
			granted,
		),
	};
}

/** 交互桥写状态前的权限查询：声明式渲染器与宿主扩展渲染器共用一条路径。 */
export function storyRendererPermissions(
	store: StoryStore,
	storyId: string,
	id: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
	scope?: StoryAssembledScope,
): readonly SandboxBridgeCapability[] | null {
	return (
		storyRendererWritePolicy(store, storyId, id, extensions, scope)
			?.permissions ?? null
	);
}

function emptyFloorView(nodeId: string, isHidden = false): FloorRenderView {
	return {
		nodeId,
		renderer: null,
		name: null,
		html: null,
		script: null,
		style: null,
		permissions: [],
		failures: [],
		...(isHidden ? { isHidden: true } : {}),
	};
}

function toFailureView(failure: FloorRenderFailure): FloorRenderFailureView {
	return { renderer: failure.renderer, error: failure.error };
}
