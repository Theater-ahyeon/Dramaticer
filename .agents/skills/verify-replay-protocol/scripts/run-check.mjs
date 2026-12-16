#!/usr/bin/env node
/**
 * One-command runner for Dramaticer's Background Replay & Concurrent Story State TLA+ check.
 *
 * Checks coverage drift on the 20 covered source files, ensures pinned tla2tools.jar v1.7.4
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

export const SYNC_COMMIT = "988d1b5675fda111c081e7ffe11415135200820f";

/** Covered source files and their verified SHA-256 hashes at last model sync. */
export const COVERED_FILES = {
	"packages/core/src/background/replay.ts":
		"fdf51c14f39c9d9eb11f669f0a4db4a658b77381f05f5f3d50cef197cf411708",
	"packages/core/src/background/replay-staging.ts":
		"6c4d08921b7a01bcb067db77250c336b19d7edd4ea249f3a361282b246166a5f",
	"packages/core/src/store/ports/ledger-diffs-port.ts":
		"a5eb70e7558965803c7569a3547ba6dcb579429881db15397eb4bf131205a551",
	"packages/core/src/store/ports/player-edits-port.ts":
		"aeb086ac104e504dff047003bd25c60ed3bea81554ab0fc7fe2bd5c9d1cfc9de",
	"packages/core/src/store/repos/replay.ts":
		"55796af6a4be2b54f884523e66a8a390f995702376a21a8580df916325d3c703",
	"packages/core/src/store/repos/story-purge.ts":
		"af9b8b0ab5cb6da3ab09adf9a9eb009e4034c24735d082b2c233ce4062534af6",
	"packages/core/src/edits/index.ts":
		"ae6f75da47e281e76fe779f9d721d491137aa74a63e70f2105e35e50949e9ecf",
	"packages/core/src/background/drain.ts":
		"4a0ba85dcd8f0a4546feb0b28c45cc4d3a08c742b0644e8720e876db366550a7",
	"packages/core/src/store/encrypted-sync.ts":
		"81d8c4aacb2d596379edc0a21fcee625258694f4d5112efbb627370e09db1141",
	"packages/core/src/store/sync-lww.ts":
		"8315a9df9bef1f4d34cc611c24b96774b65709a48756d488435b65c79e4c8ba5",
	"packages/server/src/memory-state-write.ts":
		"a80a6545900be54c2122fa5bface3b06d9fa45183f4812c0b057e42bc17fb685",
	"packages/server/src/routes-next.ts":
		"adedf5672252b0a86bfed7bef0bdb30ee61764c9680399919087812171de83a9",
	"packages/server/src/routes-nodes.ts":
		"9dc3b29ab2ce45d4e6fa6d343eea9e2aebf699334b71f8a202221e6a9695e7cf",
	"packages/server/src/routes-rp-actions.ts":
		"f9315f478ea72f293e60027f1774e2c837dac3e04e4c07bde7688d47e60483d7",
	"packages/server/src/routes-stories.ts":
		"810fcc3d973cc8ed7e357c42075168e1e89bcc379c28edee23ddb51af40dd6f9",
	"packages/server/src/routes-wiki-diff.ts":
		"86fefb9f18754847e63892c3c168c4205a9119dd40797ffde16364fd7f1c969e",
	"packages/server/src/routes-sync.ts":
		"0db594ce014759940124e1253ee6bdf6f392f05f010116f8c7396c13f6562f78",
	"packages/server/src/turns.ts":
		"43a17c2d2c6d7a0d7d65b0b23b510affa571379372815b2b4bd50453b2e24ed4",
	"packages/server/src/server.ts":
		"5bc15fe9ac3fdf11ab690cd36a8c66ca0df4f708678e549da1074ec73468e5fc",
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
