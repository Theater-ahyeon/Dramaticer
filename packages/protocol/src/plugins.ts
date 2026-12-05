import type {
	CapabilityGroup,
	CordisPluginDescriptor,
	ExtensionUninstallPolicy,
	LoreMigrationResult,
	LoreMigrationStatus,
	PluginExclusivity,
	PluginOrigin,
	PluginScope,
	StoryPluginConflict,
	StoryPluginConflictKind,
	StoryPluginOverrides,
	StoryPluginProfile,
	StoryPluginProfileId,
	StoryPluginSwitchSuggestion,
} from "@dramaticer/core";

export type {
	CapabilityGroup,
	CordisPluginDescriptor,
	ExtensionUninstallPolicy,
	LoreMigrationResult,
	LoreMigrationStatus,
	PluginExclusivity,
	PluginOrigin,
	PluginScope,
	StoryPluginConflict,
	StoryPluginConflictKind,
	StoryPluginOverrides,
	StoryPluginProfile,
	StoryPluginProfileId,
	StoryPluginSwitchSuggestion,
};

export interface StoryPluginItemView extends CordisPluginDescriptor {
	readonly enabled: boolean;
	readonly capabilityGroupLabel: string;
}

export type StoryPluginProfileView = StoryPluginProfile;
export type StoryPluginConflictView = StoryPluginConflict;
export type LoreMigrationStatusView = LoreMigrationStatus;
export type MigrateLoreResult = LoreMigrationResult;

export interface StoryPluginsView {
	readonly storyId: string;
	readonly profileId: StoryPluginProfileId | null;
	readonly scopeRevision: number;
	readonly profiles: readonly StoryPluginProfileView[];
	readonly plugins: readonly StoryPluginItemView[];
	readonly options: Readonly<
		Record<string, Readonly<Record<string, boolean | number | string | null>>>
	>;
	readonly loreMigration: LoreMigrationStatusView;
}

export interface UpdateStoryPluginsRequest {
	readonly profileId?: StoryPluginProfileId | null;
	readonly switches?: Readonly<Record<string, boolean>>;
	readonly options?: Readonly<
		Record<string, Readonly<Record<string, boolean | number | string | null>>>
	>;
}

export interface StoryPluginConflictErrorDetails {
	readonly conflicts: readonly StoryPluginConflictView[];
	readonly suggestions: readonly StoryPluginSwitchSuggestion[];
}

export interface GlobalPluginsView {
	readonly plugins: readonly StoryPluginItemView[];
	readonly switches: Readonly<Record<string, boolean>>;
}

export interface UpdateGlobalPluginsRequest {
	readonly switches: Readonly<Record<string, boolean>>;
}
