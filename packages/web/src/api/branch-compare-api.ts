import type { BranchCompareView } from "@dramaticer/protocol";
import {
	type ApiClientOptions,
	HttpTransport,
	queryText,
	storyPath,
} from "./http";

/** 构造只读双分支对比接口路径。 */
export function buildBranchComparePath(
	storyId: string,
	leftNodeId: string,
	rightNodeId: string,
): string {
	const query = new URLSearchParams({
		left: leftNodeId,
		right: rightNodeId,
	});
	return `${storyPath(storyId)}/branches/compare${queryText(query)}`;
}

/** 分支差异对比客户端（复用协议权威 DTO 与统一 HttpTransport，不修改 client.ts）。 */
export class BranchCompareApi {
	private readonly http: HttpTransport;

	constructor(options: ApiClientOptions = {}) {
		this.http = new HttpTransport(options);
	}

	async compareBranches(
		storyId: string,
		leftNodeId: string,
		rightNodeId: string,
		signal?: AbortSignal,
	): Promise<BranchCompareView> {
		const path = buildBranchComparePath(storyId, leftNodeId, rightNodeId);
		if (signal === undefined) {
			return this.http.json<BranchCompareView>("GET", path);
		}
		const response = await this.http.send("GET", path, undefined, signal);
		return (await response.json()) as BranchCompareView;
	}
}

export const branchCompareApi = new BranchCompareApi();
