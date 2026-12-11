/**
 * 沙箱只读 WebCrypto 验签回退桥（保持不透明源严格隔离）：
 * - 仅在 iframe 内 `window.crypto.subtle` 不可用（例如局域网 HTTP 非安全上下文）时激活；
 * - 严格只允许只读摘要（`digest`）与公钥验签（`importKey` 仅限 spki/raw/jwk + `verify` + `extractable: false`，以及 `verify`）；
 * - 严禁私钥导入、密钥导出、加密解密或签名，防止扩大沙箱权限边界（I18）。
 */

export interface SandboxCryptoVerifyPayload {
	readonly op: "digest" | "verify";
	readonly algorithm: unknown;
	readonly dataB64: string;
	readonly format?: "spki" | "raw" | "jwk";
	readonly keyData?: string | Readonly<Record<string, unknown>>;
	readonly keyAlgorithm?: unknown;
	readonly signatureB64?: string;
}

const ALLOWED_DIGEST_ALGS = new Set(["SHA-256", "SHA-384", "SHA-512", "SHA-1"]);
const ALLOWED_VERIFY_KEY_FORMATS = new Set(["spki", "raw", "jwk"]);
const MAX_CRYPTO_DATA_BYTES = 256 * 1024;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
	const bin = atob(b64);
	if (bin.length > MAX_CRYPTO_DATA_BYTES) {
		throw new Error("沙箱验签数据超过安全上限");
	}
	const buf = new ArrayBuffer(bin.length);
	const out = new Uint8Array(buf);
	for (let i = 0; i < bin.length; i += 1) {
		out[i] = bin.charCodeAt(i);
	}
	return out;
}

function encodeBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let bin = "";
	for (let i = 0; i < bytes.length; i += 1) {
		bin += String.fromCharCode(bytes[i] ?? 0);
	}
	return btoa(bin);
}

function normalizeDigestName(algorithm: unknown): string {
	const name =
		typeof algorithm === "string"
			? algorithm
			: typeof algorithm === "object" &&
					algorithm !== null &&
					typeof (algorithm as { readonly name?: unknown }).name === "string"
				? (algorithm as { readonly name: string }).name
				: "";
	const upper = name.trim().toUpperCase();
	if (!ALLOWED_DIGEST_ALGS.has(upper)) {
		throw new Error(`不支持的只读摘要算法：${name || "unknown"}`);
	}
	return upper;
}

/** 在父窗口安全上下文中执行只读摘要或公钥验签。 */
export async function executeSandboxReadOnlyCrypto(
	payload: SandboxCryptoVerifyPayload,
): Promise<unknown> {
	const subtle =
		typeof globalThis.crypto !== "undefined" ? globalThis.crypto.subtle : null;
	if (!subtle) {
		throw new Error("当前宿主环境不支持 WebCrypto subtle");
	}
	if (payload.op === "digest") {
		const alg = normalizeDigestName(payload.algorithm);
		const data = decodeBase64(payload.dataB64);
		const digest = await subtle.digest(alg, data);
		return encodeBase64(digest);
	}
	if (payload.op === "verify") {
		if (
			typeof payload.format !== "string" ||
			!ALLOWED_VERIFY_KEY_FORMATS.has(payload.format)
		) {
			throw new Error("仅允许导入 spki/raw/jwk 公钥用于验签");
		}
		if (typeof payload.signatureB64 !== "string") {
			throw new Error("缺少签名数据");
		}
		const keyAlg = payload.keyAlgorithm as AlgorithmIdentifier;
		const verifyAlg = payload.algorithm as AlgorithmIdentifier;
		const key =
			payload.format === "jwk"
				? await subtle.importKey(
						"jwk",
						payload.keyData as JsonWebKey,
						keyAlg as RsaHashedImportParams | EcKeyImportParams,
						false,
						["verify"],
					)
				: await subtle.importKey(
						payload.format,
						decodeBase64(String(payload.keyData ?? "")),
						keyAlg as RsaHashedImportParams | EcKeyImportParams,
						false,
						["verify"],
					);
		const sig = decodeBase64(payload.signatureB64);
		const data = decodeBase64(payload.dataB64);
		return await subtle.verify(verifyAlg, key, sig, data);
	}
	throw new Error("未知的只读加密操作");
}

/** 在父窗口处理来自沙箱的只读 `floor:crypto` 消息（含令牌桶限流）。 */
export function dispatchSandboxCryptoRequest(
	id: number,
	payload: SandboxCryptoVerifyPayload,
	consumeToken: () => boolean,
	reply: (id: number, ok: boolean, value?: unknown, error?: string) => void,
): void {
	if (!consumeToken()) {
		reply(id, false, undefined, "沙箱只读验签调用过于频繁，已限流");
		return;
	}
	void executeSandboxReadOnlyCrypto(payload).then(
		(value) => reply(id, true, value),
		(error: unknown) =>
			reply(
				id,
				false,
				undefined,
				error instanceof Error ? error.message : String(error),
			),
	);
}

/** 注入 iframe 的按需只读 `crypto.subtle` 回退垫片（仅在 `!window.crypto?.subtle` 时启用）。 */
export const FLOOR_SANDBOX_CRYPTO_SHIM = `	(function installReadOnlySubtleFallback() {
		if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.verify === "function") {
			return;
		}
		var MAX_BRIDGE_BYTES = 256 * 1024;
		function toBytes(input) {
			if (input instanceof ArrayBuffer) return new Uint8Array(input);
			if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
			throw new TypeError("需要 BufferSource 数据");
		}
		function bytesToB64(input) {
			var bytes = toBytes(input);
			if (bytes.byteLength > MAX_BRIDGE_BYTES) {
				throw new Error("沙箱只读加密桥单次载荷超出 256 KB 上限");
			}
			var chunks = [];
			for (var i = 0; i < bytes.length; i += 8192) {
				chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
			}
			return btoa(chunks.join(""));
		}
		function b64ToBuf(b64) {
			var bin = atob(String(b64 || ""));
			var out = new Uint8Array(bin.length);
			for (var i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
			return out.buffer;
		}
		// 紧凑纯 JS SHA-256（供非安全上下文大体积脚本包摘要本地秒算，避免 megabyte 级 postMessage 阻塞或超限挂起）
		function localSha256Buffer(bytes) {
			var ror = function (x, n) { return (x >>> n) | (x << (32 - n)); };
			var h = new Int32Array([1779033703,-1150833019,1013904242,-1521486534,1359893119,-1694144372,528734635,1541459225]);
			var k = new Int32Array([1116352408,1899447441,-1245643825,-373957723,961987163,1508970993,-1841331548,-1424204075,-670586216,310598401,607225278,1426881987,1925078388,-2132889090,-1680079193,-1046744716,-459576895,-272742522,264347078,604807628,770255983,1249150122,1555081692,1996064986,-1740746414,-1473132947,-1341970488,-1084653625,-958395405,-710438585,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,-2117940946,-1838011259,-1564481375,-1474664885,-1035236496,-949202525,-778901479,-694614492,-200395387,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,-2067236844,-1933114872,-1866530822,-1538233109,-1090935817,-965641998]);
			var l = bytes.length, bitLen = l * 8, paddedLen = ((l + 9 + 63) & ~63);
			var m = new Uint8Array(paddedLen); m.set(bytes); m[l] = 128;
			var dv = new DataView(m.buffer);
			dv.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296));
			dv.setUint32(paddedLen - 4, bitLen >>> 0);
			var w = new Int32Array(64);
			for (var o = 0; o < paddedLen; o += 64) {
				for (var i = 0; i < 16; i += 1) w[i] = dv.getInt32(o + i * 4);
				for (var j = 16; j < 64; j += 1) {
					var x = w[j - 15], y = w[j - 2];
					w[j] = (w[j - 16] + (ror(x, 7) ^ ror(x, 18) ^ (x >>> 3)) + w[j - 7] + (ror(y, 17) ^ ror(y, 19) ^ (y >>> 10))) | 0;
				}
				var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
				for (var t = 0; t < 64; t += 1) {
					var s1 = (hh + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + k[t] + w[t]) | 0;
					var s2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
					hh = g; g = f; f = e; e = (d + s1) | 0; d = c; c = b; b = a; a = (s1 + s2) | 0;
				}
				h[0]=(h[0]+a)|0; h[1]=(h[1]+b)|0; h[2]=(h[2]+c)|0; h[3]=(h[3]+d)|0;
				h[4]=(h[4]+e)|0; h[5]=(h[5]+f)|0; h[6]=(h[6]+g)|0; h[7]=(h[7]+hh)|0;
			}
			var out = new ArrayBuffer(32), odv = new DataView(out);
			for (var z = 0; z < 8; z += 1) odv.setInt32(z * 4, h[z]);
			return out;
		}
		function callCrypto(payload) {
			return new Promise(function (resolve, reject) {
				var id = nextId++;
				pending.set(id, { resolve: resolve, reject: reject });
				post({ type: "floor:crypto", id: id, payload: payload });
			});
		}
		var subtleFallback = Object.freeze({
			digest: function (algorithm, data) {
				try {
					var bytes = toBytes(data);
					var algName = typeof algorithm === "string" ? algorithm : (algorithm && algorithm.name ? String(algorithm.name) : "");
					if (algName.trim().toUpperCase() === "SHA-256") {
						return Promise.resolve(localSha256Buffer(bytes));
					}
					return callCrypto({ op: "digest", algorithm: algorithm, dataB64: bytesToB64(bytes) }).then(b64ToBuf);
				} catch (err) {
					return Promise.reject(err);
				}
			},
			importKey: function (format, keyData, algorithm, extractable, keyUsages) {
				if (format !== "spki" && format !== "raw" && format !== "jwk") {
					return Promise.reject(new Error("沙箱只读验签桥仅支持 spki/raw/jwk 公钥"));
				}
				if (extractable !== false) {
					return Promise.reject(new Error("沙箱只读验签公钥不允许导出"));
				}
				var usages = Array.isArray(keyUsages) ? keyUsages : [];
				if (usages.length === 0 || usages.some(function (u) { return u !== "verify"; })) {
					return Promise.reject(new Error("沙箱只读验签桥仅允许 verify 用途"));
				}
				var encodedKey = format === "jwk" ? keyData : bytesToB64(keyData);
				return Promise.resolve(Object.freeze({
					__stReadOnlyPublicKey: true,
					type: "public",
					extractable: false,
					algorithm: algorithm,
					usages: ["verify"],
					__format: format,
					__keyData: encodedKey
				}));
			},
			verify: function (algorithm, key, signature, data) {
				if (!key || !key.__stReadOnlyPublicKey) {
					return Promise.reject(new Error("无效的沙箱只读验签公钥"));
				}
				try {
					return callCrypto({
						op: "verify",
						algorithm: algorithm,
						format: key.__format,
						keyData: key.__keyData,
						keyAlgorithm: key.algorithm,
						signatureB64: bytesToB64(signature),
						dataB64: bytesToB64(data)
					}).then(Boolean);
				} catch (err) {
					return Promise.reject(err);
				}
			}
		});
		try {
			if (window.crypto) {
				Object.defineProperty(window.crypto, "subtle", {
					value: subtleFallback,
					configurable: true,
					enumerable: true
				});
			}
		} catch (_ignored) {
			try {
				var baseCrypto = window.crypto || {};
				var wrappedCrypto = Object.create(baseCrypto);
				Object.defineProperty(wrappedCrypto, "subtle", {
					value: subtleFallback,
					configurable: true,
					enumerable: true
				});
				Object.defineProperty(window, "crypto", {
					value: wrappedCrypto,
					configurable: true,
					enumerable: true
				});
			} catch (_ignored2) {}
		}
	})();`;
