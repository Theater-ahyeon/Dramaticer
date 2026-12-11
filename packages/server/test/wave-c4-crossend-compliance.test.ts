import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "../src/config.js";

describe("Layer 4：跨端合规静态验收（Android 15 FGS / OOM / 明文封锁 / 签名守卫 / Docker PID 1）", () => {
	const androidDir = path.join(repoRoot, "apps", "android");
	const androidSrcDir = path.join(
		androidDir,
		"src",
		"app",
		"dramaticer",
		"android",
	);

	it("EngineService 实现 Android 15 onTimeout(int startId, int fgsType) 并优雅停服释放前台通知", () => {
		const serviceJava = readFileSync(
			path.join(androidSrcDir, "EngineService.java"),
			"utf8",
		);
		expect(serviceJava).toMatch(
			/@Override\s+public\s+void\s+onTimeout\s*\(\s*int\s+startId\s*,\s*int\s+fgsType\s*\)/,
		);
		const onTimeoutBody = serviceJava.slice(
			serviceJava.indexOf("public void onTimeout("),
		);
		expect(onTimeoutBody).toContain("EngineManager.getInstance().stop();");
		expect(onTimeoutBody).toContain("stopForeground(STOP_FOREGROUND_REMOVE);");
		expect(onTimeoutBody).toContain("stopSelf();");
		expect(onTimeoutBody).toContain("BROADCAST_EXIT");
	});

	it("DownloadHelper.saveBase64 使用流式 Base64InputStream 解码而非整包 byte[] 内存分配", () => {
		const helperJava = readFileSync(
			path.join(androidSrcDir, "DownloadHelper.java"),
			"utf8",
		);
		expect(helperJava).toContain("import android.util.Base64InputStream;");
		expect(helperJava).toContain("new Base64InputStream(");
		expect(helperJava).toContain("saveStreamToDownloads(");
		expect(helperJava).not.toContain("Base64.decode(");
		expect(helperJava).not.toContain("ByteArrayInputStream");
	});

	it("AndroidManifest.xml 与 network_security_config.xml 禁用全局明文 HTTP 并仅放行本机回环，同时注册 dramaticer://pair 深链", () => {
		const manifest = readFileSync(
			path.join(androidDir, "AndroidManifest.xml"),
			"utf8",
		);
		expect(manifest).toContain('android:usesCleartextTraffic="false"');
		expect(manifest).not.toContain('android:usesCleartextTraffic="true"');
		expect(manifest).toContain('android:scheme="dramaticer"');
		expect(manifest).toContain('android:host="pair"');

		const netConfig = readFileSync(
			path.join(androidDir, "res", "xml", "network_security_config.xml"),
			"utf8",
		);
		expect(netConfig).toContain(
			'<base-config cleartextTrafficPermitted="false">',
		);
		expect(netConfig).not.toMatch(
			/<base-config[^>]*cleartextTrafficPermitted="true"/,
		);
		expect(netConfig).toContain(
			'<domain-config cleartextTrafficPermitted="true">',
		);
		expect(netConfig).toContain(">127.0.0.1</domain>");
		expect(netConfig).toContain(">localhost</domain>");

		const mainJava = readFileSync(
			path.join(androidSrcDir, "MainActivity.java"),
			"utf8",
		);
		expect(mainJava).toContain('"dramaticer".equalsIgnoreCase(');
		expect(mainJava).toContain('"/login?pair="');
		expect(mainJava).toContain("setRemoteUrl(parsed.origin);");
		expect(mainJava).toContain("requiresDeepLinkPairConfirmation(");
		expect(mainJava).toContain("showDeepLinkPairConfirmDialog(");
		expect(mainJava).toContain("static boolean isSameOrigin(");
		expect(mainJava).not.toContain("url.startsWith(activeOrigin)");
		const intentHandlerBody = mainJava.slice(
			mainJava.indexOf("private boolean handleIncomingIntent("),
			mainJava.indexOf("static boolean requiresDeepLinkPairConfirmation("),
		);
		expect(intentHandlerBody).not.toContain("setRemoteUrl(");
		const loadTargetUrlBody = mainJava.slice(
			mainJava.indexOf("private void loadTargetUrl("),
			mainJava.indexOf("private void showSplashLoading("),
		);
		expect(loadTargetUrlBody).not.toContain("pendingPairDialog");
		const hideSplashBody = mainJava.slice(
			mainJava.indexOf("private void hideSplash("),
			mainJava.indexOf("private void showQuickMenuDialog("),
		);
		expect(hideSplashBody).not.toContain("pendingPairDialog");
		const applyThemeBody = mainJava.slice(
			mainJava.indexOf("private void applySystemBarTheme(String themeMode)"),
			mainJava.indexOf("private void buildLayout()"),
		);
		expect(applyThemeBody).not.toContain("pendingPairDialog");
	});

	it("EngineManager 保持首选端口 18787..18799 与 /api/system/shutdown 优雅退出契约", () => {
		const engineJava = readFileSync(
			path.join(androidSrcDir, "EngineManager.java"),
			"utf8",
		);
		expect(engineJava).toContain("PREFERRED_PORT_START = 18787");
		expect(engineJava).toContain("PREFERRED_PORT_END = 18799");
		expect(engineJava).toContain("/api/system/shutdown");
		expect(engineJava).toContain("X-Dramaticer-Shutdown-Token");
	});

	it("scripts/package-android.mjs 具备调试签名强告警与正式密钥库环境变量校验", () => {
		const pkgScript = readFileSync(
			path.join(repoRoot, "scripts", "package-android.mjs"),
			"utf8",
		);
		expect(pkgScript).toContain("DRAMATICER_ANDROID_KEYSTORE");
		expect(pkgScript).toContain("DRAMATICER_ANDROID_KEY_ALIAS");
		expect(pkgScript).toContain("DRAMATICER_ANDROID_STORE_PASS");
		expect(pkgScript).toContain("DRAMATICER_ANDROID_KEY_PASS");
		expect(pkgScript).toContain("DRAMATICER_ANDROID_REQUIRE_RELEASE_KEYSTORE");
		expect(pkgScript).toContain("console.warn(");
		expect(pkgScript).toContain("throw new Error(");
	});

	it("Dockerfile 与 docker-compose.yml 具备 tini / init PID 1 信号转发与动态 PORT 健康检查", () => {
		const dockerfile = readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");
		expect(dockerfile).toContain("tini");
		expect(dockerfile).toContain("process.env.PORT || '8787'");
		expect(dockerfile).toContain("127.0.0.1:8787/api/health");

		const compose = readFileSync(
			path.join(repoRoot, "docker-compose.yml"),
			"utf8",
		);
		expect(compose).toMatch(/^\s*init:\s*true\b/m);
	});
});
