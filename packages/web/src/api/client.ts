import type {
	BlueprintSuggestionStatus,
	CharacterOutfit,
	CharacterVisualProfile,
	ImageReplacementRule,
	NodeImageRecord,
	TagLibraryEntry,
	WritingEntry,
} from "@dramaticer/core";
import {
	API_ERROR_CODES,
	type ApiErrorBody,
	type ApiErrorResponse,
	type BlueprintSuggestionAcceptRequest,
	type BlueprintSuggestionAcceptResult,
	type BlueprintSuggestionRejectResult,
	type CanonBookDetailView,
	type CanonBookView,
	type CanonBooksView,
	type CanonChapterDetailView,
	type CanonChapterExtractRequest,
	type CanonChapterRecord,
	type CanonChapterUpdateRequest,
	type CanonCompiledView,
	type CanonEstimateView,
	type CanonEventEditRequest,
	type CanonEventRollbackRequest,
	type CanonExtractionOverviewView,
	type CanonExtractionView,
	type CanonPackageView,
	type ChannelProbeRequest,
	type ChannelProbeResult,
	type ChannelsUpdateRequest,
	type ChannelsView,
	type ContextReinjectQueueView,
	type ContextReinjectRequest,
	type ContextTemplateRecord,
	type CreateContextTemplateRequest,
	type CreateStoryFromCardRequest,
	type CreateStoryRequest,
	type DirectionEditRequest,
	type DirectionEditResult,
	type DirectionView,
	type ExportChatResult,
	type FulfillClueRequest,
	type FulfillClueResult,
	type ImageProvidersView,
	type ImageWorkflowDetectRequest,
	type ImageWorkflowDetectionView,
	type ImageWorkflowImportRequest,
	type ImageWorkflowView,
	type ImageWorkflowsView,
	type ImportAuditEntryKindUpdateRequest,
	type ImportAuditEntryKindUpdateResult,
	type ImportAuditEntryMemoryUpdateRequest,
	type ImportAuditEntryMemoryUpdateResult,
	type ImportAuditMemoryConvertResult,
	type ImportAuditReportView,
	type ImportCanonBookRequest,
	type ImportCanonBookResult,
	type ImportCanonPackageRequest,
	type ImportCanonPackageResult,
	type ImportChatRequest,
	type ImportChatResult,
	type ImportStoryRequest,
	type ImportStoryResult,
	type NodeActionResult,
	type NodeActionsView,
	type NodeCandidatesView,
	type NodeChoiceRequest,
	type NodeChoiceResult,
	type NodeCompressionsView,
	type NodeContextDetailView,
	type NodeCorrectRequest,
	type NodeCorrectResult,
	type NodeDirectorView,
	type NodeEventsView,
	type NodeImage,
	type NodeImageDeleteResult,
	type NodeImageRedrawRequest,
	type NodeImagesView,
	type NodeLedgerView,
	type NodeRegenerateRequest,
	type NodeRetryRequest,
	type NodeRunView,
	type NodeTextRequest,
	type ProposalDecisionAction,
	type ProposalDecisionResult,
	type RecordSandboxRejectionRequest,
	SSE_EVENT_NAMES,
	type SandboxRejectionView,
	type SandboxRejectionsView,
	type SandboxStateQueryView,
	type SandboxStateWriteRequest,
	type SandboxStateWriteResult,
	type SceneControlRequest,
	type SceneControlResult,
	type SetHeadRequest,
	type SseEvent,
	type StartCanonStoryRequest,
	type StartCanonStoryResult,
	type StoryBlueprintDeviationView,
	type StoryBlueprintEditRequest,
	type StoryBlueprintEditResult,
	type StoryBlueprintSuggestionCreateRequest,
	type StoryBlueprintSuggestionCreateResult,
	type StoryBlueprintSuggestionsView,
	type StoryBlueprintVersionsView,
	type StoryBlueprintView,
	type StoryBookExport,
	type StoryCanonCursorRequest,
	type StoryCanonPageView,
	type StoryCanonSettingsRequest,
	type StoryCanonView,
	type StoryCharacterOutfitsView,
	type StoryCluesView,
	type StoryDirectorPlanRequest,
	type StoryDirectorPlanView,
	type StoryEntitiesView,
	type StoryFeatureView,
	type StoryGreetingUseResult,
	type StoryGreetingsView,
	type StoryImageImportRequest,
	type StoryImageImportResult,
	type StoryImageOrganizeResult,
	type StoryImageOrganizerEntriesView,
	type StoryImageOrganizerRulesView,
	type StoryJobsView,
	type StoryLoreView,
	type StoryOpeningGenerateResult,
	type StoryOpeningPickResult,
	type StoryOpeningsView,
	type StoryPath,
	type StoryProposalCreateRequest,
	type StoryProposalCreateResult,
	type StoryProposalsView,
	type StoryRenderView,
	type StorySandboxView,
	type StorySerialView,
	type StorySettings,
	type StorySettingsUpdate,
	type StoryTagLibraryView,
	type StoryTemplateView,
	type StoryTree,
	type StoryView,
	type StoryVisualProfileGenerateResult,
	type StoryVisualProfilesView,
	type TurnCompletedPayload,
	type TurnRequest,
	type TurnSteeringRequest,
	type UpdateContextTemplateRequest,
	type UpdateStoryRequest,
} from "@dramaticer/protocol";
import { parseSseStream } from "./sse";

export interface HealthView {
	readonly status: string;
	readonly version: string;
	readonly schemaVersion: number;
}

export interface StoryPathOptions {
	readonly nodeId?: string;
	readonly limit?: number;
	readonly before?: string;
}

export interface NodeEventsOptions {
	readonly limit?: number;
	readonly offset?: number;
}

export interface NodeCandidatesOptions {
	readonly offset?: number;
	readonly limit?: number;
	readonly includeContent?: boolean;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
	/** 默认同源；测试与独立部署时可以指向别的地址。 */
	readonly baseUrl?: string;
	readonly fetch?: FetchLike;
}

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: ApiErrorBody,
	) {
		super(body.message);
		this.name = "ApiError";
	}
}

export function isCasConflictApiError(error: unknown): boolean {
	if (!(error instanceof ApiError) || error.status !== 409) return false;
	const details = error.body.details;
	return (
		typeof details === "object" &&
		details !== null &&
		(details as { readonly code?: unknown }).code === "CAS_CONFLICT"
	);
}

/** 浏览器 fetch 要绑定 window，自己包一层可以安全地当值传递。 */
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export class ApiClient {
	private readonly baseUrl: string;
	private readonly fetchImpl: FetchLike;

	constructor(options: ApiClientOptions = {}) {
		this.baseUrl = options.baseUrl ?? "";
		this.fetchImpl = options.fetch ?? defaultFetch;
	}

	async health(): Promise<HealthView> {
		return this.json<HealthView>("GET", "/api/health");
	}

	async login(password: string): Promise<void> {
		await this.send("POST", "/api/login", { password });
	}

	async listStories(options?: {
		readonly archived?: "active" | "archived" | "all";
	}): Promise<readonly StoryView[]> {
		const query = new URLSearchParams();
		if (options?.archived !== undefined) {
			query.set("archived", options.archived);
		}
		return this.json<readonly StoryView[]>(
			"GET",
			`/api/stories${queryText(query)}`,
		);
	}

	async createStory(request: CreateStoryRequest): Promise<StoryView> {
		return this.json<StoryView>("POST", "/api/stories", request);
	}

	async createStoryFromCard(
		request: CreateStoryFromCardRequest,
	): Promise<ImportStoryResult> {
		return this.json<ImportStoryResult>(
			"POST",
			"/api/stories/from-card",
			request,
		);
	}

	async importChat(request: ImportChatRequest): Promise<ImportChatResult> {
		return this.json<ImportChatResult>(
			"POST",
			"/api/stories/from-chat",
			request,
		);
	}

	async exportChat(storyId: string): Promise<ExportChatResult> {
		return this.json<ExportChatResult>(
			"GET",
			`${storyPath(storyId)}/export-chat`,
		);
	}

	async restoreStory(storyId: string): Promise<StoryView> {
		return this.json<StoryView>("POST", `${storyPath(storyId)}/restore`);
	}

	async getStory(storyId: string): Promise<StoryView> {
		return this.json<StoryView>("GET", storyPath(storyId));
	}

	/** 封面图地址；没有卡面图时服务端返回按标题生成的占位图。 */
	storyCoverUrl(storyId: string): string {
		return `${this.baseUrl}/api/stories/${encodeURIComponent(storyId)}/media/cover`;
	}

	/** 人物立绘地址；没有立绘时返回 404，调用方按加载失败处理。 */
	storyPortraitUrl(storyId: string, name: string): string {
		return `${this.baseUrl}/api/stories/${encodeURIComponent(storyId)}/media/portrait/${encodeURIComponent(name)}`;
	}

	async updateStory(
		storyId: string,
		request: UpdateStoryRequest,
	): Promise<StoryView> {
		return this.json<StoryView>("PATCH", storyPath(storyId), request);
	}

	async deleteStory(storyId: string): Promise<{ readonly archived: boolean }> {
		return this.json<{ readonly archived: boolean }>(
			"DELETE",
			storyPath(storyId),
		);
	}

	async importCard(
		storyId: string,
		request: ImportStoryRequest,
	): Promise<ImportStoryResult> {
		return this.json<ImportStoryResult>(
			"POST",
			`${storyPath(storyId)}/import`,
			request,
		);
	}

	async getImportAudit(storyId: string): Promise<ImportAuditReportView> {
		return this.json<ImportAuditReportView>(
			"GET",
			`${storyPath(storyId)}/import-audit`,
		);
	}

	async updateImportAuditEntry(
		storyId: string,
		source: string,
		request: ImportAuditEntryKindUpdateRequest,
	): Promise<ImportAuditEntryKindUpdateResult> {
		return this.json<ImportAuditEntryKindUpdateResult>(
			"PATCH",
			`${storyPath(storyId)}/import-audit/entries/${encodeURIComponent(source)}`,
			request,
		);
	}

	async updateImportAuditEntryMemory(
		storyId: string,
		source: string,
		request: ImportAuditEntryMemoryUpdateRequest,
	): Promise<ImportAuditEntryMemoryUpdateResult> {
		return this.json<ImportAuditEntryMemoryUpdateResult>(
			"PUT",
			`${storyPath(storyId)}/import-audit/entries/${encodeURIComponent(source)}/memory`,
			request,
		);
	}

	async convertImportAuditMemory(
		storyId: string,
	): Promise<ImportAuditMemoryConvertResult> {
		return this.json<ImportAuditMemoryConvertResult>(
			"POST",
			`${storyPath(storyId)}/import-audit/memory`,
		);
	}

	async getJobs(storyId: string): Promise<StoryJobsView> {
		return this.json<StoryJobsView>("GET", `${storyPath(storyId)}/jobs`);
	}

	async getTree(storyId: string): Promise<StoryTree> {
		return this.json<StoryTree>("GET", `${storyPath(storyId)}/tree`);
	}

	async getPath(
		storyId: string,
		options: StoryPathOptions = {},
	): Promise<StoryPath> {
		const query = new URLSearchParams();
		if (options.nodeId !== undefined) query.set("nodeId", options.nodeId);
		if (options.limit !== undefined) query.set("limit", String(options.limit));
		if (options.before !== undefined) query.set("before", options.before);
		return this.json<StoryPath>(
			"GET",
			`${storyPath(storyId)}/path${queryText(query)}`,
		);
	}

	async setHead(
		storyId: string,
		nodeId: string,
		cas?: {
			readonly expectedHeadId?: string | null;
			readonly expectedRevision?: number;
		},
	): Promise<StoryPath> {
		const request: SetHeadRequest = { nodeId, ...cas };
		return this.json<StoryPath>("POST", `${storyPath(storyId)}/head`, request);
	}

	async getSettings(storyId: string): Promise<StorySettings> {
		return this.json<StorySettings>("GET", `${storyPath(storyId)}/settings`);
	}

	async updateSettings(
		storyId: string,
		update: StorySettingsUpdate,
	): Promise<StorySettings> {
		return this.json<StorySettings>(
			"PUT",
			`${storyPath(storyId)}/settings`,
			update,
		);
	}

	async getStorySandbox(storyId: string): Promise<StorySandboxView> {
		return this.json<StorySandboxView>("GET", `${storyPath(storyId)}/sandbox`);
	}

	async updateSandboxDomain(
		storyId: string,
		domain: string,
		allowed: boolean,
	): Promise<StorySandboxView> {
		return this.json<StorySandboxView>(
			"POST",
			`${storyPath(storyId)}/sandbox/domains`,
			{ domain, allowed },
		);
	}

	async setFloorRendererEnabled(
		storyId: string,
		id: string,
		enabled: boolean,
	): Promise<StorySandboxView> {
		return this.json<StorySandboxView>(
			"POST",
			`${storyPath(storyId)}/sandbox/renderers/${encodeURIComponent(id)}`,
			{ enabled },
		);
	}

	async installFloorRenderer(
		storyId: string,
		plugin: unknown,
	): Promise<StorySandboxView> {
		return this.json<StorySandboxView>(
			"POST",
			`${storyPath(storyId)}/sandbox/renderers`,
			{ plugin },
		);
	}

	async renderFloors(
		storyId: string,
		nodeIds: readonly string[],
	): Promise<StoryRenderView> {
		return this.json<StoryRenderView>("POST", `${storyPath(storyId)}/render`, {
			nodeIds,
		});
	}

	async getSandboxRejections(storyId: string): Promise<SandboxRejectionsView> {
		return this.json<SandboxRejectionsView>(
			"GET",
			`${storyPath(storyId)}/sandbox/rejections`,
		);
	}

	async recordSandboxRejection(
		storyId: string,
		request: RecordSandboxRejectionRequest,
	): Promise<SandboxRejectionView> {
		return this.json<SandboxRejectionView>(
			"POST",
			`${storyPath(storyId)}/sandbox/rejections`,
			request,
		);
	}

	async readSandboxState(
		storyId: string,
		nodeId: string,
		path: readonly string[],
	): Promise<SandboxStateQueryView> {
		const query = new URLSearchParams({ nodeId });
		if (path.length > 0) query.set("path", JSON.stringify(path));
		return this.json<SandboxStateQueryView>(
			"GET",
			`${storyPath(storyId)}/sandbox/state?${query.toString()}`,
		);
	}

	async writeSandboxState(
		storyId: string,
		request: SandboxStateWriteRequest,
	): Promise<SandboxStateWriteResult> {
		return this.json<SandboxStateWriteResult>(
			"POST",
			`${storyPath(storyId)}/sandbox/state`,
			request,
		);
	}

	async getStoryTemplate(storyId: string): Promise<StoryTemplateView> {
		return this.json<StoryTemplateView>(
			"GET",
			`${storyPath(storyId)}/template`,
		);
	}

	async listTemplates(): Promise<readonly ContextTemplateRecord[]> {
		return this.json<readonly ContextTemplateRecord[]>("GET", "/api/templates");
	}

	async createTemplate(
		request: CreateContextTemplateRequest,
	): Promise<ContextTemplateRecord> {
		return this.json<ContextTemplateRecord>("POST", "/api/templates", request);
	}

	async getTemplate(templateId: string): Promise<ContextTemplateRecord> {
		return this.json<ContextTemplateRecord>(
			"GET",
			`/api/templates/${encodeURIComponent(templateId)}`,
		);
	}

	async updateTemplate(
		templateId: string,
		request: UpdateContextTemplateRequest,
	): Promise<ContextTemplateRecord> {
		return this.json<ContextTemplateRecord>(
			"PUT",
			`/api/templates/${encodeURIComponent(templateId)}`,
			request,
		);
	}

	async deleteTemplate(templateId: string): Promise<void> {
		await this.send(
			"DELETE",
			`/api/templates/${encodeURIComponent(templateId)}`,
		);
	}

	async listCanonBooks(): Promise<readonly CanonBookView[]> {
		const view = await this.json<CanonBooksView>("GET", "/api/canon/books");
		return view.books;
	}

	async importCanonBook(
		request: ImportCanonBookRequest,
	): Promise<ImportCanonBookResult> {
		return this.json<ImportCanonBookResult>(
			"POST",
			"/api/canon/books",
			request,
		);
	}

	async getCanonBook(bookId: string): Promise<CanonBookDetailView> {
		return this.json<CanonBookDetailView>("GET", canonBookPath(bookId));
	}

	async getCanonChapter(
		bookId: string,
		chapterId: string,
	): Promise<CanonChapterRecord> {
		const view = await this.json<CanonChapterDetailView>(
			"GET",
			`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}`,
		);
		return view.chapter;
	}

	async updateCanonChapter(
		bookId: string,
		chapterId: string,
		request: CanonChapterUpdateRequest,
	): Promise<CanonChapterRecord> {
		const view = await this.json<CanonChapterDetailView>(
			"PATCH",
			`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}`,
			request,
		);
		return view.chapter;
	}

	async mergeCanonChapter(
		bookId: string,
		chapterId: string,
	): Promise<CanonBookDetailView> {
		return this.json<CanonBookDetailView>(
			"POST",
			`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}/merge-next`,
		);
	}

	async splitCanonChapter(
		bookId: string,
		chapterId: string,
		paragraphIndex: number,
	): Promise<CanonBookDetailView> {
		return this.json<CanonBookDetailView>(
			"POST",
			`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}/split`,
			{ paragraphIndex },
		);
	}

	async deleteCanonBook(bookId: string): Promise<void> {
		await this.send("DELETE", canonBookPath(bookId));
	}

	async getCanonEstimate(bookId: string): Promise<CanonEstimateView> {
		return this.json<CanonEstimateView>(
			"GET",
			`${canonBookPath(bookId)}/estimate`,
		);
	}

	async getCanonExtraction(
		bookId: string,
		chapterId?: string,
	): Promise<CanonExtractionView> {
		const query = new URLSearchParams();
		if (chapterId !== undefined) query.set("chapterId", chapterId);
		return this.json<CanonExtractionView>(
			"GET",
			`${canonBookPath(bookId)}/extract${queryText(query)}`,
		);
	}

	async startCanonExtraction(bookId: string): Promise<CanonExtractionView> {
		return this.json<CanonExtractionView>(
			"POST",
			`${canonBookPath(bookId)}/extract/start`,
		);
	}

	async pauseCanonExtraction(bookId: string): Promise<CanonExtractionView> {
		return this.json<CanonExtractionView>(
			"POST",
			`${canonBookPath(bookId)}/extract/pause`,
		);
	}

	async reextractCanonChapter(
		bookId: string,
		chapterId: string,
		request: CanonChapterExtractRequest,
	): Promise<CanonExtractionView> {
		return this.json<CanonExtractionView>(
			"POST",
			`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}/extract`,
			request,
		);
	}

	async getCanonExtractionOverview(): Promise<CanonExtractionOverviewView> {
		return this.json<CanonExtractionOverviewView>("GET", "/api/canon/extract");
	}

	/** 全书汇编：合并别名、排时间线、生成实体页；后台跑。 */
	async compileCanonBook(bookId: string): Promise<CanonCompiledView> {
		return this.json<CanonCompiledView>(
			"POST",
			`${canonBookPath(bookId)}/compile`,
		);
	}

	async getCanonCompiled(
		bookId: string,
		upToChapter?: number,
	): Promise<CanonCompiledView> {
		const query = new URLSearchParams();
		if (upToChapter !== undefined) {
			query.set("upToChapter", String(upToChapter));
		}
		return this.json<CanonCompiledView>(
			"GET",
			`${canonBookPath(bookId)}/compiled${queryText(query)}`,
		);
	}

	async exportCanonPackage(
		bookId: string,
		includeText: boolean,
	): Promise<CanonPackageView> {
		const query = new URLSearchParams({
			includeText: includeText ? "1" : "0",
		});
		return this.json<CanonPackageView>(
			"GET",
			`${canonBookPath(bookId)}/export${queryText(query)}`,
		);
	}

	async importCanonPackage(
		request: ImportCanonPackageRequest,
	): Promise<ImportCanonPackageResult> {
		return this.json<ImportCanonPackageResult>(
			"POST",
			"/api/canon/packages/import",
			request,
		);
	}

	/** 一步建故事并装原著；可选叠加一张角色卡提供文风与规则。 */
	async startCanonStory(
		request: StartCanonStoryRequest,
	): Promise<StartCanonStoryResult> {
		return this.json<StartCanonStoryResult>(
			"POST",
			"/api/canon/start-story",
			request,
		);
	}

	async getStoryCanon(storyId: string): Promise<StoryCanonView> {
		return this.json<StoryCanonView>("GET", `${storyPath(storyId)}/canon`);
	}

	async getStoryCanonPage(storyId: string): Promise<StoryCanonPageView> {
		return this.json<StoryCanonPageView>(
			"GET",
			`${storyPath(storyId)}/canon/page`,
		);
	}

	async editCanonEvent(
		storyId: string,
		eventId: number,
		request: CanonEventEditRequest,
	): Promise<StoryCanonPageView> {
		return this.json<StoryCanonPageView>(
			"POST",
			`${storyPath(storyId)}/canon/events/${eventId}/edit`,
			request,
		);
	}

	async rollbackCanonEvent(
		storyId: string,
		eventId: number,
		request: CanonEventRollbackRequest,
	): Promise<StoryCanonPageView> {
		return this.json<StoryCanonPageView>(
			"POST",
			`${storyPath(storyId)}/canon/events/${eventId}/rollback`,
			request,
		);
	}

	async updateStoryCanonSettings(
		storyId: string,
		request: StoryCanonSettingsRequest,
	): Promise<StoryCanonView> {
		return this.json<StoryCanonView>(
			"PATCH",
			`${storyPath(storyId)}/canon/settings`,
			request,
		);
	}

	async startCanonFromHere(
		storyId: string,
		request: StoryCanonCursorRequest,
	): Promise<{ readonly canon: StoryCanonView }> {
		return this.json<{ readonly canon: StoryCanonView }>(
			"POST",
			`${storyPath(storyId)}/canon/cursor`,
			request,
		);
	}

	async advanceCanon(storyId: string, count: number): Promise<StoryCanonView> {
		return this.json<StoryCanonView>(
			"POST",
			`${storyPath(storyId)}/canon/advance`,
			{ count },
		);
	}

	async getClues(storyId: string): Promise<StoryCluesView> {
		return this.json<StoryCluesView>("GET", `${storyPath(storyId)}/clues`);
	}

	async getSerial(storyId: string, nodeId?: string): Promise<StorySerialView> {
		const query = new URLSearchParams();
		if (nodeId !== undefined) query.set("nodeId", nodeId);
		return this.json<StorySerialView>(
			"GET",
			`${storyPath(storyId)}/serial${queryText(query)}`,
		);
	}

	async exportBook(storyId: string, nodeId?: string): Promise<StoryBookExport> {
		const query = new URLSearchParams();
		if (nodeId !== undefined) query.set("nodeId", nodeId);
		return this.json<StoryBookExport>(
			"GET",
			`${storyPath(storyId)}/serial/export${queryText(query)}`,
		);
	}

	async requestBlueprintSuggestions(
		storyId: string,
		request: StoryBlueprintSuggestionCreateRequest,
	): Promise<StoryBlueprintSuggestionCreateResult> {
		return this.json<StoryBlueprintSuggestionCreateResult>(
			"POST",
			`${storyPath(storyId)}/blueprint/suggestions`,
			request,
		);
	}

	async getBlueprintSuggestions(
		storyId: string,
		status?: BlueprintSuggestionStatus | "all",
	): Promise<StoryBlueprintSuggestionsView> {
		const query = new URLSearchParams();
		if (status !== undefined) query.set("status", status);
		return this.json<StoryBlueprintSuggestionsView>(
			"GET",
			`${storyPath(storyId)}/blueprint/suggestions${queryText(query)}`,
		);
	}

	async getBlueprintDeviation(
		storyId: string,
	): Promise<StoryBlueprintDeviationView> {
		return this.json<StoryBlueprintDeviationView>(
			"GET",
			`${storyPath(storyId)}/blueprint/deviation`,
		);
	}

	async getStoryBlueprint(
		storyId: string,
		nodeId?: string,
	): Promise<StoryBlueprintView> {
		const query = new URLSearchParams();
		if (nodeId !== undefined) query.set("nodeId", nodeId);
		return this.json<StoryBlueprintView>(
			"GET",
			`${storyPath(storyId)}/blueprint${queryText(query)}`,
		);
	}

	async getDirection(storyId: string): Promise<DirectionView> {
		return this.json<DirectionView>("GET", `${storyPath(storyId)}/direction`);
	}

	async editDirection(
		storyId: string,
		request: DirectionEditRequest,
	): Promise<DirectionEditResult> {
		return this.json<DirectionEditResult>(
			"POST",
			`${storyPath(storyId)}/direction/edit`,
			request,
		);
	}

	async editStoryBlueprint(
		storyId: string,
		request: StoryBlueprintEditRequest,
	): Promise<StoryBlueprintEditResult> {
		return this.json<StoryBlueprintEditResult>(
			"POST",
			`${storyPath(storyId)}/blueprint/edit`,
			request,
		);
	}

	async getBlueprintVersions(
		storyId: string,
		nodeId?: string,
	): Promise<StoryBlueprintVersionsView> {
		const query = new URLSearchParams();
		if (nodeId !== undefined) query.set("nodeId", nodeId);
		return this.json<StoryBlueprintVersionsView>(
			"GET",
			`${storyPath(storyId)}/blueprint/versions${queryText(query)}`,
		);
	}

	async getStoryFeatures(storyId: string): Promise<StoryFeatureView> {
		return this.json<StoryFeatureView>("GET", `${storyPath(storyId)}/features`);
	}

	async acceptBlueprintSuggestion(
		suggestionId: number,
		request: BlueprintSuggestionAcceptRequest = {},
	): Promise<BlueprintSuggestionAcceptResult> {
		return this.json<BlueprintSuggestionAcceptResult>(
			"POST",
			`/api/blueprint-suggestions/${suggestionId}/accept`,
			request,
		);
	}

	async rejectBlueprintSuggestion(
		suggestionId: number,
	): Promise<BlueprintSuggestionRejectResult> {
		return this.json<BlueprintSuggestionRejectResult>(
			"POST",
			`/api/blueprint-suggestions/${suggestionId}/reject`,
		);
	}

	async fulfillClue(
		clueId: string,
		request: FulfillClueRequest,
	): Promise<FulfillClueResult> {
		return this.json<FulfillClueResult>(
			"POST",
			`/api/clues/${encodeURIComponent(clueId)}/fulfill`,
			request,
		);
	}

	async getEntities(storyId: string): Promise<StoryEntitiesView> {
		return this.json<StoryEntitiesView>(
			"GET",
			`${storyPath(storyId)}/entities`,
		);
	}

	async getLore(storyId: string): Promise<StoryLoreView> {
		return this.json<StoryLoreView>("GET", `${storyPath(storyId)}/lore`);
	}

	async getProposals(
		storyId: string,
		status?: string,
	): Promise<StoryProposalsView> {
		const query = new URLSearchParams();
		if (status !== undefined) query.set("status", status);
		return this.json<StoryProposalsView>(
			"GET",
			`${storyPath(storyId)}/proposals${queryText(query)}`,
		);
	}

	async createProposal(
		storyId: string,
		request: StoryProposalCreateRequest,
	): Promise<StoryProposalCreateResult> {
		return this.json<StoryProposalCreateResult>(
			"POST",
			`${storyPath(storyId)}/proposals`,
			request,
		);
	}

	async decideProposal(
		cardId: string,
		action: ProposalDecisionAction,
	): Promise<ProposalDecisionResult> {
		return this.json<ProposalDecisionResult>(
			"POST",
			`/api/proposals/${encodeURIComponent(cardId)}/${action}`,
		);
	}

	async getOpenings(
		storyId: string,
		status?: StoryOpeningsView["status"],
	): Promise<StoryOpeningsView> {
		const query = new URLSearchParams();
		if (status !== undefined) query.set("status", status);
		return this.json<StoryOpeningsView>(
			"GET",
			`${storyPath(storyId)}/openings${queryText(query)}`,
		);
	}

	async generateOpenings(storyId: string): Promise<StoryOpeningGenerateResult> {
		return this.json<StoryOpeningGenerateResult>(
			"POST",
			`${storyPath(storyId)}/openings/generate`,
		);
	}

	async getGreetings(storyId: string): Promise<StoryGreetingsView> {
		return this.json<StoryGreetingsView>(
			"GET",
			`${storyPath(storyId)}/greetings`,
		);
	}

	async chooseGreeting(
		storyId: string,
		index: number,
	): Promise<StoryGreetingUseResult> {
		return this.json<StoryGreetingUseResult>(
			"POST",
			`${storyPath(storyId)}/greetings/${index}`,
		);
	}

	async pickOpening(
		storyId: string,
		candidateId: string,
	): Promise<StoryOpeningPickResult> {
		return this.json<StoryOpeningPickResult>(
			"POST",
			`${storyPath(storyId)}/openings/${encodeURIComponent(candidateId)}/pick`,
		);
	}

	async getDirectorPlan(storyId: string): Promise<StoryDirectorPlanView> {
		return this.json<StoryDirectorPlanView>(
			"GET",
			`${storyPath(storyId)}/director/plan`,
		);
	}

	async updateDirectorPlan(
		storyId: string,
		request: StoryDirectorPlanRequest,
	): Promise<StoryDirectorPlanView> {
		return this.json<StoryDirectorPlanView>(
			"PUT",
			`${storyPath(storyId)}/director/plan`,
			request,
		);
	}

	async swipeNode(
		nodeId: string,
		request: NodeTextRequest,
	): Promise<NodeActionResult> {
		return this.json<NodeActionResult>(
			"POST",
			`${nodePath(nodeId)}/swipe`,
			request,
		);
	}

	async getNodeCandidates(
		nodeId: string,
		options: NodeCandidatesOptions = {},
	): Promise<NodeCandidatesView> {
		const query = new URLSearchParams();
		if (options.offset !== undefined)
			query.set("offset", String(options.offset));
		if (options.limit !== undefined) query.set("limit", String(options.limit));
		if (options.includeContent !== undefined) {
			query.set("includeContent", options.includeContent ? "1" : "0");
		}
		return this.json<NodeCandidatesView>(
			"GET",
			`${nodePath(nodeId)}/candidates${queryText(query)}`,
		);
	}

	async editNode(
		nodeId: string,
		request: NodeTextRequest,
	): Promise<NodeActionResult> {
		return this.json<NodeActionResult>(
			"POST",
			`${nodePath(nodeId)}/edit`,
			request,
		);
	}

	async recordChoice(
		nodeId: string,
		request: NodeChoiceRequest,
	): Promise<NodeChoiceResult> {
		return this.json<NodeChoiceResult>(
			"POST",
			`${nodePath(nodeId)}/choice`,
			request,
		);
	}

	/** 就地纠正：只重写选中的片段，写成旧楼层的兄弟节点。 */
	async correctNode(
		nodeId: string,
		request: NodeCorrectRequest,
	): Promise<NodeCorrectResult> {
		return this.json<NodeCorrectResult>(
			"POST",
			`${nodePath(nodeId)}/correct`,
			request,
		);
	}

	/** 场面控制：结束这一场、跳到某个时间或调整节奏。 */
	async sceneControl(
		nodeId: string,
		request: SceneControlRequest,
	): Promise<SceneControlResult> {
		return this.json<SceneControlResult>(
			"POST",
			`${nodePath(nodeId)}/scene-control`,
			request,
		);
	}

	async getNodeRun(nodeId: string): Promise<NodeRunView> {
		return this.json<NodeRunView>("GET", `${nodePath(nodeId)}/run`);
	}

	async steerTurn(
		storyId: string,
		runId: string,
		request: TurnSteeringRequest,
	): Promise<void> {
		await this.json<{ runId: string }>(
			"POST",
			`${storyPath(storyId)}/turns/${encodeURIComponent(runId)}/steering`,
			request,
		);
	}

	async getTrace(nodeId: string): Promise<TurnCompletedPayload["trace"]> {
		return this.json<TurnCompletedPayload["trace"]>(
			"GET",
			`${nodePath(nodeId)}/trace`,
		);
	}

	async getNodeContextDetail(nodeId: string): Promise<NodeContextDetailView> {
		return this.json<NodeContextDetailView>(
			"GET",
			`${nodePath(nodeId)}/context-detail`,
		);
	}

	async listContextReinjects(
		storyId: string,
	): Promise<ContextReinjectQueueView> {
		return this.json<ContextReinjectQueueView>(
			"GET",
			`${storyPath(storyId)}/context/reinject`,
		);
	}

	async reinjectContext(
		storyId: string,
		request: ContextReinjectRequest,
	): Promise<ContextReinjectQueueView> {
		return this.json<ContextReinjectQueueView>(
			"POST",
			`${storyPath(storyId)}/context/reinject`,
			request,
		);
	}

	async cancelContextReinject(
		storyId: string,
		id?: string,
	): Promise<ContextReinjectQueueView> {
		const query = new URLSearchParams();
		if (id !== undefined && id.length > 0) query.set("id", id);
		return this.json<ContextReinjectQueueView>(
			"DELETE",
			`${storyPath(storyId)}/context/reinject${queryText(query)}`,
		);
	}

	async getLedger(nodeId: string): Promise<NodeLedgerView> {
		return this.json<NodeLedgerView>("GET", `${nodePath(nodeId)}/ledger`);
	}

	async getEvents(
		nodeId: string,
		options: NodeEventsOptions = {},
	): Promise<NodeEventsView> {
		const query = new URLSearchParams();
		if (options.limit !== undefined) query.set("limit", String(options.limit));
		if (options.offset !== undefined) {
			query.set("offset", String(options.offset));
		}
		return this.json<NodeEventsView>(
			"GET",
			`${nodePath(nodeId)}/events${queryText(query)}`,
		);
	}

	async getCompressions(nodeId: string): Promise<NodeCompressionsView> {
		return this.json<NodeCompressionsView>(
			"GET",
			`${nodePath(nodeId)}/compressions`,
		);
	}

	async getDirector(nodeId: string): Promise<NodeDirectorView> {
		return this.json<NodeDirectorView>("GET", `${nodePath(nodeId)}/director`);
	}

	async getActions(nodeId: string): Promise<NodeActionsView> {
		return this.json<NodeActionsView>("GET", `${nodePath(nodeId)}/actions`);
	}

	async getNodeImages(nodeId: string): Promise<NodeImagesView> {
		return this.json<NodeImagesView>("GET", `${nodePath(nodeId)}/images`);
	}

	async retryImage(imageId: string): Promise<NodeImageRecord> {
		return this.json<NodeImageRecord>(
			"POST",
			`/api/images/${encodeURIComponent(imageId)}/retry`,
		);
	}

	async redrawImage(
		imageId: string,
		request: NodeImageRedrawRequest,
	): Promise<NodeImage> {
		return this.json<NodeImage>(
			"POST",
			`/api/images/${encodeURIComponent(imageId)}/redraw`,
			request,
		);
	}

	async deleteImage(imageId: string): Promise<NodeImageDeleteResult> {
		return this.json<NodeImageDeleteResult>(
			"DELETE",
			`/api/images/${encodeURIComponent(imageId)}`,
		);
	}

	async getImageProviders(): Promise<ImageProvidersView> {
		return this.json<ImageProvidersView>("GET", "/api/images/providers");
	}

	async getImageWorkflows(): Promise<ImageWorkflowsView> {
		return this.json<ImageWorkflowsView>("GET", "/api/images/workflows");
	}

	async detectImageWorkflow(
		request: ImageWorkflowDetectRequest,
	): Promise<ImageWorkflowDetectionView> {
		return this.json<ImageWorkflowDetectionView>(
			"POST",
			"/api/images/workflows/detect",
			request,
		);
	}

	async importImageWorkflow(
		request: ImageWorkflowImportRequest,
	): Promise<ImageWorkflowView> {
		return this.json<ImageWorkflowView>(
			"POST",
			"/api/images/workflows/import",
			request,
		);
	}

	async deleteImageWorkflow(workflowId: string): Promise<void> {
		await this.send(
			"DELETE",
			`/api/images/workflows/${encodeURIComponent(workflowId)}`,
		);
	}

	async getVisualProfiles(storyId: string): Promise<StoryVisualProfilesView> {
		return this.json<StoryVisualProfilesView>(
			"GET",
			`${storyPath(storyId)}/visual-profiles`,
		);
	}

	async generateVisualProfiles(
		storyId: string,
	): Promise<StoryVisualProfileGenerateResult> {
		return this.json<StoryVisualProfileGenerateResult>(
			"POST",
			`${storyPath(storyId)}/visual-profiles/generate`,
		);
	}

	async saveVisualProfiles(
		storyId: string,
		profiles: readonly CharacterVisualProfile[],
	): Promise<StoryVisualProfilesView> {
		return this.json<StoryVisualProfilesView>(
			"PUT",
			`${storyPath(storyId)}/visual-profiles`,
			{ profiles },
		);
	}

	async getCharacterOutfits(
		storyId: string,
	): Promise<StoryCharacterOutfitsView> {
		return this.json<StoryCharacterOutfitsView>(
			"GET",
			`${storyPath(storyId)}/outfits`,
		);
	}

	async saveCharacterOutfits(
		storyId: string,
		outfits: readonly CharacterOutfit[],
	): Promise<StoryCharacterOutfitsView> {
		return this.json<StoryCharacterOutfitsView>(
			"PUT",
			`${storyPath(storyId)}/outfits`,
			{ outfits },
		);
	}

	async getStoryTagLibrary(storyId: string): Promise<StoryTagLibraryView> {
		return this.json<StoryTagLibraryView>(
			"GET",
			`${storyPath(storyId)}/image-tags`,
		);
	}

	async saveStoryTagLibrary(
		storyId: string,
		entries: readonly TagLibraryEntry[],
	): Promise<StoryTagLibraryView> {
		return this.json<StoryTagLibraryView>(
			"PUT",
			`${storyPath(storyId)}/image-tags`,
			{ entries },
		);
	}

	async getImageOrganizerEntries(
		storyId: string,
	): Promise<StoryImageOrganizerEntriesView> {
		return this.json<StoryImageOrganizerEntriesView>(
			"GET",
			`${storyPath(storyId)}/image-organizer/entries`,
		);
	}

	async importStoryImage(
		storyId: string,
		request: StoryImageImportRequest,
	): Promise<StoryImageImportResult> {
		return this.json<StoryImageImportResult>(
			"POST",
			`${storyPath(storyId)}/images/import-st`,
			request,
		);
	}

	async getImageOrganizerRules(
		storyId: string,
	): Promise<StoryImageOrganizerRulesView> {
		return this.json<StoryImageOrganizerRulesView>(
			"GET",
			`${storyPath(storyId)}/image-organizer/rules`,
		);
	}

	async saveImageOrganizerRules(
		storyId: string,
		rules: {
			readonly trigger: string;
			readonly recentPromptHistory: number;
			readonly replacementRules: readonly ImageReplacementRule[];
		},
	): Promise<StoryImageOrganizerRulesView> {
		return this.json<StoryImageOrganizerRulesView>(
			"PUT",
			`${storyPath(storyId)}/image-organizer/rules`,
			rules,
		);
	}

	async organizeNodeImages(
		storyId: string,
		nodeId: string,
	): Promise<StoryImageOrganizeResult> {
		return this.json<StoryImageOrganizeResult>(
			"POST",
			`${storyPath(storyId)}/nodes/${encodeURIComponent(nodeId)}/organize-images`,
		);
	}

	async getChannels(): Promise<ChannelsView> {
		return this.json<ChannelsView>("GET", "/api/channels");
	}

	async updateChannels(request: ChannelsUpdateRequest): Promise<ChannelsView> {
		return this.json<ChannelsView>("PUT", "/api/channels", request);
	}

	/** 保存密钥到服务端的 env 文件；响应不含密钥值。 */
	async saveChannelKey(name: string, value: string): Promise<void> {
		await this.json<{ name: string; set: boolean }>(
			"POST",
			"/api/channels/keys",
			{ name, value },
		);
	}

	/** 用已保存的密钥向供应商要模型列表。 */
	async listChannelModels(request: {
		readonly api: string;
		readonly baseUrl: string;
		readonly apiKeyEnv: string;
	}): Promise<readonly string[]> {
		const result = await this.json<{ models: string[] }>(
			"POST",
			"/api/channels/models",
			request,
		);
		return result.models;
	}

	async probeChannel(
		request: ChannelProbeRequest,
	): Promise<ChannelProbeResult> {
		return this.json<ChannelProbeResult>(
			"POST",
			"/api/channels/probe",
			request,
		);
	}

	async *streamTurn(
		storyId: string,
		request: TurnRequest,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		yield* this.stream(`${storyPath(storyId)}/turns`, request, signal);
	}

	async *streamRegenerate(
		nodeId: string,
		request?: NodeRegenerateRequest,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		const payload: NodeRegenerateRequest | undefined =
			request === undefined ||
			(request.reason === undefined &&
				request.expectedHeadId === undefined &&
				request.expectedRevision === undefined)
				? undefined
				: request;
		yield* this.stream(`${nodePath(nodeId)}/regenerate`, payload, signal);
	}

	/** 以已有的用户楼层重试这一轮；不追加新的用户楼层。 */
	async *streamRetry(
		nodeId: string,
		request: NodeRetryRequest,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		yield* this.stream(`${nodePath(nodeId)}/retry`, request, signal);
	}

	/** v4 界面用的通用读写；路径以 `/api/` 开头。 */
	async get<T>(path: string): Promise<T> {
		return this.json<T>("GET", path);
	}

	async call<T>(method: string, path: string, body?: unknown): Promise<T> {
		return this.json<T>(method, path, body);
	}

	private async json<T>(
		method: string,
		path: string,
		body?: unknown,
	): Promise<T> {
		const response = await this.send(method, path, body);
		return (await response.json()) as T;
	}

	private async send(
		method: string,
		path: string,
		body?: unknown,
		signal?: AbortSignal,
	): Promise<Response> {
		const init: RequestInit = {
			method,
			credentials: "include",
			...(signal === undefined ? {} : { signal }),
			...(body === undefined
				? {}
				: {
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}),
		};
		let response: Response;
		try {
			response = await this.fetchImpl(`${this.baseUrl}${path}`, init);
		} catch (error) {
			if (isAbortError(error)) throw error;
			throw new ApiError(0, { code: "internal", message: "无法连接服务端" });
		}
		if (!response.ok) throw await readApiError(response);
		return response;
	}

	private async *stream(
		path: string,
		body: unknown,
		signal?: AbortSignal,
	): AsyncGenerator<SseEvent> {
		const response = await this.send("POST", path, body, signal);
		if (response.body === null) {
			throw new ApiError(0, {
				code: "internal",
				message: "服务端没有返回事件流",
			});
		}
		for await (const event of parseSseStream(response.body)) {
			if (event.event === SSE_EVENT_NAMES.turnError) {
				throw new ApiError(0, event.data);
			}
			yield event;
		}
	}
}

function storyPath(storyId: string): string {
	return `/api/stories/${encodeURIComponent(storyId)}`;
}

function canonBookPath(bookId: string): string {
	return `/api/canon/books/${encodeURIComponent(bookId)}`;
}

function nodePath(nodeId: string): string {
	return `/api/nodes/${encodeURIComponent(nodeId)}`;
}

function queryText(query: URLSearchParams): string {
	const text = query.toString();
	return text.length === 0 ? "" : `?${text}`;
}

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

export async function readApiError(response: Response): Promise<ApiError> {
	const fallback: ApiErrorBody = {
		code: "internal",
		message: `请求失败（HTTP ${response.status}）`,
	};
	try {
		const parsed: unknown = await response.json();
		if (isApiErrorResponse(parsed)) {
			return new ApiError(response.status, parsed.error);
		}
	} catch {
		// 错误响应不是 JSON 时保留状态码信息。
	}
	return new ApiError(response.status, fallback);
}

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
	if (typeof value !== "object" || value === null || !("error" in value)) {
		return false;
	}
	const error = value.error;
	if (
		typeof error !== "object" ||
		error === null ||
		!("code" in error) ||
		!("message" in error)
	) {
		return false;
	}
	return (
		typeof error.message === "string" &&
		typeof error.code === "string" &&
		(API_ERROR_CODES as readonly string[]).includes(error.code)
	);
}
