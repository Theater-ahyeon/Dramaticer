// 零依赖纯离线 ISO/IEC 18004 QR Code（Byte 模式，Version 1–10，ECC-L / ECC-M）与纯 SVG 矢量渲染器。
// 专为局域网扫码直连设计：不请求任何外部二维码接口，体积约 1.5 KB gzip。

export type QrEccLevel = "L" | "M";

export interface QrMatrix {
	readonly version: number;
	readonly size: number;
	readonly ecc: QrEccLevel;
	/** 行优先矩阵（size * size），1 表示深色模块，0 表示浅色模块。 */
	readonly modules: Uint8Array;
}

export interface QrSvgOptions {
	readonly ecc?: QrEccLevel;
	/** 四周静区模块数；ISO 标准最低为 4。 */
	readonly quietZone?: number;
	/** 渲染尺寸（px）。 */
	readonly pixelSize?: number;
	readonly darkColor?: string;
	readonly lightColor?: string;
	readonly ariaLabel?: string;
}

/** ISO/IEC 18004 Table 9: [ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]（索引 1..10 对应 V1..V10）。 */
type VersionSpec = readonly [number, number, number, number, number];

const SPEC_L: readonly (VersionSpec | null)[] = [
	null,
	[7, 1, 19, 0, 0],
	[10, 1, 34, 0, 0],
	[15, 1, 55, 0, 0],
	[20, 1, 80, 0, 0],
	[26, 1, 108, 0, 0],
	[18, 2, 68, 0, 0],
	[20, 2, 78, 0, 0],
	[24, 2, 97, 0, 0],
	[30, 2, 116, 0, 0],
	[18, 2, 68, 2, 69],
];

const SPEC_M: readonly (VersionSpec | null)[] = [
	null,
	[10, 1, 16, 0, 0],
	[16, 1, 28, 0, 0],
	[26, 1, 44, 0, 0],
	[18, 2, 32, 0, 0],
	[24, 2, 43, 0, 0],
	[16, 4, 27, 0, 0],
	[18, 4, 31, 0, 0],
	[22, 2, 38, 2, 39],
	[22, 3, 36, 2, 37],
	[26, 4, 43, 1, 44],
];

const ALIGNMENT_CENTERS: readonly (readonly number[])[] = [
	[],
	[],
	[6, 18],
	[6, 22],
	[6, 26],
	[6, 30],
	[6, 34],
	[6, 22, 38],
	[6, 24, 42],
	[6, 26, 46],
	[6, 28, 50],
];

// GF(256) 指数/对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11d）。
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
	let x = 1;
	for (let i = 0; i < 255; i += 1) {
		GF_EXP[i] = x;
		GF_LOG[x] = i;
		x <<= 1;
		if ((x & 0x100) !== 0) x ^= 0x11d;
	}
	for (let i = 255; i < 512; i += 1) {
		GF_EXP[i] = GF_EXP[i - 255] ?? 0;
	}
}

function gfMul(a: number, b: number): number {
	if (a === 0 || b === 0) return 0;
	return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function rsGeneratorPoly(degree: number): Uint8Array {
	let poly = new Uint8Array([1]);
	for (let i = 0; i < degree; i += 1) {
		const next = new Uint8Array(poly.length + 1);
		const root = GF_EXP[i] ?? 1;
		for (let j = 0; j < poly.length; j += 1) {
			const c = poly[j] ?? 0;
			next[j] = (next[j] ?? 0) ^ c;
			next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(c, root);
		}
		poly = next;
	}
	return poly;
}

function rsComputeEc(data: Uint8Array, ecLen: number): Uint8Array {
	const gen = rsGeneratorPoly(ecLen);
	const rem = new Uint8Array(ecLen);
	for (const byte of data) {
		const factor = byte ^ (rem[0] ?? 0);
		rem.copyWithin(0, 1);
		rem[ecLen - 1] = 0;
		for (let j = 0; j < ecLen; j += 1) {
			rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
		}
	}
	return rem;
}

function totalDataCodewords(spec: VersionSpec): number {
	return spec[1] * spec[2] + spec[3] * spec[4];
}

function selectVersion(
	byteLen: number,
	ecc: QrEccLevel,
): {
	readonly version: number;
	readonly spec: VersionSpec;
} {
	const table = ecc === "M" ? SPEC_M : SPEC_L;
	for (let v = 1; v <= 10; v += 1) {
		const spec = table[v];
		if (spec === null || spec === undefined) continue;
		const countBits = v < 10 ? 8 : 16;
		const neededBits = 4 + countBits + byteLen * 8;
		if (neededBits <= totalDataCodewords(spec) * 8) {
			return { version: v, spec };
		}
	}
	throw new Error(`二维码内容过长（${byteLen} 字节），超出当前支持上限`);
}

function buildDataCodewords(
	bytes: Uint8Array,
	version: number,
	capacityBytes: number,
): Uint8Array {
	const bits: number[] = [];
	const pushBits = (val: number, len: number) => {
		for (let i = len - 1; i >= 0; i -= 1) {
			bits.push((val >> i) & 1);
		}
	};
	// Byte 模式指示符：0100
	pushBits(0b0100, 4);
	pushBits(bytes.length, version < 10 ? 8 : 16);
	for (const byte of bytes) {
		pushBits(byte, 8);
	}
	const capacityBits = capacityBytes * 8;
	const terminator = Math.min(4, capacityBits - bits.length);
	for (let i = 0; i < terminator; i += 1) bits.push(0);
	while (bits.length % 8 !== 0) bits.push(0);

	const out = new Uint8Array(capacityBytes);
	const dataByteLen = bits.length / 8;
	for (let i = 0; i < dataByteLen; i += 1) {
		let val = 0;
		for (let b = 0; b < 8; b += 1) {
			val = (val << 1) | (bits[i * 8 + b] ?? 0);
		}
		out[i] = val;
	}
	let padToggle = 0;
	for (let i = dataByteLen; i < capacityBytes; i += 1) {
		out[i] = padToggle === 0 ? 0xec : 0x11;
		padToggle ^= 1;
	}
	return out;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
	const [ecLen, g1Count, g1Len, g2Count, g2Len] = spec;
	const dataBlocks: Uint8Array[] = [];
	const ecBlocks: Uint8Array[] = [];
	let offset = 0;
	for (let i = 0; i < g1Count; i += 1) {
		const block = data.subarray(offset, offset + g1Len);
		offset += g1Len;
		dataBlocks.push(block);
		ecBlocks.push(rsComputeEc(block, ecLen));
	}
	for (let i = 0; i < g2Count; i += 1) {
		const block = data.subarray(offset, offset + g2Len);
		offset += g2Len;
		dataBlocks.push(block);
		ecBlocks.push(rsComputeEc(block, ecLen));
	}

	const totalBlocks = dataBlocks.length;
	const maxDataLen = Math.max(g1Len, g2Len);
	const out = new Uint8Array(data.length + totalBlocks * ecLen);
	let cursor = 0;
	for (let i = 0; i < maxDataLen; i += 1) {
		for (const block of dataBlocks) {
			if (i < block.length) {
				out[cursor] = block[i] ?? 0;
				cursor += 1;
			}
		}
	}
	for (let i = 0; i < ecLen; i += 1) {
		for (const ec of ecBlocks) {
			out[cursor] = ec[i] ?? 0;
			cursor += 1;
		}
	}
	return out;
}

function formatInfoBits(ecc: QrEccLevel, maskId: number): number {
	// ISO/IEC 18004 Table 25: L = 01, M = 00
	const levelBits = ecc === "L" ? 0b01 : 0b00;
	const data5 = (levelBits << 3) | (maskId & 0b111);
	let d = data5 << 10;
	for (let i = 4; i >= 0; i -= 1) {
		if (((d >> (i + 10)) & 1) !== 0) {
			d ^= 0x537 << i;
		}
	}
	return ((data5 << 10) | d) ^ 0x5412;
}

function versionInfoBits(version: number): number {
	let d = version << 12;
	for (let i = 5; i >= 0; i -= 1) {
		if (((d >> (i + 12)) & 1) !== 0) {
			d ^= 0x1f25 << i;
		}
	}
	return (version << 12) | d;
}

function placeFunctionPatterns(
	size: number,
	version: number,
): { readonly modules: Uint8Array; readonly isFunction: Uint8Array } {
	const modules = new Uint8Array(size * size);
	const isFunction = new Uint8Array(size * size);

	const setFn = (row: number, col: number, dark: boolean) => {
		if (row < 0 || col < 0 || row >= size || col >= size) return;
		const idx = row * size + col;
		modules[idx] = dark ? 1 : 0;
		isFunction[idx] = 1;
	};

	const drawFinder = (top: number, left: number) => {
		for (let dr = -1; dr <= 7; dr += 1) {
			for (let dc = -1; dc <= 7; dc += 1) {
				const r = top + dr;
				const c = left + dc;
				if (r < 0 || c < 0 || r >= size || c >= size) continue;
				const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
				const dark = dist !== 2 && dist !== 4;
				setFn(r, c, dark);
			}
		}
	};

	drawFinder(0, 0);
	drawFinder(0, size - 7);
	drawFinder(size - 7, 0);

	// 定时线（Timing patterns）
	for (let i = 8; i < size - 8; i += 1) {
		const dark = i % 2 === 0;
		setFn(6, i, dark);
		setFn(i, 6, dark);
	}

	// 对齐图案（Alignment patterns）
	const centers = ALIGNMENT_CENTERS[version] ?? [];
	const lastIdx = centers.length - 1;
	for (let i = 0; i < centers.length; i += 1) {
		for (let j = 0; j < centers.length; j += 1) {
			if (
				(i === 0 && j === 0) ||
				(i === 0 && j === lastIdx) ||
				(i === lastIdx && j === 0)
			) {
				continue;
			}
			const cr = centers[i] ?? 0;
			const cc = centers[j] ?? 0;
			for (let dr = -2; dr <= 2; dr += 1) {
				for (let dc = -2; dc <= 2; dc += 1) {
					const dist = Math.max(Math.abs(dr), Math.abs(dc));
					setFn(cr + dr, cc + dc, dist !== 1);
				}
			}
		}
	}

	// 预留格式信息区 + 固定深色模块
	for (let i = 0; i <= 8; i += 1) {
		if (i !== 6) {
			setFn(8, i, false);
			setFn(i, 8, false);
		}
	}
	for (let i = size - 8; i < size; i += 1) {
		setFn(8, i, false);
	}
	for (let i = size - 7; i < size; i += 1) {
		setFn(i, 8, false);
	}
	setFn(size - 8, 8, true);

	// V7+ 版本信息区（18 位双备份）
	if (version >= 7) {
		const bits = versionInfoBits(version);
		for (let i = 0; i < 18; i += 1) {
			const dark = ((bits >> i) & 1) !== 0;
			const a = Math.floor(i / 3);
			const b = size - 11 + (i % 3);
			setFn(a, b, dark);
			setFn(b, a, dark);
		}
	}

	return { modules, isFunction };
}

function writeFormatInfo(
	modules: Uint8Array,
	size: number,
	ecc: QrEccLevel,
	maskId: number,
): void {
	const bits = formatInfoBits(ecc, maskId);
	const bit = (pos: number) => ((bits >> pos) & 1) as 0 | 1;

	// 副本 1：左上角定位符外侧（bit 14 -> bit 0）
	const copy1Coords: readonly (readonly [number, number])[] = [
		[8, 0],
		[8, 1],
		[8, 2],
		[8, 3],
		[8, 4],
		[8, 5],
		[8, 7],
		[8, 8],
		[7, 8],
		[5, 8],
		[4, 8],
		[3, 8],
		[2, 8],
		[1, 8],
		[0, 8],
	];
	for (let i = 0; i < 15; i += 1) {
		const coord = copy1Coords[i];
		if (coord === undefined) continue;
		modules[coord[0] * size + coord[1]] = bit(14 - i);
	}

	// 副本 2：左下角竖条（bit 14..8）+ 右上角横条（bit 7..0）
	for (let i = 0; i < 7; i += 1) {
		modules[(size - 1 - i) * size + 8] = bit(14 - i);
	}
	for (let i = 0; i < 8; i += 1) {
		modules[8 * size + (size - 8 + i)] = bit(7 - i);
	}
}

function placeDataBits(
	modules: Uint8Array,
	isFunction: Uint8Array,
	size: number,
	codewords: Uint8Array,
): void {
	const totalBits = codewords.length * 8;
	let bitIdx = 0;
	let upward = true;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let step = 0; step < size; step += 1) {
			const row = upward ? size - 1 - step : step;
			for (let dx = 0; dx < 2; dx += 1) {
				const col = right - dx;
				const idx = row * size + col;
				if ((isFunction[idx] ?? 0) !== 0) continue;
				let dark = 0;
				if (bitIdx < totalBits) {
					const byte = codewords[bitIdx >> 3] ?? 0;
					dark = (byte >> (7 - (bitIdx & 7))) & 1;
					bitIdx += 1;
				}
				modules[idx] = dark;
			}
		}
		upward = !upward;
	}
}

function maskCondition(maskId: number, row: number, col: number): boolean {
	switch (maskId) {
		case 0:
			return (row + col) % 2 === 0;
		case 1:
			return row % 2 === 0;
		case 2:
			return col % 3 === 0;
		case 3:
			return (row + col) % 3 === 0;
		case 4:
			return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
		case 5:
			return ((row * col) % 2) + ((row * col) % 3) === 0;
		case 6:
			return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
		default:
			return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
	}
}

function evaluatePenalty(modules: Uint8Array, size: number): number {
	let penalty = 0;
	const at = (r: number, c: number) => modules[r * size + c] ?? 0;

	// 规则 1：同色连续 5+ 模块
	for (let r = 0; r < size; r += 1) {
		let runColor = at(r, 0);
		let runLen = 1;
		for (let c = 1; c < size; c += 1) {
			const cur = at(r, c);
			if (cur === runColor) {
				runLen += 1;
			} else {
				if (runLen >= 5) penalty += 3 + (runLen - 5);
				runColor = cur;
				runLen = 1;
			}
		}
		if (runLen >= 5) penalty += 3 + (runLen - 5);
	}
	for (let c = 0; c < size; c += 1) {
		let runColor = at(0, c);
		let runLen = 1;
		for (let r = 1; r < size; r += 1) {
			const cur = at(r, c);
			if (cur === runColor) {
				runLen += 1;
			} else {
				if (runLen >= 5) penalty += 3 + (runLen - 5);
				runColor = cur;
				runLen = 1;
			}
		}
		if (runLen >= 5) penalty += 3 + (runLen - 5);
	}

	// 规则 2：2x2 同色块
	for (let r = 0; r < size - 1; r += 1) {
		for (let c = 0; c < size - 1; c += 1) {
			const v = at(r, c);
			if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) {
				penalty += 3;
			}
		}
	}

	// 规则 3：类定位符 1:1:3:1:1 序列
	const matchesFinderLike = (
		get: (idx: number) => number,
		start: number,
	): boolean => {
		const a =
			get(start) === 1 &&
			get(start + 1) === 0 &&
			get(start + 2) === 1 &&
			get(start + 3) === 1 &&
			get(start + 4) === 1 &&
			get(start + 5) === 0 &&
			get(start + 6) === 1 &&
			get(start + 7) === 0 &&
			get(start + 8) === 0 &&
			get(start + 9) === 0 &&
			get(start + 10) === 0;
		const b =
			get(start) === 0 &&
			get(start + 1) === 0 &&
			get(start + 2) === 0 &&
			get(start + 3) === 0 &&
			get(start + 4) === 1 &&
			get(start + 5) === 0 &&
			get(start + 6) === 1 &&
			get(start + 7) === 1 &&
			get(start + 8) === 1 &&
			get(start + 9) === 0 &&
			get(start + 10) === 1;
		return a || b;
	};
	for (let r = 0; r < size; r += 1) {
		for (let c = 0; c <= size - 11; c += 1) {
			if (matchesFinderLike((i) => at(r, i), c)) penalty += 40;
		}
	}
	for (let c = 0; c < size; c += 1) {
		for (let r = 0; r <= size - 11; r += 1) {
			if (matchesFinderLike((i) => at(i, c), r)) penalty += 40;
		}
	}

	// 规则 4：深浅比例偏离 50%
	let darkCount = 0;
	for (const v of modules) {
		if (v !== 0) darkCount += 1;
	}
	const ratio = (darkCount * 100) / (size * size);
	const k = Math.floor(Math.abs(ratio - 50) / 5);
	penalty += k * 10;

	return penalty;
}

/** 将 UTF-8 字符串编码为标准 QR Code 矩阵（自动选最小版本与最优掩码）。 */
export function encodeQrMatrix(text: string, ecc: QrEccLevel = "M"): QrMatrix {
	const bytes = new TextEncoder().encode(text);
	const { version, spec } = selectVersion(bytes.length, ecc);
	const size = version * 4 + 17;
	const data = buildDataCodewords(bytes, version, totalDataCodewords(spec));
	const codewords = interleaveCodewords(data, spec);

	const { modules: base, isFunction } = placeFunctionPatterns(size, version);
	placeDataBits(base, isFunction, size, codewords);

	let bestModules: Uint8Array | null = null;
	let bestPenalty = Number.POSITIVE_INFINITY;
	for (let maskId = 0; maskId < 8; maskId += 1) {
		const candidate = new Uint8Array(base);
		for (let r = 0; r < size; r += 1) {
			for (let c = 0; c < size; c += 1) {
				const idx = r * size + c;
				if ((isFunction[idx] ?? 0) === 0 && maskCondition(maskId, r, c)) {
					candidate[idx] = (candidate[idx] ?? 0) ^ 1;
				}
			}
		}
		writeFormatInfo(candidate, size, ecc, maskId);
		const score = evaluatePenalty(candidate, size);
		if (score < bestPenalty) {
			bestPenalty = score;
			bestModules = candidate;
		}
	}

	return {
		version,
		size,
		ecc,
		modules: bestModules ?? base,
	};
}

/** 将 QR 矩阵转为单条紧凑 SVG 路径 `d` 字符串（按行合并连续深色模块，体积更小）。 */
export function qrMatrixToSvgPath(matrix: QrMatrix, quietZone = 4): string {
	const parts: string[] = [];
	const { size, modules } = matrix;
	for (let r = 0; r < size; r += 1) {
		let c = 0;
		while (c < size) {
			if ((modules[r * size + c] ?? 0) === 0) {
				c += 1;
				continue;
			}
			const start = c;
			while (c < size && (modules[r * size + c] ?? 0) !== 0) {
				c += 1;
			}
			const run = c - start;
			parts.push(`M${start + quietZone} ${r + quietZone}h${run}v1h-${run}z`);
		}
	}
	return parts.join("");
}

function escapeAttr(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

/** 生成离线自包含的纯 SVG 二维码字符串（固定浅色静区 + 深色模块确保暗色主题下仍高对比可扫）。 */
export function renderQrSvg(text: string, options: QrSvgOptions = {}): string {
	const ecc = options.ecc ?? "M";
	const quietZone = Math.max(0, Math.floor(options.quietZone ?? 4));
	const pixelSize = Math.max(64, Math.floor(options.pixelSize ?? 168));
	const darkColor = options.darkColor ?? "#111111";
	const lightColor = options.lightColor ?? "#ffffff";
	const ariaLabel = options.ariaLabel ?? "扫码连接二维码";

	const matrix = encodeQrMatrix(text, ecc);
	const viewSize = matrix.size + quietZone * 2;
	const pathD = qrMatrixToSvgPath(matrix, quietZone);

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="${escapeAttr(ariaLabel)}" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="${escapeAttr(lightColor)}"/><path d="${pathD}" fill="${escapeAttr(darkColor)}"/></svg>`;
}
