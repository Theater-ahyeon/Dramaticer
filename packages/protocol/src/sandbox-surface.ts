import type {
	SandboxBridgeCapability,
	SandboxDomainGroup,
	SandboxPromptInjectionPosition,
	SandboxPromptInjectionRole,
	SandboxRejectionKind,
	SandboxStorageScope,
} from "@dramaticer/core";

/** 楼层渲染失败的渲染器；其余渲染器继续尝试，正文照常兜底显示。 */
export interface FloorRenderFailureView {
	readonly renderer: string;
	readonly error: string;
}

export interface SandboxAssetLinkView {
	readonly kind: "js" | "mjs" | "css";
	readonly url: string;
}

export interface SandboxVendorAssetUrls {
	readonly jqueryJs: string;
	readonly lodashJs: string;
	readonly toastrJs: string;
	readonly toastrCss: string;
	readonly vueJs?: string;
	readonly piniaJs?: string;
	readonly vueRouterJs?: string;
	readonly showdownJs?: string;
	readonly markedJs?: string;
	readonly tailwindJs?: string;
	readonly faCss?: string;
	readonly zodJs?: string;
	readonly yamlJs?: string;
	/** 精确的外部模块说明符到本次启动沙箱资产路径的映射。 */
	readonly moduleImports?: Readonly<Record<string, string>>;
}

export interface SandboxOverlayDescriptor {
	readonly id: string;
	readonly label: string;
	readonly icon?: string;
	readonly badge?: string;
}

export interface SandboxAllowedDomainGroupsView {
	readonly media: readonly string[];
	readonly cdn: readonly string[];
	readonly api: readonly string[];
}

export interface SandboxDomainSuggestionView {
	readonly domain: string;
	readonly suggestedGroup: SandboxDomainGroup;
}

/** 一个楼层的渲染结果；`renderer` 为空表示没有渲染器认领。 */
export interface FloorRenderView {
	readonly nodeId: string;
	readonly renderer: string | null;
	readonly name: string | null;
	readonly html: string | null;
	readonly script: string | null;
	readonly style: string | null;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly failures: readonly FloorRenderFailureView[];
	readonly isHidden?: boolean;
	readonly allowDynamicEval?: boolean;
	readonly bootNonce?: string;
	readonly vendorAssets?: SandboxVendorAssetUrls;
	readonly externalAssets?: readonly SandboxAssetLinkView[];
}

export interface StoryRenderRequest {
	/** 只渲染路径上已有的助手楼层；顺序与结果一致。 */
	readonly nodeIds: readonly string[];
}

export interface StoryRenderView {
	readonly storyId: string;
	readonly floors: readonly FloorRenderView[];
}

/** 故事上安装的楼层渲染器；权限在设置页与检视器里展示。 */
export interface StoryFloorRendererView {
	readonly id: string;
	readonly plugin: string;
	readonly name: string;
	readonly permissions: readonly SandboxBridgeCapability[];
	/** 关掉后这个渲染器不再认领楼层，正文回到原生显示。 */
	readonly enabled: boolean;
}

/** 开启或关掉一个楼层渲染器；id 可以来自卡、玩家安装或 ST 兼容层。 */
export interface SandboxRendererUpdateRequest {
	readonly enabled: boolean;
}

/** 设置页的沙箱区块：三分组允许名单、脚本里检测到的域名、已授予高权限能力与渲染器。 */
export interface StorySandboxView {
	readonly storyId: string;
	readonly allowedDomains: readonly string[];
	readonly allowedDomainGroups: SandboxAllowedDomainGroupsView;
	readonly detectedDomains: readonly string[];
	readonly detectedDomainSuggestions: readonly SandboxDomainSuggestionView[];
	readonly grantedCapabilities: readonly SandboxBridgeCapability[];
	/** 高风险显式开关：是否允许该故事沙箱使用动态脚本求值（默认 false，I18）。 */
	readonly allowDynamicEval?: boolean;
	/** 当前故事的 `compat.st-card-sandbox` 兼容沙箱插件是否已启用。 */
	readonly sandboxEnabled?: boolean;
	/** 当前故事是否检测到原卡前端内容（渲染配置、脚本或外部域名），即便尚未启用沙箱。 */
	readonly hasCardFrontend?: boolean;
	/** 当前故事已加载的文本变换（正则）规则条数（含角色卡与预设来源）。 */
	readonly regexRuleCount?: number;
	readonly renderers: readonly StoryFloorRendererView[];
}

export interface SandboxDomainUpdateRequest {
	readonly domain: string;
	readonly allowed: boolean;
	readonly group?: SandboxDomainGroup;
}

export interface SandboxCapabilityUpdateRequest {
	readonly capability: SandboxBridgeCapability;
	readonly granted: boolean;
}

/** 单故事显式开启或关闭动态脚本求值（CSP `'unsafe-eval'`，默认关闭，I18）。 */
export interface SandboxDynamicEvalUpdateRequest {
	readonly allowDynamicEval: boolean;
}

/** 一键启用原卡前端并放行检测到的公共媒体与前端库域名（严禁自动放行 `api` 或内网 SSRF，I18）。 */
export interface SandboxTrustPublicAssetsRequest {
	readonly enableSandbox?: boolean;
	readonly domains?: readonly string[];
}

export interface SandboxTrustPublicAssetsResult {
	readonly sandbox: StorySandboxView;
	readonly sandboxEnabled: boolean;
	readonly allowedMedia: readonly string[];
	readonly allowedCdn: readonly string[];
	readonly skippedApiDomains: readonly string[];
}

export interface SandboxRejectionView {
	readonly id: number;
	readonly nodeId: string | null;
	readonly renderer: string;
	readonly kind: SandboxRejectionKind;
	/** 被拒绝的方法名或请求地址。 */
	readonly target: string;
	readonly reason: string;
	readonly createdAt: string;
}

export interface SandboxRejectionsView {
	readonly storyId: string;
	readonly rejections: readonly SandboxRejectionView[];
}

/** 沙箱把越权调用与被拦截的联网请求报给父页面，父页面再记到这里。 */
export interface RecordSandboxRejectionRequest {
	readonly nodeId?: string | null;
	readonly renderer: string;
	readonly kind: SandboxRejectionKind;
	readonly target: string;
	readonly reason: string;
}

export interface SandboxStateQueryView {
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly value: unknown;
}

export interface SandboxStateWrite {
	readonly path: readonly string[];
	readonly op: "set" | "delete";
	readonly value?: unknown;
}

export interface SandboxStateWriteRequest {
	readonly renderer: string;
	readonly nodeId: string;
	readonly write: SandboxStateWrite;
}

export interface SandboxStateWriteResult {
	readonly storyId: string;
	readonly nodeId: string;
	readonly written: number;
}

export interface InstallFloorRendererRequest {
	readonly plugin: unknown;
}

export interface SandboxStorageSnapshotView {
	readonly storyId: string;
	readonly quotaBytes: number;
	readonly usedBytes: number;
	readonly local: Readonly<Record<string, string>>;
	readonly session: Readonly<Record<string, string>>;
	readonly scopeKind?: "local" | "session" | "chat" | "message" | "script";
	readonly nodeId?: string | null;
	readonly scriptId?: string | null;
}

export interface SandboxStorageMutationRequest {
	readonly renderer?: string;
	readonly op: "set" | "remove" | "clear" | "purge";
	readonly scope?: SandboxStorageScope;
	readonly scopeKind?: "local" | "session" | "chat" | "message" | "script";
	readonly nodeId?: string | null;
	readonly scriptId?: string | null;
	readonly key?: string;
	readonly value?: string;
	readonly confirm?: boolean;
}

export interface SandboxStorageMutationResult {
	readonly ok: true;
	readonly usedBytes: number;
	readonly quotaBytes: number;
}

export interface SandboxChatMessageView {
	readonly message_id: number;
	readonly nodeId: string;
	readonly role: "system" | "user" | "assistant";
	readonly name: string;
	readonly message: string;
	readonly is_hidden: boolean;
	readonly swipe_id: number;
	readonly swipes?: readonly string[];
}

export interface SandboxFloorsView {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
	readonly totalFloors: number;
	readonly messages: readonly SandboxChatMessageView[];
}

export type SandboxFloorOperation =
	| {
			readonly op: "set";
			readonly message_id: number;
			readonly message?: string;
			readonly is_hidden?: boolean;
			readonly swipe_id?: number;
	  }
	| {
			readonly op: "create";
			readonly role: "user" | "assistant" | "system";
			readonly message: string;
	  }
	| {
			readonly op: "delete";
			readonly message_id: number;
			/** 严格遵守 I4 原文不可删改：默认隐藏楼层；`branch` 在目标为头楼时切回父楼分支。 */
			readonly mode?: "hide" | "branch";
	  };

export interface SandboxFloorsMutateRequest {
	readonly renderer: string;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
	readonly operations: readonly SandboxFloorOperation[];
}

export interface SandboxFloorsMutateResult {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
	readonly createdNodeIds: readonly string[];
	readonly hiddenChangedNodeIds: readonly string[];
	readonly messages: readonly SandboxChatMessageView[];
}

export interface SandboxLoreEntryView {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly edited: boolean;
	readonly disabled: boolean;
	readonly locked: boolean;
}

export interface SandboxLoreView {
	readonly storyId: string;
	readonly loreRevision: number;
	readonly entries: readonly SandboxLoreEntryView[];
}

export interface SandboxLoreMutationItem {
	readonly id?: string;
	readonly name?: string;
	readonly content?: string;
	readonly constant?: boolean;
	readonly keywords?: readonly string[];
	readonly disabled?: boolean;
}

export interface SandboxLoreMutateRequest {
	readonly renderer: string;
	readonly entries: readonly SandboxLoreMutationItem[];
}

export interface SandboxLoreMutateResult {
	readonly storyId: string;
	readonly loreRevision: number;
	readonly updated: number;
	readonly created: number;
	readonly entries: readonly SandboxLoreEntryView[];
}

export interface StorySandboxHostInlineScript {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly isModule: boolean;
}

export interface StorySandboxHostAsset {
	readonly id: string;
	readonly name: string;
	readonly kind: "js" | "mjs" | "css";
	readonly url: string;
}

export interface StorySandboxHostBootstrapView {
	readonly storyId: string;
	readonly enabled: boolean;
	readonly renderer: string | null;
	readonly characterName: string;
	readonly bootNonce: string;
	readonly vendorAssetUrls: SandboxVendorAssetUrls | null;
	readonly storyAssets: readonly StorySandboxHostAsset[];
	readonly inlineScripts: readonly StorySandboxHostInlineScript[];
	readonly allowedDomainGroups: SandboxAllowedDomainGroupsView;
	readonly grantedCapabilities: readonly SandboxBridgeCapability[];
	readonly allowDynamicEval?: boolean;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly storageQuotaBytes: number;
	readonly storageSnapshot: {
		readonly local: Readonly<Record<string, string>>;
		readonly session: Readonly<Record<string, string>>;
	};
	readonly mvuState: unknown;
	readonly nativeProjection: unknown;
	readonly floorsWindow: readonly SandboxChatMessageView[];
	readonly headNodeId: string | null;
	readonly headRevision: number;
	readonly loreEntries: readonly SandboxLoreEntryView[];
	readonly events: Readonly<Record<string, string>>;
}

export interface SandboxPromptInjectionView {
	readonly id: string;
	readonly content: string;
	readonly position: SandboxPromptInjectionPosition;
	readonly depth: number;
	readonly role: SandboxPromptInjectionRole;
	readonly order: number;
	readonly ephemeral: boolean;
	readonly shouldScan: boolean;
	readonly updatedAt: string;
}

export interface SandboxPromptInjectionInputView {
	readonly id: string;
	readonly content: string;
	readonly position?: SandboxPromptInjectionPosition;
	readonly depth?: number;
	readonly role?: SandboxPromptInjectionRole;
	readonly order?: number;
	readonly ephemeral?: boolean;
	readonly shouldScan?: boolean;
}

export interface SandboxPromptInjectRequest {
	readonly renderer: string;
	readonly prompts: readonly SandboxPromptInjectionInputView[];
	readonly once?: boolean;
}

export interface SandboxPromptUninjectRequest {
	readonly renderer: string;
	readonly ids?: readonly string[];
}

export interface SandboxPromptInjectionsView {
	readonly storyId: string;
	readonly injections: readonly SandboxPromptInjectionView[];
}

export interface SandboxBackgroundGenerateMessage {
	readonly role: "system" | "user" | "assistant";
	readonly content: string;
}

export interface SandboxBackgroundGenerateRequest {
	readonly renderer: string;
	readonly mode?: "generate" | "raw" | "quiet";
	readonly prompt?: string;
	readonly systemPrompt?: string;
	readonly orderedPrompts?: readonly SandboxBackgroundGenerateMessage[];
	readonly maxTokens?: number;
}

export interface SandboxBackgroundGenerateResult {
	readonly storyId: string;
	readonly text: string;
	readonly model: string;
	readonly budgetRemaining: number;
}
