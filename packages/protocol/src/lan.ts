/** 局域网访问监听模式。 */
export type LanAccessMode = "disabled" | "dynamic" | "cli_host";

/** 登录页可用的认证方式。 */
export interface AuthMethodsView {
	readonly password: boolean;
	readonly pairing: boolean;
}

/** 局域网访问状态视图（仅回环本机可管理）。 */
export interface LanAccessStatus {
	readonly enabled: boolean;
	readonly mode: LanAccessMode;
	readonly canManage: boolean;
	readonly port: number | null;
	readonly urls: readonly string[];
	/** 当前未消费配对码的过期时间（ISO 字符串）；绝不回显历史明文。 */
	readonly activeTokenExpiresAt: string | null;
	readonly activeSessions: number;
	readonly passwordEnabled: boolean;
}

export interface EnableLanAccessRequest {
	/** 可选指定局域网端口；省略或 0 时由操作系统分配空闲端口。 */
	readonly port?: number;
}

export interface CreateLanPairingTokenRequest {
	/** 有效秒数（60–900，默认 300 秒）。 */
	readonly ttlSeconds?: number;
}

/** 单次时效配对码创建响应（明文仅此次返回）。 */
export interface LanPairingTokenView {
	readonly token: string;
	readonly expiresAt: string;
	readonly ttlSeconds: number;
	readonly pairUrl: string | null;
	readonly pairUrls: readonly string[];
}

export interface LanPairRequest {
	readonly token: string;
}

export interface LanRevokeSessionsResult {
	readonly revoked: number;
}
