import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import {
	computeStrongEtag,
	downscalePng,
	matchesIfNoneMatch,
	parseThumbnailWidth,
	readPngDimensions,
} from "../src/media-thumbnail.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-media-thumb-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(options?: {
	readonly password?: string;
}): Promise<{ readonly running: RunningServer; readonly mediaDir: string }> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: options?.password ?? null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return { running, mediaDir };
}

function pngChunk(name: string, data: Uint8Array): Buffer {
	const type = Buffer.from(name, "ascii");
	const body = Buffer.from(data);
	const out = Buffer.alloc(12 + body.length);
	out.writeUInt32BE(body.length, 0);
	type.copy(out, 4);
	body.copy(out, 8);
	out.writeUInt32BE(crc32(Buffer.concat([type, body])) >>> 0, 8 + body.length);
	return out;
}

/** 生成带渐变像素与可选 ST 角色卡 tEXt 块的真实 RGBA PNG。 */
function buildTestPng(width: number, height: number, card?: unknown): Buffer {
	const signature = Buffer.from([
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6; // RGBA
	const stride = width * 4;
	const raw = Buffer.alloc(height * (1 + stride));
	for (let y = 0; y < height; y += 1) {
		const rowOff = y * (1 + stride);
		raw[rowOff] = 0; // None filter
		for (let x = 0; x < width; x += 1) {
			const off = rowOff + 1 + x * 4;
			raw[off] = (x * 7 + y * 3) & 0xff;
			raw[off + 1] = ((x * 11) ^ (y * 5)) & 0xff;
			raw[off + 2] = (x + y * 13) & 0xff;
			raw[off + 3] = 255;
		}
	}
	const chunks: Buffer[] = [
		signature,
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", deflateSync(raw, { level: 1 })),
	];
	if (card !== undefined) {
		const text = Buffer.concat([
			Buffer.from("chara", "latin1"),
			Buffer.from([0]),
			Buffer.from(
				Buffer.from(JSON.stringify(card), "utf8").toString("base64"),
				"latin1",
			),
		]);
		chunks.push(pngChunk("tEXt", text));
	}
	chunks.push(pngChunk("IEND", Buffer.alloc(0)));
	return Buffer.concat(chunks);
}

describe("媒体 ETag 304、?w= 缩略图与 /api/media/blobs/:id", () => {
	it("parseThumbnailWidth 钳位到 [64, 1024] 且 matchesIfNoneMatch 遵守 RFC 9110 弱比较", () => {
		expect(parseThumbnailWidth(new URL("http://localhost/a"))).toBeNull();
		expect(parseThumbnailWidth(new URL("http://localhost/a?w=abc"))).toBeNull();
		expect(parseThumbnailWidth(new URL("http://localhost/a?w=0"))).toBeNull();
		expect(parseThumbnailWidth(new URL("http://localhost/a?w=16"))).toBe(64);
		expect(parseThumbnailWidth(new URL("http://localhost/a?w=320"))).toBe(320);
		expect(parseThumbnailWidth(new URL("http://localhost/a?w=4096"))).toBe(
			1024,
		);

		const etag = computeStrongEtag("a".repeat(64), 320);
		expect(etag).toBe(`"sha256-${"a".repeat(64)}-w320"`);
		expect(matchesIfNoneMatch(etag, etag)).toBe(true);
		expect(matchesIfNoneMatch(`W/${etag}`, etag)).toBe(true);
		expect(matchesIfNoneMatch(`"other", W/${etag}`, etag)).toBe(true);
		expect(matchesIfNoneMatch("*", etag)).toBe(true);
		expect(matchesIfNoneMatch('"sha256-other"', etag)).toBe(false);
	});

	it("封面与立绘返回强 ETag、If-None-Match 304，以及 ?w=320 缩略图降采样与磁盘缓存", async () => {
		const { running, mediaDir } = await startTestServer();
		const bigPng = buildTestPng(640, 480, {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "岚月",
				description: "测试角色卡".repeat(60),
				first_mes: "欢迎。",
			},
		});
		const created = await fetch(`${running.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: { format: "png", data: bigPng.toString("base64") },
			}),
		});
		expect(created.status).toBe(201);
		const { story } = (await created.json()) as { story: { id: string } };

		// 1. 原图封面：强 ETag + Cache-Control + 304（精确与 W/ 弱比较）
		const coverUrl = `${running.origin}/api/stories/${story.id}/media/cover`;
		const res1 = await fetch(coverUrl);
		expect(res1.status).toBe(200);
		const etag = res1.headers.get("etag") ?? "";
		expect(etag).toMatch(/^"sha256-[a-f0-9]{64}"$/);
		expect(res1.headers.get("cache-control")).toBe(
			"private, max-age=0, must-revalidate",
		);
		const fullBytes = Buffer.from(await res1.arrayBuffer());
		expect(fullBytes).toEqual(bigPng);

		const res304 = await fetch(coverUrl, {
			headers: { "If-None-Match": etag },
		});
		expect(res304.status).toBe(304);
		expect(res304.headers.get("etag")).toBe(etag);
		expect((await res304.arrayBuffer()).byteLength).toBe(0);

		const resWeak304 = await fetch(coverUrl, {
			headers: { "If-None-Match": `W/${etag}` },
		});
		expect(resWeak304.status).toBe(304);

		// 2. ?w=320 缩略图：输出尺寸 <= 320px，体积显著小于原图，写入 .thumbs 缓存，二次请求 304
		const thumbUrl = `${coverUrl}?w=320`;
		const thumbRes1 = await fetch(thumbUrl);
		expect(thumbRes1.status).toBe(200);
		expect(thumbRes1.headers.get("content-type")).toBe("image/png");
		expect(thumbRes1.headers.get("vary")).toBe("Accept");
		expect(thumbRes1.headers.get("x-dramaticer-thumbnail")).toBe("resized");
		const thumbEtag = thumbRes1.headers.get("etag") ?? "";
		expect(thumbEtag).toMatch(/^"sha256-[a-f0-9]{64}-w320"$/);
		const thumbBytes = Buffer.from(await thumbRes1.arrayBuffer());
		const dims = readPngDimensions(thumbBytes);
		expect(dims).toEqual({ width: 320, height: 240 });
		expect(thumbBytes.byteLength).toBeLessThan(bigPng.byteLength);

		const thumbsDir = join(mediaDir, ".thumbs");
		expect(existsSync(thumbsDir)).toBe(true);
		expect(readdirSync(thumbsDir).some((f) => f.endsWith("-w320.png"))).toBe(
			true,
		);

		// 命中磁盘缓存（无 If-None-Match）返回完全一致的缩略图字节
		const thumbResCached = await fetch(thumbUrl);
		expect(thumbResCached.status).toBe(200);
		expect(thumbResCached.headers.get("x-dramaticer-thumbnail")).toBe(
			"resized",
		);
		expect(Buffer.from(await thumbResCached.arrayBuffer())).toEqual(thumbBytes);

		// 携带缩略图 ETag 返回 304
		const thumbRes304 = await fetch(thumbUrl, {
			headers: { "If-None-Match": thumbEtag },
		});
		expect(thumbRes304.status).toBe(304);
		expect(thumbRes304.headers.get("etag")).toBe(thumbEtag);
		expect((await thumbRes304.arrayBuffer()).byteLength).toBe(0);

		// 3. 立绘同样支持 ?w=320 与 304
		const portraitUrl = `${running.origin}/api/stories/${story.id}/media/portrait/${encodeURIComponent("岚月")}?w=320`;
		const portraitRes = await fetch(portraitUrl);
		expect(portraitRes.status).toBe(200);
		expect(portraitRes.headers.get("x-dramaticer-thumbnail")).toBe("resized");
		expect(
			readPngDimensions(Buffer.from(await portraitRes.arrayBuffer())),
		).toEqual({ width: 320, height: 240 });

		// 4. SVG 占位封面也具备强 ETag、304 与 sandbox CSP
		running.store.createStory({ id: "svg-only", title: "占位测试" });
		const svgUrl = `${running.origin}/api/stories/svg-only/media/cover`;
		const svgRes = await fetch(svgUrl);
		expect(svgRes.status).toBe(200);
		expect(svgRes.headers.get("content-security-policy")).toBe("sandbox");
		const svgEtag = svgRes.headers.get("etag") ?? "";
		expect(svgEtag).toMatch(/^"sha256-[a-f0-9]{64}"$/);
		const svg304 = await fetch(svgUrl, {
			headers: { "If-None-Match": svgEtag },
		});
		expect(svg304.status).toBe(304);
	});

	it("GET /api/media/blobs/:id 支持不可变长期缓存、ETag 304、?w=320 缩略图、非 PNG 透传与 SVG/HTML sandbox CSP", async () => {
		const { running } = await startTestServer();
		const bigPng = buildTestPng(640, 320);
		const pngBlob = running.store.putMediaBlob({
			content: bigPng,
			mimeType: "image/png",
			kind: "avatar",
			filename: "hero.png",
		});

		const blobUrl = `${running.origin}/api/media/blobs/${pngBlob.id}`;
		const res1 = await fetch(blobUrl);
		expect(res1.status).toBe(200);
		expect(res1.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(res1.headers.get("etag")).toBe(`"sha256-${pngBlob.sha256}"`);
		expect(res1.headers.get("content-security-policy")).toBeNull();
		expect(Buffer.from(await res1.arrayBuffer())).toEqual(bigPng);

		const res304 = await fetch(blobUrl, {
			headers: { "If-None-Match": `W/"sha256-${pngBlob.sha256}"` },
		});
		expect(res304.status).toBe(304);
		expect(res304.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);

		// ?w=320 缩略图
		const thumbRes = await fetch(`${blobUrl}?w=320`);
		expect(thumbRes.status).toBe(200);
		expect(thumbRes.headers.get("x-dramaticer-thumbnail")).toBe("resized");
		expect(thumbRes.headers.get("etag")).toBe(
			`"sha256-${pngBlob.sha256}-w320"`,
		);
		const thumbBuf = Buffer.from(await thumbRes.arrayBuffer());
		expect(readPngDimensions(thumbBuf)).toEqual({ width: 320, height: 160 });
		expect(thumbBuf.byteLength).toBeLessThan(bigPng.byteLength);

		// 小图与非 PNG 透传不崩溃
		const smallPng = buildTestPng(120, 90);
		expect(downscalePng(smallPng, 320)).toBeNull();
		const webpBytes = Buffer.from([
			0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
		]);
		const webpBlob = running.store.putMediaBlob({
			content: webpBytes,
			mimeType: "image/webp",
			kind: "avatar",
		});
		const webpThumb = await fetch(
			`${running.origin}/api/media/blobs/${webpBlob.id}?w=320`,
		);
		expect(webpThumb.status).toBe(200);
		expect(webpThumb.headers.get("x-dramaticer-thumbnail")).toBe("passthrough");
		expect(Buffer.from(await webpThumb.arrayBuffer())).toEqual(webpBytes);

		// SVG 与 HTML 媒体块强制附加 Content-Security-Policy: sandbox 防 XSS
		const svgBlob = running.store.putMediaBlob({
			content: Buffer.from("<svg><rect width='10' height='10'/></svg>"),
			mimeType: "image/svg+xml",
			kind: "attachment",
		});
		const svgRes = await fetch(
			`${running.origin}/api/media/blobs/${svgBlob.id}`,
		);
		expect(svgRes.status).toBe(200);
		expect(svgRes.headers.get("content-security-policy")).toBe("sandbox");

		const htmlBlob = running.store.putMediaBlob({
			content: Buffer.from(
				"<html><body><script>alert(1)</script></body></html>",
			),
			mimeType: "text/html",
			kind: "attachment",
		});
		const htmlRes = await fetch(
			`${running.origin}/api/media/blobs/${htmlBlob.id}`,
		);
		expect(htmlRes.status).toBe(200);
		expect(htmlRes.headers.get("content-security-policy")).toBe("sandbox");

		// 不存在的媒体块返回 404
		expect(
			(await fetch(`${running.origin}/api/media/blobs/non-existent-blob`))
				.status,
		).toBe(404);
	});
});
