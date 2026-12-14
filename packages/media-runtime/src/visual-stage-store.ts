import type { SqliteExtensionPort } from "@dramaticer/core";
import type {
	BackgroundAssetRecord,
	BackgroundAssetUpsertInput,
	CharacterOutfit,
	CharacterOutfitInput,
	CharacterVisualProfileRecord,
	ImageWorkflowRecord,
	NewNodeImageInput,
	NodeImageRecord,
	NodeImageRedrawOptions,
	SaveCharacterOutfitsInput,
	SaveCharacterVisualProfilesInput,
	SaveImageWorkflowInput,
	SaveTagLibraryEntriesInput,
	TagLibraryEntry,
	TagLibraryEntryInput,
} from "@dramaticer/protocol";
import {
	deleteBackgroundAsset,
	getBackgroundAsset,
	getBackgroundAssetBySceneKey,
	listBackgroundAssets,
	updateBackgroundAssetMedia,
	upsertBackgroundAsset,
} from "./repo-backgrounds.js";
import {
	countNodeImages,
	deleteNodeImage,
	failNodeImage,
	finishNodeImage,
	getNodeImage,
	insertNodeImage,
	listNodeImageNodeIds,
	listNodeImages,
	listNodeImagesForNodes,
	listPendingNodeImages,
	listStoryNodeImages,
	redrawNodeImage,
	requeueRunningNodeImages,
	retryNodeImage,
	startNodeImage,
} from "./repo-images.js";
import {
	type UpsertCharacterOutfitOptions,
	deleteCharacterOutfit,
	listCharacterOutfits,
	listTagLibraryEntries,
	replaceCharacterOutfits,
	replaceTagLibraryEntries,
	upsertCharacterOutfit,
	upsertTagLibraryEntry,
} from "./repo-library.js";
import {
	getCharacterVisualProfile,
	listCharacterVisualProfiles,
	saveCharacterVisualProfiles,
} from "./repo-profiles.js";
import {
	countNodeImagesForWorkflow,
	deleteImageWorkflow,
	getImageWorkflow,
	listImageWorkflows,
	saveImageWorkflow,
} from "./repo-workflows.js";

/** 基于 Core 受控 SqliteExtensionPort 的视觉舞台扩展仓储。 */
export class VisualStageStore {
	readonly #db: SqliteExtensionPort;

	constructor(db: SqliteExtensionPort) {
		this.#db = db;
	}

	get db(): SqliteExtensionPort {
		return this.#db;
	}

	listCharacterVisualProfiles(storyId: string): CharacterVisualProfileRecord[] {
		return listCharacterVisualProfiles(this.#db, storyId);
	}

	getCharacterVisualProfile(
		storyId: string,
		character: string,
	): CharacterVisualProfileRecord | null {
		return getCharacterVisualProfile(this.#db, storyId, character);
	}

	saveCharacterVisualProfiles(
		input: SaveCharacterVisualProfilesInput,
	): CharacterVisualProfileRecord[] {
		return saveCharacterVisualProfiles(this.#db, input);
	}

	listImageWorkflows(): ImageWorkflowRecord[] {
		return listImageWorkflows(this.#db);
	}

	getImageWorkflow(id: string): ImageWorkflowRecord | null {
		return getImageWorkflow(this.#db, id);
	}

	saveImageWorkflow(input: SaveImageWorkflowInput): ImageWorkflowRecord {
		return saveImageWorkflow(this.#db, input);
	}

	deleteImageWorkflow(id: string): void {
		deleteImageWorkflow(this.#db, id);
	}

	countNodeImagesForWorkflow(workflowId: string): number {
		return countNodeImagesForWorkflow(this.#db, workflowId);
	}

	listNodeImages(nodeId: string): NodeImageRecord[] {
		return listNodeImages(this.#db, nodeId);
	}

	listNodeImagesForNodes(nodeIds: readonly string[]): NodeImageRecord[] {
		return listNodeImagesForNodes(this.#db, nodeIds);
	}

	listStoryNodeImages(storyId: string): NodeImageRecord[] {
		return listStoryNodeImages(this.#db, storyId);
	}

	listPendingNodeImages(storyId: string): NodeImageRecord[] {
		return listPendingNodeImages(this.#db, storyId);
	}

	getNodeImage(id: string): NodeImageRecord | null {
		return getNodeImage(this.#db, id);
	}

	countNodeImages(nodeId: string): number {
		return countNodeImages(this.#db, nodeId);
	}

	listNodeImageNodeIds(storyId: string): string[] {
		return listNodeImageNodeIds(this.#db, storyId);
	}

	insertNodeImage(input: NewNodeImageInput): NodeImageRecord {
		return insertNodeImage(this.#db, input);
	}

	startNodeImage(
		id: string,
		patch: {
			readonly prompt: string;
			readonly negativePrompt: string;
			readonly updatedAt?: string;
		},
	): NodeImageRecord {
		return startNodeImage(this.#db, id, patch);
	}

	finishNodeImage(
		id: string,
		output: {
			readonly fileName: string;
			readonly mediaType: string;
			readonly width: number;
			readonly height: number;
			readonly updatedAt?: string;
		},
	): NodeImageRecord {
		return finishNodeImage(this.#db, id, output);
	}

	failNodeImage(
		id: string,
		input: {
			readonly error: string;
			readonly maxAttempts: number;
			readonly updatedAt?: string;
		},
	): NodeImageRecord {
		return failNodeImage(this.#db, id, input);
	}

	requeueRunningNodeImages(storyId?: string): number {
		return requeueRunningNodeImages(this.#db, storyId);
	}

	retryNodeImage(id: string): NodeImageRecord {
		return retryNodeImage(this.#db, id);
	}

	redrawNodeImage(
		id: string,
		options: NodeImageRedrawOptions,
	): NodeImageRecord {
		return redrawNodeImage(this.#db, id, options);
	}

	deleteNodeImage(id: string): NodeImageRecord {
		return deleteNodeImage(this.#db, id);
	}

	listCharacterOutfits(storyId: string): CharacterOutfit[] {
		return listCharacterOutfits(this.#db, storyId);
	}

	replaceCharacterOutfits(input: SaveCharacterOutfitsInput): CharacterOutfit[] {
		return replaceCharacterOutfits(this.#db, input);
	}

	upsertCharacterOutfit(
		input: CharacterOutfitInput,
		options?: UpsertCharacterOutfitOptions,
	): CharacterOutfit {
		return upsertCharacterOutfit(this.#db, input, options);
	}

	deleteCharacterOutfit(id: string): boolean {
		return deleteCharacterOutfit(this.#db, id);
	}

	listTagLibraryEntries(storyId: string): TagLibraryEntry[] {
		return listTagLibraryEntries(this.#db, storyId);
	}

	replaceTagLibraryEntries(
		input: SaveTagLibraryEntriesInput,
	): TagLibraryEntry[] {
		return replaceTagLibraryEntries(this.#db, input);
	}

	upsertTagLibraryEntry(input: TagLibraryEntryInput): TagLibraryEntry {
		return upsertTagLibraryEntry(this.#db, input);
	}

	listBackgroundAssets(storyId: string): BackgroundAssetRecord[] {
		return listBackgroundAssets(this.#db, storyId);
	}

	getBackgroundAsset(id: string): BackgroundAssetRecord | null {
		return getBackgroundAsset(this.#db, id);
	}

	getBackgroundAssetBySceneKey(
		storyId: string,
		sceneKey: string,
	): BackgroundAssetRecord | null {
		return getBackgroundAssetBySceneKey(this.#db, storyId, sceneKey);
	}

	upsertBackgroundAsset(
		storyId: string,
		input: BackgroundAssetUpsertInput,
	): BackgroundAssetRecord {
		return upsertBackgroundAsset(this.#db, storyId, input);
	}

	updateBackgroundAssetMedia(
		id: string,
		mediaPath: string | null,
		updatedAt?: string,
	): BackgroundAssetRecord {
		return updateBackgroundAssetMedia(this.#db, id, mediaPath, updatedAt);
	}

	deleteBackgroundAsset(id: string): boolean {
		return deleteBackgroundAsset(this.#db, id);
	}
}

export function visualStageStore(db: SqliteExtensionPort): VisualStageStore {
	return new VisualStageStore(db);
}
