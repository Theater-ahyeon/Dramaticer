import type { AuthMethodsView } from "@dramaticer/protocol";
import { type ApiClientOptions, HttpTransport } from "./http";

/** Web 自托管与局域网会话鉴权轻量客户端（复用统一 HttpTransport，不修改 client.ts）。 */
export class AuthApi {
	private readonly http: HttpTransport;

	constructor(options: ApiClientOptions = {}) {
		this.http = new HttpTransport(options);
	}

	async getAuthMethods(signal?: AbortSignal): Promise<AuthMethodsView> {
		if (signal === undefined) {
			return this.http.json<AuthMethodsView>("GET", "/api/auth/methods");
		}
		const response = await this.http.send(
			"GET",
			"/api/auth/methods",
			undefined,
			signal,
		);
		return (await response.json()) as AuthMethodsView;
	}

	async logoutSession(signal?: AbortSignal): Promise<void> {
		await this.http.send("POST", "/api/logout", undefined, signal);
	}
}

export const authApi = new AuthApi();

/** 调用 POST /api/logout 吊销当前会话并清除 Cookie。 */
export async function logoutSession(signal?: AbortSignal): Promise<void> {
	await authApi.logoutSession(signal);
}
