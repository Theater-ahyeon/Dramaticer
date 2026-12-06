import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "../src/config.js";

describe("Android 独立离线版工程与安全契约", () => {
	it("AndroidManifest.xml 声明最小权限、extractNativeLibs 与目标 API 35", () => {
		const manifest = readFileSync(
			path.join(repoRoot, "apps", "android", "AndroidManifest.xml"),
			"utf8",
		);
		expect(manifest).toContain('package="app.dramaticer.android"');
		expect(manifest).toContain('android:minSdkVersion="26"');
		expect(manifest).toContain('android:targetSdkVersion="35"');
		expect(manifest).toContain('android:extractNativeLibs="true"');
		expect(manifest).toContain('android:allowBackup="false"');
		expect(manifest).toContain("android.permission.INTERNET");
		expect(manifest).toContain(
			"android.permission.FOREGROUND_SERVICE_DATA_SYNC",
		);
		expect(manifest).not.toContain("READ_EXTERNAL_STORAGE");
		expect(manifest).not.toContain("WRITE_EXTERNAL_STORAGE");
		expect(manifest).not.toContain("MANAGE_EXTERNAL_STORAGE");
	});

	it("EngineManager 强制 Zip Slip 校验、使用 node:sqlite 驱动并仅绑定 127.0.0.1", () => {
		const java = readFileSync(
			path.join(
				repoRoot,
				"apps",
				"android",
				"src",
				"app",
				"dramaticer",
				"android",
				"EngineManager.java",
			),
			"utf8",
		);
		expect(java).toContain("libdramaticer_node.so");
		expect(java).toContain('env.put("DRAMATICER_SQLITE_DRIVER", "node")');
		expect(java).toContain('env.put("LD_LIBRARY_PATH", nativeLibDir)');
		expect(java).toContain('cmd.add("127.0.0.1")');
		expect(java).toContain("getCanonicalPath()");
		expect(java).toContain("startsWith(canonicalRoot)");
		expect(java).toContain("DRAMATICER_READY ");
	});

	it("MainActivity 严格关闭 file URL 跨域权限并在 setContentView 后配置系统栏主题", () => {
		const java = readFileSync(
			path.join(
				repoRoot,
				"apps",
				"android",
				"src",
				"app",
				"dramaticer",
				"android",
				"MainActivity.java",
			),
			"utf8",
		);
		expect(java).toContain("setAllowFileAccess(false)");
		expect(java).toContain("setAllowFileAccessFromFileURLs(false)");
		expect(java).toContain("setAllowUniversalAccessFromFileURLs(false)");
		expect(java).toContain("setAcceptThirdPartyCookies(webView, false)");
		const setContentIdx = java.indexOf("setContentView(rootLayout);");
		const applyThemeIdx = java.indexOf("applySystemBarTheme();");
		expect(setContentIdx).toBeGreaterThan(-1);
		expect(applyThemeIdx).toBeGreaterThan(setContentIdx);
	});

	it("MainActivity 与 DownloadHelper 具备安全直连下载、错误提示、后台切回自愈与状态栏主题联动", () => {
		const androidSrcDir = path.join(
			repoRoot,
			"apps",
			"android",
			"src",
			"app",
			"dramaticer",
			"android",
		);
		const mainJava = readFileSync(
			path.join(androidSrcDir, "MainActivity.java"),
			"utf8",
		);
		const helperJava = readFileSync(
			path.join(androidSrcDir, "DownloadHelper.java"),
			"utf8",
		);
		const engineJava = readFileSync(
			path.join(androidSrcDir, "EngineManager.java"),
			"utf8",
		);

		expect(mainJava).toContain(
			"public void downloadUrl(String url, String suggestedFilename)",
		);
		expect(mainJava).toContain(
			"public void notifyDownloadError(String message)",
		);
		expect(mainJava).toContain("resolveSafeDownloadUrl(");
		expect(mainJava).not.toContain(".catch(function(){})");
		expect(mainJava).toContain("protected void onResume()");
		expect(mainJava).toContain("verifyAliveOrRecover(");
		expect(mainJava).toContain(
			"public void onConfigurationChanged(Configuration newConfig)",
		);
		expect(mainJava).toContain("本地叙事工作台");
		expect(mainJava).not.toContain("活体叙事运行时");

		expect(helperJava).toContain("extractFilenameFromDisposition(");
		expect(helperJava).toContain("defaultFileNameForMime(");
		expect(helperJava).toContain("public static void notifyError(");
		expect(engineJava).toContain("public void verifyAliveOrRecover(");
	});
});
