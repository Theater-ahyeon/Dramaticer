import type {
	CodexRoleInStory,
	CodexSecret,
	EntityKind,
	MemorySecret,
	MemoryStateItem,
	OpenThreadStatus,
	WorldAxiom,
} from "@dramaticer/core";
import type { MigrateLoreResult } from "./plugins.js";

export type { CodexRoleInStory, CodexSecret, OpenThreadStatus, WorldAxiom };

export type CodexSecretDto = CodexSecret;
export type WorldAxiomView = WorldAxiom;

export interface UpsertWorldAxiomRequest {
	readonly title: string;
	readonly content: string;
	readonly sortOrder?: number;
	readonly enabled?: boolean;
}

export interface EntityProfileView {
	readonly entityId: string;
	readonly storyId: string;
	readonly name: string;
	readonly kind: EntityKind;
	readonly aliases: readonly string[];
	readonly roleInStory: CodexRoleInStory;
	readonly summary: string;
	readonly publicProfile: string;
	readonly deepProfile: string;
	readonly secrets: readonly CodexSecretDto[];
	readonly habits: readonly string[];
	readonly isFallback: boolean;
	readonly updatedAt: string;
}

export interface CreateCodexEntityRequest {
	readonly name: string;
	readonly kind?: EntityKind;
	readonly aliases?: readonly string[];
	readonly roleInStory?: CodexRoleInStory;
	readonly summary?: string;
	readonly publicProfile?: string;
	readonly deepProfile?: string;
	readonly secrets?: readonly CodexSecretDto[];
	readonly habits?: readonly string[];
}

export interface UpdateEntityProfileRequest {
	readonly roleInStory: CodexRoleInStory;
	readonly summary?: string;
	readonly publicProfile?: string;
	readonly deepProfile?: string;
	readonly secrets?: readonly CodexSecretDto[];
	readonly habits?: readonly string[];
}

export interface EntityRelationView {
	readonly id: string;
	readonly storyId: string;
	readonly sourceEntityId: string;
	readonly sourceName: string;
	readonly relationType: string;
	readonly targetEntityId: string;
	readonly targetName: string;
	readonly note: string;
	readonly anchorNodeId: string | null;
	readonly updatedAt: string;
}

export interface UpsertEntityRelationRequest {
	readonly sourceEntityId: string;
	readonly relationType: string;
	readonly targetEntityId: string;
	readonly note?: string;
	readonly anchorNodeId?: string | null;
}

export interface OpenThreadView {
	readonly id: string;
	readonly storyId: string;
	readonly title: string;
	readonly status: OpenThreadStatus;
	readonly entityIds: readonly string[];
	readonly entityNames: readonly string[];
	readonly locationEntityId: string | null;
	readonly locationName: string | null;
	readonly sourceNodeId: string | null;
	readonly resolvedNodeId: string | null;
	readonly updatedAt: string;
}

export interface UpsertOpenThreadRequest {
	readonly title: string;
	readonly status?: OpenThreadStatus;
	readonly entityIds?: readonly string[];
	readonly locationEntityId?: string | null;
	readonly sourceNodeId?: string | null;
	readonly resolvedNodeId?: string | null;
}

export interface WorldCodexView {
	readonly storyId: string;
	readonly codexRevision: number;
	readonly worldCodexEnabled: boolean;
	readonly hasNativeProfiles: boolean;
	readonly axioms: readonly WorldAxiomView[];
	readonly profiles: readonly EntityProfileView[];
	readonly relations: readonly EntityRelationView[];
	readonly threads: readonly OpenThreadView[];
	readonly pendingLoreMigrationCount: number;
}

export interface CodexAxiomResult {
	readonly axiom: WorldAxiomView;
	readonly codexRevision: number;
}

export interface CodexDeleteResult {
	readonly ok: true;
	readonly codexRevision: number;
}

export interface CodexProfileResult {
	readonly profile: EntityProfileView;
	readonly codexRevision: number;
}

export interface CodexRelationResult {
	readonly relation: EntityRelationView;
	readonly codexRevision: number;
}

export interface CodexThreadResult {
	readonly thread: OpenThreadView;
	readonly codexRevision: number;
}

export interface CodexMigrateLoreResult extends MigrateLoreResult {
	readonly codexRevision: number;
}

/** 实体 4 合 1 聚合视图（D15）：单次返回档案、关系、秘密与台账条目，消除速览卡 N+1 请求。 */
export interface EntityAggregateDto {
	readonly storyId: string;
	readonly entityId: string;
	readonly profile: EntityProfileView;
	readonly relations: readonly EntityRelationView[];
	readonly secrets: readonly MemorySecret[];
	readonly ledgerEntries: readonly MemoryStateItem[];
}
