import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface StVendorAssets {
	readonly jqueryJs: Buffer;
	readonly lodashJs: Buffer;
	readonly toastrJs: Buffer;
	readonly toastrCss: Buffer;
	readonly vueJs: Buffer;
	readonly piniaJs: Buffer;
	readonly vueRouterJs: Buffer;
	readonly showdownJs: Buffer;
	readonly markedJs: Buffer;
	readonly tailwindJs: Buffer;
	readonly faCss: Buffer;
	readonly zodJs: Buffer;
	readonly yamlJs: Buffer;
	readonly modules: readonly { specifiers: readonly string[]; data: Buffer }[];
}

// 仅接管已知的浮动引用。显式固定提交的脚本必须保留作者指定的版本。
const MVU_MODULE_SPECIFIERS = ["cdn", "testingcf", "gcore"].flatMap(
	(mirror) => {
		const root = `https://${mirror}.jsdelivr.net/gh`;
		return [
			`${root}/StageDog/tavern_resource/dist/util/mvu_zod.js`,
			...["", "@master", "@beta"].map(
				(version) =>
					`${root}/MagicalAstrogy/MagVarUpdate${version}/artifact/bundle.js`,
			),
		];
	},
);

function packageRoot(): string {
	const here = dirname(fileURLToPath(import.meta.url));
	// src/st-renderer/ or dist/st-renderer/ -> packages/st-compat/
	return resolve(here, "..", "..");
}

function resolvePackageAssetFile(
	root: string,
	pkgName: string,
	relSegments: readonly string[],
	label: string,
	esmResolve: (specifier: string) => string = (specifier) =>
		import.meta.resolve(specifier),
): string {
	const pkgSegments = pkgName.split("/");
	const candidates = [
		join(root, "node_modules", ...pkgSegments, ...relSegments),
		resolve(root, "..", "..", "node_modules", ...pkgSegments, ...relSegments),
		// 扁平生产安装：node_modules/@dramaticer/st-compat -> ../.. 即 node_modules/
		resolve(root, "..", "..", ...pkgSegments, ...relSegments),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	try {
		const specifier = `${pkgName}/${relSegments.join("/")}`;
		const resolved = fileURLToPath(esmResolve(specifier));
		if (existsSync(resolved)) return resolved;
	} catch {
		// 统一走下方中文报错
	}
	throw new Error(`未找到 ${label}（I3：必须使用已登记的 ${pkgName} 依赖）`);
}

function resolveLodashMinJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"lodash",
		["lodash.min.js"],
		"lodash.min.js",
		esmResolve,
	);
}

function resolveVueGlobalProdJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"vue",
		["dist", "vue.global.prod.js"],
		"vue.global.prod.js",
		esmResolve,
	);
}

function resolvePiniaIifeProdJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"pinia",
		["dist", "pinia.iife.prod.js"],
		"pinia.iife.prod.js",
		esmResolve,
	);
}

function resolveVueRouterGlobalProdJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"vue-router",
		["dist", "vue-router.global.prod.js"],
		"vue-router.global.prod.js",
		esmResolve,
	);
}

function resolveShowdownMinJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"showdown",
		["dist", "showdown.min.js"],
		"showdown.min.js",
		esmResolve,
	);
}

function resolveMarkedUmdJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"marked",
		["lib", "marked.umd.js"],
		"marked.umd.js",
		esmResolve,
	);
}

function resolveTailwindBrowserJs(
	root: string,
	esmResolve?: (specifier: string) => string,
): string {
	return resolvePackageAssetFile(
		root,
		"@tailwindcss/browser",
		["dist", "index.global.js"],
		"@tailwindcss/browser/dist/index.global.js",
		esmResolve,
	);
}

export {
	resolveLodashMinJs,
	resolveMarkedUmdJs,
	resolvePiniaIifeProdJs,
	resolveShowdownMinJs,
	resolveTailwindBrowserJs,
	resolveVueGlobalProdJs,
	resolveVueRouterGlobalProdJs,
};

let cached: StVendorAssets | null = null;

/**
 * 读取本地预置的沙箱兼容库（jQuery/toastr/zod/yaml/fa 自包含垫片 + 已登记依赖 lodash/Vue 3/Pinia/VueRouter/showdown/marked/Tailwind），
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
		piniaJs: readFileSync(resolvePiniaIifeProdJs(root)),
		vueRouterJs: readFileSync(resolveVueRouterGlobalProdJs(root)),
		showdownJs: readFileSync(resolveShowdownMinJs(root)),
		markedJs: readFileSync(resolveMarkedUmdJs(root)),
		tailwindJs: readFileSync(resolveTailwindBrowserJs(root)),
		faCss: readFileSync(join(vendorDir, "fa-shim.css")),
		zodJs: readFileSync(join(vendorDir, "zod-shim.js")),
		yamlJs: readFileSync(join(vendorDir, "yaml-shim.js")),
		modules: [
			{
				specifiers: MVU_MODULE_SPECIFIERS,
				data: readFileSync(join(vendorDir, "mvu-module.mjs")),
			},
		],
	};
	return cached;
}
