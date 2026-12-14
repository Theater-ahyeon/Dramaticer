#!/usr/bin/env node
// Mechanical enforcement of the design invariants listed in AGENTS.md, plus the
// architecture ratchet gates G1/G2/G3/G10 from docs/synthesis/02_architecture_v2_spec.md §3.
// The legacy checks (I1/I2/I3/I10/I15) keep zero dependencies so they work before
// anything is installed. The ratchet gates reuse the repo's TypeScript compiler API
// and degrade to a warning when it is unavailable.
//
// Modes:
//   node scripts/check-invariants.mjs                     normal gate run (baseline = git merge-base with origin/main)
//   node scripts/check-invariants.mjs --baseline <file>   explicit baseline snapshot (test fixtures / no git history)
//   node scripts/check-invariants.mjs --write-baseline [file]
//                                                         snapshot current metrics (default scripts/gate-baseline.json)
//
// G3 size/escape ratchets use the committed scripts/gate-baseline.json when present
// (machine-generated, re-lock only via --write-baseline in the same commit as the
// justified growth); G1/G2/G10 sets always compare against the merge-base tree.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { auditSqliteTableClassification } from "./sqlite-table-classification.mjs";
import { checkAgentHygiene } from "./check-agent-hygiene.mjs";
import { checkLiveWiring } from "./check-live-wiring.mjs";
import { checkSecurityRatchet } from "./check-security-ratchet.mjs";
import { checkStVocabRatchet } from "./check-st-vocab-ratchet.mjs";

const root = process.cwd();
const failures = [];
const warnings = [];
const fail = (id, msg) => failures.push(`[${id}] ${msg}`);

const argv = process.argv.slice(2);
let baselinePath = null;
let writeBaselinePath = null;
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "--baseline") {
		baselinePath = argv[++i];
		if (!baselinePath) {
			console.error("--baseline requires a file path");
			process.exit(2);
		}
	} else if (a === "--write-baseline") {
		const next = argv[i + 1];
		if (next && !next.startsWith("--")) writeBaselinePath = argv[++i];
		else writeBaselinePath = join(root, "scripts", "gate-baseline.json");
	} else {
		console.error(`unknown argument: ${a}`);
		process.exit(2);
	}
}

function walk(dir, filter, out = []) {
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir)) {
		if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
		const p = join(dir, name);
		const st = statSync(p);
		if (st.isDirectory()) walk(p, filter, out);
		else if (filter(p)) out.push(p);
	}
	return out;
}
const rel = (p) => relative(root, p).split(sep).join("/");
const isSource = (p) => /\.(m?[jt]sx?|cts|mts)$/.test(p);

// ---------------------------------------------------------------------------
// Ownership table: docs/synthesis/02_architecture_v2_spec.md §1.1 (frozen v3.4).
// Every subdirectory and root file under packages/core/src must be registered.
// Dependency direction: a subdomain may only depend on entries at or below its
// own position (upper layers depend on lower layers; within a layer the declared
// chain runs left -> right). Same-rank entries are transitional merge groups.
// The four independent L2 subdomains are mutually edge-free and unordered
// against the core chain (grouped partial order); cycles are always forbidden.
// ---------------------------------------------------------------------------
const LAYER_RANK = { L0: 0, L1: 1, L2: 2, L3: 3, FACADE: 4 };
const OWNERSHIP = {
	"index.ts": { layer: "FACADE" },
	// L0 pure root files (intra-L0 edges allowed, acyclic).
	"entity.ts": { layer: "L0" },
	"json.ts": { layer: "L0" },
	"tokens.ts": { layer: "L0" },
	"state.ts": { layer: "L0" },
	"timeline.ts": { layer: "L0" },
	"trace.ts": { layer: "L0" },
	"env-ref.ts": { layer: "L0" },
	// Pre-registered per §1.1: P0-a ticket 02 sinks the minimal L0 contracts here.
	domain: { layer: "L0" },
	// L1: env / run-log -> llm -> store -> settings / sandbox -> retrieval
	"env.ts": { layer: "L1", rank: 0 },
	"run-log.ts": { layer: "L1", rank: 0 },
	llm: { layer: "L1", rank: 1 },
	store: { layer: "L1", rank: 2 },
	storage: { layer: "L1", rank: 2 },
	settings: { layer: "L1", rank: 3 },
	sandbox: { layer: "L1", rank: 3 },
	retrieval: { layer: "L1", rank: 4 },
	// L2 core chain: blocks -> structured -> edits -> ledger -> memory -> direction -> context
	blocks: { layer: "L2", rank: 0 },
	structured: { layer: "L2", rank: 1 },
	edits: { layer: "L2", rank: 2 },
	ledger: { layer: "L2", rank: 3 },
	memory: { layer: "L2", rank: 4 },
	direction: { layer: "L2", rank: 6 },
	context: { layer: "L2", rank: 7 },
	preferences: { layer: "L2", independent: true },
	explain: { layer: "L2", independent: true },
	export: { layer: "L2", independent: true },
	serial: { layer: "L2", independent: true },
	// L3: plugins -> tools -> background -> chat -> assistant -> cli
	plugins: { layer: "L3", rank: 0 },
	tools: { layer: "L3", rank: 1 },
	background: { layer: "L3", rank: 2 },
	chat: { layer: "L3", rank: 3 },
	assistant: { layer: "L3", rank: 4 },
	cli: { layer: "L3", rank: 5 },
};

function orderViolation(u, v) {
	const a = OWNERSHIP[u];
	const b = OWNERSHIP[v];
	if (!a || !b) return false;
	if (v === "index.ts") return true; // Facade must not be imported from inside the package
	if (u === "index.ts") return false;
	if (a.layer !== b.layer) return LAYER_RANK[a.layer] < LAYER_RANK[b.layer];
	if (a.layer === "L0" || a.layer === "FACADE") return false;
	if (a.independent && b.independent) return true;
	if (a.independent || b.independent) return false; // incomparable in the partial order
	return a.rank < b.rank;
}

const CORE_SRC = join(root, "packages", "core", "src");
const CORE_PREFIX = "packages/core/src/";
const BUS_EVENT_METHODS = new Set(["emit", "parallel", "serial", "bail", "waterfall"]);
const BUS_SERVICE_METHODS = new Set(["service"]);
const BUS_RECEIVER_NAMES = new Set(["bus", "kernel", "ctx", "context", "surface", "liteKernel"]);
const SERVER_COMPOSITION_ROOTS = new Set(["packages/server/src/server.ts"]);
const PKG_NEW_FILE_MAX_LINES = 600;
const PKG_NEW_FILE_GUARDED_PREFIXES = [
	"packages/server/src/",
	"packages/web/src/",
	"packages/st-compat/src/",
];
// G3 / D2 / X2: 统一覆盖 web UI 三层（shell / features / lib）。
const WEB_UI_LAYER_RE = /^packages\/web\/src\/(?:shell|features|lib)\//;
// 文件下载/导出必须经 story-export.ts（内置 Android 原生桥与延迟 revoke）；
// 仅 story-export.ts 本身与纯音频播放（new Audio，随 onended/stop 回收）允许直接调用 createObjectURL。
const WEB_CREATE_OBJECT_URL_ALLOWED_RE =
	/^packages\/web\/src\/(?:shell|features|lib)\/(?:story-export\.ts|tts-player\.ts|TtsSettingsSection\.tsx)$/;
// X2 棘轮：门禁源码中旧壳路径字面量已归零（W3 清退完成）。
const GATE_SRC_V4_LITERAL_CEILING = 0;
const SHELL_PREFIX = "packages/web/src/shell/";
const FRAGMENT_RE = /-(part\d+|misc\d*|tmp|temp|old|copy|bak|backup|dump|junk|stuff)\.(m?[jt]sx?|cts|mts)$/i;
const isTestRel = (r) =>
	/(^|\/)(test|tests|fixtures|__tests__)\//.test(r) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(r);
const ownerOf = (r) => {
	const slash = r.indexOf("/");
	return slash === -1 ? r : r.slice(0, slash);
};
// wc -l compatible line count.
function lineCount(text) {
	if (text === "") return 0;
	const n = text.split("\n").length;
	return text.endsWith("\n") ? n - 1 : n;
}

async function loadTs() {
	try {
		const mod = await import("typescript");
		return mod.default ?? mod;
	} catch {
		return null;
	}
}

function readCurrentCore() {
	const texts = new Map();
	for (const p of walk(CORE_SRC, isSource)) {
		texts.set(relative(CORE_SRC, p).split(sep).join("/"), readFileSync(p, "utf8"));
	}
	return texts;
}

function git(args, opts = {}) {
	return execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		maxBuffer: 256 * 1024 * 1024,
		...opts,
	});
}

// Materialize the merge-base version of packages/core/src with two git calls.
function mergeBaseTexts() {
	let base;
	try {
		base = git(["merge-base", "HEAD", "origin/main"]).trim();
	} catch {
		try {
			base = git(["merge-base", "HEAD", "main"]).trim();
			warnings.push("origin/main unavailable; ratchet baseline falls back to local main");
		} catch {
			return null;
		}
	}
	if (!base) return null;
	try {
		if (base === git(["rev-parse", "HEAD"]).trim()) {
			warnings.push("ratchet baseline equals HEAD; only uncommitted changes are guarded");
		}
		const names = git(["ls-tree", "-r", "--name-only", base, "--", "packages/core/src"])
			.split("\n")
			.filter((n) => n.startsWith(CORE_PREFIX) && isSource(n));
		if (!names.length) return null;
		const buf = git(["cat-file", "--batch"], {
			encoding: null,
			stdio: ["pipe", "pipe", "ignore"],
			input: `${names.map((n) => `${base}:${n}`).join("\n")}\n`,
		});
		const texts = new Map();
		let off = 0;
		for (const n of names) {
			const nl = buf.indexOf(10, off);
			if (nl === -1) break;
			const size = Number(buf.slice(off, nl).toString("utf8").split(" ")[2]);
			off = nl + 1;
			if (!Number.isFinite(size)) break;
			texts.set(n.slice(CORE_PREFIX.length), buf.slice(off, off + size).toString("utf8"));
			off += size + 1;
		}
		if (texts.size !== names.length) {
			warnings.push("merge-base tree read incomplete; ratchets skipped");
			return null;
		}
		return texts;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// AST scanner. Resolves relative specifiers (.js -> .ts), penetrates barrel
// re-exports by imported name, and counts import type as a real dependency.
// ---------------------------------------------------------------------------
function resolveSpec(fromRel, spec, fileSet) {
	if (!spec.startsWith(".")) return [];
	const base = posix.normalize(posix.join(posix.dirname(fromRel), spec));
	const mapped = base.replace(/\.(js|jsx|mjs|cjs)$/, (m) =>
		m === ".js" ? ".ts" : m === ".jsx" ? ".tsx" : m === ".mjs" ? ".mts" : ".cts",
	);
	for (const c of [mapped, `${mapped}.ts`, `${mapped}.tsx`, `${mapped}.mts`, `${mapped}.cts`, `${mapped}/index.ts`, base]) {
		if (fileSet.has(c)) return [c];
	}
	return [];
}

function importNames(clause, ts) {
	if (!clause) return null;
	const names = [];
	if (clause.name) names.push("default");
	const nb = clause.namedBindings;
	if (nb) {
		if (nb.kind === ts.SyntaxKind.NamespaceImport) names.push("*");
		else for (const el of nb.elements) names.push(el.propertyName ? el.propertyName.text : el.name.text);
	}
	return names.length ? names : null;
}

function followEntry(file, entry, out, seen, exportIndex, fileSet) {
	if (entry.source === null) {
		out.add(file);
		return;
	}
	const targets = resolveSpec(file, entry.source, fileSet);
	if (!targets.length) {
		out.add(file);
		return;
	}
	for (const t of targets) resolveNames(t, [entry.name], out, seen, exportIndex, fileSet);
}

function resolveNames(file, names, out, seen, exportIndex, fileSet) {
	const key = `${file}|${names.join(",")}`;
	if (seen.has(key)) return;
	seen.add(key);
	const ex = exportIndex.get(file);
	if (!ex) {
		out.add(file);
		return;
	}
	for (const name of names) {
		if (name === "*") {
			for (const entry of ex.named.values()) followEntry(file, entry, out, seen, exportIndex, fileSet);
			for (const s of ex.stars) {
				for (const t of resolveSpec(file, s, fileSet)) resolveNames(t, ["*"], out, seen, exportIndex, fileSet);
			}
			if (ex.defaultEntry) out.add(file);
			continue;
		}
		const entry = ex.named.get(name) ?? (name === "default" ? ex.defaultEntry : null);
		if (entry) {
			followEntry(file, entry, out, seen, exportIndex, fileSet);
			continue;
		}
		let found = false;
		for (const s of ex.stars) {
			for (const t of resolveSpec(file, s, fileSet)) {
				const tx = exportIndex.get(t);
				if (tx && (tx.named.has(name) || (name === "default" && tx.defaultEntry) || tx.stars.length > 0)) {
					resolveNames(t, [name], out, seen, exportIndex, fileSet);
					found = true;
				}
			}
		}
		if (!found) out.add(file);
	}
}

function stronglyConnected(nodes, edges) {
	const adj = new Map();
	for (const n of nodes) adj.set(n, []);
	for (const e of edges) {
		const [u, v] = e.split("->");
		if (adj.has(u) && adj.has(v)) adj.get(u).push(v);
	}
	const index = new Map();
	const low = new Map();
	const comp = new Map();
	const onStack = new Set();
	const stack = [];
	const sizes = [];
	let next = 0;
	let nextComp = 0;
	const visit = (v) => {
		index.set(v, next);
		low.set(v, next);
		next++;
		stack.push(v);
		onStack.add(v);
		for (const w of adj.get(v)) {
			if (!index.has(w)) {
				visit(w);
				low.set(v, Math.min(low.get(v), low.get(w)));
			} else if (onStack.has(w)) {
				low.set(v, Math.min(low.get(v), index.get(w)));
			}
		}
		if (low.get(v) === index.get(v)) {
			let size = 0;
			for (;;) {
				const w = stack.pop();
				onStack.delete(w);
				comp.set(w, nextComp);
				size++;
				if (w === v) break;
			}
			sizes[nextComp] = size;
			nextComp++;
		}
	};
	for (const n of nodes) if (!index.has(n)) visit(n);
	return { comp, sizes };
}

// A cycle signature is the set of edges participating in a strongly connected
// component. Edge subsets are monotone under edge deletion, so breaking a cycle
// never trips the ratchet while any new cycle introduces at least one new edge.
function cyclicEdges(edges, scc) {
	return edges
		.filter((e) => {
			const [u, v] = e.split("->");
			const c = scc.comp.get(u);
			return c !== undefined && c === scc.comp.get(v) && (u === v || scc.sizes[c] > 1);
		})
		.sort();
}

function isBusReceiver(expr, ts) {
	if (ts.isIdentifier(expr)) return BUS_RECEIVER_NAMES.has(expr.text);
	if (
		ts.isPropertyAccessExpression(expr) &&
		expr.expression.kind === ts.SyntaxKind.ThisKeyword
	) {
		return expr.name.text === "bus" || expr.name.text === "kernel";
	}
	return false;
}

function hasTypedBusParam(callNode, identName, expectedKind, ts) {
	const expectedType =
		expectedKind === "service" ? "CoreBusServiceName" : "CoreBusEventName";
	let cur = callNode.parent;
	while (cur) {
		if (ts.isFunctionLike(cur) && cur.parameters) {
			for (const param of cur.parameters) {
				if (ts.isIdentifier(param.name) && param.name.text === identName) {
					return Boolean(
						param.type &&
							ts.isTypeReferenceNode(param.type) &&
							ts.isIdentifier(param.type.typeName) &&
							param.type.typeName.text === expectedType,
					);
				}
			}
		}
		cur = cur.parent;
	}
	return false;
}

function scanTree(texts, ts) {
	const files = {};
	const dirTotals = {};
	const escapes = {};
	const exportIndex = new Map();
	const rawImports = [];
	const rawExports = [];
	const dynImport = {};
	const createRequire = {};
	const busCalls = [];
	const unregistered = new Set();
	const fragments = [];
	const fileSet = new Set(texts.keys());

	for (const [relPath, text] of texts) {
		const lines = lineCount(text);
		files[relPath] = lines;
		const owner = ownerOf(relPath);
		dirTotals[owner] = (dirTotals[owner] ?? 0) + lines;
		if (!OWNERSHIP[owner]) unregistered.add(owner);
		if (FRAGMENT_RE.test(relPath.split("/").pop())) fragments.push(relPath);
		const sf = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		const ex = { named: new Map(), stars: [], defaultEntry: null };
		exportIndex.set(relPath, ex);
		const fileConsts = new Map();
		const visit = (node) => {
			if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
				rawImports.push({
					from: relPath,
					spec: node.moduleSpecifier.text,
					names: importNames(node.importClause, ts),
				});
			}
			if (ts.isExportDeclaration(node)) {
				if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
					const spec = node.moduleSpecifier.text;
					rawExports.push({ from: relPath, spec });
					const clause = node.exportClause;
					if (!clause) ex.stars.push(spec);
					else if (ts.isNamedExports(clause)) {
						for (const el of clause.elements) {
							ex.named.set(el.name.text, {
								source: spec,
								name: el.propertyName ? el.propertyName.text : el.name.text,
							});
						}
					} else if (ts.isNamespaceExport(clause)) {
						ex.named.set(clause.name.text, { source: spec, name: "*" });
					}
				} else if (node.exportClause && ts.isNamedExports(node.exportClause)) {
					for (const el of node.exportClause.elements) {
						ex.named.set(el.name.text, {
							source: null,
							name: el.propertyName ? el.propertyName.text : el.name.text,
						});
					}
				}
			}
			if (ts.isExportAssignment(node)) ex.defaultEntry = { source: null, name: "default" };
			const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
			const exported = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
			const isDefault = mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;
			if (ts.isVariableStatement(node)) {
				const isConst = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;
				for (const d of node.declarationList.declarations) {
					if (!ts.isIdentifier(d.name)) continue;
					if (isConst && d.initializer) {
						let init = d.initializer;
						while (ts.isParenthesizedExpression(init)) init = init.expression;
						if (ts.isPropertyAccessExpression(init) && ts.isIdentifier(init.expression)) {
							if (init.expression.text === "CORE_BUS_EVENTS") {
								fileConsts.set(d.name.text, "event");
							} else if (init.expression.text === "CORE_BUS_SERVICES") {
								fileConsts.set(d.name.text, "service");
							}
						}
					}
					if (exported) ex.named.set(d.name.text, { source: null, name: d.name.text });
				}
			} else if (exported && (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node))) {
				if (node.name && ts.isIdentifier(node.name)) {
					ex.named.set(node.name.text, { source: null, name: node.name.text });
				}
				if (isDefault) ex.defaultEntry = { source: null, name: "default" };
			}
			if (ts.isCallExpression(node)) {
				if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
					const arg = node.arguments[0];
					if (arg && ts.isStringLiteral(arg)) rawImports.push({ from: relPath, spec: arg.text, names: null });
					else dynImport[relPath] = (dynImport[relPath] ?? 0) + 1;
				} else if (ts.isPropertyAccessExpression(node.expression)) {
					const method = node.expression.name.text;
					const receiver = node.expression.expression;
					const arg = node.arguments[0];
					if (arg) {
						if (BUS_EVENT_METHODS.has(method)) {
							busCalls.push({
								rel: relPath,
								method,
								kind: "event",
								receiver,
								arg,
								callNode: node,
								fileConsts,
							});
						} else if (BUS_SERVICE_METHODS.has(method)) {
							busCalls.push({
								rel: relPath,
								method,
								kind: "service",
								receiver,
								arg,
								callNode: node,
								fileConsts,
							});
						} else if (
							(method === "on" || method === "provide") &&
							isBusReceiver(receiver, ts)
						) {
							busCalls.push({
								rel: relPath,
								method,
								kind: method === "provide" ? "service" : "event",
								receiver,
								arg,
								callNode: node,
								fileConsts,
							});
						}
					}
				}
			}
			if (ts.isIdentifier(node) && node.text === "createRequire") {
				createRequire[relPath] = (createRequire[relPath] ?? 0) + 1;
			}
			if (ts.isAsExpression(node) && (node.type.kind === ts.SyntaxKind.AnyKeyword || node.type.kind === ts.SyntaxKind.UnknownKeyword)) {
				escapes[owner] = (escapes[owner] ?? 0) + 1;
			}
			ts.forEachChild(node, visit);
		};
		visit(sf);
	}

	const fileEdges = new Set();
	const addEdge = (u, v) => {
		if (u !== v) fileEdges.add(`${u}->${v}`);
	};
	for (const { from, spec } of rawExports) {
		for (const t of resolveSpec(from, spec, fileSet)) addEdge(from, t);
	}
	for (const { from, spec, names } of rawImports) {
		const targets = resolveSpec(from, spec, fileSet);
		if (!targets.length) continue;
		// Importing the Facade is a violation even when names resolve through it.
		for (const t of targets) if (t === "index.ts") addEdge(from, t);
		if (names === null) {
			for (const t of targets) addEdge(from, t);
			continue;
		}
		const concrete = new Set();
		const seen = new Set();
		for (const t of targets) resolveNames(t, names, concrete, seen, exportIndex, fileSet);
		if (concrete.size) for (const c of concrete) addEdge(from, c);
		else for (const t of targets) addEdge(from, t);
	}

	const rawSubEdges = new Set();
	for (const e of fileEdges) {
		const [u, v] = e.split("->");
		const ou = ownerOf(u);
		const ov = ownerOf(v);
		if (ou !== ov) rawSubEdges.add(`${ou}->${ov}`);
	}
	// ADR-0191：K1-A 过渡期把 store/storage 作为同一合并组检查子域环；
	// 文件级环仍按真实路径检查，层序仍按原始边检查。
	const mergeOwner = (owner) =>
		owner === "store" || owner === "storage" ? "storage" : owner;
	const subEdges = new Set(
		[...rawSubEdges].flatMap((edge) => {
			const [u, v] = edge.split("->").map(mergeOwner);
			return u === v ? [] : [`${u}->${v}`];
		}),
	);
	const subNodes = [...new Set([...subEdges].flatMap((e) => e.split("->")))];
	const cyclicSubEdges = cyclicEdges([...subEdges], stronglyConnected(subNodes, [...subEdges]));
	const cyclicFileEdges = cyclicEdges([...fileEdges], stronglyConnected([...texts.keys()], [...fileEdges]));
	const orderEdges = [...rawSubEdges]
		.filter((e) => {
			const [u, v] = e.split("->");
			return orderViolation(u, v);
		})
		.sort();
	const storeReverse = [...rawSubEdges]
		.filter((e) => {
			const [u, v] = e.split("->");
			return u === "store" && (OWNERSHIP[v]?.layer === "L2" || OWNERSHIP[v]?.layer === "L3");
		})
		.map((e) => e.split("->")[1])
		.sort();

	const bus = {};
	for (const {
		rel: relPath,
		method,
		kind,
		receiver,
		arg,
		callNode,
		fileConsts,
	} of busCalls) {
		let expr = arg;
		while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
		if (
			method === "emit" &&
			ts.isObjectLiteralExpression(expr) &&
			!isBusReceiver(receiver, ts)
		) {
			continue;
		}
		let sig = null;
		if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
			sig = `${method}(${JSON.stringify(expr.text)}) @ ${relPath}`;
		} else if (ts.isTemplateExpression(expr)) {
			sig = `${method}(<template>) @ ${relPath}`;
		} else if (ts.isPropertyAccessExpression(expr)) {
			const expectedNamespace =
				kind === "service" ? "CORE_BUS_SERVICES" : "CORE_BUS_EVENTS";
			if (
				!(
					ts.isIdentifier(expr.expression) &&
					expr.expression.text === expectedNamespace
				)
			) {
				sig = `${method}(<prop:${expr.name.text}>) @ ${relPath}`;
			}
		} else if (ts.isIdentifier(expr)) {
			if (
				fileConsts.get(expr.text) !== kind &&
				!hasTypedBusParam(callNode, expr.text, kind, ts)
			) {
				sig = `${method}(${expr.text}) @ ${relPath}`;
			}
		} else {
			sig = `${method}(<expr:${ts.SyntaxKind[expr.kind]}>) @ ${relPath}`;
		}
		if (sig) bus[sig] = (bus[sig] ?? 0) + 1;
	}

	return {
		files,
		dirTotals,
		escapes,
		cyclicSubEdges,
		cyclicFileEdges,
		orderEdges,
		storeReverse,
		dynImport,
		createRequire,
		bus,
		unregistered: [...unregistered].sort(),
		fragments: fragments.sort(),
	};
}

const ALLOWED_WEB_API_INLINE_TYPES = new Set([
	"FetchLike",
	"RawSseEvent",
	"NodeEventsOptions",
]);

function collectPkgSrcAsts(ts) {
	const files = walk(
		join(root, "packages"),
		(p) => isSource(p) && /[\\/]src[\\/]/.test(p) && !isTestRel(rel(p)),
	);
	return files.map((f) => {
		const r = rel(f);
		const text = readFileSync(f, "utf8");
		const kind =
			f.endsWith(".tsx") || f.endsWith(".jsx")
				? ts.ScriptKind.TSX
				: ts.ScriptKind.TS;
		const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, kind);
		return { f, r, text, sf };
	});
}

function sortedCounts(obj) {
	const out = {};
	for (const k of Object.keys(obj).sort()) {
		if (obj[k] > 0) out[k] = obj[k];
	}
	return out;
}

function isGuardedPackageFile(relPath) {
	return PKG_NEW_FILE_GUARDED_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function isPureDataCall(node, ts) {
	if (ts.isCallExpression(node)) {
		const callee = node.expression;
		return (
			ts.isPropertyAccessExpression(callee) &&
			ts.isIdentifier(callee.expression) &&
			((callee.expression.text === "Object" && callee.name.text === "freeze") ||
				(callee.expression.text === "String" && callee.name.text === "raw"))
		);
	}
	if (ts.isNewExpression(node)) {
		const callee = node.expression;
		return (
			ts.isIdentifier(callee) &&
			(callee.text === "Set" || callee.text === "Map" || callee.text === "RegExp")
		);
	}
	return false;
}

function containsExecutableLogic(node, ts) {
	let found = false;
	const visit = (n) => {
		if (found) return;
		if (
			ts.isFunctionLike(n) ||
			ts.isClassLike(n) ||
			ts.isJsxElement(n) ||
			ts.isJsxSelfClosingElement(n) ||
			ts.isJsxFragment(n)
		) {
			found = true;
			return;
		}
		if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && !isPureDataCall(n, ts)) {
			found = true;
			return;
		}
		ts.forEachChild(n, visit);
	};
	visit(node);
	return found;
}

// Pure static data tables / constant catalogs / type-only files contain no executable
// functions, classes, JSX, or imperative calls and are exempt from the 600-line cap.
function isPureDataOrConstantsModule(sf, ts) {
	if (sf.statements.length === 0) return false;
	for (const stmt of sf.statements) {
		if (
			ts.isImportDeclaration(stmt) ||
			ts.isExportDeclaration(stmt) ||
			ts.isInterfaceDeclaration(stmt) ||
			ts.isTypeAliasDeclaration(stmt) ||
			ts.isEnumDeclaration(stmt) ||
			ts.isEmptyStatement(stmt)
		) {
			continue;
		}
		if (
			ts.isVariableStatement(stmt) &&
			(stmt.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
			!containsExecutableLogic(stmt, ts)
		) {
			continue;
		}
		return false;
	}
	return true;
}

function scanPackageLargeFiles(ts, pkgAsts) {
	const out = {};
	for (const { r, text, sf } of pkgAsts) {
		if (isTestRel(r) || !isGuardedPackageFile(r)) continue;
		const n = lineCount(text);
		if (n > PKG_NEW_FILE_MAX_LINES && !isPureDataOrConstantsModule(sf, ts)) {
			out[r] = n;
		}
	}
	return sortedCounts(out);
}

function isCreateObjectUrlAccess(node, ts) {
	if (ts.isPropertyAccessExpression(node) && node.name.text === "createObjectURL") {
		return true;
	}
	if (
		ts.isElementAccessExpression(node) &&
		node.argumentExpression &&
		ts.isStringLiteralLike(node.argumentExpression) &&
		node.argumentExpression.text === "createObjectURL"
	) {
		return true;
	}
	if (
		ts.isBindingElement(node) &&
		((node.propertyName &&
			(ts.isIdentifier(node.propertyName) || ts.isStringLiteralLike(node.propertyName)) &&
			node.propertyName.text === "createObjectURL") ||
			(!node.propertyName && ts.isIdentifier(node.name) && node.name.text === "createObjectURL"))
	) {
		return true;
	}
	return false;
}

function scanG9Metrics(ts, pkgAsts) {
	const protoImportsByFile = new Map();
	const serverProtoHelpers = new Set();

	const rootIdOfTypeName = (typeName) => {
		let cur = typeName;
		while (ts.isQualifiedName(cur)) cur = cur.left;
		return ts.isIdentifier(cur) ? cur.text : null;
	};

	const typeNodeUsesNames = (typeNode, names) => {
		if (!typeNode || names.size === 0) return false;
		let matched = false;
		const walkType = (n) => {
			if (matched || !n) return;
			if (ts.isTypeReferenceNode(n)) {
				const rootName = rootIdOfTypeName(n.typeName);
				if (rootName && names.has(rootName)) {
					matched = true;
					return;
				}
			}
			ts.forEachChild(n, walkType);
		};
		walkType(typeNode);
		return matched;
	};

	const unwrapExpr = (expr) => {
		let cur = expr;
		while (cur && ts.isParenthesizedExpression(cur)) cur = cur.expression;
		return cur;
	};

	// Pass A: collect @dramaticer/protocol imports per file + server helper functions returning protocol types.
	for (const { r, sf } of pkgAsts) {
		const names = new Set();
		for (const stmt of sf.statements) {
			if (
				ts.isImportDeclaration(stmt) &&
				ts.isStringLiteral(stmt.moduleSpecifier) &&
				(stmt.moduleSpecifier.text === "@dramaticer/protocol" ||
					stmt.moduleSpecifier.text.startsWith("@dramaticer/protocol/"))
			) {
				const clause = stmt.importClause;
				if (!clause) continue;
				if (clause.name) names.add(clause.name.text);
				if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
					for (const el of clause.namedBindings.elements) {
						names.add(el.name.text);
					}
				}
			}
		}
		protoImportsByFile.set(r, names);
		if (
			(r.startsWith("packages/server/src/") ||
				r.startsWith("packages/canon/src/") ||
				r.startsWith("packages/visual-stage/src/")) &&
			names.size > 0
		) {
			const recordHelper = (node) => {
				if (
					(ts.isFunctionDeclaration(node) ||
						ts.isMethodDeclaration(node) ||
						ts.isArrowFunction(node) ||
						ts.isFunctionExpression(node)) &&
					node.type &&
					typeNodeUsesNames(node.type, names)
				) {
					if (ts.isFunctionDeclaration(node) && node.name) {
						serverProtoHelpers.add(node.name.text);
					} else if (
						(ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
						node.parent &&
						ts.isVariableDeclaration(node.parent) &&
						ts.isIdentifier(node.parent.name)
					) {
						serverProtoHelpers.add(node.parent.name.text);
					}
				}
				ts.forEachChild(node, recordHelper);
			};
			recordHelper(sf);
		}
	}

	const serverUntypedSendJson = {};
	const webApiCoreImports = {};
	const webApiInlineDtos = {};
	const webUiInlineApiGenerics = {};
	const NON_PROTO_TRIVIAL = new Set([
		"unknown",
		"string",
		"number",
		"boolean",
		"void",
		"Record",
		"ReadonlyArray",
		"Array",
	]);

	for (const { r, sf } of pkgAsts) {
		const protoNames = protoImportsByFile.get(r) ?? new Set();

		if (
			(r.startsWith("packages/server/src/") &&
				r !== "packages/server/src/http.ts") ||
			(r.startsWith("packages/canon/src/") &&
				r !== "packages/canon/src/routes-common.ts") ||
			(r.startsWith("packages/visual-stage/src/") &&
				r !== "packages/visual-stage/src/routes-common.ts")
		) {
			const typedLocalIds = new Set();
			const localProtoFns = new Set();
			const exprIsProto = (rawExpr, extraIds = typedLocalIds) => {
				const e = unwrapExpr(rawExpr);
				if (!e) return false;
				if (
					(ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) &&
					typeNodeUsesNames(e.type, protoNames)
				) {
					return true;
				}
				if (ts.isIdentifier(e) && extraIds.has(e.text)) return true;
				if (
					ts.isPropertyAccessExpression(e) &&
					ts.isIdentifier(unwrapExpr(e.expression)) &&
					extraIds.has(unwrapExpr(e.expression).text)
				) {
					return true;
				}
				if (ts.isCallExpression(e)) {
					const callee = unwrapExpr(e.expression);
					if (
						ts.isIdentifier(callee) &&
						(serverProtoHelpers.has(callee.text) ||
							localProtoFns.has(callee.text))
					) {
						return true;
					}
					if (
						ts.isPropertyAccessExpression(callee) &&
						callee.name.text === "map" &&
						e.arguments[0]
					) {
						const mapper = unwrapExpr(e.arguments[0]);
						if (
							ts.isIdentifier(mapper) &&
							(serverProtoHelpers.has(mapper.text) ||
								localProtoFns.has(mapper.text))
						) {
							return true;
						}
						if (ts.isArrowFunction(mapper)) {
							if (ts.isBlock(mapper.body)) {
								// check simple return statements inside map block
								const ret = mapper.body.statements.find((s) =>
									ts.isReturnStatement(s),
								);
								if (ret?.expression && exprIsProto(ret.expression, extraIds)) {
									return true;
								}
							} else if (exprIsProto(mapper.body, extraIds)) {
								return true;
							}
						}
					}
				}
				if (ts.isArrayLiteralExpression(e)) {
					return (
						e.elements.length > 0 &&
						e.elements.every((el) => exprIsProto(el, extraIds))
					);
				}
				if (ts.isConditionalExpression(e)) {
					return (
						exprIsProto(e.whenTrue, extraIds) &&
						exprIsProto(e.whenFalse, extraIds)
					);
				}
				return false;
			};

			const collectDecls = (node) => {
				if (
					ts.isFunctionDeclaration(node) &&
					node.name &&
					node.type &&
					typeNodeUsesNames(node.type, protoNames)
				) {
					localProtoFns.add(node.name.text);
				} else if (
					ts.isVariableDeclaration(node) &&
					ts.isIdentifier(node.name)
				) {
					if (node.type && typeNodeUsesNames(node.type, protoNames)) {
						typedLocalIds.add(node.name.text);
					} else if (
						node.initializer &&
						(ts.isArrowFunction(node.initializer) ||
							ts.isFunctionExpression(node.initializer)) &&
						node.initializer.type &&
						typeNodeUsesNames(node.initializer.type, protoNames)
					) {
						localProtoFns.add(node.name.text);
					} else if (node.initializer && exprIsProto(node.initializer)) {
						typedLocalIds.add(node.name.text);
					}
				} else if (
					ts.isParameter(node) &&
					ts.isIdentifier(node.name) &&
					node.type &&
					typeNodeUsesNames(node.type, protoNames)
				) {
					typedLocalIds.add(node.name.text);
				}
				ts.forEachChild(node, collectDecls);
			};
			// Run two passes inside file so declarations appearing after helpers or initialized from prior typed vars work.
			collectDecls(sf);
			collectDecls(sf);

			const checkCalls = (node) => {
				if (
					ts.isCallExpression(node) &&
					ts.isIdentifier(node.expression) &&
					node.expression.text === "sendJson" &&
					node.arguments.length >= 3
				) {
					const bodyArg = node.arguments[2];
					if (!exprIsProto(bodyArg)) {
						serverUntypedSendJson[r] = (serverUntypedSendJson[r] ?? 0) + 1;
					}
				}
				ts.forEachChild(node, checkCalls);
			};
			checkCalls(sf);
		}

		if (
			r.startsWith("packages/web/src/api/") &&
			r !== "packages/web/src/api/index.ts" &&
			r !== "packages/web/src/api/http.ts" &&
			r !== "packages/web/src/api/sse.ts"
		) {
			const visitWebApi = (node) => {
				if (
					(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
					node.moduleSpecifier &&
					ts.isStringLiteral(node.moduleSpecifier)
				) {
					const spec = node.moduleSpecifier.text;
					if (spec === "@dramaticer/core" || spec.startsWith("@dramaticer/core/")) {
						webApiCoreImports[r] = (webApiCoreImports[r] ?? 0) + 1;
					}
				}
				if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
					const name = node.name.text;
					const allowedHelper =
						ALLOWED_WEB_API_INLINE_TYPES.has(name) ||
						name.endsWith("Options") ||
						name.endsWith("Api");
					if (!allowedHelper) {
						webApiInlineDtos[r] = (webApiInlineDtos[r] ?? 0) + 1;
					}
				}
				if (
					ts.isCallExpression(node) &&
					node.typeArguments &&
					node.typeArguments.length > 0
				) {
					for (const ta of node.typeArguments) {
						if (ts.isTypeLiteralNode(ta)) {
							webApiInlineDtos[r] = (webApiInlineDtos[r] ?? 0) + 1;
						}
					}
				}
				ts.forEachChild(node, visitWebApi);
			};
			visitWebApi(sf);
		}

		if (WEB_UI_LAYER_RE.test(r)) {
			const visitWebUi = (node) => {
				if (
					ts.isCallExpression(node) &&
					node.typeArguments &&
					node.typeArguments.length > 0 &&
					ts.isPropertyAccessExpression(node.expression)
				) {
					const obj = unwrapExpr(node.expression.expression);
					const method = node.expression.name.text;
					if (
						ts.isIdentifier(obj) &&
						obj.text === "api" &&
						(method === "get" ||
							method === "call" ||
							method === "post" ||
							method === "put" ||
							method === "patch" ||
							method === "delete")
					) {
						for (const ta of node.typeArguments) {
							if (ts.isTypeLiteralNode(ta)) {
								webUiInlineApiGenerics[r] =
									(webUiInlineApiGenerics[r] ?? 0) + 1;
							} else if (ts.isTypeReferenceNode(ta)) {
								const rootName = rootIdOfTypeName(ta.typeName);
								if (
									rootName &&
									!protoNames.has(rootName) &&
									!NON_PROTO_TRIVIAL.has(rootName)
								) {
									webUiInlineApiGenerics[r] =
										(webUiInlineApiGenerics[r] ?? 0) + 1;
								}
							}
						}
					}
				}
				ts.forEachChild(node, visitWebUi);
			};
			visitWebUi(sf);
		}
	}

	return {
		serverUntypedSendJson: sortedCounts(serverUntypedSendJson),
		webApiCoreImports: sortedCounts(webApiCoreImports),
		webApiInlineDtos: sortedCounts(webApiInlineDtos),
		webUiInlineApiGenerics: sortedCounts(webUiInlineApiGenerics),
	};
}

function checkG9ProtocolHardInvariants(ts, pkgAsts, reportFail) {
	// 1. packages/protocol/src/**/*.ts: no non-type imports/exports of @dramaticer/core.
	for (const { r, sf } of pkgAsts) {
		if (!r.startsWith("packages/protocol/src/")) continue;
		for (const stmt of sf.statements) {
			if (
				ts.isImportDeclaration(stmt) &&
				ts.isStringLiteral(stmt.moduleSpecifier) &&
				(stmt.moduleSpecifier.text === "@dramaticer/core" ||
					stmt.moduleSpecifier.text.startsWith("@dramaticer/core/"))
			) {
				const clause = stmt.importClause;
				const allNamedTypeOnly =
					clause?.namedBindings &&
					ts.isNamedImports(clause.namedBindings) &&
					clause.namedBindings.elements.length > 0 &&
					clause.namedBindings.elements.every((el) => el.isTypeOnly);
				if (!clause || (!clause.isTypeOnly && !allNamedTypeOnly)) {
					reportFail(
						"G9",
						`${r} contains non-type import of "${stmt.moduleSpecifier.text}"`,
					);
				}
			}
			if (
				ts.isExportDeclaration(stmt) &&
				stmt.moduleSpecifier &&
				ts.isStringLiteral(stmt.moduleSpecifier) &&
				(stmt.moduleSpecifier.text === "@dramaticer/core" ||
					stmt.moduleSpecifier.text.startsWith("@dramaticer/core/")) &&
				!stmt.isTypeOnly
			) {
				reportFail(
					"G9",
					`${r} contains value re-export of "${stmt.moduleSpecifier.text}"`,
				);
			}
		}
	}

	// 2. packages/protocol/dist/*.js (if built): zero runtime references to @dramaticer/core.
	const protoDistDir = join(root, "packages", "protocol", "dist");
	if (existsSync(protoDistDir)) {
		const distJsFiles = walk(protoDistDir, (p) => /\.(m?js|cjs)$/.test(p));
		const coreRefRe =
			/(?:from|import|require\s*\()\s*["']@dramaticer\/core(?:\/[^"']*)?["']/;
		for (const f of distJsFiles) {
			const text = readFileSync(f, "utf8");
			if (coreRefRe.test(text)) {
				reportFail(
					"G9",
					`${rel(f)} imports "@dramaticer/core" at runtime (protocol must remain type-only over core)`,
				);
			}
		}
	}
}

function snapshotOf(m, g9, packageLargeFiles) {
	return {
		version: 1,
		files: m.files,
		dirTotals: m.dirTotals,
		escapes: m.escapes,
		cyclicSubEdges: m.cyclicSubEdges,
		cyclicFileEdges: m.cyclicFileEdges,
		orderEdges: m.orderEdges,
		storeReverse: m.storeReverse,
		dynImport: m.dynImport,
		createRequire: m.createRequire,
		bus: m.bus,
		...(packageLargeFiles ? { packageLargeFiles } : {}),
		...(g9 ? { g9 } : {}),
	};
}

// --write-baseline: pure snapshot tool, no checks (G9 stays monotonically non-increasing).
if (writeBaselinePath) {
	const ts = await loadTs();
	if (!ts) {
		console.error("typescript is required for --write-baseline (run pnpm install first)");
		process.exit(1);
	}
	const m = scanTree(readCurrentCore(), ts);
	const pkgAsts = collectPkgSrcAsts(ts);
	const packageLargeFiles = scanPackageLargeFiles(ts, pkgAsts);
	const g9 = scanG9Metrics(ts, pkgAsts);
	const dest = resolve(root, writeBaselinePath);
	if (existsSync(dest)) {
		try {
			const prev = JSON.parse(readFileSync(dest, "utf8"));
			if (prev?.g9 && typeof prev.g9 === "object") {
				for (const cat of Object.keys(g9)) {
					const prevCat = prev.g9[cat] ?? {};
					for (const [k, n] of Object.entries(g9[cat])) {
						const b = prevCat[k] ?? 0;
						if (n > b) {
							console.error(`--write-baseline refused: G9 ${cat} grew for ${k} (${n} > ${b})`);
							process.exit(1);
						}
					}
				}
			}
		} catch {
			// unreadable previous file will be overwritten cleanly
		}
	}
	writeFileSync(
		dest,
		`${JSON.stringify(snapshotOf(m, g9, packageLargeFiles), null, "\t")}\n`,
	);
	console.log(`gate baseline written: ${relative(root, dest).split(sep).join("/")}`);
	process.exit(0);
}

// I1: core must not know about SillyTavern.
const coreSrc = walk(join(root, "packages", "core", "src"), isSource);
const stTerms =
	/\b(setvar|getvar|addvar|prompt_order|promptOrder|sillytavern|chatHistory|worldInfo\w*|charDescription|personaDescription|tavern|marker)\b/i;
for (const f of coreSrc) {
	const text = readFileSync(f, "utf8");
	if (/from\s+["'][^"']*st-compat[^"']*["']|import\(\s*["'][^"']*st-compat/.test(text)) {
		fail("I1", `${rel(f)} imports st-compat`);
	}
	// I15: core depends on no other workspace package (plugins depend on core, never the reverse).
	const coreRoot = join(root, "packages", "core");
	for (const m of text.matchAll(/(?:from\s+|import\(\s*)["']([^"']+)["']/g)) {
		const spec = m[1];
		const escapes = spec.startsWith(".") && !resolve(dirname(f), spec).startsWith(coreRoot + sep);
		if (spec.startsWith("@dramaticer/") || escapes) {
			fail("I15", `${rel(f)} imports "${spec}"; core must not depend on other workspace packages`);
		}
	}
	const lines = text.split("\n");
	lines.forEach((line, i) => {
		const m = line.match(stTerms);
		if (m) fail("I1", `${rel(f)}:${i + 1} contains ST concept "${m[0]}"`);
	});
}

// I2: private data never tracked; no private absolute paths in package code.
let tracked = null;
try {
	tracked = execFileSync("git", ["ls-files", "-z"], {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
	})
		.split("\0")
		.filter(Boolean);
} catch {
	warnings.push("not a git repository yet: skipped tracked-file checks");
}
if (tracked) {
	for (const f of tracked) {
		if (/^(eval-private|data)\//.test(f) || /(^|\/)\.env(\.(?!example$)[^/]*)?$/.test(f)) {
			fail("I2", `private file is tracked by git: ${f}`);
		}
	}
}
const privatePath = /[A-Za-z]:[\\/]+(SillyTavern|Users[\\/]+[^\\/]+[\\/]+AppData)/i;
for (const f of walk(join(root, "packages"), (p) => isSource(p) || p.endsWith(".json"))) {
	const text = readFileSync(f, "utf8");
	if (privatePath.test(text)) fail("I2", `${rel(f)} contains a private absolute path`);
}

// I3: every dependency is registered in docs/dev/DEPENDENCIES.md.
const depsDocPath = join(root, "docs", "dev", "DEPENDENCIES.md");
const depsDoc = existsSync(depsDocPath) ? readFileSync(depsDocPath, "utf8") : "";
const manifests = [join(root, "package.json")];
const pkgDir = join(root, "packages");
if (existsSync(pkgDir)) {
	for (const name of readdirSync(pkgDir)) {
		const m = join(pkgDir, name, "package.json");
		if (existsSync(m)) manifests.push(m);
	}
}
for (const m of manifests) {
	if (!existsSync(m)) continue;
	const pkg = JSON.parse(readFileSync(m, "utf8"));
	for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
		for (const [dep, version] of Object.entries(pkg[field] ?? {})) {
			if (String(version).startsWith("workspace:")) continue;
			if (!depsDoc.includes(`\`${dep}\``)) {
				fail("I3", `${rel(m)} ${field} "${dep}" is not registered in docs/dev/DEPENDENCIES.md`);
			}
		}
	}
}

// I10: offline unit tests use no network and no private data.
// Covers every file under a test directory (fixtures and helper modules included),
// not just *.test.* sources.
const testFiles = walk(
	join(root, "packages"),
	(p) =>
		!/\.live\.test\./.test(p) &&
		(/[\\/]test[\\/]/.test(p) || /\.test\.[cm]?[jt]sx?$/.test(p)),
);
for (const f of testFiles) {
	const text = readFileSync(f, "utf8");
	if (/https?:\/\/(?!localhost|127\.0\.0\.1|example\.(com|org|invalid))/.test(text)) {
		fail("I10", `${rel(f)} references a network URL (move to *.live.test.ts)`);
	}
	if (/eval-private|privatePath|[A-Za-z]:[\\/]+SillyTavern/i.test(text)) {
		fail("I10", `${rel(f)} references private data`);
	}
}

// ---------------------------------------------------------------------------
// G1/G2/G3/G10 ratchet gates.
// ---------------------------------------------------------------------------
function subsetFail(id, label, current, baseline) {
	const base = new Set(baseline ?? []);
	for (const item of current) {
		if (!base.has(item)) fail(id, `${label}: ${item.split("->").join(" -> ")}`);
	}
}
function countFail(id, label, current, baseline, skipAbsent = false) {
	for (const [k, n] of Object.entries(current)) {
		if (skipAbsent && !(k in (baseline ?? {}))) continue;
		const b = (baseline ?? {})[k] ?? 0;
		if (n > b) fail(id, `${label}: ${k} (${n} > baseline ${b})`);
	}
}

const ts = await loadTs();
if (!ts) {
	warnings.push("typescript unavailable; G1/G2/G3/G10 ratchet gates skipped (run pnpm install)");
} else {
	const cur = scanTree(readCurrentCore(), ts);
	let base = null;
	if (baselinePath) {
		base = JSON.parse(readFileSync(resolve(root, baselinePath), "utf8"));
		if (base.version !== 1) {
			console.error(`unsupported baseline version in ${baselinePath}`);
			process.exit(2);
		}
	} else {
		const texts = mergeBaseTexts();
		if (texts) base = scanTree(texts, ts);
	}

	// Absolute rules: registration and fragment naming need no baseline.
	for (const u of cur.unregistered) {
		fail("G1", `unregistered core subdomain or root file: ${u} (ownership table: docs/synthesis/02_architecture_v2_spec.md §1.1)`);
	}
	for (const f of cur.fragments) fail("G3", `fragment naming forbidden: ${f}`);

	// G3 ratchets use the committed snapshot when present (explicit re-lock path).
	let g3Base = base;
	const snapshotPath = join(root, "scripts", "gate-baseline.json");
	if (!baselinePath && existsSync(snapshotPath)) {
		try {
			g3Base = JSON.parse(readFileSync(snapshotPath, "utf8"));
		} catch {
			warnings.push("scripts/gate-baseline.json unreadable; G3 falls back to merge-base");
		}
	}
	if (g3Base) {
		const baseFiles = g3Base.files ?? {};
		for (const [r, n] of Object.entries(cur.files)) {
			if (isTestRel(r) || r in baseFiles) continue;
			if (n > 800) fail("G3", `new source file too large: ${r} (${n} lines > 800)`);
			else if (n > 600) warnings.push(`[G3] new source file large: ${r} (${n} lines > 600)`);
		}
		for (const [r, b] of Object.entries(baseFiles)) {
			if (b > 1000 && cur.files[r] !== undefined && cur.files[r] > b) {
				fail("G3", `giant file grew: ${r} (${cur.files[r]} > baseline ${b})`);
			}
		}
		countFail("G3", "directory total grew", cur.dirTotals, g3Base.dirTotals, true);
		countFail("G3", "type escapes grew", cur.escapes, g3Base.escapes);
	} else {
		warnings.push("no merge-base or baseline file; G3 size/escape ratchets skipped");
	}

	if (baselinePath) {
		subsetFail("G1", "new subdomain cycle edge", cur.cyclicSubEdges, base.cyclicSubEdges);
		subsetFail("G1", "new file-level cycle edge", cur.cyclicFileEdges, base.cyclicFileEdges);
		subsetFail("G1", "new layer-order violation", cur.orderEdges, base.orderEdges);
		subsetFail("G2", "new store reverse dependency", cur.storeReverse, base.storeReverse);
	} else {
		for (const e of cur.cyclicSubEdges) {
			fail("G1", `subdomain cycle edge: ${e.split("->").join(" -> ")}`);
		}
		for (const e of cur.cyclicFileEdges) {
			fail("G1", `file-level cycle edge: ${e.split("->").join(" -> ")}`);
		}
		for (const e of cur.orderEdges) {
			fail("G1", `layer-order violation: ${e.split("->").join(" -> ")}`);
		}
		for (const v of cur.storeReverse) {
			fail("G2", `store reverse dependency: store -> ${v}`);
		}
	}
	if (base) {
		countFail("G10", "dynamic import() count grew", cur.dynImport, base.dynImport);
		countFail("G10", "createRequire count grew", cur.createRequire, base.createRequire);
		countFail("G10", "new bus namespace", cur.bus, base.bus);
	} else if (!baselinePath) {
		warnings.push("no merge-base available; G10 ratchet skipped");
	}

	// G6: I4 database-level immutability + NodesPort signature + SQL normalization scan.
	const FORBIDDEN_NODES_METHOD_RE = /^(update|delete|remove|replace|mutate)|raw/i;
	const STORY_PURGE_FILE = "packages/core/src/store/repos/story-purge.ts";
	const storyPurgeFull = join(root, ...STORY_PURGE_FILE.split("/"));
	if (existsSync(storyPurgeFull)) {
		const purgeText = readFileSync(storyPurgeFull, "utf8");
		if (
			!/INSERT\s+OR\s+IGNORE\s+INTO\s+story_purge_guard/i.test(purgeText) ||
			!/DELETE\s+FROM\s+stories\s+WHERE\s+id\s*=\s*\?/i.test(purgeText) ||
			!/DELETE\s+FROM\s+story_purge_guard\s+WHERE\s+story_id\s*=\s*\?/i.test(purgeText) ||
			!/\.transaction\s*\([\s\S]*\.immediate\s*\(/.test(purgeText)
		) {
			fail(
				"G6",
				`${STORY_PURGE_FILE} must guard story-level nodes purge with story_purge_guard inside an immediate transaction deleting stories`,
			);
		}
	}
	const FORBIDDEN_NODES_SQL = [
		{ name: "UPDATE nodes", re: /\bUPDATE\s+(?:OR\s+\w+\s+)?nodes\b/i },
		{ name: "INSERT OR REPLACE INTO nodes", re: /\bINSERT\s+OR\s+REPLACE\s+INTO\s+nodes\b/i },
		{ name: "REPLACE INTO nodes", re: /\bREPLACE\s+INTO\s+nodes\b/i },
		{ name: "DELETE FROM nodes", re: /\bDELETE\s+FROM\s+nodes\b/i },
	];
	const checkNodesPortMembers = (filePath, text) => {
		const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		const visit = (node) => {
			if (ts.isInterfaceDeclaration(node) && node.name.text === "NodesPort") {
				for (const member of node.members) {
					if ((ts.isMethodSignature(member) || ts.isPropertySignature(member)) && member.name && ts.isIdentifier(member.name)) {
						if (FORBIDDEN_NODES_METHOD_RE.test(member.name.text)) {
							fail("G6", `NodesPort declares forbidden raw-mutation/delete member: ${member.name.text} (${rel(filePath)})`);
						}
					}
				}
			}
			if (ts.isClassDeclaration(node) && node.name?.text === "SqliteNodesPort") {
				for (const member of node.members) {
					if (ts.isMethodDeclaration(member) && member.name && ts.isIdentifier(member.name)) {
						if (FORBIDDEN_NODES_METHOD_RE.test(member.name.text)) {
							fail("G6", `SqliteNodesPort declares forbidden raw-mutation/delete method: ${member.name.text} (${rel(filePath)})`);
						}
					}
				}
			}
			ts.forEachChild(node, visit);
		};
		visit(sf);
	};
	for (const portRel of ["domain/ports.ts", "store/ports/nodes-port.ts"]) {
		const full = join(CORE_SRC, ...portRel.split("/"));
		if (existsSync(full)) checkNodesPortMembers(full, readFileSync(full, "utf8"));
	}
	const isPackageSpec = (pkgName, spec, filePath) =>
		spec === `@dramaticer/${pkgName}` ||
		spec.startsWith(`@dramaticer/${pkgName}/`) ||
		(!spec.startsWith(".") &&
			new RegExp(`(^|[\\\\/])${pkgName}([\\\\/]|$)`).test(spec)) ||
		(spec.startsWith(".") &&
			resolve(dirname(filePath), spec).startsWith(
				join(root, "packages", pkgName) + sep,
			));
	const canonDomainRefRe = /\bcanon\b|canon_|_canon|Canon(?!ical)/;
	const pkgAsts = collectPkgSrcAsts(ts);
	if (g3Base?.packageLargeFiles && typeof g3Base.packageLargeFiles === "object") {
		const basePkgLarge = g3Base.packageLargeFiles;
		const curPkgLarge = scanPackageLargeFiles(ts, pkgAsts);
		for (const [r, n] of Object.entries(curPkgLarge)) {
			if (!(r in basePkgLarge)) {
				fail(
					"G3",
					`new oversized source file: ${r} (${n} lines > ${PKG_NEW_FILE_MAX_LINES})`,
				);
			}
		}
	}
	for (const { f, r, text, sf } of pkgAsts) {
		if (r.startsWith("packages/canon/src/") && !isTestRel(r)) {
			if (FRAGMENT_RE.test(r)) {
				fail("G3", `fragment naming forbidden in canon: ${r}`);
			}
			const n = lineCount(text);
			if (n > 600) {
				fail("G3", `canon source file too large: ${r} (${n} lines > 600)`);
			}
		}
		if (r.startsWith("packages/visual-stage/src/") && !isTestRel(r)) {
			if (FRAGMENT_RE.test(r)) {
				fail("G3", `fragment naming forbidden in visual-stage: ${r}`);
			}
			const n = lineCount(text);
			if (n > 600) {
				fail("G3", `visual-stage source file too large: ${r} (${n} lines > 600)`);
			}
		}
		if (
			r.startsWith("packages/core/src/images/") ||
			/^packages\/core\/src\/domain\/image-/.test(r) ||
			/^packages\/core\/src\/store\/repos\/images/.test(r)
		) {
			fail("I15", `visual-stage domain/store module must not exist in core: ${r}`);
		}
		if (
			r.startsWith("packages/core/src/") &&
			!/^packages\/core\/src\/store\/migrations.*\.ts$/.test(r) &&
			r !== "packages/core/src/domain/cordis-plugins.ts"
		) {
			if (canonDomainRefRe.test(text)) {
				fail("I15", `${r} must not reference canon domain concepts in core`);
			}
		}
		const checkAllowSameOrigin =
			/^packages\/[^/]+\/src\//.test(r) && !isTestRel(r);
		const checkNoBareCreateObjectUrl =
			WEB_UI_LAYER_RE.test(r) &&
			!isTestRel(r) &&
			!WEB_CREATE_OBJECT_URL_ALLOWED_RE.test(r);
		const isWebShell = r.startsWith(SHELL_PREFIX) && !isTestRel(r);
		const isWebNeutral =
			(r.startsWith("packages/web/src/features/") ||
				r.startsWith("packages/web/src/lib/")) &&
			!isTestRel(r);
		const isWebFeatureStudio =
			r.startsWith("packages/web/src/features/studios/") && !isTestRel(r);
		const checkServerBoundary =
			r.startsWith("packages/server/src/") && !SERVER_COMPOSITION_ROOTS.has(r);
		const checkNoCanonImport =
			r.startsWith("packages/core/src/") ||
			r.startsWith("packages/protocol/src/") ||
			r.startsWith("packages/st-compat/src/") ||
			r.startsWith("packages/web/src/");
		const checkCanonBoundary = r.startsWith("packages/canon/src/");
		const checkNoVisualStageImport =
			r.startsWith("packages/core/src/") ||
			r.startsWith("packages/protocol/src/") ||
			r.startsWith("packages/web/src/");
		const checkVisualStageBoundary = r.startsWith("packages/visual-stage/src/");
		const checkSqlText = (rawText) => {
			const norm = rawText.replace(/\s+/g, " ");
			for (const pat of FORBIDDEN_NODES_SQL) {
				if (pat.re.test(norm)) {
					if (
						r === STORY_PURGE_FILE &&
						pat.name === "DELETE FROM nodes" &&
						/^\s*DELETE\s+FROM\s+nodes\s+WHERE\s+story_id\s*=\s*\?\s*;?\s*$/i.test(
							norm,
						)
					) {
						continue;
					}
					fail("G6", `${r} contains forbidden SQL "${pat.name}" on immutable nodes table`);
				}
			}
		};
		const visitPkgSrc = (node) => {
			if (checkNoBareCreateObjectUrl && isCreateObjectUrlAccess(node, ts)) {
				fail(
					"G3",
					`${r} must not call URL.createObjectURL directly in web UI layer; route downloads through story-export.ts`,
				);
			}
			if (isWebFeatureStudio) {
				if (
					(ts.isImportSpecifier(node) && node.name.text === "useLoad") ||
					(ts.isCallExpression(node) &&
						ts.isIdentifier(node.expression) &&
						node.expression.text === "useLoad")
				) {
					fail(
						"D2",
						`${r} must not use useLoad in features/studios (use ResourceStore)`,
					);
				}
				if (
					ts.isCallExpression(node) &&
					ts.isPropertyAccessExpression(node.expression) &&
					node.expression.name.text === "dispatchEvent"
				) {
					const recv = unwrapAstExpr(node.expression.expression, ts);
					if (
						recv &&
						ts.isIdentifier(recv) &&
						(recv.text === "window" ||
							recv.text === "globalThis" ||
							recv.text === "self")
					) {
						fail(
							"D2",
							`${r} must not call window.dispatchEvent in features/studios`,
						);
					}
				}
			}
			if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
				checkSqlText(node.text);
				if (checkAllowSameOrigin && node.text.includes("allow-same-origin")) {
					fail("G10", `${r} contains forbidden sandbox attribute "allow-same-origin" (I18)`);
				}
			} else if (ts.isTemplateExpression(node)) {
				const joined = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(" ");
				checkSqlText(joined);
				if (checkAllowSameOrigin && joined.includes("allow-same-origin")) {
					fail("G10", `${r} contains forbidden sandbox attribute "allow-same-origin" (I18)`);
				}
			}
			let spec = null;
			if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
				spec = node.moduleSpecifier.text;
			} else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
				spec = node.moduleSpecifier.text;
			} else if (
				ts.isCallExpression(node) &&
				node.expression.kind === ts.SyntaxKind.ImportKeyword &&
				node.arguments[0] &&
				ts.isStringLiteral(node.arguments[0])
			) {
				spec = node.arguments[0].text;
			} else if (
				ts.isImportEqualsDeclaration(node) &&
				ts.isExternalModuleReference(node.moduleReference) &&
				ts.isStringLiteral(node.moduleReference.expression)
			) {
				spec = node.moduleReference.expression.text;
			}
			if (spec !== null) {
				if (
					checkServerBoundary &&
					(isPackageSpec("st-compat", spec, f) ||
						isPackageSpec("canon", spec, f) ||
						isPackageSpec("visual-stage", spec, f))
				) {
					fail("I15", `${r} must not import "${spec}" outside composition root server.ts`);
				}
				if (checkNoCanonImport && isPackageSpec("canon", spec, f)) {
					fail("I15", `${r} must not import "${spec}"`);
				}
				if (checkCanonBoundary && (isPackageSpec("st-compat", spec, f) || isPackageSpec("server", spec, f))) {
					fail("I15", `${r} must not import "${spec}"`);
				}
				if (checkNoVisualStageImport && isPackageSpec("visual-stage", spec, f)) {
					fail("I15", `${r} must not import "${spec}"`);
				}
				if (
					checkVisualStageBoundary &&
					(isPackageSpec("st-compat", spec, f) || isPackageSpec("server", spec, f))
				) {
					fail("I15", `${r} must not import "${spec}"`);
				}
				if (isWebNeutral) {
					const resolvedTarget = spec.startsWith(".")
						? rel(resolve(dirname(f), spec))
						: spec;
					const importsShell =
						resolvedTarget === SHELL_PREFIX.slice(0, -1) ||
						resolvedTarget.startsWith(SHELL_PREFIX);
					if (importsShell) {
						fail(
							"D2",
							`${r} must not import "${spec}" from shell layer (features|lib ↛ shell)`,
						);
					}
				}
			}
			ts.forEachChild(node, visitPkgSrc);
		};
		visitPkgSrc(sf);
	}
	const mainMigrations = join(CORE_SRC, "store", "migrations.ts");
	if (existsSync(mainMigrations)) {
		const storageSchema = join(CORE_SRC, "storage", "schema.ts");
		if (existsSync(join(CORE_SRC, "storage")) && !existsSync(storageSchema)) {
			fail("G6", "storage/schema.ts missing (V1 frozen DDL)");
		}
		const migTexts = [
			readFileSync(mainMigrations, "utf8"),
			existsSync(storageSchema) ? readFileSync(storageSchema, "utf8") : "",
		].join("\n");
		if (/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+nodes\b/i.test(migTexts)) {
			if (!/CREATE\s+TRIGGER(?:\s+IF\s+NOT\s+EXISTS)?\s+nodes_immutable\b[\s\S]*?BEFORE\s+UPDATE\s+ON\s+nodes\b/i.test(migTexts)) {
				fail("G6", "migrations missing I4 trigger: nodes_immutable (BEFORE UPDATE ON nodes)");
			}
			if (!/CREATE\s+TRIGGER(?:\s+IF\s+NOT\s+EXISTS)?\s+nodes_no_delete\b[\s\S]*?BEFORE\s+DELETE\s+ON\s+nodes\b/i.test(migTexts)) {
				fail("G6", "migrations missing I4 trigger: nodes_no_delete (BEFORE DELETE ON nodes)");
			}
		}
	}

	// G4: CompiledTurnIR single exit, no request.rewrite bypass, no raw LlmMessage in turn.ts, cold/hot lore split.
	const kernelSurfaceFile = join(CORE_SRC, "plugins", "kernel-surface.ts");
	if (existsSync(kernelSurfaceFile)) {
		const ksText = readFileSync(kernelSurfaceFile, "utf8");
		if (/\brewriteRequest\s*\(/.test(ksText) || /["']request\.rewrite["']/.test(ksText)) {
			fail("G4", "plugins/kernel-surface.ts must not expose request.rewrite / rewriteRequest bypass");
		}
	}
	const CHAT_ROLES = new Set(["system", "user", "assistant"]);
	const hasChatRoleAndContentProps = (objNode) => {
		let hasChatRole = false;
		let hasContent = false;
		for (const prop of objNode.properties) {
			if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
			const propName = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null;
			if (propName === "content") hasContent = true;
			if (propName === "role" && ts.isPropertyAssignment(prop)) {
				let init = prop.initializer;
				while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init)) {
					init = init.expression;
				}
				if (ts.isStringLiteral(init) && CHAT_ROLES.has(init.text)) hasChatRole = true;
			}
		}
		return hasChatRole && hasContent;
	};
	for (const chatRel of ["chat/turn.ts", "chat/turn-lifecycle.ts"]) {
		const fullChatFile = join(CORE_SRC, ...chatRel.split("/"));
		if (!existsSync(fullChatFile)) continue;
		const turnText = readFileSync(fullChatFile, "utf8");
		const sf = ts.createSourceFile(fullChatFile, turnText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		const visitTurn = (node) => {
			if (ts.isImportSpecifier(node) && node.name.text === "applyWritingEntries") {
				fail("G4", `${chatRel} must not import applyWritingEntries bypass outside compiler`);
			}
			if (ts.isObjectLiteralExpression(node) && hasChatRoleAndContentProps(node)) {
				fail("G4", `${chatRel} must not construct raw LlmMessage literals outside CompiledTurnIR compiler`);
			}
			ts.forEachChild(node, visitTurn);
		};
		visitTurn(sf);
	}
	const turnCompilerFile = join(CORE_SRC, "chat", "turn-compiler.ts");
	if (existsSync(turnCompilerFile)) {
		const compilerText = readFileSync(turnCompilerFile, "utf8");
		const sf = ts.createSourceFile(turnCompilerFile, compilerText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		let callsCompileTurnContext = false;
		const isSupplementPushDescendant = (node) => {
			let p = node.parent;
			while (p) {
				if (
					ts.isCallExpression(p) &&
					ts.isPropertyAccessExpression(p.expression) &&
					ts.isIdentifier(p.expression.expression) &&
					(p.expression.expression.text === "supplements" ||
						p.expression.expression.text === "inHistoryInsertions") &&
					p.expression.name.text === "push"
				) {
					return true;
				}
				p = p.parent;
			}
			return false;
		};
		const visitCompiler = (node) => {
			if (
				ts.isImportSpecifier(node) &&
				(node.name.text === "applyWritingEntries" ||
					node.name.text === "createCompiledTurnIR" ||
					node.name.text === "serializeCompiledTurnIR")
			) {
				fail("G4", `chat/turn-compiler.ts must route through compileTurnContext, not ${node.name.text}`);
			}
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === "compileTurnContext"
			) {
				callsCompileTurnContext = true;
			}
			if (
				ts.isObjectLiteralExpression(node) &&
				hasChatRoleAndContentProps(node) &&
				!isSupplementPushDescendant(node)
			) {
				fail("G4", "chat/turn-compiler.ts must not construct raw LlmMessage literals outside compileTurnContext supplements");
			}
			ts.forEachChild(node, visitCompiler);
		};
		visitCompiler(sf);
		if (!callsCompileTurnContext) {
			fail("G4", "chat/turn-compiler.ts must invoke compileTurnContext single exit");
		}
	}
	const chatTemplateFile = join(CORE_SRC, "chat", "template.ts");
	if (existsSync(chatTemplateFile)) {
		const tplText = readFileSync(chatTemplateFile, "utf8");
		const volMatch = /volatility\s*:\s*\[([\s\S]*?)\]/.exec(tplText);
		if (volMatch) {
			const items = [...volMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
			const histIdx = items.indexOf("history");
			const constIdx = items.indexOf("lore_constant");
			const dynIdx = items.indexOf("lore_dynamic");
			const legacyLoreIdx = items.indexOf("lore");
			if (histIdx !== -1) {
				if (legacyLoreIdx !== -1 && legacyLoreIdx < histIdx) {
					fail("G4", "chat/template.ts volatility layout must not place unsplit 'lore' before 'history'");
				}
				if (constIdx === -1 || constIdx > histIdx) {
					fail("G4", "chat/template.ts volatility layout must place 'lore_constant' before 'history'");
				}
				if (dynIdx === -1 || dynIdx < histIdx) {
					fail("G4", "chat/template.ts volatility layout must place 'lore_dynamic' after 'history'");
				}
			}
		}
	}

	// G8 (I6): Programmatic paths in core/server must never auto-mutate stored story turnMode.
	// Only explicit player-settings persistence/routes may write turnMode.
	const TURN_MODE_WRITE_ALLOWED = new Set([
		"packages/core/src/store/settings.ts",
		"packages/core/src/store/repos/stories.ts",
		"packages/server/src/routes-stories.ts",
		"packages/server/src/routes-setup.ts",
	]);
	for (const { r, text, sf } of pkgAsts) {
		if (
			!(r.startsWith("packages/core/src/") || r.startsWith("packages/server/src/")) ||
			TURN_MODE_WRITE_ALLOWED.has(r)
		) {
			continue;
		}
		if (!text.includes("updateStorySettings") || !text.includes("turnMode")) continue;
		const visitTurnMode = (node) => {
			if (
				ts.isCallExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				node.expression.name.text === "updateStorySettings"
			) {
				const arg = node.arguments[1];
				if (arg && ts.isObjectLiteralExpression(arg)) {
					for (const prop of arg.properties) {
						const propName =
							(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
							(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
								? prop.name.text
								: null;
						if (propName === "turnMode") {
							fail("G8", `${r} must not programmatically mutate turnMode via updateStorySettings (I6)`);
						}
					}
				}
			}
			ts.forEachChild(node, visitTurnMode);
		};
		visitTurnMode(sf);
	}

	// G9: Single Source of Truth for cross-end HTTP DTOs (@dramaticer/protocol).
	checkG9ProtocolHardInvariants(ts, pkgAsts, fail);
	const g9Cur = scanG9Metrics(ts, pkgAsts);
	for (const [k, n] of Object.entries(g9Cur.serverUntypedSendJson)) {
		if (n > 0) fail("G9", `untyped sendJson body in server: ${k} (${n})`);
	}
	for (const [k, n] of Object.entries(g9Cur.webApiCoreImports)) {
		if (n > 0) fail("G9", `@dramaticer/core import in web/api: ${k} (${n})`);
	}
	for (const [k, n] of Object.entries(g9Cur.webApiInlineDtos)) {
		if (n > 0) fail("G9", `inline DTO in web/api: ${k} (${n})`);
	}
	for (const [k, n] of Object.entries(g9Cur.webUiInlineApiGenerics)) {
		const layerMatch = /^packages\/web\/src\/([^/]+)\//.exec(k);
		const layer = layerMatch ? layerMatch[1] : "ui";
		if (n > 0) fail("G9", `inline API generic in web/${layer}: ${k} (${n})`);
	}

	// G10: Sandbox default-deny high-privilege capabilities & /sandbox-assets/ excluded from connect-src.
	const domainExtFile = join(CORE_SRC, "domain", "extensions.ts");
	if (existsSync(domainExtFile)) {
		const extText = readFileSync(domainExtFile, "utf8");
		const sf = ts.createSourceFile(domainExtFile, extText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		let foundHighPriv = false;
		const visitExt = (node) => {
			if (
				ts.isVariableDeclaration(node) &&
				ts.isIdentifier(node.name) &&
				node.name.text === "HIGH_PRIVILEGE_SANDBOX_CAPABILITIES" &&
				node.initializer
			) {
				let expr = node.initializer;
				if (
					ts.isCallExpression(expr) &&
					ts.isPropertyAccessExpression(expr.expression) &&
					expr.expression.name.text === "freeze" &&
					expr.arguments[0]
				) {
					expr = expr.arguments[0];
				}
				if (ts.isArrayLiteralExpression(expr) && expr.elements.length > 0) {
					foundHighPriv = true;
				}
			}
			ts.forEachChild(node, visitExt);
		};
		visitExt(sf);
		if (!foundHighPriv) {
			fail("G10", "domain/extensions.ts HIGH_PRIVILEGE_SANDBOX_CAPABILITIES must be non-empty");
		}
	}
	const storySandboxFile = join(CORE_SRC, "sandbox", "story-sandbox.ts");
	if (existsSync(storySandboxFile)) {
		const sbText = readFileSync(storySandboxFile, "utf8");
		const sf = ts.createSourceFile(storySandboxFile, sbText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		let defaultsEmpty = false;
		const visitSb = (node) => {
			if (
				ts.isFunctionDeclaration(node) &&
				node.name?.text === "readStorySandboxGrantedCapabilities" &&
				node.body
			) {
				const fnText = sbText.slice(node.body.pos, node.body.end);
				if (/if\s*\(\s*value\s*===\s*null\s*\)\s*return\s*\[\s*\]\s*;/.test(fnText)) {
					defaultsEmpty = true;
				}
			}
			ts.forEachChild(node, visitSb);
		};
		visitSb(sf);
		if (!defaultsEmpty) {
			fail("G10", "sandbox/story-sandbox.ts readStorySandboxGrantedCapabilities must default to [] (I18)");
		}
	}
	const sandboxDomainsFile = join(CORE_SRC, "sandbox", "domains.ts");
	if (existsSync(sandboxDomainsFile)) {
		const domText = readFileSync(sandboxDomainsFile, "utf8");
		const sf = ts.createSourceFile(sandboxDomainsFile, domText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		let connectIsolated = false;
		const visitDom = (node) => {
			if (
				ts.isFunctionDeclaration(node) &&
				node.name?.text === "buildSandboxContentSecurityPolicy" &&
				node.body
			) {
				const fnText = domText.slice(node.body.pos, node.body.end);
				if (
					/const\s+connectSources\s*=\s*apiConnectOrigins\s*;/.test(fnText) &&
					!/connect-src[^;`]*assetPrefix/.test(fnText) &&
					!/connect-src[^;`]*sandbox-assets/.test(fnText)
				) {
					connectIsolated = true;
				}
			}
			ts.forEachChild(node, visitDom);
		};
		visitDom(sf);
		if (!connectIsolated) {
			fail("G10", "sandbox/domains.ts buildSandboxContentSecurityPolicy must exclude /sandbox-assets/ from connect-src");
		}
	}

	// I10 (live tests): live tests must gate behind an explicit DRAMATICER_*LIVE env flag
	// and never call loadDotEnv() unconditionally at module top level (CI has no .env file).
	const liveTestFiles = walk(
		join(root, "packages"),
		(p) => /(?:\.|-)live\.test\.[cm]?[jt]sx?$/.test(p),
	);
	for (const f of liveTestFiles) {
		const r = rel(f);
		const text = readFileSync(f, "utf8");
		const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		let hasLiveEnvGate = false;
		const visitLive = (node) => {
			if (
				ts.isPropertyAccessExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				ts.isIdentifier(node.expression.expression) &&
				node.expression.expression.text === "process" &&
				node.expression.name.text === "env" &&
				/^DRAMATICER_.*LIVE$/.test(node.name.text)
			) {
				hasLiveEnvGate = true;
			} else if (
				ts.isElementAccessExpression(node) &&
				ts.isPropertyAccessExpression(node.expression) &&
				ts.isIdentifier(node.expression.expression) &&
				node.expression.expression.text === "process" &&
				node.expression.name.text === "env" &&
				node.argumentExpression &&
				ts.isStringLiteralLike(node.argumentExpression) &&
				/^DRAMATICER_.*LIVE$/.test(node.argumentExpression.text)
			) {
				hasLiveEnvGate = true;
			}
			if (
				ts.isCallExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === "loadDotEnv"
			) {
				let guarded = false;
				let cur = node.parent;
				while (cur) {
					if (
						ts.isFunctionLike(cur) ||
						ts.isIfStatement(cur) ||
						ts.isConditionalExpression(cur) ||
						ts.isTryStatement(cur)
					) {
						guarded = true;
						break;
					}
					cur = cur.parent;
				}
				if (!guarded) {
					fail(
						"I10",
						`${r} calls loadDotEnv() unconditionally at module top level (breaks CI when .env is absent)`,
					);
				}
			}
			ts.forEachChild(node, visitLive);
		};
		visitLive(sf);
		if (!hasLiveEnvGate) {
			fail(
				"I10",
				`${r} must gate execution behind an explicit process.env.DRAMATICER_*LIVE flag`,
			);
		}
	}

	checkWireCacheGate(ts);
	checkHotSuffixNonEvictionGate(ts);
	checkStoreCacheSafetyGate(ts);
	checkFrontendZeroReflowAndKeepAliveGate(ts, pkgAsts);
}

function unwrapAstExpr(expr, ts) {
	let cur = expr;
	while (
		cur &&
		(ts.isParenthesizedExpression(cur) ||
			ts.isAsExpression(cur) ||
			ts.isSatisfiesExpression(cur))
	) {
		cur = cur.expression;
	}
	return cur;
}

function astContainsIdentifier(rootNode, name, ts) {
	let found = false;
	const walkNode = (n) => {
		if (found || !n) return;
		if (ts.isIdentifier(n) && n.text === name) {
			found = true;
			return;
		}
		ts.forEachChild(n, walkNode);
	};
	walkNode(rootNode);
	return found;
}

function astContainsPropertyName(rootNode, propName, ts) {
	let found = false;
	const walkNode = (n) => {
		if (found || !n) return;
		if (
			(ts.isPropertyAccessExpression(n) && n.name.text === propName) ||
			(ts.isPropertyAssignment(n) &&
				(ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
				n.name.text === propName) ||
			(ts.isShorthandPropertyAssignment(n) && n.name.text === propName)
		) {
			found = true;
			return;
		}
		ts.forEachChild(n, walkNode);
	};
	walkNode(rootNode);
	return found;
}

function isStringComparisonWith(expr, propChain, expectedValue, ts) {
	const checkBin = (n) => {
		if (!ts.isBinaryExpression(n)) return false;
		const op = n.operatorToken.kind;
		if (
			op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
			op !== ts.SyntaxKind.EqualsEqualsToken
		) {
			return false;
		}
		const left = unwrapAstExpr(n.left, ts);
		const right = unwrapAstExpr(n.right, ts);
		const matchesVal = (e) => ts.isStringLiteral(e) && e.text === expectedValue;
		const matchesProp = (e) => {
			if (propChain.length === 1) {
				return ts.isIdentifier(e) && e.text === propChain[0];
			}
			if (propChain.length === 2 && ts.isPropertyAccessExpression(e)) {
				return (
					e.name.text === propChain[1] &&
					ts.isIdentifier(unwrapAstExpr(e.expression, ts)) &&
					unwrapAstExpr(e.expression, ts).text === propChain[0]
				);
			}
			return false;
		};
		return (
			(matchesProp(left) && matchesVal(right)) ||
			(matchesVal(left) && matchesProp(right))
		);
	};
	let found = false;
	const walkNode = (n) => {
		if (found || !n) return;
		if (checkBin(n)) {
			found = true;
			return;
		}
		ts.forEachChild(n, walkNode);
	};
	walkNode(expr);
	return found;
}

function findFunctionByName(sf, fnName, ts) {
	let found = null;
	const walkNode = (n) => {
		if (found || !n) return;
		if (ts.isFunctionDeclaration(n) && n.name?.text === fnName) {
			found = n;
			return;
		}
		if (
			ts.isVariableDeclaration(n) &&
			ts.isIdentifier(n.name) &&
			n.name.text === fnName &&
			n.initializer &&
			(ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
		) {
			found = n.initializer;
			return;
		}
		ts.forEachChild(n, walkNode);
	};
	walkNode(sf);
	return found;
}

function checkWireCacheGate(ts) {
	const breakpointsFile = join(CORE_SRC, "llm", "breakpoints.ts");
	if (existsSync(breakpointsFile)) {
		const text = readFileSync(breakpointsFile, "utf8");
		const sf = ts.createSourceFile(
			breakpointsFile,
			text,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS,
		);

		const applyFn = findFunctionByName(sf, "applyCacheBreakpointsToPayload", ts);
		if (!applyFn || !applyFn.body) {
			fail("G4", "llm/breakpoints.ts must export applyCacheBreakpointsToPayload");
		} else {
			if (
				astContainsPropertyName(applyFn.body, "bp1MessageIndex", ts) ||
				astContainsPropertyName(applyFn.body, "bp3MessageIndex", ts)
			) {
				fail(
					"G4",
					"llm/breakpoints.ts applyCacheBreakpointsToPayload must not use pre-collapse bp1MessageIndex/bp3MessageIndex",
				);
			}

			let openRouterBranch = null;
			const findOpenRouterIf = (n) => {
				if (openRouterBranch || !n) return;
				if (
					ts.isIfStatement(n) &&
					isStringComparisonWith(n.expression, ["mode"], "openrouter-anthropic", ts)
				) {
					openRouterBranch = n.thenStatement;
					return;
				}
				ts.forEachChild(n, findOpenRouterIf);
			};
			findOpenRouterIf(applyFn.body);

			if (!openRouterBranch) {
				fail(
					"G4",
					"llm/breakpoints.ts applyCacheBreakpointsToPayload missing openrouter-anthropic branch",
				);
			} else {
				let hasLeadingSysLoop = false;
				let usesColdNonSysCount = false;
				let usesHistoryNonSysCount = false;
				let hasBlindFallbackBpAdd = false;

				const isPostCollapseCountGuard = (cond) =>
					astContainsPropertyName(cond, "coldNonSysCount", ts) ||
					astContainsPropertyName(cond, "historyNonSysCount", ts) ||
					astContainsIdentifier(cond, "leadingSysCount", ts);

				const hasPostCollapseElseAncestor = (node) => {
					let cur = node;
					while (cur && cur !== openRouterBranch) {
						const p = cur.parent;
						if (
							p &&
							ts.isIfStatement(p) &&
							p.elseStatement === cur &&
							isPostCollapseCountGuard(p.expression)
						) {
							return true;
						}
						cur = p;
					}
					return false;
				};

				const visitOr = (n) => {
					if (
						(ts.isWhileStatement(n) || ts.isForStatement(n)) &&
						astContainsPropertyName(n, "role", ts) &&
						(text.slice(n.pos, n.end).includes('"system"') ||
							text.slice(n.pos, n.end).includes("'system'"))
					) {
						hasLeadingSysLoop = true;
					}
					if (ts.isPropertyAccessExpression(n)) {
						if (n.name.text === "coldNonSysCount") usesColdNonSysCount = true;
						if (n.name.text === "historyNonSysCount") usesHistoryNonSysCount = true;
					}
					if (
						ts.isCallExpression(n) &&
						ts.isPropertyAccessExpression(n.expression) &&
						n.expression.name.text === "add" &&
						n.arguments[0]
					) {
						const arg = unwrapAstExpr(n.arguments[0], ts);
						if (
							ts.isPropertyAccessExpression(arg) &&
							(arg.name.text === "bp1Index" || arg.name.text === "bp3Index")
						) {
							if (!hasPostCollapseElseAncestor(n)) {
								hasBlindFallbackBpAdd = true;
							}
						}
					}
					ts.forEachChild(n, visitOr);
				};
				visitOr(openRouterBranch);

				if (!hasLeadingSysLoop || !usesColdNonSysCount || !usesHistoryNonSysCount) {
					fail(
						"G4",
						"llm/breakpoints.ts openrouter-anthropic must compute breakpoints post-collapse using leading system count and coldNonSysCount/historyNonSysCount",
					);
				}
				if (hasBlindFallbackBpAdd) {
					fail(
						"G4",
						"llm/breakpoints.ts openrouter-anthropic must not fall back to pre-collapse bp1Index/bp3Index without post-collapse guards",
					);
				}
			}
		}

		const prepFn = findFunctionByName(sf, "prepareBreakpointMessages", ts);
		if (!prepFn || !prepFn.body) {
			fail("G4", "llm/breakpoints.ts must export prepareBreakpointMessages");
		} else {
			let openRouterMergedWithNone = false;
			const visitPrep = (n) => {
				if (
					ts.isIfStatement(n) &&
					isStringComparisonWith(n.expression, ["mode"], "openrouter-anthropic", ts) &&
					isStringComparisonWith(n.expression, ["mode"], "none", ts)
				) {
					openRouterMergedWithNone = true;
				}
				ts.forEachChild(n, visitPrep);
			};
			visitPrep(prepFn.body);
			if (openRouterMergedWithNone) {
				fail(
					"G4",
					"llm/breakpoints.ts prepareBreakpointMessages must not route openrouter-anthropic through mode === 'none' early return",
				);
			}

			const pushHotFn = findFunctionByName(prepFn.body, "pushHotSuffix", ts);
			if (!pushHotFn || !pushHotFn.body) {
				fail("G4", "llm/breakpoints.ts prepareBreakpointMessages missing pushHotSuffix");
			} else {
				let buffersPendingSystem = false;
				let hasMergeUserGuard = false;
				let pushesUserInSystemBranch = false;
				let mergesCtxBeforeUserContent = false;
				let pushesRawHotMsgOnUser = false;

				const isUserRoleObjLiteral = (expr) => {
					const e = unwrapAstExpr(expr, ts);
					if (!e || !ts.isObjectLiteralExpression(e)) return false;
					return e.properties.some(
						(p) =>
							ts.isPropertyAssignment(p) &&
							(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
							p.name.text === "role" &&
							ts.isStringLiteral(unwrapAstExpr(p.initializer, ts)) &&
							unwrapAstExpr(p.initializer, ts).text === "user",
					);
				};

				const isInsideSystemRoleBranch = (node) => {
					let cur = node.parent;
					while (cur && cur !== pushHotFn.body) {
						if (
							ts.isIfStatement(cur) &&
							isStringComparisonWith(cur.expression, ["msg", "role"], "system", ts)
						) {
							return true;
						}
						cur = cur.parent;
					}
					return false;
				};

				const visitHot = (n) => {
					if (
						ts.isCallExpression(n) &&
						ts.isPropertyAccessExpression(n.expression) &&
						ts.isIdentifier(n.expression.expression) &&
						n.expression.expression.text === "pendingSystem" &&
						n.expression.name.text === "push"
					) {
						buffersPendingSystem = true;
					}
					if (
						ts.isIfStatement(n) &&
						astContainsPropertyName(n.expression, "role", ts) &&
						(text.slice(n.expression.pos, n.expression.end).includes('"user"') ||
							text.slice(n.expression.pos, n.expression.end).includes("'user'")) &&
						astContainsIdentifier(n.thenStatement, "target", ts) &&
						astContainsPropertyName(n.thenStatement, "content", ts)
					) {
						hasMergeUserGuard = true;
					}
					if (
						ts.isCallExpression(n) &&
						ts.isPropertyAccessExpression(n.expression) &&
						ts.isIdentifier(n.expression.expression) &&
						n.expression.expression.text === "target" &&
						n.expression.name.text === "push" &&
						n.arguments[0]
					) {
						const arg = unwrapAstExpr(n.arguments[0], ts);
						if (isUserRoleObjLiteral(arg) && isInsideSystemRoleBranch(n)) {
							pushesUserInSystemBranch = true;
						}
						if (ts.isIdentifier(arg) && arg.text === "msg") {
							let cur = n.parent;
							while (cur && cur !== pushHotFn.body) {
								if (
									ts.isIfStatement(cur) &&
									isStringComparisonWith(cur.expression, ["msg", "role"], "user", ts) &&
									cur.thenStatement.pos <= n.pos &&
									n.end <= cur.thenStatement.end
								) {
									pushesRawHotMsgOnUser = true;
								}
								cur = cur.parent;
							}
						}
					}
					if (
						ts.isTemplateExpression(n) &&
						n.templateSpans.length >= 2 &&
						astContainsIdentifier(n.templateSpans[0].expression, "ctx", ts) &&
						astContainsPropertyName(n.templateSpans[1].expression, "content", ts)
					) {
						mergesCtxBeforeUserContent = true;
					}
					ts.forEachChild(n, visitHot);
				};
				visitHot(pushHotFn.body);

				if (
					!buffersPendingSystem ||
					!hasMergeUserGuard ||
					pushesUserInSystemBranch ||
					pushesRawHotMsgOnUser ||
					!mergesCtxBeforeUserContent
				) {
					fail(
						"G4",
						"llm/breakpoints.ts pushHotSuffix must buffer system context before player input and merge user messages without emitting a second role:'user' after player input",
					);
				}
			}
		}

		const wireTestFile = join(root, "packages", "core", "test", "wire-cache-reality.test.ts");
		if (!existsSync(wireTestFile)) {
			fail("G4", "packages/core/test/wire-cache-reality.test.ts must exist to verify wire-level cache and BP1 invariants");
		} else {
			const wtText = readFileSync(wireTestFile, "utf8");
			if (
				!wtText.includes("applyCacheBreakpointsToPayload") ||
				!wtText.includes("cache_control") ||
				!(wtText.includes("coldPrefix") || wtText.includes("bp1"))
			) {
				fail(
					"G4",
					"packages/core/test/wire-cache-reality.test.ts must assert payload cache_control and BP1 invariants",
				);
			}
		}
	}

	const sceneArchiveFile = join(CORE_SRC, "background", "scene-archive-job.ts");
	if (existsSync(sceneArchiveFile)) {
		const text = readFileSync(sceneArchiveFile, "utf8");
		const sf = ts.createSourceFile(
			sceneArchiveFile,
			text,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS,
		);
		let callsUpsertEntityProfile = false;
		let mutatesEntityProfilesSql = false;
		let callsAppendNotebookVersion = false;
		const checkSql = (raw) => {
			const norm = raw.replace(/\s+/g, " ");
			if (
				/\b(UPDATE|INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO)\s+entity_profiles\b/i.test(
					norm,
				)
			) {
				mutatesEntityProfilesSql = true;
			}
		};
		const visitSa = (n) => {
			if (
				ts.isCallExpression(n) &&
				ts.isPropertyAccessExpression(n.expression)
			) {
				if (n.expression.name.text === "upsertEntityProfile") {
					callsUpsertEntityProfile = true;
				}
				if (n.expression.name.text === "appendNotebookVersion") {
					callsAppendNotebookVersion = true;
				}
			}
			if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
				checkSql(n.text);
			} else if (ts.isTemplateExpression(n)) {
				const joined = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join(" ");
				checkSql(joined);
			}
			ts.forEachChild(n, visitSa);
		};
		visitSa(sf);
		if (callsUpsertEntityProfile || mutatesEntityProfilesSql) {
			fail(
				"G4",
				"background/scene-archive-job.ts must not overwrite entity_profiles publicProfile/deepProfile (preserve BP1 immutability)",
			);
		}
		if (!callsAppendNotebookVersion) {
			fail(
				"G4",
				"background/scene-archive-job.ts must write dynamic reputation/reality to branch-anchored notebook_versions via appendNotebookVersion",
			);
		}
	}
}

function checkHotSuffixNonEvictionGate(ts) {
	const compilerFile = join(CORE_SRC, "context", "compiler.ts");
	if (existsSync(compilerFile)) {
		const text = readFileSync(compilerFile, "utf8");
		const sf = ts.createSourceFile(
			compilerFile,
			text,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS,
		);
		const compileFn = findFunctionByName(sf, "compileTurnContext", ts);
		const hasSoftCapFn = findFunctionByName(sf, "resolveHotSuffixSlotSoftCap", ts) !== null;
		const hasTruncateFn = findFunctionByName(sf, "truncateTextToTokenBudget", ts) !== null;
		if (!compileFn || !compileFn.body) {
			fail("G4", "context/compiler.ts must export compileTurnContext");
		} else {
			let assignsTrailingPlayerFromHistory = false;
			let hotBudgetIfNode = null;
			let pushesTrailingPlayerPos = -1;
			let hasSoftCapTruncateInBudget = false;
			let hasProportionalSubBudget = false;

			const visitComp = (n) => {
				if (
					ts.isBinaryExpression(n) &&
					n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
					ts.isIdentifier(n.left) &&
					n.left.text === "trailingPlayerMessage" &&
					ts.isObjectLiteralExpression(unwrapAstExpr(n.right, ts))
				) {
					assignsTrailingPlayerFromHistory = true;
				}
				if (
					ts.isIfStatement(n) &&
					astContainsPropertyName(n.expression, "hotSuffixBudgetTokens", ts) &&
					!hotBudgetIfNode
				) {
					hotBudgetIfNode = n;
					if (
						astContainsIdentifier(n.thenStatement, "resolveHotSuffixSlotSoftCap", ts) &&
						astContainsIdentifier(n.thenStatement, "truncateEntry", ts)
					) {
						hasSoftCapTruncateInBudget = true;
					}
					if (
						astContainsIdentifier(n.thenStatement, "availableForNonForced", ts) &&
						astContainsIdentifier(n.thenStatement, "totalReducible", ts) &&
						astContainsIdentifier(n.thenStatement, "truncateEntry", ts)
					) {
						hasProportionalSubBudget = true;
					}
				}
				if (
					ts.isCallExpression(n) &&
					ts.isPropertyAccessExpression(n.expression) &&
					ts.isIdentifier(n.expression.expression) &&
					n.expression.expression.text === "hotSuffixEntries" &&
					n.expression.name.text === "push" &&
					astContainsIdentifier(n, "trailingPlayerMessage", ts)
				) {
					pushesTrailingPlayerPos = n.pos;
				}
				ts.forEachChild(n, visitComp);
			};
			visitComp(compileFn.body);

			if (
				!assignsTrailingPlayerFromHistory ||
				!hotBudgetIfNode ||
				pushesTrailingPlayerPos <= hotBudgetIfNode.end
			) {
				fail(
					"G4",
					"context/compiler.ts must separate trailing current-turn player input from historyBlocks and append it to hotSuffix tail after budget eviction",
				);
			}
			if (!hasSoftCapFn || !hasTruncateFn || !hasSoftCapTruncateInBudget || !hasProportionalSubBudget) {
				fail(
					"G4",
					"context/compiler.ts must implement proportional slot sub-budgeting and intra-slot truncation rather than purely binary whole-slot eviction",
				);
			}
		}
	}

	const providersFile = join(CORE_SRC, "chat", "providers.ts");
	if (existsSync(providersFile)) {
		const text = readFileSync(providersFile, "utf8");
		const sf = ts.createSourceFile(
			providersFile,
			text,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS,
		);
		const memProviderFn = findFunctionByName(sf, "createMemorySlotProvider", ts);
		if (!memProviderFn || !memProviderFn.body) {
			fail("G4", "chat/providers.ts must export createMemorySlotProvider");
		} else {
			let tracksHistoryIds = false;
			let passesExcludeNodeIds = false;
			let filtersHitsWithHistoryIds = false;

			const visitProv = (n) => {
				if (
					ts.isIdentifier(n) &&
					(n.text === "historyNodeIds" || n.text === "excludeNodeIds")
				) {
					tracksHistoryIds = true;
				}
				if (
					ts.isCallExpression(n) &&
					ts.isIdentifier(n.expression) &&
					n.expression.text === "retrieveMemory" &&
					n.arguments[0] &&
					astContainsPropertyName(n.arguments[0], "excludeNodeIds", ts)
				) {
					passesExcludeNodeIds = true;
				}
				if (
					ts.isCallExpression(n) &&
					ts.isPropertyAccessExpression(n.expression) &&
					ts.isIdentifier(n.expression.expression) &&
					(n.expression.expression.text === "historyNodeIds" ||
						n.expression.expression.text === "excludeNodeIds") &&
					n.expression.name.text === "has"
				) {
					let cur = n.parent;
					while (cur && cur !== memProviderFn.body) {
						if (ts.isForOfStatement(cur) || ts.isForStatement(cur)) {
							if (astContainsPropertyName(n.arguments[0], "nodeId", ts)) {
								filtersHitsWithHistoryIds = true;
							}
							break;
						}
						cur = cur.parent;
					}
				}
				ts.forEachChild(n, visitProv);
			};
			visitProv(memProviderFn.body);

			if (!tracksHistoryIds || (!passesExcludeNodeIds && !filtersHitsWithHistoryIds)) {
				fail(
					"G4",
					"chat/providers.ts createMemorySlotProvider must exclude historyBlocks nodes (historyNodeIds/excludeNodeIds) to prevent re-injection",
				);
			}
		}
	}
}

function checkStoreCacheSafetyGate(ts) {
	const delegatesFile = join(CORE_SRC, "store", "story-store-delegates.ts");
	if (existsSync(delegatesFile)) {
		const text = readFileSync(delegatesFile, "utf8");
		const sf = ts.createSourceFile(
			delegatesFile,
			text,
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TS,
		);

		let hasMutatingRegexHeuristic = false;
		let hasExplicitMutatingSet = false;
		let clearsCacheViaExplicitSet = false;

		const visitDel = (n) => {
			if (
				ts.isVariableDeclaration(n) &&
				ts.isIdentifier(n.name) &&
				n.name.text === "MUTATING_METHOD_RE"
			) {
				hasMutatingRegexHeuristic = true;
			}
			if (
				ts.isVariableDeclaration(n) &&
				ts.isIdentifier(n.name) &&
				n.name.text === "MUTATING_STORE_METHODS" &&
				n.initializer
			) {
				const init = unwrapAstExpr(n.initializer, ts);
				if (
					ts.isNewExpression(init) &&
					ts.isIdentifier(init.expression) &&
					init.expression.text === "Set" &&
					init.arguments?.[0] &&
					ts.isArrayLiteralExpression(init.arguments[0]) &&
					init.arguments[0].elements.length > 0
				) {
					hasExplicitMutatingSet = true;
				}
			}
			if (
				ts.isIfStatement(n) &&
				ts.isCallExpression(unwrapAstExpr(n.expression, ts))
			) {
				const condCall = unwrapAstExpr(n.expression, ts);
				if (
					ts.isPropertyAccessExpression(condCall.expression) &&
					ts.isIdentifier(condCall.expression.expression) &&
					condCall.expression.expression.text === "MUTATING_STORE_METHODS" &&
					condCall.expression.name.text === "has" &&
					astContainsPropertyName(n.thenStatement, "clear", ts)
				) {
					clearsCacheViaExplicitSet = true;
				}
				if (
					ts.isPropertyAccessExpression(condCall.expression) &&
					condCall.expression.name.text === "test" &&
					astContainsPropertyName(n.thenStatement, "clear", ts)
				) {
					hasMutatingRegexHeuristic = true;
				}
			}
			ts.forEachChild(n, visitDel);
		};
		visitDel(sf);

		if (hasMutatingRegexHeuristic || !hasExplicitMutatingSet || !clearsCacheViaExplicitSet) {
			fail(
				"G5",
				"store/story-store-delegates.ts must use explicit MUTATING_STORE_METHODS Set (not regex heuristic) to invalidate read-scope cache",
			);
		}

		const scopeFn = findFunctionByName(sf, "runWithStoreReadScope", ts);
		if (!scopeFn || !scopeFn.body) {
			fail("G5", "store/story-store-delegates.ts missing runWithStoreReadScope");
		} else {
			let checksThenable = false;
			let throwsOnThenable = false;
			const visitScope = (n) => {
				if (
					ts.isCallExpression(n) &&
					ts.isIdentifier(n.expression) &&
					n.expression.text === "isThenable"
				) {
					checksThenable = true;
				}
				if (
					ts.isIfStatement(n) &&
					(astContainsIdentifier(n.expression, "isThenable", ts) ||
						astContainsPropertyName(n.expression, "then", ts))
				) {
					checksThenable = true;
					let hasThrow = false;
					const findThrow = (sub) => {
						if (hasThrow || !sub) return;
						if (ts.isThrowStatement(sub)) {
							hasThrow = true;
							return;
						}
						ts.forEachChild(sub, findThrow);
					};
					findThrow(n.thenStatement);
					if (hasThrow) throwsOnThenable = true;
				}
				ts.forEachChild(n, visitScope);
			};
			visitScope(scopeFn.body);
			if (!checksThenable || !throwsOnThenable) {
				fail(
					"G5",
					"store/story-store-delegates.ts runWithStoreReadScope must reject returned Promises/thenables synchronously",
				);
			}
		}

		const safetyTestFile = join(root, "packages", "core", "test", "wave-a2-store-safety.test.ts");
		if (!existsSync(safetyTestFile)) {
			fail(
				"G5",
				"packages/core/test/wave-a2-store-safety.test.ts must exist to verify exhaustive mutating-method cache invalidation",
			);
		} else {
			const stText = readFileSync(safetyTestFile, "utf8");
			if (!stText.includes("MUTATING_STORE_METHODS") || !stText.includes("withReadScope")) {
				fail(
					"G5",
					"packages/core/test/wave-a2-store-safety.test.ts must cover MUTATING_STORE_METHODS and withReadScope",
				);
			}
		}
	}

	// AST scan across core/src (especially chat/turn-cache.ts): forbid async/await inside withReadScope.
	const coreFilesForReadScope = walk(CORE_SRC, isSource);
	for (const full of coreFilesForReadScope) {
		const r = rel(full);
		if (
			r === "packages/core/src/store/story-store.ts" ||
			r === "packages/core/src/store/story-store-delegates.ts"
		) {
			continue;
		}
		const text = readFileSync(full, "utf8");
		if (!text.includes("withReadScope") && !text.includes("runWithStoreReadScope")) {
			continue;
		}
		const sf = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		const asyncFnNames = new Set();
		const collectAsyncDecls = (n) => {
			const mods = ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined;
			const isAsync = mods?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
			if (isAsync) {
				if (ts.isFunctionDeclaration(n) && n.name) asyncFnNames.add(n.name.text);
				if (
					(ts.isArrowFunction(n) || ts.isFunctionExpression(n)) &&
					n.parent &&
					ts.isVariableDeclaration(n.parent) &&
					ts.isIdentifier(n.parent.name)
				) {
					asyncFnNames.add(n.parent.name.text);
				}
			}
			ts.forEachChild(n, collectAsyncDecls);
		};
		collectAsyncDecls(sf);

		const containsAwaitShallow = (node) => {
			let found = false;
			const walkBody = (sub) => {
				if (found || !sub) return;
				if (ts.isAwaitExpression(sub)) {
					found = true;
					return;
				}
				if (
					sub !== node &&
					(ts.isFunctionDeclaration(sub) ||
						ts.isArrowFunction(sub) ||
						ts.isFunctionExpression(sub))
				) {
					return;
				}
				ts.forEachChild(sub, walkBody);
			};
			walkBody(node);
			return found;
		};

		const visitReadScopeCalls = (n) => {
			if (ts.isCallExpression(n)) {
				let cb = null;
				if (
					ts.isPropertyAccessExpression(n.expression) &&
					n.expression.name.text === "withReadScope"
				) {
					cb = n.arguments[0] ?? null;
				} else if (
					ts.isIdentifier(n.expression) &&
					n.expression.text === "withReadScope"
				) {
					cb = n.arguments[0] ?? null;
				} else if (
					ts.isIdentifier(n.expression) &&
					n.expression.text === "runWithStoreReadScope"
				) {
					cb = n.arguments[1] ?? null;
				}
				if (cb) {
					const unwrapped = unwrapAstExpr(cb, ts);
					if (
						unwrapped &&
						(ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped))
					) {
						const mods = ts.canHaveModifiers(unwrapped)
							? ts.getModifiers(unwrapped)
							: undefined;
						const isAsync =
							mods?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false;
						if (isAsync || containsAwaitShallow(unwrapped.body)) {
							fail(
								"G5",
								`${r} must not wrap async functions or await inside withReadScope(...)`,
							);
						}
					} else if (unwrapped && ts.isIdentifier(unwrapped) && asyncFnNames.has(unwrapped.text)) {
						fail(
							"G5",
							`${r} must not pass async function "${unwrapped.text}" to withReadScope(...)`,
						);
					}
				}
			}
			ts.forEachChild(n, visitReadScopeCalls);
		};
		visitReadScopeCalls(sf);
	}
}

function checkFrontendZeroReflowAndKeepAliveGate(ts, pkgAsts) {
	const isWebPackagePresent =
		existsSync(join(root, "pnpm-workspace.yaml")) ||
		existsSync(join(root, "packages", "web", "package.json"));

	// X1 + X2: 泛化覆盖 shell / features / lib 全部焦点约束模块，缺失即失败（绝不静默跳过）。
	const FOCUS_TRAP_BASENAME_RE = /^(?:useModalFocusTrap|modal-focus-trap)\.[cm]?[jt]sx?$/;
	let checkedFocusTrapFiles = 0;
	let checkedFocusTrapFns = 0;
	for (const { r, sf } of pkgAsts) {
		if (!WEB_UI_LAYER_RE.test(r) || isTestRel(r)) continue;
		const base = r.split("/").pop() ?? "";
		const trapFn = findFunctionByName(sf, "useModalFocusTrap", ts);
		if (!FOCUS_TRAP_BASENAME_RE.test(base) && !trapFn) continue;
		checkedFocusTrapFiles += 1;
		if (astContainsIdentifier(sf, "MutationObserver", ts)) {
			fail(
				"G7",
				`${r} must not attach MutationObserver (streaming zero-reflow)`,
			);
		}
		if (trapFn && trapFn.body) {
			checkedFocusTrapFns += 1;
			let accessesDocBody = false;
			let callsLayoutInMountPath = false;
			const LAYOUT_HELPERS = new Set([
				"getClientRects",
				"isVisible",
				"topRegisteredModal",
				"topFallbackModal",
				"focusables",
			]);
			const isInsideListenerCallback = (node) => {
				let cur = node.parent;
				while (cur && cur !== trapFn.body) {
					if (
						(ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) &&
						!(
							cur.parent &&
							ts.isCallExpression(cur.parent) &&
							ts.isIdentifier(cur.parent.expression) &&
							cur.parent.expression.text === "useEffect"
						)
					) {
						return true;
					}
					cur = cur.parent;
				}
				return false;
			};
			const visitTrap = (n) => {
				if (
					ts.isPropertyAccessExpression(n) &&
					ts.isIdentifier(unwrapAstExpr(n.expression, ts)) &&
					unwrapAstExpr(n.expression, ts).text === "document" &&
					n.name.text === "body"
				) {
					accessesDocBody = true;
				}
				if (ts.isCallExpression(n)) {
					const calleeName = ts.isIdentifier(n.expression)
						? n.expression.text
						: ts.isPropertyAccessExpression(n.expression)
							? n.expression.name.text
							: null;
					if (
						calleeName &&
						LAYOUT_HELPERS.has(calleeName) &&
						!isInsideListenerCallback(n)
					) {
						callsLayoutInMountPath = true;
					}
				}
				ts.forEachChild(n, visitTrap);
			};
			visitTrap(trapFn.body);
			if (accessesDocBody || callsLayoutInMountPath) {
				fail(
					"G7",
					`${r} must not observe document.body or call getClientRects() outside user Tab keydown handler`,
				);
			}
		}
	}

	if (isWebPackagePresent) {
		const neutralTrap = join(root, "packages", "web", "src", "lib", "modal-focus-trap.ts");
		if (!existsSync(neutralTrap)) {
			fail(
				"G7",
				"missing required focus-trap module: packages/web/src/lib/modal-focus-trap.ts",
			);
		}
		if (checkedFocusTrapFiles < 1 || checkedFocusTrapFns < 1) {
			fail(
				"G7",
				`focus-trap zero-reflow gate checked too few targets (files=${checkedFocusTrapFiles}, fns=${checkedFocusTrapFns}; required >= 1)`,
			);
		}
	}

	const GLOBAL_LISTENER_TARGETS = new Set(["window", "document", "globalThis", "self"]);
	const hasEarlyActiveReturn = (stmtList, limitPos) => {
		for (const stmt of stmtList) {
			if (stmt.pos >= limitPos) break;
			if (
				ts.isIfStatement(stmt) &&
				astContainsIdentifier(stmt.expression, "active", ts)
			) {
				let returnsInThen = false;
				const checkRet = (s) => {
					if (returnsInThen || !s) return;
					if (ts.isReturnStatement(s)) {
						returnsInThen = true;
						return;
					}
					ts.forEachChild(s, checkRet);
				};
				checkRet(stmt.thenStatement);
				if (returnsInThen) return true;
			}
		}
		return false;
	};

	const isEffectGatedOnActive = (addListenerCall, effectBody, ts) => {
		if (ts.isBlock(effectBody) && hasEarlyActiveReturn(effectBody.statements, addListenerCall.pos)) {
			return true;
		}
		let cur = addListenerCall.parent;
		while (cur && cur !== effectBody) {
			if (
				ts.isIfStatement(cur) &&
				astContainsIdentifier(cur.expression, "active", ts) &&
				cur.thenStatement.pos <= addListenerCall.pos &&
				addListenerCall.end <= cur.thenStatement.end
			) {
				return true;
			}
			cur = cur.parent;
		}
		return false;
	};

	// X1 + X2: 按 glob 覆盖 shell / features / lib 组件，必备保活目标缺失或被检文件数为 0 时一律判红。
	const REQUIRED_KEEP_ALIVE_SHELL_FILES = [
		"packages/web/src/shell/NextPlayTopbar.tsx",
		"packages/web/src/shell/NextFloorList.tsx",
		"packages/web/src/shell/NextPlayComposer.tsx",
		"packages/web/src/shell/NextShellRoot.tsx",
	];
	const isKeepAliveTarget = (r) => {
		if (!WEB_UI_LAYER_RE.test(r) || isTestRel(r)) return false;
		const base = r.split("/").pop() ?? "";
		if (
			(r.startsWith(SHELL_PREFIX) || r.startsWith("packages/web/src/features/")) &&
			(r.endsWith(".tsx") || /^use[A-Z].*\.[cm]?[jt]sx?$/.test(base))
		) {
			return true;
		}
		if (r.startsWith("packages/web/src/lib/") && r.endsWith(".tsx")) {
			return true;
		}
		return false;
	};

	if (isWebPackagePresent) {
		const overlayStackFile = join(root, "packages", "web", "src", "lib", "overlay-stack.tsx");
		if (!existsSync(overlayStackFile)) {
			fail(
				"G7",
				"missing required keep-alive overlay module: packages/web/src/lib/overlay-stack.tsx",
			);
		}
		for (const relTarget of REQUIRED_KEEP_ALIVE_SHELL_FILES) {
			const expected = join(root, relTarget);
			if (!existsSync(expected)) {
				fail("G7", `missing required keep-alive target: ${relTarget}`);
			}
		}
	}

	let checkedKeepAliveFiles = 0;
	for (const { r, sf } of pkgAsts) {
		if (!isKeepAliveTarget(r)) continue;
		checkedKeepAliveFiles += 1;
		const visitComp = (n) => {
			if (
				ts.isCallExpression(n) &&
				ts.isPropertyAccessExpression(n.expression) &&
				n.expression.name.text === "addEventListener" &&
				ts.isIdentifier(unwrapAstExpr(n.expression.expression, ts)) &&
				GLOBAL_LISTENER_TARGETS.has(unwrapAstExpr(n.expression.expression, ts).text)
			) {
				let effectBody = null;
				let cur = n.parent;
				while (cur) {
					if (
						(ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) &&
						cur.parent &&
						ts.isCallExpression(cur.parent) &&
						((ts.isIdentifier(cur.parent.expression) &&
							cur.parent.expression.text === "useEffect") ||
							(ts.isPropertyAccessExpression(cur.parent.expression) &&
								cur.parent.expression.name.text === "useEffect"))
					) {
						effectBody = cur.body;
						break;
					}
					cur = cur.parent;
				}
				if (!effectBody || !isEffectGatedOnActive(n, effectBody, ts)) {
					fail(
						"G7",
						`${r} must gate global addEventListener on active inside useEffect`,
					);
				}
			}
			ts.forEachChild(n, visitComp);
		};
		visitComp(sf);
	}

	if (isWebPackagePresent && checkedKeepAliveFiles < 1) {
		fail(
			"G7",
			`keep-alive global listener gate checked 0 files (required >= 1 across web/src/{shell,features,lib})`,
		);
	}

	const swFile = join(root, "packages", "web", "public", "sw.js");
	if (isWebPackagePresent && !existsSync(swFile)) {
		fail("G7", "missing required service worker target: packages/web/public/sw.js");
	}
	if (existsSync(swFile)) {
		const text = readFileSync(swFile, "utf8");
		const sf = ts.createSourceFile(swFile, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
		const swFns = new Map();
		const collectSwFns = (n) => {
			if (ts.isFunctionDeclaration(n) && n.name && n.body) {
				swFns.set(n.name.text, n.body);
			} else if (
				ts.isVariableDeclaration(n) &&
				ts.isIdentifier(n.name) &&
				n.initializer &&
				(ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))
			) {
				swFns.set(n.name.text, n.initializer.body);
			}
			ts.forEachChild(n, collectSwFns);
		};
		collectSwFns(sf);

		const collectSwMimeSignals = (rootNode, visited = new Set()) => {
			const sig = {
				hasOk: false,
				hasContentType: false,
				hasHtmlRejection: false,
				hasJsMime: false,
				hasCssMime: false,
			};
			const isNegatedOrReturnsFalse = (node) => {
				let cur = node.parent;
				while (cur && cur !== rootNode) {
					if (
						ts.isPrefixUnaryExpression(cur) &&
						cur.operator === ts.SyntaxKind.ExclamationToken
					) {
						return true;
					}
					if (ts.isIfStatement(cur) && cur.expression.pos <= node.pos && node.end <= cur.expression.end) {
						let returnsFalse = false;
						const scanRet = (s) => {
							if (returnsFalse || !s) return;
							if (
								ts.isReturnStatement(s) &&
								s.expression &&
								s.expression.kind === ts.SyntaxKind.FalseKeyword
							) {
								returnsFalse = true;
								return;
							}
							ts.forEachChild(s, scanRet);
						};
						scanRet(cur.thenStatement);
						if (returnsFalse) return true;
					}
					cur = cur.parent;
				}
				return false;
			};
			const walkSig = (n) => {
				if (!n) return;
				if (ts.isPropertyAccessExpression(n) && n.name.text === "ok") {
					sig.hasOk = true;
				}
				if (ts.isStringLiteralLike(n)) {
					const val = n.text.toLowerCase();
					if (val === "content-type") sig.hasContentType = true;
					if (val.includes("text/html") && isNegatedOrReturnsFalse(n)) {
						sig.hasHtmlRejection = true;
					}
					if (val.includes("javascript")) sig.hasJsMime = true;
					if (val.includes("text/css")) sig.hasCssMime = true;
				}
				if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
					const fnName = n.expression.text;
					const fnBody = swFns.get(fnName);
					if (fnBody && !visited.has(fnName)) {
						visited.add(fnName);
						const sub = collectSwMimeSignals(fnBody, visited);
						sig.hasOk ||= sub.hasOk;
						sig.hasContentType ||= sub.hasContentType;
						sig.hasHtmlRejection ||= sub.hasHtmlRejection;
						sig.hasJsMime ||= sub.hasJsMime;
						sig.hasCssMime ||= sub.hasCssMime;
					}
				}
				ts.forEachChild(n, walkSig);
			};
			walkSig(rootNode);
			return sig;
		};

		const isPutCall = (n) => {
			if (!ts.isCallExpression(n)) return false;
			if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "put") {
				return true;
			}
			if (
				ts.isElementAccessExpression(n.expression) &&
				n.expression.argumentExpression &&
				ts.isStringLiteralLike(n.expression.argumentExpression) &&
				n.expression.argumentExpression.text === "put"
			) {
				return true;
			}
			return false;
		};

		let cachePutCount = 0;
		let unguardedCachePut = false;
		const visitSw = (n) => {
			if (isPutCall(n)) {
				cachePutCount += 1;
				let guarded = false;
				let cur = n.parent;
				while (cur) {
					if (
						ts.isIfStatement(cur) &&
						cur.thenStatement.pos <= n.pos &&
						n.end <= cur.thenStatement.end
					) {
						const sig = collectSwMimeSignals(cur.expression);
						if (
							sig.hasOk &&
							sig.hasContentType &&
							sig.hasHtmlRejection &&
							sig.hasJsMime &&
							sig.hasCssMime
						) {
							guarded = true;
							break;
						}
					}
					cur = cur.parent;
				}
				if (!guarded) unguardedCachePut = true;
			}
			ts.forEachChild(n, visitSw);
		};
		visitSw(sf);

		if (cachePutCount === 0 || unguardedCachePut) {
			fail(
				"G7",
				"packages/web/public/sw.js must validate response.ok and MIME Content-Type (rejecting text/html, enforcing javascript/text/css) before every *.put()",
			);
		}
	}
}

// X2 自检棘轮：scripts/check-invariants.mjs 源码中旧壳路径字面量只降不升。
const selfGateFile = join(root, "scripts", "check-invariants.mjs");
if (existsSync(selfGateFile)) {
	const selfText = readFileSync(selfGateFile, "utf8");
	const v4Literals = selfText.match(/src\/v4\//g) ?? [];
	if (v4Literals.length > GATE_SRC_V4_LITERAL_CEILING) {
		fail(
			"X2",
			`scripts/check-invariants.mjs contains ${v4Literals.length} hardcoded v4 path literal(s) (ceiling ${GATE_SRC_V4_LITERAL_CEILING})`,
		);
	}
}

// 完整工作区（存在 pnpm-workspace.yaml）一律强制执行全量表分类与安全棘轮，任何被检文件/目录缺失直接判失败；
// 仅在无 pnpm-workspace.yaml 的局部合成测试夹具（.tmp-gate-*）中跳过跨包全仓扫描。
if (existsSync(join(root, "pnpm-workspace.yaml"))) {
	auditSqliteTableClassification(root, fail);
	const securityRatchet = checkSecurityRatchet(root);
	for (const failure of securityRatchet.failures) {
		fail("I18", failure);
	}
	const stVocabRatchet = checkStVocabRatchet(root);
	for (const failure of stVocabRatchet.failures) {
		fail("I15", failure);
	}
	const agentHygiene = checkAgentHygiene(root);
	for (const failure of agentHygiene.failures) {
		fail("AGY", failure);
	}
	const liveWiring = checkLiveWiring(root);
	for (const failure of liveWiring.failures) {
		fail("LIVE", failure);
	}
}

for (const w of warnings) console.warn(`warn: ${w}`);
if (failures.length) {
	console.error(`check-invariants: ${failures.length} violation(s)`);
	for (const f of failures) console.error(`  ${f}`);
	console.error("See AGENTS.md > 设计不变量. Do not weaken this script to make it pass; fix the code or write an ADR.");
	process.exit(1);
}
console.log("check-invariants: ok");