import type {
	LoreBatchAction,
	LoreBatchRequest,
	LoreBatchResponse,
} from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport, storyPath } from "./http";

/** 构造世界书条目原子批量管理接口路径。 */
export function buildLoreBatchPath(storyId: string): string {
	return `${storyPath(storyId)}/lore/batch`;
}

/** 世界书条目批量管理客户端（复用协议权威 DTO 与统一 HttpTransport，不修改 client.ts）。 */
export class LoreBatchApi {
	private readonly http: HttpTransport;

	constructor(options: ApiClientOptions = {}) {
		this.http = new HttpTransport(options);
	}

	async batchEntries(
		storyId: string,
		request: LoreBatchRequest,
		signal?: AbortSignal,
	): Promise<LoreBatchResponse> {
		const path = buildLoreBatchPath(storyId);
		if (signal === undefined) {
			return this.http.json<LoreBatchResponse>("POST", path, request);
		}
		const response = await this.http.send("POST", path, request, signal);
		return (await response.json()) as LoreBatchResponse;
	}

	async runAction(
		storyId: string,
		action: LoreBatchAction,
		entryIds: readonly string[],
		signal?: AbortSignal,
	): Promise<LoreBatchResponse> {
		return this.batchEntries(storyId, { action, entryIds }, signal);
	}
}

export const loreBatchApi = new LoreBatchApi();
