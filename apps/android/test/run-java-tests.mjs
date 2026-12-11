import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const androidDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sdkDir =
	process.env.ANDROID_HOME ??
	process.env.ANDROID_SDK_ROOT ??
	"E:\\Android\\Sdk";
const androidJar = join(sdkDir, "platforms", "android-35", "android.jar");
const buildToolsDir = join(sdkDir, "build-tools", "35.0.0");
const executable = process.platform === "win32" ? ".exe" : "";
const aapt2 = join(buildToolsDir, `aapt2${executable}`);
const javaHome = process.env.JAVA_HOME;
const javac = javaHome ? join(javaHome, "bin", `javac${executable}`) : "javac";
const java = javaHome ? join(javaHome, "bin", `java${executable}`) : "java";

for (const required of [androidJar, aapt2, javac, java]) {
	if (!existsSync(required)) {
		throw new Error(`缺少 Android 编译工具：${required}`);
	}
}

const workDir = join(androidDir, ".tmp-java-test");
rmSync(workDir, { recursive: true, force: true });
try {
	const compiledRes = join(workDir, "compiled-res.zip");
	const testResDir = join(workDir, "res");
	const testCompiledRes = join(workDir, "test-compiled-res.zip");
	const genDir = join(workDir, "gen");
	const classesDir = join(workDir, "classes");
	mkdirSync(join(testResDir, "mipmap-anydpi"), { recursive: true });
	mkdirSync(genDir, { recursive: true });
	mkdirSync(classesDir, { recursive: true });
	writeFileSync(
		join(testResDir, "mipmap-anydpi", "ic_launcher.xml"),
		'<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="48dp" android:height="48dp" android:viewportWidth="1" android:viewportHeight="1"><path android:fillColor="#FFFFFFFF" android:pathData="M0,0h1v1h-1z"/></vector>',
	);
	execFileSync(
		aapt2,
		["compile", "--dir", join(androidDir, "res"), "-o", compiledRes],
		{ stdio: "inherit" },
	);
	execFileSync(aapt2, ["compile", "--dir", testResDir, "-o", testCompiledRes], {
		stdio: "inherit",
	});
	execFileSync(
		aapt2,
		[
			"link",
			"-o",
			join(workDir, "base.apk"),
			"--manifest",
			join(androidDir, "AndroidManifest.xml"),
			"-I",
			androidJar,
			"--java",
			genDir,
			"-0",
			"zip",
			compiledRes,
			testCompiledRes,
		],
		{ stdio: "inherit" },
	);

	const sourceDir = join(androidDir, "src", "app", "dramaticer", "android");
	const javaFiles = [
		join(genDir, "app", "dramaticer", "android", "R.java"),
		...readdirSync(sourceDir)
			.filter((name) => name.endsWith(".java"))
			.map((name) => join(sourceDir, name)),
		join(
			androidDir,
			"test",
			"app",
			"dramaticer",
			"android",
			"MainActivityOriginTest.java",
		),
	];
	execFileSync(
		javac,
		[
			"--release",
			"17",
			"-encoding",
			"UTF-8",
			"-classpath",
			androidJar,
			"-d",
			classesDir,
			...javaFiles,
		],
		{ stdio: "inherit" },
	);
	execFileSync(
		java,
		[
			"-cp",
			[classesDir, androidJar].join(delimiter),
			"app.dramaticer.android.MainActivityOriginTest",
		],
		{ stdio: "inherit" },
	);
} finally {
	rmSync(workDir, { recursive: true, force: true });
}
