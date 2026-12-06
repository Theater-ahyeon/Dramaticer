// server 路由：楼层渲染、三分组沙箱域名白名单、高权限授权、故事级宿主、sandbox_storage、头楼 CAS 与故事设定副本。
import { randomUUID } from "node:crypto";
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
	assertJsonValue,
	assertSandboxBridgeCapabilityAllowed,
	assertSandboxDomain,
	buildReadOnlyNativeProjection,
	classifySandboxDomainHint,
	commitGuardedLedgerWrites,
	emptyHostExtensions,
	installStoryFloorRenderer,
	isHighPrivilegeSandboxCapability,
	isJsonObject,
	isSandboxRejectionKind,
	isSandboxStorageScope,
	listSandboxRejections,
	mergeSandboxDomainHint,
	parseDeclarativePlugin,
	readLedger,
	readLoreCopy,
	readLoreRevision,
	readStoryFloorRenderers,
	readStoryHiddenFloorIds,
	readStoryPluginScopeState,
	readStorySandboxDetectedDomainHints,
	readStorySandboxDomains,
	readStorySandboxGrantedCapabilities,
	recordSandboxRejection,
	resolveSandboxBridgeCapabilities,
	setStoryFloorHidden,
	setStoryFloorRendererEnabled,
	setStorySandboxCapabilityGranted,
	storySandboxRendererSummaries,
	updateStoryPluginScope,
} from "@dramaticer/core";
import type {
	SandboxChatMessageView,
	SandboxDomainSuggestionView,
	SandboxFloorOperation,
	SandboxFloorsMutateResult,
	SandboxFloorsView,
	SandboxLoreEntryView,
	SandboxLoreMutateResult,
	SandboxLoreMutationItem,
	SandboxLoreView,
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
	const cardSandboxEnabled = isCardSandboxEnabled(store, storyId, scope);
	const hostSummaries = extensions.floorRenderers.providers.flatMap(
		(provider) => {
			if (provider.id === "st-card-ui" && !cardSandboxEnabled) {
				return [];
			}
			return provider.listSummaries(store, storyId);
		},
	);
	const rendererTexts = readStoryFloorRenderers(store, storyId).flatMap((r) => [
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
		throw fieldError(`operations[${index}].op`, "op 只能是 set 或 create");
	});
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
