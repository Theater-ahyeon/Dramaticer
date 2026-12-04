import {
	type RecordSandboxRejectionInput,
	SANDBOX_REJECTION_KINDS,
	type SandboxRejection,
	type SandboxRejectionKind,
	isSandboxRejectionKind,
} from "../domain/sandbox.js";
import type { StoryStore } from "../store/story-store.js";

export {
	type RecordSandboxRejectionInput,
	SANDBOX_REJECTION_KINDS,
	type SandboxRejection,
	type SandboxRejectionKind,
	isSandboxRejectionKind,
};

export function recordSandboxRejection(
	store: StoryStore,
	input: RecordSandboxRejectionInput,
): SandboxRejection {
	return store.recordSandboxRejection(input);
}

export function listSandboxRejections(
	store: StoryStore,
	storyId: string,
	limit = 50,
): readonly SandboxRejection[] {
	return store.listSandboxRejections(storyId, limit);
}
