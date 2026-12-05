import type {
	CanonBookDetailView,
	CanonBookView,
	CanonBooksView,
	CanonChapterDetailView,
	CanonChapterExtractRequest,
	CanonChapterRecord,
	CanonChapterUpdateRequest,
	CanonCompiledView,
	CanonEstimateView,
	CanonEventEditRequest,
	CanonEventRollbackRequest,
	CanonExtractionOverviewView,
	CanonExtractionView,
	CanonPackageView,
	ImportCanonBookRequest,
	ImportCanonBookResult,
	ImportCanonPackageRequest,
	ImportCanonPackageResult,
	StartCanonStoryRequest,
	StartCanonStoryResult,
	StoryCanonCursorRequest,
	StoryCanonCursorResult,
	StoryCanonPageView,
	StoryCanonSettingsRequest,
	StoryCanonView,
} from "@dramaticer/protocol";
import {
	type HttpTransport,
	canonBookPath,
	queryText,
	storyPath,
} from "./http";

export function createCanonApi(http: HttpTransport) {
	return {
		listCanonBooks: async (): Promise<readonly CanonBookView[]> => {
			const view = await http.json<CanonBooksView>("GET", "/api/canon/books");
			return view.books;
		},

		importCanonBook: async (
			request: ImportCanonBookRequest,
		): Promise<ImportCanonBookResult> => {
			return http.json<ImportCanonBookResult>(
				"POST",
				"/api/canon/books",
				request,
			);
		},

		getCanonBook: async (bookId: string): Promise<CanonBookDetailView> => {
			return http.json<CanonBookDetailView>("GET", canonBookPath(bookId));
		},

		getCanonChapter: async (
			bookId: string,
			chapterId: string,
		): Promise<CanonChapterRecord> => {
			const view = await http.json<CanonChapterDetailView>(
				"GET",
				`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}`,
			);
			return view.chapter;
		},

		updateCanonChapter: async (
			bookId: string,
			chapterId: string,
			request: CanonChapterUpdateRequest,
		): Promise<CanonChapterRecord> => {
			const view = await http.json<CanonChapterDetailView>(
				"PATCH",
				`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}`,
				request,
			);
			return view.chapter;
		},

		mergeCanonChapter: async (
			bookId: string,
			chapterId: string,
		): Promise<CanonBookDetailView> => {
			return http.json<CanonBookDetailView>(
				"POST",
				`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}/merge-next`,
			);
		},

		splitCanonChapter: async (
			bookId: string,
			chapterId: string,
			paragraphIndex: number,
		): Promise<CanonBookDetailView> => {
			return http.json<CanonBookDetailView>(
				"POST",
				`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}/split`,
				{ paragraphIndex },
			);
		},

		deleteCanonBook: async (bookId: string): Promise<void> => {
			await http.send("DELETE", canonBookPath(bookId));
		},

		getCanonEstimate: async (bookId: string): Promise<CanonEstimateView> => {
			return http.json<CanonEstimateView>(
				"GET",
				`${canonBookPath(bookId)}/estimate`,
			);
		},

		getCanonExtraction: async (
			bookId: string,
			chapterId?: string,
		): Promise<CanonExtractionView> => {
			const query = new URLSearchParams();
			if (chapterId !== undefined) query.set("chapterId", chapterId);
			return http.json<CanonExtractionView>(
				"GET",
				`${canonBookPath(bookId)}/extract${queryText(query)}`,
			);
		},

		startCanonExtraction: async (
			bookId: string,
		): Promise<CanonExtractionView> => {
			return http.json<CanonExtractionView>(
				"POST",
				`${canonBookPath(bookId)}/extract/start`,
			);
		},

		pauseCanonExtraction: async (
			bookId: string,
		): Promise<CanonExtractionView> => {
			return http.json<CanonExtractionView>(
				"POST",
				`${canonBookPath(bookId)}/extract/pause`,
			);
		},

		reextractCanonChapter: async (
			bookId: string,
			chapterId: string,
			request: CanonChapterExtractRequest,
		): Promise<CanonExtractionView> => {
			return http.json<CanonExtractionView>(
				"POST",
				`${canonBookPath(bookId)}/chapters/${encodeURIComponent(chapterId)}/extract`,
				request,
			);
		},

		getCanonExtractionOverview:
			async (): Promise<CanonExtractionOverviewView> => {
				return http.json<CanonExtractionOverviewView>(
					"GET",
					"/api/canon/extract",
				);
			},

		/** 全书汇编：合并别名、排时间线、生成实体页；后台跑。 */
		compileCanonBook: async (bookId: string): Promise<CanonCompiledView> => {
			return http.json<CanonCompiledView>(
				"POST",
				`${canonBookPath(bookId)}/compile`,
			);
		},

		getCanonCompiled: async (
			bookId: string,
			upToChapter?: number,
		): Promise<CanonCompiledView> => {
			const query = new URLSearchParams();
			if (upToChapter !== undefined) {
				query.set("upToChapter", String(upToChapter));
			}
			return http.json<CanonCompiledView>(
				"GET",
				`${canonBookPath(bookId)}/compiled${queryText(query)}`,
			);
		},

		exportCanonPackage: async (
			bookId: string,
			includeText: boolean,
		): Promise<CanonPackageView> => {
			const query = new URLSearchParams({
				includeText: includeText ? "1" : "0",
			});
			return http.json<CanonPackageView>(
				"GET",
				`${canonBookPath(bookId)}/export${queryText(query)}`,
			);
		},

		importCanonPackage: async (
			request: ImportCanonPackageRequest,
		): Promise<ImportCanonPackageResult> => {
			return http.json<ImportCanonPackageResult>(
				"POST",
				"/api/canon/packages/import",
				request,
			);
		},

		/** 一步建故事并装原著；可选叠加一张角色卡提供文风与规则。 */
		startCanonStory: async (
			request: StartCanonStoryRequest,
		): Promise<StartCanonStoryResult> => {
			return http.json<StartCanonStoryResult>(
				"POST",
				"/api/canon/start-story",
				request,
			);
		},

		getStoryCanon: async (storyId: string): Promise<StoryCanonView> => {
			return http.json<StoryCanonView>("GET", `${storyPath(storyId)}/canon`);
		},

		getStoryCanonPage: async (storyId: string): Promise<StoryCanonPageView> => {
			return http.json<StoryCanonPageView>(
				"GET",
				`${storyPath(storyId)}/canon/page`,
			);
		},

		editCanonEvent: async (
			storyId: string,
			eventId: number,
			request: CanonEventEditRequest,
		): Promise<StoryCanonPageView> => {
			return http.json<StoryCanonPageView>(
				"POST",
				`${storyPath(storyId)}/canon/events/${eventId}/edit`,
				request,
			);
		},

		rollbackCanonEvent: async (
			storyId: string,
			eventId: number,
			request: CanonEventRollbackRequest,
		): Promise<StoryCanonPageView> => {
			return http.json<StoryCanonPageView>(
				"POST",
				`${storyPath(storyId)}/canon/events/${eventId}/rollback`,
				request,
			);
		},

		updateStoryCanonSettings: async (
			storyId: string,
			request: StoryCanonSettingsRequest,
		): Promise<StoryCanonView> => {
			return http.json<StoryCanonView>(
				"PATCH",
				`${storyPath(storyId)}/canon/settings`,
				request,
			);
		},

		startCanonFromHere: async (
			storyId: string,
			request: StoryCanonCursorRequest,
		): Promise<StoryCanonCursorResult> => {
			return http.json<StoryCanonCursorResult>(
				"POST",
				`${storyPath(storyId)}/canon/cursor`,
				request,
			);
		},

		advanceCanon: async (
			storyId: string,
			count: number,
		): Promise<StoryCanonView> => {
			return http.json<StoryCanonView>(
				"POST",
				`${storyPath(storyId)}/canon/advance`,
				{ count },
			);
		},
	};
}

export type CanonApi = ReturnType<typeof createCanonApi>;
