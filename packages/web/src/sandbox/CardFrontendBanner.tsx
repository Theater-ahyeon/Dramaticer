import type {
	SandboxAllowedDomainGroupsView,
	SandboxDomainSuggestionView,
	SandboxTrustPublicAssetsResult,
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
		if (isVirtualSandboxDomain(item.domain)) {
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
	const [error, setError] = useState<string | null>(null);
	const partition = partitionPublicAssetSuggestions(
		detectedDomainSuggestions,
		allowedDomainGroups,
	);
	const needsEnable = !sandboxEnabled;
	const hasWork = needsEnable || partition.pendingPublicCount > 0;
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
