import type {
	ApiOkResult,
	BackgroundHealthView,
	BackgroundReplayRequest,
	BackgroundReplayResult,
	BlueprintSuggestionAcceptRequest,
	BlueprintSuggestionAcceptResult,
	BlueprintSuggestionRejectResult,
	BlueprintSuggestionStatus,
	DeleteStoryCheckpointResponse,
	DirectionEditRequest,
	DirectionEditResult,
	DirectionView,
	DirectorLineEditRequest,
	EvidenceView,
	ForkStoryRequest,
	ForkStoryResponse,
	FulfillClueRequest,
	FulfillClueResult,
	KnowledgeView,
	LivingWorldStateView,
	MemoryEditRequest,
	MemoryKnowledgeEditRequest,
	MemoryRollbackRequest,
	MemoryStateWriteRequest,
	NodeActionsView,
	NodeCompressionsView,
	NodeDirectorView,
	NodeEventsView,
	NodeLedgerView,
	ProposalDecisionAction,
	ProposalDecisionResult,
	RelationHistoryView,
	StoryBlueprintDeviationView,
	StoryBlueprintEditRequest,
	StoryBlueprintEditResult,
	StoryBlueprintSuggestionCreateRequest,
	StoryBlueprintSuggestionCreateResult,
	StoryBlueprintSuggestionsView,
	StoryBlueprintVersionsView,
	StoryBlueprintView,
	StoryBookExport,
	StoryCheckpointsView,
	StoryCluesView,
	StoryDirectorPlanRequest,
	StoryDirectorPlanView,
	StoryEntitiesView,
	StoryLedgerBoundsView,
	StoryLoreSimulateRequest,
	StoryLoreSimulateResponse,
	StoryLoreView,
	StoryMemoryView,
	StoryProposalCreateRequest,
	StoryProposalCreateResult,
	StoryProposalsView,
	StoryRegexTestRequest,
	StoryRegexTestResponse,
	StoryReplayRunsView,
	StorySerialView,
	StructuralCompareView,
	UpdateLivingWorldPauseRequest,
	UpdateStoryLedgerBoundsRequest,
	UpdateWorldBeatRequest,
	UpsertStoryCheckpointRequest,
	UpsertStoryCheckpointResponse,
} from "@dramaticer/protocol";
import { type HttpTransport, nodePath, queryText, storyPath } from "./http";

export interface NodeEventsOptions {
	readonly limit?: number;
	readonly offset?: number;
}

export function createMemoryApi(http: HttpTransport) {
	return {
		getClues: async (storyId: string): Promise<StoryCluesView> => {
			return http.json<StoryCluesView>("GET", `${storyPath(storyId)}/clues`);
		},

		getSerial: async (
			storyId: string,
			nodeId?: string,
		): Promise<StorySerialView> => {
			const query = new URLSearchParams();
			if (nodeId !== undefined) query.set("nodeId", nodeId);
			return http.json<StorySerialView>(
				"GET",
				`${storyPath(storyId)}/serial${queryText(query)}`,
			);
		},

		exportBook: async (
			storyId: string,
			nodeId?: string,
		): Promise<StoryBookExport> => {
			const query = new URLSearchParams();
			if (nodeId !== undefined) query.set("nodeId", nodeId);
			return http.json<StoryBookExport>(
				"GET",
				`${storyPath(storyId)}/serial/export${queryText(query)}`,
			);
		},

		requestBlueprintSuggestions: async (
			storyId: string,
			request: StoryBlueprintSuggestionCreateRequest,
		): Promise<StoryBlueprintSuggestionCreateResult> => {
			return http.json<StoryBlueprintSuggestionCreateResult>(
				"POST",
				`${storyPath(storyId)}/blueprint/suggestions`,
				request,
			);
		},

		getBlueprintSuggestions: async (
			storyId: string,
			status?: BlueprintSuggestionStatus | "all",
		): Promise<StoryBlueprintSuggestionsView> => {
			const query = new URLSearchParams();
			if (status !== undefined) query.set("status", status);
			return http.json<StoryBlueprintSuggestionsView>(
				"GET",
				`${storyPath(storyId)}/blueprint/suggestions${queryText(query)}`,
			);
		},

		getBlueprintDeviation: async (
			storyId: string,
		): Promise<StoryBlueprintDeviationView> => {
			return http.json<StoryBlueprintDeviationView>(
				"GET",
				`${storyPath(storyId)}/blueprint/deviation`,
			);
		},

		getStoryBlueprint: async (
			storyId: string,
			nodeId?: string,
		): Promise<StoryBlueprintView> => {
			const query = new URLSearchParams();
			if (nodeId !== undefined) query.set("nodeId", nodeId);
			return http.json<StoryBlueprintView>(
				"GET",
				`${storyPath(storyId)}/blueprint${queryText(query)}`,
			);
		},

		getDirection: async (storyId: string): Promise<DirectionView> => {
			return http.json<DirectionView>("GET", `${storyPath(storyId)}/direction`);
		},

		editDirection: async (
			storyId: string,
			request: DirectionEditRequest,
		): Promise<DirectionEditResult> => {
			return http.json<DirectionEditResult>(
				"POST",
				`${storyPath(storyId)}/direction/edit`,
				request,
			);
		},

		editStoryBlueprint: async (
			storyId: string,
			request: StoryBlueprintEditRequest,
		): Promise<StoryBlueprintEditResult> => {
			return http.json<StoryBlueprintEditResult>(
				"POST",
				`${storyPath(storyId)}/blueprint/edit`,
				request,
			);
		},

		getBlueprintVersions: async (
			storyId: string,
			nodeId?: string,
		): Promise<StoryBlueprintVersionsView> => {
			const query = new URLSearchParams();
			if (nodeId !== undefined) query.set("nodeId", nodeId);
			return http.json<StoryBlueprintVersionsView>(
				"GET",
				`${storyPath(storyId)}/blueprint/versions${queryText(query)}`,
			);
		},

		acceptBlueprintSuggestion: async (
			suggestionId: number,
			request: BlueprintSuggestionAcceptRequest = {},
		): Promise<BlueprintSuggestionAcceptResult> => {
			return http.json<BlueprintSuggestionAcceptResult>(
				"POST",
				`/api/blueprint-suggestions/${suggestionId}/accept`,
				request,
			);
		},

		rejectBlueprintSuggestion: async (
			suggestionId: number,
		): Promise<BlueprintSuggestionRejectResult> => {
			return http.json<BlueprintSuggestionRejectResult>(
				"POST",
				`/api/blueprint-suggestions/${suggestionId}/reject`,
			);
		},

		fulfillClue: async (
			clueId: string,
			request: FulfillClueRequest,
		): Promise<FulfillClueResult> => {
			return http.json<FulfillClueResult>(
				"POST",
				`/api/clues/${encodeURIComponent(clueId)}/fulfill`,
				request,
			);
		},

		getEntities: async (storyId: string): Promise<StoryEntitiesView> => {
			return http.json<StoryEntitiesView>(
				"GET",
				`${storyPath(storyId)}/entities`,
			);
		},

		getLore: async (storyId: string): Promise<StoryLoreView> => {
			return http.json<StoryLoreView>("GET", `${storyPath(storyId)}/lore`);
		},

		simulateStoryLore: async (
			storyId: string,
			request: StoryLoreSimulateRequest,
		): Promise<StoryLoreSimulateResponse> => {
			return http.json<StoryLoreSimulateResponse>(
				"POST",
				`${storyPath(storyId)}/lore/simulate`,
				request,
			);
		},

		testStoryRegex: async (
			storyId: string,
			request: StoryRegexTestRequest,
		): Promise<StoryRegexTestResponse> => {
			return http.json<StoryRegexTestResponse>(
				"POST",
				`${storyPath(storyId)}/regex/test`,
				request,
			);
		},

		getProposals: async (
			storyId: string,
			status?: string,
		): Promise<StoryProposalsView> => {
			const query = new URLSearchParams();
			if (status !== undefined) query.set("status", status);
			return http.json<StoryProposalsView>(
				"GET",
				`${storyPath(storyId)}/proposals${queryText(query)}`,
			);
		},

		createProposal: async (
			storyId: string,
			request: StoryProposalCreateRequest,
		): Promise<StoryProposalCreateResult> => {
			return http.json<StoryProposalCreateResult>(
				"POST",
				`${storyPath(storyId)}/proposals`,
				request,
			);
		},

		decideProposal: async (
			cardId: string,
			action: ProposalDecisionAction,
		): Promise<ProposalDecisionResult> => {
			return http.json<ProposalDecisionResult>(
				"POST",
				`/api/proposals/${encodeURIComponent(cardId)}/${action}`,
			);
		},

		getDirectorPlan: async (
			storyId: string,
		): Promise<StoryDirectorPlanView> => {
			return http.json<StoryDirectorPlanView>(
				"GET",
				`${storyPath(storyId)}/director/plan`,
			);
		},

		updateDirectorPlan: async (
			storyId: string,
			request: StoryDirectorPlanRequest,
		): Promise<StoryDirectorPlanView> => {
			return http.json<StoryDirectorPlanView>(
				"PUT",
				`${storyPath(storyId)}/director/plan`,
				request,
			);
		},

		getLedger: async (nodeId: string): Promise<NodeLedgerView> => {
			return http.json<NodeLedgerView>("GET", `${nodePath(nodeId)}/ledger`);
		},

		getEvents: async (
			nodeId: string,
			options: NodeEventsOptions = {},
		): Promise<NodeEventsView> => {
			const query = new URLSearchParams();
			if (options.limit !== undefined) {
				query.set("limit", String(options.limit));
			}
			if (options.offset !== undefined) {
				query.set("offset", String(options.offset));
			}
			return http.json<NodeEventsView>(
				"GET",
				`${nodePath(nodeId)}/events${queryText(query)}`,
			);
		},

		getCompressions: async (nodeId: string): Promise<NodeCompressionsView> => {
			return http.json<NodeCompressionsView>(
				"GET",
				`${nodePath(nodeId)}/compressions`,
			);
		},

		getDirector: async (nodeId: string): Promise<NodeDirectorView> => {
			return http.json<NodeDirectorView>("GET", `${nodePath(nodeId)}/director`);
		},

		getActions: async (nodeId: string): Promise<NodeActionsView> => {
			return http.json<NodeActionsView>("GET", `${nodePath(nodeId)}/actions`);
		},

		getBackgroundHealth: async (
			storyId: string,
		): Promise<BackgroundHealthView> => {
			return http.json<BackgroundHealthView>(
				"GET",
				`${storyPath(storyId)}/background/health`,
			);
		},

		replayBackground: async (
			storyId: string,
			request: BackgroundReplayRequest,
		): Promise<BackgroundReplayResult> => {
			return http.json<BackgroundReplayResult>(
				"POST",
				`${storyPath(storyId)}/background/replay`,
				request,
			);
		},

		listBackgroundReplayRuns: async (
			storyId: string,
		): Promise<StoryReplayRunsView> => {
			return http.json<StoryReplayRunsView>(
				"GET",
				`${storyPath(storyId)}/background/replay-runs`,
			);
		},

		getLivingWorld: async (storyId: string): Promise<LivingWorldStateView> => {
			return http.json<LivingWorldStateView>(
				"GET",
				`${storyPath(storyId)}/living-world`,
			);
		},

		updateWorldBeat: async (
			storyId: string,
			beatId: string,
			request: UpdateWorldBeatRequest,
		): Promise<LivingWorldStateView> => {
			return http.json<LivingWorldStateView>(
				"POST",
				`${storyPath(storyId)}/living-world/beats/${encodeURIComponent(beatId)}`,
				request,
			);
		},

		setLivingWorldPaused: async (
			storyId: string,
			request: UpdateLivingWorldPauseRequest,
		): Promise<LivingWorldStateView> => {
			return http.json<LivingWorldStateView>(
				"POST",
				`${storyPath(storyId)}/living-world/pause`,
				request,
			);
		},

		forkStoryAtNode: async (
			storyId: string,
			nodeId: string,
			request: ForkStoryRequest = {},
		): Promise<ForkStoryResponse> => {
			return http.json<ForkStoryResponse>(
				"POST",
				`${storyPath(storyId)}/nodes/${encodeURIComponent(nodeId)}/fork-story`,
				request,
			);
		},

		getStoryCheckpoints: async (
			storyId: string,
		): Promise<StoryCheckpointsView> => {
			return http.json<StoryCheckpointsView>(
				"GET",
				`${storyPath(storyId)}/checkpoints`,
			);
		},

		upsertStoryCheckpoint: async (
			storyId: string,
			request: UpsertStoryCheckpointRequest,
		): Promise<UpsertStoryCheckpointResponse> => {
			return http.json<UpsertStoryCheckpointResponse>(
				"PUT",
				`${storyPath(storyId)}/checkpoints`,
				request,
			);
		},

		deleteStoryCheckpoint: async (
			storyId: string,
			nodeId: string,
		): Promise<DeleteStoryCheckpointResponse> => {
			const query = new URLSearchParams({ nodeId });
			return http.json<DeleteStoryCheckpointResponse>(
				"DELETE",
				`${storyPath(storyId)}/checkpoints${queryText(query)}`,
			);
		},

		getStoryLedgerBounds: async (
			storyId: string,
		): Promise<StoryLedgerBoundsView> => {
			return http.json<StoryLedgerBoundsView>(
				"GET",
				`${storyPath(storyId)}/ledger/bounds`,
			);
		},

		updateStoryLedgerBounds: async (
			storyId: string,
			request: UpdateStoryLedgerBoundsRequest,
		): Promise<StoryLedgerBoundsView> => {
			return http.json<StoryLedgerBoundsView>(
				"PUT",
				`${storyPath(storyId)}/ledger/bounds`,
				request,
			);
		},

		getKnowledge: async (
			storyId: string,
			options: { readonly who?: string; readonly nodeId?: string } = {},
		): Promise<KnowledgeView> => {
			const query = new URLSearchParams();
			if (options.who !== undefined && options.who !== "") {
				query.set("who", options.who);
			}
			if (options.nodeId !== undefined && options.nodeId !== "") {
				query.set("nodeId", options.nodeId);
			}
			return http.json<KnowledgeView>(
				"GET",
				`${storyPath(storyId)}/knowledge${queryText(query)}`,
			);
		},

		getEvidence: async (
			storyId: string,
			options: { readonly target?: string; readonly nodeId?: string } = {},
		): Promise<EvidenceView> => {
			const query = new URLSearchParams();
			if (options.target !== undefined && options.target !== "") {
				query.set("target", options.target);
			}
			if (options.nodeId !== undefined && options.nodeId !== "") {
				query.set("nodeId", options.nodeId);
			}
			return http.json<EvidenceView>(
				"GET",
				`${storyPath(storyId)}/evidence${queryText(query)}`,
			);
		},

		getRelationHistory: async (
			storyId: string,
			options: {
				readonly from?: string;
				readonly to?: string;
				readonly nodeId?: string;
			} = {},
		): Promise<RelationHistoryView> => {
			const query = new URLSearchParams();
			if (options.from !== undefined && options.from !== "") {
				query.set("from", options.from);
			}
			if (options.to !== undefined && options.to !== "") {
				query.set("to", options.to);
			}
			if (options.nodeId !== undefined && options.nodeId !== "") {
				query.set("nodeId", options.nodeId);
			}
			return http.json<RelationHistoryView>(
				"GET",
				`${storyPath(storyId)}/relations${queryText(query)}`,
			);
		},

		getStructuralCompare: async (
			storyId: string,
			aNodeId: string,
			bNodeId: string,
		): Promise<StructuralCompareView> => {
			const query = new URLSearchParams({ a: aNodeId, b: bNodeId });
			return http.json<StructuralCompareView>(
				"GET",
				`${storyPath(storyId)}/compare${queryText(query)}`,
			);
		},

		getStoryMemory: async (storyId: string): Promise<StoryMemoryView> => {
			return http.json<StoryMemoryView>("GET", `${storyPath(storyId)}/memory`);
		},

		updateMemoryState: async (
			storyId: string,
			request: MemoryStateWriteRequest,
		): Promise<ApiOkResult> => {
			return http.json<ApiOkResult>(
				"POST",
				`${storyPath(storyId)}/memory/state`,
				request,
			);
		},

		rollbackMemoryEdit: async (
			storyId: string,
			request: MemoryRollbackRequest,
		): Promise<ApiOkResult> => {
			return http.json<ApiOkResult>(
				"POST",
				`${storyPath(storyId)}/memory/rollback`,
				request,
			);
		},

		editMemoryEntry: async (
			storyId: string,
			request: MemoryEditRequest,
		): Promise<ApiOkResult> => {
			return http.json<ApiOkResult>(
				"POST",
				`${storyPath(storyId)}/memory/edit`,
				request,
			);
		},

		updateKnowledge: async (
			storyId: string,
			request: MemoryKnowledgeEditRequest,
		): Promise<ApiOkResult> => {
			return http.json<ApiOkResult>(
				"POST",
				`${storyPath(storyId)}/memory/knowledge`,
				request,
			);
		},

		editDirectorLine: async (
			storyId: string,
			request: DirectorLineEditRequest,
		): Promise<ApiOkResult> => {
			return http.json<ApiOkResult>(
				"POST",
				`${storyPath(storyId)}/director/line`,
				request,
			);
		},
	};
}

export type MemoryApi = ReturnType<typeof createMemoryApi>;
