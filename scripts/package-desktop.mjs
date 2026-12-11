#!/usr/bin/env node
// 生成方案 C 桌面应用包（Tauri v2 + 内置 Node Sidecar + Windows Job Object）：
// 输出 dist-release/dramaticer-desktop-v<version>-<platform>-<arch> 及 .zip + .sha256。
import { execFileSync, execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	maybeSignExecutable,
	readAppVersion,
	repoRoot,
	stageRuntime,
	writeSha256File,
} from "./stage-runtime.mjs";

const skipBuild = process.argv.includes("--skip-build");
const skipCargo = process.argv.includes("--skip-cargo");
const version = readAppVersion();
const releaseName = `dramaticer-desktop-v${version}-${process.platform}-${process.arch}`;
const releaseRoot = join(repoRoot, "dist-release");
const bundleDir = join(releaseRoot, releaseName);
const runtimeDir = join(bundleDir, "runtime");
const zipPath = join(releaseRoot, `${releaseName}.zip`);
const desktopDir = join(repoRoot, "apps", "desktop");
// 默认使用系统临时目录作为 CARGO_TARGET_DIR，既不污染仓库也不受工作区目录完整性标签影响
const cargoTargetDir =
	process.env.CARGO_TARGET_DIR?.trim() ||
	join(tmpdir(), "dramaticer-desktop-cargo-target");

function findVsVcvars64() {
	const candidates = [
		"C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat",
		"C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat",
		"C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\VC\\Auxiliary\\Build\\vcvars64.bat",
		"C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\VC\\Auxiliary\\Build\\vcvars64.bat",
		"C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat",
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

function buildDesktopShell() {
	if (skipCargo) {
		console.log("[2/4] 跳过 Cargo 编译（--skip-cargo），复用已有产物...");
		return;
	}
	console.log(`[2/4] 编译 Tauri v2 桌面壳 (apps/desktop -> ${cargoTargetDir})...`);
	if (!existsSync(join(desktopDir, "icons", "icon.ico"))) {
		execFileSync(process.execPath, [join(repoRoot, "scripts", "generate-desktop-icons.mjs")], {
			cwd: repoRoot,
			stdio: "inherit",
		});
	}
	const cargoEnv = { ...process.env, CARGO_TARGET_DIR: cargoTargetDir };
	if (process.platform === "win32") {
		const vcvars = findVsVcvars64();
		if (vcvars) {
			execSync(
				`cmd /d /s /c ""${vcvars}" && cargo build --release"`,
				{ cwd: desktopDir, env: cargoEnv, stdio: "inherit" },
			);
			return;
		}
	}
	execSync("cargo build --release", { cwd: desktopDir, env: cargoEnv, stdio: "inherit" });
}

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

buildDesktopShell();

console.log("[3/4] 组装桌面版目录与使用说明...");
const binName =
	process.platform === "win32" ? "dramaticer-desktop.exe" : "dramaticer-desktop";
const builtBin = join(cargoTargetDir, "release", binName);
if (!existsSync(builtBin)) {
	throw new Error(`未找到桌面壳编译产物：${builtBin}`);
}
const targetExeName = process.platform === "win32" ? "Dramaticer.exe" : "dramaticer";
const targetExePath = join(bundleDir, targetExeName);
cpSync(builtBin, targetExePath);
maybeSignExecutable(targetExePath);

mkdirSync(join(bundleDir, "data"), { recursive: true });
// 数据目录以可执行文件为基准，供 sidecar.rs 的便携模式检测使用。
writeFileSync(join(bundleDir, "portable.flag"), "", "utf8");

const quickReadme = [
	`# Dramaticer v${version} 桌面版（Windows WebView2）`,
	"",
	"## 零命令行开玩",
	"1. 将整个压缩包解压到任意目录（切勿直接在压缩包预览窗口中双击运行）。",
	"2. 双击 `Dramaticer.exe`，程序会在桌面原生窗口中打开，同时在右下角系统托盘驻留。",
	"3. 首次启动若触发 Windows SmartScreen 蓝色提示（开源未购买商业代码签名证书），点击「更多信息」→「仍要运行」即可。",
	"4. 首次打开后按引导在「设置 · 模型与渠道」填写模型 API Key 即可开玩；全部故事数据库与配置均保存在同级 `data/` 目录内（绿色便携，不写注册表）。",
	"5. 局域网手机/平板联机：在「设置 · 局域网联机」一键开启并生成一次性配对码，手机扫码或输入配对码即可登录（默认关闭，仅监听本机回环）。",
	"6. 关闭窗口或右键系统托盘选择「退出 Dramaticer」即可安全退出；即使任务管理器强杀，Windows Job Object 也会自动终止内置 Node 服务，不会锁坏数据库。",
	"",
].join("\r\n");
writeFileSync(join(bundleDir, "使用说明.txt"), quickReadme, "utf8");

console.log(`[4/4] 压缩生成桌面版安装包 ${zipPath}...`);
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
	console.log(`\n方案 C 桌面版打包完成！`);
	console.log(`- 桌面目录：${bundleDir}`);
	console.log(`- 压缩包：  ${zipPath}`);
	console.log(`- SHA-256： ${digest}`);
} else {
	const tgzPath = `${bundleDir}.tar.gz`;
	execFileSync("tar", ["-czf", tgzPath, "-C", releaseRoot, releaseName], {
		stdio: "inherit",
	});
	const { digest } = writeSha256File(tgzPath, `${releaseName}.tar.gz`);
	console.log(`\n方案 C 桌面版打包完成！`);
	console.log(`- 归档：    ${tgzPath}`);
	console.log(`- SHA-256： ${digest}`);
}
