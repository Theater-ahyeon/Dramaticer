import type {
	DeleteStoryCastMemberResponse,
	NextGroupChatSpeakerRequest,
	NextGroupChatSpeakerResponse,
	StoryCastMembersResponse,
	UpsertStoryCastMemberRequest,
	UpsertStoryCastMemberResponse,
} from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport, storyPath } from "./http";

const enc = (value: string) => encodeURIComponent(value);

/** 多卡群聊演职员与下一发言人调度 API（复用 @dramaticer/protocol 权威 DTO，严守 G9）。 */
export function createGroupChatApi(http: HttpTransport) {
	return {
		async listCastMembers(storyId: string): Promise<StoryCastMembersResponse> {
			return http.json<StoryCastMembersResponse>(
				"GET",
				`${storyPath(storyId)}/cast`,
			);
		},

		async replaceCastMembers(
			storyId: string,
			members: readonly UpsertStoryCastMemberRequest[],
		): Promise<StoryCastMembersResponse> {
			return http.json<StoryCastMembersResponse>(
				"PUT",
				`${storyPath(storyId)}/cast`,
				{ members },
			);
		},

		async upsertCastMember(
			storyId: string,
			profileId: string,
			request: UpsertStoryCastMemberRequest,
		): Promise<UpsertStoryCastMemberResponse> {
			return http.json<UpsertStoryCastMemberResponse>(
				"PUT",
				`${storyPath(storyId)}/cast/${enc(profileId)}`,
				request,
			);
		},

		async removeCastMember(
			storyId: string,
			profileId: string,
		): Promise<DeleteStoryCastMemberResponse> {
			return http.json<DeleteStoryCastMemberResponse>(
				"DELETE",
				`${storyPath(storyId)}/cast/${enc(profileId)}`,
			);
		},

		async selectNextSpeaker(
			storyId: string,
			request: NextGroupChatSpeakerRequest = {},
		): Promise<NextGroupChatSpeakerResponse> {
			return http.json<NextGroupChatSpeakerResponse>(
				"POST",
				`${storyPath(storyId)}/cast/next-speaker`,
				request,
			);
		},
	};
}

export type GroupChatApi = ReturnType<typeof createGroupChatApi>;

export function createGroupChatClient(
	options: ApiClientOptions = {},
): GroupChatApi {
	return createGroupChatApi(new HttpTransport(options));
}

export const groupChatApi: GroupChatApi = createGroupChatClient();
