import type {
	CharacterOutfit,
	CharacterVisualProfile,
	ImageReplacementRule,
	NodeImageRecord,
	TagLibraryEntry,
} from "@dramaticer/core";
import type {
	ImageProvidersView,
	ImageWorkflowDetectRequest,
	ImageWorkflowDetectionView,
	ImageWorkflowImportRequest,
	ImageWorkflowView,
	ImageWorkflowsView,
	NodeImage,
	NodeImageDeleteResult,
	NodeImageRedrawRequest,
	NodeImagesView,
	StoryCharacterOutfitsView,
	StoryImageImportRequest,
	StoryImageImportResult,
	StoryImageOrganizeResult,
	StoryImageOrganizerEntriesView,
	StoryImageOrganizerRulesView,
	StoryTagLibraryView,
	StoryVisualProfileGenerateResult,
	StoryVisualProfilesView,
} from "@dramaticer/protocol";
import { type HttpTransport, nodePath, storyPath } from "./http";

export function createImagesApi(http: HttpTransport) {
	return {
		getNodeImages: async (nodeId: string): Promise<NodeImagesView> => {
			return http.json<NodeImagesView>("GET", `${nodePath(nodeId)}/images`);
		},

		retryImage: async (imageId: string): Promise<NodeImageRecord> => {
			return http.json<NodeImageRecord>(
				"POST",
				`/api/images/${encodeURIComponent(imageId)}/retry`,
			);
		},

		redrawImage: async (
			imageId: string,
			request: NodeImageRedrawRequest,
		): Promise<NodeImage> => {
			return http.json<NodeImage>(
				"POST",
				`/api/images/${encodeURIComponent(imageId)}/redraw`,
				request,
			);
		},

		deleteImage: async (imageId: string): Promise<NodeImageDeleteResult> => {
			return http.json<NodeImageDeleteResult>(
				"DELETE",
				`/api/images/${encodeURIComponent(imageId)}`,
			);
		},

		getImageProviders: async (): Promise<ImageProvidersView> => {
			return http.json<ImageProvidersView>("GET", "/api/images/providers");
		},

		getImageWorkflows: async (): Promise<ImageWorkflowsView> => {
			return http.json<ImageWorkflowsView>("GET", "/api/images/workflows");
		},

		detectImageWorkflow: async (
			request: ImageWorkflowDetectRequest,
		): Promise<ImageWorkflowDetectionView> => {
			return http.json<ImageWorkflowDetectionView>(
				"POST",
				"/api/images/workflows/detect",
				request,
			);
		},

		importImageWorkflow: async (
			request: ImageWorkflowImportRequest,
		): Promise<ImageWorkflowView> => {
			return http.json<ImageWorkflowView>(
				"POST",
				"/api/images/workflows/import",
				request,
			);
		},

		deleteImageWorkflow: async (workflowId: string): Promise<void> => {
			await http.send(
				"DELETE",
				`/api/images/workflows/${encodeURIComponent(workflowId)}`,
			);
		},

		getVisualProfiles: async (
			storyId: string,
		): Promise<StoryVisualProfilesView> => {
			return http.json<StoryVisualProfilesView>(
				"GET",
				`${storyPath(storyId)}/visual-profiles`,
			);
		},

		generateVisualProfiles: async (
			storyId: string,
		): Promise<StoryVisualProfileGenerateResult> => {
			return http.json<StoryVisualProfileGenerateResult>(
				"POST",
				`${storyPath(storyId)}/visual-profiles/generate`,
			);
		},

		saveVisualProfiles: async (
			storyId: string,
			profiles: readonly CharacterVisualProfile[],
		): Promise<StoryVisualProfilesView> => {
			return http.json<StoryVisualProfilesView>(
				"PUT",
				`${storyPath(storyId)}/visual-profiles`,
				{ profiles },
			);
		},

		getCharacterOutfits: async (
			storyId: string,
		): Promise<StoryCharacterOutfitsView> => {
			return http.json<StoryCharacterOutfitsView>(
				"GET",
				`${storyPath(storyId)}/outfits`,
			);
		},

		saveCharacterOutfits: async (
			storyId: string,
			outfits: readonly CharacterOutfit[],
		): Promise<StoryCharacterOutfitsView> => {
			return http.json<StoryCharacterOutfitsView>(
				"PUT",
				`${storyPath(storyId)}/outfits`,
				{ outfits },
			);
		},

		getStoryTagLibrary: async (
			storyId: string,
		): Promise<StoryTagLibraryView> => {
			return http.json<StoryTagLibraryView>(
				"GET",
				`${storyPath(storyId)}/image-tags`,
			);
		},

		saveStoryTagLibrary: async (
			storyId: string,
			entries: readonly TagLibraryEntry[],
		): Promise<StoryTagLibraryView> => {
			return http.json<StoryTagLibraryView>(
				"PUT",
				`${storyPath(storyId)}/image-tags`,
				{ entries },
			);
		},

		getImageOrganizerEntries: async (
			storyId: string,
		): Promise<StoryImageOrganizerEntriesView> => {
			return http.json<StoryImageOrganizerEntriesView>(
				"GET",
				`${storyPath(storyId)}/image-organizer/entries`,
			);
		},

		importStoryImage: async (
			storyId: string,
			request: StoryImageImportRequest,
		): Promise<StoryImageImportResult> => {
			return http.json<StoryImageImportResult>(
				"POST",
				`${storyPath(storyId)}/images/import-st`,
				request,
			);
		},

		getImageOrganizerRules: async (
			storyId: string,
		): Promise<StoryImageOrganizerRulesView> => {
			return http.json<StoryImageOrganizerRulesView>(
				"GET",
				`${storyPath(storyId)}/image-organizer/rules`,
			);
		},

		saveImageOrganizerRules: async (
			storyId: string,
			rules: {
				readonly trigger: string;
				readonly recentPromptHistory: number;
				readonly replacementRules: readonly ImageReplacementRule[];
			},
		): Promise<StoryImageOrganizerRulesView> => {
			return http.json<StoryImageOrganizerRulesView>(
				"PUT",
				`${storyPath(storyId)}/image-organizer/rules`,
				rules,
			);
		},

		organizeNodeImages: async (
			storyId: string,
			nodeId: string,
		): Promise<StoryImageOrganizeResult> => {
			return http.json<StoryImageOrganizeResult>(
				"POST",
				`${storyPath(storyId)}/nodes/${encodeURIComponent(nodeId)}/organize-images`,
			);
		},
	};
}

export type ImagesApi = ReturnType<typeof createImagesApi>;
