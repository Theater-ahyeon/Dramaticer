#!/usr/bin/env node
/**
 * Internal per-run verification daemon for Dramaticer.
 * Spawned exclusively by `control-dramaticer.mjs launch`; do not invoke directly.
 *
 * Owns in one isolated process:
 *  1. Optional production-boundary fake HTTP LLM/ComfyUI channel (`packages/web/e2e/fake-channel.mjs`)
 *  2. Real `@dramaticer/server` (`packages/server/dist/index.js`) backed by a disposable SQLite DB
 *  3. Real Playwright Chromium browser + single persistent page with continuous console/error capture
 *  4. Token-authenticated loopback control RPC (`127.0.0.1:0`) for step-by-step browser driving & shutdown
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");

function parseArgs(argv) {
	const out = {};
	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (!token?.startsWith("--")) continue;
		const key = token.slice(2);
		const next = argv[i + 1];
		if (next === undefined || next.startsWith("--")) {
			out[key] = true;
		} else {
			out[key] = next;
			i += 1;
		}
	}
	return out;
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

function parseMatcher(raw) {
	if (typeof raw !== "string") return raw;
	if (raw.startsWith("re:")) {
		return new RegExp(raw.slice(3));
	}
	return raw;
}

function resolveViewport(spec) {
	if (spec === "mobile") {
		return {
			name: "mobile",
			viewport: { width: 390, height: 844 },
			isMobile: true,
			hasTouch: true,
		};
	}
	if (spec === "desktop" || !spec) {
		return {
			name: "desktop",
			viewport: { width: 1440, height: 900 },
			isMobile: false,
			hasTouch: false,
		};
	}
	const match = /^(\d+)x(\d+)$/i.exec(spec);
	if (!match) {
		throw new Error(`Invalid viewport "${spec}"; use desktop, mobile, or WxH`);
	}
	const width = Number(match[1]);
	const height = Number(match[2]);
	return {
		name: `${width}x${height}`,
		viewport: { width, height },
		isMobile: width <= 520,
		hasTouch: width <= 520,
	};
}

function buildLocator(page, target = {}) {
	const root = target.within ? page.locator(target.within) : page;
	let locator;
	if (target.role) {
		const opts = {};
		if (target.name !== undefined) {
			opts.name = parseMatcher(target.name);
		}
		if (target.exact === true) {
			opts.exact = true;
		}
		locator = root.getByRole(target.role, opts);
	} else if (target.label !== undefined) {
		locator = root.getByLabel(parseMatcher(target.label), {
			exact: target.exact === true,
		});
	} else if (target.placeholder !== undefined) {
		locator = root.getByPlaceholder(parseMatcher(target.placeholder), {
			exact: target.exact === true,
		});
	} else if (target.testid !== undefined) {
		locator = root.getByTestId(target.testid);
	} else if (target.text !== undefined) {
		locator = root.getByText(parseMatcher(target.text), {
			exact: target.exact === true,
		});
	} else if (target.selector !== undefined) {
		locator = root.locator(target.selector);
	} else if (target.within) {
		locator = root;
	} else {
		locator = root.locator("body");
	}
	if (target.first === true) return locator.first();
	if (target.last === true) return locator.last();
	if (typeof target.index === "number" && Number.isFinite(target.index)) {
		return locator.nth(target.index);
	}
	return locator;
}

async function readLocatorText(locator, options) {
	try {
		return await locator.innerText(options);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("not an HTMLElement")) {
			return (await locator.textContent(options)) ?? "";
		}
		throw error;
	}
}

function resolveEvidencePath(evidenceDir, outPath) {
	if (!outPath || typeof outPath !== "string") {
		throw new Error("Missing --out path for evidence capture");
	}
	const resolved = path.isAbsolute(outPath)
		? path.resolve(outPath)
		: path.resolve(evidenceDir, outPath);
	const rel = path.relative(evidenceDir, resolved);
	if (rel.startsWith("..") || path.isAbsolute(rel)) {
		throw new Error(
			`Evidence path must stay inside ${evidenceDir}; got ${resolved}`,
		);
	}
	mkdirSync(path.dirname(resolved), { recursive: true });
	return resolved;
}

function readJsonBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			if (chunks.length === 0) {
				resolve({});
				return;
			}
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch (error) {
				reject(error);
			}
		});
		req.on("error", reject);
	});
}

function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": Buffer.byteLength(body),
	});
	res.end(body);
}

async function waitForCondition(predicate, timeoutMs, describe) {
	const deadline = Date.now() + timeoutMs;
	let lastDetail = "";
	while (Date.now() <= deadline) {
		const outcome = await predicate();
		if (outcome.ok) return outcome;
		lastDetail = outcome.detail ?? "";
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(
		`Timed out after ${timeoutMs}ms waiting for ${describe}${lastDetail ? ` (last: ${lastDetail})` : ""}`,
	);
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	const runId = String(args.run ?? "");
	const runDir = String(args["run-dir"] ?? "");
	const evidenceDir = String(args["evidence-dir"] ?? "");
	if (!runId || !runDir || !evidenceDir) {
		throw new Error("Missing required --run, --run-dir, or --evidence-dir");
	}
	mkdirSync(runDir, { recursive: true });
	mkdirSync(evidenceDir, { recursive: true });

	const port = Number(args.port ?? 0);
	const authEnabled = args["no-auth"] !== true;
	const password = authEnabled
		? String(args.password ?? "verify-dramaticer-pass")
		: null;
	const useFakeChannel = args["no-fake-channel"] !== true;
	const streamDelayMs = Number(args["stream-delay-ms"] ?? 40);
	const initialViewport = resolveViewport(
		typeof args.viewport === "string" ? args.viewport : "desktop",
	);

	const dbPath = path.join(runDir, "dramaticer.db");
	const mediaDir = path.join(runDir, "images");
	const envFile = path.join(runDir, ".env");
	const statePath = path.join(runDir, "state.json");
	const webRoot = path.join(REPO_ROOT, "packages", "web", "dist");
	if (!existsSync(path.join(webRoot, "index.html"))) {
		throw new Error(
			`Compiled web frontend missing at ${webRoot}; run "pnpm build" first.`,
		);
	}

	let fake = null;
	let channelsOpt = null;
	let imagesOpt = null;

	if (useFakeChannel) {
		const fakeMod = await import(
			pathToFileURL(
				path.join(REPO_ROOT, "packages", "web", "e2e", "fake-channel.mjs"),
			).href
		);
		fake = await fakeMod.startFakeChannel({
			host: "127.0.0.1",
			port: 0,
			streamDelayMs,
		});
		const channelsPath = path.join(runDir, "channels.yaml");
		const imagesPath = path.join(runDir, "images.yaml");
		writeFileSync(
			channelsPath,
			`channels:
  writer:
    baseUrl: ${fake.baseUrl}/writer/v1
    apiKey: \${VERIFY_FAKE_KEY}
    requestsPerMinute: 0
    maxRetries: 0
  background:
    baseUrl: ${fake.baseUrl}/background/v1
    apiKey: \${VERIFY_FAKE_KEY}
    requestsPerMinute: 0
    maxRetries: 0
models:
  writer-model:
    id: fake-writer
    channels: [writer]
    maxTokens: 4096
    tools:
      transport: text
  background-model:
    id: fake-background
    channels: [background]
    maxTokens: 32768
roles:
  writer: writer-model
  settler: background-model
  planner: background-model
  judge: background-model
`,
			"utf8",
		);
		writeFileSync(
			imagesPath,
			`providers:
  comfy:
    api: comfyui
    baseUrl: ${fake.baseUrl}/comfy
    apiKey: ""
  novelai:
    api: novelai
    apiKey: \${VERIFY_NAI_KEY}
    maxRequestsPerMinute: 60
`,
			"utf8",
		);
		writeFileSync(envFile, "", "utf8");
		channelsOpt = {
			path: channelsPath,
			env: { VERIFY_FAKE_KEY: "verify-fake-key" },
			envFile,
		};
		imagesOpt = {
			path: imagesPath,
			env: { VERIFY_NAI_KEY: "verify-nai-key" },
			mediaDir,
		};
	} else if (typeof args.channels === "string") {
		const explicitEnv =
			typeof args.env === "string" ? path.resolve(args.env) : envFile;
		channelsOpt = {
			path: path.resolve(args.channels),
			envFile: explicitEnv,
		};
	}

	const shutdownToken = randomBytes(24).toString("hex");
	const controlToken = randomBytes(24).toString("hex");
	const serverMod = await import(
		pathToFileURL(
			path.join(REPO_ROOT, "packages", "server", "dist", "index.js"),
		).href
	);

	let closing = false;
	let running = null;
	let browser = null;
	let context = null;
	let page = null;
	let controlServer = null;

	const shutdown = async () => {
		if (closing) return;
		closing = true;
		const forceExitTimer = setTimeout(() => {
			process.exit(0);
		}, 5000);
		forceExitTimer.unref();
		try {
			if (controlServer) {
				controlServer.closeAllConnections?.();
				await new Promise((resolve) => controlServer.close(() => resolve()));
			}
		} catch {
			// best effort
		}
		try {
			if (browser) await browser.close();
		} catch {
			// best effort
		}
		try {
			if (running) await running.close();
		} catch {
			// best effort
		}
		try {
			if (fake) await fake.close();
		} catch {
			// best effort
		}
		process.exit(0);
	};

	running = await serverMod.startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port,
		password,
		mediaDir,
		...(channelsOpt ? { channels: channelsOpt } : {}),
		...(imagesOpt ? { images: imagesOpt } : {}),
		shutdownToken,
		onShutdown: () => {
			void shutdown();
		},
		log: (line) => console.log(`[server] ${line}`),
	});

	const webRequire = createRequire(
		path.join(REPO_ROOT, "packages", "web", "package.json"),
	);
	const { chromium } = webRequire("@playwright/test");
	browser = await chromium.launch({ headless: true });

	const consoleErrors = [];
	const pageErrors = [];
	const failedRequests = [];
	let currentViewport = initialViewport;

	async function initContext(vp) {
		let storageState;
		if (context) {
			try {
				storageState = await context.storageState();
			} catch {
				storageState = undefined;
			}
			const prevUrl = page ? page.url() : null;
			await context.close();
			context = await browser.newContext({
				baseURL: running.origin,
				viewport: vp.viewport,
				isMobile: vp.isMobile,
				hasTouch: vp.hasTouch,
				...(storageState ? { storageState } : {}),
			});
			page = await context.newPage();
			attachPageListeners(page);
			currentViewport = vp;
			if (prevUrl && prevUrl !== "about:blank") {
				await page.goto(prevUrl, { waitUntil: "load" });
			}
			return;
		}
		context = await browser.newContext({
			baseURL: running.origin,
			viewport: vp.viewport,
			isMobile: vp.isMobile,
			hasTouch: vp.hasTouch,
		});
		page = await context.newPage();
		attachPageListeners(page);
		currentViewport = vp;
	}

	function attachPageListeners(targetPage) {
		targetPage.on("console", (msg) => {
			if (msg.type() === "error") {
				consoleErrors.push({
					at: new Date().toISOString(),
					text: msg.text(),
				});
			}
		});
		targetPage.on("pageerror", (error) => {
			pageErrors.push({
				at: new Date().toISOString(),
				message: error.message,
			});
		});
		targetPage.on("requestfailed", (request) => {
			failedRequests.push({
				at: new Date().toISOString(),
				method: request.method(),
				url: request.url(),
				failure: request.failure()?.errorText ?? "failed",
			});
		});
	}

	await initContext(initialViewport);

	async function handleBrowserAction(payload) {
		const action = payload.action;
		const timeout = Number(payload.timeout ?? 15_000);
		switch (action) {
			case "goto": {
				const raw = String(payload.url ?? "/");
				const targetUrl = /^https?:\/\//i.test(raw)
					? raw
					: new URL(raw, running.origin).toString();
				await page.goto(targetUrl, { waitUntil: "load", timeout });
				return { url: page.url(), title: await page.title() };
			}
			case "reload": {
				await page.reload({ waitUntil: "load", timeout });
				return { url: page.url(), title: await page.title() };
			}
			case "viewport": {
				const nextVp = resolveViewport(String(payload.viewport ?? "desktop"));
				await initContext(nextVp);
				return {
					viewport: currentViewport.name,
					width: currentViewport.viewport.width,
					height: currentViewport.viewport.height,
					url: page.url(),
				};
			}
			case "click": {
				const loc = buildLocator(page, payload.target);
				await loc.click({ timeout });
				return { ok: true, url: page.url() };
			}
			case "hover": {
				const loc = buildLocator(page, payload.target);
				await loc.hover({ timeout });
				return { ok: true };
			}
			case "fill": {
				const loc = buildLocator(page, payload.target);
				await loc.fill(String(payload.value ?? ""), { timeout });
				return { ok: true };
			}
			case "type": {
				const loc = buildLocator(page, payload.target);
				await loc.click({ timeout });
				await page.keyboard.type(String(payload.value ?? ""));
				return { ok: true };
			}
			case "press": {
				const key = String(payload.key ?? "Enter");
				if (payload.hasTarget) {
					const loc = buildLocator(page, payload.target);
					await loc.press(key, { timeout });
				} else {
					await page.keyboard.press(key);
				}
				return { ok: true, key };
			}
			case "blur": {
				if (payload.hasTarget) {
					const loc = buildLocator(page, payload.target);
					await loc.evaluate((el) => {
						if (el instanceof HTMLElement) el.blur();
					});
				} else {
					await page.evaluate(() => {
						if (document.activeElement instanceof HTMLElement) {
							document.activeElement.blur();
						}
					});
				}
				return { ok: true };
			}
			case "select": {
				const loc = buildLocator(page, payload.target);
				const selected = await loc.selectOption(String(payload.value ?? ""), {
					timeout,
				});
				return { ok: true, selected };
			}
			case "upload": {
				const loc = buildLocator(page, payload.target);
				const files = Array.isArray(payload.files)
					? payload.files.map((item) => path.resolve(String(item)))
					: [path.resolve(String(payload.file ?? ""))];
				await loc.setInputFiles(files, { timeout });
				return { ok: true, files };
			}
			case "wait": {
				const loc = buildLocator(page, payload.target);
				if (typeof payload.count === "number") {
					const expected = payload.count;
					await waitForCondition(
						async () => {
							const actual = await loc.count();
							return {
								ok: actual === expected,
								detail: `count=${actual}`,
							};
						},
						timeout,
						`count=${expected}`,
					);
					return { ok: true, count: expected };
				}
				if (payload.hasText !== undefined) {
					const matcher = parseMatcher(payload.hasText);
					await waitForCondition(
						async () => {
							const count = await loc.count();
							if (count === 0) return { ok: false, detail: "count=0" };
							const txt = await readLocatorText(loc.first());
							const matched =
								matcher instanceof RegExp
									? matcher.test(txt)
									: txt.includes(String(matcher));
							return { ok: matched, detail: txt.slice(0, 120) };
						},
						timeout,
						`text matching ${payload.hasText}`,
					);
					return { ok: true };
				}
				if (payload.attr !== undefined) {
					const attrName = String(payload.attr);
					const expectedVal = String(payload.attrValue ?? "");
					await waitForCondition(
						async () => {
							const count = await loc.count();
							if (count === 0) return { ok: false, detail: "count=0" };
							const actual = await loc.first().getAttribute(attrName);
							return {
								ok: actual === expectedVal,
								detail: `${attrName}=${String(actual)}`,
							};
						},
						timeout,
						`${attrName}=${expectedVal}`,
					);
					return { ok: true };
				}
				const state = String(payload.state ?? "visible");
				await loc.waitFor({ state, timeout });
				return { ok: true, state };
			}
			case "wait-url": {
				const matcher = parseMatcher(String(payload.match ?? ""));
				await page.waitForURL(
					(url) =>
						matcher instanceof RegExp
							? matcher.test(url.toString())
							: url.toString().includes(String(matcher)),
					{ timeout },
				);
				return { ok: true, url: page.url() };
			}
			case "text": {
				const loc = buildLocator(page, payload.target);
				const text = await readLocatorText(loc, { timeout });
				return { text };
			}
			case "count": {
				const loc = buildLocator(page, payload.target);
				const count = await loc.count();
				return { count };
			}
			case "attr": {
				const loc = buildLocator(page, payload.target);
				const value = await loc.getAttribute(String(payload.name ?? ""), {
					timeout,
				});
				return { name: payload.name, value };
			}
			case "aria": {
				const loc = buildLocator(page, payload.target);
				const snapshot = await loc.ariaSnapshot({ timeout });
				let savedPath = null;
				if (payload.out) {
					savedPath = resolveEvidencePath(evidenceDir, payload.out);
					writeFileSync(savedPath, `${snapshot}\n`, "utf8");
				}
				return {
					url: page.url(),
					savedPath,
					lines: snapshot.split("\n").length,
					snapshot: payload.out ? undefined : snapshot,
				};
			}
			case "screenshot": {
				const savedPath = resolveEvidencePath(evidenceDir, payload.out);
				await page.screenshot({
					path: savedPath,
					fullPage: payload.fullPage === true,
					timeout,
				});
				return {
					url: page.url(),
					viewport: currentViewport.name,
					savedPath,
				};
			}
			case "state": {
				const overflowPx = await page.evaluate(() =>
					Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
				);
				return {
					url: page.url(),
					title: await page.title(),
					viewport: currentViewport.name,
					width: currentViewport.viewport.width,
					height: currentViewport.viewport.height,
					overflowPx,
					consoleErrorCount: consoleErrors.length,
					pageErrorCount: pageErrors.length,
					failedRequestCount: failedRequests.length,
				};
			}
			case "console": {
				const report = {
					url: page.url(),
					consoleErrors: [...consoleErrors],
					pageErrors: [...pageErrors],
					failedRequests: [...failedRequests],
				};
				if (payload.clear === true) {
					consoleErrors.length = 0;
					pageErrors.length = 0;
					failedRequests.length = 0;
				}
				let savedPath = null;
				if (payload.out) {
					savedPath = resolveEvidencePath(evidenceDir, payload.out);
					writeFileSync(
						savedPath,
						`${JSON.stringify(report, null, 2)}\n`,
						"utf8",
					);
				}
				return { ...report, savedPath };
			}
			default:
				throw new Error(`Unknown browser action: ${String(action)}`);
		}
	}

	controlServer = http.createServer(async (req, res) => {
		if (req.headers["x-verify-token"] !== controlToken) {
			sendJson(res, 403, { error: "forbidden" });
			return;
		}
		try {
			if (req.method === "GET" && req.url === "/ping") {
				sendJson(res, 200, {
					ok: true,
					runId,
					pid: process.pid,
					origin: running.origin,
					fakeOrigin: fake?.baseUrl ?? null,
					url: page.url(),
					viewport: currentViewport.name,
					consoleErrorCount: consoleErrors.length,
					pageErrorCount: pageErrors.length,
				});
				return;
			}
			if (req.method === "POST" && req.url === "/browser") {
				const body = await readJsonBody(req);
				const result = await handleBrowserAction(body);
				sendJson(res, 200, { ok: true, result });
				return;
			}
			if (req.method === "POST" && req.url === "/shutdown") {
				sendJson(res, 200, { ok: true, shuttingDown: true });
				setImmediate(() => {
					void shutdown();
				});
				return;
			}
			sendJson(res, 404, { error: "not_found" });
		} catch (error) {
			sendJson(res, 500, {
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	});

	await new Promise((resolve) => controlServer.listen(0, "127.0.0.1", resolve));
	const controlAddress = controlServer.address();
	const controlPort =
		typeof controlAddress === "object" && controlAddress
			? controlAddress.port
			: 0;
	const controlOrigin = `http://127.0.0.1:${controlPort}`;

	const state = {
		runId,
		pid: process.pid,
		startedAt: new Date().toISOString(),
		headCommit: getGitHead(),
		origin: running.origin,
		fakeOrigin: fake?.baseUrl ?? null,
		controlOrigin,
		controlToken,
		shutdownToken,
		authEnabled,
		password,
		dbPath,
		runDir,
		evidenceDir,
		viewport: currentViewport.name,
	};
	writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
	console.log(`[verify-daemon] ready run=${runId} origin=${running.origin}`);

	process.once("SIGINT", () => {
		void shutdown();
	});
	process.once("SIGTERM", () => {
		void shutdown();
	});
}

main().catch((error) => {
	console.error(
		`[verify-daemon] fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
	);
	process.exit(1);
});
