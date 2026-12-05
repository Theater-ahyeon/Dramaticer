import type {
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
	SandboxRejectionView,
	SandboxRejectionsView,
	SandboxStateQueryView,
	SandboxStateWriteRequest,
	SandboxStateWriteResult,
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
	StorySandboxView,
	StorySettings,
	StorySettingsUpdate,
	StoryTemplateView,
	UpdateContextTemplateRequest,
	UpdateGlobalPluginsRequest,
	UpdateStoryPluginsRequest,
	WritingView,
} from "@dramaticer/protocol";
import { type HttpTransport, queryText, storyPath } from "./http";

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
		): Promise<StorySandboxView> => {
			return http.json<StorySandboxView>(
				"POST",
				`${storyPath(storyId)}/sandbox/domains`,
				{ domain, allowed },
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

		getChannels: async (): Promise<ChannelsView> => {
			return http.json<ChannelsView>("GET", "/api/channels");
		},

		updateChannels: async (
			request: ChannelsUpdateRequest,
		): Promise<ChannelsView> => {
			return http.json<ChannelsView>("PUT", "/api/channels", request);
		},

		/** 保存密钥到服务端的 env 文件；响应不含密钥值。 */
		saveChannelKey: async (name: string, value: string): Promise<void> => {
			await http.json<{ name: string; set: boolean }>(
				"POST",
				"/api/channels/keys",
				{ name, value },
			);
		},

		/** 用已保存的密钥向供应商要模型列表。 */
		listChannelModels: async (request: {
			readonly api: string;
			readonly baseUrl: string;
			readonly apiKeyEnv: string;
		}): Promise<readonly string[]> => {
			const result = await http.json<{ models: string[] }>(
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
