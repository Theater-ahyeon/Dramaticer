import type {
	StageExpressionImportRequest,
	StageExpressionImportResult,
	StageExpressionsView,
} from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport, storyPath } from "./http";

/** 构造视觉舞台角色表情立绘接口路径。 */
export function buildStageExpressionsPath(storyId: string): string {
	return `${storyPath(storyId)}/visual-stage/expressions`;
}

/** 视觉舞台角色表情立绘客户端（严守 G9 权威 DTO，不修改 client.ts）。 */
export function createStageExpressionsApi(http: HttpTransport) {
	return {
		async listStageExpressions(storyId: string): Promise<StageExpressionsView> {
			return http.json<StageExpressionsView>(
				"GET",
				buildStageExpressionsPath(storyId),
			);
		},

		async importStageExpressions(
			storyId: string,
			request: StageExpressionImportRequest,
		): Promise<StageExpressionImportResult> {
			return http.json<StageExpressionImportResult>(
				"POST",
				`${buildStageExpressionsPath(storyId)}/import`,
				request,
			);
		},
	};
}

export type StageExpressionsApi = ReturnType<typeof createStageExpressionsApi>;

export function createStageExpressionsClient(
	options: ApiClientOptions = {},
): StageExpressionsApi {
	return createStageExpressionsApi(new HttpTransport(options));
}

export const stageExpressionsApi: StageExpressionsApi =
	createStageExpressionsClient();
