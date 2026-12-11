import type {
	VertexCredentialsSavedView,
	VertexCredentialsUploadRequest,
} from "@dramaticer/protocol";
import { HttpTransport } from "./http";

export function createVertexApi(http: HttpTransport) {
	return {
		async saveVertexCredentials(
			request: VertexCredentialsUploadRequest,
		): Promise<VertexCredentialsSavedView> {
			return http.json<VertexCredentialsSavedView>(
				"POST",
				"/api/channels/vertex-credentials",
				request,
			);
		},
	};
}

export type VertexApi = ReturnType<typeof createVertexApi>;

export const vertexApi: VertexApi = createVertexApi(new HttpTransport());
