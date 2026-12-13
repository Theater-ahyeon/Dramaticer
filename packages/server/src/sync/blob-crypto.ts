import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
	scryptSync,
} from "node:crypto";
import {
	type EncryptedSyncKdfParams,
	SyncDecryptionError,
	isJsonObject,
} from "@dramaticer/core";
import { isValidSha256Hex } from "./types.js";

const BLOB_MAGIC = Buffer.from("DSB1", "ascii");
const DEFAULT_BLOB_KDF: EncryptedSyncKdfParams = {
	N: 16384,
	r: 8,
	p: 1,
	keyLen: 32,
};

interface EncryptedBlobHeader {
	readonly v: 1;
	readonly sha256: string;
	readonly kdf: "scrypt";
	readonly kdfParams: EncryptedSyncKdfParams;
	readonly cipher: "aes-256-gcm";
	readonly saltBase64: string;
	readonly ivBase64: string;
	readonly authTagBase64: string;
}

function inRange(n: number, min: number, max: number): boolean {
	return Number.isInteger(n) && n >= min && n <= max;
}

function assertPassAndKdf(
	passphrase: string,
	kdf: EncryptedSyncKdfParams,
): void {
	if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
		throw new SyncDecryptionError("同步加密口令不能为空");
	}
	if (
		!inRange(kdf.N, 1024, 131072) ||
		(kdf.N & (kdf.N - 1)) !== 0 ||
		!inRange(kdf.r, 1, 16) ||
		!inRange(kdf.p, 1, 8) ||
		kdf.keyLen !== 32
	) {
		throw new SyncDecryptionError("媒体块加密 KDF 参数不合法");
	}
}

function blobAad(sha256: string): Buffer {
	return Buffer.from(`dramaticer-sync-blob-v1:${sha256}`, "utf8");
}

/**
 * 端到端加密单个内容寻址媒体块（零知识二进制定帧：DSB1 + headerLen + headerJSON + ciphertext）。
 */
export function encryptMediaBlob(
	passphrase: string,
	sha256: string,
	plainBytes: Uint8Array,
	options: { readonly kdfParams?: EncryptedSyncKdfParams } = {},
): Uint8Array {
	const normalizedHash = sha256.trim().toLowerCase();
	if (!isValidSha256Hex(normalizedHash)) {
		throw new Error(`非法媒体块 SHA-256：${sha256}`);
	}
	const kdfParams = options.kdfParams ?? DEFAULT_BLOB_KDF;
	assertPassAndKdf(passphrase, kdfParams);
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = scryptSync(passphrase, salt, kdfParams.keyLen, {
		N: kdfParams.N,
		r: kdfParams.r,
		p: kdfParams.p,
	});
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(blobAad(normalizedHash));
	const ciphertext = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
	const header: EncryptedBlobHeader = {
		v: 1,
		sha256: normalizedHash,
		kdf: "scrypt",
		kdfParams,
		cipher: "aes-256-gcm",
		saltBase64: salt.toString("base64"),
		ivBase64: iv.toString("base64"),
		authTagBase64: cipher.getAuthTag().toString("base64"),
	};
	const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
	const lenPrefix = Buffer.alloc(4);
	lenPrefix.writeUInt32BE(headerBytes.length, 0);
	return Buffer.concat([BLOB_MAGIC, lenPrefix, headerBytes, ciphertext]);
}

function parseBlobHeader(raw: unknown): EncryptedBlobHeader {
	if (!isJsonObject(raw) || raw.v !== 1) {
		throw new SyncDecryptionError("媒体块加密头版本不受支持");
	}
	const kdfParams = raw.kdfParams;
	if (
		raw.kdf !== "scrypt" ||
		raw.cipher !== "aes-256-gcm" ||
		!isJsonObject(kdfParams) ||
		typeof kdfParams.N !== "number" ||
		typeof kdfParams.r !== "number" ||
		typeof kdfParams.p !== "number" ||
		typeof kdfParams.keyLen !== "number" ||
		typeof raw.sha256 !== "string" ||
		!isValidSha256Hex(raw.sha256) ||
		typeof raw.saltBase64 !== "string" ||
		typeof raw.ivBase64 !== "string" ||
		typeof raw.authTagBase64 !== "string"
	) {
		throw new SyncDecryptionError("媒体块加密头结构损坏");
	}
	return {
		v: 1,
		sha256: raw.sha256,
		kdf: "scrypt",
		kdfParams: {
			N: kdfParams.N,
			r: kdfParams.r,
			p: kdfParams.p,
			keyLen: kdfParams.keyLen,
		},
		cipher: "aes-256-gcm",
		saltBase64: raw.saltBase64,
		ivBase64: raw.ivBase64,
		authTagBase64: raw.authTagBase64,
	};
}

/**
 * 解密媒体块并强校验明文 SHA-256 与期望值完全一致。
 */
export function decryptMediaBlob(
	passphrase: string,
	expectedSha256: string,
	encryptedFrame: Uint8Array,
): Buffer {
	const normalizedHash = expectedSha256.trim().toLowerCase();
	if (!isValidSha256Hex(normalizedHash)) {
		throw new SyncDecryptionError(`非法期望 SHA-256：${expectedSha256}`);
	}
	const buf = Buffer.from(encryptedFrame);
	if (buf.length < 8 || !buf.subarray(0, 4).equals(BLOB_MAGIC)) {
		throw new SyncDecryptionError("媒体块密文魔数不匹配");
	}
	const headerLen = buf.readUInt32BE(4);
	if (headerLen <= 0 || headerLen > 64 * 1024 || 8 + headerLen > buf.length) {
		throw new SyncDecryptionError("媒体块密文头长度非法");
	}
	let header: EncryptedBlobHeader;
	try {
		const parsed: unknown = JSON.parse(
			buf.subarray(8, 8 + headerLen).toString("utf8"),
		);
		header = parseBlobHeader(parsed);
	} catch (error) {
		if (error instanceof SyncDecryptionError) throw error;
		throw new SyncDecryptionError("媒体块加密头 JSON 损坏");
	}
	if (header.sha256 !== normalizedHash) {
		throw new SyncDecryptionError("媒体块密文头摘要与请求哈希不一致");
	}
	assertPassAndKdf(passphrase, header.kdfParams);
	const salt = Buffer.from(header.saltBase64, "base64");
	const iv = Buffer.from(header.ivBase64, "base64");
	const authTag = Buffer.from(header.authTagBase64, "base64");
	if (salt.length < 8 || iv.length !== 12 || authTag.length !== 16) {
		throw new SyncDecryptionError("媒体块加密参数长度非法");
	}
	const ciphertext = buf.subarray(8 + headerLen);
	let plain: Buffer;
	try {
		const key = scryptSync(passphrase, salt, header.kdfParams.keyLen, {
			N: header.kdfParams.N,
			r: header.kdfParams.r,
			p: header.kdfParams.p,
		});
		const decipher = createDecipheriv("aes-256-gcm", key, iv);
		decipher.setAAD(blobAad(normalizedHash));
		decipher.setAuthTag(authTag);
		plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
	} catch (error) {
		if (error instanceof SyncDecryptionError) throw error;
		throw new SyncDecryptionError("媒体块同步口令错误或密文已损坏");
	}
	const actualHash = createHash("sha256").update(plain).digest("hex");
	if (actualHash !== normalizedHash) {
		throw new SyncDecryptionError("解密后的媒体块内容摘要校验失败");
	}
	return plain;
}
