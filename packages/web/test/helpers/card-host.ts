import type {
	SandboxBridgeCapability,
	StorySandboxHostBootstrapView,
} from "@dramaticer/protocol";
export function hostBootstrapFor(
	storyId: string,
	profile: "native" | "full",
): StorySandboxHostBootstrapView {
	const full = profile === "full";
	const granted: readonly SandboxBridgeCapability[] = [];
	return {
		storyId,
		enabled: full,
		renderer: full ? "card-renderer" : null,
		characterName: "切档验收角色",
		bootNonce: `nonce-${storyId}`,
		vendorAssetUrls: null,
		storyAssets: [],
		inlineScripts: [],
		allowedDomainGroups: { media: [], cdn: [], api: [] },
		grantedCapabilities: [...granted],
		allowDynamicEval: false,
		permissions: [],
		storageQuotaBytes: 65536,
		storageSnapshot: { local: {}, session: {} },
		mvuState: {},
		nativeProjection: {},
		floorsWindow: [],
		headNodeId: "n-1",
		headRevision: 1,
		loreEntries: [],
		events: {},
	};
}
