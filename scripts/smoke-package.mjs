#!/usr/bin/env node
// 跨端安装包真机冒烟验收脚本（覆盖方案 A 绿色便携版与方案 C Tauri v2 桌面版）：
// 1. 解压 .zip 至隔离临时目录（无 .env、无 channels.yaml）；
// 2. 启动 Dramaticer.exe，验证冷启至 /api/health 200（schemaVersion=97）、PWA manifest、/api/stories 200；
// 3. 对主进程执行 taskkill /F /PID <pid>（严禁 /T），验证 Windows Job Object 立刻回收子进程（0 孤儿 node.exe、0 SQLite 锁库）。
import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function parseArgs(argv) {
	const zipIdx = argv.indexOf("--zip");
	const zipPath =
		zipIdx >= 0 && argv[zipIdx + 1] ? resolve(argv[zipIdx + 1]) : null;
	if (!zipPath || !existsSync(zipPath)) {
		throw new Error("用法：node scripts/smoke-package.mjs --zip <安装包.zip> [--mode portable|desktop]");
	}
	const modeIdx = argv.indexOf("--mode");
	const mode = modeIdx >= 0 && argv[modeIdx + 1] ? argv[modeIdx + 1] : "portable";
	return { zipPath, mode };
}

function findRootDir(extractDir) {
	const exeAtRoot = join(extractDir, "Dramaticer.exe");
	if (existsSync(exeAtRoot)) return extractDir;
	for (const entry of readdirSync(extractDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const candidate = join(extractDir, entry.name);
		if (existsSync(join(candidate, "Dramaticer.exe"))) return candidate;
	}
	throw new Error(`解压目录 ${extractDir} 中未找到 Dramaticer.exe`);
}

function listNodePidsForDir(dirPath) {
	const normalized = dirPath.replaceAll("'", "''");
	const pwsh = existsSync("C:\\Program Files\\PowerShell\\7\\pwsh.exe")
		? "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
		: "powershell.exe";
	const out = execFileSync(
		pwsh,
		[
			"-NoLogo",
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`$target = '${normalized}'; Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { ($_.ExecutablePath -like "$target*") -or ($_.CommandLine -like "*$target*") } | Select-Object -ExpandProperty ProcessId`,
		],
		{ encoding: "utf8" },
	);
	return out
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter((s) => /^\d+$/.test(s))
		.map(Number);
}

async function waitForUrl(urlFile, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (existsSync(urlFile)) {
			const content = readFileSync(urlFile, "utf8").trim();
			if (/^http:\/\/127\.0\.0\.1:\d+$/.test(content)) {
				return content;
			}
		}
		await delay(200);
	}
	throw new Error(`等待 ${urlFile} 超时（${timeoutMs}ms）`);
}

async function main() {
	if (process.platform !== "win32") {
		console.log("非 Windows 环境，跳过 Win32 桌面/便携包冒烟测试。");
		return;
	}
	const { zipPath, mode } = parseArgs(process.argv.slice(2));
	const zipSizeMb = (statSync(zipPath).size / 1024 / 1024).toFixed(2);
	console.log(`[smoke:${mode}] 验证压缩包：${zipPath} (${zipSizeMb} MiB)`);

	const workDir = mkdtempSync(join(tmpdir(), `dramaticer-smoke-${mode}-`));
	let launcherPid = null;
	try {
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
				`Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath}', '${workDir}')`,
			],
			{ stdio: "inherit" },
		);

		const appDir = findRootDir(workDir);
		const exePath = join(appDir, "Dramaticer.exe");
		const dataDir = join(appDir, "data");
		const urlFile = join(dataDir, "runtime-url.txt");

		// 确认首次解压绝不包含预置 channels.yaml 或 .env（防止无密钥首启崩溃）
		if (existsSync(join(dataDir, "channels.yaml"))) {
			throw new Error("安装包错误地预置了 data/channels.yaml（首次无 .env 启动将失败）");
		}
		if (existsSync(join(dataDir, ".env")) || existsSync(join(appDir, ".env"))) {
			throw new Error("安装包错误地包含了 .env 文件（违反 I2）");
		}

		const startedAt = Date.now();
		const args = mode === "portable" ? ["--no-browser"] : [];
		const child = spawn(exePath, args, {
			cwd: appDir,
			env: {
				...process.env,
				DRAMATICER_DATA_DIR: dataDir,
				DRAMATICER_HEADLESS_SMOKE: mode === "desktop" ? "1" : "",
			},
			stdio: "ignore",
			detached: false,
		});
		launcherPid = child.pid ?? null;
		if (launcherPid === null) {
			throw new Error("无法启动 Dramaticer.exe");
		}

		const baseUrl = await waitForUrl(urlFile, 30_000);
		const coldMs = Date.now() - startedAt;
		console.log(`[smoke:${mode}] 冷启就绪：${baseUrl}（耗时 ${coldMs}ms，主进程 PID=${launcherPid}）`);

		// 探活 /api/health
		const healthRes = await fetch(`${baseUrl}/api/health`);
		if (!healthRes.ok) {
			throw new Error(`/api/health 返回 ${healthRes.status}`);
		}
		const health = await healthRes.json();
		if (health.status !== "ok" || typeof health.schemaVersion !== "number" || health.schemaVersion < 97) {
			throw new Error(`/api/health 响应异常：${JSON.stringify(health)}`);
		}
		console.log(`[smoke:${mode}] /api/health OK: version=${JSON.stringify(health.version)}, schemaVersion=${health.schemaVersion}`);

		// 验证无 .env 状态下核心 API 与 PWA manifest 均优雅可用
		const storiesRes = await fetch(`${baseUrl}/api/stories`);
		if (!storiesRes.ok) {
			throw new Error(`/api/stories 返回 ${storiesRes.status}`);
		}
		const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
		if (!manifestRes.ok) {
			throw new Error(`/manifest.webmanifest 返回 ${manifestRes.status}`);
		}
		const lanRes = await fetch(`${baseUrl}/api/lan/status`);
		if (!lanRes.ok) {
			throw new Error(`/api/lan/status 返回 ${lanRes.status}`);
		}
		const lanStatus = await lanRes.json();
		if (lanStatus.enabled !== false) {
			throw new Error(`局域网默认状态应为关闭，实际：${JSON.stringify(lanStatus)}`);
		}

		// 验证内置 node.exe 子进程确实运行于隔离目录内
		const beforeKillNodes = listNodePidsForDir(workDir);
		if (beforeKillNodes.length === 0) {
			throw new Error("未检测到隔离目录内运行的 node.exe 后端进程");
		}
		console.log(`[smoke:${mode}] 运行中后端 node.exe PIDs: [${beforeKillNodes.join(", ")}]`);

		// 关键验收：仅强杀外层主进程（不加 /T），验证 Windows Job Object 立刻自动回收子进程
		execFileSync("taskkill.exe", ["/F", "/PID", String(launcherPid)], {
			stdio: "ignore",
		});
		launcherPid = null;
		await delay(1500);

		const afterKillNodes = listNodePidsForDir(workDir);
		if (afterKillNodes.length > 0) {
			// 清理后报错
			for (const pid of afterKillNodes) {
				try {
					execFileSync("taskkill.exe", ["/F", "/PID", String(pid)], { stdio: "ignore" });
				} catch {}
			}
			throw new Error(`强杀主进程后残留孤儿 node.exe：${afterKillNodes.join(", ")}`);
		}
		console.log(`[smoke:${mode}] 强杀主进程（无 /T）后 0 孤儿 node.exe！`);

		// 使用包内 node.exe + better-sqlite3 打开并校验数据文件无锁库与无损坏
		const dbPath = join(dataDir, "dramaticer.db");
		const runtimeNode = join(appDir, "runtime", "node.exe");
		const checkOut = execFileSync(
			runtimeNode,
			[
				"-e",
				`import Database from "better-sqlite3"; const db = new Database(${JSON.stringify(dbPath)}); console.log(JSON.stringify({ quick: db.pragma("quick_check", { simple: true }), userVersion: db.pragma("user_version", { simple: true }) })); db.close();`,
			],
			{ cwd: join(appDir, "runtime"), encoding: "utf8" },
		);
		const dbCheck = JSON.parse(checkOut.trim());
		if (dbCheck.quick !== "ok") {
			throw new Error(`SQLite quick_check 失败：${JSON.stringify(dbCheck)}`);
		}
		console.log(`[smoke:${mode}] SQLite 锁库与完整性校验通过：${JSON.stringify(dbCheck)}`);
		console.log(`[smoke:${mode}] ✅ 全部实测验收通过！`);
	} finally {
		if (launcherPid !== null) {
			try {
				execFileSync("taskkill.exe", ["/F", "/T", "/PID", String(launcherPid)], {
					stdio: "ignore",
				});
			} catch {}
		}
		await delay(300);
		rmSync(workDir, { recursive: true, force: true, maxRetries: 5 });
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
});
