// server 路由：楼层渲染、三分组沙箱域名白名单、高权限授权、故事级宿主、sandbox_storage、头楼 CAS 与故事设定副本。
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type DeclarativePlugin,
	type HostExtensions,
	type JsonValue,
	type LlmMessage,
	SANDBOX_STORAGE_STORY_QUOTA_BYTES,
	type SandboxBridgeCapability,
	type SandboxDomainGroup,
	type SandboxPromptInjectionInput,
	type SandboxRejection,
	type StoryAssembledScope,
	type StoryStore,
	allowStorySandboxDomain,
	appendBackgroundBudgetEvents,
	assertJsonValue,
	assertSandboxBridgeCapabilityAllowed,
	assertSandboxDomain,
	buildReadOnlyNativeProjection,
	classifySandboxDomainHint,
	commitGuardedLedgerWrites,
	emptyHostExtensions,
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	installStoryFloorRenderer,
	isHighPrivilegeSandboxCapability,
	isJsonObject,
	isSandboxRejectionKind,
	isSandboxStorageScope,
	listSandboxRejections,
	mergeSandboxDomainHint,
	parseDeclarativePlugin,
	readBackgroundBudgetSnapshot,
	readLedger,
	readLoreCopy,
	readLoreRevision,
	readStoryFloorRenderers,
	readStoryHiddenFloorIds,
	readStoryPluginScopeState,
	readStorySandboxDetectedDomainHints,
	readStorySandboxDomains,
	readStorySandboxDynamicEval,
	readStorySandboxGrantedCapabilities,
	readStorySandboxPromptInjections,
	recordSandboxRejection,
	removeStorySandboxPromptInjections,
	resolveLlmUsageTokens,
	resolveSandboxBridgeCapabilities,
	setStoryFloorHidden,
	setStoryFloorRendererEnabled,
	setStorySandboxCapabilityGranted,
	setStorySandboxDynamicEval,
	storySandboxRendererSummaries,
	updateStoryPluginScope,
	upsertStorySandboxPromptInjections,
} from "@dramaticer/core";
import type {
	SandboxBackgroundGenerateMessage,
	SandboxBackgroundGenerateRequest,
	SandboxBackgroundGenerateResult,
	SandboxChatMessageView,
	SandboxDomainSuggestionView,
	SandboxFloorOperation,
	SandboxFloorsMutateResult,
	SandboxFloorsView,
	SandboxLoreEntryView,
	SandboxLoreMutateResult,
	SandboxLoreMutationItem,
	SandboxLoreView,
	SandboxPromptInjectRequest,
	SandboxPromptInjectionsView,
	SandboxPromptUninjectRequest,
	SandboxRejectionView,
	SandboxRejectionsView,
	SandboxStateQueryView,
	SandboxStateWriteResult,
	SandboxStorageMutationResult,
	SandboxStorageSnapshotView,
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
import {
	renderStoryFloors,
	storyRendererDeclaredPolicy,
	storyRendererWritePolicy,
} from "./renderers.js";
import {
	assertKnownKeys,
	fieldError,
	pathFromQuery,
	queryInteger,
	readObjectBody,
	requireMethod,
	requireObject,
	requireStory,
	requireStoryNode,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { ensureSandboxAsset } from "./sandbox-assets.js";

export const MAX_RENDER_NODES = 200;
const MAX_SANDBOX_GENERATE_TOKENS = 2_048;
const DEFAULT_SANDBOX_GENERATE_TOKENS = 512;
const MAX_SANDBOX_GENERATE_INPUT_CHARS = 16_000;
const MAX_SANDBOX_GENERATE_HISTORY_FLOORS = 10;
const inFlightSandboxGenerates = new Map<string, number>();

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
		const view: StorySandboxView = sandboxView(
			options.store,
			storyId,
			options.extensions,
		);
		sendJson(res, 200, view);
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
			const updated = updateStoryPluginScope(options.store, storyId, {
				switches: { "compat.st-card-sandbox": true },
			});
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
		const view: StorySandboxView = sandboxView(
			options.store,
			storyId,
			options.extensions,
		);
		sendJson(res, 200, view);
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
		const view: StorySandboxView = sandboxView(
			options.store,
			storyId,
			options.extensions,
		);
		sendJson(res, 200, view);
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
		const view: StorySandboxView = sandboxView(
			options.store,
			storyId,
			options.extensions,
		);
		sendJson(res, 200, view);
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
		const view: StorySandboxView = sandboxView(
			options.store,
			storyId,
			options.extensions,
		);
		sendJson(res, 200, view);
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
		const view: SandboxRejectionView = toRejectionView(rejection);
		sendJson(res, 201, view);
		return;
	}
	if (rest[0] === "state" && rest.length === 1) {
		if (method === "GET") {
			const nodeId = requireText(url.searchParams.get("nodeId"), "nodeId");
			const node = requireStoryNode(options.store, storyId, nodeId);
			const path = pathFromQuery(url);
			const value = readLedger(options.store, node.id, path);
			const view: SandboxStateQueryView = {
				nodeId: node.id,
				path,
				value: value === undefined ? null : (value as JsonValue),
			};
			sendJson(res, 200, view);
			return;
		}
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["renderer", "nodeId", "write"]);
		const renderer = boundedText(body.renderer, "renderer", 200);
		const node = requireStoryNode(
			options.store,
			storyId,
			requireText(body.nodeId, "nodeId"),
		);
		const write = requireObject(body.write, "write");
		assertKnownKeys(write, ["path", "op", "value"], "write");
		const scope = await resolveStoryScope(options, storyId);
		const declaredPolicy = storyRendererDeclaredPolicy(
			options.store,
			storyId,
			renderer,
			options.extensions,
		);
		const policy = storyRendererWritePolicy(
			options.store,
			storyId,
			renderer,
			options.extensions,
			scope,
		);
		if (policy === null || declaredPolicy === null) {
			throw new HttpError(
				403,
				"forbidden",
				`未知或已关闭的楼层渲染器：${renderer}`,
			);
		}
		const granted = readStorySandboxGrantedCapabilities(options.store, storyId);
		const capCheck = assertSandboxBridgeCapabilityAllowed(
			"writeState",
			declaredPolicy.permissions,
			granted,
		);
		if (!capCheck.allowed) {
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: node.id,
				renderer,
				kind: "bridge",
				target: "writeState",
				reason: capCheck.reason,
			});
			throw new HttpError(403, "forbidden", capCheck.reason);
		}
		let path: string[];
		let op: "set" | "delete";
		try {
			path = writePath(write.path);
			if (write.op !== "set" && write.op !== "delete") {
				throw new Error("write.op 只能是 set 或 delete");
			}
			op = write.op;
			if (op === "delete" && write.value !== undefined) {
				throw new Error("write.op 为 delete 时不能携带 value");
			}
			if (op === "set") assertJsonValue(write.value, "write.value");
		} catch (error) {
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: node.id,
				renderer,
				kind: "bridge",
				target: "writeState",
				reason: error instanceof Error ? error.message : String(error),
			});
			throw toBadRequest(error, "write");
		}
		// 统一走受守结算网关：不再伪造 source: "player"，强制服从祖先玩家锁与写域前缀隔离（§2.2、I16）。
		const outcome = commitGuardedLedgerWrites(options.store, {
			storyId,
			nodeId: node.id,
			priority: "rule_extension",
			source: "settler",
			allowedPrefixes: policy.allowedStatePrefixes,
			writer: `楼层渲染插件 ${renderer}`,
			proposals: [
				op === "set"
					? {
							path,
							op,
							value: write.value,
							reason: `楼层渲染插件 ${renderer} 写入`,
						}
					: {
							path,
							op,
							reason: `楼层渲染插件 ${renderer} 写入`,
						},
			],
		});
		const rejection = outcome.rejected[0];
		if (rejection !== undefined) {
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: node.id,
				renderer,
				kind: "bridge",
				target: "writeState",
				reason: rejection.reason,
			});
			if (rejection.code === "scope_violation") {
				throw new HttpError(403, "forbidden", rejection.reason, {
					code: rejection.code,
					path: rejection.path,
				});
			}
			if (
				rejection.code === "player_lock" ||
				rejection.code === "priority_conflict"
			) {
				throw new HttpError(409, "conflict", rejection.reason, {
					code: rejection.code,
					path: rejection.path,
				});
			}
			throw toBadRequest(new Error(rejection.reason), "write");
		}
		const result: SandboxStateWriteResult = {
			storyId,
			nodeId: node.id,
			written: outcome.accepted.length,
		};
		sendJson(res, 200, result);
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
		if (method === "GET") {
			const view: SandboxStorageSnapshotView = readStorageSnapshotView(
				options.store,
				storyId,
			);
			sendJson(res, 200, view);
			return;
		}
		if (method === "DELETE") {
			if (url.searchParams.get("confirm") !== "true") {
				throw fieldError(
					"confirm",
					"清空故事沙箱存储需要显式传入 confirm=true",
				);
			}
			options.store.purgeStorySandboxStorage(storyId);
			const result: SandboxStorageMutationResult = {
				ok: true,
				usedBytes: options.store.getSandboxStorageUsageBytes(storyId),
				quotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
			};
			sendJson(res, 200, result);
			return;
		}
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"renderer",
			"op",
			"scope",
			"key",
			"value",
			"confirm",
		]);
		const op = body.op;
		if (op !== "set" && op !== "remove" && op !== "clear" && op !== "purge") {
			throw fieldError("op", "op 只能是 set、remove、clear 或 purge");
		}
		if (op === "purge") {
			if (body.confirm !== true) {
				throw fieldError("confirm", "重置沙箱存储需要显式确认 confirm: true");
			}
			options.store.purgeStorySandboxStorage(storyId);
		} else if (op === "clear") {
			if (body.scope !== undefined && !isSandboxStorageScope(body.scope)) {
				throw fieldError("scope", "scope 只能是 local 或 session");
			}
			options.store.clearSandboxStorage(storyId, body.scope);
		} else {
			if (!isSandboxStorageScope(body.scope)) {
				throw fieldError("scope", "scope 只能是 local 或 session");
			}
			const key = typeof body.key === "string" ? body.key : "";
			if (key.length === 0) {
				throw fieldError("key", "key 必须是非空字符串");
			}
			if (op === "set") {
				const value = typeof body.value === "string" ? body.value : "";
				try {
					options.store.setSandboxStorageItem(storyId, body.scope, key, value);
				} catch (error) {
					throw toBadRequest(error, "value");
				}
			} else {
				options.store.removeSandboxStorageItem(storyId, body.scope, key);
			}
		}
		const result: SandboxStorageMutationResult = {
			ok: true,
			usedBytes: options.store.getSandboxStorageUsageBytes(storyId),
			quotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
		};
		sendJson(res, 200, result);
		return;
	}
	if (rest[0] === "floors" && rest.length === 1) {
		if (method === "GET") {
			const startParam = url.searchParams.get("start");
			const endParam = url.searchParams.get("end");
			const limit = queryInteger(url, "limit", 1, 200) ?? 100;
			const includeSwipes = url.searchParams.get("includeSwipes") === "true";
			const start =
				startParam !== null && /^-?\d+$/.test(startParam)
					? Number(startParam)
					: undefined;
			const end =
				endParam !== null && /^-?\d+$/.test(endParam)
					? Number(endParam)
					: undefined;
			const view: SandboxFloorsView = buildSandboxFloorsView(
				options.store,
				storyId,
				{ start, end, limit, includeSwipes },
			);
			sendJson(res, 200, view);
			return;
		}
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"renderer",
			"expectedHeadId",
			"expectedRevision",
			"operations",
		]);
		const renderer = boundedText(body.renderer, "renderer", 200);
		const declaredPolicy = storyRendererDeclaredPolicy(
			options.store,
			storyId,
			renderer,
			options.extensions,
		);
		if (declaredPolicy === null) {
			throw new HttpError(
				403,
				"forbidden",
				`未知或已关闭的楼层渲染器：${renderer}`,
			);
		}
		const granted = readStorySandboxGrantedCapabilities(options.store, storyId);
		const capCheck = assertSandboxBridgeCapabilityAllowed(
			"mutateFloors",
			declaredPolicy.permissions,
			granted,
		);
		if (!capCheck.allowed) {
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: options.store.getHead(storyId)?.id ?? null,
				renderer,
				kind: "bridge",
				target: "mutateFloors",
				reason: capCheck.reason,
			});
			throw new HttpError(403, "forbidden", capCheck.reason);
		}
		if (!Array.isArray(body.operations) || body.operations.length === 0) {
			throw fieldError("operations", "operations 必须是非空数组");
		}
		const operations = parseFloorOperations(body.operations);
		const hasCas =
			body.expectedHeadId !== undefined || body.expectedRevision !== undefined;
		const headBefore = options.store.getHead(storyId);
		const headStateBefore = options.store.getHeadState(storyId);
		const initialCas = hasCas
			? {
					...(body.expectedHeadId !== undefined
						? { expectedHeadId: body.expectedHeadId as string | null }
						: {}),
					...(typeof body.expectedRevision === "number"
						? { expectedRevision: body.expectedRevision }
						: {}),
				}
			: {
					expectedHeadId: headBefore?.id ?? null,
					expectedRevision: headStateBefore.headRevision,
				};

		const createdNodeIds: string[] = [];
		const hiddenUpdates: {
			readonly nodeId: string;
			readonly hidden: boolean;
		}[] = [];

		// 先对非头楼层正文修改执行只读保护检查，拒绝时在事务外记录沙箱拒绝并返 403。
		const pathSnapshot = options.store.getPathToHead(storyId);
		for (const op of operations) {
			if (op.op === "set") {
				const target = pathSnapshot[op.message_id];
				if (target === undefined) {
					throw fieldError("operations", `楼层下标 ${op.message_id} 不存在`);
				}
				const touchesContent =
					op.message !== undefined || op.swipe_id !== undefined;
				if (
					touchesContent &&
					(headBefore === null || target.id !== headBefore.id)
				) {
					const reason = "非头楼层原文只读，禁止通过沙箱修改历史楼层正文";
					recordSandboxRejection(options.store, {
						storyId,
						nodeId: target.id,
						renderer,
						kind: "bridge",
						target: "mutateFloors",
						reason,
					});
					throw new HttpError(403, "forbidden", reason);
				}
			}
		}

		options.store.uow.run((ports) => {
			let cas = initialCas;
			let activeHead = ports.nodes.getHead(storyId);
			const storyNodes = ports.nodes.listStoryNodes(storyId);
			for (const op of operations) {
				if (op.op === "set") {
					const path = ports.nodes.getPathToHead(storyId);
					const target = path[op.message_id];
					if (target === undefined) {
						throw fieldError("operations", `楼层下标 ${op.message_id} 不存在`);
					}
					let activeNode = target;
					if (op.swipe_id !== undefined) {
						if (activeHead === null || activeNode.id !== activeHead.id) {
							throw new HttpError(
								403,
								"forbidden",
								"非头楼层原文只读，禁止通过沙箱切换历史楼层分支",
							);
						}
						const siblings = storyNodes.filter(
							(candidate) => candidate.parentId === activeNode.parentId,
						);
						const chosen = siblings[op.swipe_id];
						if (chosen === undefined) {
							throw fieldError(
								"operations",
								`楼层 ${op.message_id} 没有 swipe_id ${op.swipe_id}`,
							);
						}
						activeHead = ports.nodes.setHead(storyId, chosen.id, cas);
						activeNode = activeHead;
						cas = {
							expectedHeadId: activeHead.id,
							expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
						};
					}
					if (op.message !== undefined && op.message !== activeNode.raw) {
						if (activeHead === null || activeNode.id !== activeHead.id) {
							throw new HttpError(
								403,
								"forbidden",
								"非头楼层原文只读，禁止通过沙箱修改历史楼层正文",
							);
						}
						if (op.message.length === 0) {
							throw fieldError("operations", "楼层正文不能为空");
						}
						const created = ports.nodes.swipeNode(
							activeNode.id,
							op.message,
							cas,
						);
						createdNodeIds.push(created.id);
						activeHead = created;
						activeNode = created;
						cas = {
							expectedHeadId: created.id,
							expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
						};
					}
					if (op.is_hidden !== undefined) {
						hiddenUpdates.push({ nodeId: activeNode.id, hidden: op.is_hidden });
					}
				} else if (op.op === "delete") {
					const path = ports.nodes.getPathToHead(storyId);
					const target = path[op.message_id];
					if (target === undefined) {
						throw fieldError("operations", `楼层下标 ${op.message_id} 不存在`);
					}
					// I4：绝不删改 nodes.raw；分支模式仅在头楼存在父节点时切回父节点，并标记隐藏。
					if (
						op.mode === "branch" &&
						activeHead !== null &&
						target.id === activeHead.id &&
						target.parentId !== null
					) {
						activeHead = ports.nodes.setHead(storyId, target.parentId, cas);
						cas = {
							expectedHeadId: activeHead.id,
							expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
						};
					}
					hiddenUpdates.push({ nodeId: target.id, hidden: true });
				} else {
					if (op.message.length === 0) {
						throw fieldError("operations", "新建楼层正文不能为空");
					}
					const created = ports.nodes.appendNode({
						storyId,
						parentId: activeHead?.id ?? null,
						role: op.role,
						raw: op.message,
						cas,
						moveHead: true,
					});
					createdNodeIds.push(created.id);
					activeHead = created;
					cas = {
						expectedHeadId: created.id,
						expectedRevision: ports.nodes.getHeadState(storyId).headRevision,
					};
				}
			}
		});

		const hiddenChangedNodeIds: string[] = [];
		for (const item of hiddenUpdates) {
			setStoryFloorHidden(options.store, storyId, item.nodeId, item.hidden);
			hiddenChangedNodeIds.push(item.nodeId);
		}
		const afterView = buildSandboxFloorsView(options.store, storyId, {
			limit: 100,
			includeSwipes: false,
		});
		const result: SandboxFloorsMutateResult = {
			storyId,
			headNodeId: afterView.headNodeId,
			headRevision: afterView.headRevision,
			createdNodeIds,
			hiddenChangedNodeIds,
			messages: afterView.messages,
		};
		sendJson(res, 200, result);
		return;
	}
	if (rest[0] === "lore" && rest.length === 1) {
		if (method === "GET") {
			const view: SandboxLoreView = buildSandboxLoreView(
				options.store,
				storyId,
			);
			sendJson(res, 200, view);
			return;
		}
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["renderer", "entries"]);
		const renderer = boundedText(body.renderer, "renderer", 200);
		const declaredPolicy = storyRendererDeclaredPolicy(
			options.store,
			storyId,
			renderer,
			options.extensions,
		);
		if (declaredPolicy === null) {
			throw new HttpError(
				403,
				"forbidden",
				`未知或已关闭的楼层渲染器：${renderer}`,
			);
		}
		const granted = readStorySandboxGrantedCapabilities(options.store, storyId);
		const capCheck = assertSandboxBridgeCapabilityAllowed(
			"writeLore",
			declaredPolicy.permissions,
			granted,
		);
		if (!capCheck.allowed) {
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: options.store.getHead(storyId)?.id ?? null,
				renderer,
				kind: "bridge",
				target: "writeLore",
				reason: capCheck.reason,
			});
			throw new HttpError(403, "forbidden", capCheck.reason);
		}
		if (!Array.isArray(body.entries)) {
			throw fieldError("entries", "entries 必须是数组");
		}
		const items = parseLoreMutations(body.entries);
		const existingCopy = readLoreCopy(options.store, storyId);
		const byId = new Map(
			existingCopy.map((item) => [item.original.id, item] as const),
		);
		const headId = options.store.getHead(storyId)?.id ?? null;
		let updated = 0;
		let created = 0;
		const toInsert: {
			readonly id: string;
			readonly storyId: string;
			readonly name: string;
			readonly content: string;
			readonly constant: boolean;
			readonly keywords: readonly string[];
			readonly source: string;
		}[] = [];

		for (const item of items) {
			if (item.id !== undefined && byId.has(item.id)) {
				const existing = byId.get(item.id);
				if (existing === undefined) continue;
				if (existing.locked) {
					recordSandboxRejection(options.store, {
						storyId,
						nodeId: headId,
						renderer,
						kind: "bridge",
						target: "writeLore",
						reason: `设定条目「${existing.entry.name}」已被玩家锁定，沙箱不能覆盖`,
					});
					continue;
				}
				const nextName = item.name ?? existing.entry.name;
				const nextContent = item.content ?? existing.entry.content;
				const nextConstant = item.constant ?? existing.entry.constant;
				const nextKeywords = item.keywords ?? existing.entry.keywords;
				options.store.updateLoreEntry({
					storyId,
					id: existing.original.id,
					name: nextName,
					content: nextContent,
					constant: nextConstant,
					keywords: nextKeywords,
				});
				if (
					item.disabled !== undefined &&
					item.disabled !== existing.disabled
				) {
					options.store.savePlayerEdit({
						storyId,
						nodeId: headId,
						kind: "lore",
						target: existing.original.id,
						value: {
							name: nextName,
							content: nextContent,
							constant: nextConstant,
							keywords: [...nextKeywords],
						},
						disabled: item.disabled,
						locked: false,
						source: "ai",
						note: `沙箱渲染器 ${renderer} 更新`,
					});
				}
				updated += 1;
			} else {
				const name = item.name?.trim() ?? "";
				const content = item.content?.trim() ?? "";
				if (name.length === 0 || content.length === 0) {
					throw fieldError(
						"entries",
						"新增设定条目必须包含非空 name 与 content",
					);
				}
				toInsert.push({
					id: item.id ?? `sandbox-lore-${randomUUID()}`,
					storyId,
					name,
					content,
					constant: item.constant ?? false,
					keywords: item.keywords ?? [],
					source: `sandbox:${renderer}`,
				});
			}
		}
		if (toInsert.length > 0) {
			created = options.store.insertLoreEntries(toInsert).length;
		}
		const afterLore = buildSandboxLoreView(options.store, storyId);
		const result: SandboxLoreMutateResult = {
			storyId,
			loreRevision: afterLore.loreRevision,
			updated,
			created,
			entries: afterLore.entries,
		};
		sendJson(res, 200, result);
		return;
	}
	if (rest[0] === "prompts" && rest.length === 1) {
		if (method === "GET") {
			const view: SandboxPromptInjectionsView = {
				storyId,
				injections: readStorySandboxPromptInjections(options.store, storyId),
			};
			sendJson(res, 200, view);
			return;
		}
		if (method === "POST") {
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			assertKnownKeys(body, ["renderer", "prompts", "once"]);
			const renderer = boundedText(body.renderer, "renderer", 200);
			const declaredPolicy = storyRendererDeclaredPolicy(
				options.store,
				storyId,
				renderer,
				options.extensions,
			);
			if (declaredPolicy === null) {
				throw new HttpError(
					403,
					"forbidden",
					`未知或已关闭的楼层渲染器：${renderer}`,
				);
			}
			if (!Array.isArray(body.prompts)) {
				throw fieldError("prompts", "prompts 必须是数组");
			}
			if (body.once !== undefined && typeof body.once !== "boolean") {
				throw fieldError("once", "once 必须是布尔值");
			}
			const parsedPrompts = parsePromptInjectionInputs(body.prompts);
			const reqBody: SandboxPromptInjectRequest = {
				renderer,
				prompts: parsedPrompts,
				...(body.once === undefined ? {} : { once: body.once }),
			};
			let injections: SandboxPromptInjectionsView["injections"];
			try {
				injections = upsertStorySandboxPromptInjections(
					options.store,
					storyId,
					reqBody.prompts,
					{ once: reqBody.once === true },
				);
			} catch (error) {
				throw toBadRequest(error, "prompts");
			}
			await options.scopeManager?.disposeStory(storyId);
			await options.runtime?.disposeStory(storyId);
			const view: SandboxPromptInjectionsView = { storyId, injections };
			sendJson(res, 200, view);
			return;
		}
		requireMethod(method, ["DELETE"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["renderer", "ids"]);
		const renderer = boundedText(body.renderer, "renderer", 200);
		const declaredPolicy = storyRendererDeclaredPolicy(
			options.store,
			storyId,
			renderer,
			options.extensions,
		);
		if (declaredPolicy === null) {
			throw new HttpError(
				403,
				"forbidden",
				`未知或已关闭的楼层渲染器：${renderer}`,
			);
		}
		let ids: readonly string[] | undefined;
		if (body.ids !== undefined) {
			if (!Array.isArray(body.ids)) {
				throw fieldError("ids", "ids 必须是字符串数组");
			}
			ids = body.ids.map((item, idx) => {
				if (typeof item !== "string" || item.trim().length === 0) {
					throw fieldError(`ids[${idx}]`, "ids 的每项必须是非空字符串");
				}
				return item.trim();
			});
		}
		const reqBody: SandboxPromptUninjectRequest = {
			renderer,
			...(ids === undefined ? {} : { ids }),
		};
		const injections = removeStorySandboxPromptInjections(
			options.store,
			storyId,
			reqBody.ids,
		);
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		const view: SandboxPromptInjectionsView = { storyId, injections };
		sendJson(res, 200, view);
		return;
	}
	if (rest[0] === "generate" && rest.length === 1) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"renderer",
			"mode",
			"prompt",
			"systemPrompt",
			"orderedPrompts",
			"maxTokens",
		]);
		const renderer = boundedText(body.renderer, "renderer", 200);
		const declaredPolicy = storyRendererDeclaredPolicy(
			options.store,
			storyId,
			renderer,
			options.extensions,
		);
		if (declaredPolicy === null) {
			throw new HttpError(
				403,
				"forbidden",
				`未知或已关闭的楼层渲染器：${renderer}`,
			);
		}
		const granted = readStorySandboxGrantedCapabilities(options.store, storyId);
		const capCheck = assertSandboxBridgeCapabilityAllowed(
			"backgroundGenerate",
			declaredPolicy.permissions,
			granted,
		);
		if (!capCheck.allowed) {
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: options.store.getHead(storyId)?.id ?? null,
				renderer,
				kind: "bridge",
				target: "backgroundGenerate",
				reason: capCheck.reason,
			});
			throw new HttpError(403, "forbidden", capCheck.reason);
		}
		const parsedReq = parseBackgroundGenerateRequest(body, renderer);
		const budget = readBackgroundBudgetSnapshot(
			options.store,
			storyId,
			options.backgroundRegistry ?? undefined,
		);
		const inFlight = inFlightSandboxGenerates.get(storyId) ?? 0;
		if (budget.remainingRegular - inFlight <= 0) {
			const reason = `后台模型调用已达 I11 预算上限（已用 ${budget.regularUsed + inFlight} / 上限 ${budget.regularLimit}）`;
			const headId = options.store.getHead(storyId)?.id ?? null;
			appendBackgroundBudgetEvents(options.store, storyId, [
				{
					kind: "sandbox_generate",
					nodeId: headId,
					category: "regular",
					code: "budget_exhausted",
					reason,
					regularUsed: budget.regularUsed + inFlight,
					regularLimit: budget.regularLimit,
					at: new Date().toISOString(),
				},
			]);
			recordSandboxRejection(options.store, {
				storyId,
				nodeId: headId,
				renderer,
				kind: "bridge",
				target: "backgroundGenerate",
				reason,
			});
			throw new HttpError(429, "too_many_requests", reason);
		}
		const messages = buildSandboxGenerateMessages(
			options.store,
			storyId,
			parsedReq,
		);
		if (messages.length === 0) {
			throw fieldError(
				"prompt",
				"静默生成至少需要非空 prompt 或 orderedPrompts",
			);
		}
		if (options.runtime === null) {
			throw new HttpError(
				400,
				"bad_request",
				"还没有连接模型，请先前往「全局设置」配置模型与渠道",
				{ code: "NO_CHANNEL" },
			);
		}
		let client = await options.runtime.backgroundClient(storyId);
		if (client === null) {
			try {
				client = (await options.runtime.get(storyId)).chatClient;
			} catch (error) {
				if (error instanceof HttpError) throw error;
				throw new HttpError(
					400,
					"bad_request",
					"没有可用的后台模型，请先前往「全局设置」配置渠道",
					{ code: "NO_CHANNEL" },
				);
			}
		}
		const maxTokens = Math.max(
			16,
			Math.min(
				MAX_SANDBOX_GENERATE_TOKENS,
				Math.trunc(parsedReq.maxTokens ?? DEFAULT_SANDBOX_GENERATE_TOKENS),
			),
		);
		inFlightSandboxGenerates.set(storyId, inFlight + 1);
		let tokensUsed = 0;
		const startedAt = Date.now();
		try {
			const completion = await client.complete({
				messages,
				maxTokens,
			});
			const resolvedUsage = resolveLlmUsageTokens(completion.usage, {
				promptTokens: estimateLlmMessagesTokens(messages),
				completionTokens: estimateLlmOutputTokens(
					completion.text,
					completion.reasoning,
				),
			});
			tokensUsed = resolvedUsage.totalTokens;
			recordSandboxGenerateBudgetUsage(options.store, storyId, tokensUsed);
			const sandboxCalls =
				completion.cached === true ? 0 : Math.max(1, completion.attempts ?? 1);
			options.store.recordLlmUsage({
				role: "settler",
				source: "sandbox_generate",
				mode: null,
				model: completion.model || "unknown",
				channel: completion.channel,
				calls: sandboxCalls,
				promptTokens: resolvedUsage.promptTokens,
				completionTokens: resolvedUsage.completionTokens,
				totalTokens: resolvedUsage.totalTokens,
				cachedTokens: resolvedUsage.cachedTokens,
				firstTokenMs: null,
				durationMs: Math.max(0, Date.now() - startedAt),
				estimated: resolvedUsage.estimated,
			});
			const afterBudget = readBackgroundBudgetSnapshot(
				options.store,
				storyId,
				options.backgroundRegistry ?? undefined,
			);
			const result: SandboxBackgroundGenerateResult = {
				storyId,
				text: completion.text,
				model: completion.model,
				budgetRemaining: afterBudget.remainingRegular,
			};
			sendJson(res, 200, result);
			return;
		} catch (error) {
			if (tokensUsed === 0) {
				recordSandboxGenerateBudgetUsage(options.store, storyId, 0);
			}
			if (error instanceof HttpError) throw error;
			throw new HttpError(
				502,
				"upstream_error",
				error instanceof Error ? error.message : String(error),
			);
		} finally {
			const current = inFlightSandboxGenerates.get(storyId) ?? 1;
			if (current <= 1) inFlightSandboxGenerates.delete(storyId);
			else inFlightSandboxGenerates.set(storyId, current - 1);
		}
	}
	throw new HttpError(404, "not_found", "没有这个接口");
}

async function resolveStoryScope(
	options: ApiRouteOptions,
	storyId: string,
): Promise<StoryAssembledScope | undefined> {
	if (options.scopeManager !== undefined && options.scopeManager !== null) {
		return await options.scopeManager.getScope(storyId);
	}
	if (options.runtime !== null) {
		return await options.runtime.getScope(storyId);
	}
	return undefined;
}

function readStorageSnapshotView(
	store: StoryStore,
	storyId: string,
): SandboxStorageSnapshotView {
	const entries = store.listSandboxStorage(storyId);
	const local: Record<string, string> = {};
	const session: Record<string, string> = {};
	for (const entry of entries) {
		if (entry.scope === "local") local[entry.key] = entry.value;
		else session[entry.key] = entry.value;
	}
	return {
		storyId,
		quotaBytes: SANDBOX_STORAGE_STORY_QUOTA_BYTES,
		usedBytes: store.getSandboxStorageUsageBytes(storyId),
		local,
		session,
	};
}

function buildSandboxFloorsView(
	store: StoryStore,
	storyId: string,
	options: {
		readonly start?: number;
		readonly end?: number;
		readonly limit: number;
		readonly includeSwipes: boolean;
	},
): SandboxFloorsView {
	const path = store.getPathToHead(storyId);
	const headState = store.getHeadState(storyId);
	const hiddenSet = new Set(readStoryHiddenFloorIds(store, storyId));
	const allNodes = options.includeSwipes ? store.listStoryNodes(storyId) : [];
	const total = path.length;
	const startIdx =
		options.start === undefined
			? Math.max(0, total - options.limit)
			: Math.max(0, options.start < 0 ? total + options.start : options.start);
	const endIdx =
		options.end === undefined
			? total - 1
			: Math.min(
					total - 1,
					options.end < 0 ? total + options.end : options.end,
				);
	const messages: SandboxChatMessageView[] = [];
	for (let i = startIdx; i <= endIdx; i += 1) {
		const node = path[i];
		if (node === undefined) continue;
		let swipeId = 0;
		let swipes: string[] | undefined;
		if (options.includeSwipes) {
			const siblings = allNodes.filter((n) => n.parentId === node.parentId);
			const idx = siblings.findIndex((n) => n.id === node.id);
			swipeId = idx < 0 ? 0 : idx;
			swipes = siblings.map((n) => n.raw);
		}
		messages.push({
			message_id: i,
			nodeId: node.id,
			role: node.role,
			name: node.role === "user" ? "你" : "角色",
			message: node.raw,
			is_hidden: hiddenSet.has(node.id),
			swipe_id: swipeId,
			...(swipes === undefined ? {} : { swipes }),
		});
	}
	return {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		totalFloors: total,
		messages,
	};
}

function buildSandboxLoreView(
	store: StoryStore,
	storyId: string,
): SandboxLoreView {
	const entries: SandboxLoreEntryView[] = readLoreCopy(store, storyId).map(
		(item) => ({
			id: item.entry.id,
			name: item.entry.name,
			content: item.entry.content,
			constant: item.entry.constant,
			keywords: item.entry.keywords,
			edited: item.edited,
			disabled: item.disabled,
			locked: item.locked,
		}),
	);
	return {
		storyId,
		loreRevision: readLoreRevision(store, storyId),
		entries,
	};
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

function parseFloorOperations(
	raw: readonly unknown[],
): SandboxFloorOperation[] {
	return raw.map((item, index) => {
		if (!isJsonObject(item)) {
			throw fieldError(`operations[${index}]`, "每条楼层操作必须是对象");
		}
		const op = item.op;
		if (op === "set") {
			if (
				typeof item.message_id !== "number" ||
				!Number.isInteger(item.message_id) ||
				item.message_id < 0
			) {
				throw fieldError(
					`operations[${index}].message_id`,
					"message_id 必须是非负整数",
				);
			}
			if (item.message !== undefined && typeof item.message !== "string") {
				throw fieldError(
					`operations[${index}].message`,
					"message 必须是字符串",
				);
			}
			if (item.is_hidden !== undefined && typeof item.is_hidden !== "boolean") {
				throw fieldError(
					`operations[${index}].is_hidden`,
					"is_hidden 必须是布尔值",
				);
			}
			if (
				item.swipe_id !== undefined &&
				(typeof item.swipe_id !== "number" ||
					!Number.isInteger(item.swipe_id) ||
					item.swipe_id < 0)
			) {
				throw fieldError(
					`operations[${index}].swipe_id`,
					"swipe_id 必须是非负整数",
				);
			}
			return {
				op: "set",
				message_id: item.message_id,
				...(item.message !== undefined ? { message: item.message } : {}),
				...(item.is_hidden !== undefined ? { is_hidden: item.is_hidden } : {}),
				...(item.swipe_id !== undefined ? { swipe_id: item.swipe_id } : {}),
			};
		}
		if (op === "create") {
			const role = item.role ?? "assistant";
			if (role !== "user" && role !== "assistant" && role !== "system") {
				throw fieldError(
					`operations[${index}].role`,
					"role 只能是 user、assistant 或 system",
				);
			}
			if (typeof item.message !== "string" || item.message.length === 0) {
				throw fieldError(
					`operations[${index}].message`,
					"message 必须是非空字符串",
				);
			}
			return { op: "create", role, message: item.message };
		}
		if (op === "delete") {
			if (
				typeof item.message_id !== "number" ||
				!Number.isInteger(item.message_id) ||
				item.message_id < 0
			) {
				throw fieldError(
					`operations[${index}].message_id`,
					"message_id 必须是非负整数",
				);
			}
			if (
				item.mode !== undefined &&
				item.mode !== "hide" &&
				item.mode !== "branch"
			) {
				throw fieldError(
					`operations[${index}].mode`,
					"mode 只能是 hide 或 branch",
				);
			}
			return {
				op: "delete",
				message_id: item.message_id,
				...(item.mode !== undefined ? { mode: item.mode } : {}),
			};
		}
		throw fieldError(
			`operations[${index}].op`,
			"op 只能是 set、create 或 delete",
		);
	});
}

function parsePromptInjectionInputs(
	raw: readonly unknown[],
): SandboxPromptInjectionInput[] {
	return raw.map((item, index) => {
		if (!isJsonObject(item)) {
			throw fieldError(`prompts[${index}]`, "每条注入项必须是对象");
		}
		const id = requireText(item.id, `prompts[${index}].id`);
		if (typeof item.content !== "string") {
			throw fieldError(`prompts[${index}].content`, "content 必须是字符串");
		}
		const position =
			item.position === undefined
				? undefined
				: item.position === "in_chat" ||
						item.position === "before_prompt" ||
						item.position === "after_prompt" ||
						item.position === "none"
					? item.position
					: (() => {
							throw fieldError(
								`prompts[${index}].position`,
								"position 只能是 in_chat、before_prompt、after_prompt 或 none",
							);
						})();
		const role =
			item.role === undefined
				? undefined
				: item.role === "system" ||
						item.role === "user" ||
						item.role === "assistant"
					? item.role
					: (() => {
							throw fieldError(
								`prompts[${index}].role`,
								"role 只能是 system、user 或 assistant",
							);
						})();
		if (item.depth !== undefined && typeof item.depth !== "number") {
			throw fieldError(`prompts[${index}].depth`, "depth 必须是数字");
		}
		if (item.order !== undefined && typeof item.order !== "number") {
			throw fieldError(`prompts[${index}].order`, "order 必须是数字");
		}
		if (item.ephemeral !== undefined && typeof item.ephemeral !== "boolean") {
			throw fieldError(`prompts[${index}].ephemeral`, "ephemeral 必须是布尔值");
		}
		if (item.shouldScan !== undefined && typeof item.shouldScan !== "boolean") {
			throw fieldError(
				`prompts[${index}].shouldScan`,
				"shouldScan 必须是布尔值",
			);
		}
		return {
			id,
			content: item.content,
			...(position === undefined ? {} : { position }),
			...(item.depth === undefined ? {} : { depth: item.depth }),
			...(role === undefined ? {} : { role }),
			...(item.order === undefined ? {} : { order: item.order }),
			...(item.ephemeral === undefined ? {} : { ephemeral: item.ephemeral }),
			...(item.shouldScan === undefined ? {} : { shouldScan: item.shouldScan }),
		};
	});
}

function parseBackgroundGenerateRequest(
	body: Record<string, unknown>,
	renderer: string,
): SandboxBackgroundGenerateRequest {
	const mode =
		body.mode === undefined
			? "generate"
			: body.mode === "generate" || body.mode === "raw" || body.mode === "quiet"
				? body.mode
				: (() => {
						throw fieldError("mode", "mode 只能是 generate、raw 或 quiet");
					})();
	if (body.prompt !== undefined && typeof body.prompt !== "string") {
		throw fieldError("prompt", "prompt 必须是字符串");
	}
	if (
		body.systemPrompt !== undefined &&
		typeof body.systemPrompt !== "string"
	) {
		throw fieldError("systemPrompt", "systemPrompt 必须是字符串");
	}
	if (
		body.maxTokens !== undefined &&
		(typeof body.maxTokens !== "number" ||
			!Number.isFinite(body.maxTokens) ||
			body.maxTokens <= 0)
	) {
		throw fieldError("maxTokens", "maxTokens 必须是正数");
	}
	let orderedPrompts: SandboxBackgroundGenerateMessage[] | undefined;
	if (body.orderedPrompts !== undefined) {
		if (!Array.isArray(body.orderedPrompts)) {
			throw fieldError("orderedPrompts", "orderedPrompts 必须是数组");
		}
		orderedPrompts = body.orderedPrompts.map((item, idx) => {
			if (!isJsonObject(item)) {
				throw fieldError(`orderedPrompts[${idx}]`, "消息项必须是对象");
			}
			const role = item.role;
			if (role !== "system" && role !== "user" && role !== "assistant") {
				throw fieldError(
					`orderedPrompts[${idx}].role`,
					"role 只能是 system、user 或 assistant",
				);
			}
			if (typeof item.content !== "string") {
				throw fieldError(
					`orderedPrompts[${idx}].content`,
					"content 必须是字符串",
				);
			}
			return { role, content: item.content };
		});
	}
	return {
		renderer,
		mode,
		...(body.prompt === undefined ? {} : { prompt: body.prompt }),
		...(body.systemPrompt === undefined
			? {}
			: { systemPrompt: body.systemPrompt }),
		...(orderedPrompts === undefined ? {} : { orderedPrompts }),
		...(body.maxTokens === undefined ? {} : { maxTokens: body.maxTokens }),
	};
}

function buildSandboxGenerateMessages(
	store: StoryStore,
	storyId: string,
	request: SandboxBackgroundGenerateRequest,
): LlmMessage[] {
	const out: LlmMessage[] = [];
	let remaining = MAX_SANDBOX_GENERATE_INPUT_CHARS;
	const pushBounded = (role: "system" | "user" | "assistant", raw: string) => {
		const trimmed = raw.trim();
		if (trimmed.length === 0 || remaining <= 0) return;
		const content = trimmed.slice(0, remaining);
		remaining -= content.length;
		out.push({ role, content });
	};
	if (
		request.orderedPrompts !== undefined &&
		request.orderedPrompts.length > 0
	) {
		for (const msg of request.orderedPrompts) {
			pushBounded(msg.role, msg.content);
		}
		return out;
	}
	if (request.systemPrompt !== undefined) {
		pushBounded("system", request.systemPrompt);
	}
	if (request.mode !== "raw") {
		const hidden = new Set(readStoryHiddenFloorIds(store, storyId));
		const visible = store
			.getPathToHead(storyId)
			.filter((node) => !hidden.has(node.id))
			.slice(-MAX_SANDBOX_GENERATE_HISTORY_FLOORS);
		for (const node of visible) {
			pushBounded(node.role, node.raw);
		}
	}
	if (request.prompt !== undefined) {
		pushBounded("user", request.prompt);
	}
	return out;
}

function recordSandboxGenerateBudgetUsage(
	store: StoryStore,
	storyId: string,
	tokens: number,
): void {
	const [job] = store.enqueueStoryBackgroundJobs({
		storyId,
		kinds: ["sandbox_generate"],
	});
	if (job === undefined) return;
	if (job.status === "pending") {
		store.startBackgroundJob(job.id);
	}
	store.addBackgroundJobUsage(job.id, { calls: 1, tokens });
	if (store.getBackgroundJob(job.id)?.status === "running") {
		store.finishBackgroundJob(job.id);
	}
}

function parseLoreMutations(
	raw: readonly unknown[],
): SandboxLoreMutationItem[] {
	return raw.map((item, index) => {
		if (!isJsonObject(item)) {
			throw fieldError(`entries[${index}]`, "设定条目必须是对象");
		}
		if (item.id !== undefined && typeof item.id !== "string") {
			throw fieldError(`entries[${index}].id`, "id 必须是字符串");
		}
		if (item.name !== undefined && typeof item.name !== "string") {
			throw fieldError(`entries[${index}].name`, "name 必须是字符串");
		}
		if (item.content !== undefined && typeof item.content !== "string") {
			throw fieldError(`entries[${index}].content`, "content 必须是字符串");
		}
		if (item.constant !== undefined && typeof item.constant !== "boolean") {
			throw fieldError(`entries[${index}].constant`, "constant 必须是布尔值");
		}
		if (item.disabled !== undefined && typeof item.disabled !== "boolean") {
			throw fieldError(`entries[${index}].disabled`, "disabled 必须是布尔值");
		}
		let keywords: string[] | undefined;
		if (item.keywords !== undefined) {
			if (!Array.isArray(item.keywords)) {
				throw fieldError(`entries[${index}].keywords`, "keywords 必须是数组");
			}
			keywords = item.keywords.filter(
				(k): k is string => typeof k === "string",
			);
		}
		return {
			...(item.id !== undefined ? { id: item.id } : {}),
			...(item.name !== undefined ? { name: item.name } : {}),
			...(item.content !== undefined ? { content: item.content } : {}),
			...(item.constant !== undefined ? { constant: item.constant } : {}),
			...(keywords !== undefined ? { keywords } : {}),
			...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
		};
	});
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

function boundedText(value: unknown, path: string, max: number): string {
	const text = requireText(value, path);
	if (text.length > max) {
		throw fieldError(path, `${path} 不能超过 ${max} 个字符`);
	}
	return text;
}

/** 写入只接受台账命名空间：一条事实只能落在唯一的台账里（I12）。 */
function writePath(value: unknown): string[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new Error("write.path 必须是非空数组");
	}
	return value.map((segment, index) => {
		if (typeof segment !== "string" || segment.length === 0) {
			throw new Error(`write.path[${index}] 必须是非空字符串`);
		}
		return segment;
	});
}
