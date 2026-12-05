import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface StVendorAssets {
	readonly jqueryJs: Buffer;
	readonly lodashJs: Buffer;
	readonly toastrJs: Buffer;
	readonly toastrCss: Buffer;
}

function packageRoot(): string {
	const here = dirname(fileURLToPath(import.meta.url));
	// src/st-renderer/ or dist/st-renderer/ -> packages/st-compat/
	return resolve(here, "..", "..");
}

function resolveLodashMinJs(root: string): string {
	const local = join(root, "node_modules", "lodash", "lodash.min.js");
	if (existsSync(local)) return local;
	const hoisted = resolve(
		root,
		"..",
		"..",
		"node_modules",
		"lodash",
		"lodash.min.js",
	);
	if (existsSync(hoisted)) return hoisted;
	throw new Error("未找到 lodash.min.js（I3：必须使用已登记的 lodash 依赖）");
}

let cached: StVendorAssets | null = null;

/**
 * 读取本地预置的沙箱兼容库（jQuery/toastr 自包含垫片 + 已登记依赖 lodash），
 * 零新增 npm 依赖（I3），供服务端注册到 `/sandbox-assets/<bootNonce>/`。
 */
export function readStVendorAssets(): StVendorAssets {
	if (cached !== null) return cached;
	const root = packageRoot();
	const vendorDir = join(root, "vendor");
	cached = {
		jqueryJs: readFileSync(join(vendorDir, "jquery-shim.js")),
		lodashJs: readFileSync(resolveLodashMinJs(root)),
		toastrJs: readFileSync(join(vendorDir, "toastr-shim.js")),
		toastrCss: readFileSync(join(vendorDir, "toastr-shim.css")),
	};
	return cached;
}
