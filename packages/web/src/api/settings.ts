import type {
	ChannelKeySavedView,
	ChannelModelsView,
	ChannelProbeRequest,
	ChannelProbeResult,
	ChannelsUpdateRequest,
	ChannelsView,
	ContextTemplateRecord,
	CreateContextTemplateRequest,
	GlobalPluginsView,
	ImportAuditReportView,
	MigrateLoreResult,
	PresetCompatReport,
	PresetCompatReportView,
	RecordSandboxRejectionRequest,
	RerankerProbeResult,
	SandboxBackgroundGenerateRequest,
	SandboxBackgroundGenerateResult,
	SandboxCapabilityUpdateRequest,
	SandboxDomainUpdateRequest,
	SandboxDynamicEvalUpdateRequest,
	SandboxFloorsMutateRequest,
	SandboxFloorsMutateResult,
	SandboxFloorsView,
	SandboxLoreMutateRequest,
	SandboxLoreMutateResult,
	SandboxLoreView,
	SandboxPromptInjectRequest,
	SandboxPromptInjectionsView,
	SandboxPromptUninjectRequest,
	SandboxRejectionView,
	SandboxRejectionsView,
	SandboxStateQueryView,
	SandboxStateWriteRequest,
	SandboxStateWriteResult,
	SandboxStorageMutationRequest,
	SandboxStorageMutationResult,
	SandboxStorageSnapshotView,
	SandboxTrustPublicAssetsRequest,
	SandboxTrustPublicAssetsResult,
	SessionZeroUpdateInput,
	SessionZeroView,
	StoryFeatureView,
	StoryGreetingUseResult,
	StoryGreetingsView,
	StoryOpeningGenerateResult,
	StoryOpeningPickResult,
	StoryOpeningsView,
	StoryPluginsView,
	StoryRenderView,
	StorySandboxHostBootstrapView,
	StorySandboxView,
	StorySettings,
	StorySettingsUpdate,
	StoryTemplateView,
	UpdateContextTemplateRequest,
	UpdateGlobalPluginsRequest,
	UpdateStoryPluginsRequest,
	WritingView,
} from "@dramaticer/protocol";
import {
	getCachedChannels,
	invalidateChannelsCache,
	primeChannelsCache,
} from "./channels-cache";
import { type HttpTransport, queryText, storyPath } from "./http";

export {
	getChannelsCacheEpoch,
	invalidateChannelsCache,
} from "./channels-cache";

export function createSettingsApi(http: HttpTransport) {
	return {
		getSettings: async (storyId: string): Promise<StorySettings> => {
			return http.json<StorySettings>("GET", `${storyPath(storyId)}/settings`);
		},

		updateSettings: async (
			storyId: string,
			update: StorySettingsUpdate,
		): Promise<StorySettings> => {
			return http.json<StorySettings>(
				"PUT",
				`${storyPath(storyId)}/settings`,
				update,
			);
		},

		getStorySandbox: async (storyId: string): Promise<StorySandboxView> => {
			return http.json<StorySandboxView>(
				"GET",
				`${storyPath(storyId)}/sandbox`,
			);
		},

		updateSandboxDomain: async (
			storyId: string,
			domain: string,
			allowed: boolean,
			group?: SandboxDomainUpdateRequest["group"],
		): Promise<StorySandboxView> => {
			const payload: SandboxDomainUpdateRequest = {
				domain,
				allowed,
				...(group === undefined ? {} : { group }),
			};
			return http.json<StorySandboxView>(
				"POST",
				`${storyPath(storyId)}/sandbox/domains`,
				payload,
			);
		},

		trustSandboxPublicAssets: async (
			storyId: string,
			request: SandboxTrustPublicAssetsRequest = {},
		): Promise<SandboxTrustPublicAssetsResult> => {
			return http.json<SandboxTrustPublicAssetsResult>(
				"POST",
				`${storyPath(storyId)}/sandbox/trust-public-assets`,
				request,
			);
		},

		updateSandboxCapability: async (
			storyId: string,
			capability: SandboxCapabilityUpdateRequest["capability"],
			granted: boolean,
		): Promise<StorySandboxView> => {
			const payload: SandboxCapabilityUpdateRequest = { capability, granted };
			return http.json<StorySandboxView>(
				"POST",
				`${storyPath(storyId)}/sandbox/capabilities`,
				payload,
			);
		},

		updateSandboxDynamicEval: async (
			storyId: string,
			allowDynamicEval: boolean,
		): Promise<StorySandboxView> => {
			const payload: SandboxDynamicEvalUpdateRequest = { allowDynamicEval };
			return http.json<StorySandboxView>(
				"POST",
				`${storyPath(storyId)}/sandbox/dynamic-eval`,
				payload,
			);
		},

		getStorySandboxHost: async (
			storyId: string,
		): Promise<StorySandboxHostBootstrapView> => {
			return http.json<StorySandboxHostBootstrapView>(
				"GET",
				`${storyPath(storyId)}/sandbox/host`,
			);
		},

		getSandboxStorage: async (
			storyId: string,
		): Promise<SandboxStorageSnapshotView> => {
			return http.json<SandboxStorageSnapshotView>(
				"GET",
				`${storyPath(storyId)}/sandbox/storage`,
			);
		},

		mutateSandboxStorage: async (
			storyId: string,
			request: SandboxStorageMutationRequest,
		): Promise<SandboxStorageMutationResult> => {
			return http.json<SandboxStorageMutationResult>(
				"POST",
				`${storyPath(storyId)}/sandbox/storage`,
				request,
			);
		},

		getSandboxFloors: async (
			storyId: string,
			options: {
				readonly start?: number;
				readonly end?: number;
				readonly limit?: number;
				readonly includeSwipes?: boolean;
			} = {},
		): Promise<SandboxFloorsView> => {
			const query = new URLSearchParams();
			if (options.start !== undefined)
				query.set("start", String(options.start));
			if (options.end !== undefined) query.set("end", String(options.end));
			if (options.limit !== undefined)
				query.set("limit", String(options.limit));
			if (options.includeSwipes) query.set("includeSwipes", "true");
			return http.json<SandboxFloorsView>(
				"GET",
				`${storyPath(storyId)}/sandbox/floors${queryText(query)}`,
			);
		},

		mutateSandboxFloors: async (
			storyId: string,
			request: SandboxFloorsMutateRequest,
		): Promise<SandboxFloorsMutateResult> => {
			return http.json<SandboxFloorsMutateResult>(
				"POST",
				`${storyPath(storyId)}/sandbox/floors`,
				request,
			);
		},

		getSandboxLore: async (storyId: string): Promise<SandboxLoreView> => {
			return http.json<SandboxLoreView>(
				"GET",
				`${storyPath(storyId)}/sandbox/lore`,
			);
		},

		mutateSandboxLore: async (
			storyId: string,
			request: SandboxLoreMutateRequest,
		): Promise<SandboxLoreMutateResult> => {
			return http.json<SandboxLoreMutateResult>(
				"POST",
				`${storyPath(storyId)}/sandbox/lore`,
				request,
			);
		},

		getSandboxPrompts: async (
			storyId: string,
		): Promise<SandboxPromptInjectionsView> => {
			return http.json<SandboxPromptInjectionsView>(
				"GET",
				`${storyPath(storyId)}/sandbox/prompts`,
			);
		},

		injectSandboxPrompts: async (
			storyId: string,
			request: SandboxPromptInjectRequest,
		): Promise<SandboxPromptInjectionsView> => {
			return http.json<SandboxPromptInjectionsView>(
				"POST",
				`${storyPath(storyId)}/sandbox/prompts`,
				request,
			);
		},

		uninjectSandboxPrompts: async (
			storyId: string,
			request: SandboxPromptUninjectRequest,
		): Promise<SandboxPromptInjectionsView> => {
			return http.json<SandboxPromptInjectionsView>(
				"DELETE",
				`${storyPath(storyId)}/sandbox/prompts`,
				request,
			);
		},

		generateSandboxBackground: async (
			storyId: string,
			request: SandboxBackgroundGenerateRequest,
		): Promise<SandboxBackgroundGenerateResult> => {
			return http.json<SandboxBackgroundGenerateResult>(
				"POST",
				`${storyPath(storyId)}/sandbox/generate`,
				request,
			);
		},

		setFloorRendererEnabled: async (
			storyId: string,
			id: string,
			enabled: boolean,
		): Promise<StorySandboxView> => {
			return http.json<StorySandboxView>(
				"POST",
				`${storyPath(storyId)}/sandbox/renderers/${encodeURIComponent(id)}`,
				{ enabled },
			);
		},

		installFloorRenderer: async (
			storyId: string,
			plugin: unknown,
		): Promise<StorySandboxView> => {
			return http.json<StorySandboxView>(
				"POST",
				`${storyPath(storyId)}/sandbox/renderers`,
				{ plugin },
			);
		},

		renderFloors: async (
			storyId: string,
			nodeIds: readonly string[],
		): Promise<StoryRenderView> => {
			return http.json<StoryRenderView>(
				"POST",
				`${storyPath(storyId)}/render`,
				{ nodeIds },
			);
		},

		getSandboxRejections: async (
			storyId: string,
		): Promise<SandboxRejectionsView> => {
			return http.json<SandboxRejectionsView>(
				"GET",
				`${storyPath(storyId)}/sandbox/rejections`,
			);
		},

		recordSandboxRejection: async (
			storyId: string,
			request: RecordSandboxRejectionRequest,
		): Promise<SandboxRejectionView> => {
			return http.json<SandboxRejectionView>(
				"POST",
				`${storyPath(storyId)}/sandbox/rejections`,
				request,
			);
		},

		readSandboxState: async (
			storyId: string,
			nodeId: string,
			path: readonly string[],
		): Promise<SandboxStateQueryView> => {
			const query = new URLSearchParams({ nodeId });
			if (path.length > 0) query.set("path", JSON.stringify(path));
			return http.json<SandboxStateQueryView>(
				"GET",
				`${storyPath(storyId)}/sandbox/state?${query.toString()}`,
			);
		},

		writeSandboxState: async (
			storyId: string,
			request: SandboxStateWriteRequest,
		): Promise<SandboxStateWriteResult> => {
			return http.json<SandboxStateWriteResult>(
				"POST",
				`${storyPath(storyId)}/sandbox/state`,
				request,
			);
		},

		getStoryTemplate: async (storyId: string): Promise<StoryTemplateView> => {
			return http.json<StoryTemplateView>(
				"GET",
				`${storyPath(storyId)}/template`,
			);
		},

		listTemplates: async (): Promise<readonly ContextTemplateRecord[]> => {
			return http.json<readonly ContextTemplateRecord[]>(
				"GET",
				"/api/templates",
			);
		},

		createTemplate: async (
			request: CreateContextTemplateRequest,
		): Promise<ContextTemplateRecord> => {
			return http.json<ContextTemplateRecord>(
				"POST",
				"/api/templates",
				request,
			);
		},

		getTemplate: async (templateId: string): Promise<ContextTemplateRecord> => {
			return http.json<ContextTemplateRecord>(
				"GET",
				`/api/templates/${encodeURIComponent(templateId)}`,
			);
		},

		updateTemplate: async (
			templateId: string,
			request: UpdateContextTemplateRequest,
		): Promise<ContextTemplateRecord> => {
			return http.json<ContextTemplateRecord>(
				"PUT",
				`/api/templates/${encodeURIComponent(templateId)}`,
				request,
			);
		},

		deleteTemplate: async (templateId: string): Promise<void> => {
			await http.send(
				"DELETE",
				`/api/templates/${encodeURIComponent(templateId)}`,
			);
		},

		getStoryFeatures: async (storyId: string): Promise<StoryFeatureView> => {
			return http.json<StoryFeatureView>(
				"GET",
				`${storyPath(storyId)}/features`,
			);
		},

		getStoryPlugins: async (storyId: string): Promise<StoryPluginsView> => {
			return http.json<StoryPluginsView>(
				"GET",
				`${storyPath(storyId)}/plugins`,
			);
		},

		updateStoryPlugins: async (
			storyId: string,
			request: UpdateStoryPluginsRequest,
		): Promise<StoryPluginsView> => {
			return http.json<StoryPluginsView>(
				"PUT",
				`${storyPath(storyId)}/plugins`,
				request,
			);
		},

		migrateStoryLore: async (storyId: string): Promise<MigrateLoreResult> => {
			return http.json<MigrateLoreResult>(
				"POST",
				`${storyPath(storyId)}/plugins/migrate-lore`,
				{},
			);
		},

		getOpenings: async (
			storyId: string,
			status?: StoryOpeningsView["status"],
		): Promise<StoryOpeningsView> => {
			const query = new URLSearchParams();
			if (status !== undefined) query.set("status", status);
			return http.json<StoryOpeningsView>(
				"GET",
				`${storyPath(storyId)}/openings${queryText(query)}`,
			);
		},

		generateOpenings: async (
			storyId: string,
		): Promise<StoryOpeningGenerateResult> => {
			return http.json<StoryOpeningGenerateResult>(
				"POST",
				`${storyPath(storyId)}/openings/generate`,
			);
		},

		getGreetings: async (storyId: string): Promise<StoryGreetingsView> => {
			return http.json<StoryGreetingsView>(
				"GET",
				`${storyPath(storyId)}/greetings`,
			);
		},

		chooseGreeting: async (
			storyId: string,
			index: number,
		): Promise<StoryGreetingUseResult> => {
			return http.json<StoryGreetingUseResult>(
				"POST",
				`${storyPath(storyId)}/greetings/${index}`,
			);
		},

		pickOpening: async (
			storyId: string,
			candidateId: string,
		): Promise<StoryOpeningPickResult> => {
			return http.json<StoryOpeningPickResult>(
				"POST",
				`${storyPath(storyId)}/openings/${encodeURIComponent(candidateId)}/pick`,
			);
		},

		getChannels: async (options?: {
			readonly force?: boolean;
		}): Promise<ChannelsView> => {
			return getCachedChannels(http, options?.force === true);
		},

		updateChannels: async (
			request: ChannelsUpdateRequest,
		): Promise<ChannelsView> => {
			const updated = await http.json<ChannelsView>(
				"PUT",
				"/api/channels",
				request,
			);
			primeChannelsCache(http, updated);
			return updated;
		},

		/** 保存密钥到服务端的 env 文件；响应不含密钥值。 */
		saveChannelKey: async (name: string, value: string): Promise<void> => {
			await http.json<ChannelKeySavedView>("POST", "/api/channels/keys", {
				name,
				value,
			});
			invalidateChannelsCache();
		},

		/** 用已保存的密钥向供应商要模型列表。 */
		listChannelModels: async (request: {
			readonly api: string;
			readonly baseUrl: string;
			readonly apiKeyEnv: string;
		}): Promise<readonly string[]> => {
			const result = await http.json<ChannelModelsView>(
				"POST",
				"/api/channels/models",
				request,
			);
			return result.models;
		},

		probeChannel: async (
			request: ChannelProbeRequest,
		): Promise<ChannelProbeResult> => {
			return http.json<ChannelProbeResult>(
				"POST",
				"/api/channels/probe",
				request,
			);
		},

		probeReranker: async (): Promise<RerankerProbeResult> => {
			return http.json<RerankerProbeResult>("POST", "/api/channels/probe", {
				target: "reranker",
			});
		},

		updateWritingExemplars: async (
			storyId: string,
			exemplars: readonly string[],
		): Promise<WritingView> => {
			return http.json<WritingView>(
				"PUT",
				`${storyPath(storyId)}/writing/exemplars`,
				{ exemplars },
			);
		},

		getSessionZero: async (storyId: string): Promise<SessionZeroView> => {
			return http.json<SessionZeroView>(
				"GET",
				`${storyPath(storyId)}/craft/session-zero`,
			);
		},

		updateSessionZero: async (
			storyId: string,
			patch: SessionZeroUpdateInput,
		): Promise<SessionZeroView> => {
			return http.json<SessionZeroView>(
				"PATCH",
				`${storyPath(storyId)}/craft/session-zero`,
				patch,
			);
		},

		getImportAudit: async (storyId: string): Promise<ImportAuditReportView> => {
			return http.json<ImportAuditReportView>(
				"GET",
				`${storyPath(storyId)}/import-audit`,
			);
		},

		getPresetCompatReport: async (
			storyId: string,
		): Promise<PresetCompatReport | null> => {
			const res = await http.json<PresetCompatReportView>(
				"GET",
				`${storyPath(storyId)}/writing/preset/report`,
			);
			return res.report;
		},

		getGlobalPlugins: async (): Promise<GlobalPluginsView> => {
			return http.json<GlobalPluginsView>("GET", "/api/plugins/global");
		},

		updateGlobalPlugins: async (
			request: UpdateGlobalPluginsRequest,
		): Promise<GlobalPluginsView> => {
			return http.json<GlobalPluginsView>(
				"PUT",
				"/api/plugins/global",
				request,
			);
		},
	};
}

export type SettingsApi = ReturnType<typeof createSettingsApi>;
