import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	AwsKmsWebhookKmsClient,
	AwsKmsWebhookSecretCipher,
	type KmsDataKey,
	type KmsEncryptionContext,
	type WebhookKmsClient,
} from "../src/webhooks/kms-secret-cipher.js";
import { createWebhookSecretCipherFromEnv } from "../src/webhooks/secret-cipher.js";

const binding = { orgId: "org-1", endpointId: "wh-1" };
const context = {
	"dramaticer:purpose": "webhook-secret",
	"dramaticer:org": "org-1",
	"dramaticer:endpoint": "wh-1",
};

function contextKey(context: KmsEncryptionContext): string {
	return `${context["dramaticer:org"]}/${context["dramaticer:endpoint"]}`;
}

/** 本地 fake：包装密钥用随机字节占位，解密时校验 encryption context。 */
class FakeKmsClient implements WebhookKmsClient {
	readonly keys = new Map<
		string,
		{ key: Buffer; context: KmsEncryptionContext }
	>();
	generated = 0;

	async generateDataKey(context: KmsEncryptionContext): Promise<KmsDataKey> {
		this.generated += 1;
		const plaintext = randomBytes(32);
		const wrapped = randomBytes(48);
		this.keys.set(wrapped.toString("base64url"), {
			key: Buffer.from(plaintext),
			context: { ...context },
		});
		return {
			plaintext,
			wrapped,
			keyId: "arn:aws:kms:us-east-1:111122223333:key/fake",
		};
	}

	async decryptDataKey(
		wrapped: Buffer,
		context: KmsEncryptionContext,
	): Promise<Buffer> {
		const entry = this.keys.get(wrapped.toString("base64url"));
		if (entry === undefined) throw new Error("fake KMS 未知包装密钥");
		if (contextKey(entry.context) !== contextKey(context)) {
			throw new Error("fake KMS encryption context 不匹配");
		}
		return Buffer.from(entry.key);
	}
}

describe("KMS webhook 信封加密", () => {
	it("每轮生成独立数据密钥，往返后只暴露末四位", async () => {
		const kms = new FakeKmsClient();
		const cipher = new AwsKmsWebhookSecretCipher(kms, "kms:alias/dramaticer");
		const secret = "whsec_kms_abcdefghijklmnop";
		const first = await cipher.encrypt(secret, binding);
		const second = await cipher.encrypt(secret, binding);
		expect(first.keyId).toBe("kms:alias/dramaticer");
		expect(first.last4).toBe("mnop");
		expect(first.ciphertext.startsWith("kms1.")).toBe(true);
		expect(first.ciphertext).not.toContain(secret);
		expect(first.ciphertext).not.toBe(second.ciphertext);
		expect(kms.generated).toBe(2);
		expect(await cipher.decrypt(first.ciphertext, first.keyId, binding)).toBe(
			secret,
		);
	});

	it("encryption context 与 AAD 同时绑定组织与订阅", async () => {
		const kms = new FakeKmsClient();
		const cipher = new AwsKmsWebhookSecretCipher(kms, "kms:key");
		const encrypted = await cipher.encrypt("whsec_bound_secret", binding);
		await expect(
			cipher.decrypt(encrypted.ciphertext, encrypted.keyId, {
				orgId: "org-1",
				endpointId: "wh-2",
			}),
		).rejects.toThrow("encryption context");
		await expect(
			cipher.decrypt(encrypted.ciphertext, encrypted.keyId, {
				orgId: "org-2",
				endpointId: "wh-1",
			}),
		).rejects.toThrow("encryption context");
	});

	it("篡改认证标签、格式非法与未知包装密钥都会被拒绝", async () => {
		const kms = new FakeKmsClient();
		const cipher = new AwsKmsWebhookSecretCipher(kms, "kms:key");
		const encrypted = await cipher.encrypt("whsec_tamper_target", binding);
		const parts = encrypted.ciphertext.split(".");
		const tampered = [...parts];
		tampered[4] = `${parts[4]?.slice(0, -2)}AA`;
		await expect(
			cipher.decrypt(tampered.join("."), encrypted.keyId, binding),
		).rejects.toThrow("解密失败");
		await expect(
			cipher.decrypt("kms1.not-enough-parts", encrypted.keyId, binding),
		).rejects.toThrow("格式不合法");
		await expect(
			cipher.decrypt("v1.a.b.c", encrypted.keyId, binding),
		).rejects.toThrow("格式不合法");
	});

	it("真实客户端按 AWS KMS JSON 契约签名并解码数据密钥", async () => {
		const dataKey = randomBytes(32);
		const wrapped = randomBytes(48);
		const seen: Request[] = [];
		const fetchImpl = async (
			input: string | URL | Request,
			_init?: RequestInit,
		): Promise<Response> => {
			const request = input instanceof Request ? input : new Request(input);
			seen.push(request);
			const target = request.headers.get("x-amz-target") ?? "";
			if (target.endsWith("GenerateDataKey")) {
				return Response.json({
					KeyId: "arn:aws:kms:us-east-1:111122223333:key/abc",
					Plaintext: dataKey.toString("base64"),
					CiphertextBlob: wrapped.toString("base64"),
				});
			}
			return Response.json({ Plaintext: dataKey.toString("base64") });
		};
		const client = new AwsKmsWebhookKmsClient({
			keyId: "alias/dramaticer",
			region: "us-east-1",
			accessKeyId: "AKIDEXAMPLE",
			secretAccessKey: "secret",
			fetchImpl: fetchImpl as typeof fetch,
		});
		const generated = await client.generateDataKey(context);
		expect(generated.plaintext.equals(dataKey)).toBe(true);
		expect(generated.wrapped.equals(wrapped)).toBe(true);
		expect(generated.keyId).toContain(":key/abc");
		const decrypted = await client.decryptDataKey(wrapped, context);
		expect(decrypted.equals(dataKey)).toBe(true);

		expect(seen).toHaveLength(2);
		const generate = seen[0];
		if (generate === undefined) throw new Error("缺少 GenerateDataKey 请求");
		expect(generate.method).toBe("POST");
		expect(generate.headers.get("x-amz-target")).toBe(
			"TrentService.GenerateDataKey",
		);
		expect(generate.headers.get("authorization")).toContain("AWS4-HMAC-SHA256");
		const body = JSON.parse(await generate.text()) as {
			readonly KeyId: string;
			readonly KeySpec: string;
			readonly EncryptionContext: KmsEncryptionContext;
		};
		expect(body.KeyId).toBe("alias/dramaticer");
		expect(body.KeySpec).toBe("AES_256");
		expect(body.EncryptionContext).toEqual(context);
	});

	it("KMS 配置优先于环境变量主密钥回退", () => {
		const kmsCipher = createWebhookSecretCipherFromEnv({
			DRAMATICER_WEBHOOK_KMS_KEY_ID: "alias/dramaticer",
			DRAMATICER_WEBHOOK_KMS_REGION: "us-east-1",
			AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
			AWS_SECRET_ACCESS_KEY: "secret",
			DRAMATICER_WEBHOOK_SECRET_KEYS: `fallback=${randomBytes(32).toString("base64url")}`,
		});
		expect(kmsCipher?.activeKeyId).toBe("kms:alias/dramaticer");
		expect(() =>
			createWebhookSecretCipherFromEnv({
				DRAMATICER_WEBHOOK_KMS_KEY_ID: "alias/dramaticer",
			}),
		).toThrow("region");
		expect(() =>
			createWebhookSecretCipherFromEnv({
				DRAMATICER_WEBHOOK_KMS_KEY_ID: "alias/dramaticer",
				DRAMATICER_WEBHOOK_KMS_REGION: "us-east-1",
			}),
		).toThrow("访问密钥");
		expect(
			createWebhookSecretCipherFromEnv({
				DRAMATICER_WEBHOOK_SECRET_KEYS: `k1=${randomBytes(32).toString("base64url")}`,
			})?.activeKeyId,
		).toBe("k1");
	});
});
