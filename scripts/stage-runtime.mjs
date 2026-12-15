#!/usr/bin/env node
// 共享生产运行时装配器（100% 离线、零符号链接、扁平 node_modules）：
// 供方案 A 绿色便携版（package-release.mjs）、方案 C Tauri v2 桌面壳（package-desktop.mjs）共用。
// 零新增外部依赖，严守 I2/I3：绝不复制 .env、data/、eval-private/ 或根 *_AUDIT.md。
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const RUNTIME_PACKAGES = [
	"core",
	"protocol",
	"canon",
	"visual-stage",
	"media-runtime",
	"st-compat",
	"server",
];

export function readAppVersion() {
	const serverPkg = JSON.parse(
		readFileSync(join(repoRoot, "packages", "server", "package.json"), "utf8"),
	);
	return serverPkg.version ?? "0.1.0";
}

function resolvePackageDirFrom(fromDir, depName) {
	let cursor = resolve(fromDir);
	while (true) {
		const candidate = join(cursor, "node_modules", ...depName.split("/"));
		if (existsSync(join(candidate, "package.json"))) {
			return realpathSync(candidate);
		}
		const parent = dirname(cursor);
		if (parent === cursor) return null;
		cursor = parent;
	}
}

function isOtherPlatformSqliteVec(depName, targetPlatform = process.platform) {
	if (!depName.startsWith("sqlite-vec-")) return false;
	if (targetPlatform === "android") return true;
	const osName = targetPlatform === "win32" ? "windows" : targetPlatform;
	return depName !== `sqlite-vec-${osName}-${process.arch}`;
}

function removeMatchingFiles(dir, predicate) {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		let st;
		try {
			st = lstatSync(fullPath);
		} catch {
			continue;
		}
		if (st.isSymbolicLink()) {
			rmSync(fullPath, { force: true });
			continue;
		}
		if (entry.isDirectory()) {
			if (predicate(fullPath, entry.name, true)) {
				rmSync(fullPath, { recursive: true, force: true });
			} else {
				removeMatchingFiles(fullPath, predicate);
			}
		} else if (predicate(fullPath, entry.name, false)) {
			rmSync(fullPath, { force: true });
		}
	}
}

function copyFilteredPackage(
	srcDir,
	dstDir,
	pkgName,
	targetPlatform = process.platform,
) {
	mkdirSync(dirname(dstDir), { recursive: true });
	cpSync(srcDir, dstDir, {
		recursive: true,
		dereference: false,
		filter: (src) => {
			if (src === srcDir) return true;
			const rel = src.slice(srcDir.length + 1).replaceAll("\\", "/");
			if (rel === "node_modules" || rel.startsWith("node_modules/")) {
				return false;
			}
			// 跳过任何符号链接（确保 0 symlink）
			try {
				if (lstatSync(src).isSymbolicLink()) return false;
			} catch {
				return false;
			}
			if (
				rel.endsWith(".d.ts") ||
				rel.endsWith(".d.ts.map") ||
				rel.endsWith(".js.map") ||
				rel.endsWith(".tsbuildinfo")
			) {
				return false;
			}
			if (
				rel === "test" ||
				rel === "tests" ||
				rel === "__tests__" ||
				rel === "docs" ||
				rel === "example" ||
				rel === "examples"
			) {
				return false;
			}
			if (pkgName === "better-sqlite3") {
				if (rel === "src" || rel === "deps" || rel === "binding.gyp") {
					return false;
				}
				if (targetPlatform === "android") {
					if (rel === "prebuilds" || rel.startsWith("prebuilds/") || rel === "build" || rel.startsWith("build/")) {
						return false;
					}
					return true;
				}
				const targetPrebuild = `prebuilds/${targetPlatform}-${process.arch}.node`;
				if (rel.startsWith("prebuilds/") && rel !== targetPrebuild) {
					return false;
				}
				if (
					rel.startsWith("build/") &&
					rel !== "build/Release" &&
					rel !== "build/Release/better_sqlite3.node"
				) {
					return false;
				}
			}
			return true;
		},
	});
}

/**
 * 100% 离线 BFS 收集 6 个工作区包的全部传递生产依赖，平铺到 targetDir/node_modules（零符号链接）。
 * 同名不同版本冲突自动嵌套到父包 node_modules/ 下，严格等价 Node 解析规则。
 */
function collectFlatProdNodeModules(
	targetNodeModules,
	targetPlatform = process.platform,
) {
	mkdirSync(targetNodeModules, { recursive: true });
	/** @type {Map<string, string>} pkgName -> realSrcDir placed at top-level */
	const topPlaced = new Map();
	/** @type {Map<string, string>} realSrcDir -> installed dstDir */
	const installedDirByReal = new Map();
	/** @type {Array<{ srcDir: string; dstDir: string; isWorkspace: boolean }>} */
	const queue = [];

	for (const name of RUNTIME_PACKAGES) {
		const wsSrc = join(repoRoot, "packages", name);
		queue.push({ srcDir: wsSrc, dstDir: targetNodeModules, isWorkspace: true });
	}

	while (queue.length > 0) {
		const current = queue.shift();
		const pkgJsonPath = join(current.srcDir, "package.json");
		if (!existsSync(pkgJsonPath)) continue;
		const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
		const depNames = new Set([
			...Object.keys(pkg.dependencies ?? {}),
			...Object.keys(pkg.optionalDependencies ?? {}),
		]);
		for (const [peerName, meta] of Object.entries(pkg.peerDependenciesMeta ?? {})) {
			if (meta && meta.optional === false) depNames.add(peerName);
		}
		for (const peerName of Object.keys(pkg.peerDependencies ?? {})) {
			const meta = pkg.peerDependenciesMeta?.[peerName];
			if (!meta?.optional) depNames.add(peerName);
		}

		for (const depName of depNames) {
			if (depName.startsWith("@dramaticer/")) continue;
			if (isOtherPlatformSqliteVec(depName, targetPlatform)) continue;
			const resolved = resolvePackageDirFrom(current.srcDir, depName);
			if (resolved === null) {
				// 跳过未安装的可选依赖（如非当前平台的原生包或可选 peer）
				continue;
			}
			const existingTop = topPlaced.get(depName);
			if (existingTop === resolved) {
				continue;
			}
			let dstDir;
			if (existingTop === undefined) {
				dstDir = join(targetNodeModules, ...depName.split("/"));
				topPlaced.set(depName, resolved);
			} else if (current.isWorkspace) {
				// 冲突：工作区包依赖了另一版本，挂到对应工作区包目录
				const wsPkgName = pkg.name;
				dstDir = join(
					targetNodeModules,
					...wsPkgName.split("/"),
					"node_modules",
					...depName.split("/"),
				);
			} else {
				dstDir = join(current.dstDir, "node_modules", ...depName.split("/"));
			}

			if (!existsSync(join(dstDir, "package.json"))) {
				copyFilteredPackage(resolved, dstDir, depName, targetPlatform);
			}
			if (!installedDirByReal.has(resolved)) {
				installedDirByReal.set(resolved, dstDir);
				queue.push({ srcDir: resolved, dstDir, isWorkspace: false });
			}
		}
	}

	if (targetPlatform !== "android") {
		// 校验 better-sqlite3 当前平台原生二进制（prebuilds/<platform>-<arch>.node 或 build/Release/better_sqlite3.node）确实到位
		const sqlitePrebuild = join(
			targetNodeModules,
			"better-sqlite3",
			"prebuilds",
			`${targetPlatform}-${process.arch}.node`,
		);
		const sqliteCompiled = join(
			targetNodeModules,
			"better-sqlite3",
			"build",
			"Release",
			"better_sqlite3.node",
		);
		if (!existsSync(sqlitePrebuild) && !existsSync(sqliteCompiled)) {
			throw new Error(
				`装配失败：未找到 better-sqlite3 原生模块（${sqlitePrebuild} 或 ${sqliteCompiled}）`,
			);
		}
	}
	return topPlaced.size;
}

function copyWorkspacePackageClean(name, dstPkgDir) {
	const srcPkgDir = join(repoRoot, "packages", name);
	mkdirSync(dstPkgDir, { recursive: true });
	cpSync(join(srcPkgDir, "dist"), join(dstPkgDir, "dist"), {
		recursive: true,
	});
	if (name === "st-compat" && existsSync(join(srcPkgDir, "vendor"))) {
		cpSync(join(srcPkgDir, "vendor"), join(dstPkgDir, "vendor"), {
			recursive: true,
		});
	}
	removeMatchingFiles(
		join(dstPkgDir, "dist"),
		(_full, fileName, isDir) =>
			!isDir &&
			(fileName.endsWith(".d.ts") ||
				fileName.endsWith(".d.ts.map") ||
				fileName.endsWith(".js.map")),
	);
	const rawPkg = JSON.parse(
		readFileSync(join(srcPkgDir, "package.json"), "utf8"),
	);
	const cleanPkg = {
		name: rawPkg.name,
		version: rawPkg.version,
		type: rawPkg.type,
		main: rawPkg.main,
		exports: rawPkg.exports,
		bin: rawPkg.bin,
	};
	writeFileSync(
		join(dstPkgDir, "package.json"),
		`${JSON.stringify(cleanPkg, null, "\t")}\n`,
		"utf8",
	);
}

export function computeSha256(filePath) {
	const hash = createHash("sha256");
	hash.update(readFileSync(filePath));
	return hash.digest("hex");
}

export function writeSha256File(filePath, filename) {
	const digest = computeSha256(filePath);
	const outPath = `${filePath}.sha256`;
	writeFileSync(outPath, `${digest}  ${filename}\n`, "utf8");
	return { digest, outPath };
}

export function maybeSignExecutable(exePath) {
	const signCmd = process.env.DRAMATICER_SIGN_CMD?.trim();
	if (!signCmd) return false;
	const resolvedCmd = signCmd.includes("{file}")
		? signCmd.replaceAll("{file}", `"${exePath}"`)
		: `${signCmd} "${exePath}"`;
	console.log(`[签名] 执行 DRAMATICER_SIGN_CMD 对 ${exePath} 签名...`);
	execSync(resolvedCmd, { cwd: repoRoot, stdio: "inherit" });
	return true;
}

export function writeMigrationLaunchers(bundleDir) {
	if (process.platform === "win32") {
		writeFileSync(
			join(bundleDir, "migrate-legacy.bat"),
			[
				"@echo off",
				"chcp 65001 >nul",
				"setlocal",
				'cd /d "%~dp0"',
				'".\\runtime\\node.exe" --experimental-strip-types --experimental-transform-types --import ./runtime/scripts/ts-loader.mjs ./runtime/scripts/migrate-legacy-v109.ts %*',
				"exit /b %errorlevel%",
				"",
			].join("\r\n"),
			"utf8",
		);
		return;
	}
	writeFileSync(
		join(bundleDir, "migrate-legacy.sh"),
		[
			"#!/bin/sh",
			"set -eu",
			'SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
			'cd "$SCRIPT_DIR"',
			'exec ./runtime/node --experimental-strip-types --experimental-transform-types --import ./runtime/scripts/ts-loader.mjs ./runtime/scripts/migrate-legacy-v109.ts "$@"',
			"",
		].join("\n"),
		{ encoding: "utf8", mode: 0o755 },
	);
}

/**
 * 装配完整、自包含、零符号链接的扁平生产运行时目录（默认含内置 node 可执行文件）。
 */
export function stageRuntime(options) {
	const {
		targetDir,
		skipBuild = false,
		includeNode = true,
		copyRootTemplates = true,
		targetPlatform = process.platform,
	} = options;
	const version = readAppVersion();

	if (!skipBuild) {
		console.log("[runtime 1/4] 构建全部工作区包与前端 (pnpm build)...");
		execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
	}

	rmSync(targetDir, { recursive: true, force: true });
	mkdirSync(targetDir, { recursive: true });

	console.log("[runtime 2/4] 离线收集扁平生产依赖（零符号链接、裁剪 better-sqlite3）...");
	const pkgCount = collectFlatProdNodeModules(
		join(targetDir, "node_modules"),
		targetPlatform,
	);
	console.log(`  已收集 ${pkgCount} 个顶层生产依赖包`);

	console.log(`[runtime 3/4] 装配 ${RUNTIME_PACKAGES.length} 个 @dramaticer/* 运行时包（零重复复制）、前端与文档...`);
	// 仅将被 import 的库包放入 node_modules/@dramaticer/*；server 作为入口直接放 packages/server/ 避免重复打包。
	for (const name of RUNTIME_PACKAGES) {
		if (name === "server") continue;
		copyWorkspacePackageClean(
			name,
			join(targetDir, "node_modules", "@dramaticer", name),
		);
	}
	copyWorkspacePackageClean("server", join(targetDir, "packages", "server"));
	mkdirSync(join(targetDir, "scripts"), { recursive: true });
	for (const file of ["migrate-legacy-v109.ts", "ts-loader.mjs"]) {
		cpSync(join(repoRoot, "scripts", file), join(targetDir, "scripts", file), {
			dereference: true,
		});
	}
	cpSync(
		join(repoRoot, "scripts", "legacy-v109"),
		join(targetDir, "scripts", "legacy-v109"),
		{ recursive: true, dereference: true },
	);
	mkdirSync(join(targetDir, "packages", "core"), { recursive: true });
	cpSync(
		join(repoRoot, "packages", "core", "src"),
		join(targetDir, "packages", "core", "src"),
		{ recursive: true, dereference: true },
	);
	// 兼容旧 CLI 路径 `node packages/st-compat/dist/cli.js`，直接转发到单份 node_modules/@dramaticer/st-compat，不再整包复制第二份。
	const stCompatStubDir = join(targetDir, "packages", "st-compat", "dist");
	mkdirSync(stCompatStubDir, { recursive: true });
	writeFileSync(
		join(stCompatStubDir, "cli.js"),
		'import "../../../node_modules/@dramaticer/st-compat/dist/cli.js";\n',
		"utf8",
	);

	const webDistDst = join(targetDir, "packages", "web", "dist");
	mkdirSync(webDistDst, { recursive: true });
	cpSync(join(repoRoot, "packages", "web", "dist"), webDistDst, {
		recursive: true,
	});

	const docsDst = join(targetDir, "docs");
	mkdirSync(docsDst, { recursive: true });
	for (const item of ["DESIGN.md", "plugins", "specs"]) {
		const src = join(repoRoot, "docs", item);
		if (existsSync(src)) {
			cpSync(src, join(docsDst, item), { recursive: true });
		}
	}

	if (copyRootTemplates) {
		for (const file of [
			"README.md",
			"LICENSE",
			"GLOSSARY.md",
			".env.example",
			"channels.example.yaml",
			"images.example.yaml",
		]) {
			const src = join(repoRoot, file);
			if (existsSync(src)) {
				cpSync(src, join(targetDir, file));
			}
		}
	}

	const rootPkg = {
		name: "dramaticer-runtime",
		version,
		private: true,
		type: "module",
		engines: { node: ">=22.19" },
		scripts: {
			start: "node packages/server/dist/cli.js",
			dramaticer: "node packages/st-compat/dist/cli.js",
			"migrate-legacy":
				"node --experimental-strip-types --experimental-transform-types --import ./scripts/ts-loader.mjs scripts/migrate-legacy-v109.ts",
		},
	};
	writeFileSync(
		join(targetDir, "package.json"),
		`${JSON.stringify(rootPkg, null, "\t")}\n`,
		"utf8",
	);

	if (includeNode) {
		console.log("[runtime 4/4] 内置当前平台 Node.js 运行时...");
		const nodeExeName = process.platform === "win32" ? "node.exe" : "node";
		cpSync(process.execPath, join(targetDir, nodeExeName));
	}

	return {
		version,
		targetDir,
		bytes: directorySize(targetDir),
	};
}

export function directorySize(dir) {
	let total = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		let st;
		try {
			st = lstatSync(fullPath);
		} catch {
			continue;
		}
		if (st.isSymbolicLink()) continue;
		if (entry.isDirectory()) {
			total += directorySize(fullPath);
		} else {
			total += statSync(fullPath).size;
		}
	}
	return total;
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const outIdx = process.argv.indexOf("--out");
	const targetDir = resolve(
		outIdx >= 0 && process.argv[outIdx + 1]
			? process.argv[outIdx + 1]
			: join(repoRoot, "dist-release", "runtime"),
	);
	const skipBuild = process.argv.includes("--skip-build");
	const includeNode = !process.argv.includes("--no-node");
	const result = stageRuntime({ targetDir, skipBuild, includeNode });
	console.log(
		`运行时装配完成：${result.targetDir} (${(result.bytes / 1024 / 1024).toFixed(2)} MiB)`,
	);
}
