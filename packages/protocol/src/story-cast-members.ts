import type { StoryCastMemberRecord } from "@dramaticer/core";

export type StoryCastMemberDto = StoryCastMemberRecord;

export interface StoryCastMembersResponse {
	readonly storyId: string;
	readonly members: readonly StoryCastMemberDto[];
}

export interface UpsertStoryCastMemberRequest {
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
