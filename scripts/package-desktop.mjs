#!/usr/bin/env node
// 生成桌面端发布包（Tauri v2 + 内置 Node Sidecar + Windows Job Object）：
// - 默认（离线/便携模式）：输出 dist-release/dramaticer-desktop-v<version>-<platform>-<arch> 及 .zip/.tar.gz + .sha256；
// - 安装包模式（--installer / --bundle）：调用 Tauri Bundler 生成 NSIS/MSI/DMG/APP/DEB/AppImage 与更新器产物。
import { execFileSync, execSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
	maybeSignExecutable,
	readAppVersion,
	repoRoot,
	stageRuntime,
	writeMigrationLaunchers,
	writeSha256File,
} from "./stage-runtime.mjs";

const argv = process.argv.slice(2);
function argValue(flag) {
	const idx = argv.indexOf(flag);
	return idx >= 0 && argv[idx + 1] ? argv[idx + 1].trim() : null;
}

const skipBuild = argv.includes("--skip-build");
const skipCargo = argv.includes("--skip-cargo");
const buildInstaller = argv.includes("--installer") || argv.includes("--bundle");
const wantUpdater = argv.includes("--updater");
const requestedTargets = argValue("--targets");
const updaterManifestDir = argValue("--updater-manifest");
const manifestTag = argValue("--tag");
const manifestRepo = argValue("--repo") || "dramaticer/dramaticer";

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

function ensureDesktopIcons() {
	if (!existsSync(join(desktopDir, "icons", "icon.ico"))) {
		execFileSync(
			process.execPath,
			[join(repoRoot, "scripts", "generate-desktop-icons.mjs")],
			{ cwd: repoRoot, stdio: "inherit" },
		);
	}
}

function defaultInstallerTargets() {
	if (requestedTargets) return requestedTargets;
	if (process.platform === "win32") return "nsis,msi";
	if (process.platform === "darwin") return "app,dmg";
	return "deb,appimage";
}

function collectBundleArtifacts(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name.endsWith(".app")) {
				out.push(full);
			} else {
				collectBundleArtifacts(full, out);
			}
		} else if (
			/\.(exe|msi|dmg|deb|AppImage|sig|tar\.gz|json)$/i.test(entry.name)
		) {
			out.push(full);
		}
	}
	return out;
}

function runInstallerBundle() {
	const stagedRuntimeDir = join(desktopDir, ".bundle-runtime");
	const overrideConfigPath = join(
		tmpdir(),
		`dramaticer-tauri-bundle-${process.pid}.json`,
	);
	ensureDesktopIcons();
	mkdirSync(releaseRoot, { recursive: true });

	console.log(`[1/3] 装配安装包共享运行时到 ${stagedRuntimeDir}...`);
	stageRuntime({
		targetDir: stagedRuntimeDir,
		skipBuild,
		includeNode: true,
		copyRootTemplates: true,
	});

	const signingKey = process.env.TAURI_SIGNING_PRIVATE_KEY?.trim() ?? "";
	const pubkey = process.env.TAURI_UPDATER_PUBKEY?.trim() ?? "";
	if (wantUpdater && (!signingKey || !pubkey)) {
		throw new Error(
			"启用 --updater 时必须同时设置 TAURI_SIGNING_PRIVATE_KEY 与 TAURI_UPDATER_PUBKEY",
		);
	}
	const updaterEnabled = wantUpdater && Boolean(signingKey && pubkey);
	const updaterEndpoint = `https://github.com/${manifestRepo}/releases/latest/download/latest.json`;
	const overrideConfig = {
		bundle: {
			resources: {
				[stagedRuntimeDir]: "runtime",
			},
			createUpdaterArtifacts: updaterEnabled,
		},
		...(updaterEnabled
			? {
					plugins: {
						updater: {
							endpoints: [updaterEndpoint],
							pubkey,
						},
					},
				}
			: {}),
	};
	writeFileSync(
		overrideConfigPath,
		JSON.stringify(overrideConfig, null, 2),
		"utf8",
	);

	try {
		const targets = defaultInstallerTargets();
		console.log(`[2/3] 调用 Tauri Bundler 构建安装包 (${targets})...`);
		const cargoEnv = { ...process.env, CARGO_TARGET_DIR: cargoTargetDir };
		const tauriArgs = `cargo tauri build --bundles "${targets}" --config "${overrideConfigPath}"`;
		if (process.platform === "win32") {
			const vcvars = findVsVcvars64();
			if (vcvars) {
				execSync(`cmd /d /s /c ""${vcvars}" && ${tauriArgs}"`, {
					cwd: desktopDir,
					env: cargoEnv,
					stdio: "inherit",
				});
			} else {
				execSync(tauriArgs, {
					cwd: desktopDir,
					env: cargoEnv,
					stdio: "inherit",
				});
			}
		} else {
			execSync(tauriArgs, {
				cwd: desktopDir,
				env: cargoEnv,
				stdio: "inherit",
			});
		}

		console.log("[3/3] 收集安装包与更新器产物到 dist-release/...");
		const bundleOutRoot = join(cargoTargetDir, "release", "bundle");
		const artifacts = collectBundleArtifacts(bundleOutRoot);
		for (const artifact of artifacts) {
			const st = statSync(artifact);
			if (st.isDirectory()) continue;
			const name = basename(artifact);
			const dst = join(releaseRoot, name);
			cpSync(artifact, dst);
			if (/\.(exe|msi)$/i.test(name)) {
				if (updaterEnabled || existsSync(`${artifact}.sig`)) {
					console.log(
						`- 跳过后置签名（已生成更新器 .sig，避免破坏校验一致性）：${name}`,
					);
				} else {
					maybeSignExecutable(dst);
				}
			}
			const { digest } = writeSha256File(dst, name);
			console.log(`- 产物：${dst} (sha256: ${digest})`);
		}
		if (artifacts.length === 0) {
			throw new Error(`Tauri Bundler 未输出安装包产物：${bundleOutRoot}`);
		}
	} finally {
		rmSync(stagedRuntimeDir, { recursive: true, force: true });
		rmSync(overrideConfigPath, { force: true });
	}
}

function buildDesktopShell() {
	if (skipCargo) {
		console.log("[2/4] 跳过 Cargo 编译（--skip-cargo），复用已有产物...");
		return;
	}
	console.log(
		`[2/4] 编译 Tauri v2 桌面壳 (apps/desktop -> ${cargoTargetDir})...`,
	);
	ensureDesktopIcons();
	const cargoEnv = { ...process.env, CARGO_TARGET_DIR: cargoTargetDir };
	if (process.platform === "win32") {
		const vcvars = findVsVcvars64();
		if (vcvars) {
			execSync(`cmd /d /s /c ""${vcvars}" && cargo build --release"`, {
				cwd: desktopDir,
				env: cargoEnv,
				stdio: "inherit",
			});
			return;
		}
	}
	execSync("cargo build --release", {
		cwd: desktopDir,
		env: cargoEnv,
		stdio: "inherit",
	});
}

function resolveUpdaterPlatformKey(targetName) {
	const lower = targetName.toLowerCase();
	const isArm = lower.includes("aarch64") || lower.includes("arm64");
	if (lower.endsWith("-setup.exe") || lower.endsWith(".exe")) {
		return isArm ? "windows-aarch64" : "windows-x86_64";
	}
	if (lower.endsWith(".msi")) {
		return isArm ? "windows-aarch64" : "windows-x86_64";
	}
	if (lower.endsWith(".app.tar.gz")) {
		if (lower.includes("universal")) return "darwin-universal";
		return isArm ? "darwin-aarch64" : "darwin-x86_64";
	}
	if (lower.endsWith(".appimage")) {
		return isArm ? "linux-aarch64" : "linux-x86_64";
	}
	return null;
}

function generateUpdaterManifest(dir) {
	if (!existsSync(dir)) {
		throw new Error(`更新器产物目录不存在：${dir}`);
	}
	const tag = manifestTag || `v${version}`;
	const entries = readdirSync(dir);
	const sigFiles = entries.filter((name) => name.endsWith(".sig")).sort();
	if (sigFiles.length === 0) {
		console.log(`[updater] ${dir} 中无 .sig 签名产物，跳过生成 latest.json`);
		return;
	}
	/** @type {Record<string, { signature: string; url: string; priority: number }>} */
	const picked = {};
	for (const sigName of sigFiles) {
		const targetName = sigName.slice(0, -4);
		if (!existsSync(join(dir, targetName))) continue;
		const platformKey = resolveUpdaterPlatformKey(targetName);
		if (!platformKey) continue;
		const priority = targetName.toLowerCase().endsWith("-setup.exe") ? 2 : 1;
		const prev = picked[platformKey];
		if (prev && prev.priority >= priority) continue;
		const signature = readFileSync(join(dir, sigName), "utf8").trim();
		if (!signature) continue;
		picked[platformKey] = {
			signature,
			url: `https://github.com/${manifestRepo}/releases/download/${tag}/${encodeURIComponent(targetName)}`,
			priority,
		};
	}
	const platforms = Object.fromEntries(
		Object.entries(picked).map(([k, v]) => [
			k,
			{ signature: v.signature, url: v.url },
		]),
	);
	if (Object.keys(platforms).length === 0) {
		console.log(`[updater] 未匹配到有效的更新器平台签名，跳过生成 latest.json`);
		return;
	}
	const manifest = {
		version,
		notes: `Dramaticer ${tag}`,
		pub_date: new Date().toISOString(),
		platforms,
	};
	const outPath = join(dir, "latest.json");
	writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
	console.log(
		`[updater] 已生成 ${outPath}（平台：${Object.keys(platforms).join(", ")}）`,
	);
}

if (updaterManifestDir) {
	generateUpdaterManifest(updaterManifestDir);
	process.exit(0);
}

if (buildInstaller) {
	runInstallerBundle();
	process.exit(0);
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
	process.platform === "win32"
		? "dramaticer-desktop.exe"
		: "dramaticer-desktop";
const builtBin = join(cargoTargetDir, "release", binName);
if (!existsSync(builtBin)) {
	throw new Error(`未找到桌面壳编译产物：${builtBin}`);
}
const targetExeName =
	process.platform === "win32" ? "Dramaticer.exe" : "dramaticer";
const targetExePath = join(bundleDir, targetExeName);
cpSync(builtBin, targetExePath);
maybeSignExecutable(targetExePath);

mkdirSync(join(bundleDir, "data"), { recursive: true });
// 数据目录以可执行文件为基准，供 sidecar.rs 的便携模式检测使用。
writeFileSync(join(bundleDir, "portable.flag"), "", "utf8");
writeMigrationLaunchers(bundleDir);

const migrationLauncher =
	process.platform === "win32" ? "migrate-legacy.bat" : "migrate-legacy.sh";
const quickReadme = [
	`# Dramaticer v${version} 桌面版（WebView）`,
	"",
	"## 零命令行开玩",
	"1. 将整个压缩包解压到任意目录（切勿直接在压缩包预览窗口中双击运行）。",
	"2. 双击 `Dramaticer.exe`，程序会在桌面原生窗口中打开，同时在右下角系统托盘驻留。",
	"3. 支持直接将 `.png`/`.json`/`.charx`/`.jsonl`/`.dramaticer.zip` 拖入主窗口导入；如遇连续异常退出，可使用 `--safe-mode` 或由程序自动进入安全模式恢复。",
	"4. 首次打开后按引导在「设置 · 模型与渠道」填写模型 API Key 即可开玩；全部故事数据库与配置均保存在同级 `data/` 目录内（绿色便携，不写注册表）。",
	"5. 局域网手机/平板联机：在「设置 · 局域网联机」一键开启并生成一次性配对码，手机输入配对码或连接地址即可登录（默认关闭，仅监听本机回环）。",
	"6. 关闭窗口或右键系统托盘选择「退出 Dramaticer」即可安全退出；即使任务管理器强杀，Windows Job Object 也会自动终止内置 Node 服务，不会锁坏数据库。",
	"",
	"## 旧版本存档升级",
	"1. 先关闭程序，完整备份同级 `data/` 文件夹。",
	`2. 在包目录打开命令提示符，运行 \`${migrationLauncher} --input data/dramaticer.db --output data/dramaticer-new.db\`；输出必须是尚不存在的新文件。`,
	"3. 迁移成功后，将新库改名为 `dramaticer.db`，旧库保留为备份，再重新启动程序。",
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
