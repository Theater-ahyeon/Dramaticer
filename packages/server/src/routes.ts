import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type AssistantDocsIndex,
	type AssistantSearchClient,
	type BackgroundJobRegistry,
	type HostExtensions,
	type LlmChannel,
	type LlmChannelConfig,
	type StoryStore,
	readStoryFeatureView,
} from "@dramaticer/core";
import {
	type NodeImage,
	type StoryFeatureView,
	isProposalDecisionAction,
} from "@dramaticer/protocol";
import type { AssistantRuntimeManager } from "./assistant-runtime.js";
import {
	type AssistantCompactionCoordinator,
	type AssistantRunCoordinator,
	handleAssistantRequest,
} from "./assistant.js";
import type { BackgroundScheduler } from "./background.js";
import type { ServerEventHub } from "./event-hub.js";
import { HttpError, sendJson } from "./http.js";
import type { McpHttpFetchExtraOptions } from "./mcp-client.js";
import type { McpPolicy } from "./mcp-policy.js";
import { handleAssetsRoute } from "./routes-assets.js";
import { type MaintenanceState, handleBackupRoute } from "./routes-backup.js";
import { handleBranchesRoute } from "./routes-branches.js";
import {
	applyChannelsActionPayload,
	dispatchChannelsRoute,
	readAssistantChannelsSnapshot,
} from "./routes-channels.js";
import {
	handleCreateFromChat,
	handleExportChat,
} from "./routes-chat-transfer.js";
import { handleCodexRoute } from "./routes-codex.js";
import {
	pathSegments,
	requireMethod,
	requireNode,
	requireStory,
} from "./routes-common.js";
import { handleDiagnosticsRoute } from "./routes-diagnostics.js";
import { handleDirectionRoute } from "./routes-direction.js";
import {
	handleStoryExportFile,
	handleStoryWikiZipExport,
} from "./routes-export.js";
import { handleForkStoryRoute } from "./routes-fork.js";
import { handleGroupChatRoute } from "./routes-group-chat.js";
import { handleLedgerBoundsRoute } from "./routes-ledger-bounds.js";
import { handleStoryRegexTest } from "./routes-lore-regex.js";
import { handleLoreSimulate } from "./routes-lore-sim.js";
import { handleMcpRoute } from "./routes-mcp.js";
import { handleMediaBlobRoute, handleStoryMediaRoute } from "./routes-media.js";
import { handleMemoryViewsRoute } from "./routes-memory-views.js";
import { handleNextStoryRoute } from "./routes-next.js";
import {
	handleCreateProposal,
	handleNodeActions,
	handleNodeCandidates,
	handleNodeChoice,
	handleNodeCompressions,
	handleNodeContextDetail,
	handleNodeDirector,
	handleNodeEvents,
	handleNodeLedger,
	handleNodeRun,
	handleNodeText,
	handleNodeTrace,
	handleProposalDecision,
	handleProposals,
	handleRetractNode,
} from "./routes-nodes.js";
import {
	handleBlueprintDeviation,
	handleBlueprintSuggestionDecision,
	handleBlueprintSuggestions,
	handleDirectorPlan,
	handleStoryBlueprint,
	handleStoryBlueprintEdit,
	handleStoryBlueprintVersions,
} from "./routes-outline.js";
import { handlePersonasRoute } from "./routes-personas.js";
import { handleGlobalPluginsRoute } from "./routes-plugins.js";
import { handlePresetsRoute } from "./routes-presets.js";
import { handleRpActionsRoute } from "./routes-rp-actions.js";
import {
	handleStoryRender,
	handleStorySandboxRoute,
} from "./routes-sandbox.js";
import { handleGlobalSearchRoute } from "./routes-search.js";
import {
	handleGreetingUse,
	handleGreetings,
	handleImportAudit,
	handleImportAuditEntryMemory,
	handleImportAuditEntryUpdate,
	handleImportAuditMemoryConvert,
	handleImportAuditSuggestions,
	handleOpeningGenerate,
	handleOpeningPick,
	handleOpenings,
	handleSettings,
	handleStoryTemplate,
	handleTemplate,
	handleTemplates,
} from "./routes-setup.js";
import { handleStBackupImportRoute } from "./routes-st-backup.js";
import {
	handleClueFulfill,
	handleCreateDemoStory,
	handleCreateFromCard,
	handleCreateFromPack,
	handleEntities,
	handleExportStoryPack,
	handleHead,
	handleImport,
	handleJobs,
	handleLore,
	handlePath,
	handleRestoreStory,
	handleStories,
	handleStory,
	handleStoryBootstrap,
	handleStoryClues,
	handleStoryMeta,
	handleStorySerial,
	handleStorySerialExport,
	handleTree,
} from "./routes-stories.js";
import { handleSyncRoute } from "./routes-sync.js";
import { handleStoryTemplateExportRoute } from "./routes-template.js";
import {
	handleActiveTurn,
	handleCorrectAbort,
	handleCorrectActive,
	handleNodeCorrect,
	handleRegenerate,
	handleRetry,
	handleSceneControl,
	handleTurnAbort,
	handleTurnSteering,
	handleTurns,
} from "./routes-turns.js";
import { handleStoryWikiDiffImportRoute } from "./routes-wiki-diff.js";
import {
	WorldsmithRunCoordinator,
	handleWorldsmithRequest,
} from "./routes-worldsmith.js";
import type { StoryRuntimeManager } from "./runtime.js";
import type { SandboxAssetsContext } from "./sandbox-assets.js";
import type { TurnCoordinator, TurnRunRegistry } from "./turns.js";
import { getDefaultV1Runtime } from "./v1/default-runtime.js";
import { handleV1Request } from "./v1/router.js";
import type { V1Runtime } from "./v1/runtime.js";

export interface ServerRouteExtension {
	readonly id: string;
	handle(input: {
		readonly req: IncomingMessage;
		readonly res: ServerResponse;
		readonly url: URL;
		readonly method: string;
		readonly parts: readonly string[];
	}): Promise<boolean>;
}

export interface BackgroundWorkerControl {
	pause(options?: { readonly abortInFlight?: boolean }): Promise<void>;
	resume(): void;
	close(): Promise<void>;
}

export interface ApiRouteOptions {
	readonly store: StoryStore;
	readonly maxJsonBodyBytes: number;
	readonly runtime: StoryRuntimeManager | null;
	/** 故事级插件作用域与内核缓存管理器（独立于渠道配置，供楼层渲染与插件热重载使用）。 */
	readonly scopeManager?: StoryRuntimeManager | null;
	/** 助手运行时；没有配置渠道时为 null。 */
	readonly assistantRuntime: AssistantRuntimeManager | null;
	readonly assistantRuns: AssistantRunCoordinator;
	readonly assistantCompactions: AssistantCompactionCoordinator;
	readonly worldsmithRuns?: WorldsmithRunCoordinator;
	readonly loadDocsIndex: () => Promise<AssistantDocsIndex>;
	readonly assistantSearch: AssistantSearchClient | null;
	readonly turns: TurnCoordinator;
	readonly runs: TurnRunRegistry;
	readonly eventHub?: ServerEventHub | null;
	readonly scheduler?: BackgroundScheduler | null;
	/** 后台任务注册表；未传时从 scheduler 或默认注册表解析，供只读预算统计使用。 */
	readonly backgroundRegistry?: BackgroundJobRegistry | null;
	/** 可暂停/恢复的额外后台工作者（由组合根注册，备份恢复时统一暂停）。 */
	readonly backgroundWorkers?: readonly BackgroundWorkerControl[];
	/** 扩展模块路由处理器（由组合根注册）。 */
	readonly routeExtensions?: readonly ServerRouteExtension[];
	readonly log: (line: string) => void;
	readonly heartbeatMs: number;
	readonly now?: () => number;
	/** 渠道配置文件的路径；没有配置时管理接口返回 404。 */
	readonly channelsPath: string | null;
	/** 可写：设置页保存密钥后立即生效。 */
	readonly channelsEnv: Record<string, string | undefined>;
	/** 设置页保存密钥写入的 env 文件；为 null 时只能手动编辑 .env。 */
	readonly envFile: string | null;
	/** 获取模型列表用；测试注入假实现。 */
	readonly fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	/** 生成文件目录；故事封面/立绘与全量备份只在这里读取。 */
	readonly imagesMediaDir: string;
	/** 可选批量读取楼层插图状态（由视觉舞台组合根注入）。 */
	readonly listNodeImagesForNodes?: (
		nodeIds: readonly string[],
	) => readonly NodeImage[];
	/** 视觉舞台插件启用后触发人设抽取（由视觉舞台组合根注入）。 */
	readonly onVisualStageStoryReady?: (storyId: string) => void;
	/** 可选独立媒体目录（全量备份/恢复时一并纳入归档）。 */
	readonly mediaDir?: string;
	/** 外置沙箱静态资产上下文（bootNonce、vendor URLs 与磁盘目录）。 */
	readonly sandboxAssets?: SandboxAssetsContext;
	/** 在线备份与恢复维护态锁。 */
	readonly maintenanceState?: MaintenanceState;
	/** 渠道体检用；测试注入假通道。 */
	readonly createChannel: (config: LlmChannelConfig) => LlmChannel;
	/** 宿主注入的领域中性编解码与楼层渲染扩展（I15）。 */
	readonly extensions: HostExtensions<StoryStore>;
	/** 可选 MCP 安全策略与测试用安全 HTTP 选项（W4-A）。 */
	readonly mcpPolicy?: McpPolicy;
	readonly mcpHttpFetchOptions?: McpHttpFetchExtraOptions;
	/** 显式注入的 v1 运行时；缺省时按数据目录懒创建进程级单例。 */
	readonly v1Runtime?: V1Runtime;
}

/** 处理 `/api` 下的故事、导入、设置与模板接口；不认识的路径返回 404。 */
export async function handleApiRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
): Promise<void> {
	if (!url.pathname.startsWith("/api/")) {
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	if (url.pathname === "/api/v1" || url.pathname.startsWith("/api/v1/")) {
		const runtime =
			options.v1Runtime ??
			getDefaultV1Runtime({ imagesMediaDir: options.imagesMediaDir });
		await handleV1Request(req, res, url, method, runtime);
		return;
	}
	if (
		options.maintenanceState?.restoring === true &&
		!url.pathname.startsWith("/api/backup") &&
		url.pathname !== "/api/restore"
	) {
		throw new HttpError(503, "internal", "系统正在恢复数据，请稍后重试");
	}
	if (
		url.pathname === "/api/assistant" ||
		url.pathname.startsWith("/api/assistant/")
	) {
		await handleAssistantRequest(req, res, url, method, {
			store: options.store,
			maxJsonBodyBytes: options.maxJsonBodyBytes,
			runtime: options.assistantRuntime,
			runs: options.assistantRuns,
			compactions: options.assistantCompactions,
			loadDocsIndex: options.loadDocsIndex,
			searchClient: options.assistantSearch,
			readChannelsView:
				options.channelsPath === null
					? undefined
					: async () => await readAssistantChannelsSnapshot(options),
			heartbeatMs: options.heartbeatMs,
			applyChannelsAction:
				options.channelsPath === null
					? undefined
					: async (payload) => {
							await applyChannelsActionPayload(payload, options);
						},
			...(options.extensions.validateImageConfig === undefined
				? {}
				: { validateImageConfig: options.extensions.validateImageConfig }),
			eventHub: options.eventHub,
			now: options.now,
			log: options.log,
		});
		return;
	}
	if (
		url.pathname === "/api/worldsmith" ||
		url.pathname.startsWith("/api/worldsmith/")
	) {
		await handleWorldsmithRequest(
			req,
			res,
			url,
			method,
			options,
			options.worldsmithRuns ?? new WorldsmithRunCoordinator(),
		);
		return;
	}
	const parts = pathSegments(url.pathname);
	const [first, second, third] = parts;
	if (await handleBackupRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (await handleStBackupImportRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (first === "personas") {
		await handlePersonasRoute(req, res, method, options, parts);
		return;
	}
	if (first === "presets") {
		await handlePresetsRoute(req, res, method, options, parts);
		return;
	}
	if (first === "plugins" && second === "global" && parts.length === 2) {
		await handleGlobalPluginsRoute(req, res, method, options);
		return;
	}
	if (await handleDiagnosticsRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (handleGlobalSearchRoute(res, url, method, options, parts)) {
		return;
	}
	if (first === "events" && parts.length === 1) {
		requireMethod(method, ["GET"]);
		if (options.eventHub === undefined || options.eventHub === null) {
			throw new HttpError(503, "internal", "服务端事件通道不可用");
		}
		const storyId = url.searchParams.get("storyId");
		options.eventHub.attach(
			req,
			res,
			storyId !== null && storyId.length > 0 ? storyId : null,
		);
		return;
	}
	for (const extension of options.routeExtensions ?? []) {
		if (await extension.handle({ req, res, url, method, parts })) {
			return;
		}
	}
	if (await handleAssetsRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (await handleMediaBlobRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (await handleMcpRoute(req, res, method, options, parts)) {
		return;
	}
	if (await handleSyncRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (first === "stories") {
		if (second === undefined) {
			await handleStories(req, res, method, options, url);
			return;
		}
		if (second === "from-card" && third === undefined) {
			await handleCreateFromCard(req, res, method, options);
			return;
		}
		if (second === "from-chat" && third === undefined) {
			await handleCreateFromChat(req, res, method, options);
			return;
		}
		if (second === "from-pack" && third === undefined) {
			await handleCreateFromPack(req, res, method, options, url);
			return;
		}
		if (second === "demo" && third === undefined) {
			await handleCreateDemoStory(req, res, method, options);
			return;
		}
		const storyId = second;
		if (third === undefined) {
			await handleStory(req, res, method, options, storyId, url);
			return;
		}
		if (third === "turns" && parts.length === 4 && parts[3] === "active") {
			requireMethod(method, ["GET"]);
			await handleActiveTurn(req, res, url, options, storyId);
			return;
		}
		if (third === "turns" && parts.length === 5 && parts[4] === "steering") {
			const runId = parts[3];
			if (runId === undefined) {
				throw new HttpError(404, "not_found", "没有这个接口");
			}
			requireMethod(method, ["POST"]);
			await handleTurnSteering(req, res, options, storyId, runId);
			return;
		}
		if (third === "turns" && parts.length === 5 && parts[4] === "abort") {
			const runId = parts[3];
			if (runId === undefined) {
				throw new HttpError(404, "not_found", "没有这个接口");
			}
			requireMethod(method, ["POST"]);
			await handleTurnAbort(res, options, storyId, runId);
			return;
		}
		if (
			await handleStoryMediaRoute(
				req,
				res,
				url,
				method,
				options,
				storyId,
				parts,
			)
		) {
			return;
		}
		if (third === "render" && parts.length === 3) {
			requireMethod(method, ["POST"]);
			await handleStoryRender(req, res, options, storyId);
			return;
		}
		if (third === "sandbox") {
			await handleStorySandboxRoute(
				req,
				res,
				url,
				method,
				options,
				storyId,
				parts,
			);
			return;
		}
		if (parts.length === 3) {
			switch (third) {
				case "bootstrap":
					requireMethod(method, ["GET"]);
					await handleStoryBootstrap(res, options, url, storyId);
					return;
				case "export-pack":
					requireMethod(method, ["GET"]);
					handleExportStoryPack(res, options, storyId);
					return;
				case "export-chat":
					requireMethod(method, ["GET"]);
					handleExportChat(res, options, storyId, url);
					return;
				case "export-file":
					requireMethod(method, ["GET"]);
					await handleStoryExportFile(res, options, storyId, url);
					return;
				case "meta":
					requireMethod(method, ["PATCH"]);
					await handleStoryMeta(req, res, options, storyId);
					return;
				case "restore":
					requireMethod(method, ["POST"]);
					handleRestoreStory(res, options, storyId);
					return;
				case "import":
					await handleImport(req, res, method, options, storyId);
					return;
				case "turns":
					requireMethod(method, ["POST"]);
					await handleTurns(req, res, options, storyId);
					return;
				case "settings":
					await handleSettings(req, res, method, options, storyId);
					return;
				case "template":
					requireMethod(method, ["GET"]);
					handleStoryTemplate(res, options, storyId);
					return;
				case "features": {
					requireMethod(method, ["GET"]);
					requireStory(options.store, storyId);
					const view: StoryFeatureView = readStoryFeatureView(
						options.store,
						storyId,
					);
					sendJson(res, 200, view);
					return;
				}
				case "jobs":
					requireMethod(method, ["GET"]);
					await handleJobs(res, options, storyId);
					return;
				case "tree":
					requireMethod(method, ["GET"]);
					handleTree(res, options, storyId);
					return;
				case "path":
					requireMethod(method, ["GET"]);
					handlePath(res, options, url, storyId);
					return;
				case "head":
					requireMethod(method, ["POST"]);
					await handleHead(req, res, options, storyId);
					return;
				case "clues":
					requireMethod(method, ["GET"]);
					handleStoryClues(res, options, storyId);
					return;
				case "serial":
					requireMethod(method, ["GET"]);
					handleStorySerial(res, options, storyId, url);
					return;
				case "blueprint":
					requireMethod(method, ["GET"]);
					handleStoryBlueprint(res, options, storyId, url);
					return;
				case "entities":
					requireMethod(method, ["GET"]);
					handleEntities(res, options, storyId);
					return;
				case "lore":
					requireMethod(method, ["GET"]);
					handleLore(res, options, storyId);
					return;
				case "proposals":
					if (method === "POST") {
						await handleCreateProposal(req, res, options, storyId);
						return;
					}
					requireMethod(method, ["GET"]);
					handleProposals(res, options, url, storyId);
					return;
				case "openings":
					requireMethod(method, ["GET"]);
					handleOpenings(res, options, url, storyId);
					return;
				case "greetings":
					requireMethod(method, ["GET"]);
					handleGreetings(res, options, storyId);
					return;
				default:
					break;
			}
		}
		if (third === "export" && parts.length === 4 && parts[3] === "wiki-zip") {
			requireMethod(method, ["GET"]);
			handleStoryWikiZipExport(res, options, storyId, url);
			return;
		}
		if (
			handleStoryTemplateExportRoute(res, url, method, options, storyId, parts)
		) {
			return;
		}
		if (
			await handleStoryWikiDiffImportRoute(
				req,
				res,
				method,
				options,
				storyId,
				parts,
			)
		) {
			return;
		}
		if (
			await handleGroupChatRoute(req, res, url, method, options, storyId, parts)
		) {
			return;
		}
		if (handleBranchesRoute(res, method, options, storyId, parts, url)) {
			return;
		}
		if (
			await handleForkStoryRoute(req, res, method, options, storyId, parts, url)
		) {
			return;
		}
		if (
			await handleLedgerBoundsRoute(req, res, method, options, storyId, parts)
		) {
			return;
		}
		if (
			third === "nodes" &&
			parts.length === 5 &&
			parts[3] !== undefined &&
			parts[4] === "retract"
		) {
			requireMethod(method, ["POST"]);
			await handleRetractNode(req, res, options, storyId, parts[3]);
			return;
		}
		if (third === "correct" && parts.length === 4 && parts[3] === "active") {
			requireMethod(method, ["GET"]);
			await handleCorrectActive(req, res, url, options, storyId);
			return;
		}
		if (third === "correct" && parts.length === 4 && parts[3] === "abort") {
			requireMethod(method, ["POST"]);
			await handleCorrectAbort(res, options, storyId, "active");
			return;
		}
		if (
			third === "correct" &&
			parts.length === 5 &&
			parts[4] === "abort" &&
			parts[3] !== undefined
		) {
			requireMethod(method, ["POST"]);
			await handleCorrectAbort(res, options, storyId, parts[3]);
			return;
		}
		if (third === "lore" && parts.length === 4 && parts[3] === "simulate") {
			requireMethod(method, ["POST"]);
			await handleLoreSimulate(req, res, options, storyId);
			return;
		}
		if (third === "regex" && parts.length === 4 && parts[3] === "test") {
			requireMethod(method, ["POST"]);
			await handleStoryRegexTest(req, res, options, storyId);
			return;
		}
		if (third === "greetings" && parts.length === 4 && parts[3] !== undefined) {
			requireMethod(method, ["POST"]);
			handleGreetingUse(res, options, storyId, parts[3]);
			return;
		}
		if (third === "openings" && parts.length === 4 && parts[3] === "generate") {
			requireMethod(method, ["POST"]);
			handleOpeningGenerate(res, options, storyId);
			return;
		}
		if (third === "serial" && parts.length === 4 && parts[3] === "export") {
			requireMethod(method, ["GET"]);
			handleStorySerialExport(res, options, storyId, url);
			return;
		}
		if (third === "blueprint" && parts.length === 4 && parts[3] === "edit") {
			requireMethod(method, ["POST"]);
			await handleStoryBlueprintEdit(req, res, options, storyId);
			return;
		}
		if (
			third === "blueprint" &&
			parts.length === 4 &&
			parts[3] === "versions"
		) {
			requireMethod(method, ["GET"]);
			handleStoryBlueprintVersions(res, options, storyId, url);
			return;
		}
		if (
			third === "blueprint" &&
			parts.length === 4 &&
			parts[3] === "suggestions"
		) {
			await handleBlueprintSuggestions(req, res, method, options, url, storyId);
			return;
		}
		if (
			third === "blueprint" &&
			parts.length === 4 &&
			parts[3] === "deviation"
		) {
			requireMethod(method, ["GET"]);
			handleBlueprintDeviation(res, options, storyId);
			return;
		}
		if (
			third === "openings" &&
			parts.length === 5 &&
			parts[4] === "pick" &&
			parts[3] !== undefined
		) {
			requireMethod(method, ["POST"]);
			handleOpeningPick(res, options, storyId, parts[3]);
			return;
		}
		if (await handleDirectionRoute(req, res, method, options, storyId, parts)) {
			return;
		}
		if (await handleCodexRoute(req, res, method, options, storyId, parts)) {
			return;
		}
		if (handleMemoryViewsRoute(res, url, method, options, storyId, parts)) {
			return;
		}
		if (
			await handleNextStoryRoute(req, res, method, options, storyId, parts, url)
		) {
			return;
		}
		if (third === "director" && parts.length === 4 && parts[3] === "plan") {
			await handleDirectorPlan(req, res, method, options, storyId);
			return;
		}
		if (third === "import-audit") {
			if (parts.length === 3) {
				requireMethod(method, ["GET"]);
				handleImportAudit(res, options, storyId);
				return;
			}
			if (parts.length === 4 && parts[3] === "suggestions") {
				requireMethod(method, ["POST"]);
				handleImportAuditSuggestions(res, options, storyId);
				return;
			}
			if (parts.length === 4 && parts[3] === "memory") {
				requireMethod(method, ["POST"]);
				handleImportAuditMemoryConvert(res, options, storyId);
				return;
			}
			if (
				parts.length === 6 &&
				parts[3] === "entries" &&
				parts[4] !== undefined &&
				parts[5] === "memory"
			) {
				requireMethod(method, ["PUT"]);
				await handleImportAuditEntryMemory(
					req,
					res,
					options,
					storyId,
					parts[4],
				);
				return;
			}
			if (
				parts.length === 5 &&
				parts[3] === "entries" &&
				parts[4] !== undefined
			) {
				requireMethod(method, ["PATCH"]);
				await handleImportAuditEntryUpdate(
					req,
					res,
					options,
					storyId,
					parts[4],
				);
				return;
			}
		}
	}
	if (first === "channels") {
		if (await dispatchChannelsRoute(req, res, method, parts, options)) {
			return;
		}
	}
	if (first === "proposals" && second !== undefined && parts.length === 3) {
		const action = third;
		if (isProposalDecisionAction(action)) {
			requireMethod(method, ["POST"]);
			await handleProposalDecision(res, options, second, action);
			return;
		}
	}
	if (
		first === "blueprint-suggestions" &&
		second !== undefined &&
		parts.length === 3 &&
		(third === "accept" || third === "reject")
	) {
		requireMethod(method, ["POST"]);
		await handleBlueprintSuggestionDecision(req, res, options, second, third);
		return;
	}
	if (first === "nodes" && second !== undefined && parts.length === 3) {
		const nodeId = second;
		switch (third) {
			case "swipe":
				requireMethod(method, ["POST"]);
				await handleNodeText(req, res, options, nodeId, "swipe");
				return;
			case "edit":
				requireMethod(method, ["POST"]);
				await handleNodeText(req, res, options, nodeId, "edit");
				return;
			case "choice":
				requireMethod(method, ["POST"]);
				await handleNodeChoice(req, res, options, nodeId);
				return;
			case "correct":
				requireMethod(method, ["POST"]);
				await handleNodeCorrect(req, res, options, nodeId);
				return;
			case "scene-control":
				requireMethod(method, ["POST"]);
				await handleSceneControl(req, res, options, nodeId);
				return;
			case "regenerate":
				requireMethod(method, ["POST"]);
				await handleRegenerate(req, res, options, nodeId);
				return;
			case "retry":
				requireMethod(method, ["POST"]);
				await handleRetry(req, res, options, nodeId);
				return;
			case "candidates":
				requireMethod(method, ["GET"]);
				handleNodeCandidates(res, options, url, nodeId);
				return;
			case "trace":
				requireMethod(method, ["GET"]);
				handleNodeTrace(res, options, nodeId);
				return;
			case "context-detail":
				requireMethod(method, ["GET"]);
				handleNodeContextDetail(res, options, nodeId);
				return;
			case "run":
				requireMethod(method, ["GET"]);
				handleNodeRun(res, options, nodeId);
				return;
			case "ledger":
				requireMethod(method, ["GET"]);
				handleNodeLedger(res, options, nodeId);
				return;
			case "events":
				requireMethod(method, ["GET"]);
				handleNodeEvents(res, options, url, nodeId);
				return;
			case "compressions":
				requireMethod(method, ["GET"]);
				handleNodeCompressions(res, options, nodeId);
				return;
			case "director":
				requireMethod(method, ["GET"]);
				handleNodeDirector(res, options, nodeId);
				return;
			case "actions":
				requireMethod(method, ["GET"]);
				handleNodeActions(res, options, nodeId);
				return;
			default:
				break;
		}
	}
	if (
		first === "nodes" &&
		second !== undefined &&
		third === "correct" &&
		parts.length === 4
	) {
		const node = requireNode(options.store, second);
		if (parts[3] === "active") {
			requireMethod(method, ["GET"]);
			await handleCorrectActive(req, res, url, options, node.storyId, node.id);
			return;
		}
		if (parts[3] === "abort") {
			requireMethod(method, ["POST"]);
			await handleCorrectAbort(res, options, node.storyId, "active");
			return;
		}
	}
	if (first === "clues" && second !== undefined && parts.length === 3) {
		if (third === "fulfill") {
			requireMethod(method, ["POST"]);
			await handleClueFulfill(req, res, options, second);
			return;
		}
	}
	if (first === "templates") {
		if (second === undefined) {
			await handleTemplates(req, res, method, options);
			return;
		}
		if (third === undefined) {
			await handleTemplate(req, res, method, options, second);
			return;
		}
	}
	if (await handleRpActionsRoute(req, res, url, method, parts, options)) {
		return;
	}
	throw new HttpError(404, "not_found", "没有这个接口");
}
