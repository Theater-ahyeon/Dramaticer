import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { AwsClient } from "aws4fetch";
import type {
	EncryptedWebhookSecret,
	WebhookSecretBinding,
	WebhookSecretCipher,
} from "./secret-cipher.js";

const CIPHER_VERSION = "kms1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const DEFAULT_TIMEOUT_MS = 5_000;

export type KmsEncryptionContext = Readonly<Record<string, string>>;

export interface KmsDataKey {
	readonly plaintext: Buffer;
	readonly wrapped: Buffer;
	readonly keyId: string;
}

/** 只暴露 KMS 数据密钥操作；测试用 fake client 实现同一契约。 */
export interface WebhookKmsClient {
	generateDataKey(context: KmsEncryptionContext): Promise<KmsDataKey>;
	decryptDataKey(
		wrapped: Buffer,
		context: KmsEncryptionContext,
	): Promise<Buffer>;
}

export interface AwsKmsWebhookKmsClientOptions {
	readonly keyId: string;
	readonly region: string;
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	readonly sessionToken?: string;
	readonly endpoint?: string;
	readonly timeoutMs?: number;
	readonly fetchImpl?: typeof fetch;
}

interface AwsKmsJsonResponse {
	readonly CiphertextBlob?: string;
	readonly Plaintext?: string;
	readonly KeyId?: string;
}

function requireString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`AWS KMS 响应缺少 ${label}`);
	}
	return value;
}

function decodeKeyBytes(raw: string, label: string): Buffer {
	const key = Buffer.from(raw, "base64");
	if (key.byteLength !== KEY_BYTES) {
		throw new Error(`AWS KMS ${label} 必须是 32 字节`);
	}
	return key;
}

/**
 * 通过已锁定的 `aws4fetch` 直接调用 AWS KMS JSON API，避免引入 AWS SDK。
 * 端点默认按 region 拼装；可用 `endpoint` 指向本地 KMS 兼容 stub，
 * 但该选项只用于受控环境，不暴露给租户输入。
 */
export class AwsKmsWebhookKmsClient implements WebhookKmsClient {
	readonly #keyId: string;
	readonly #endpoint: string;
	readonly #aws: AwsClient;
	readonly #timeoutMs: number;
	readonly #fetch: typeof fetch;

	constructor(options: AwsKmsWebhookKmsClientOptions) {
		if (options.keyId.trim().length === 0)
			throw new Error("AWS KMS key id 不能为空");
		if (options.region.trim().length === 0)
			throw new Error("AWS KMS region 不能为空");
		if (
			options.accessKeyId.trim().length === 0 ||
			options.secretAccessKey.trim().length === 0
		) {
			throw new Error("AWS KMS 需要访问密钥");
		}
		this.#keyId = options.keyId.trim();
		this.#endpoint =
			options.endpoint?.trim() ||
			`https://kms.${options.region.trim()}.amazonaws.com`;
		this.#aws = new AwsClient({
			accessKeyId: options.accessKeyId.trim(),
			secretAccessKey: options.secretAccessKey,
			...(options.sessionToken === undefined
				? {}
				: { sessionToken: options.sessionToken }),
			service: "kms",
			region: options.region.trim(),
		});
		this.#timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		this.#fetch = options.fetchImpl ?? fetch;
	}

	async #call(
		target: string,
		body: Readonly<Record<string, unknown>>,
	): Promise<AwsKmsJsonResponse> {
		const signed = await this.#aws.sign(this.#endpoint, {
			method: "POST",
			headers: {
				"content-type": "application/x-amz-json-1.1",
				"x-amz-target": target,
			},
			body: JSON.stringify(body),
		});
		const response = await this.#fetch(signed, {
			signal: AbortSignal.timeout(this.#timeoutMs),
		});
		if (!response.ok) {
			let detail = "";
			try {
				const payload = (await response.json()) as {
					readonly __type?: string;
					readonly message?: string;
					readonly Message?: string;
				};
				detail = payload.__type ?? payload.message ?? payload.Message ?? "";
			} catch {
				detail = "";
			}
			throw new Error(
				`AWS KMS 调用失败（HTTP ${response.status}${detail.length > 0 ? `，${detail}` : ""}）`,
			);
		}
		return (await response.json()) as AwsKmsJsonResponse;
	}

	async generateDataKey(context: KmsEncryptionContext): Promise<KmsDataKey> {
		const payload = await this.#call("TrentService.GenerateDataKey", {
			KeyId: this.#keyId,
			KeySpec: "AES_256",
			EncryptionContext: context,
		});
		const plaintext = decodeKeyBytes(
			requireString(payload.Plaintext, "Plaintext"),
			"Plaintext",
		);
		const wrapped = Buffer.from(
			requireString(payload.CiphertextBlob, "CiphertextBlob"),
			"base64",
		);
		return {
			plaintext,
			wrapped,
			keyId: payload.KeyId ?? this.#keyId,
		};
	}

	async decryptDataKey(
		wrapped: Buffer,
		context: KmsEncryptionContext,
	): Promise<Buffer> {
		const payload = await this.#call("TrentService.Decrypt", {
			CiphertextBlob: wrapped.toString("base64"),
			EncryptionContext: context,
		});
		return decodeKeyBytes(
			requireString(payload.Plaintext, "Plaintext"),
			"Plaintext",
		);
	}
}

function encryptionContext(
	binding: WebhookSecretBinding,
): KmsEncryptionContext {
	return {
		"dramaticer:purpose": "webhook-secret",
		"dramaticer:org": binding.orgId,
		"dramaticer:endpoint": binding.endpointId,
	};
}

function aad(binding: WebhookSecretBinding): Buffer {
	return Buffer.from(
		`dramaticer:webhook-secret:${CIPHER_VERSION}:${binding.orgId}:${binding.endpointId}`,
		"utf8",
	);
}

/**
 * KMS 信封加密：每次加密生成独立 AES-256 数据密钥，KMS 只包装数据密钥。
 * 密文自包含（`kms1.<wrapped>.<iv>.<tag>.<data>`），因此不需要新增数据库列；
 * `keyId` 仅供审计展示，解密依赖 KMS CiphertextBlob 与其 EncryptionContext。
 */
export class AwsKmsWebhookSecretCipher implements WebhookSecretCipher {
	readonly activeKeyId: string;
	readonly #client: WebhookKmsClient;

	constructor(client: WebhookKmsClient, activeKeyId: string) {
		if (activeKeyId.trim().length === 0) throw new Error("KMS key id 不能为空");
		this.#client = client;
		this.activeKeyId = activeKeyId;
	}

	async encrypt(
		plaintext: string,
		binding: WebhookSecretBinding,
	): Promise<EncryptedWebhookSecret> {
		const dataKey = await this.#client.generateDataKey(
			encryptionContext(binding),
		);
		try {
			const iv = randomBytes(IV_BYTES);
			const cipher = createCipheriv(ALGORITHM, dataKey.plaintext, iv, {
				authTagLength: 16,
			});
			cipher.setAAD(aad(binding));
			const encrypted = Buffer.concat([
				cipher.update(plaintext, "utf8"),
				cipher.final(),
			]);
			const tag = cipher.getAuthTag();
			return {
				ciphertext: [
					CIPHER_VERSION,
					dataKey.wrapped.toString("base64url"),
					iv.toString("base64url"),
					tag.toString("base64url"),
					encrypted.toString("base64url"),
				].join("."),
				keyId: this.activeKeyId,
				last4: plaintext.slice(-4),
			};
		} finally {
			dataKey.plaintext.fill(0);
		}
	}

	async decrypt(
		ciphertext: string,
		_keyId: string,
		binding: WebhookSecretBinding,
	): Promise<string> {
		const parts = ciphertext.split(".");
		if (parts.length !== 5 || parts[0] !== CIPHER_VERSION) {
			throw new Error("webhook KMS 密文格式不合法");
		}
		const [, wrappedRaw, ivRaw, tagRaw, dataRaw] = parts;
		if (
			wrappedRaw === undefined ||
			ivRaw === undefined ||
			tagRaw === undefined ||
			dataRaw === undefined
		) {
			throw new Error("webhook KMS 密文格式不合法");
		}
		const dataKey = await this.#client.decryptDataKey(
			Buffer.from(wrappedRaw, "base64url"),
			encryptionContext(binding),
		);
		try {
			const decipher = createDecipheriv(
				ALGORITHM,
				dataKey,
				Buffer.from(ivRaw, "base64url"),
				{ authTagLength: 16 },
			);
			decipher.setAAD(aad(binding));
			decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
			try {
				return Buffer.concat([
					decipher.update(Buffer.from(dataRaw, "base64url")),
					decipher.final(),
				]).toString("utf8");
			} catch {
				throw new Error("webhook 密钥解密失败：密文或数据密钥不匹配");
			}
		} finally {
			dataKey.fill(0);
		}
	}
}

/** 只读取显式环境变量；不实现 IMDS/容器凭据链，未配置时启动即失败。 */
export function createAwsKmsWebhookSecretCipherFromEnv(
	env: Readonly<Record<string, string | undefined>>,
): AwsKmsWebhookSecretCipher | null {
	const keyId = env.DRAMATICER_WEBHOOK_KMS_KEY_ID?.trim();
	if (keyId === undefined || keyId.length === 0) return null;
	const region =
		env.DRAMATICER_WEBHOOK_KMS_REGION?.trim() ||
		env.AWS_REGION?.trim() ||
		env.AWS_DEFAULT_REGION?.trim() ||
		"";
	const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim() ?? "";
	const secretAccessKey = env.AWS_SECRET_ACCESS_KEY ?? "";
	const sessionToken = env.AWS_SESSION_TOKEN?.trim();
	const endpoint = env.DRAMATICER_WEBHOOK_KMS_ENDPOINT?.trim();
	const client = new AwsKmsWebhookKmsClient({
		keyId,
		region,
		accessKeyId,
		secretAccessKey,
		...(sessionToken === undefined || sessionToken.length === 0
			? {}
			: { sessionToken }),
		...(endpoint === undefined || endpoint.length === 0 ? {} : { endpoint }),
		...(env.DRAMATICER_WEBHOOK_KMS_TIMEOUT_MS === undefined
			? {}
			: {
					timeoutMs: Number(env.DRAMATICER_WEBHOOK_KMS_TIMEOUT_MS),
				}),
	});
	return new AwsKmsWebhookSecretCipher(client, `kms:${keyId}`);
}
