import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type AssistantDocsIndex,
	type AssistantSearchClient,
	type BackgroundJobRegistry,
	type HostExtensions,
	type ImagesConfig,
	type LlmChannel,
	type LlmChannelConfig,
	type StoryStore,
	readStoryFeatureView,
} from "@dramaticer/core";
import {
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
import { HttpError, sendJson } from "./http.js";
import { type MaintenanceState, handleBackupRoute } from "./routes-backup.js";
import {
	applyChannelsActionPayload,
	handleChannelKey,
	handleChannelModelList,
	handleChannelProbe,
	handleChannels,
	readAssistantChannelsSnapshot,
} from "./routes-channels.js";
import {
	handleCreateFromChat,
	handleExportChat,
} from "./routes-chat-transfer.js";
import { handleCodexRoute } from "./routes-codex.js";
import { pathSegments, requireMethod, requireStory } from "./routes-common.js";
import { handleDirectionRoute } from "./routes-direction.js";
import {
	handleImageDelete,
	handleImageFile,
	handleImageProviders,
	handleImageRedraw,
	handleImageRetry,
	handleImageWorkflowDelete,
	handleImageWorkflowDetect,
	handleImageWorkflowImport,
	handleImageWorkflows,
	handleNodeImageList,
	handleNodeImages,
	handleNodeOrganizeImages,
	handleNovelAiTemplateSave,
	handleStoryCover,
	handleStoryImageImport,
	handleStoryImageOrganizerEntries,
	handleStoryImageOrganizerRules,
	handleStoryImageOrganizerRulesSave,
	handleStoryImageTags,
	handleStoryImageTagsSave,
	handleStoryOutfits,
	handleStoryOutfitsSave,
	handleStoryPortrait,
	handleStoryVisualProfilesSave,
} from "./routes-media.js";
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
import {
	handleStoryRender,
	handleStorySandboxRoute,
} from "./routes-sandbox.js";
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
	handleStoryVisualProfiles,
	handleStoryVisualProfilesGenerate,
	handleTemplate,
	handleTemplates,
} from "./routes-setup.js";
import {
	handleClueFulfill,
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
	handleStoryClues,
	handleStorySerial,
	handleStorySerialExport,
	handleTree,
} from "./routes-stories.js";
import {
	handleNodeCorrect,
	handleRegenerate,
	handleRetry,
	handleSceneControl,
	handleTurnSteering,
	handleTurns,
} from "./routes-turns.js";
import type { StoryRuntimeManager } from "./runtime.js";
import type { SandboxAssetsContext } from "./sandbox-assets.js";
import type { TurnCoordinator, TurnRunRegistry } from "./turns.js";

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
	readonly docsIndex: AssistantDocsIndex;
	readonly assistantSearch: AssistantSearchClient | null;
	readonly turns: TurnCoordinator;
	readonly runs: TurnRunRegistry;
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
	/** 生图配置文件的路径；没有配置时 provider 列表为空。 */
	readonly imagesPath: string | null;
	readonly imagesEnv: Readonly<Record<string, string | undefined>>;
	readonly imagesConfig: ImagesConfig;
	/** 生成文件目录；媒体接口只在这里读取。 */
	readonly imagesMediaDir: string;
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
			docsIndex: options.docsIndex,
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
			now: options.now,
			log: options.log,
		});
		return;
	}
	const parts = pathSegments(url.pathname);
	const [first, second, third] = parts;
	if (await handleBackupRoute(req, res, url, method, options, parts)) {
		return;
	}
	if (first === "personas") {
		await handlePersonasRoute(req, res, method, options, parts);
		return;
	}
	if (first === "plugins" && second === "global" && parts.length === 2) {
		await handleGlobalPluginsRoute(req, res, method, options);
		return;
	}
	for (const extension of options.routeExtensions ?? []) {
		if (await extension.handle({ req, res, url, method, parts })) {
			return;
		}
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
		const storyId = second;
		if (third === undefined) {
			await handleStory(req, res, method, options, storyId);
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
		if (third === "media" && parts.length === 4 && parts[3] === "cover") {
			requireMethod(method, ["GET"]);
			await handleStoryCover(res, options, storyId);
			return;
		}
		if (
			third === "media" &&
			parts.length === 5 &&
			parts[3] === "portrait" &&
			parts[4] !== undefined
		) {
			requireMethod(method, ["GET"]);
			await handleStoryPortrait(res, options, storyId, parts[4]);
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
				case "export-pack":
					requireMethod(method, ["GET"]);
					handleExportStoryPack(res, options, storyId);
					return;
				case "export-chat":
					requireMethod(method, ["GET"]);
					handleExportChat(res, options, storyId);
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
				case "visual-profiles":
					if (method === "PUT") {
						await handleStoryVisualProfilesSave(req, res, options, storyId);
						return;
					}
					requireMethod(method, ["GET"]);
					handleStoryVisualProfiles(res, options, storyId);
					return;
				case "outfits":
					if (method === "PUT") {
						await handleStoryOutfitsSave(req, res, options, storyId);
						return;
					}
					requireMethod(method, ["GET"]);
					handleStoryOutfits(res, options, storyId);
					return;
				case "image-tags":
					if (method === "PUT") {
						await handleStoryImageTagsSave(req, res, options, storyId);
						return;
					}
					requireMethod(method, ["GET"]);
					handleStoryImageTags(res, options, storyId);
					return;
				default:
					break;
			}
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
		if (
			third === "visual-profiles" &&
			parts.length === 4 &&
			parts[3] === "generate"
		) {
			requireMethod(method, ["POST"]);
			handleStoryVisualProfilesGenerate(res, options, storyId);
			return;
		}
		if (third === "images" && parts.length === 4 && parts[3] === "import-st") {
			requireMethod(method, ["POST"]);
			await handleStoryImageImport(req, res, options, storyId);
			return;
		}
		if (
			third === "image-organizer" &&
			parts.length === 4 &&
			parts[3] === "entries"
		) {
			requireMethod(method, ["GET"]);
			handleStoryImageOrganizerEntries(res, options, storyId);
			return;
		}
		if (
			third === "image-organizer" &&
			parts.length === 4 &&
			parts[3] === "rules"
		) {
			if (method === "PUT") {
				await handleStoryImageOrganizerRulesSave(req, res, options, storyId);
				return;
			}
			requireMethod(method, ["GET"]);
			handleStoryImageOrganizerRules(res, options, storyId);
			return;
		}
		if (
			third === "nodes" &&
			parts.length === 5 &&
			parts[4] === "organize-images"
		) {
			requireMethod(method, ["POST"]);
			handleNodeOrganizeImages(res, options, storyId, parts[3] as string);
			return;
		}
		if (await handleDirectionRoute(req, res, method, options, storyId, parts)) {
			return;
		}
		if (await handleCodexRoute(req, res, method, options, storyId, parts)) {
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
		if (second === undefined && parts.length === 1) {
			await handleChannels(req, res, method, options);
			return;
		}
		if (second === "probe" && parts.length === 2) {
			requireMethod(method, ["POST"]);
			await handleChannelProbe(req, res, options);
			return;
		}
		if (second === "keys" && parts.length === 2) {
			requireMethod(method, ["POST"]);
			await handleChannelKey(req, res, options);
			return;
		}
		if (second === "models" && parts.length === 2) {
			requireMethod(method, ["POST"]);
			await handleChannelModelList(req, res, options);
			return;
		}
	}
	if (first === "images") {
		if (second === "providers" && parts.length === 2) {
			requireMethod(method, ["GET"]);
			await handleImageProviders(res, options);
			return;
		}
		if (second === "workflows") {
			if (parts.length === 2) {
				requireMethod(method, ["GET"]);
				handleImageWorkflows(res, options);
				return;
			}
			if (parts.length === 3 && third === "detect") {
				requireMethod(method, ["POST"]);
				await handleImageWorkflowDetect(req, res, options);
				return;
			}
			if (parts.length === 3 && third === "novelai") {
				requireMethod(method, ["POST"]);
				await handleNovelAiTemplateSave(req, res, options);
				return;
			}
			if (parts.length === 3 && third === "import") {
				requireMethod(method, ["POST"]);
				await handleImageWorkflowImport(req, res, options);
				return;
			}
			if (parts.length === 3) {
				requireMethod(method, ["DELETE"]);
				handleImageWorkflowDelete(res, options, third);
				return;
			}
		}
		if (parts.length === 3 && third === "retry") {
			requireMethod(method, ["POST"]);
			handleImageRetry(res, options, second);
			return;
		}
		if (parts.length === 3 && third === "redraw") {
			requireMethod(method, ["POST"]);
			await handleImageRedraw(req, res, options, second);
			return;
		}
		if (
			parts.length === 2 &&
			second !== "providers" &&
			second !== "workflows"
		) {
			requireMethod(method, ["DELETE"]);
			await handleImageDelete(res, options, second);
			return;
		}
		if (parts.length === 3 && third === "file") {
			requireMethod(method, ["GET"]);
			await handleImageFile(res, options, second);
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
			case "images":
				requireMethod(method, ["GET", "POST"]);
				if (method === "GET") {
					handleNodeImageList(res, options, nodeId);
					return;
				}
				await handleNodeImages(req, res, options, nodeId);
				return;
			default:
				break;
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
	throw new HttpError(404, "not_found", "没有这个接口");
}
