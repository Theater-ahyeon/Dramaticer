import type {
	StoryCompatDiagnosticView,
	StoryCompatProfileId,
	SwitchStoryCompatProfileRequest,
} from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport, storyPath } from "./http";

/** 故事级 Cordis 三层兼容诊断与档位热切换 API 客户端（复用 @dramaticer/protocol）。 */
export class StoryDiagnosticsApi {
	private readonly http: HttpTransport;

	constructor(options: ApiClientOptions = {}) {
		this.http = new HttpTransport(options);
	}

	async getStoryDiagnostics(
		storyId: string,
	): Promise<StoryCompatDiagnosticView> {
		return this.http.json<StoryCompatDiagnosticView>(
			"GET",
			`${storyPath(storyId)}/diagnostics`,
		);
	}

	async switchStoryCompatProfile(
		storyId: string,
		profileId: StoryCompatProfileId,
	): Promise<StoryCompatDiagnosticView> {
		const payload: SwitchStoryCompatProfileRequest = { profileId };
		return this.http.json<StoryCompatDiagnosticView>(
			"PUT",
			`${storyPath(storyId)}/diagnostics/profile`,
			payload,
		);
	}
}

export const storyDiagnosticsApi = new StoryDiagnosticsApi();
