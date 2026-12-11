import {
	type CreateWorldsmithSessionRequest,
	type DeleteStorySkillResponse,
	type InstallStorySkillRequest,
	type ParseWorldsmithSkillRequest,
	type ParseWorldsmithSkillResponse,
	type StorySkillMutationResponse,
	type StorySkillsListResponse,
	type UpdateStorySkillRequest,
	type UpdateWorldsmithSessionRequest,
	WORLDSMITH_SSE_EVENT_NAMES,
	type WorldsmithAbortResultView,
	type WorldsmithActiveTurnStatusView,
	type WorldsmithCancelResponse,
	type WorldsmithDeleteResponse,
	type WorldsmithFinalizeRequest,
	type WorldsmithFinalizeResult,
	type WorldsmithSessionListResponse,
	type WorldsmithSessionView,
	type WorldsmithSseEvent,
	type WorldsmithSseEventName,
	type WorldsmithTurnRequest,
} from "@dramaticer/protocol";
import { ApiError, type HttpTransport, storyPath } from "./http";
import { parseNamedSseStream } from "./sse";

const KNOWN_WORLDSMITH_EVENTS: ReadonlySet<string> = new Set(
	Object.values(WORLDSMITH_SSE_EVENT_NAMES),
);

function sessionPath(sessionId: string): string {
	return `/api/worldsmith/sessions/${encodeURIComponent(sessionId)}`;
}

export function createWorldsmithApi(http: HttpTransport) {
	return {
		listWorldsmithSessions:
			async (): Promise<WorldsmithSessionListResponse> => {
				return http.json<WorldsmithSessionListResponse>(
					"GET",
					"/api/worldsmith/sessions",
				);
			},

		createWorldsmithSession: async (
			request: CreateWorldsmithSessionRequest = {},
		): Promise<WorldsmithSessionView> => {
			return http.json<WorldsmithSessionView>(
				"POST",
				"/api/worldsmith/sessions",
				request,
			);
		},

		getWorldsmithSession: async (
			sessionId: string,
		): Promise<WorldsmithSessionView> => {
			return http.json<WorldsmithSessionView>("GET", sessionPath(sessionId));
		},

		updateWorldsmithSession: async (
			sessionId: string,
			request: UpdateWorldsmithSessionRequest,
		): Promise<WorldsmithSessionView> => {
			return http.json<WorldsmithSessionView>(
				"PATCH",
				sessionPath(sessionId),
				request,
			);
		},

		deleteWorldsmithSession: async (
			sessionId: string,
		): Promise<WorldsmithDeleteResponse> => {
			return http.json<WorldsmithDeleteResponse>(
				"DELETE",
				sessionPath(sessionId),
			);
		},

		async *streamWorldsmithTurn(
			sessionId: string,
			request: WorldsmithTurnRequest,
			signal?: AbortSignal,
		): AsyncGenerator<WorldsmithSseEvent> {
			const response = await http.send(
				"POST",
				`${sessionPath(sessionId)}/turns`,
				request,
				signal,
			);
			if (response.body === null) {
				throw new ApiError(0, {
					code: "internal",
					message: "服务端没有返回事件流",
				});
			}
			for await (const raw of parseNamedSseStream(
				response.body,
				KNOWN_WORLDSMITH_EVENTS,
			)) {
				yield {
					event: raw.event as WorldsmithSseEventName,
					data: raw.data,
				} as WorldsmithSseEvent;
			}
		},

		cancelWorldsmithTurn: async (
			sessionId: string,
		): Promise<WorldsmithCancelResponse> => {
			return http.json<WorldsmithCancelResponse>(
				"POST",
				`${sessionPath(sessionId)}/cancel`,
			);
		},

		getActiveWorldsmithTurn: async (
			sessionId: string,
		): Promise<WorldsmithActiveTurnStatusView> => {
			return http.json<WorldsmithActiveTurnStatusView>(
				"GET",
				`${sessionPath(sessionId)}/turns/active`,
			);
		},

		async *streamActiveWorldsmithTurn(
			sessionId: string,
			fromSeq = 0,
			signal?: AbortSignal,
		): AsyncGenerator<WorldsmithSseEvent> {
			const seq = Math.max(0, Math.floor(fromSeq));
			const response = await http.send(
				"GET",
				`${sessionPath(sessionId)}/turns/active?from=${seq}`,
				undefined,
				signal,
				{ Accept: "text/event-stream" },
			);
			if (response.body === null) {
				throw new ApiError(0, {
					code: "internal",
					message: "服务端没有返回事件流",
				});
			}
			for await (const raw of parseNamedSseStream(
				response.body,
				KNOWN_WORLDSMITH_EVENTS,
			)) {
				yield {
					event: raw.event as WorldsmithSseEventName,
					data: raw.data,
				} as WorldsmithSseEvent;
			}
		},

		abortWorldsmithTurn: async (
			sessionId: string,
		): Promise<WorldsmithAbortResultView> => {
			return http.json<WorldsmithAbortResultView>(
				"POST",
				`${sessionPath(sessionId)}/turns/abort`,
			);
		},

		finalizeWorldsmithSession: async (
			sessionId: string,
			request: WorldsmithFinalizeRequest = {},
		): Promise<WorldsmithFinalizeResult> => {
			return http.json<WorldsmithFinalizeResult>(
				"POST",
				`${sessionPath(sessionId)}/finalize`,
				request,
			);
		},

		exportWorldsmithPack: async (sessionId: string, signal?: AbortSignal) => {
			return http.downloadBinary(
				`${sessionPath(sessionId)}/export-pack`,
				signal,
			);
		},

		parseSkillMarkdown: async (
			request: ParseWorldsmithSkillRequest,
		): Promise<ParseWorldsmithSkillResponse> => {
			return http.json<ParseWorldsmithSkillResponse>(
				"POST",
				"/api/worldsmith/parse-skill",
				request,
			);
		},

		listStorySkills: async (
			storyId: string,
		): Promise<StorySkillsListResponse> => {
			return http.json<StorySkillsListResponse>(
				"GET",
				`${storyPath(storyId)}/plugins/skills`,
			);
		},

		installStorySkill: async (
			storyId: string,
			request: InstallStorySkillRequest,
		): Promise<StorySkillMutationResponse> => {
			return http.json<StorySkillMutationResponse>(
				"POST",
				`${storyPath(storyId)}/plugins/skills`,
				request,
			);
		},

		updateStorySkill: async (
			storyId: string,
			skillId: string,
			request: UpdateStorySkillRequest,
		): Promise<StorySkillMutationResponse> => {
			return http.json<StorySkillMutationResponse>(
				"PATCH",
				`${storyPath(storyId)}/plugins/skills/${encodeURIComponent(skillId)}`,
				request,
			);
		},

		deleteStorySkill: async (
			storyId: string,
			skillId: string,
		): Promise<DeleteStorySkillResponse> => {
			return http.json<DeleteStorySkillResponse>(
				"DELETE",
				`${storyPath(storyId)}/plugins/skills/${encodeURIComponent(skillId)}`,
			);
		},
	};
}

export type WorldsmithApi = ReturnType<typeof createWorldsmithApi>;
