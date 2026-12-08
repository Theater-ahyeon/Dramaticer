import type { SandboxDomainGroup } from "@dramaticer/core/sandbox";
import type { FloorRenderView, StorySandboxView } from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import {
	notifyStorySandboxRefresh,
	useStorySandboxHost,
} from "../sandbox/story-sandbox-context";
import { errorText, useLoad } from "./ui";

/** 管理故事沙箱配置、服务端楼层渲染映射、拦截域名清单与放行操作。 */
export function usePlaySandboxState(input: {
	readonly storyId: string;
	readonly nodes: readonly { readonly id: string; readonly role: string }[];
	readonly reloadStoryPlugins: () => void;
	readonly toast: (message: string) => void;
}) {
	const { storyId, nodes, reloadStoryPlugins, toast } = input;
	const sandboxHost = useStorySandboxHost();
	const sandbox = useLoad<StorySandboxView>(
		() => api.getStorySandbox(storyId),
		[storyId],
	);
	const [blockedDomains, setBlockedDomains] = useState<string[]>([]);
	const [allowingDomain, setAllowingDomain] = useState<string | null>(null);
	const [trustingPublicAssets, setTrustingPublicAssets] = useState(false);

	// 切换故事或卸载游玩页时清空沙箱拦截状态，不把上一个故事的拦截提示带到下一个故事。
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

	// 渲染片断由服务端的插件内核派生；仅增量请求未请求过的楼层，避免每轮全量重打。
	const [rendered, setRendered] = useState<
		ReadonlyMap<string, FloorRenderView>
	>(() => new Map());
	const renderRequestedRef = useRef<Set<string>>(new Set());
	const renderScopeRef = useRef("");

	useEffect(() => {
		const scope = `${storyId}|${sandboxRenderKey}`;
		if (renderScopeRef.current !== scope) {
			renderScopeRef.current = scope;
			renderRequestedRef.current = new Set();
			setRendered((prev) => (prev.size === 0 ? prev : new Map()));
		}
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
				// 瞬时错误时释放标记以便重试，并保留已有渲染结果避免正文闪烁。
				for (const id of missing) renderRequestedRef.current.delete(id);
			});
		return () => {
			active = false;
		};
	}, [storyId, assistantIds, sandboxRenderKey]);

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
