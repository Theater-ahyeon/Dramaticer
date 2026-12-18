import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import type { SandboxVendorAssetUrls } from "@dramaticer/protocol";
import { HttpError } from "./http.js";
import { isInsideDirectory, resolveMediaFile } from "./story-media.js";

/** 单资产文件硬上限：16 MiB。 */
export const MAX_SANDBOX_ASSET_BYTES = 16 * 1024 * 1024;

/** 楼层渲染内联脚本超过 16 KB 时外置为 `/sandbox-assets/` 静态文件。 */
export const FLOOR_INLINE_SCRIPT_EXTERNALIZE_THRESHOLD = 16 * 1024;

export const SANDBOX_ASSETS_SUBDIR = "sandbox-assets";

export type SandboxAssetExt = "js" | "mjs" | "css";

export interface StoredSandboxAsset {
	readonly sha256: string;
	readonly ext: SandboxAssetExt;
	readonly byteSize: number;
	readonly fileName: string;
	readonly urlPath: string;
}

export interface StVendorBuffers {
	readonly jqueryJs: Buffer;
	readonly lodashJs: Buffer;
	readonly toastrJs: Buffer;
	readonly toastrCss: Buffer;
	readonly vueJs?: Buffer;
	readonly piniaJs?: Buffer;
	readonly vueRouterJs?: Buffer;
	readonly showdownJs?: Buffer;
	readonly markedJs?: Buffer;
	readonly tailwindJs?: Buffer;
	readonly faCss?: Buffer;
	readonly zodJs?: Buffer;
	readonly yamlJs?: Buffer;
	readonly modules?: readonly { specifiers: readonly string[]; data: Buffer }[];
}

export interface SandboxAssetsContext {
	readonly dir: string;
	readonly bootNonce: string;
	readonly vendorUrls: SandboxVendorAssetUrls;
}

const ASSET_PATH_RE =
	/^\/sandbox-assets\/([a-f0-9]{32,64})\/([a-f0-9]{64})\.(js|mjs|css)$/;

const ASSET_CONTENT_TYPES: Readonly<Record<SandboxAssetExt, string>> = {
	js: "text/javascript; charset=utf-8",
	mjs: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
};

/**
 * 将内容寻址静态资产写入 `<mediaDir>/sandbox-assets/<sha[:2]>/<sha>.(js|mjs|css)`。
 * 同内容去重落盘，单文件上限 16 MiB。
 */
export async function ensureSandboxAsset(
	mediaDir: string,
	bootNonce: string,
	data: Uint8Array | string,
	ext: SandboxAssetExt,
): Promise<StoredSandboxAsset> {
	const buf =
		typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
	if (buf.byteLength > MAX_SANDBOX_ASSET_BYTES) {
		throw new Error(
			`沙箱外置资产体积 ${buf.byteLength} 字节超过 ${MAX_SANDBOX_ASSET_BYTES} 字节上限`,
		);
	}
	const sha256 = createHash("sha256").update(buf).digest("hex");
	const fileName = `${SANDBOX_ASSETS_SUBDIR}/${sha256.slice(0, 2)}/${sha256}.${ext}`;
	const target = resolve(mediaDir, ...fileName.split("/"));
	if (!isInsideDirectory(mediaDir, target)) {
		throw new Error(`沙箱外置资产路径越界：${fileName}`);
	}
	await mkdir(dirname(target), { recursive: true });
	try {
		await writeFile(target, buf, { flag: "wx" });
	} catch (error) {
		const code =
			error instanceof Error && "code" in error
				? (error as NodeJS.ErrnoException).code
				: undefined;
		if (code !== "EEXIST") throw error;
	}
	return {
		sha256,
		ext,
		byteSize: buf.byteLength,
		fileName,
		urlPath: `/sandbox-assets/${bootNonce}/${sha256}.${ext}`,
	};
}

export async function ensureVendorSandboxAssets(
	mediaDir: string,
	bootNonce: string,
	buffers: StVendorBuffers,
): Promise<SandboxVendorAssetUrls> {
	const optional = (
		buf: Buffer | undefined,
		ext: SandboxAssetExt,
	): Promise<StoredSandboxAsset | null> =>
		buf === undefined
			? Promise.resolve(null)
			: ensureSandboxAsset(mediaDir, bootNonce, buf, ext);
	const [
		jquery,
		lodash,
		toastrJs,
		toastrCss,
		vueJs,
		piniaJs,
		vueRouterJs,
		showdownJs,
		markedJs,
		tailwindJs,
		faCss,
		zodJs,
		yamlJs,
		modules,
	] = await Promise.all([
		ensureSandboxAsset(mediaDir, bootNonce, buffers.jqueryJs, "js"),
		ensureSandboxAsset(mediaDir, bootNonce, buffers.lodashJs, "js"),
		ensureSandboxAsset(mediaDir, bootNonce, buffers.toastrJs, "js"),
		ensureSandboxAsset(mediaDir, bootNonce, buffers.toastrCss, "css"),
		optional(buffers.vueJs, "js"),
		optional(buffers.piniaJs, "js"),
		optional(buffers.vueRouterJs, "js"),
		optional(buffers.showdownJs, "js"),
		optional(buffers.markedJs, "js"),
		optional(buffers.tailwindJs, "js"),
		optional(buffers.faCss, "css"),
		optional(buffers.zodJs, "js"),
		optional(buffers.yamlJs, "js"),
		Promise.all(
			(buffers.modules ?? []).map(async ({ specifiers, data }) => {
				const { urlPath } = await ensureSandboxAsset(
					mediaDir,
					bootNonce,
					data,
					"mjs",
				);
				return specifiers.map((specifier) => [specifier, urlPath] as const);
			}),
		),
	]);
	return {
		jqueryJs: jquery.urlPath,
		lodashJs: lodash.urlPath,
		toastrJs: toastrJs.urlPath,
		toastrCss: toastrCss.urlPath,
		...(vueJs === null ? {} : { vueJs: vueJs.urlPath }),
		...(piniaJs === null ? {} : { piniaJs: piniaJs.urlPath }),
		...(vueRouterJs === null ? {} : { vueRouterJs: vueRouterJs.urlPath }),
		...(showdownJs === null ? {} : { showdownJs: showdownJs.urlPath }),
		...(markedJs === null ? {} : { markedJs: markedJs.urlPath }),
		...(tailwindJs === null ? {} : { tailwindJs: tailwindJs.urlPath }),
		...(faCss === null ? {} : { faCss: faCss.urlPath }),
		...(zodJs === null ? {} : { zodJs: zodJs.urlPath }),
		...(yamlJs === null ? {} : { yamlJs: yamlJs.urlPath }),
		...(modules.length
			? { moduleImports: Object.fromEntries(modules.flat()) }
			: {}),
	};
}

function timingSafeHexEqual(left: string, right: string): boolean {
	if (left.length !== right.length) return false;
	return timingSafeEqual(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

/**
 * 提供 `/sandbox-assets/<bootNonce>/<sha256>.(js|mjs|css)` 只读静态端点：
 * - 在 Cookie 会话认证之前放行（兼容 P3 局域网密码模式，严禁 30x 重定向）；
 * - 随机 `bootNonce` 防跨站/局域网路径指纹探测；
 * - 窄 CORS `Access-Control-Allow-Origin: *` 仅施加于 `/sandbox-assets/*`（严禁施加于 `/api/*`）；
 * - 强不可变缓存 + `X-Content-Type-Options: nosniff` + 符号链接路径校验 + 16 MiB 上限。
 */
export async function handleSandboxAssetRequest(
	res: ServerResponse,
	pathname: string,
	method: string,
	mediaDir: string,
	expectedBootNonce: string,
): Promise<boolean> {
	if (!pathname.startsWith("/sandbox-assets/")) {
		return false;
	}
	if (method !== "GET" && method !== "HEAD") {
		throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
	const match = ASSET_PATH_RE.exec(pathname);
	if (match === null) {
		throw new HttpError(404, "not_found", "没有找到沙箱静态资产");
	}
	const nonce = match[1] ?? "";
	const sha256 = match[2] ?? "";
	const ext = match[3] as SandboxAssetExt;
	if (
		!timingSafeHexEqual(nonce.toLowerCase(), expectedBootNonce.toLowerCase())
	) {
		throw new HttpError(404, "not_found", "没有找到沙箱静态资产");
	}
	const fileName = `${SANDBOX_ASSETS_SUBDIR}/${sha256}.${ext}`;
	const shardedFileName = `${SANDBOX_ASSETS_SUBDIR}/${sha256.slice(0, 2)}/${sha256}.${ext}`;
	const realPath =
		(await resolveMediaFile(mediaDir, shardedFileName)) ??
		(await resolveMediaFile(mediaDir, fileName));
	if (realPath === null) {
		throw new HttpError(404, "not_found", "没有找到沙箱静态资产");
	}
	const info = await stat(realPath).catch(() => null);
	if (info === null || !info.isFile() || info.size > MAX_SANDBOX_ASSET_BYTES) {
		throw new HttpError(404, "not_found", "沙箱静态资产不可读或超过体积上限");
	}
	const content = method === "HEAD" ? null : await readFile(realPath);
	res.writeHead(200, {
		"Content-Type": ASSET_CONTENT_TYPES[ext],
		"Content-Length": info.size,
		"Cache-Control": "public, max-age=31536000, immutable",
		"X-Content-Type-Options": "nosniff",
		"Access-Control-Allow-Origin": "*",
	});
	res.end(content === null ? undefined : content);
	return true;
}
