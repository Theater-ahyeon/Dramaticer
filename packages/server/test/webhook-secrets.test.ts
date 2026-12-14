import { describe, expect, it } from "vitest";
import {
	AesGcmWebhookSecretCipher,
	createWebhookSecretCipherFromEnv,
	parseWebhookSecretKeys,
} from "../src/webhooks/secret-cipher.js";

const KEY_A = Buffer.alloc(32, 7).toString("base64url");
const KEY_B = Buffer.alloc(32, 9).toString("base64url");
const binding = { orgId: "org-1", endpointId: "wh-1" };

describe("webhook 密钥信封加密", () => {
	it("AES-256-GCM 往返并只暴露末四位", async () => {
		const cipher = new AesGcmWebhookSecretCipher(
			parseWebhookSecretKeys(`k1=${KEY_A}`),
		);
		const secret = "whsec_abcdefghijklmnop";
		const encrypted = await cipher.encrypt(secret, binding);
		expect(encrypted.keyId).toBe("k1");
		expect(encrypted.last4).toBe("mnop");
		expect(encrypted.ciphertext).not.toContain(secret);
		expect(encrypted.ciphertext.startsWith("v1.")).toBe(true);
		expect(
			await cipher.decrypt(encrypted.ciphertext, encrypted.keyId, binding),
		).toBe(secret);
	});

	it("密文绑定组织与订阅，挪用到其他订阅会失败", async () => {
		const cipher = new AesGcmWebhookSecretCipher(
			parseWebhookSecretKeys(`k1=${KEY_A}`),
		);
		const encrypted = await cipher.encrypt("whsec_abcdefghijklmnop", binding);
		await expect(
			cipher.decrypt(encrypted.ciphertext, encrypted.keyId, {
				orgId: "org-1",
				endpointId: "wh-2",
			}),
		).rejects.toThrow("解密失败");
		await expect(
			cipher.decrypt(encrypted.ciphertext, encrypted.keyId, {
				orgId: "org-2",
				endpointId: "wh-1",
			}),
		).rejects.toThrow("解密失败");
	});

	it("篡改密文或认证标签会被拒绝", async () => {
		const cipher = new AesGcmWebhookSecretCipher(
			parseWebhookSecretKeys(`k1=${KEY_A}`),
		);
		const encrypted = await cipher.encrypt("whsec_abcdefghijklmnop", binding);
		const parts = encrypted.ciphertext.split(".");
		const tampered = [...parts];
		tampered[3] = `${parts[3]?.slice(0, -2)}AA`;
		await expect(
			cipher.decrypt(tampered.join("."), encrypted.keyId, binding),
		).rejects.toThrow("解密失败");
		await expect(
			cipher.decrypt("not-a-ciphertext", encrypted.keyId, binding),
		).rejects.toThrow("格式不合法");
	});

	it("密钥轮换期间旧密文仍可解密，新密文用首个密钥", async () => {
		const oldCipher = new AesGcmWebhookSecretCipher(
			parseWebhookSecretKeys(`old=${KEY_A}`),
		);
		const oldEncrypted = await oldCipher.encrypt(
			"whsec_old_secret_value",
			binding,
		);
		const rotated = new AesGcmWebhookSecretCipher(
			parseWebhookSecretKeys(`new=${KEY_B},old=${KEY_A}`),
		);
		expect(rotated.activeKeyId).toBe("new");
		expect(await rotated.decrypt(oldEncrypted.ciphertext, "old", binding)).toBe(
			"whsec_old_secret_value",
		);
		expect(
			(await rotated.encrypt("whsec_new_secret_value", binding)).keyId,
		).toBe("new");
	});

	it("环境变量缺失时返回 null，格式非法时启动即失败", async () => {
		expect(createWebhookSecretCipherFromEnv({})).toBeNull();
		expect(
			createWebhookSecretCipherFromEnv({
				DRAMATICER_WEBHOOK_SECRET_KEYS: `k1=${KEY_A}`,
			})?.activeKeyId,
		).toBe("k1");
		expect(() =>
			createWebhookSecretCipherFromEnv({
				DRAMATICER_WEBHOOK_SECRET_KEYS: "short-key",
			}),
		).toThrow("kid=base64url");
		expect(() =>
			createWebhookSecretCipherFromEnv({
				DRAMATICER_WEBHOOK_SECRET_KEYS: "k1=AAAA",
			}),
		).toThrow("32 字节");
		expect(() => parseWebhookSecretKeys(`k1=${KEY_A},k1=${KEY_B}`)).toThrow(
			"重复 key id",
		);
	});
});
