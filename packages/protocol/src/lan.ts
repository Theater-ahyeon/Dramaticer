/** 局域网访问监听模式。 */
export type LanAccessMode = "disabled" | "dynamic" | "cli_host";

/** 登录页可用的认证方式。 */
export interface AuthMethodsView {
	readonly password: boolean;
	readonly pairing: boolean;
}

/** 单个已配对设备的安全会话视图（绝不包含明文 token 或 tokenHash）。 */
export interface LanDeviceSession {
	readonly id: string;
	readonly deviceName: string;
	readonly userAgent: string;
	readonly ip: string;
	readonly createdAt: string;
	readonly lastSeenAt: string;
	readonly expiresAt: string;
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
	/** 活跃设备会话列表（不含 tokenHash）；旧版服务端可能省略。 */
	readonly sessions?: readonly LanDeviceSession[];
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
	/** Android App 扫码直连深链（`dramaticer://pair?url=...&pair=...`）。 */
	readonly androidDeepLink?: string;
}

export interface LanPairRequest {
	readonly token: string;
	/** 可选自定义设备名；省略时由服务端按 User-Agent 自动识别。 */
	readonly deviceName?: string;
}

export interface LanSessionsView {
	readonly sessions: readonly LanDeviceSession[];
}

export interface LanRevokeSessionResult {
	readonly revoked: boolean;
}

export interface LanRevokeSessionsResult {
	readonly revoked: number;
}
