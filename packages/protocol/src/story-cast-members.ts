import type {
	GroupChatStrategy,
	StoryCastMemberRecord,
} from "@dramaticer/core";

export type { GroupChatStrategy };
export type StoryCastMemberDto = StoryCastMemberRecord;

export interface StoryCastMembersResponse {
	readonly storyId: string;
	readonly members: readonly StoryCastMemberDto[];
}

export interface UpsertStoryCastMemberRequest {
	readonly profileId?: string;
	readonly entityId?: string | null;
	readonly talkativeness?: number;
	readonly muted?: boolean;
	readonly sortOrder?: number;
	readonly triggerKeywords?: readonly string[];
}

export interface UpsertStoryCastMemberResponse {
	readonly member: StoryCastMemberDto;
}

export interface DeleteStoryCastMemberResponse {
	readonly deleted: boolean;
}

export interface NextGroupChatSpeakerRequest {
	readonly strategy?: GroupChatStrategy;
	readonly profileId?: string | null;
	readonly entityId?: string | null;
	readonly recentText?: string | null;
	readonly excludeLastSpeaker?: boolean;
}

export interface NextGroupChatSpeakerResponse {
	readonly storyId: string;
	readonly strategy: GroupChatStrategy;
	readonly member: StoryCastMemberDto;
	readonly displayName: string;
	readonly entityId: string | null;
	readonly promptCacheKey: string;
	readonly reason: string;
}
