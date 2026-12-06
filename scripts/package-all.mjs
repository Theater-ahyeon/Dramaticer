#!/usr/bin/env node
// 统一发布流水线：构建一次 monorepo，先后生成方案 C 桌面版与方案 A 绿色便携版并汇总 SHA256SUMS.txt。
import { execFileSync, execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./stage-runtime.mjs";

const skipBuild = process.argv.includes("--skip-build");
const releaseRoot = join(repoRoot, "dist-release");

if (!skipBuild) {
	console.log("[package:all 1/3] 构建全部工作区包与前端 (pnpm build)...");
	execSync("pnpm build", { cwd: repoRoot, stdio: "inherit" });
} else {
	console.log("[package:all 1/3] 跳过 pnpm build（--skip-build）...");
}

console.log("[package:all 2/3] 构建方案 C 桌面版 (Tauri v2 + Node Sidecar)...");
execFileSync(
	process.execPath,
	[join(repoRoot, "scripts", "package-desktop.mjs"), "--skip-build"],
	{ cwd: repoRoot, stdio: "inherit" },
);

console.log("[package:all 3/4] 构建方案 A 绿色便携版 (Win32 Tray + Node)...");
execFileSync(
	process.execPath,
	[join(repoRoot, "scripts", "package-release.mjs"), "--skip-build"],
	{ cwd: repoRoot, stdio: "inherit" },
);

const androidSdk =
	process.env.ANDROID_HOME ||
	process.env.ANDROID_SDK_ROOT ||
	"E:\\Android\\Sdk";
if (existsSync(join(androidSdk, "build-tools")) && existsSync(join(androidSdk, "platforms"))) {
	console.log("[package:all 4/4] 检测到 Android SDK，构建 Android 独立离线 APK (arm64-v8a)...");
	execFileSync(
		process.execPath,
		[join(repoRoot, "scripts", "package-android.mjs"), "--abi", "arm64-v8a", "--skip-build"],
		{ cwd: repoRoot, stdio: "inherit" },
	);
} else {
	console.log("[package:all 4/4] 未检测到 Android SDK，跳过 Android APK 构建。");
}

if (existsSync(releaseRoot)) {
	const lines = [];
	for (const name of readdirSync(releaseRoot).sort()) {
		if (!name.endsWith(".sha256")) continue;
		const content = readFileSync(join(releaseRoot, name), "utf8").trim();
		if (content) lines.push(content);
	}
	if (lines.length > 0) {
		const sumsPath = join(releaseRoot, "SHA256SUMS.txt");
		writeFileSync(sumsPath, `${lines.join("\n")}\n`, "utf8");
		console.log(`\n已汇总校验和至 ${sumsPath}:\n${lines.join("\n")}`);
	}
}
