// server 路由：沙箱视图、楼层渲染、三分组域名白名单、高权限授权、故事级宿主与子路由装配。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type DeclarativePlugin,
	type HostExtensions,
	type JsonValue,
	SANDBOX_STORAGE_STORY_QUOTA_BYTES,
	type SandboxBridgeCapability,
	type SandboxDomainGroup,
	type SandboxRejection,
	type StoryAssembledScope,
	type StoryStore,
	allowStorySandboxDomain,
	assertSandboxDomain,
	buildReadOnlyNativeProjection,
	classifySandboxDomainHint,
	emptyHostExtensions,
	installStoryFloorRenderer,
	isHighPrivilegeSandboxCapability,
	isJsonObject,
	isSandboxRejectionKind,
	listSandboxRejections,
	mergeSandboxDomainHint,
	parseDeclarativePlugin,
	readLedger,
	readStoryFloorRenderers,
	readStoryPluginScopeState,
	readStorySandboxDetectedDomainHints,
	readStorySandboxDomains,
	readStorySandboxDynamicEval,
	readStorySandboxGrantedCapabilities,
	recordSandboxRejection,
	resolveSandboxBridgeCapabilities,
	setStoryFloorRendererEnabled,
	setStorySandboxCapabilityGranted,
	setStorySandboxDynamicEval,
	storySandboxRendererSummaries,
} from "@dramaticer/core";
import type {
	SandboxDomainSuggestionView,
	SandboxRejectionView,
	SandboxRejectionsView,
	SandboxTrustPublicAssetsRequest,
	SandboxTrustPublicAssetsResult,
	StoryRenderRequest,
	StoryRenderView,
	StorySandboxHostAsset,
	StorySandboxHostBootstrapView,
	StorySandboxHostInlineScript,
	StorySandboxView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import { renderStoryFloors } from "./renderers.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	requireMethod,
	requireStory,
	requireStoryNode,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import {
	buildSandboxLoreView,
	handleSandboxLoreRoute,
	handleSandboxPromptsRoute,
} from "./routes-sandbox-bridge.js";
import {
	buildSandboxFloorsView,
	handleSandboxFloorsRoute,
} from "./routes-sandbox-floors.js";
import { handleSandboxGenerateRoute } from "./routes-sandbox-generate.js";
import { boundedText, resolveStoryScope } from "./routes-sandbox-policy.js";
import {
	handleSandboxStateRoute,
	handleSandboxStorageRoute,
	readStorageSnapshotView,
} from "./routes-sandbox-storage.js";
import type { ApiRouteOptions } from "./routes.js";
import { ensureSandboxAsset } from "./sandbox-assets.js";
import { updateStoryPluginScopeWithSafeMode } from "./story-plugin-scope.js";

export const MAX_RENDER_NODES = 200;

function isCardSandboxEnabled(
	store: StoryStore,
	storyId: string,
	scope?: StoryAssembledScope,
): boolean {
	if (scope !== undefined) {
		return scope.isPluginEnabled("compat.st-card-sandbox");
	}
	const state = readStoryPluginScopeState(store, storyId);
	return (
		state.resolved.ok &&
		state.resolved.enabledIds.includes("compat.st-card-sandbox")
	);
}

export function sandboxView(
	store: StoryStore,
	storyId: string,
	extensions: HostExtensions<StoryStore> = emptyHostExtensions(),
	scope?: StoryAssembledScope,
): StorySandboxView {
	const domains = readStorySandboxDomains(store, storyId);
	const grantedCapabilities = readStorySandboxGrantedCapabilities(
		store,
		storyId,
	);
	const allowDynamicEval = readStorySandboxDynamicEval(store, storyId);
	const cardSandboxEnabled = isCardSandboxEnabled(store, storyId, scope);
	const installedRenderers = readStoryFloorRenderers(store, storyId);
	const providerEntries = extensions.floorRenderers.providers.map(
		(provider) => ({
			providerId: provider.id,
			summaries: provider.listSummaries(store, storyId),
		}),
	);
	const hostSummaries = providerEntries.flatMap((entry) => {
		if (entry.providerId === "st-card-ui" && !cardSandboxEnabled) {
			return [];
		}
		return entry.summaries;
	});
	const hasCardFrontend =
		installedRenderers.length > 0 ||
		providerEntries.some((entry) => entry.summaries.length > 0) ||
		domains.detected.length > 0;
	const regexRuleCount =
		extensions.textTransformTester?.countStoryRules?.(store, storyId) ?? 0;
	const rendererTexts = installedRenderers.flatMap((r) => [
		r.definition.payload.template,
		r.definition.payload.script ?? "",
		r.definition.payload.style ?? "",
	]);
	const storedHints = readStorySandboxDetectedDomainHints(store, storyId);
	const detectedDomainSuggestions: SandboxDomainSuggestionView[] =
		domains.detected.map((domain) => ({
			domain,
			suggestedGroup: mergeSandboxDomainHint(
				storedHints[domain],
				classifySandboxDomainHint(domain, rendererTexts),
			),
		}));
	return {
		storyId,
		allowedDomains: domains.allowed,
		allowedDomainGroups: domains.allowedGroups,
		detectedDomains: domains.detected,
		detectedDomainSuggestions,
		grantedCapabilities,
		allowDynamicEval,
		sandboxEnabled: cardSandboxEnabled,
		hasCardFrontend,
		regexRuleCount,
		renderers: [
			...storySandboxRendererSummaries(store, storyId),
			...hostSummaries,
		],
	};
}

export async function handleStoryRender(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["nodeIds"]);
	const nodeIds = body.nodeIds;
	if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
		throw fieldError("nodeIds", "nodeIds 必须是非空数组");
	}
	if (nodeIds.length > MAX_RENDER_NODES) {
		throw fieldError("nodeIds", `一次最多渲染 ${MAX_RENDER_NODES} 个楼层`);
	}
	for (const [index, nodeId] of nodeIds.entries()) {
		if (typeof nodeId !== "string" || nodeId.length === 0) {
			throw fieldError(`nodeIds[${index}]`, "楼层 id 必须是非空字符串");
		}
	}
	const request: StoryRenderRequest = { nodeIds: nodeIds as string[] };
	const scope = await resolveStoryScope(options, storyId);
	const view: StoryRenderView = await renderStoryFloors(
		options.store,
		storyId,
		request.nodeIds,
		{
			extensions: options.extensions,
			...(scope === undefined ? {} : { scope }),
			...(options.sandboxAssets === undefined
				? {}
				: { sandboxAssets: options.sandboxAssets }),
		},
	);
	sendJson(res, 200, view);
}

export async function handleStorySandboxRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<void> {
	requireStory(options.store, storyId);
	const rest = parts.slice(3);
	if (rest.length === 0) {
		requireMethod(method, ["GET"]);
		const view: StorySandboxView = sandboxView(
			options.store,
			storyId,
			options.extensions,
		);
		sendJson(res, 200, view);
		return;
	}
	if (rest[0] === "domains" && rest.length === 1) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["domain", "allowed", "group"]);
		const allow = body.allowed;
		if (typeof allow !== "boolean") {
			throw fieldError("allowed", "allowed 必须是布尔值");
		}
		let group: SandboxDomainGroup | undefined;
		if (body.group !== undefined) {
			if (
				body.group !== "media" &&
				body.group !== "cdn" &&
				body.group !== "api"
			) {
				throw fieldError("group", "group 只能是 media、cdn 或 api");
			}
			group = body.group;
		}
		try {
			allowStorySandboxDomain(
				options.store,
				storyId,
				body.domain,
				allow,
				group,
			);
		} catch (error) {
			throw toBadRequest(error, "domain");
		}
		sendJson(res, 200, sandboxView(options.store, storyId, options.extensions));
		return;
	}
	if (rest[0] === "trust-public-assets" && rest.length === 1) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["enableSandbox", "domains"]);
		const enableSandbox =
			body.enableSandbox === undefined ? true : body.enableSandbox;
		if (typeof enableSandbox !== "boolean") {
			throw fieldError("enableSandbox", "enableSandbox 必须是布尔值");
		}
		let requestedDomains: readonly string[] | undefined;
		if (body.domains !== undefined) {
			if (!Array.isArray(body.domains)) {
				throw fieldError("domains", "domains 必须是域名数组");
			}
			try {
				requestedDomains = body.domains.map((item, idx) =>
					assertSandboxDomain(item, `domains[${idx}]`),
				);
			} catch (error) {
				throw toBadRequest(error, "domains");
			}
		}
		const request: SandboxTrustPublicAssetsRequest = {
			enableSandbox,
			...(requestedDomains === undefined ? {} : { domains: requestedDomains }),
		};
		const rendererTexts = readStoryFloorRenderers(
			options.store,
			storyId,
		).flatMap((r) => [
			r.definition.payload.template,
			r.definition.payload.script ?? "",
			r.definition.payload.style ?? "",
		]);
		const storedHints = readStorySandboxDetectedDomainHints(
			options.store,
			storyId,
		);
		const candidates =
			request.domains ??
			readStorySandboxDomains(options.store, storyId).detected;
		const allowedMedia: string[] = [];
		const allowedCdn: string[] = [];
		const skippedApiDomains: string[] = [];
		for (const rawDomain of candidates) {
			let domain: string;
			try {
				domain = assertSandboxDomain(rawDomain, "domain");
			} catch (error) {
				throw toBadRequest(error, "domains");
			}
			const group = mergeSandboxDomainHint(
				storedHints[domain],
				classifySandboxDomainHint(domain, rendererTexts),
			);
			if (group === "api") {
				// 严守 I18：绝不自动放行 connect-src / api 联网接口。
				if (!skippedApiDomains.includes(domain)) skippedApiDomains.push(domain);
				continue;
			}
			allowStorySandboxDomain(options.store, storyId, domain, true, group);
			if (group === "cdn") {
				if (!allowedCdn.includes(domain)) allowedCdn.push(domain);
			} else if (!allowedMedia.includes(domain)) {
				allowedMedia.push(domain);
			}
		}
		let sandboxEnabled = isCardSandboxEnabled(options.store, storyId);
		if (request.enableSandbox !== false) {
			const updated = updateStoryPluginScopeWithSafeMode(
				options.store,
				storyId,
				{ switches: { "compat.st-card-sandbox": true } },
				options.log,
			);
			if (!updated.ok) {
				throw new HttpError(409, "conflict", "无法启用原卡前端插件");
			}
			sandboxEnabled = updated.state.resolved.enabledIds.includes(
				"compat.st-card-sandbox",
			);
			await options.scopeManager?.disposeStory(storyId);
			await options.runtime?.disposeStory(storyId);
		}
		const result: SandboxTrustPublicAssetsResult = {
			sandbox: sandboxView(options.store, storyId, options.extensions),
			sandboxEnabled,
			allowedMedia,
			allowedCdn,
			skippedApiDomains,
		};
		sendJson(res, 200, result);
		return;
	}
	if (rest[0] === "capabilities" && rest.length === 1) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["capability", "granted"]);
		const capability = body.capability;
		const granted = body.granted;
		if (
			typeof capability !== "string" ||
			!isHighPrivilegeSandboxCapability(capability)
		) {
			throw fieldError(
				"capability",
				"只有高权限沙箱能力（sendMessage/writeState/mutateFloors/writeLore/backgroundGenerate）需要显式授权",
			);
		}
		if (typeof granted !== "boolean") {
			throw fieldError("granted", "granted 必须是布尔值");
		}
		setStorySandboxCapabilityGranted(
			options.store,
			storyId,
			capability as SandboxBridgeCapability,
			granted,
		);
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		sendJson(res, 200, sandboxView(options.store, storyId, options.extensions));
		return;
	}
	if (rest[0] === "dynamic-eval" && rest.length === 1) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["allowDynamicEval"]);
		if (typeof body.allowDynamicEval !== "boolean") {
			throw fieldError("allowDynamicEval", "allowDynamicEval 必须是布尔值");
		}
		setStorySandboxDynamicEval(options.store, storyId, body.allowDynamicEval);
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		sendJson(res, 200, sandboxView(options.store, storyId, options.extensions));
		return;
	}
	if (rest[0] === "renderers" && rest.length === 2) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["enabled"]);
		if (typeof body.enabled !== "boolean") {
			throw fieldError("enabled", "enabled 必须是布尔值");
		}
		const id = rest[1] as string;
		try {
			if (options.extensions.floorRenderers.ownsRendererId(id)) {
				options.extensions.floorRenderers.setEnabled(
					options.store,
					storyId,
					id,
					body.enabled,
				);
			} else {
				setStoryFloorRendererEnabled(options.store, storyId, id, body.enabled);
			}
		} catch (error) {
			throw toBadRequest(error, "enabled");
		}
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		sendJson(res, 200, sandboxView(options.store, storyId, options.extensions));
		return;
	}
	if (rest[0] === "renderers" && rest.length === 1) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["plugin"]);
		let parsed: DeclarativePlugin;
		try {
			parsed = parseDeclarativePlugin(body.plugin, "plugin");
			if (parsed.kind !== "floor-renderer") {
				throw new Error("只接受楼层渲染器插件");
			}
			installStoryFloorRenderer(options.store, storyId, parsed, "player");
		} catch (error) {
			throw toBadRequest(error, "plugin");
		}
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		sendJson(res, 200, sandboxView(options.store, storyId, options.extensions));
		return;
	}
	if (rest[0] === "rejections" && rest.length === 1) {
		if (method === "GET") {
			const limit = queryInteger(url, "limit", 1, 200) ?? 50;
			const view: SandboxRejectionsView = {
				storyId,
				rejections: listSandboxRejections(options.store, storyId, limit).map(
					toRejectionView,
				),
			};
			sendJson(res, 200, view);
			return;
		}
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["nodeId", "renderer", "kind", "target", "reason"]);
		if (!isSandboxRejectionKind(body.kind)) {
			throw fieldError("kind", "kind 只能是 bridge 或 network");
		}
		const nodeId =
			body.nodeId === undefined || body.nodeId === null
				? null
				: requireStoryNode(
						options.store,
						storyId,
						requireText(body.nodeId, "nodeId"),
					).id;
		const rejection = recordSandboxRejection(options.store, {
			storyId,
			nodeId,
			renderer: boundedText(body.renderer, "renderer", 200),
			kind: body.kind,
			target: boundedText(body.target, "target", 500),
			reason: boundedText(body.reason, "reason", 500),
		});
		sendJson(res, 201, toRejectionView(rejection));
		return;
	}
	if (rest[0] === "state" && rest.length === 1) {
		await handleSandboxStateRoute(req, res, url, method, options, storyId);
		return;
	}
	if (rest[0] === "host" && rest.length === 1) {
		requireMethod(method, ["GET"]);
		const scope = await resolveStoryScope(options, storyId);
		const view = await buildStorySandboxHostView(options, storyId, scope);
		sendJson(res, 200, view);
		return;
	}
	if (rest[0] === "storage" && rest.length === 1) {
		await handleSandboxStorageRoute(req, res, url, method, options, storyId);
		return;
	}
	if (rest[0] === "floors" && rest.length === 1) {
		await handleSandboxFloorsRoute(req, res, url, method, options, storyId);
		return;
	}
	if (rest[0] === "lore" && rest.length === 1) {
		await handleSandboxLoreRoute(req, res, method, options, storyId);
		return;
	}
	if (rest[0] === "prompts" && rest.length === 1) {
		await handleSandboxPromptsRoute(req, res, method, options, storyId);
		return;
	}
	if (rest[0] === "generate" && rest.length === 1) {
		await handleSandboxGenerateRoute(req, res, method, options, storyId);
		return;
	}
	throw new HttpError(404, "not_found", "没有这个接口");
}

async function buildStorySandboxHostView(
	options: ApiRouteOptions,
	storyId: string,
	scope?: StoryAssembledScope,
): Promise<StorySandboxHostBootstrapView> {
	const enabled = isCardSandboxEnabled(options.store, storyId, scope);
	const domains = readStorySandboxDomains(options.store, storyId);
	const grantedCapabilities = readStorySandboxGrantedCapabilities(
		options.store,
		storyId,
	);
	const storageSnapshot = readStorageSnapshotView(options.store, storyId);
	const floorsView = buildSandboxFloorsView(options.store, storyId, {
		limit: 100,
		includeSwipes: false,
	});
	const loreView = buildSandboxLoreView(options.store, storyId);
	const headNode = options.store.getHead(storyId);
	const ledgerState =
		headNode === null ? undefined : readLedger(options.store, headNode.id);
	const nativeProjection = buildReadOnlyNativeProjection(
		options.store,
		storyId,
		headNode?.id ?? null,
	);
	const mvuState =
		isJsonObject(ledgerState) && isJsonObject(ledgerState.mvu)
			? ledgerState.mvu
			: {};
	const bootNonce = options.sandboxAssets?.bootNonce ?? "";
	const vendorAssetUrls = options.sandboxAssets?.vendorUrls ?? null;

	let hostPayload = null;
	if (enabled) {
		for (const provider of options.extensions.floorRenderers.providers) {
			if (typeof provider.createHostPayload !== "function") continue;
			const candidate = provider.createHostPayload(options.store, storyId, {
				storyId,
				headNodeId: headNode?.id ?? null,
				state: { mvu: mvuState },
				nativeProjection,
				floorsWindow: floorsView.messages as unknown as readonly JsonValue[],
				loreEntries: loreView.entries as unknown as readonly JsonValue[],
			});
			if (candidate !== null) {
				hostPayload = candidate;
				break;
			}
		}
	}

	const storyAssets: StorySandboxHostAsset[] = [];
	const inlineScripts: StorySandboxHostInlineScript[] = [];
	if (hostPayload !== null) {
		if (hostPayload.bootstrapScript.trim().length > 0) {
			if (options.sandboxAssets !== undefined) {
				const stored = await ensureSandboxAsset(
					options.sandboxAssets.dir,
					options.sandboxAssets.bootNonce,
					hostPayload.bootstrapScript,
					"js",
				);
				storyAssets.push({
					id: "st-shim-bootstrap",
					name: "沙箱宿主桥接垫片",
					kind: "js",
					url: stored.urlPath,
				});
			} else {
				inlineScripts.push({
					id: "st-shim-bootstrap",
					name: "沙箱宿主桥接垫片",
					content: hostPayload.bootstrapScript,
					isModule: false,
				});
			}
		}
		for (const script of hostPayload.scripts) {
			if (options.sandboxAssets !== undefined) {
				const ext = script.isModule ? "mjs" : "js";
				const stored = await ensureSandboxAsset(
					options.sandboxAssets.dir,
					options.sandboxAssets.bootNonce,
					script.content,
					ext,
				);
				storyAssets.push({
					id: script.id,
					name: script.name,
					kind: ext,
					url: stored.urlPath,
				});
			} else {
				inlineScripts.push({
					id: script.id,
					name: script.name,
					content: script.content,
					isModule: script.isModule,
				});
			}
		}
	}

	const permissions = hostPayload
		? resolveSandboxBridgeCapabilities(
				hostPayload.permissions,
				grantedCapabilities,
			)
		: [];

	return {
		storyId,
		enabled: enabled && hostPayload !== null,
		renderer: hostPayload?.renderer ?? null,
		characterName: hostPayload?.characterName ?? "",
		bootNonce,
		vendorAssetUrls,
		storyAssets,
		inlineScripts,
		allowedDomainGroups: domains.allowedGroups,
		grantedCapabilities,
		allowDynamicEval: readStorySandboxDynamicEval(options.store, storyId),
		permissions,
		storageQuotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
		storageSnapshot: {
			local: storageSnapshot.local,
			session: storageSnapshot.session,
		},
		mvuState,
		nativeProjection,
		floorsWindow: floorsView.messages,
		headNodeId: floorsView.headNodeId,
		headRevision: floorsView.headRevision,
		loreEntries: loreView.entries,
		events: hostPayload?.events ?? {},
	};
}

function toRejectionView(rejection: SandboxRejection): SandboxRejectionView {
	return {
		id: rejection.id,
		nodeId: rejection.nodeId,
		renderer: rejection.renderer,
		kind: rejection.kind,
		target: rejection.target,
		reason: rejection.reason,
		createdAt: rejection.createdAt,
	};
}
