import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createAwsKmsWebhookSecretCipherFromEnv } from "./kms-secret-cipher.js";

/**
 * webhook 密钥信封加密（AES-256-GCM）。
 *
 * 威胁模型：控制面数据库泄露时攻击者只能拿到密文与 key id；主密钥放在
 * 进程环境/KMS 注入的 secret 中，不落库、不进日志。密文绑定 AAD，
 * 防止把一条订阅的密文挪到另一条上解密。
 */
export interface EncryptedWebhookSecret {
	readonly ciphertext: string;
	readonly keyId: string;
	readonly last4: string;
}

export interface WebhookSecretBinding {
	readonly orgId: string;
	readonly endpointId: string;
}

export interface WebhookSecretCipher {
	readonly activeKeyId: string;
	encrypt(
		plaintext: string,
		binding: WebhookSecretBinding,
	): Promise<EncryptedWebhookSecret>;
	decrypt(
		ciphertext: string,
		keyId: string,
		binding: WebhookSecretBinding,
	): Promise<string>;
}

const CIPHER_VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

function decodeKey(raw: string, label: string): Buffer {
	const key = Buffer.from(raw.trim(), "base64url");
	if (key.byteLength !== KEY_BYTES) {
		throw new Error(`${label} 必须是 32 字节的 base64url 密钥`);
	}
	return key;
}

/**
 * 解析 `DRAMATICER_WEBHOOK_SECRET_KEYS`：`kid=base64url32,kid2=...`。
 * 第一项为当前加密密钥，其余仅用于解密（轮换过渡）。
 */
export function parseWebhookSecretKeys(
	raw: string,
	label = "DRAMATICER_WEBHOOK_SECRET_KEYS",
): ReadonlyMap<string, Buffer> {
	const keys = new Map<string, Buffer>();
	for (const entry of raw.split(",")) {
		const trimmed = entry.trim();
		if (trimmed.length === 0) continue;
		const separator = trimmed.indexOf("=");
		if (separator <= 0 || separator === trimmed.length - 1) {
			throw new Error(`${label} 每项必须是 kid=base64url 密钥`);
		}
		const keyId = trimmed.slice(0, separator).trim();
		if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) {
			throw new Error(`${label} 的 key id 只允许字母数字与 ._-`);
		}
		if (keys.has(keyId)) throw new Error(`${label} 存在重复 key id：${keyId}`);
		keys.set(keyId, decodeKey(trimmed.slice(separator + 1), label));
	}
	if (keys.size === 0) throw new Error(`${label} 不能为空`);
	return keys;
}

export class AesGcmWebhookSecretCipher implements WebhookSecretCipher {
	readonly #keys: ReadonlyMap<string, Buffer>;
	readonly activeKeyId: string;

	constructor(keys: ReadonlyMap<string, Buffer>) {
		if (keys.size === 0) throw new Error("webhook 加密至少需要一个密钥");
		this.#keys = keys;
		const active = [...keys.keys()][0];
		if (active === undefined) throw new Error("webhook 加密至少需要一个密钥");
		this.activeKeyId = active;
	}

	#aad(orgId: string, endpointId: string): Buffer {
		return Buffer.from(
			`dramaticer:webhook-secret:${CIPHER_VERSION}:${orgId}:${endpointId}`,
			"utf8",
		);
	}

	/** endpointId 在创建时生成，因此先由调用方分配 id 再加密。 */
	async encrypt(
		plaintext: string,
		binding: WebhookSecretBinding,
	): Promise<EncryptedWebhookSecret> {
		const key = this.#keys.get(this.activeKeyId);
		if (key === undefined) throw new Error("webhook 加密密钥缺失");
		const iv = randomBytes(IV_BYTES);
		const cipher = createCipheriv(ALGORITHM, key, iv, {
			authTagLength: 16,
		});
		cipher.setAAD(this.#aad(binding.orgId, binding.endpointId));
		const encrypted = Buffer.concat([
			cipher.update(plaintext, "utf8"),
			cipher.final(),
		]);
		const tag = cipher.getAuthTag();
		return {
			ciphertext: [
				CIPHER_VERSION,
				iv.toString("base64url"),
				tag.toString("base64url"),
				encrypted.toString("base64url"),
			].join("."),
			keyId: this.activeKeyId,
			last4: plaintext.slice(-4),
		};
	}

	async decrypt(
		ciphertext: string,
		keyId: string,
		binding: WebhookSecretBinding,
	): Promise<string> {
		const key = this.#keys.get(keyId);
		if (key === undefined) {
			throw new Error(`webhook 密钥版本不存在：${keyId}`);
		}
		const parts = ciphertext.split(".");
		if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
			throw new Error("webhook 密钥密文格式不合法");
		}
		const [, ivRaw, tagRaw, dataRaw] = parts;
		if (ivRaw === undefined || tagRaw === undefined || dataRaw === undefined) {
			throw new Error("webhook 密钥密文格式不合法");
		}
		const decipher = createDecipheriv(
			ALGORITHM,
			key,
			Buffer.from(ivRaw, "base64url"),
			{ authTagLength: 16 },
		);
		decipher.setAAD(this.#aad(binding.orgId, binding.endpointId));
		decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
		try {
			return Buffer.concat([
				decipher.update(Buffer.from(dataRaw, "base64url")),
				decipher.final(),
			]).toString("utf8");
		} catch {
			throw new Error("webhook 密钥解密失败：密文或密钥版本不匹配");
		}
	}
}

/** 未配置密钥时返回 null；已配置但格式非法时抛错（启动即失败）。 */
export function createWebhookSecretCipherFromEnv(
	env: Readonly<Record<string, string | undefined>>,
): WebhookSecretCipher | null {
	const kms = createAwsKmsWebhookSecretCipherFromEnv(env);
	if (kms !== null) return kms;
	const raw = env.DRAMATICER_WEBHOOK_SECRET_KEYS;
	if (raw === undefined || raw.trim() === "") return null;
	return new AesGcmWebhookSecretCipher(parseWebhookSecretKeys(raw));
}
