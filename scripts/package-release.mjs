#!/usr/bin/env node
// 生成方案 A 零命令行绿色便携整合包（dist-release/dramaticer-portable-v<version>-<platform>-<arch> 及 .zip）。
// 内置当前平台 node 可执行文件 + 裁剪 better-sqlite3 + Win32 托盘/Job Object 启动器 Dramaticer.exe。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	maybeSignExecutable,
	readAppVersion,
	repoRoot,
	stageRuntime,
	writeMigrationLaunchers,
	writeSha256File,
} from "./stage-runtime.mjs";

const skipBuild = process.argv.includes("--skip-build");
const version = readAppVersion();
const releaseName = `dramaticer-portable-v${version}-${process.platform}-${process.arch}`;
const releaseRoot = join(repoRoot, "dist-release");
const bundleDir = join(releaseRoot, releaseName);
const runtimeDir = join(bundleDir, "runtime");
const zipPath = join(releaseRoot, `${releaseName}.zip`);

rmSync(bundleDir, { recursive: true, force: true });
rmSync(zipPath, { force: true });
rmSync(`${zipPath}.sha256`, { force: true });
mkdirSync(bundleDir, { recursive: true });

console.log(`[1/4] 装配共享生产运行时到 ${runtimeDir}...`);
stageRuntime({
	targetDir: runtimeDir,
	skipBuild,
	includeNode: true,
	copyRootTemplates: true,
});

mkdirSync(join(bundleDir, "data"), { recursive: true });
writeMigrationLaunchers(bundleDir);

if (process.platform === "win32") {
	console.log("[2/4] 编译内置 Win32 托盘与 Job Object 启动器 (Dramaticer.exe)...");
	const cscPath = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
	const launcherCs = join(repoRoot, "scripts", "win32-tray-launcher.cs");
	const launcherExe = join(bundleDir, "Dramaticer.exe");
	if (existsSync(cscPath) && existsSync(launcherCs)) {
		execFileSync(
			cscPath,
			[
				"/nologo",
				"/optimize+",
				"/target:winexe",
				`/out:${launcherExe}`,
				"/reference:System.dll",
				"/reference:System.Drawing.dll",
				"/reference:System.Windows.Forms.dll",
				launcherCs,
			],
			{ stdio: "inherit" },
		);
		maybeSignExecutable(launcherExe);
	} else {
		console.warn("[警告] 未找到 csc.exe，跳过编译 Dramaticer.exe，仅生成脚本启动器。");
	}
}

console.log("[3/4] 生成免安装 Node 的备用脚本启动器与使用说明...");
const startBat = [
	"@echo off",
	"chcp 65001 >nul",
	"setlocal",
	'cd /d "%~dp0"',
	"echo ==================================================",
	`echo   Dramaticer v${version} 绿色便携版（备用命令行启动）`,
	"echo ==================================================",
	'if not exist "data" mkdir "data"',
	'if not defined NODE_USE_ENV_PROXY set "NODE_USE_ENV_PROXY=1"',
	'echo [启动] 正在使用内置 Node 启动本地服务 (http://127.0.0.1:8787) ...',
	'start "" "http://127.0.0.1:8787"',
	'"%~dp0runtime\\node.exe" "%~dp0runtime\\packages\\server\\dist\\cli.js" --host 127.0.0.1 --port 8787 --db "%~dp0data\\dramaticer.db" --env "%~dp0data\\.env" --channels "%~dp0data\\channels.yaml" --images "%~dp0data\\images.yaml" --media-dir "%~dp0data\\images" --docs-root "%~dp0runtime\\docs" --web "%~dp0runtime\\packages\\web\\dist" %*',
	"pause",
	"",
].join("\r\n");
writeFileSync(join(bundleDir, "start-console.bat"), startBat, "utf8");

const dramaticerBat = [
	"@echo off",
	"chcp 65001 >nul",
	'cd /d "%~dp0"',
	'"%~dp0runtime\\node.exe" "%~dp0runtime\\packages\\st-compat\\dist\\cli.js" %*',
	"",
].join("\r\n");
writeFileSync(join(bundleDir, "dramaticer.bat"), dramaticerBat, "utf8");

const startPs1 = [
	"$ErrorActionPreference = 'Stop'",
	"Set-Location -LiteralPath $PSScriptRoot",
	`Write-Host "=== Dramaticer v${version} 绿色便携版 ===" -ForegroundColor Cyan`,
	"if (-not (Test-Path 'data')) { New-Item -ItemType Directory -Path 'data' | Out-Null }",
	"$dataDir = Join-Path $PSScriptRoot 'data'",
	"$rt = Join-Path $PSScriptRoot 'runtime'",
	"if (-not $env:NODE_USE_ENV_PROXY) { $env:NODE_USE_ENV_PROXY = '1' }",
	"Start-Process 'http://127.0.0.1:8787'",
	"& (Join-Path $rt 'node.exe') (Join-Path $rt 'packages/server/dist/cli.js') --host 127.0.0.1 --port 8787 --db (Join-Path $dataDir 'dramaticer.db') --env (Join-Path $dataDir '.env') --channels (Join-Path $dataDir 'channels.yaml') --images (Join-Path $dataDir 'images.yaml') --media-dir (Join-Path $dataDir 'images') --docs-root (Join-Path $rt 'docs') --web (Join-Path $rt 'packages/web/dist') @args",
	"",
].join("\n");
writeFileSync(join(bundleDir, "start.ps1"), startPs1, "utf8");

const migrationLauncher =
	process.platform === "win32" ? "migrate-legacy.bat" : "migrate-legacy.sh";
const quickReadme = [
	`# Dramaticer v${version} 绿色便携版`,
	"",
	"## 零命令行开玩",
	"1. 将本压缩包解压到任意英文或中文目录（请勿直接留在压缩包预览内双击）。",
	"2. 双击 `Dramaticer.exe`：程序会自动在后台拉起本地服务并在默认浏览器打开界面，同时在右下角托盘驻留。",
	"3. 首次运行若出现 Windows SmartScreen 蓝色提示（开源未签名构建），点击「更多信息」→「仍要运行」即可。",
	"4. 首次打开后在网页「设置 · 模型与渠道」填入模型 API Key 即可开玩，所有故事数据与密钥均保存在同级 `data/` 目录中。",
	"5. 退出请在右下角托盘图标右键点击「退出 Dramaticer」；即使异常强退，Windows Job Object 也会自动终止后台 Node 进程，不会锁坏数据库。",
	"",
	"## 旧版本存档升级",
	"1. 先关闭程序，完整备份同级 `data/` 文件夹。",
	`2. 在包目录打开命令提示符，运行 \`${migrationLauncher} --input data/dramaticer.db --output data/dramaticer-new.db\`；输出必须是尚不存在的新文件。`,
	"3. 迁移成功后，将新库改名为 `dramaticer.db`，旧库保留为备份，再重新启动程序。",
	"",
].join("\r\n");
writeFileSync(join(bundleDir, "使用说明.txt"), quickReadme, "utf8");

console.log(`[4/4] 压缩生成安装包 ${zipPath}...`);
if (process.platform === "win32") {
	const pwsh = existsSync("C:\\Program Files\\PowerShell\\7\\pwsh.exe")
		? "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
		: "powershell.exe";
	execFileSync(
		pwsh,
		[
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${bundleDir}', '${zipPath}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
		],
		{ stdio: "inherit" },
	);
	const { digest } = writeSha256File(zipPath, `${releaseName}.zip`);
	console.log(`\n方案 A 绿色便携版打包完成！`);
	console.log(`- 便携目录：${bundleDir}`);
	console.log(`- 压缩包：  ${zipPath}`);
	console.log(`- SHA-256： ${digest}`);
} else {
	const tgzPath = `${bundleDir}.tar.gz`;
	execFileSync("tar", ["-czf", tgzPath, "-C", releaseRoot, releaseName], {
		stdio: "inherit",
	});
	const { digest } = writeSha256File(tgzPath, `${releaseName}.tar.gz`);
	console.log(`\n方案 A 便携版打包完成！`);
	console.log(`- 归档：    ${tgzPath}`);
	console.log(`- SHA-256： ${digest}`);
}
