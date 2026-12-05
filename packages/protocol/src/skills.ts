import type { SkillAudience, StorySkillSource } from "@dramaticer/core";

export type SkillAudienceDto = SkillAudience;
export type StorySkillSourceDto = StorySkillSource;

export interface StorySkillView {
	readonly id: string;
	readonly version: string;
	readonly name: string;
	readonly description: string;
	readonly audience: SkillAudienceDto;
	readonly bannedWords: readonly string[];
	readonly content: string;
	readonly source: StorySkillSourceDto;
	readonly enabled: boolean;
	readonly installedAt: string;
	readonly updatedAt: string;
}

export interface StorySkillsListResponse {
	readonly storyId: string;
	readonly skills: readonly StorySkillView[];
}

export interface InstallStorySkillRequest {
	readonly markdown?: string;
	readonly id?: string;
	readonly version?: string;
	readonly name?: string;
	readonly description?: string;
	readonly audience?: SkillAudienceDto;
	readonly bannedWords?: readonly string[];
	readonly content?: string;
	readonly enabled?: boolean;
}

export interface UpdateStorySkillRequest {
	readonly enabled?: boolean;
	readonly markdown?: string;
	readonly name?: string;
	readonly description?: string;
	readonly audience?: SkillAudienceDto;
	readonly bannedWords?: readonly string[];
	readonly content?: string;
}

export interface StorySkillMutationResponse {
	readonly storyId: string;
	readonly skill: StorySkillView;
	readonly skills: readonly StorySkillView[];
}

export interface DeleteStorySkillResponse {
	readonly storyId: string;
	readonly deleted: boolean;
	readonly skills: readonly StorySkillView[];
}
