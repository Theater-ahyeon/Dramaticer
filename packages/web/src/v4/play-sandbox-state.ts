import { parseBlocks } from "@dramaticer/core/blocks";
import type { SandboxDomainGroup } from "@dramaticer/core/sandbox";
import {
	type DisplayedContent,
	type FloorRenderView,
	type ImageWorkflowsView,
	type StoryPluginsView,
	type StorySandboxView,
	type StoryView,
	type TtsStoryView,
	toDisplayedBlocks,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import {
	notifyStorySandboxRefresh,
	useStorySandboxHost,
} from "../sandbox/story-sandbox-context";
import { buildBranchOptions } from "./branch-tree";
import { errorText, useLoad } from "./ui";

function hasCustomBlockItem(items: readonly DisplayedContent[]): boolean {
	for (const item of items) {
		if (item.kind !== "block") continue;
		if (item.name !== "thinking" && item.name !== "options") return true;
		if (hasCustomBlockItem(item.content)) return true;
	}
	return false;
}

export const DOCK_COLLAPSED_KEY = "dramaticer.dockCollapsed";

export function readBoolFlag(key: string): boolean {
	try {
		return localStorage.getItem(key) === "on";
	} catch {
		return false;
	}
}

export function storedDockCollapsed(): boolean {
	try {
		return localStorage.getItem(DOCK_COLLAPSED_KEY) === "1";
	} catch {
		return false;
	}
}

export function usePlayVisualAndPluginFlags(input: {
	readonly storyId: string;
	readonly storyData: StoryView | null;
	readonly pluginsData: StoryPluginsView | null;
	readonly nodes?: readonly {
		readonly id: string;
		readonly role: string;
		readonly raw: string;
	}[];
}) {
	const { storyId, storyData, pluginsData, nodes } = input;
	const pluginEnabled = (id: string) =>
		pluginsData?.plugins.some((item) => item.id === id && item.enabled) ===
		true;
	const visualStageEnabled = pluginEnabled("native.visual-stage");
	const planModeEnabled = pluginEnabled("native.plan-mode");
	const hasCustomBlocks = useMemo(
		() =>
			(nodes ?? []).some(
				(node) =>
					node.role === "assistant" &&
					hasCustomBlockItem(getCachedParsedBlocks(node.id, node.raw)),
			),
		[nodes],
	);
	const sandboxNeeded =
		storyData !== null &&
		(storyData.hasCardFrontend === true ||
			pluginEnabled("compat.st-card-sandbox") ||
			pluginEnabled("compat.st-regex") ||
			hasCustomBlocks);
	useEffect(() => {
		if (storyData === null) return;
		dispatchStoryLoaded({
			storyId,
			title: storyData.title,
			sandboxEnabled: sandboxNeeded,
		});
	}, [storyId, storyData, sandboxNeeded]);
	const imageWorkflows = useLoad<ImageWorkflowsView>(
		() =>
			visualStageEnabled
				? api.getImageWorkflows()
				: Promise.resolve({ workflows: [] }),
		[visualStageEnabled],
	);
	const canLoadTts = pluginsData !== null && visualStageEnabled;
	const ttsView = useLoad<TtsStoryView | null>(
		() =>
			canLoadTts
				? api.getStoryTts(storyId).catch(() => null)
				: Promise.resolve(null),
		[storyId, canLoadTts],
		{ resetKey: storyId },
	);
	const [stageModeOpen, setStageModeOpen] = useState(() =>
		readBoolFlag("dramaticer.stageMode"),
	);
	return {
		visualStageEnabled,
		planModeEnabled,
		sandboxNeeded,
		imageWorkflows,
		ttsActive: ttsView.data?.settings.enabled === true,
		ttsSettings: ttsView.data?.settings ?? null,
		stageModeOpen,
		setStageModeOpen,
	};
}

const PARSED_BLOCKS_CACHE_MAX = 1_000;
const parsedBlocksCache = new Map<string, readonly DisplayedContent[]>();

/** 按不可变楼层原文（I4）缓存解析结果，避免每轮重扫全路径。 */
export function getCachedParsedBlocks(
	nodeId: string,
	raw: string,
): readonly DisplayedContent[] {
	const key = `${nodeId}\u0000${raw.length}`;
	const hit = parsedBlocksCache.get(key);
	if (hit !== undefined) return hit;
	const parsed = toDisplayedBlocks(parseBlocks(raw));
	if (parsedBlocksCache.size >= PARSED_BLOCKS_CACHE_MAX) {
		const oldest = parsedBlocksCache.keys().next().value;
		if (oldest !== undefined) parsedBlocksCache.delete(oldest);
	}
	parsedBlocksCache.set(key, parsed);
	return parsed;
}

export function buildFloorMetaMap<T extends { readonly nodeId: string }>(
	floors: readonly T[] | undefined,
): Map<string, T> {
	return new Map((floors ?? []).map((meta) => [meta.nodeId, meta] as const));
}

export function buildParsedBlocksMap(
	nodes: readonly {
		readonly id: string;
		readonly role: string;
		readonly raw: string;
	}[],
): Map<string, readonly DisplayedContent[]> {
	return new Map(
		nodes
			.filter((node) => node.role === "assistant")
			.map(
				(node) => [node.id, getCachedParsedBlocks(node.id, node.raw)] as const,
			),
	);
}

export function dispatchStoryLoaded(detail: {
	readonly storyId: string;
	readonly title: string;
	readonly sandboxEnabled: boolean;
}): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent("dramaticer:story-loaded", { detail }));
}

/**
 * 按需加载故事沙箱配置与楼层渲染结果：
 * 仅当故事启用了沙箱/兼容插件或包含导入卡前端时才请求 `/sandbox` 与 `/sandbox/floors`，
 * 避免原生故事首屏触发额外沙箱网络请求。
 */
export function usePlaySandboxGated(input: {
	readonly storyId: string;
	readonly enabled: boolean;
	readonly nodes: readonly { readonly id: string; readonly role: string }[];
	readonly reloadStoryPlugins: () => void;
	readonly toast: (message: string) => void;
}) {
	const { storyId, enabled, nodes, reloadStoryPlugins, toast } = input;
	const sandboxHost = useStorySandboxHost();
	const activeEnabled = enabled || sandboxHost.reloadTick > 0;
	const sandbox = useLoad<StorySandboxView | null>(
		() =>
			activeEnabled && storyId !== ""
				? api.getStorySandbox(storyId)
				: Promise.resolve(null),
		[storyId, activeEnabled],
		{ resetKey: storyId },
	);
	const [blockedDomains, setBlockedDomains] = useState<string[]>([]);
	const [allowingDomain, setAllowingDomain] = useState<string | null>(null);
	const [trustingPublicAssets, setTrustingPublicAssets] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时重置拦截列表
	useEffect(() => {
		setBlockedDomains([]);
		setAllowingDomain(null);
		setTrustingPublicAssets(false);
		return () => {
			setBlockedDomains([]);
		};
	}, [storyId]);

	useEffect(() => {
		if (sandboxHost.reloadTick === 0) return;
		sandbox.reload();
	}, [sandboxHost.reloadTick, sandbox.reload]);

	const sandboxRenderKey = [
		sandbox.data?.sandboxEnabled === true ? "1" : "0",
		sandbox.data?.allowDynamicEval === true ? "1" : "0",
		(sandbox.data?.renderers ?? [])
			.map((r) => `${r.id}:${r.enabled ? "1" : "0"}`)
			.join(","),
		(sandbox.data?.grantedCapabilities ?? []).join(","),
	].join("|");

	const assistantIds = useMemo(
		() =>
			nodes.filter((node) => node.role === "assistant").map((node) => node.id),
		[nodes],
	);

	const [rendered, setRendered] = useState<
		ReadonlyMap<string, FloorRenderView>
	>(() => new Map());
	const renderRequestedRef = useRef<Set<string>>(new Set());
	const renderScopeRef = useRef("");

	useEffect(() => {
		if (!activeEnabled || sandbox.data === null || storyId === "") {
			return;
		}
		const scope = `${storyId}|${sandboxRenderKey}`;
		if (renderScopeRef.current !== scope) {
			renderScopeRef.current = scope;
			renderRequestedRef.current = new Set();
			setRendered((prev) => (prev.size === 0 ? prev : new Map()));
		}
		const hasRenderers =
			sandbox.data.sandboxEnabled === true || sandbox.data.renderers.length > 0;
		if (!hasRenderers) return;
		const missing = assistantIds.filter(
			(id) => !renderRequestedRef.current.has(id),
		);
		if (missing.length === 0) return;
		for (const id of missing) renderRequestedRef.current.add(id);
		let active = true;
		api
			.renderFloors(storyId, missing)
			.then((view) => {
				if (!active) return;
				setRendered((prev) => {
					const next = new Map(prev);
					for (const floor of view.floors) {
						if (floor.renderer !== null) next.set(floor.nodeId, floor);
					}
					return next;
				});
			})
			.catch(() => {
				for (const id of missing) renderRequestedRef.current.delete(id);
			});
		return () => {
			active = false;
		};
	}, [storyId, activeEnabled, sandbox.data, assistantIds, sandboxRenderKey]);

	const allowBlockedDomain = async (
		domain: string,
		group: SandboxDomainGroup = "media",
	) => {
		setAllowingDomain(domain);
		try {
			await api.updateSandboxDomain(storyId, domain, true, group);
			sandbox.reload();
			notifyStorySandboxRefresh(storyId);
			setBlockedDomains((previous) =>
				previous.filter((item) => item !== domain),
			);
			toast(`已放行 ${domain}`);
		} catch (error) {
			toast(errorText(error));
		} finally {
			setAllowingDomain(null);
		}
	};

	const trustPublicSandboxAssets = async (domains?: readonly string[]) => {
		setTrustingPublicAssets(true);
		try {
			const result = await api.trustSandboxPublicAssets(storyId, {
				enableSandbox: true,
				...(domains === undefined ? {} : { domains }),
			});
			sandbox.reload();
			reloadStoryPlugins();
			notifyStorySandboxRefresh(storyId);
			const allowedNow = new Set([
				...result.allowedMedia,
				...result.allowedCdn,
			]);
			if (allowedNow.size > 0) {
				setBlockedDomains((previous) =>
					previous.filter((item) => !allowedNow.has(item)),
				);
			}
			const totalAllowed = allowedNow.size;
			const skippedNote =
				result.skippedApiDomains.length > 0
					? `，${result.skippedApiDomains.length} 个网络请求需手动允许`
					: "";
			toast(
				totalAllowed > 0
					? `已启用原卡前端并允许 ${totalAllowed} 个外部资源${skippedNote}`
					: `已启用原卡前端${skippedNote}`,
			);
			return result;
		} catch (error) {
			toast(errorText(error));
			return null;
		} finally {
			setTrustingPublicAssets(false);
		}
	};

	const allowedSet = new Set(sandbox.data?.allowedDomains ?? []);
	const unallowedBlocked = blockedDomains.filter(
		(domain) => !allowedSet.has(domain),
	);

	const addBlockedDomain = (host: string) =>
		setBlockedDomains((previous) =>
			previous.includes(host) ? previous : [...previous, host],
		);

	return {
		sandbox,
		rendered,
		unallowedBlocked,
		allowingDomain,
		trustingPublicAssets,
		allowBlockedDomain,
		trustPublicSandboxAssets,
		addBlockedDomain,
	};
}

/** 仅在分支树展开、已显式触发或当前路径存在多候选兄弟楼层时按需加载 `/tree`，并在确认多分支后保持激活避免回退分支下拉消失。 */
export function usePlayLazyTree(input: {
	readonly storyId: string;
	readonly nodes: readonly { readonly candidateCount?: number }[];
}) {
	const { storyId, nodes } = input;
	const [treeOpen, setTreeOpen] = useState(false);
	const [treeRequested, setTreeRequested] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时复位按需分支树状态
	useEffect(() => {
		setTreeOpen(false);
		setTreeRequested(false);
	}, [storyId]);

	const hasSiblingBranch = nodes.some((node) => (node.candidateCount ?? 1) > 1);
	const treeActive = treeOpen || treeRequested || hasSiblingBranch;
	const tree = useLoad(
		() => (treeActive ? api.getTreeLazy(storyId) : Promise.resolve(null)),
		[storyId, treeActive],
		{ resetKey: storyId },
	);

	useEffect(() => {
		if (
			!treeRequested &&
			(hasSiblingBranch ||
				(tree.data !== null && buildBranchOptions(tree.data).length > 1))
		) {
			setTreeRequested(true);
		}
	}, [treeRequested, hasSiblingBranch, tree.data]);

	return {
		treeOpen,
		setTreeOpen,
		tree,
		ensureTree: () => setTreeRequested(true),
	};
}
