#!/usr/bin/env node
/**
 * One-command runner for Dramaticer's Background Replay & Concurrent Story State TLA+ check.
 *
 * Checks coverage drift on the 19 covered source files, ensures pinned tla2tools.jar v1.7.4
 * (SHA-256 verified, stored in user cache outside the repo), and runs TLC with deterministic flags.
 *
 * Usage:
 *   node .agents/skills/verify-replay-protocol/scripts/run-check.mjs
 *   node .agents/skills/verify-replay-protocol/scripts/run-check.mjs --only StagedWritesIsolatedOnFailure,CasRejectsCommittedHeadChange
 *   node .agents/skills/verify-replay-protocol/scripts/run-check.mjs --check-drift-only
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SKILL_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(SKILL_DIR, "..", "..", "..");
const MODEL_DIR = path.join(SKILL_DIR, "model");
const SPEC_PATH = path.join(MODEL_DIR, "ReplayProtocol.tla");
const CFG_PATH = path.join(MODEL_DIR, "ReplayProtocol.cfg");

export const SYNC_COMMIT = "de296ee20c6d0396ba3b9a930c6352de63338216";

/** Covered source files and their verified SHA-256 hashes at last model sync. */
export const COVERED_FILES = {
	"packages/core/src/background/replay.ts":
		"fdf51c14f39c9d9eb11f669f0a4db4a658b77381f05f5f3d50cef197cf411708",
	"packages/core/src/background/replay-staging.ts":
		"6c4d08921b7a01bcb067db77250c336b19d7edd4ea249f3a361282b246166a5f",
	"packages/core/src/store/ports/ledger-diffs-port.ts":
		"a5eb70e7558965803c7569a3547ba6dcb579429881db15397eb4bf131205a551",
	"packages/core/src/store/ports/player-edits-port.ts":
		"3e67a7e6c9681bbd91acdcd72a7d7b7c695995924b4d2a645d7de329e51b5007",
	"packages/core/src/store/repos/replay.ts":
		"55796af6a4be2b54f884523e66a8a390f995702376a21a8580df916325d3c703",
	"packages/core/src/store/repos/story-purge.ts":
		"363e7789991a7b6e205ba2e42415124fca64cb1ec46c2d013754014cb0fc6ab5",
	"packages/core/src/edits/index.ts":
		"ae6f75da47e281e76fe779f9d721d491137aa74a63e70f2105e35e50949e9ecf",
	"packages/core/src/background/drain.ts":
		"4a0ba85dcd8f0a4546feb0b28c45cc4d3a08c742b0644e8720e876db366550a7",
	"packages/core/src/store/encrypted-sync.ts":
		"7757448049bab1c140e170ea1741267de22a52d84f27922fd9a46cd9d8f26fc0",
	"packages/server/src/memory-state-write.ts":
		"a80a6545900be54c2122fa5bface3b06d9fa45183f4812c0b057e42bc17fb685",
	"packages/server/src/routes-next.ts":
		"ea379b01846f6e216872e1bea55fdf0165334e571e7b45ebd0cd1eb06cb4080a",
	"packages/server/src/routes-nodes.ts":
		"9bb2b77014eef08b8320fbcc56a451484080b78612eaeae0bd05e3314c1f42e0",
	"packages/server/src/routes-rp-actions.ts":
		"f9315f478ea72f293e60027f1774e2c837dac3e04e4c07bde7688d47e60483d7",
	"packages/server/src/routes-stories.ts":
		"0dd690d654c82ee54c818315d02c08afa51685ea6bbb1b69b367ff7e684fd5fd",
	"packages/server/src/routes-wiki-diff.ts":
		"5822d0cb6f09788cc9ee5c5cc95951b1d58093b7cc381a07be6b2ae3ba2a0843",
	"packages/server/src/routes-sync.ts":
		"10913bab86c68bab15eb4803a0ae0d29f75ffb454882abc10d540d4a7a8a572e",
	"packages/server/src/turns.ts":
		"fa9c94725966994a3fb890e6660897be563efc0168d4cc2ca69741fdc1a32180",
	"packages/server/src/server.ts":
		"4e2230cd7c1d7e46f2a64091b283d0c7386a5abf10c0c434ceb64af0acf84dc4",
	"packages/server/src/background.ts":
		"8dc533c1ad7fde66e44071c99dac51f2304086fca82ab209819ae4140e1f1721",
};

const TLC_VERSION = "1.7.4";
const TLC_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLC_VERSION}/tla2tools.jar`;
const TLC_SHA256 =
	"936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

function sha256File(filePath) {
	const data = fs.readFileSync(filePath);
	return createHash("sha256").update(data).digest("hex");
}

function checkCoverageDrift() {
	const drifted = [];
	const missing = [];
	for (const [relPath, expectedHash] of Object.entries(COVERED_FILES)) {
		const absPath = path.join(REPO_ROOT, relPath);
		if (!fs.existsSync(absPath)) {
			missing.push(relPath);
			continue;
		}
		const actualHash = sha256File(absPath);
		if (actualHash !== expectedHash) {
			drifted.push({ relPath, expectedHash, actualHash });
		}
	}
	return { drifted, missing };
}

function defaultCacheJarPath() {
	const base =
		process.platform === "win32"
			? (process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"))
			: (process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"));
	return path.join(base, "tlaplus", `tla2tools-${TLC_VERSION}.jar`);
}

async function ensureTla2ToolsJar() {
	if (process.env.TLA2TOOLS && fs.existsSync(process.env.TLA2TOOLS)) {
		return process.env.TLA2TOOLS;
	}
	const jarPath = defaultCacheJarPath();
	if (fs.existsSync(jarPath)) {
		const actual = sha256File(jarPath);
		if (actual === TLC_SHA256) return jarPath;
		throw new Error(
			`Cached ${jarPath} SHA-256 mismatch (got ${actual}, expected ${TLC_SHA256}). Delete it or set TLA2TOOLS.`,
		);
	}
	fs.mkdirSync(path.dirname(jarPath), { recursive: true });
	const response = await fetch(TLC_URL);
	if (!response.ok) {
		throw new Error(
			`Failed to download tla2tools.jar v${TLC_VERSION}: HTTP ${response.status}`,
		);
	}
	const buf = Buffer.from(await response.arrayBuffer());
	const actual = createHash("sha256").update(buf).digest("hex");
	if (actual !== TLC_SHA256) {
		throw new Error(
			`Downloaded tla2tools.jar SHA-256 mismatch (got ${actual}, expected ${TLC_SHA256}).`,
		);
	}
	fs.writeFileSync(jarPath, buf);
	return jarPath;
}

function parseArgs(argv) {
	let only = null;
	let checkDriftOnly = false;
	let strictDrift = false;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--only") {
			const val = argv[i + 1];
			if (!val) throw new Error("--only requires a comma-separated list");
			only = val
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);
			i += 1;
		} else if (arg === "--check-drift-only") {
			checkDriftOnly = true;
		} else if (arg === "--strict-drift") {
			strictDrift = true;
		} else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: node run-check.mjs [--only Inv1,Inv2] [--check-drift-only] [--strict-drift]",
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown option: ${arg}`);
		}
	}
	return { only, checkDriftOnly, strictDrift };
}

function runTlc(jarPath, invariants) {
	const javaBin = process.env.JAVA || "java";
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dramaticer-tlc-"));
	try {
		const specName = "ReplayProtocol.tla";
		const cfgName = "ReplayProtocol.cfg";
		fs.copyFileSync(SPEC_PATH, path.join(tmpDir, specName));
		if (invariants !== null) {
			const lines = [
				"SPECIFICATION Spec",
				"INVARIANT TypeOK",
				...invariants
					.filter((name) => name !== "TypeOK")
					.map((name) => `INVARIANT ${name}`),
			];
			fs.writeFileSync(
				path.join(tmpDir, cfgName),
				`${lines.join("\n")}\n`,
				"utf8",
			);
		} else {
			fs.copyFileSync(CFG_PATH, path.join(tmpDir, cfgName));
		}
		const args = [
			"-XX:+UseParallelGC",
			"-cp",
			jarPath,
			"tlc2.TLC",
			"-workers",
			"1",
			"-fp",
			"0",
			"-lncheck",
			"final",
			"-metadir",
			"states",
			"-config",
			cfgName,
			specName,
		];
		try {
			const stdout = execFileSync(javaBin, args, {
				cwd: tmpDir,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			});
			return { exitCode: 0, output: stdout };
		} catch (error) {
			const stdout = typeof error.stdout === "string" ? error.stdout : "";
			const stderr = typeof error.stderr === "string" ? error.stderr : "";
			const status = typeof error.status === "number" ? error.status : 2;
			return { exitCode: status, output: `${stdout}\n${stderr}`.trim() };
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

async function main() {
	const { only, checkDriftOnly, strictDrift } = parseArgs(
		process.argv.slice(2),
	);
	const { drifted, missing } = checkCoverageDrift();
	console.log(`Sync base commit: ${SYNC_COMMIT}`);
	if (drifted.length === 0 && missing.length === 0) {
		console.log(
			`Coverage drift: NONE (${Object.keys(COVERED_FILES).length} covered files match synced hashes)`,
		);
	} else {
		console.log("Coverage drift: DETECTED");
		for (const item of drifted) {
			console.log(`  MODIFIED: ${item.relPath}`);
		}
		for (const rel of missing) {
			console.log(`  MISSING:  ${rel}`);
		}
		console.log(
			"Review diffs in modified files and confirm model/ReplayProtocol.tla still matches the code before updating hashes/sync commit.",
		);
	}

	if (checkDriftOnly) {
		process.exit(drifted.length > 0 || missing.length > 0 ? 1 : 0);
	}

	const jarPath = await ensureTla2ToolsJar();
	console.log(`TLC tool: ${jarPath} (v${TLC_VERSION})`);
	const res = runTlc(jarPath, only);
	const summaryLines = res.output
		.split(/\r?\n/)
		.filter((line) =>
			/Error:|Invariant .* is violated|Deadlock reached|Model checking completed|states generated|Finished in/.test(
				line,
			),
		);
	for (const line of summaryLines) {
		console.log(line);
	}

	if (res.exitCode !== 0) {
		console.log(
			"\nTip: Read the shortest plain-language counterexample for every violated invariant using the /statechart skill with model/ReplayProtocol.tla, model/ReplayProtocol.cfg, and model/ReplayProtocol.view.mjs.",
		);
		process.exit(res.exitCode === 11 || res.exitCode === 12 || res.exitCode === 13 ? 1 : 2);
	}

	if (strictDrift && (drifted.length > 0 || missing.length > 0)) {
		process.exit(1);
	}
	process.exit(0);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(2);
});
