import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface StVendorAssets {
	readonly jqueryJs: Buffer;
	readonly lodashJs: Buffer;
	readonly toastrJs: Buffer;
	readonly toastrCss: Buffer;
	readonly vueJs: Buffer;
	readonly zodJs: Buffer;
	readonly yamlJs: Buffer;
}

function packageRoot(): string {
	const here = dirname(fileURLToPath(import.meta.url));
	// src/st-renderer/ or dist/st-renderer/ -> packages/st-compat/
	return resolve(here, "..", "..");
}

function resolveLodashMinJs(
	root: string,
	esmResolve: (specifier: string) => string = (specifier) =>
		import.meta.resolve(specifier),
): string {
	const candidates = [
		join(root, "node_modules", "lodash", "lodash.min.js"),
		resolve(root, "..", "..", "node_modules", "lodash", "lodash.min.js"),
		// 扁平生产安装：node_modules/@dramaticer/st-compat -> ../.. 即 node_modules/
		resolve(root, "..", "..", "lodash", "lodash.min.js"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	try {
		const resolved = fileURLToPath(esmResolve("lodash/lodash.min.js"));
		if (existsSync(resolved)) return resolved;
	} catch {
		// 统一走下方中文报错
	}
	throw new Error("未找到 lodash.min.js（I3：必须使用已登记的 lodash 依赖）");
}

function resolveVueGlobalProdJs(
	root: string,
	esmResolve: (specifier: string) => string = (specifier) =>
		import.meta.resolve(specifier),
): string {
	const candidates = [
		join(root, "node_modules", "vue", "dist", "vue.global.prod.js"),
		resolve(
			root,
			"..",
			"..",
			"node_modules",
			"vue",
			"dist",
			"vue.global.prod.js",
		),
		// 扁平生产安装：node_modules/@dramaticer/st-compat -> ../.. 即 node_modules/
		resolve(root, "..", "..", "vue", "dist", "vue.global.prod.js"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	try {
		const resolved = fileURLToPath(esmResolve("vue/dist/vue.global.prod.js"));
		if (existsSync(resolved)) return resolved;
	} catch {
		// 统一走下方中文报错
	}
	throw new Error("未找到 vue.global.prod.js（I3：必须使用已登记的 vue 依赖）");
}

export { resolveLodashMinJs, resolveVueGlobalProdJs };

let cached: StVendorAssets | null = null;

/**
 * 读取本地预置的沙箱兼容库（jQuery/toastr/zod 自包含垫片 + 已登记依赖 lodash 与 Vue 3），
 * 供服务端注册到 `/sandbox-assets/<bootNonce>/`。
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
		vueJs: readFileSync(resolveVueGlobalProdJs(root)),
		zodJs: readFileSync(join(vendorDir, "zod-shim.js")),
		yamlJs: readFileSync(join(vendorDir, "yaml-shim.js")),
	};
	return cached;
}
