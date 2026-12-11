import {
	type SandboxDomainGroup,
	isForbiddenSsrfHost,
} from "@dramaticer/core/sandbox";
import type {
	SandboxAllowedDomainGroupsView,
	SandboxDomainSuggestionView,
	SandboxTrustPublicAssetsResult,
	StoryPluginsView,
} from "@dramaticer/protocol";
import { useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { api } from "../api";
import { notifyStorySandboxRefresh } from "./story-sandbox-context";

export interface PublicAssetPartition {
	readonly pendingMedia: readonly string[];
	readonly pendingCdn: readonly string[];
	readonly skippedApi: readonly string[];
	readonly pendingPublicCount: number;
}

/** 沙箱内部虚拟占位域名（用于避免 about:srcdoc 构造 URL 失败），绝不提示玩家放行。 */
export function isVirtualSandboxDomain(domain: string): boolean {
	const normalized = domain.trim().toLowerCase().replace(/\.$/, "");
	return (
		normalized === "sandbox.local" || normalized.endsWith(".sandbox.local")
	);
}

/**
 * 将检测到的沙箱域名按安全分组拆分为待放行的公共媒体/前端库，以及必须手动审批的联网接口（I18）。
 */
export function partitionPublicAssetSuggestions(
	suggestions: readonly SandboxDomainSuggestionView[],
	allowedGroups?: SandboxAllowedDomainGroupsView,
): PublicAssetPartition {
	const allowedMedia = new Set(allowedGroups?.media ?? []);
	const allowedCdn = new Set(allowedGroups?.cdn ?? []);
	const allowedApi = new Set(allowedGroups?.api ?? []);
	const pendingMedia: string[] = [];
	const pendingCdn: string[] = [];
	const skippedApi: string[] = [];
	for (const item of suggestions) {
		if (
			isVirtualSandboxDomain(item.domain) ||
			isForbiddenSsrfHost(item.domain)
		) {
			continue;
		}
		if (item.suggestedGroup === "api") {
			if (!allowedApi.has(item.domain) && !skippedApi.includes(item.domain)) {
				skippedApi.push(item.domain);
			}
			continue;
		}
		if (item.suggestedGroup === "cdn") {
			if (!allowedCdn.has(item.domain) && !pendingCdn.includes(item.domain)) {
				pendingCdn.push(item.domain);
			}
			continue;
		}
		if (!allowedMedia.has(item.domain) && !pendingMedia.includes(item.domain)) {
			pendingMedia.push(item.domain);
		}
	}
	return {
		pendingMedia,
		pendingCdn,
		skippedApi,
		pendingPublicCount: pendingMedia.length + pendingCdn.length,
	};
}

const FULL_ST_COMPAT_PLUGIN_IDS = [
	"compat.st-card-sandbox",
	"compat.st-mvu",
	"compat.st-worldbook",
	"compat.st-preset",
] as const;

/**
 * 组装「完整酒馆兼容玩法」的原子插件开关表：
 * 启用目标 ST 子插件的同时，自动关闭同互斥能力组（`exclusivity === "exclusive"`）的原生冲突插件（如原生世界图谱 vs 原样设定书），避免 409 冲突。
 */
export function buildFullStCompatPluginSwitches(
	pluginsView: StoryPluginsView | null,
): Record<string, boolean> {
	const switches: Record<string, boolean> = {};
	if (pluginsView === null) {
		for (const id of FULL_ST_COMPAT_PLUGIN_IDS) switches[id] = true;
		return switches;
	}
	const targetSet = new Set<string>(FULL_ST_COMPAT_PLUGIN_IDS);
	const exclusiveGroups = new Set<string>();
	for (const plugin of pluginsView.plugins) {
		if (targetSet.has(plugin.id)) {
			switches[plugin.id] = true;
			if (plugin.exclusivity === "exclusive") {
				exclusiveGroups.add(plugin.capabilityGroup);
			}
		}
	}
	for (const plugin of pluginsView.plugins) {
		if (
			!targetSet.has(plugin.id) &&
			plugin.exclusivity === "exclusive" &&
			exclusiveGroups.has(plugin.capabilityGroup) &&
			plugin.enabled
		) {
			switches[plugin.id] = false;
		}
	}
	return switches;
}

export interface CardFrontendBannerProps {
	readonly storyId: string;
	readonly sandboxEnabled: boolean;
	readonly detectedDomainSuggestions: readonly SandboxDomainSuggestionView[];
	readonly allowedDomainGroups?: SandboxAllowedDomainGroupsView;
	readonly onApplied?: (result: SandboxTrustPublicAssetsResult) => void;
	readonly onDismiss?: () => void;
	readonly compact?: boolean;
}

/**
 * 独立可复用的原卡前端授权条：一键启用 `compat.st-card-sandbox` 并仅放行公共 `media`/`cdn` 域名，
 * 绝不自动放行 `api` 联网接口或任何高权限写桥能力（I18）。
 */
export function CardFrontendBanner({
	storyId,
	sandboxEnabled,
	detectedDomainSuggestions,
	allowedDomainGroups,
	onApplied,
	onDismiss,
	compact = false,
}: CardFrontendBannerProps) {
	const inRouter = useInRouterContext();
	const [busy, setBusy] = useState(false);
	const [confirmFull, setConfirmFull] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const partition = partitionPublicAssetSuggestions(
		detectedDomainSuggestions,
		allowedDomainGroups,
	);
	const needsEnable = !sandboxEnabled;
	const hasWork = needsEnable || partition.pendingPublicCount > 0;
	const hasFullGameplayWork =
		needsEnable ||
		partition.pendingPublicCount > 0 ||
		partition.skippedApi.length > 0;
	if (!hasWork && partition.skippedApi.length === 0) return null;

	const summaryParts: string[] = [];
	if (partition.pendingMedia.length > 0) {
		summaryParts.push(`图片与媒体 ${partition.pendingMedia.length} 个`);
	}
	if (partition.pendingCdn.length > 0) {
		summaryParts.push(`脚本与样式 ${partition.pendingCdn.length} 个`);
	}
	if (partition.skippedApi.length > 0) {
		summaryParts.push(
			`网络请求 ${partition.skippedApi.length} 个（默认拦截，需手动允许）`,
		);
	}

	const applyTrust = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const result = await api.trustSandboxPublicAssets(storyId, {
				enableSandbox: true,
			});
			notifyStorySandboxRefresh(storyId);
			onApplied?.(result);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const applyFullGameplay = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const pluginsView = await api.getStoryPlugins(storyId).catch(() => null);
			const switches = buildFullStCompatPluginSwitches(pluginsView);
			if (Object.keys(switches).length > 0) {
				await api.updateStoryPlugins(storyId, { switches });
			}
			const result = await api.trustSandboxPublicAssets(storyId, {
				enableSandbox: true,
			});
			for (const domain of partition.skippedApi) {
				await api.updateSandboxDomain(storyId, domain, true, "media");
				await api.updateSandboxDomain(storyId, domain, true, "cdn");
				await api.updateSandboxDomain(storyId, domain, true, "api");
			}
			for (const cap of [
				"writeState",
				"mutateFloors",
				"sendMessage",
				"writeLore",
			] as const) {
				await api.updateSandboxCapability(storyId, cap, true);
			}
			await api.updateSandboxDynamicEval(storyId, true);
			setConfirmFull(false);
			notifyStorySandboxRefresh(storyId);
			onApplied?.(result);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
		}
	};

	const actionLabel = busy
		? "处理中…"
		: needsEnable && partition.pendingPublicCount > 0
			? "启用并允许外部资源"
			: needsEnable
				? "启用原卡前端"
				: "允许图片与脚本资源";

	return (
		<output
			className={compact ? "sandbox-notice compact" : "sandbox-notice"}
			data-testid="card-frontend-banner"
		>
			<div className="sandbox-notice-head">
				<div>
					<strong>{needsEnable ? "原卡前端" : "外部资源待允许"}</strong>
					{summaryParts.length > 0 ? (
						<p className="muted">{summaryParts.join(" · ")}</p>
					) : (
						<p className="muted">包含自定义排版或脚本，将在隔离沙箱中运行</p>
					)}
					{error !== null ? <p className="err">{error}</p> : null}
				</div>
				<div className="sandbox-notice-actions">
					{confirmFull ? (
						<span className="story-sandbox-confirm">
							<button
								type="button"
								className="btn sm gold"
								disabled={busy}
								onClick={() => void applyFullGameplay()}
							>
								{busy ? "启用中…" : "确认开启完整玩法（仅本故事）"}
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy}
								onClick={() => setConfirmFull(false)}
							>
								取消
							</button>
						</span>
					) : (
						<>
							{hasWork ? (
								<button
									type="button"
									className="btn sm gold"
									disabled={busy}
									onClick={() => void applyTrust()}
								>
									{actionLabel}
								</button>
							) : null}
							{hasFullGameplayWork &&
							(partition.skippedApi.length > 0 || needsEnable) ? (
								<button
									type="button"
									className="btn sm"
									disabled={busy}
									title="仅对本故事一次性开启外部资源、已检测外链、变量写入、发送消息与动态脚本权限（仍拦截内网地址与跨源凭证）"
									onClick={() => setConfirmFull(true)}
								>
									一键完整原卡玩法
								</button>
							) : null}
						</>
					)}
					{inRouter ? (
						<Link
							to={`/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`}
							className="btn ghost sm"
						>
							管理权限
						</Link>
					) : (
						<a
							href={`/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`}
							className="btn ghost sm"
						>
							管理权限
						</a>
					)}
					{onDismiss !== undefined ? (
						<button
							type="button"
							className="btn ghost sm"
							disabled={busy}
							onClick={onDismiss}
						>
							忽略
						</button>
					) : null}
				</div>
			</div>
		</output>
	);
}

/** 运行时被沙箱拦截的外部域名分组勾选条（默认拦截，由玩家按分组显式放行）。 */
export function SandboxBlockedDomainsNotice({
	storyId,
	unallowedBlocked,
	allowingDomain,
	trustingPublicAssets,
	onAllowDomain,
	onTrustPublicAssets,
	onDismiss,
}: {
	readonly storyId: string;
	readonly unallowedBlocked: readonly string[];
	readonly allowingDomain: string | null;
	readonly trustingPublicAssets: boolean;
	readonly onAllowDomain: (
		domain: string,
		group: SandboxDomainGroup,
	) => Promise<unknown>;
	readonly onTrustPublicAssets: (
		domains: readonly string[],
	) => Promise<unknown>;
	readonly onDismiss: () => void;
}) {
	const inRouter = useInRouterContext();
	const [selected, setSelected] = useState<
		Readonly<Record<string, Partial<Record<SandboxDomainGroup, boolean>>>>
	>({});
	const [applying, setApplying] = useState(false);

	const hasSelection = unallowedBlocked.some((domain) => {
		const groups = selected[domain];
		return (
			groups !== undefined &&
			(groups.media === true || groups.cdn === true || groups.api === true)
		);
	});
	const target = `/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`;

	return (
		<output className="sandbox-notice">
			<div className="sandbox-notice-head">
				<strong>
					{unallowedBlocked.length === 1
						? `卡片请求加载外部域名（${unallowedBlocked[0]}），已按安全沙箱拦截`
						: `卡片请求了 ${unallowedBlocked.length} 个外部域名，已按安全沙箱拦截`}
				</strong>
				<span>请按分组逐项勾选确认需要放行的权限（默认全部拦截）：</span>
			</div>
			<div className="sandbox-notice-checklist">
				{(
					[
						[
							"media",
							"图片与媒体",
							"仅允许加载图片、音视频与字体，禁止脚本与网络请求",
						],
						[
							"cdn",
							"脚本与样式",
							"仅允许 HTTPS 加载外部脚本与样式，禁止向该域名发网络请求",
						],
						[
							"api",
							"网络请求（高风险）",
							"允许卡片向该域名发起网络通信，始终禁止内网地址",
						],
					] as const
				).map(([group, title, desc]) => (
					<div key={group} className="sandbox-notice-group">
						<div className="sandbox-notice-group-meta">
							<strong>{title}</strong>
							<span className="muted">{desc}</span>
						</div>
						<div className="sandbox-notice-domains">
							{unallowedBlocked.map((domain) => (
								<label
									key={`${group}:${domain}`}
									className="sandbox-notice-check"
								>
									<input
										type="checkbox"
										checked={selected[domain]?.[group] === true}
										disabled={applying || allowingDomain !== null}
										onChange={(event) => {
											const nextChecked = event.target.checked;
											setSelected((prev) => ({
												...prev,
												[domain]: {
													...(prev[domain] ?? {}),
													[group]: nextChecked,
												},
											}));
										}}
									/>
									<span>{domain}</span>
								</label>
							))}
						</div>
					</div>
				))}
			</div>
			<div className="sandbox-notice-actions">
				<button
					type="button"
					className="btn sm gold"
					disabled={applying || allowingDomain !== null || !hasSelection}
					onClick={() => {
						const tasks: { domain: string; group: SandboxDomainGroup }[] = [];
						for (const domain of unallowedBlocked) {
							const groups = selected[domain];
							if (groups === undefined) continue;
							for (const group of ["media", "cdn", "api"] as const) {
								if (groups[group] === true) {
									tasks.push({ domain, group });
								}
							}
						}
						if (tasks.length === 0) return;
						setApplying(true);
						void (async () => {
							try {
								for (const item of tasks) {
									await onAllowDomain(item.domain, item.group);
								}
								setSelected({});
							} finally {
								setApplying(false);
							}
						})();
					}}
				>
					{applying || allowingDomain !== null ? "放行中…" : "确认放行所选权限"}
				</button>
				<button
					type="button"
					className="btn sm"
					disabled={trustingPublicAssets || applying || allowingDomain !== null}
					onClick={() => void onTrustPublicAssets(unallowedBlocked)}
				>
					{trustingPublicAssets ? "处理中…" : "允许图片与脚本资源"}
				</button>
				{inRouter ? (
					<Link className="btn ghost sm" to={target}>
						管理权限
					</Link>
				) : (
					<a className="btn ghost sm" href={target}>
						管理权限
					</a>
				)}
				<button type="button" className="btn ghost sm" onClick={onDismiss}>
					忽略
				</button>
			</div>
		</output>
	);
}
