// W1-M2 故事级 Cordis 三层兼容诊断视图与档位映射计算（<= 250 行）。
import {
	type HostExtensions,
	type SandboxBridgeCapability,
	type StoryPluginProfileId,
	type StoryStore,
	classifySandboxDomainHint,
	isForbiddenSsrfHost,
	isJsonObject,
	listSandboxRejections,
	mergeSandboxDomainHint,
	readImportAuditWarnings,
	readStoryFloorRenderers,
	readStoryPluginScopeState,
	readStorySandboxDetectedDomainHints,
	readStorySandboxDomains,
	readStorySandboxGrantedCapabilities,
} from "@dramaticer/core";
import type {
	CardCompatTier,
	CompatActionHint,
	CompatUnsupportedItem,
	StoryCompatDiagnosticView,
	StoryCompatProfileId,
} from "@dramaticer/protocol";

const TIER_LABELS: Readonly<Record<CardCompatTier, string>> = {
	tier1_ok: "完全就绪",
	tier2_limited: "受限运行",
	tier3_blocked: "需要处理",
};
const PROFILE_LABELS: Readonly<Record<StoryCompatProfileId, string>> = {
	"next-gen-native": "原生模式",
	"native-brain-st-ui": "原生大脑 + 原卡界面",
	"st-full-compat": "酒馆全兼容",
};
const HIGH_PRIV_CAPS: readonly SandboxBridgeCapability[] = [
	"writeState",
	"mutateFloors",
	"writeLore",
	"backgroundGenerate",
];

export function isStoryCompatProfileId(v: unknown): v is StoryCompatProfileId {
	return (
		v === "next-gen-native" ||
		v === "native-brain-st-ui" ||
		v === "st-full-compat"
	);
}
export function toCordisProfileId(
	id: StoryCompatProfileId,
): StoryPluginProfileId {
	if (id === "native-brain-st-ui") return "native-brain-card-ui";
	return id === "st-full-compat" ? "full-st-verbatim" : "next-gen-native";
}
export function toCompatProfileId(
	id: StoryPluginProfileId | null,
): StoryCompatProfileId {
	if (id === "native-brain-card-ui") return "native-brain-st-ui";
	return id === "full-st-verbatim" ? "st-full-compat" : "next-gen-native";
}

function collectPendingDomains(store: StoryStore, storyId: string) {
	const d = readStorySandboxDomains(store, storyId);
	const hints = readStorySandboxDetectedDomainHints(store, storyId);
	const allow = {
		media: new Set(d.allowedGroups.media),
		cdn: new Set(d.allowedGroups.cdn),
		api: new Set(d.allowedGroups.api),
	};
	const pendingPublicDomains: string[] = [];
	const pendingApiDomains: string[] = [];
	for (const domain of d.detected) {
		const norm = domain.trim().toLowerCase().replace(/\.$/, "");
		const virt = norm === "sandbox.local" || norm.endsWith(".sandbox.local");
		if (virt || isForbiddenSsrfHost(domain)) continue;
		const g = mergeSandboxDomainHint(
			hints[domain],
			classifySandboxDomainHint(domain),
		);
		if (g === "api") {
			if (!allow.api.has(domain)) pendingApiDomains.push(domain);
		} else if (!allow[g].has(domain)) pendingPublicDomains.push(domain);
	}
	return {
		detected: d.detected.length,
		pendingPublicDomains,
		pendingApiDomains,
	};
}

export function buildStoryCompatDiagnosticView(input: {
	readonly store: StoryStore;
	readonly extensions: HostExtensions<StoryStore>;
	readonly storyId: string;
	readonly channelsConfigured: boolean;
	readonly nowIso: string;
}): StoryCompatDiagnosticView {
	const { store, extensions, storyId, channelsConfigured, nowIso } = input;
	const scope = readStoryPluginScopeState(store, storyId);
	const enabled = scope.resolved.ok ? scope.resolved.enabledIds : [];
	const sandboxEnabled = enabled.includes("compat.st-card-sandbox");
	const rawCordisProfileId = scope.overrides.profileId ?? null;
	const currentProfileId = toCompatProfileId(rawCordisProfileId);
	const rawUi = store.getStoryValue(storyId, "st.compat.cardUi");
	const ui = isJsonObject(rawUi) ? rawUi : null;
	const scriptCount = ui && Array.isArray(ui.scripts) ? ui.scripts.length : 0;
	const cardRegexCount =
		ui && Array.isArray(ui.regexes) ? ui.regexes.length : 0;
	const regexRuleCount =
		extensions.textTransformTester?.countStoryRules?.(store, storyId) ??
		cardRegexCount;
	const dom = collectPendingDomains(store, storyId);
	const hasCardFrontend =
		readStoryFloorRenderers(store, storyId).length > 0 ||
		extensions.floorRenderers.providers.some(
			(p) => p.listSummaries(store, storyId).length > 0,
		) ||
		dom.detected > 0 ||
		scriptCount > 0 ||
		cardRegexCount > 0;

	const granted = new Set<string>(
		readStorySandboxGrantedCapabilities(store, storyId),
	);
	const rejections = listSandboxRejections(store, storyId, 30);
	const missingSet = new Set<SandboxBridgeCapability>();
	for (const r of rejections) {
		if (r.kind !== "bridge") continue;
		const cap = HIGH_PRIV_CAPS.find((c) => c === r.target);
		if (cap && !granted.has(cap)) missingSet.add(cap);
	}
	if (scriptCount > 0 && sandboxEnabled && !granted.has("writeState")) {
		missingSet.add("writeState");
	}
	const missingCapabilities = [...missingSet];

	const unsupportedItems: CompatUnsupportedItem[] = readImportAuditWarnings(
		store,
		storyId,
	).map((w) => ({
		code: w.code,
		title: w.title,
		detail: `${w.message}${w.itemNames?.length ? `（涉及：${w.itemNames.slice(0, 4).join("、")}）` : ""}`,
		severity: w.severity === "warning" ? "warning" : "info",
	}));
	const addBad = (code: string, title: string, detail: string) =>
		unsupportedItems.push({ code, title, detail, severity: "blocking" });
	if (!scope.resolved.ok) {
		for (const c of scope.resolved.conflicts)
			addBad("cordis-plugin-conflict", "插件组合冲突", c.message);
	}
	for (const r of rejections.slice(0, 3)) {
		const prefix = r.kind === "network" ? "外链请求被拦截" : "扩展权限受限";
		addBad(`sandbox-${r.kind}`, `${prefix}：${r.target}`, r.reason);
	}

	const hasMvuOrBook =
		enabled.includes("compat.st-mvu") ||
		enabled.includes("compat.st-worldbook") ||
		store.getStoryValue(storyId, "st.preset.compatReport.v1") !== null;
	const recommendedProfileId: StoryCompatProfileId = hasCardFrontend
		? hasMvuOrBook
			? "st-full-compat"
			: "native-brain-st-ui"
		: "next-gen-native";

	const hasBlocking =
		!channelsConfigured ||
		unsupportedItems.some((item) => item.severity === "blocking");
	const hasLimited =
		(hasCardFrontend && !sandboxEnabled) ||
		dom.pendingPublicDomains.length > 0 ||
		dom.pendingApiDomains.length > 0 ||
		unsupportedItems.length > 0;
	const tier: CardCompatTier = hasBlocking
		? "tier3_blocked"
		: hasLimited
			? "tier2_limited"
			: "tier1_ok";
	const actionHints: CompatActionHint[] = [];
	const pushHint = (
		kind: CompatActionHint["kind"],
		label: string,
		description: string,
		extra?: Omit<CompatActionHint, "kind" | "label" | "description">,
	) => actionHints.push({ kind, label, description, ...extra });
	if (!channelsConfigured)
		pushHint(
			"configure-channel",
			"配置模型渠道",
			"尚未配置可用的模型渠道与密钥，配置后即可正常生成剧情。",
		);
	if (currentProfileId !== recommendedProfileId)
		pushHint(
			"switch-profile",
			`切换为「${PROFILE_LABELS[recommendedProfileId]}」`,
			`推荐使用「${PROFILE_LABELS[recommendedProfileId]}」，无需重导即可热切换。`,
			{ targetProfileId: recommendedProfileId },
		);
	if (
		dom.pendingPublicDomains.length > 0 ||
		(hasCardFrontend && !sandboxEnabled)
	)
		pushHint(
			"trust-public-assets",
			"启用原卡界面并放行公共资源",
			dom.pendingPublicDomains.length > 0
				? `安全放行 ${dom.pendingPublicDomains.length} 个公共图片/样式域名。`
				: "启用原卡交互沙箱，保留原文不可变与严格隔离。",
			{ domains: dom.pendingPublicDomains },
		);
	if (hasCardFrontend && missingCapabilities.length > 0)
		pushHint(
			"authorize-sandbox",
			"授权扩展脚本",
			`授予「${missingCapabilities[0]}」等扩展脚本能力，立即生效。`,
			{ capability: missingCapabilities[0] },
		);

	const pubCount = dom.pendingPublicDomains.length;
	return {
		storyId,
		tier,
		tierLabel: TIER_LABELS[tier],
		summaryLines: [
			`运行状态：${TIER_LABELS[tier]}（当前档位：${PROFILE_LABELS[currentProfileId]}，版本 r${scope.scopeRevision}）`,
			hasCardFrontend
				? `卡片资产：检测到 ${scriptCount} 段扩展脚本、${regexRuleCount} 条显示规则${pubCount > 0 ? `，另有 ${pubCount} 个公共资源待放行` : ""}。`
				: `卡片资产：纯叙事结构（${regexRuleCount} 条文本规则），无重前端脚本阻塞。`,
			"可逆建议：可随时在下方一键热切换运行档位，绝不修改楼层原文或丢失已导入资产。",
		],
		currentProfileId,
		rawCordisProfileId,
		recommendedProfileId,
		scopeRevision: scope.scopeRevision,
		resolvedPlugins: scope.catalog.map(({ id }) => ({
			id,
			enabled: enabled.includes(id),
		})),
		hasCardFrontend,
		sandboxEnabled,
		regexRuleCount,
		scriptCount,
		unsupportedItems,
		actionHints,
		pendingPublicDomains: dom.pendingPublicDomains,
		pendingApiDomains: dom.pendingApiDomains,
		missingCapabilities,
		channelsConfigured,
		updatedAt: nowIso,
	};
}
