import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_BYTES = 64;
const SALT_BYTES = 16;

interface ScryptOptions {
	readonly N: number;
	readonly r: number;
	readonly p: number;
}

function deriveKey(
	password: string,
	salt: Buffer,
	keyBytes: number,
	options: ScryptOptions,
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(password, salt, keyBytes, options, (error, derived) => {
			if (error !== null) reject(error);
			else resolve(derived);
		});
	});
}

/** 密码哈希格式：scrypt$N$r$p$saltBase64$hashBase64。 */
export async function hashAccountPassword(password: string): Promise<string> {
	if (password.length < 12) {
		throw new Error("密码至少 12 位");
	}
	const salt = randomBytes(SALT_BYTES);
	const derived = await deriveKey(password, salt, KEY_BYTES, {
		N: SCRYPT_N,
		r: SCRYPT_R,
		p: SCRYPT_P,
	});
	return [
		"scrypt",
		SCRYPT_N,
		SCRYPT_R,
		SCRYPT_P,
		salt.toString("base64url"),
		derived.toString("base64url"),
	].join("$");
}

/** 常量时间校验密码；格式错误或哈希损坏一律返回 false。 */
export async function verifyAccountPassword(
	password: string,
	stored: string | null,
): Promise<boolean> {
	if (stored === null) return false;
	const parts = stored.split("$");
	if (parts.length !== 6 || parts[0] !== "scrypt") return false;
	const n = Number(parts[1]);
	const r = Number(parts[2]);
	const p = Number(parts[3]);
	if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) {
		return false;
	}
	let salt: Buffer;
	let expected: Buffer;
	try {
		salt = Buffer.from(parts[4] as string, "base64url");
		expected = Buffer.from(parts[5] as string, "base64url");
	} catch {
		return false;
	}
	if (salt.length === 0 || expected.length === 0) return false;
	let actual: Buffer;
	try {
		actual = await deriveKey(password, salt, expected.length, { N: n, r, p });
	} catch {
		return false;
	}
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}
