#!/usr/bin/env node
// 构建独立离线运行的 Dramaticer Android APK（内置 Node.js 24 LTS + node:sqlite + FTS5 + 全部 7 个包与前端）：
// 零第三方 Gradle/Maven 依赖，直接调用本机 Android SDK (aapt2/d8/zipalign/apksigner) 与 JDK 17。
// 用法：node scripts/package-android.mjs [--abi arm64-v8a|x86_64|all] [--skip-build]
import { execFileSync } from "node:child_process";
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
import { dirname, join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import {
	computeSha256,
	readAppVersion,
	repoRoot,
	stageRuntime,
	writeSha256File,
} from "./stage-runtime.mjs";

const TERMUX_APT_BASE = "https://packages.termux.dev/apt/termux-main/";
const ABI_TO_TERMUX = {
	"arm64-v8a": "aarch64",
	x86_64: "x86_64",
};

const ELF_SYSTEM_LIBS = new Set(["libc.so", "libm.so", "libdl.so"]);

// 将 Termux 带版本号后缀的 .so 原位重命名为非冲突的 Android 标准 lib*.so，避免与系统 BoringSSL/ICU/zlib 冲突。
const ELF_RENAME_MAP = new Map([
	["libz.so.1", "libd_z.so"],
	["libcrypto.so.3", "libd_crypto.so"],
	["libssl.so.3", "libd_ssl.so"],
	["libicui18n.so.79", "libd_icui18n.so"],
	["libicuuc.so.79", "libd_icuuc.so"],
	["libicudata.so.79", "libd_icudata.so"],
]);

function parseArgs(argv) {
	const skipBuild = argv.includes("--skip-build");
	const abiIdx = argv.indexOf("--abi");
	const abiArg = abiIdx >= 0 && argv[abiIdx + 1] ? argv[abiIdx + 1] : "arm64-v8a";
	let abis;
	if (abiArg === "all") {
		abis = ["arm64-v8a", "x86_64"];
	} else if (abiArg in ABI_TO_TERMUX) {
		abis = [abiArg];
	} else {
		throw new Error(`不支持的 --abi 值：${abiArg}（可选 arm64-v8a / x86_64 / all）`);
	}
	return { skipBuild, abis };
}

function findAndroidSdk() {
	const candidates = [
		process.env.ANDROID_HOME,
		process.env.ANDROID_SDK_ROOT,
		"E:\\Android\\Sdk",
		process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Android", "Sdk") : null,
	].filter(Boolean);
	for (const sdk of candidates) {
		if (existsSync(join(sdk, "build-tools")) && existsSync(join(sdk, "platforms"))) {
			const btVersions = readdirSync(join(sdk, "build-tools")).sort().reverse();
			const platVersions = readdirSync(join(sdk, "platforms")).sort().reverse();
			const btDir = join(sdk, "build-tools", btVersions[0]);
			const androidJar = join(sdk, "platforms", platVersions[0], "android.jar");
			if (existsSync(btDir) && existsSync(androidJar)) {
				const ext = process.platform === "win32" ? ".exe" : "";
				const bat = process.platform === "win32" ? ".bat" : "";
				return {
					sdk,
					buildTools: btDir,
					androidJar,
					aapt2: join(btDir, `aapt2${ext}`),
					d8: join(btDir, `d8${bat}`),
					zipalign: join(btDir, `zipalign${ext}`),
					apksigner: join(btDir, `apksigner${bat}`),
				};
			}
		}
	}
	throw new Error("未检测到 Android SDK（请设置 ANDROID_HOME 并安装 platforms 与 build-tools）");
}

function findJdkTools() {
	const ext = process.platform === "win32" ? ".exe" : "";
	const javaHome = process.env.JAVA_HOME;
	if (javaHome && existsSync(join(javaHome, "bin", `javac${ext}`))) {
		return {
			javac: join(javaHome, "bin", `javac${ext}`),
			keytool: join(javaHome, "bin", `keytool${ext}`),
		};
	}
	return { javac: `javac${ext}`, keytool: `keytool${ext}` };
}

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i += 1) {
		c ^= buf[i];
		for (let k = 0; k < 8; k += 1) {
			c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
		}
	}
	return (c ^ 0xffffffff) >>> 0;
}

function encodePng(width, height, rgba) {
	const chunk = (type, data) => {
		const t = Buffer.from(type, "ascii");
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length, 0);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
		return Buffer.concat([len, t, data, crc]);
	};
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y += 1) {
		const dst = y * (stride + 1);
		raw[dst] = 0;
		rgba.copy(raw, dst + 1, y * stride, (y + 1) * stride);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", ihdr),
		chunk("IDAT", deflateSync(raw, { level: 9 })),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

function generateAndroidIcons(resDir) {
	const densities = [
		["mipmap-mdpi", 48],
		["mipmap-hdpi", 72],
		["mipmap-xhdpi", 96],
		["mipmap-xxhdpi", 144],
		["mipmap-xxxhdpi", 192],
	];
	for (const [folder, size] of densities) {
		const buf = Buffer.alloc(size * size * 4);
		const setPx = (x, y, r, g, b, a) => {
			const idx = (y * size + x) * 4;
			buf[idx] = r;
			buf[idx + 1] = g;
			buf[idx + 2] = b;
			buf[idx + 3] = a;
		};
		const radius = size * 0.22;
		for (let y = 0; y < size; y += 1) {
			for (let x = 0; x < size; x += 1) {
				const nx = (x + 0.5) / size;
				const ny = (y + 0.5) / size;
				const cx = Math.min(Math.max(x + 0.5, radius), size - radius);
				const cy = Math.min(Math.max(y + 0.5, radius), size - radius);
				const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
				if (dist > radius) {
					setPx(x, y, 0, 0, 0, 0);
					continue;
				}
				const edge = radius - dist;
				if (edge < Math.max(1.5, size * 0.032)) {
					setPx(x, y, 176, 58, 46, 255); // 朱砂细边框 #B03A2E
					continue;
				}
				const inLeftBar = nx >= 0.28 && nx <= 0.40 && ny >= 0.23 && ny <= 0.77;
				const inTopBar = nx >= 0.28 && nx <= 0.52 && ny >= 0.23 && ny <= 0.34;
				const inBotBar = nx >= 0.28 && nx <= 0.52 && ny >= 0.66 && ny <= 0.77;
				const arcDx = nx - 0.50;
				const arcDy = ny - 0.50;
				const arcR = Math.hypot(arcDx, arcDy);
				const inArc = arcDx >= 0 && arcR >= 0.16 && arcR <= 0.27;
				const sealDot = Math.hypot(nx - 0.74, ny - 0.26);
				if (inLeftBar || inTopBar || inBotBar || inArc) {
					setPx(x, y, 245, 240, 230, 255); // 宣纸金白 D
				} else if (sealDot <= 0.055) {
					setPx(x, y, 217, 99, 78, 255); // 朱砂印点
				} else {
					setPx(x, y, 21, 20, 18, 255); // 松烟墨底 #151412
				}
			}
		}
		const outDir = join(resDir, folder);
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, "ic_launcher.png"), encodePng(size, size, buf));
	}
}

function extractDataTarFromDeb(debBuf) {
	let off = 8; // skip "!<arch>\n"
	while (off + 60 <= debBuf.length) {
		const hdr = debBuf.subarray(off, off + 60).toString("ascii");
		const fname = hdr.slice(0, 16).trim().replace(/\/$/, "");
		const fsize = Number.parseInt(hdr.slice(48, 58).trim(), 10);
		off += 60;
		if (fname.startsWith("data.tar")) {
			return { name: fname, data: debBuf.subarray(off, off + fsize) };
		}
		off += fsize + (fsize % 2);
	}
	throw new Error("无效的 .deb 包：缺少 data.tar.*");
}

function patchElf64(srcPath, dstPath) {
	const buf = Buffer.from(readFileSync(srcPath));
	if (buf.readUInt32BE(0) !== 0x7f454c46 || buf[4] !== 2) {
		throw new Error(`不是合法 ELF64 二进制：${srcPath}`);
	}
	const shoff = Number(buf.readBigUInt64LE(40));
	const shentsize = buf.readUInt16LE(58);
	const shnum = buf.readUInt16LE(60);
	let dynSec = null;
	for (let i = 0; i < shnum; i += 1) {
		const off = shoff + i * shentsize;
		if (buf.readUInt32LE(off + 4) === 6) {
			dynSec = {
				offset: Number(buf.readBigUInt64LE(off + 24)),
				size: Number(buf.readBigUInt64LE(off + 32)),
				link: buf.readUInt32LE(off + 40),
			};
			break;
		}
	}
	if (!dynSec) throw new Error(`ELF64 缺少 SHT_DYNAMIC：${srcPath}`);
	const strOff = shoff + dynSec.link * shentsize;
	const strBase = Number(buf.readBigUInt64LE(strOff + 24));

	const readCstr = (idx) => {
		const start = strBase + idx;
		let end = start;
		while (buf[end] !== 0) end += 1;
		return buf.subarray(start, end).toString("utf8");
	};
	const replaceCstr = (idx, nextStr) => {
		const start = strBase + idx;
		let end = start;
		while (buf[end] !== 0) end += 1;
		const origLen = end - start;
		const nextBytes = Buffer.from(nextStr, "utf8");
		if (nextBytes.length > origLen) {
			throw new Error(`ELF 原位修补失败：${nextStr} 长度超过原字符串 (${origLen})`);
		}
		buf.fill(0, start, end);
		nextBytes.copy(buf, start);
	};

	const finalNeeded = [];
	for (let p = dynSec.offset; p < dynSec.offset + dynSec.size; p += 16) {
		const tag = Number(buf.readBigInt64LE(p));
		const val = Number(buf.readBigInt64LE(p + 8));
		if (tag === 0) break;
		if (tag === 1 || tag === 14) {
			const cur = readCstr(val);
			// 自动匹配任何带版本号后缀的 ICU/OpenSSL/zlib/sqlite 名称（防未来小版本升级偏移）
			let mapped = ELF_RENAME_MAP.get(cur);
			if (!mapped) {
				if (/^libicui18n\.so\.\d+/.test(cur)) mapped = "libd_icui18n.so";
				else if (/^libicuuc\.so\.\d+/.test(cur)) mapped = "libd_icuuc.so";
				else if (/^libicudata\.so\.\d+/.test(cur)) mapped = "libd_icudata.so";
				else if (/^libcrypto\.so\.\d+/.test(cur)) mapped = "libd_crypto.so";
				else if (/^libssl\.so\.\d+/.test(cur)) mapped = "libd_ssl.so";
				else if (/^libz\.so\.\d+/.test(cur)) mapped = "libd_z.so";
			}
			if (mapped) {
				replaceCstr(val, mapped);
				if (tag === 1) finalNeeded.push(mapped);
			} else if (tag === 1) {
				finalNeeded.push(cur);
			}
		} else if (tag === 29 || tag === 15) {
			replaceCstr(val, "$ORIGIN");
		}
	}
	writeFileSync(dstPath, buf);
	return finalNeeded;
}

async function prepareAndroidNodeRuntime(abi) {
	const termuxArch = ABI_TO_TERMUX[abi];
	const cacheRoot = join(tmpdir(), "dramaticer-android-node-cache", abi);
	const libsDir = join(cacheRoot, "libs");
	const certPath = join(cacheRoot, "cacert.pem");
	const readyStamp = join(cacheRoot, ".ready-v24-1");
	if (existsSync(readyStamp) && existsSync(join(libsDir, "libdramaticer_node.so")) && existsSync(certPath)) {
		console.log(`  [cache] 复用已缓存的 Android ${abi} Node 24 运行时 (${libsDir})`);
		return { libsDir, certPath };
	}

	console.log(`  [fetch] 正在拉取 Termux Android ${termuxArch} Node.js 24 LTS 及最小依赖库...`);
	rmSync(cacheRoot, { recursive: true, force: true });
	mkdirSync(libsDir, { recursive: true });
	const rawDir = join(cacheRoot, "raw");
	mkdirSync(rawDir, { recursive: true });

	const idxRes = await fetch(`${TERMUX_APT_BASE}dists/stable/main/binary-${termuxArch}/Packages`);
	if (!idxRes.ok) throw new Error(`拉取 Termux 索引失败：HTTP ${idxRes.status}`);
	const idxText = await idxRes.text();
	const pkgMap = new Map();
	for (const block of idxText.split("\n\n")) {
		const m = /^Package: (.+)$/m.exec(block);
		if (!m) continue;
		const filename = /^Filename: (.+)$/m.exec(block)?.[1];
		const version = /^Version: (.+)$/m.exec(block)?.[1];
		if (filename) pkgMap.set(m[1], { filename, version });
	}

	const packages = [
		"nodejs-lts",
		"libc++",
		"openssl",
		"c-ares",
		"libicu",
		"libsqlite",
		"zlib",
		"ca-certificates",
	];
	const tarFiles = new Map();
	for (const pkg of packages) {
		const meta = pkgMap.get(pkg);
		if (!meta) throw new Error(`Termux 索引中缺少包：${pkg}`);
		console.log(`    - 下载 ${pkg} (${meta.version})...`);
		const res = await fetch(`${TERMUX_APT_BASE}${meta.filename}`);
		if (!res.ok) throw new Error(`下载 ${pkg} 失败：HTTP ${res.status}`);
		const debBuf = Buffer.from(await res.arrayBuffer());
		const tarObj = extractDataTarFromDeb(debBuf);
		const tarPath = join(rawDir, `${pkg}-${tarObj.name}`);
		writeFileSync(tarPath, tarObj.data);
		tarFiles.set(pkg, tarPath);
	}

	// 定位实际文件条目并仅提取真实文件（避开 Windows tar 符号链接错误）
	const extractOne = (pkg, matcher, dstName, isElf) => {
		const tarPath = tarFiles.get(pkg);
		const list = execFileSync("tar", ["-tf", tarPath], { encoding: "utf8" })
			.split(/\r?\n/)
			.map((s) => s.trim())
			.filter(Boolean);
		const matched = list.find(matcher);
		if (!matched) {
			throw new Error(`在 ${pkg} 中未找到目标文件（目标输出 ${dstName}）`);
		}
		const tmpExt = join(rawDir, `ext-${dstName}`);
		mkdirSync(tmpExt, { recursive: true });
		execFileSync("tar", ["-xf", tarPath, "-C", tmpExt, matched]);
		const extractedPath = join(tmpExt, matched.replace(/^\.\//, ""));
		if (isElf) {
			const needed = patchElf64(extractedPath, join(libsDir, dstName));
			return needed;
		}
		cpSync(extractedPath, join(cacheRoot, dstName));
		return [];
	};

	const neededMap = new Map();
	neededMap.set(
		"libdramaticer_node.so",
		extractOne("nodejs-lts", (l) => /\/bin\/node$/.test(l), "libdramaticer_node.so", true),
	);
	neededMap.set(
		"libc++_shared.so",
		extractOne("libc++", (l) => /\/lib\/libc\+\+_shared\.so$/.test(l), "libc++_shared.so", true),
	);
	neededMap.set(
		"libd_crypto.so",
		extractOne("openssl", (l) => /\/lib\/libcrypto\.so\.3$/.test(l), "libd_crypto.so", true),
	);
	neededMap.set(
		"libd_ssl.so",
		extractOne("openssl", (l) => /\/lib\/libssl\.so\.3$/.test(l), "libd_ssl.so", true),
	);
	neededMap.set(
		"libcares.so",
		extractOne("c-ares", (l) => /\/lib\/libcares\.so$/.test(l), "libcares.so", true),
	);
	neededMap.set(
		"libd_icui18n.so",
		extractOne("libicu", (l) => /\/lib\/libicui18n\.so\.\d+\.\d+$/.test(l), "libd_icui18n.so", true),
	);
	neededMap.set(
		"libd_icuuc.so",
		extractOne("libicu", (l) => /\/lib\/libicuuc\.so\.\d+\.\d+$/.test(l), "libd_icuuc.so", true),
	);
	neededMap.set(
		"libd_icudata.so",
		extractOne("libicu", (l) => /\/lib\/libicudata\.so\.\d+\.\d+$/.test(l), "libd_icudata.so", true),
	);
	neededMap.set(
		"libsqlite3.so",
		extractOne("libsqlite", (l) => /\/lib\/libsqlite3\.so\.\d+\.\d+\.\d+$/.test(l), "libsqlite3.so", true),
	);
	neededMap.set(
		"libd_z.so",
		extractOne("zlib", (l) => /\/lib\/libz\.so\.\d+\.\d+$/.test(l), "libd_z.so", true),
	);
	extractOne("ca-certificates", (l) => /cert\.pem$/.test(l), "cacert.pem", false);

	// 严格闭合性校验：每个二进制的 DT_NEEDED 必须都在系统库或 libsDir 中，且全部以 .so 结尾
	const present = new Set(readdirSync(libsDir));
	for (const [bin, needed] of neededMap.entries()) {
		for (const dep of needed) {
			if (ELF_SYSTEM_LIBS.has(dep)) continue;
			if (!present.has(dep)) {
				throw new Error(`ELF 依赖未闭合：${bin} 需要 ${dep}，但未包含在 ${libsDir}`);
			}
			if (!dep.startsWith("lib") || !dep.endsWith(".so")) {
				throw new Error(`非法的 Android jniLibs 命名：${dep}`);
			}
		}
	}

	rmSync(rawDir, { recursive: true, force: true });
	writeFileSync(readyStamp, `${new Date().toISOString()}\n`, "utf8");
	console.log(`  [ok] 已准备并验通 Android ${abi} 的 10 个 ELF64 二进制与 CA 证书`);
	return { libsDir, certPath };
}

function runPwsh(command) {
	const pwsh = existsSync("C:\\Program Files\\PowerShell\\7\\pwsh.exe")
		? "C:\\Program Files\\PowerShell\\7\\pwsh.exe"
		: "powershell.exe";
	execFileSync(pwsh, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
		stdio: "inherit",
	});
}

function zipDirectory(srcDir, dstZip) {
	rmSync(dstZip, { force: true });
	if (process.platform === "win32") {
		runPwsh(
			`Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${srcDir}', '${dstZip}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
		);
	} else {
		execFileSync("zip", ["-rq", dstZip, "."], { cwd: srcDir, stdio: "inherit" });
	}
}

function addFilesToApk(apkPath, entries) {
	if (process.platform === "win32") {
		const lines = [
			"Add-Type -AssemblyName System.IO.Compression.FileSystem",
			`$zip = [System.IO.Compression.ZipFile]::Open('${apkPath}', [System.IO.Compression.ZipArchiveMode]::Update)`,
			"try {",
		];
		for (const { diskPath, entryName } of entries) {
			lines.push(
				`  $existing = $zip.GetEntry('${entryName}'); if ($existing) { $existing.Delete() }`,
				`  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, '${diskPath}', '${entryName}', [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null`,
			);
		}
		lines.push("} finally { $zip.Dispose() }");
		runPwsh(lines.join("\n"));
	} else {
		const stage = join(dirname(apkPath), "apk-overlay");
		rmSync(stage, { recursive: true, force: true });
		for (const { diskPath, entryName } of entries) {
			const dst = join(stage, entryName);
			mkdirSync(dirname(dst), { recursive: true });
			cpSync(diskPath, dst);
		}
		execFileSync("zip", ["-rq", apkPath, "."], { cwd: stage, stdio: "inherit" });
	}
}

function ensureSigningKeystore(jdk) {
	const customKs = process.env.DRAMATICER_ANDROID_KEYSTORE?.trim();
	const requireRelease =
		process.env.DRAMATICER_ANDROID_REQUIRE_RELEASE_KEYSTORE === "1" ||
		process.env.DRAMATICER_ANDROID_REQUIRE_RELEASE_KEYSTORE === "true";
	if (customKs) {
		if (!existsSync(customKs)) {
			throw new Error(
				`DRAMATICER_ANDROID_KEYSTORE 指向的签名密钥库不存在：${customKs}`,
			);
		}
		const alias =
			process.env.DRAMATICER_ANDROID_KEY_ALIAS?.trim() || "dramaticer";
		const storePass =
			process.env.DRAMATICER_ANDROID_STORE_PASS?.trim() || "dramaticer";
		const keyPass =
			process.env.DRAMATICER_ANDROID_KEY_PASS?.trim() || storePass;
		console.log(`[签名] 使用指定签名密钥库：${customKs} (alias=${alias})`);
		return {
			keystore: customKs,
			alias,
			storePass,
			keyPass,
		};
	}
	if (requireRelease) {
		throw new Error(
			"已启用 DRAMATICER_ANDROID_REQUIRE_RELEASE_KEYSTORE，但未设置 DRAMATICER_ANDROID_KEYSTORE",
		);
	}
	const debugKs = join(tmpdir(), "dramaticer-android-debug.keystore");
	console.warn(
		[
			`[警告] 未设置 DRAMATICER_ANDROID_KEYSTORE，正在回退到临时调试密钥库：${debugKs}`,
			"       若临时密钥丢失或在其他机器重新构建，Android 覆盖安装会因签名不一致失败并导致应用私有数据（dramaticer.db）丢失风险！",
			"       正式构建请固定设置 DRAMATICER_ANDROID_KEYSTORE / DRAMATICER_ANDROID_KEY_ALIAS / DRAMATICER_ANDROID_STORE_PASS / DRAMATICER_ANDROID_KEY_PASS。",
		].join("\n"),
	);
	if (!existsSync(debugKs)) {
		console.log(`[签名] 生成本地可复现调试签名密钥库：${debugKs}`);
		execFileSync(
			jdk.keytool,
			[
				"-genkeypair",
				"-v",
				"-keystore",
				debugKs,
				"-storepass",
				"dramaticer",
				"-alias",
				"dramaticer",
				"-keypass",
				"dramaticer",
				"-keyalg",
				"RSA",
				"-keysize",
				"2048",
				"-validity",
				"10000",
				"-dname",
				"CN=Dramaticer, O=Dramaticer Open Source, L=Local, C=CN",
			],
			{ stdio: "inherit" },
		);
	}
	return {
		keystore: debugKs,
		alias: "dramaticer",
		storePass: "dramaticer",
		keyPass: "dramaticer",
	};
}

function runBatchOrExe(binPath, args, cwd) {
	if (process.platform === "win32" && binPath.toLowerCase().endsWith(".bat")) {
		execFileSync("cmd.exe", ["/d", "/s", "/c", binPath, ...args], {
			cwd,
			stdio: "inherit",
		});
	} else {
		execFileSync(binPath, args, { cwd, stdio: "inherit" });
	}
}

async function main() {
	const { skipBuild, abis } = parseArgs(process.argv.slice(2));
	const version = readAppVersion();
	const sdk = findAndroidSdk();
	const jdk = findJdkTools();
	const androidDir = join(repoRoot, "apps", "android");
	const releaseRoot = join(repoRoot, "dist-release");
	mkdirSync(releaseRoot, { recursive: true });

	const workRoot = join(tmpdir(), `dramaticer-android-build-${Date.now()}`);
	mkdirSync(workRoot, { recursive: true });

	try {
		console.log("[1/5] 生成 Android 自适应图标并装配纯 JS 运行时...");
		const workResDir = join(workRoot, "res");
		cpSync(join(androidDir, "res"), workResDir, { recursive: true });
		generateAndroidIcons(workResDir);

		const stagedRuntimeDir = join(workRoot, "runtime");
		stageRuntime({
			targetDir: stagedRuntimeDir,
			skipBuild,
			includeNode: false,
			copyRootTemplates: true,
			targetPlatform: "android",
		});

		const assetsDir = join(workRoot, "assets");
		mkdirSync(assetsDir, { recursive: true });
		const runtimeZipPath = join(assetsDir, "runtime.zip");
		zipDirectory(stagedRuntimeDir, runtimeZipPath);
		const runtimeHash = computeSha256(runtimeZipPath).slice(0, 16);
		writeFileSync(
			join(assetsDir, "runtime-version.txt"),
			`${version}-${runtimeHash}\n`,
			"utf8",
		);
		console.log(
			`  runtime.zip 打包完成：${(statSync(runtimeZipPath).size / 1024 / 1024).toFixed(2)} MiB (${version}-${runtimeHash})`,
		);

		console.log("[2/5] 编译 Android 资源与 Java 源码 (aapt2 + javac + d8)...");
		const compiledResZip = join(workRoot, "compiled-res.zip");
		execFileSync(sdk.aapt2, ["compile", "--dir", workResDir, "-o", compiledResZip], {
			stdio: "inherit",
		});

		const genDir = join(workRoot, "gen");
		const classesDir = join(workRoot, "classes");
		const dexDir = join(workRoot, "dex");
		mkdirSync(genDir, { recursive: true });
		mkdirSync(classesDir, { recursive: true });
		mkdirSync(dexDir, { recursive: true });

		// 先用首 ABI 的 cacert.pem 放进 assetsDir，然后统一链接基础 APK
		const firstRuntime = await prepareAndroidNodeRuntime(abis[0]);
		cpSync(firstRuntime.certPath, join(assetsDir, "cacert.pem"));

		const baseApk = join(workRoot, "base.apk");
		execFileSync(
			sdk.aapt2,
			[
				"link",
				"-o",
				baseApk,
				"--manifest",
				join(androidDir, "AndroidManifest.xml"),
				"-I",
				sdk.androidJar,
				"-A",
				assetsDir,
				"--java",
				genDir,
				"-0",
				"zip",
				compiledResZip,
			],
			{ stdio: "inherit" },
		);

		const javaSrcDir = join(androidDir, "src", "app", "dramaticer", "android");
		const javaFiles = [
			join(genDir, "app", "dramaticer", "android", "R.java"),
			...readdirSync(javaSrcDir)
				.filter((f) => f.endsWith(".java"))
				.map((f) => join(javaSrcDir, f)),
		];
		execFileSync(
			jdk.javac,
			[
				"--release",
				"11",
				"-encoding",
				"UTF-8",
				"-classpath",
				sdk.androidJar,
				"-d",
				classesDir,
				...javaFiles,
			],
			{ stdio: "inherit" },
		);

		const classFiles = [];
		const collectClasses = (dir) => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) collectClasses(full);
				else if (entry.name.endsWith(".class")) classFiles.push(full);
			}
		};
		collectClasses(classesDir);

		runBatchOrExe(
			sdk.d8,
			["--release", "--min-api", "26", "--lib", sdk.androidJar, "--output", dexDir, ...classFiles],
			workRoot,
		);
		const classesDex = join(dexDir, "classes.dex");
		if (!existsSync(classesDex)) {
			throw new Error("d8 未生成 classes.dex");
		}

		const signing = ensureSigningKeystore(jdk);

		for (const abi of abis) {
			console.log(`\n[3/5] 组装独立离线 APK (${abi})...`);
			const { libsDir } =
				abi === abis[0] ? firstRuntime : await prepareAndroidNodeRuntime(abi);
			const unalignedApk = join(workRoot, `unaligned-${abi}.apk`);
			const alignedApk = join(workRoot, `aligned-${abi}.apk`);
			const outName = `dramaticer-android-v${version}-${abi}.apk`;
			const finalApk = join(releaseRoot, outName);

			cpSync(baseApk, unalignedApk);
			const entries = [{ diskPath: classesDex, entryName: "classes.dex" }];
			for (const libName of readdirSync(libsDir)) {
				entries.push({
					diskPath: join(libsDir, libName),
					entryName: `lib/${abi}/${libName}`,
				});
			}
			addFilesToApk(unalignedApk, entries);

			console.log(`[4/5] 对齐并签名 ${outName} (zipalign + apksigner)...`);
			execFileSync(sdk.zipalign, ["-f", "-p", "4", unalignedApk, alignedApk], {
				stdio: "inherit",
			});
			rmSync(finalApk, { force: true });
			rmSync(`${finalApk}.idsig`, { force: true });
			rmSync(`${finalApk}.sha256`, { force: true });

			runBatchOrExe(
				sdk.apksigner,
				[
					"sign",
					"--ks",
					signing.keystore,
					"--ks-key-alias",
					signing.alias,
					"--ks-pass",
					`pass:${signing.storePass}`,
					"--key-pass",
					`pass:${signing.keyPass}`,
					"--out",
					finalApk,
					alignedApk,
				],
				workRoot,
			);

			console.log(`[5/5] 严格验签 ${outName}...`);
			runBatchOrExe(sdk.apksigner, ["verify", "--print-certs", finalApk], workRoot);
			rmSync(`${finalApk}.idsig`, { force: true });

			const { digest } = writeSha256File(finalApk, outName);
			const sizeMb = (statSync(finalApk).size / 1024 / 1024).toFixed(2);
			console.log(`\n✅ Android 独立离线 APK (${abi}) 构建成功！`);
			console.log(`- 安装包：  ${finalApk} (${sizeMb} MiB)`);
			console.log(`- SHA-256： ${digest}`);
		}
	} finally {
		rmSync(workRoot, { recursive: true, force: true });
	}
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
