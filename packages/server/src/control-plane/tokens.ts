import {
	createHmac,
	randomBytes,
	randomUUID,
	timingSafeEqual,
} from "node:crypto";

export interface TokenClaims {
	readonly sub: string;
	readonly email: string;
	readonly orgId?: string;
	readonly iat: number;
	readonly exp: number;
	readonly jti: string;
	readonly ver: 1;
}

export interface TokenSignerOptions {
	readonly secret: string;
	readonly ttlSeconds?: number;
	readonly now?: () => number;
}

export interface TokenSigner {
	sign(claims: Omit<TokenClaims, "iat" | "exp" | "jti" | "ver">): {
		readonly token: string;
		readonly expiresAt: string;
	};
	verify(token: string): TokenClaims | null;
}

const TOKEN_PREFIX = "v1";
const MIN_SECRET_BYTES = 32;

function base64url(input: Buffer | string): string {
	return Buffer.from(input).toString("base64url");
}

function decodeJson(segment: string): unknown {
	try {
		return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
	} catch {
		return null;
	}
}

function isClaims(value: unknown): value is TokenClaims {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.sub === "string" &&
		record.sub.length > 0 &&
		typeof record.email === "string" &&
		typeof record.iat === "number" &&
		typeof record.exp === "number" &&
		typeof record.jti === "string" &&
		record.ver === 1 &&
		(record.orgId === undefined || typeof record.orgId === "string")
	);
}

/** 创建无状态 HMAC 会话令牌；密钥不足 32 字节直接拒绝启动。 */
export function createTokenSigner(options: TokenSignerOptions): TokenSigner {
	const secret = options.secret;
	if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
		throw new Error("会话签名密钥至少需要 32 字节");
	}
	const ttlSeconds = options.ttlSeconds ?? 60 * 60 * 12;
	const now = options.now ?? (() => Date.now());

	const mac = (payload: string): Buffer =>
		createHmac("sha256", secret).update(`${TOKEN_PREFIX}.${payload}`).digest();

	return {
		sign(input) {
			const issuedAt = Math.floor(now() / 1000);
			const claims: TokenClaims = {
				...input,
				iat: issuedAt,
				exp: issuedAt + ttlSeconds,
				jti: randomUUID(),
				ver: 1,
			};
			const payload = base64url(JSON.stringify(claims));
			const signature = base64url(mac(payload));
			return {
				token: `${TOKEN_PREFIX}.${payload}.${signature}`,
				expiresAt: new Date(claims.exp * 1000).toISOString(),
			};
		},
		verify(token) {
			const parts = token.split(".");
			if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;
			const payload = parts[1] as string;
			const provided = Buffer.from(parts[2] as string, "base64url");
			const expected = mac(payload);
			if (
				provided.length !== expected.length ||
				!timingSafeEqual(provided, expected)
			) {
				return null;
			}
			const claims = decodeJson(payload);
			if (!isClaims(claims)) return null;
			if (claims.exp <= Math.floor(now() / 1000)) return null;
			return claims;
		},
	};
}

/** 本地模式自动生成进程内密钥；生产必须从 KMS/Secret Manager 注入。 */
export function createEphemeralTokenSigner(): TokenSigner {
	return createTokenSigner({
		secret: randomBytes(48).toString("base64url"),
	});
}
