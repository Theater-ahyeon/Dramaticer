// 楼层渲染：把故事上安装的声明式渲染器与宿主扩展渲染器装进真正的主内核，再按注册顺序认领楼层。
// 渲染只产出显示内容，楼层原文不动（I8）；没有渲染器认领或渲染失败时返回空结果，
// 前端按原生方式显示正文。
import {
	type FloorBridgeCapability,
	type FloorRenderFailure,
	type HostExtensions,
	LiteKernel,
	type StoryStore,
	createDeclarativeFloorRendererPlugin,
	emptyHostExtensions,
	readLedger,
	readStoryFloorRenderers,
} from "@dramaticer/core";
import type {
	FloorRenderFailureView,
	FloorRenderView,
	StoryRenderView,
} from "@dramaticer/protocol";

export async function renderStoryFloors(
	store: StoryStore,
	storyId: string,
	nodeIds: readonly string[],
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
): Promise<StoryRenderView> {
	const stored = readStoryFloorRenderers(store, storyId).filter(
		(entry) => entry.enabled,
	);
	const extRenderers = extensions.floorRenderers.createFloorRenderers(
		store,
		storyId,
	);
	if (stored.length === 0 && extRenderers.length === 0) {
		return { storyId, floors: nodeIds.map(emptyFloorView) };
	}
	const kernel = new LiteKernel();
	const loadFailures: FloorRenderFailureView[] = [];
	try {
		for (const entry of stored) {
			const status = await kernel.load(
				createDeclarativeFloorRendererPlugin(entry.definition),
			);
			if (status.state !== "active") {
				loadFailures.push({
					renderer: entry.id,
					error: status.reason ?? "渲染器没有激活",
				});
			}
		}
		for (const extRenderer of extRenderers) {
			const status = await kernel.load({
				name: extRenderer.plugin,
				apply(context) {
					context.floorRenderer(extRenderer.definition);
				},
			});
			if (status.state !== "active") {
				loadFailures.push({
					renderer: extRenderer.definition.id,
					error: status.reason ?? "渲染器没有激活",
				});
			}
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
			const outcome = await kernel.renderFloor({
				nodeId,
				raw: node.raw,
				state: readLedger(store, nodeId),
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
		await kernel.dispose();
	}
}

export interface StoryRendererWritePolicy {
	readonly permissions: readonly FloorBridgeCapability[];
	readonly allowedStatePrefixes?: readonly string[];
}

/** 交互桥写状态前的权限与写域策略查询：声明式渲染器与宿主扩展渲染器共用一条路径。 */
export function storyRendererWritePolicy(
	store: StoryStore,
	storyId: string,
	id: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
): StoryRendererWritePolicy | null {
	const stored = readStoryFloorRenderers(store, storyId).find(
		(entry) => entry.id === id,
	);
	if (stored !== undefined) {
		if (!stored.enabled) return null;
		const prefixes = stored.definition.payload.allowedStatePrefixes;
		return {
			permissions: stored.definition.payload.permissions,
			...(prefixes === undefined ? {} : { allowedStatePrefixes: prefixes }),
		};
	}
	return extensions.floorRenderers.getWritePolicy(store, storyId, id);
}

/** 交互桥写状态前的权限查询：声明式渲染器与宿主扩展渲染器共用一条路径。 */
export function storyRendererPermissions(
	store: StoryStore,
	storyId: string,
	id: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
): readonly FloorBridgeCapability[] | null {
	return (
		storyRendererWritePolicy(store, storyId, id, extensions)?.permissions ??
		null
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
