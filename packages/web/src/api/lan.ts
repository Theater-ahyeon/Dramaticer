import type {
	ApiOkResult,
	AuthMethodsView,
	CreateLanPairingTokenRequest,
	EnableLanAccessRequest,
	LanAccessStatus,
	LanPairRequest,
	LanPairingTokenView,
	LanRevokeSessionsResult,
} from "@dramaticer/protocol";
import type { HttpTransport } from "./http";

export function createLanApi(http: HttpTransport) {
	return {
		async getAuthMethods(): Promise<AuthMethodsView> {
			return http.json<AuthMethodsView>("GET", "/api/auth/methods");
		},

		async getStatus(): Promise<LanAccessStatus> {
			return http.json<LanAccessStatus>("GET", "/api/lan/status");
		},

		async enable(request?: EnableLanAccessRequest): Promise<LanAccessStatus> {
			return http.json<LanAccessStatus>(
				"POST",
				"/api/lan/enable",
				request ?? {},
			);
		},

		async disable(): Promise<LanAccessStatus> {
			return http.json<LanAccessStatus>("POST", "/api/lan/disable", {});
		},

		async createPairingToken(
			request?: CreateLanPairingTokenRequest,
		): Promise<LanPairingTokenView> {
			return http.json<LanPairingTokenView>(
				"POST",
				"/api/lan/pairing-token",
				request ?? {},
			);
		},

		async clearPairingToken(): Promise<ApiOkResult> {
			return http.json<ApiOkResult>("DELETE", "/api/lan/pairing-token");
		},

		async revokeSessions(): Promise<LanRevokeSessionsResult> {
			return http.json<LanRevokeSessionsResult>(
				"POST",
				"/api/lan/revoke-sessions",
				{},
			);
		},

		async pair(request: LanPairRequest): Promise<void> {
			await http.send("POST", "/api/lan/pair", request);
		},
	};
}

export type LanApi = ReturnType<typeof createLanApi>;
