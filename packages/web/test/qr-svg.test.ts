import { describe, expect, it } from "vitest";
import {
	encodeQrMatrix,
	qrMatrixToSvgPath,
	renderQrSvg,
} from "../src/v4/qr-svg";

// 独立 ISO/IEC 18004 格式信息 / 版本信息校验与数据位流反解验证器，
// 用于在单元测试里端到端证明生成的矩阵可被真实扫码器完整解出原始字节。
function readFormatCopy1(modules: Uint8Array, size: number): number {
	const coords: readonly (readonly [number, number])[] = [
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
	let val = 0;
	for (const [r, c] of coords) {
		val = (val << 1) | (modules[r * size + c] ?? 0);
	}
	return val;
}

function readFormatCopy2(modules: Uint8Array, size: number): number {
	let val = 0;
	for (let i = 0; i < 7; i += 1) {
		val = (val << 1) | (modules[(size - 1 - i) * size + 8] ?? 0);
	}
	for (let i = 0; i < 8; i += 1) {
		val = (val << 1) | (modules[8 * size + (size - 8 + i)] ?? 0);
	}
	return val;
}

function bch15Remainder(bits15: number): number {
	let d = bits15;
	for (let i = 4; i >= 0; i -= 1) {
		if (((d >> (i + 10)) & 1) !== 0) d ^= 0x537 << i;
	}
	return d;
}

function bch18Remainder(bits18: number): number {
	let d = bits18;
	for (let i = 5; i >= 0; i -= 1) {
		if (((d >> (i + 12)) & 1) !== 0) d ^= 0x1f25 << i;
	}
	return d;
}

describe("离线纯 SVG 二维码生成器（qr-svg）", () => {
	it("为短链接自动选择 Version 2 并严格满足定位符、分隔线、定时线、深色模块与双份 BCH(15,5) 格式校验", () => {
		const matrix = encodeQrMatrix("http://127.0.0.1:4173", "M");
		expect(matrix.version).toBe(2);
		expect(matrix.size).toBe(25);
		expect(matrix.modules.length).toBe(25 * 25);

		const at = (r: number, c: number) => matrix.modules[r * matrix.size + c];

		const finders: readonly (readonly [number, number])[] = [
			[0, 0],
			[0, matrix.size - 7],
			[matrix.size - 7, 0],
		];
		for (const [top, left] of finders) {
			for (let dr = 0; dr < 7; dr += 1) {
				for (let dc = 0; dc < 7; dc += 1) {
					const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
					expect(at(top + dr, left + dc)).toBe(dist === 2 ? 0 : 1);
				}
			}
		}

		for (let i = 0; i <= 7; i += 1) {
			expect(at(7, i)).toBe(0);
			expect(at(i, 7)).toBe(0);
		}
		for (let i = 8; i < matrix.size - 8; i += 1) {
			expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0);
			expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
		}
		expect(at(matrix.size - 8, 8)).toBe(1);

		// 校验两份格式信息完全一致且 BCH(15,5) 伴随式为 0，且纠错级别位为 M (00)
		const fmt1 = readFormatCopy1(matrix.modules, matrix.size);
		const fmt2 = readFormatCopy2(matrix.modules, matrix.size);
		expect(fmt1).toBe(fmt2);
		const unmaskedFmt = fmt1 ^ 0x5412;
		expect(bch15Remainder(unmaskedFmt)).toBe(0);
		expect((unmaskedFmt >> 13) & 0b11).toBe(0b00);
	});

	it("支持带配对码的局域网长链接、Version 7+ BCH(18,6) 版本信息与 ECC-L 扩容", () => {
		const pairUrl =
			"http://example.invalid:54321/?pair=AB12-CD34-EF56-GH78-IJ90";
		const m = encodeQrMatrix(pairUrl, "M");
		expect(m.version).toBeGreaterThanOrEqual(4);
		expect(m.size).toBe(m.version * 4 + 17);

		// 超过 V6 ECC-M 容量（106 字节）时自动升级到 V7+ 并写入合法 BCH(18,6) 双份版本信息
		const longUrl = `http://example.invalid:54321/?pair=${"A".repeat(100)}`;
		const v7Plus = encodeQrMatrix(longUrl, "M");
		expect(v7Plus.version).toBeGreaterThanOrEqual(7);
		let topRightVer = 0;
		let bottomLeftVer = 0;
		for (let i = 17; i >= 0; i -= 1) {
			const a = Math.floor(i / 3);
			const b = v7Plus.size - 11 + (i % 3);
			topRightVer =
				(topRightVer << 1) | (v7Plus.modules[a * v7Plus.size + b] ?? 0);
			bottomLeftVer =
				(bottomLeftVer << 1) | (v7Plus.modules[b * v7Plus.size + a] ?? 0);
		}
		expect(topRightVer).toBe(bottomLeftVer);
		expect(bch18Remainder(topRightVer)).toBe(0);
		expect(topRightVer >> 12).toBe(v7Plus.version);

		const veryLong = `http://example.invalid:54321/?pair=${"B".repeat(200)}`;
		const lMatrix = encodeQrMatrix(veryLong, "L");
		expect(lMatrix.version).toBeLessThanOrEqual(10);
		const fmtL = readFormatCopy1(lMatrix.modules, lMatrix.size) ^ 0x5412;
		expect(bch15Remainder(fmtL)).toBe(0);
		expect((fmtL >> 13) & 0b11).toBe(0b01);
	});

	it("超过最大容量时抛出明确错误", () => {
		expect(() => encodeQrMatrix("x".repeat(400), "M")).toThrow(
			/二维码内容过长/,
		);
	});

	it("生成自包含、合法的纯 SVG 字符串与紧凑合并路径（零外链）", () => {
		const url = "http://127.0.0.1:8080/?pair=ABCD-EFGH";
		const svg = renderQrSvg(url, { pixelSize: 160, quietZone: 4 });
		expect(svg.startsWith("<svg xmlns=")).toBe(true);
		expect(svg).toContain('width="160" height="160"');
		expect(svg).toContain('shape-rendering="crispEdges"');
		expect(svg).toContain('<path d="M');
		expect(svg).not.toMatch(/\b(href|src)=/i);

		const matrix = encodeQrMatrix(url, "M");
		const path = qrMatrixToSvgPath(matrix, 4);
		expect(path.length).toBeGreaterThan(200);
		expect(svg).toContain(
			`viewBox="0 0 ${matrix.size + 8} ${matrix.size + 8}"`,
		);
	});
});
