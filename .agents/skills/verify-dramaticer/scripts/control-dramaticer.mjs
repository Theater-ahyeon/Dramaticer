#!/usr/bin/env node
/**
 * Dramaticer verification harness CLI.
 *
 * Drives an isolated Dramaticer instance (server + optional production-boundary fake
 * LLM channel + Playwright Chromium browser + CLI + read-only SQLite inspection)
 * without ever touching the user's `data/dramaticer.db`, `.env`, or port 8787.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";

async function openReadOnlySqlite(dbPath) {
	const { DatabaseSync } = await import("node:sqlite");
	return new DatabaseSync(dbPath, { readOnly: true });
}

function formatVersion(version) {
	if (typeof version === "string") return version;
	if (
		typeof version === "object" &&
		version !== null &&
		"major" in version &&
		"minor" in version &&
		"patch" in version
	) {
		return `${version.major}.${version.minor}.${version.patch}`;
	}
	return JSON.stringify(version);
}

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
const VERIFY_ROOT = path.join(REPO_ROOT, ".tmp-verify-dramaticer");
const RUNS_ROOT = path.join(VERIFY_ROOT, "runs");
const EVIDENCE_ROOT = path.join(VERIFY_ROOT, "evidence");
const DAEMON_SCRIPT = path.join(import.meta.dirname, "verify-daemon.mjs");
const CLI_DIST = path.join(
	REPO_ROOT,
	"packages",
	"st-compat",
	"dist",
	"cli.js",
);
const SERVER_DIST = path.join(
	REPO_ROOT,
	"packages",
	"server",
	"dist",
	"index.js",
);
const WEB_INDEX = path.join(
	REPO_ROOT,
	"packages",
	"web",
	"dist",
	"index.html",
);

const CLI_DB_SUBCOMMANDS = new Set([
	"explain",
	"stats",
	"work",
	"ledger",
	"open",
	"director",
	"actions",
]);

function usage() {
	return `Usage:
  node .agents/skills/verify-dramaticer/scripts/control-dramaticer.mjs <command> [options]

Commands:
  serve    --run <id> [--port <0|n>] [--password <pw>|--no-auth] [--viewport desktop|mobile|WxH]
           [--no-fake-channel] [--channels <yaml>] [--env <file>] [--stream-delay-ms <ms>] [--build]
           (Foreground daemon — start as a background/daemon task in agent harnesses that reap child processes.)
  wait-ready --run <id> [--timeout <ms>]
           (Wait until a foreground "serve" instance reaches usable readiness.)
  launch   [--run <id>] [--port <0|n>] [--password <pw>|--no-auth] [--viewport desktop|mobile|WxH]
           [--no-fake-channel] [--channels <yaml>] [--env <file>] [--stream-delay-ms <ms>] [--build]
           (Detached launch — use in interactive terminals or single-shell scripts.)
  doctor   --run <id>
  runs
  browser  <subcommand> --run <id> [options]
           goto <path> | reload | viewport <desktop|mobile|WxH>
           click | hover | fill --value <v> | type --value <v> | press [--key <k>] | blur
           select --value <v> | upload --file <path>
           wait [--state visible|hidden|attached|detached] [--has-text <s|re:...>] [--count <n>] [--attr <a> --attr-value <v>]
           wait-url --match <s|re:...>
           text | count | attr --attr <attrName>
           aria [--out <relPath>] | screenshot --out <relPath> [--full-page]
           state | console [--out <relPath>] [--clear]
           Targets: --role <r> [--name <s|re:...>] [--exact] | --label <s> | --placeholder <s>
                    --testid <id> | --text <s|re:...> | --selector <css>
                    [--within <css>] [--first|--last|--index <n>] [--timeout <ms>]
  api      <METHOD> <path> --run <id> [--json '<payload>'] [--no-auth] [--out <relPath>]
  cli      --run <id> [--out <relPath>] -- <dramaticer-cli-args...>
  db       --run <id> --sql "<SELECT ...>" [--out <relPath>]
  cleanup  --run <id>

Environment:
  DRAMATICER_VERIFY_RUN   Default value for --run when omitted.`;
}

function parseFlagList(argv) {
	const flags = {};
	const positionals = [];
	const dashIndex = argv.indexOf("--");
	const mainPart = dashIndex === -1 ? argv : argv.slice(0, dashIndex);
	const passthrough = dashIndex === -1 ? [] : argv.slice(dashIndex + 1);

	const booleanFlags = new Set([
		"no-auth",
		"no-fake-channel",
		"build",
		"exact",
		"first",
		"last",
		"full-page",
		"clear",
		"help",
	]);

	for (let i = 0; i < mainPart.length; i += 1) {
		const token = mainPart[i];
		if (!token.startsWith("--")) {
			positionals.push(token);
			continue;
		}
		const eq = token.indexOf("=");
		if (eq !== -1) {
			flags[token.slice(2, eq)] = token.slice(eq + 1);
			continue;
		}
		const key = token.slice(2);
		if (booleanFlags.has(key)) {
			flags[key] = true;
			continue;
		}
		const next = mainPart[i + 1];
		if (next === undefined || next.startsWith("--")) {
			flags[key] = true;
		} else {
			flags[key] = next;
			i += 1;
		}
	}
	return { flags, positionals, passthrough };
}

function resolveRunId(flags, allowGenerate = false) {
	const raw =
		typeof flags.run === "string"
			? flags.run
			: (process.env.DRAMATICER_VERIFY_RUN ?? "");
	if (raw.trim().length > 0) {
		if (!/^[a-zA-Z0-9._-]+$/.test(raw)) {
			throw new Error(
				`Invalid --run id "${raw}"; use letters, digits, ".", "_", or "-"`,
			);
		}
		return raw;
	}
	if (allowGenerate) {
		const stamp = new Date()
			.toISOString()
			.replace(/[-:T.Z]/g, "")
			.slice(0, 14);
		return `run-${stamp}-${randomBytes(3).toString("hex")}`;
	}
	const active = listRunIds();
	throw new Error(
		`Missing --run <id> (or DRAMATICER_VERIFY_RUN). Active runs: ${active.length > 0 ? active.join(", ") : "(none)"}`,
	);
}

function listRunIds() {
	if (!existsSync(RUNS_ROOT)) return [];
	return readdirSync(RUNS_ROOT).filter((name) =>
		existsSync(path.join(RUNS_ROOT, name, "state.json")),
	);
}

function loadState(runId) {
	const statePath = path.join(RUNS_ROOT, runId, "state.json");
	if (!existsSync(statePath)) {
		throw new Error(
			`Run "${runId}" not found (${statePath}). Start one with "launch --run ${runId}".`,
		);
	}
	return JSON.parse(readFileSync(statePath, "utf8"));
}

function isPidAlive(pid) {
	if (typeof pid !== "number" || !Number.isFinite(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function getGitHead() {
	try {
		return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return "unknown";
	}
}

function resolveEvidenceOut(state, outArg) {
	const resolved = path.isAbsolute(outArg)
		? path.resolve(outArg)
		: path.resolve(state.evidenceDir, outArg);
	const rel = path.relative(state.evidenceDir, resolved);
	if (rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(
			`Evidence path must stay inside ${state.evidenceDir}; got ${resolved}`,
		);
	}
	mkdirSync(path.dirname(resolved), { recursive: true });
	return resolved;
}

async function controlRequest(state, method, endpoint, body) {
	const res = await fetch(`${state.controlOrigin}${endpoint}`, {
		method,
		headers: {
			"x-verify-token": state.controlToken,
			...(body === undefined ? {} : { "content-type": "application/json" }),
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
	const text = await res.text();
	const parsed = text.length > 0 ? JSON.parse(text) : {};
	if (!res.ok) {
		throw new Error(
			parsed.error ?? `Control RPC ${method} ${endpoint} failed (${res.status})`,
		);
	}
	return parsed;
}

async function obtainSessionCookie(state) {
	if (!state.authEnabled) return null;
	const res = await fetch(`${state.origin}/api/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ password: state.password }),
	});
	if (res.status !== 204) {
		throw new Error(
			`Login failed during verification check (HTTP ${res.status})`,
		);
	}
	const setCookie = res.headers.get("set-cookie");
	if (!setCookie) {
		throw new Error("Login returned 204 but no Set-Cookie header");
	}
	return setCookie.split(";")[0];
}

function ensureBuilt(forceBuild) {
	const missing =
		!existsSync(SERVER_DIST) ||
		!existsSync(WEB_INDEX) ||
		!existsSync(CLI_DIST);
	if (!forceBuild && !missing) return;
	const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
	const res = spawnSync(pnpmCmd, ["build"], {
		cwd: REPO_ROOT,
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	if (res.status !== 0) {
		throw new Error(`pnpm build failed with exit code ${res.status ?? 1}`);
	}
}

async function sleep(ms) {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

function buildDaemonArgs(runId, runDir, evidenceDir, flags) {
	const daemonArgs = [
		DAEMON_SCRIPT,
		"--run",
		runId,
		"--run-dir",
		runDir,
		"--evidence-dir",
		evidenceDir,
	];
	if (flags.port !== undefined) daemonArgs.push("--port", String(flags.port));
	if (flags["no-auth"] === true) {
		daemonArgs.push("--no-auth");
	} else if (typeof flags.password === "string") {
		daemonArgs.push("--password", flags.password);
	}
	if (typeof flags.viewport === "string") {
		daemonArgs.push("--viewport", flags.viewport);
	}
	if (flags["no-fake-channel"] === true) {
		daemonArgs.push("--no-fake-channel");
	}
	if (typeof flags.channels === "string") {
		daemonArgs.push("--channels", flags.channels);
	}
	if (typeof flags.env === "string") {
		daemonArgs.push("--env", flags.env);
	}
	if (flags["stream-delay-ms"] !== undefined) {
		daemonArgs.push("--stream-delay-ms", String(flags["stream-delay-ms"]));
	}
	return daemonArgs;
}

async function verifyUsableReady(state) {
	const healthRes = await fetch(`${state.origin}/api/health`);
	if (!healthRes.ok) {
		throw new Error(`Health check failed after launch (${healthRes.status})`);
	}
	const health = await healthRes.json();
	if (health.status !== "ok" || !(health.schemaVersion > 0)) {
		throw new Error(
			`Unexpected health payload after launch: ${JSON.stringify(health)}`,
		);
	}
	const spaRes = await fetch(`${state.origin}/`);
	const spaHtml = await spaRes.text();
	if (!spaRes.ok || !spaHtml.includes('id="root"')) {
		throw new Error(`SPA root check failed (HTTP ${spaRes.status})`);
	}
	if (state.authEnabled) {
		const unauth = await fetch(`${state.origin}/api/stories`);
		if (unauth.status !== 401) {
			throw new Error(
				`Expected 401 on unauthenticated /api/stories, got ${unauth.status}`,
			);
		}
		const cookie = await obtainSessionCookie(state);
		const authed = await fetch(`${state.origin}/api/stories`, {
			headers: { cookie },
		});
		if (authed.status !== 200) {
			throw new Error(
				`Expected 200 on authenticated /api/stories, got ${authed.status}`,
			);
		}
	} else {
		const open = await fetch(`${state.origin}/api/stories`);
		if (open.status !== 200) {
			throw new Error(`Expected 200 on no-auth /api/stories, got ${open.status}`);
		}
	}
	return health;
}

function prepareRunDirs(flags, allowGenerate) {
	ensureBuilt(flags.build === true);
	const runId = resolveRunId(flags, allowGenerate);
	const runDir = path.join(RUNS_ROOT, runId);
	const evidenceDir = path.join(EVIDENCE_ROOT, runId);
	const statePath = path.join(runDir, "state.json");

	if (existsSync(statePath)) {
		const existing = loadState(runId);
		if (isPidAlive(existing.pid)) {
			throw new Error(
				`Run "${runId}" is already running (pid ${existing.pid} at ${existing.origin}). Use a fresh --run id or run cleanup first.`,
			);
		}
		rmSync(runDir, { recursive: true, force: true });
	}
	mkdirSync(runDir, { recursive: true });
	mkdirSync(evidenceDir, { recursive: true });
	return { runId, runDir, evidenceDir, statePath };
}

async function cmdServe(flags) {
	const { runId, runDir, evidenceDir } = prepareRunDirs(flags, false);
	const daemonArgs = buildDaemonArgs(runId, runDir, evidenceDir, flags);
	const child = spawn(process.execPath, daemonArgs, {
		cwd: REPO_ROOT,
		stdio: "inherit",
		windowsHide: true,
	});
	const forward = (signal) => {
		if (!child.killed) child.kill(signal);
	};
	process.on("SIGINT", () => forward("SIGINT"));
	process.on("SIGTERM", () => forward("SIGTERM"));
	const code = await new Promise((resolve) => {
		child.on("exit", (status) => resolve(status ?? 0));
	});
	process.exitCode = code;
}

async function cmdWaitReady(flags) {
	const runId = resolveRunId(flags);
	const runDir = path.join(RUNS_ROOT, runId);
	const statePath = path.join(runDir, "state.json");
	const timeoutMs = Number(flags.timeout ?? 45_000);
	const deadline = Date.now() + timeoutMs;
	let state = null;
	while (Date.now() < deadline) {
		if (existsSync(statePath)) {
			try {
				state = JSON.parse(readFileSync(statePath, "utf8"));
				const ping = await controlRequest(state, "GET", "/ping");
				if (ping.ok === true) break;
			} catch {
				state = null;
			}
		}
		await sleep(150);
	}
	if (!state) {
		throw new Error(
			`Timed out after ${timeoutMs}ms waiting for run "${runId}" to become ready.`,
		);
	}
	const health = await verifyUsableReady(state);
	console.log(
		JSON.stringify(
			{
				ok: true,
				runId: state.runId,
				pid: state.pid,
				origin: state.origin,
				fakeOrigin: state.fakeOrigin,
				authEnabled: state.authEnabled,
				password: state.authEnabled ? state.password : null,
				viewport: state.viewport,
				schemaVersion: health.schemaVersion,
				version: formatVersion(health.version),
				headCommit: state.headCommit,
				dbPath: state.dbPath,
				evidenceDir: state.evidenceDir,
			},
			null,
			2,
		),
	);
}

async function cmdLaunch(flags) {
	const { runId, runDir, evidenceDir, statePath } = prepareRunDirs(flags, true);
	const logPath = path.join(runDir, "daemon.log");
	const daemonArgs = buildDaemonArgs(runId, runDir, evidenceDir, flags);

	const logFd = openSync(logPath, "a");
	const child = spawn(process.execPath, daemonArgs, {
		cwd: REPO_ROOT,
		detached: true,
		stdio: ["ignore", logFd, logFd],
		windowsHide: true,
	});
	closeSync(logFd);
	child.unref();

	const deadline = Date.now() + 45_000;
	let state = null;
	while (Date.now() < deadline) {
		if (existsSync(statePath)) {
			try {
				state = JSON.parse(readFileSync(statePath, "utf8"));
				const ping = await controlRequest(state, "GET", "/ping");
				if (ping.ok === true) break;
			} catch {
				state = null;
			}
		}
		if (!isPidAlive(child.pid)) {
			const tail = existsSync(logPath)
				? readFileSync(logPath, "utf8").slice(-2000)
				: "(no log)";
			throw new Error(
				`Verification daemon exited prematurely (pid ${child.pid}). Log:\n${tail}`,
			);
		}
		await sleep(150);
	}

	if (!state) {
		const tail = existsSync(logPath)
			? readFileSync(logPath, "utf8").slice(-2000)
			: "(no log)";
		throw new Error(
			`Timed out waiting for Dramaticer verification daemon to become ready.\n${tail}`,
		);
	}

	const health = await verifyUsableReady(state);
	console.log(
		JSON.stringify(
			{
				ok: true,
				runId: state.runId,
				pid: state.pid,
				origin: state.origin,
				fakeOrigin: state.fakeOrigin,
				authEnabled: state.authEnabled,
				password: state.authEnabled ? state.password : null,
				viewport: state.viewport,
				schemaVersion: health.schemaVersion,
				version: formatVersion(health.version),
				headCommit: state.headCommit,
				dbPath: state.dbPath,
				evidenceDir: state.evidenceDir,
			},
			null,
			2,
		),
	);
}

async function cmdDoctor(flags) {
	const runId = resolveRunId(flags);
	const state = loadState(runId);
	const checks = [];
	const record = (name, ok, detail) => {
		checks.push({ name, ok, detail });
	};

	const alive = isPidAlive(state.pid);
	record("daemon_pid", alive, `pid=${state.pid}`);

	let ping = null;
	try {
		ping = await controlRequest(state, "GET", "/ping");
		record(
			"control_rpc",
			ping.ok === true && ping.runId === runId,
			`origin=${ping.origin} viewport=${ping.viewport}`,
		);
	} catch (error) {
		record(
			"control_rpc",
			false,
			error instanceof Error ? error.message : String(error),
		);
	}

	try {
		const res = await fetch(`${state.origin}/api/health`);
		const body = await res.json();
		record(
			"api_health",
			res.status === 200 && body.status === "ok" && body.schemaVersion > 0,
			`status=${body.status} version=${formatVersion(body.version)} schema=${body.schemaVersion}`,
		);
	} catch (error) {
		record(
			"api_health",
			false,
			error instanceof Error ? error.message : String(error),
		);
	}

	try {
		const res = await fetch(`${state.origin}/`);
		const html = await res.text();
		record(
			"spa_bundle",
			res.status === 200 && html.includes('id="root"'),
			`http=${res.status}`,
		);
	} catch (error) {
		record(
			"spa_bundle",
			false,
			error instanceof Error ? error.message : String(error),
		);
	}

	try {
		if (state.authEnabled) {
			const unauth = await fetch(`${state.origin}/api/stories`);
			const cookie = await obtainSessionCookie(state);
			const authed = await fetch(`${state.origin}/api/stories`, {
				headers: { cookie },
			});
			record(
				"auth_gate",
				unauth.status === 401 && authed.status === 200,
				`unauth=${unauth.status} authed=${authed.status}`,
			);
		} else {
			const res = await fetch(`${state.origin}/api/stories`);
			record("auth_gate", res.status === 200, `no-auth http=${res.status}`);
		}
	} catch (error) {
		record(
			"auth_gate",
			false,
			error instanceof Error ? error.message : String(error),
		);
	}

	const normFsPath = (p) =>
		process.platform === "win32"
			? path.resolve(p).toLowerCase()
			: path.resolve(p);
	const userRealDb = normFsPath(path.join(REPO_ROOT, "data", "dramaticer.db"));
	const resolvedDb = normFsPath(state.dbPath);
	const resolvedRunsRoot = normFsPath(RUNS_ROOT);
	const dbIsolated =
		existsSync(state.dbPath) &&
		resolvedDb !== userRealDb &&
		resolvedDb.startsWith(resolvedRunsRoot);
	let sqliteOk = false;
	let sqliteDetail = "missing";
	if (dbIsolated) {
		const db = await openReadOnlySqlite(state.dbPath);
		try {
			const row = db.prepare("PRAGMA quick_check").get();
			const val = row ? Object.values(row)[0] : "unknown";
			sqliteOk = val === "ok";
			sqliteDetail = `quick_check=${val}`;
		} finally {
			db.close();
		}
	}
	record("isolated_db", dbIsolated && sqliteOk, `${state.dbPath} (${sqliteDetail})`);

	if (state.fakeOrigin) {
		try {
			const res = await fetch(`${state.fakeOrigin}/__control/background`);
			record("fake_channel", res.status === 200, `${state.fakeOrigin} http=${res.status}`);
		} catch (error) {
			record(
				"fake_channel",
				false,
				error instanceof Error ? error.message : String(error),
			);
		}
	}

	const currentHead = getGitHead();
	const headMatches = currentHead === state.headCommit;
	record(
		"build_revision",
		headMatches,
		`launched=${state.headCommit} current=${currentHead}`,
	);

	const ok = checks.every((item) => item.ok);
	console.log(
		JSON.stringify(
			{
				ok,
				runId: state.runId,
				origin: state.origin,
				dbPath: state.dbPath,
				evidenceDir: state.evidenceDir,
				browserUrl: ping?.url ?? null,
				viewport: ping?.viewport ?? state.viewport,
				consoleErrorCount: ping?.consoleErrorCount ?? null,
				pageErrorCount: ping?.pageErrorCount ?? null,
				checks,
			},
			null,
			2,
		),
	);
	if (!ok) process.exitCode = 1;
}

async function cmdBrowser(positionals, flags) {
	const action = positionals[0];
	if (!action) {
		throw new Error("Missing browser subcommand. Run with --help for usage.");
	}
	const runId = resolveRunId(flags);
	const state = loadState(runId);

	const target = {};
	if (typeof flags.role === "string") target.role = flags.role;
	if (typeof flags.name === "string") target.name = flags.name;
	if (flags.exact === true) target.exact = true;
	if (typeof flags.label === "string") target.label = flags.label;
	if (typeof flags.placeholder === "string") {
		target.placeholder = flags.placeholder;
	}
	if (typeof flags.testid === "string") target.testid = flags.testid;
	if (typeof flags.text === "string") target.text = flags.text;
	if (typeof flags.selector === "string") target.selector = flags.selector;
	if (typeof flags.within === "string") target.within = flags.within;
	if (flags.first === true) target.first = true;
	if (flags.last === true) target.last = true;
	if (flags.index !== undefined) target.index = Number(flags.index);

	const hasTarget = Object.keys(target).length > 0;
	const payload = {
		action,
		target,
		hasTarget,
		timeout: flags.timeout !== undefined ? Number(flags.timeout) : 15_000,
	};

	if (action === "goto") {
		payload.url = positionals[1] ?? flags.url ?? "/";
	} else if (action === "viewport") {
		payload.viewport = positionals[1] ?? flags.viewport ?? "desktop";
	} else if (action === "fill" || action === "type" || action === "select") {
		payload.value = String(flags.value ?? "");
	} else if (action === "press") {
		payload.key = String(flags.key ?? positionals[1] ?? "Enter");
	} else if (action === "upload") {
		payload.file = String(flags.file ?? "");
	} else if (action === "wait") {
		if (typeof flags.state === "string") payload.state = flags.state;
		if (typeof flags["has-text"] === "string") {
			payload.hasText = flags["has-text"];
		}
		if (flags.count !== undefined) payload.count = Number(flags.count);
		if (typeof flags.attr === "string") {
			payload.attr = flags.attr;
			payload.attrValue = String(flags["attr-value"] ?? "");
		}
	} else if (action === "wait-url") {
		payload.match = String(flags.match ?? positionals[1] ?? "");
	} else if (action === "attr") {
		payload.name = String(flags.attr ?? positionals[1] ?? "");
		if (!payload.name) {
			throw new Error("browser attr requires --attr <attributeName>");
		}
	} else if (action === "aria") {
		if (typeof flags.out === "string") payload.out = flags.out;
	} else if (action === "screenshot") {
		if (typeof flags.out !== "string") {
			throw new Error("browser screenshot requires --out <relativePath>");
		}
		payload.out = flags.out;
		payload.fullPage = flags["full-page"] === true;
	} else if (action === "console") {
		if (typeof flags.out === "string") payload.out = flags.out;
		payload.clear = flags.clear === true;
	}

	const resp = await controlRequest(state, "POST", "/browser", payload);
	console.log(JSON.stringify(resp.result, null, 2));
}

const TEXT_APPLICATION_CONTENT_TYPES = new Set([
	"application/json",
	"application/x-ndjson",
	"application/jsonl",
	"application/xml",
	"application/javascript",
	"application/x-javascript",
	"application/ecmascript",
	"application/yaml",
	"application/x-yaml",
	"application/toml",
	"application/x-toml",
	"application/sql",
	"application/graphql",
	"application/x-www-form-urlencoded",
]);

function isBinaryContentType(contentType) {
	if (contentType === null) return false;
	const mimeType = contentType.split(";", 1)[0].trim().toLowerCase();
	if (mimeType.startsWith("text/")) return false;
	if (mimeType.endsWith("+json") || mimeType.endsWith("+xml")) return false;
	if (TEXT_APPLICATION_CONTENT_TYPES.has(mimeType)) return false;
	return (
		mimeType.startsWith("image/") ||
		mimeType.startsWith("audio/") ||
		mimeType.startsWith("video/") ||
		mimeType.startsWith("font/") ||
		mimeType.startsWith("application/")
	);
}

async function cmdApi(positionals, flags) {
	const method = (positionals[0] ?? "GET").toUpperCase();
	const endpoint = positionals[1];
	if (!endpoint) {
		throw new Error("Usage: api <METHOD> <path> --run <id> [--json '<json>']");
	}
	const runId = resolveRunId(flags);
	const state = loadState(runId);

	const headers = {};
	if (flags["no-auth"] !== true) {
		const cookie = await obtainSessionCookie(state);
		if (cookie) headers.cookie = cookie;
	}
	let body;
	if (typeof flags.json === "string") {
		headers["content-type"] = "application/json";
		body = flags.json;
	}

	const url = new URL(endpoint, state.origin).toString();
	const res = await fetch(url, { method, headers, body });
	const contentType = res.headers.get("content-type");
	if (isBinaryContentType(contentType)) {
		const bytes = Buffer.from(await res.arrayBuffer());
		const record = {
			request: {
				method,
				path: endpoint,
				authenticated: flags["no-auth"] !== true,
			},
			response: {
				status: res.status,
				contentType,
				bodyByteLength: bytes.byteLength,
			},
		};
		if (typeof flags.out === "string") {
			const savedPath = resolveEvidenceOut(state, flags.out);
			const envelopePath = `${savedPath}.json`;
			writeFileSync(savedPath, bytes);
			writeFileSync(
				envelopePath,
				`${JSON.stringify(
					{
						...record,
						response: {
							...record.response,
							body: bytes.toString("base64"),
							bodyEncoding: "base64",
						},
					},
					null,
					2,
				)}\n`,
				"utf8",
			);
			record.savedPath = savedPath;
			record.envelopePath = envelopePath;
		}
		console.log(JSON.stringify(record, null, 2));
		return;
	}

	const raw = await res.text();
	let parsedBody = raw;
	try {
		parsedBody = raw.length > 0 ? JSON.parse(raw) : null;
	} catch {
		// keep plain text
	}

	const record = {
		request: { method, path: endpoint, authenticated: flags["no-auth"] !== true },
		response: {
			status: res.status,
			contentType,
			body: parsedBody,
		},
	};
	if (typeof flags.out === "string") {
		const savedPath = resolveEvidenceOut(state, flags.out);
		writeFileSync(savedPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
		record.savedPath = savedPath;
	}
	console.log(JSON.stringify(record, null, 2));
}

function cmdCli(flags, passthrough) {
	const runId = resolveRunId(flags);
	const state = loadState(runId);
	if (passthrough.length === 0) {
		throw new Error(
			"Usage: cli --run <id> [--out <relPath>] -- <dramaticer subcommand and args>",
		);
	}
	if (!existsSync(CLI_DIST)) {
		throw new Error(`CLI dist missing at ${CLI_DIST}; run "pnpm build" first.`);
	}
	const userRealDb = path.resolve(REPO_ROOT, "data", "dramaticer.db");
	const subcmd = passthrough[0];
	const cliArgs = passthrough.map((arg) =>
		arg === "{db}" ? state.dbPath : arg,
	);
	const dbIdx = cliArgs.findIndex(
		(arg) => arg === "--db" || arg.startsWith("--db="),
	);
	if (dbIdx !== -1) {
		const passed = cliArgs[dbIdx].startsWith("--db=")
			? cliArgs[dbIdx].slice("--db=".length)
			: cliArgs[dbIdx + 1];
		if (passed && path.resolve(REPO_ROOT, passed) === userRealDb) {
			throw new Error(
				"Refusing to run verification CLI against the user's live data/dramaticer.db.",
			);
		}
	} else if (CLI_DB_SUBCOMMANDS.has(subcmd)) {
		cliArgs.push("--db", state.dbPath);
	}

	const res = spawnSync(process.execPath, [CLI_DIST, ...cliArgs], {
		cwd: REPO_ROOT,
		encoding: "utf8",
	});
	const record = {
		command: [process.execPath, CLI_DIST, ...cliArgs],
		exitCode: res.status ?? 1,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
	if (typeof flags.out === "string") {
		const savedPath = resolveEvidenceOut(state, flags.out);
		writeFileSync(savedPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
		record.savedPath = savedPath;
	}
	console.log(JSON.stringify(record, null, 2));
	if (record.exitCode !== 0) process.exitCode = record.exitCode;
}

async function cmdDb(flags) {
	const runId = resolveRunId(flags);
	const state = loadState(runId);
	const sql = typeof flags.sql === "string" ? flags.sql.trim() : "";
	if (!sql) {
		throw new Error('Usage: db --run <id> --sql "SELECT ..." [--out <relPath>]');
	}
	if (!/^(SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(sql)) {
		throw new Error("db command is read-only; only SELECT/PRAGMA/WITH/EXPLAIN allowed.");
	}
	const db = await openReadOnlySqlite(state.dbPath);
	let rows;
	try {
		rows = db.prepare(sql).all();
	} finally {
		db.close();
	}
	const record = { dbPath: state.dbPath, sql, rowCount: rows.length, rows };
	if (typeof flags.out === "string") {
		const savedPath = resolveEvidenceOut(state, flags.out);
		writeFileSync(savedPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
		record.savedPath = savedPath;
	}
	console.log(JSON.stringify(record, null, 2));
}

function collectFiles(dir, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir)) {
		const full = path.join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) collectFiles(full, out);
		else out.push(path.relative(dir, full).split(path.sep).join("/"));
	}
	return out;
}

async function cmdCleanup(flags) {
	const runId = resolveRunId(flags);
	const runDir = path.join(RUNS_ROOT, runId);
	const evidenceDir = path.join(EVIDENCE_ROOT, runId);
	const statePath = path.join(runDir, "state.json");

	let pid = null;
	let graceful = false;
	if (existsSync(statePath)) {
		const state = JSON.parse(readFileSync(statePath, "utf8"));
		pid = state.pid;
		if (isPidAlive(pid)) {
			try {
				await controlRequest(state, "POST", "/shutdown");
				graceful = true;
			} catch {
				// fall back to direct exact-PID termination below
			}
			const deadline = Date.now() + 8_000;
			while (Date.now() < deadline && isPidAlive(pid)) {
				await sleep(150);
			}
			if (isPidAlive(pid)) {
				if (process.platform === "win32") {
					spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
						stdio: "ignore",
					});
				} else {
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						// already gone
					}
				}
				const killDeadline = Date.now() + 3_000;
				while (Date.now() < killDeadline && isPidAlive(pid)) {
					await sleep(100);
				}
			}
		}
	}

	if (existsSync(runDir)) {
		for (let attempt = 0; attempt < 10; attempt += 1) {
			try {
				rmSync(runDir, { recursive: true, force: true });
				break;
			} catch {
				await sleep(200);
			}
		}
	}

	const survivingEvidence = collectFiles(evidenceDir);
	console.log(
		JSON.stringify(
			{
				ok: !existsSync(runDir) && (pid === null || !isPidAlive(pid)),
				runId,
				stoppedPid: pid,
				graceful,
				runDirRemoved: !existsSync(runDir),
				evidenceDir,
				evidencePreserved: existsSync(evidenceDir),
				evidenceFileCount: survivingEvidence.length,
				evidenceFiles: survivingEvidence,
			},
			null,
			2,
		),
	);
}

function cmdRuns() {
	const ids = listRunIds();
	const runs = ids.map((id) => {
		const state = loadState(id);
		return {
			runId: id,
			pid: state.pid,
			alive: isPidAlive(state.pid),
			origin: state.origin,
			viewport: state.viewport,
			startedAt: state.startedAt,
		};
	});
	console.log(JSON.stringify({ runs }, null, 2));
}

async function main() {
	const argv = process.argv.slice(2);
	if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
		console.log(usage());
		return;
	}
	const command = argv[0];
	const { flags, positionals, passthrough } = parseFlagList(argv.slice(1));
	if (flags.help === true) {
		console.log(usage());
		return;
	}

	switch (command) {
		case "serve":
			await cmdServe(flags);
			break;
		case "wait-ready":
			await cmdWaitReady(flags);
			break;
		case "launch":
			await cmdLaunch(flags);
			break;
		case "doctor":
			await cmdDoctor(flags);
			break;
		case "runs":
			cmdRuns();
			break;
		case "browser":
			await cmdBrowser(positionals, flags);
			break;
		case "api":
			await cmdApi(positionals, flags);
			break;
		case "cli":
			cmdCli(flags, passthrough);
			break;
		case "db":
			await cmdDb(flags);
			break;
		case "cleanup":
			await cmdCleanup(flags);
			break;
		default:
			throw new Error(`Unknown command "${command}".\n\n${usage()}`);
	}
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
