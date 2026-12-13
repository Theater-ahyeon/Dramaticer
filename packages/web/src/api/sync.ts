import type {
	RetractNodeRequest,
	RetractNodeResponse,
	StoryPurgedView,
	SyncApplyDeltaRequest,
	SyncApplyDeltaResponse,
	SyncAutoStatusResponse,
	SyncBlobFetchResponse,
	SyncExportDeltaRequest,
	SyncExportDeltaResponse,
	SyncOplogListResponse,
	SyncRunResponse,
	UpdateSyncAutoConfigRequest,
} from "@dramaticer/protocol";
import { HttpTransport, queryText, storyPath } from "./http";

export function createSyncApi(http: HttpTransport) {
	return {
		async getSyncOplog(
			params: {
				readonly sinceSeq?: number;
				readonly sinceHlc?: string;
				readonly limit?: number;
			} = {},
		): Promise<SyncOplogListResponse> {
			const query = new URLSearchParams();
			if (params.sinceSeq !== undefined) {
				query.set("sinceSeq", String(params.sinceSeq));
			}
			if (params.sinceHlc !== undefined && params.sinceHlc.length > 0) {
				query.set("sinceHlc", params.sinceHlc);
			}
			if (params.limit !== undefined) {
				query.set("limit", String(params.limit));
			}
			return http.json<SyncOplogListResponse>(
				"GET",
				`/api/sync/oplog${queryText(query)}`,
			);
		},

		async exportSyncDelta(
			request: SyncExportDeltaRequest,
		): Promise<SyncExportDeltaResponse> {
			return http.json<SyncExportDeltaResponse>(
				"POST",
				"/api/sync/export-delta",
				request,
			);
		},

		async applySyncDelta(
			request: SyncApplyDeltaRequest,
		): Promise<SyncApplyDeltaResponse> {
			return http.json<SyncApplyDeltaResponse>(
				"POST",
				"/api/sync/apply-delta",
				request,
			);
		},

		async getSyncAutoStatus(): Promise<SyncAutoStatusResponse> {
			return http.json<SyncAutoStatusResponse>("GET", "/api/sync/status");
		},

		async updateSyncAutoConfig(
			request: UpdateSyncAutoConfigRequest,
		): Promise<SyncAutoStatusResponse> {
			return http.json<SyncAutoStatusResponse>(
				"PUT",
				"/api/sync/config",
				request,
			);
		},

		async triggerSyncNow(): Promise<SyncRunResponse> {
			return http.json<SyncRunResponse>("POST", "/api/sync/run", {});
		},

		async fetchSyncBlob(sha256: string): Promise<SyncBlobFetchResponse> {
			return http.json<SyncBlobFetchResponse>(
				"POST",
				`/api/sync/blobs/${encodeURIComponent(sha256)}/fetch`,
				{},
			);
		},

		async deleteStoryPermanently(storyId: string): Promise<StoryPurgedView> {
			return http.json<StoryPurgedView>(
				"DELETE",
				`${storyPath(storyId)}?permanent=true`,
			);
		},

		async retractNode(
			storyId: string,
			nodeId: string,
			request: RetractNodeRequest = {},
		): Promise<RetractNodeResponse> {
			return http.json<RetractNodeResponse>(
				"POST",
				`${storyPath(storyId)}/nodes/${encodeURIComponent(nodeId)}/retract`,
				request,
			);
		},
	};
}

export type SyncApi = ReturnType<typeof createSyncApi>;

/** 独立自动同步客户端实例（不耦合 `client.ts`）。 */
export const syncAutoApi = createSyncApi(new HttpTransport());
