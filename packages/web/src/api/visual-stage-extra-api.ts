import type {
	ImagePromptRequest,
	ImageWorkflowView,
	NodeImageRecord,
	NovelAiParameters,
} from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport, nodePath } from "./http";

/** 视觉舞台补充客户端（楼层生图与 NovelAI 模板保存，严守 G9 权威 DTO）。 */
export function createVisualStageExtraApi(http: HttpTransport) {
	return {
		async generateNodeImage(
			nodeId: string,
			request: ImagePromptRequest,
		): Promise<NodeImageRecord> {
			return http.json<NodeImageRecord>(
				"POST",
				`${nodePath(nodeId)}/images`,
				request,
			);
		},

		async saveNovelAiTemplate(request: {
			readonly name: string;
			readonly parameters: NovelAiParameters;
			readonly provider?: string;
		}): Promise<ImageWorkflowView> {
			return http.json<ImageWorkflowView>(
				"POST",
				"/api/images/workflows/novelai",
				request,
			);
		},
	};
}

export type VisualStageExtraApi = ReturnType<typeof createVisualStageExtraApi>;

export function createVisualStageExtraClient(
	options: ApiClientOptions = {},
): VisualStageExtraApi {
	return createVisualStageExtraApi(new HttpTransport(options));
}

export const visualStageExtraApi: VisualStageExtraApi =
	createVisualStageExtraClient();
