#!/usr/bin/env node
// Android 独立离线 APK 真机/模拟器全闭环冒烟验收脚本：
// 1. 启动无头 Android 15 模拟器（medium_phone）；
// 2. adb install 安装 dramaticer-android-v*-x86_64.apk；
// 3. 拉起 app.dramaticer.android/.MainActivity，等待应用在 Android 15 untrusted_app 沙箱内
//    自行解压 runtime.zip、启动内置 Node 24 + node:sqlite 引擎并输出 DRAMATICER_READY；
// 4. 通过 adb forward 探活 /api/health (200, schemaVersion >= 97)、创建真实故事并复查持久化；
// 5. 优雅停止应用并关闭模拟器（0 残留进程）。
import { execFileSync, spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const apkIdx = process.argv.indexOf("--apk");
const apkPath = resolve(
	apkIdx >= 0 && process.argv[apkIdx + 1]
		? process.argv[apkIdx + 1]
		: "dist-release/dramaticer-android-v0.1.0-x86_64.apk",
);
if (!existsSync(apkPath)) {
	throw new Error(`未找到待验收 APK：${apkPath}`);
}

const sdk = process.env.ANDROID_HOME || "E:\\Android\\Sdk";
const emuExe = resolve(sdk, "emulator", "emulator.exe");
const adbExe = resolve(sdk, "platform-tools", "adb.exe");
const avdIdx = process.argv.indexOf("--avd");
const avdName = avdIdx >= 0 && process.argv[avdIdx + 1] ? process.argv[avdIdx + 1] : "medium_phone";

async function main() {
	const sizeMb = (statSync(apkPath).size / 1024 / 1024).toFixed(2);
	console.log(`[smoke:android] 验证 APK：${apkPath} (${sizeMb} MiB)，AVD=${avdName}`);

	const emu = spawn(
		emuExe,
		[
			"-avd",
			avdName,
			"-no-window",
			"-no-audio",
			"-no-boot-anim",
			"-no-snapshot-save",
			"-gpu",
			"swiftshader_indirect",
		],
		{ stdio: "ignore" },
	);

	try {
		execFileSync(adbExe, ["wait-for-device"], { timeout: 90_000 });
		const bootDeadline = Date.now() + 120_000;
		while (Date.now() < bootDeadline) {
			try {
				const done = execFileSync(adbExe, ["shell", "getprop", "sys.boot_completed"], {
					encoding: "utf8",
				}).trim();
				if (done === "1") break;
			} catch {}
			await delay(2000);
		}
		console.log("[smoke:android] Android 15 模拟器已就绪，开始安装 APK...");
		execFileSync(adbExe, ["install", "-r", "-g", apkPath], { stdio: "inherit" });
		execFileSync(adbExe, ["logcat", "-c"]);

		const launchStartedAt = Date.now();
		execFileSync(
			adbExe,
			["shell", "am", "start", "-n", "app.dramaticer.android/.MainActivity"],
			{ stdio: "inherit" },
		);

		let readyPort = null;
		const readyDeadline = Date.now() + 90_000;
		while (Date.now() < readyDeadline) {
			const logs = execFileSync(
				adbExe,
				["logcat", "-d", "-s", "DramaticerEngine:I", "AndroidRuntime:E"],
				{ encoding: "utf8" },
			);
			const match = /DRAMATICER_READY\s+http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
			if (match) {
				readyPort = Number(match[1]);
				break;
			}
			if (logs.includes("FATAL EXCEPTION") || logs.includes("启动 Dramaticer 本地引擎失败")) {
				throw new Error(`Android 应用启动报错：\n${logs}`);
			}
			await delay(1000);
		}
		if (readyPort === null) {
			const dump = execFileSync(adbExe, ["logcat", "-d", "-s", "DramaticerEngine:*", "DramaticerService:*"], {
				encoding: "utf8",
			});
			throw new Error(`等待 Android 应用内置引擎就绪超时！日志：\n${dump}`);
		}
		const bootMs = Date.now() - launchStartedAt;
		console.log(
			`[smoke:android] 内置 Node 24 引擎已在 Android 15 应用沙箱内就绪：127.0.0.1:${readyPort}（含首次解压耗时 ${bootMs}ms）`,
		);

		const localPort = Number(
			execFileSync(adbExe, ["forward", "tcp:0", `tcp:${readyPort}`], {
				encoding: "utf8",
			}).trim(),
		);
		const baseUrl = `http://127.0.0.1:${localPort}`;

		const healthRes = await fetch(`${baseUrl}/api/health`);
		if (!healthRes.ok) throw new Error(`/api/health 返回 ${healthRes.status}`);
		const health = await healthRes.json();
		if (health.status !== "ok" || typeof health.schemaVersion !== "number" || health.schemaVersion < 97) {
			throw new Error(`/api/health 响应异常：${JSON.stringify(health)}`);
		}
		console.log(`[smoke:android] /api/health OK: schemaVersion=${health.schemaVersion}`);

		const createRes = await fetch(`${baseUrl}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "Android 离线真机故事" }),
		});
		if (!createRes.ok) {
			throw new Error(`POST /api/stories 返回 ${createRes.status}: ${await createRes.text()}`);
		}
		const created = await createRes.json();
		const listRes = await fetch(`${baseUrl}/api/stories`);
		if (!listRes.ok) throw new Error(`GET /api/stories 返回 ${listRes.status}`);
		const listJson = await listRes.json();
		const stories = Array.isArray(listJson) ? listJson : listJson.stories;
		const createdId = created.story?.id ?? created.id;
		const found = Array.isArray(stories)
			? stories.some((s) => s.id === createdId && s.title === "Android 离线真机故事")
			: false;
		if (!found) {
			throw new Error(`新建故事未持久化：${JSON.stringify(listJson)}`);
		}

		const webRes = await fetch(`${baseUrl}/`);
		if (!webRes.ok) throw new Error(`GET / 前端页面返回 ${webRes.status}`);
		const html = await webRes.text();
		if (!html.includes("Dramaticer")) {
			throw new Error("前端首页内容异常");
		}
		console.log("[smoke:android] 故事创建与 SQLite 持久化 + 前端静态页全部验证通过！");

		execFileSync(adbExe, ["forward", "--remove", `tcp:${localPort}`], { stdio: "ignore" });
		execFileSync(adbExe, ["shell", "am", "force-stop", "app.dramaticer.android"], { stdio: "ignore" });
		console.log("[smoke:android] ✅ Android 15 独立离线 APK 全闭环实测验收通过！");
	} finally {
		try {
			execFileSync(adbExe, ["emu", "kill"], { timeout: 10_000, stdio: "ignore" });
		} catch {}
		try {
			emu.kill();
		} catch {}
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
});
