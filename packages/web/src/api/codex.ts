import type {
	CodexAxiomResult,
	CodexDeleteResult,
	CodexMigrateLoreResult,
	CodexProfileResult,
	CodexRelationResult,
	CodexThreadResult,
	CreateCodexEntityRequest,
	UpdateEntityProfileRequest,
	UpsertEntityRelationRequest,
	UpsertOpenThreadRequest,
	UpsertWorldAxiomRequest,
	WorldCodexView,
} from "@dramaticer/protocol";
import { type HttpTransport, storyPath } from "./http";

export function createCodexApi(http: HttpTransport) {
	return {
		getCodex: async (storyId: string): Promise<WorldCodexView> => {
			return http.json<WorldCodexView>("GET", `${storyPath(storyId)}/codex`);
		},

		createCodexAxiom: async (
			storyId: string,
			request: UpsertWorldAxiomRequest,
		): Promise<CodexAxiomResult> => {
			return http.json<CodexAxiomResult>(
				"POST",
				`${storyPath(storyId)}/codex/axioms`,
				request,
			);
		},

		updateCodexAxiom: async (
			storyId: string,
			axiomId: string,
			request: UpsertWorldAxiomRequest,
		): Promise<CodexAxiomResult> => {
			return http.json<CodexAxiomResult>(
				"PUT",
				`${storyPath(storyId)}/codex/axioms/${encodeURIComponent(axiomId)}`,
				request,
			);
		},

		deleteCodexAxiom: async (
			storyId: string,
			axiomId: string,
		): Promise<CodexDeleteResult> => {
			return http.json<CodexDeleteResult>(
				"DELETE",
				`${storyPath(storyId)}/codex/axioms/${encodeURIComponent(axiomId)}`,
			);
		},

		createCodexEntity: async (
			storyId: string,
			request: CreateCodexEntityRequest,
		): Promise<CodexProfileResult> => {
			return http.json<CodexProfileResult>(
				"POST",
				`${storyPath(storyId)}/codex/entities`,
				request,
			);
		},

		updateCodexEntityProfile: async (
			storyId: string,
			entityId: string,
			request: UpdateEntityProfileRequest,
		): Promise<CodexProfileResult> => {
			return http.json<CodexProfileResult>(
				"PUT",
				`${storyPath(storyId)}/codex/entities/${encodeURIComponent(entityId)}/profile`,
				request,
			);
		},

		createCodexRelation: async (
			storyId: string,
			request: UpsertEntityRelationRequest,
		): Promise<CodexRelationResult> => {
			return http.json<CodexRelationResult>(
				"POST",
				`${storyPath(storyId)}/codex/relations`,
				request,
			);
		},

		deleteCodexRelation: async (
			storyId: string,
			relationId: string,
		): Promise<CodexDeleteResult> => {
			return http.json<CodexDeleteResult>(
				"DELETE",
				`${storyPath(storyId)}/codex/relations/${encodeURIComponent(relationId)}`,
			);
		},

		createCodexThread: async (
			storyId: string,
			request: UpsertOpenThreadRequest,
		): Promise<CodexThreadResult> => {
			return http.json<CodexThreadResult>(
				"POST",
				`${storyPath(storyId)}/codex/threads`,
				request,
			);
		},

		updateCodexThread: async (
			storyId: string,
			threadId: string,
			request: UpsertOpenThreadRequest,
		): Promise<CodexThreadResult> => {
			return http.json<CodexThreadResult>(
				"PUT",
				`${storyPath(storyId)}/codex/threads/${encodeURIComponent(threadId)}`,
				request,
			);
		},

		deleteCodexThread: async (
			storyId: string,
			threadId: string,
		): Promise<CodexDeleteResult> => {
			return http.json<CodexDeleteResult>(
				"DELETE",
				`${storyPath(storyId)}/codex/threads/${encodeURIComponent(threadId)}`,
			);
		},

		migrateCodexLore: async (
			storyId: string,
		): Promise<CodexMigrateLoreResult> => {
			return http.json<CodexMigrateLoreResult>(
				"POST",
				`${storyPath(storyId)}/codex/migrate-lore`,
			);
		},
	};
}

export type CodexApi = ReturnType<typeof createCodexApi>;
