// 门禁棘轮（G1/G2/G3/G10）的红灯验收测试：每个违规用例都必须把门禁打红，
// 合法演进（破环、合法新依赖、注册常量）必须保持绿。夹具建在仓库内 /.tmp-gate-*
// （已被 .gitignore 忽略），跑完即清理；git 集成用例在夹具里自建独立仓库。
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(repoRoot, "scripts", "check-invariants.mjs");
const tmpDirs: string[] = [];

const BEFORE: Record<string, string> = {
	"entity.ts": "export interface Entity { id: string }\n",
	"json.ts": "export type Json = string | number;\n",
	"blocks/a.ts":
		'import type { Entity } from "../entity.js";\nexport interface A { e: Entity }\nexport const a = 1;\n',
	"blocks/b.ts": "export const b = 2;\n",
	"blocks/index.ts": 'export { a, type A } from "./a.js";\nexport { b } from "./b.js";\n',
	"structured/s.ts": 'import { a } from "../blocks/index.js";\nexport const s = a;\n',
	"memory/m.ts": 'import { s } from "../structured/s.js";\nexport const m = s;\nexport type M = typeof m;\n',
	"store/db.ts": 'import type { Entity } from "../entity.js";\nexport const db = 1;\n',
	"chat/turn.ts": 'import { m } from "../memory/m.js";\nexport const t = m;\n',
	"plugins/bus.ts":
		'export const HOOK = CORE_BUS_EVENTS.FLOOR_ADDED;\nexport function emitDemo(surface: { emit(n: unknown): void }) { surface.emit(HOOK); }\n',
	"index.ts": 'export { a } from "./blocks/index.js";\n',
};

const CYCLE_FILE = 'import type { M } from "../memory/m.js";\nexport type C = M;\n';

function makeFixture(files: Record<string, string>): string {
	const dir = mkdtempSync(join(repoRoot, ".tmp-gate-"));
	tmpDirs.push(dir);
	for (const [rel, content] of Object.entries(files)) put(dir, rel, content);
	return dir;
}
function put(dir: string, rel: string, content: string) {
	const p = join(dir, "packages", "core", "src", rel);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, content);
}
function drop(dir: string, rel: string) {
	rmSync(join(dir, "packages", "core", "src", rel), { force: true });
}
function runGate(
	cwd: string,
	args: string[] = [],
): Promise<{ status: number | null; out: string }> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(process.execPath, [SCRIPT, ...args], {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			out += chunk;
		});
		child.stderr.on("data", (chunk: string) => {
			out += chunk;
		});
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error(`check-invariants timed out after 120000ms\n${out}`));
		}, 120_000);
		child.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolvePromise({ status, out });
		});
	});
}
async function lockBaseline(dir: string) {
	const r = await runGate(dir, ["--write-baseline", join(dir, "baseline.json")]);
	expect(r.status, r.out).toBe(0);
	return join(dir, "baseline.json");
}
function gated(dir: string) {
	return runGate(dir, ["--baseline", join(dir, "baseline.json")]);
}
function lines(n: number): string {
	return `${Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`;
}

afterAll(() => {
	for (const dir of tmpDirs) {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
});

describe("gate ratchets: green paths", () => {
	it("unchanged fixture with locked baseline passes", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		const r = await gated(dir);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("check-invariants: ok");
	});

	it("registered constant bus namespace passes", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"plugins/bus.ts",
			'export const HOOK = CORE_BUS_EVENTS.FLOOR_ADDED;\nexport function emitDemo(s: { emit(n: unknown): void }, k: { service<T>(n: CoreBusServiceName): T | undefined }, svc: CoreBusServiceName) { s.emit(HOOK); s.emit(CORE_BUS_EVENTS.FLOOR_UPDATED); return k.service(svc); }\n',
		);
		const r = await gated(dir);
		expect(r.status, r.out).toBe(0);
	});

	it("legal new cross-layer dependency passes", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"chat/turn.ts",
			'import { m } from "../memory/m.js"; import { a } from "../blocks/index.js";\nexport const t = m + a;\n',
		);
		const r = await gated(dir);
		expect(r.status, r.out).toBe(0);
	});

	it("breaking locked cycles stays green (edge-subset monotonicity)", async () => {
		const dir = makeFixture({
			...BEFORE,
			"blocks/c.ts": CYCLE_FILE,
			"edits/e.ts": 'import { l } from "../ledger/l.js";\nexport const e = l;\n',
			"ledger/l.ts": 'import { e } from "../edits/e.js";\nexport const l = e;\n',
		});
		await lockBaseline(dir);
		expect((await gated(dir)).status).toBe(0);
		drop(dir, "edits/e.ts");
		drop(dir, "ledger/l.ts");
		const r1 = await gated(dir);
		expect(r1.status, r1.out).toBe(0);
		drop(dir, "blocks/c.ts");
		const r2 = await gated(dir);
		expect(r2.status, r2.out).toBe(0);
	});

	it("--write-baseline emits a version-1 snapshot usable as --baseline", async () => {
		const dir = makeFixture(BEFORE);
		const file = await lockBaseline(dir);
		const snap = JSON.parse(readFileSync(file, "utf8"));
		expect(snap.version).toBe(1);
		expect(snap.files["blocks/a.ts"]).toBeGreaterThan(0);
		expect((await gated(dir)).status).toBe(0);
	});
});

describe("G1: cycles, registration and layer order", () => {
	it("new subdomain cycle via import type through a barrel turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "blocks/c.ts", CYCLE_FILE);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G1]");
		expect(r.out).toContain("blocks -> memory");
	});

	it("new same-subdomain file-level cycle turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"blocks/a.ts",
			'import type { Entity } from "../entity.js";\nimport { b } from "./b.js";\nexport interface A { e: Entity }\nexport const a = 1 + b;\n',
		);
		put(dir, "blocks/b.ts", 'import { a } from "./a.js";\nexport const b = 2 + a;\n');
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G1]");
		expect(r.out).toContain("blocks/a.ts -> blocks/b.ts");
		expect(r.out).toContain("blocks/b.ts -> blocks/a.ts");
	});

	it("cycle through export * barrel is detected", async () => {
		const dir = makeFixture({
			...BEFORE,
			"blocks/index.ts": 'export * from "./a.js";\nexport * from "./b.js";\n',
		});
		await lockBaseline(dir);
		put(dir, "blocks/c.ts", CYCLE_FILE);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("blocks -> memory");
	});

	it("unregistered subdirectory and root file turn red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "rogue/r.ts", "export const r = 1;\n");
		put(dir, "extra.ts", "export const x = 1;\n");
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("unregistered core subdomain or root file: rogue");
		expect(r.out).toContain("unregistered core subdomain or root file: extra.ts");
	});

	it("new layer-order violation without a cycle turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "cli/c.ts", "export const c = 1;\n");
		put(dir, "blocks/o.ts", 'import { c } from "../cli/c.js";\nexport const o = c;\n');
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("new layer-order violation: blocks -> cli");
	});

	it("reverse import of the Facade index.ts turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"memory/m.ts",
			'import { s } from "../structured/s.js";\nimport { a } from "../index.js";\nexport const m = s + a;\nexport type M = typeof m;\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("memory -> index.ts");
	});
});

describe("G2: store reverse dependencies", () => {
	it("new store -> L2 dependency turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"store/db.ts",
			'import type { Entity } from "../entity.js";\nimport { m } from "../memory/m.js";\nexport const db = 1 + m;\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G2]");
		expect(r.out).toContain("store -> memory");
	});
});

describe("G3: file size, fragments and entropy ratchets", () => {
	it("new source file over 800 lines turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "chat/big.ts", lines(850));
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G3]");
		expect(r.out).toContain("chat/big.ts");
	});

	it("new source file between 600 and 800 lines only warns", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		// domain/ 是预登记的 L0 新目录：目录总量棘轮不约束基线中不存在的目录。
		put(dir, "domain/mid.ts", lines(700));
		const r = await gated(dir);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("700 lines > 600");
	});

	it("fragment naming turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "blocks/x-part2.ts", "export const x = 1;\n");
		put(dir, "blocks/y-misc.ts", "export const y = 1;\n");
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("fragment naming forbidden: blocks/x-part2.ts");
		expect(r.out).toContain("fragment naming forbidden: blocks/y-misc.ts");
	});

	it("giant file growth turns red, shrinking stays green", async () => {
		const dir = makeFixture({ ...BEFORE, "store/migrations.ts": lines(1100) });
		await lockBaseline(dir);
		put(dir, "store/migrations.ts", lines(1150));
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("giant file grew: store/migrations.ts");
		put(dir, "store/migrations.ts", lines(1050));
		const r2 = await gated(dir);
		expect(r2.status, r2.out).toBe(0);
	});

	it("directory total and type escape growth turn red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"memory/m.ts",
			'import { s } from "../structured/s.js";\nexport const m = s;\nexport type M = typeof m;\nexport const extra = {} as any;\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("type escapes grew: memory");
		expect(r.out).toContain("directory total grew: memory");
	});
});

describe("G10: dynamic import and bus namespace escapes", () => {
	it("new non-literal import() turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"chat/turn.ts",
			'import { m } from "../memory/m.js";\nexport const t = m;\nexport async function dyn(name: string) { return import("../memory/" + name); }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G10]");
		expect(r.out).toContain("dynamic import()");
	});

	it("new createRequire turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"chat/req.ts",
			'import { createRequire } from "node:module";\nexport const req = createRequire(import.meta.url);\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("createRequire");
	});

	it('unregistered service("ad-hoc") turns red', async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"plugins/bus.ts",
			'export const HOOK = CORE_BUS_EVENTS.FLOOR_ADDED;\nexport function emitDemo(surface: { emit(n: unknown): void }) { surface.emit(HOOK); }\nexport function adHoc(s: { service<T>(n: string): T | undefined }) { return s.service("ad-hoc"); }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G10]");
		expect(r.out).toContain('service("ad-hoc")');
	});

	it("new emit literal turns red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"plugins/bus.ts",
			'export const HOOK = CORE_BUS_EVENTS.FLOOR_ADDED;\nexport function emitDemo(surface: { emit(n: unknown): void }) { surface.emit(HOOK); surface.emit("ad-hoc-event"); }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain('emit("ad-hoc-event")');
	});

	it("arbitrary const, open string param, unapproved prop/element access, and as-cast escape turn red", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"plugins/bus.ts",
			[
				'const RAW = "ad-hoc";',
				"const OBJ = { ev: RAW };",
				"export function bad(s: { emit(n: unknown): void; service<T>(n: unknown): T | undefined }, openParam: string) {",
				"  s.emit(RAW);",
				"  s.emit(openParam);",
				'  s.emit("hack" as CoreBusEventName);',
				"  s.emit(OBJ.ev);",
				'  s.service(OBJ["ev"]);',
				"}",
			].join("\n"),
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("emit(RAW)");
		expect(r.out).toContain("emit(openParam)");
		expect(r.out).toContain("emit(<expr:AsExpression>)");
		expect(r.out).toContain("emit(<prop:ev>)");
		expect(r.out).toContain("service(<expr:ElementAccessExpression>)");
	});
});

describe("merge-base mode (real git history)", () => {
	it("committed and uncommitted violations are both caught against origin/main", async () => {
		const dir = makeFixture(BEFORE);
		const g = (args: string[]) =>
			execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
		g(["init", "-q", "-b", "main"]);
		g(["add", "-A"]);
		g([
			"-c",
			"user.name=gate",
			"-c",
			"user.email=gate@test.invalid",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"-qm",
			"base",
		]);
		g(["update-ref", "refs/remotes/origin/main", "HEAD"]);
		expect((await runGate(dir)).status).toBe(0);

		put(dir, "blocks/c.ts", CYCLE_FILE);
		const uncommitted = await runGate(dir);
		expect(uncommitted.status).toBe(1);
		expect(uncommitted.out).toContain("[G1]");

		g(["add", "-A"]);
		g([
			"-c",
			"user.name=gate",
			"-c",
			"user.email=gate@test.invalid",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"-qm",
			"mutation",
		]);
		const committed = await runGate(dir);
		expect(committed.status).toBe(1);
		expect(committed.out).toContain("blocks -> memory");
	}, 180_000);
});

describe("G6: I4 SQL & NodesPort signature checks", () => {
	it("rejects UPDATE nodes / INSERT OR REPLACE INTO nodes / DELETE FROM nodes in source SQL", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "store/bad-sql.ts", 'export const q = "INSERT OR REPLACE INTO nodes (id) VALUES (?)";\n');
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G6]");
		expect(r.out).toContain("INSERT OR REPLACE INTO nodes");
	});

	it("rejects updateRaw / deleteNode methods on NodesPort", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(dir, "domain/ports.ts", "export interface NodesPort { updateNodeRaw(id: string, raw: string): void; }\n");
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G6]");
		expect(r.out).toContain("updateNodeRaw");
	});

	it("rejects migrations missing nodes_no_delete trigger", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"store/migrations.ts",
			'export const M = `CREATE TABLE nodes (id TEXT); CREATE TRIGGER nodes_immutable BEFORE UPDATE ON nodes BEGIN SELECT RAISE(ABORT, "no"); END`;\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G6]");
		expect(r.out).toContain("nodes_no_delete");
	});
});

describe("G4: CompiledTurnIR single exit & cold/hot lore split", () => {
	it("rejects request.rewrite / rewriteRequest in plugins/kernel-surface.ts", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"plugins/kernel-surface.ts",
			'export class KernelSurface { async rewriteRequest(msgs: unknown[]) { return msgs; } }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G4]");
		expect(r.out).toContain("request.rewrite");
	});

	it("rejects raw LlmMessage object literal construction in chat/turn.ts", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"chat/turn.ts",
			'export function leak() { return { role: "system", content: "bypass" }; }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G4]");
		expect(r.out).toContain("LlmMessage");
	});

	it("rejects unsplit 'lore' placed before 'history' in chat/template.ts volatility order", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"chat/template.ts",
			'export const ORDER = { volatility: ["character", "lore", "history", "protocol"] };\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G4]");
		expect(r.out).toContain("lore_constant");
	});
});

describe("G8: I6 manual turnMode guard", () => {
	it("rejects programmatic updateStorySettings({ turnMode }) in core/chat or core/background", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		put(
			dir,
			"chat/auto-switch.ts",
			'export function switchMode(store: { updateStorySettings(id: string, u: { turnMode: string }): void }) { store.updateStorySettings("s1", { turnMode: "deep" }); }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G8]");
		expect(r.out).toContain("turnMode");
	});
});

function putPkg(dir: string, relPath: string, content: string) {
	const p = join(dir, relPath);
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, content);
}

describe("I18 allow-same-origin & I15 server st-compat boundary", () => {
	it("rejects allow-same-origin string/template literals in web/core/st-compat src while allowing comments", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		putPkg(
			dir,
			"packages/web/src/ok.ts",
			'// never add allow-same-origin here\nexport const SANDBOX = "allow-scripts";\n',
		);
		expect((await gated(dir)).status).toBe(0);

		putPkg(
			dir,
			"packages/web/src/bad.ts",
			'export const SANDBOX = "allow-scripts allow-same-origin";\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G10]");
		expect(r.out).toContain("allow-same-origin");
	});

	it("allows @dramaticer/st-compat in server.ts and rejects it in other server src files", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		putPkg(
			dir,
			"packages/server/src/server.ts",
			'import { createStCompatHostExtensions } from "@dramaticer/st-compat";\nexport const ext = createStCompatHostExtensions;\n',
		);
		expect((await gated(dir)).status).toBe(0);

		putPkg(
			dir,
			"packages/server/src/routes-leak.ts",
			'import { parsePresetJson } from "@dramaticer/st-compat";\nexport { parsePresetJson };\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[I15]");
		expect(r.out).toContain("packages/server/src/routes-leak.ts");
	});
});

describe("G9: protocol SSOT and static DTO ratchets", () => {
	it("passes when server, protocol, and web use @dramaticer/protocol types", async () => {
		const dir = makeFixture(BEFORE);
		putPkg(
			dir,
			"packages/protocol/src/demo.ts",
			'import type { Entity } from "@dramaticer/core";\nexport interface DemoView { readonly entity?: Entity; readonly ok: boolean }\n',
		);
		putPkg(
			dir,
			"packages/server/src/routes-demo.ts",
			'import type { DemoView } from "@dramaticer/protocol";\nfunction sendJson(_res: unknown, _code: number, _body: unknown) {}\nexport function handle(res: unknown) { const body: DemoView = { ok: true }; sendJson(res, 200, body); }\n',
		);
		putPkg(
			dir,
			"packages/web/src/api/demo.ts",
			'import type { DemoView } from "@dramaticer/protocol";\nexport type DemoApi = { load(): Promise<DemoView> };\n',
		);
		putPkg(
			dir,
			"packages/web/src/v4/Demo.tsx",
			'import type { DemoView } from "@dramaticer/protocol";\nexport function load(api: { get<T>(u: string): Promise<T> }) { return api.get<DemoView>("/api/demo"); }\n',
		);
		await lockBaseline(dir);
		expect((await gated(dir)).status).toBe(0);
	});

	it("rejects @dramaticer/core value import in protocol src and runtime import in protocol dist", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		putPkg(
			dir,
			"packages/protocol/src/bad.ts",
			'import { createStory } from "@dramaticer/core";\nexport const fn = createStory;\n',
		);
		const r1 = await gated(dir);
		expect(r1.status).toBe(1);
		expect(r1.out).toContain("[G9]");
		expect(r1.out).toContain("non-type import");

		putPkg(dir, "packages/protocol/src/bad.ts", "export const ok = true;\n");
		putPkg(
			dir,
			"packages/protocol/dist/bad.js",
			'import { createStory } from "@dramaticer/core";\nexport const fn = createStory;\n',
		);
		const r2 = await gated(dir);
		expect(r2.status).toBe(1);
		expect(r2.out).toContain("[G9]");
		expect(r2.out).toContain("runtime");
	});

	it("rejects untyped sendJson in server, inline DTO / core import in web/api, and inline API generic in web/v4", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		putPkg(
			dir,
			"packages/server/src/routes-untyped.ts",
			'function sendJson(_res: unknown, _code: number, _body: unknown) {}\nexport function bad(res: unknown) { sendJson(res, 200, { ok: true }); }\n',
		);
		putPkg(
			dir,
			"packages/web/src/api/bad.ts",
			'import type { Entity } from "@dramaticer/core";\nexport interface InlineDto { readonly e: Entity }\n',
		);
		putPkg(
			dir,
			"packages/web/src/v4/BadView.tsx",
			'interface LocalShape { readonly ok: boolean }\nexport function load(api: { get<T>(u: string): Promise<T>; post<T>(u: string, b: unknown): Promise<T> }) { return [api.get<{ x: string }>("/x"), api.post<LocalShape>("/y", {})]; }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("untyped sendJson body in server: packages/server/src/routes-untyped.ts");
		expect(r.out).toContain("@dramaticer/core import in web/api: packages/web/src/api/bad.ts");
		expect(r.out).toContain("inline DTO in web/api: packages/web/src/api/bad.ts");
		expect(r.out).toContain("inline API generic in web/v4: packages/web/src/v4/BadView.tsx");
	});
});

function logicLines(n: number): string {
	return `export function work(x: number): number {\n${Array.from({ length: Math.max(1, n - 2) }, (_, i) => `\tconst v${i} = x + ${i};`).join("\n")}\n\treturn x;\n}\n`;
}

describe("G3: server/web/st-compat 600-line ratchet & web/v4 createObjectURL guard", () => {
	it("rejects new >600-line logic files in server/web/st-compat while exempting baseline legacy files, pure data tables, and tests", async () => {
		const dir = makeFixture(BEFORE);
		putPkg(dir, "packages/server/src/legacy-big.ts", logicLines(650));
		await lockBaseline(dir);
		expect((await gated(dir)).status).toBe(0);

		// Pure static constant/data table >600 lines stays green.
		putPkg(dir, "packages/st-compat/src/pure-table.ts", lines(650));
		// Unit tests >600 lines stay green.
		putPkg(dir, "packages/web/src/v4/big.test.ts", logicLines(650));
		expect((await gated(dir)).status).toBe(0);

		// New >600-line logic files in server, web, and st-compat turn red.
		putPkg(dir, "packages/server/src/new-monolith.ts", logicLines(620));
		putPkg(dir, "packages/web/src/v4/NewPanel.tsx", logicLines(620));
		putPkg(dir, "packages/st-compat/src/new-shim.ts", logicLines(620));
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G3] new oversized source file: packages/server/src/new-monolith.ts");
		expect(r.out).toContain("[G3] new oversized source file: packages/web/src/v4/NewPanel.tsx");
		expect(r.out).toContain("[G3] new oversized source file: packages/st-compat/src/new-shim.ts");
	});

	it("forbids bare URL.createObjectURL in packages/web/src/v4 outside story-export.ts and TTS audio players", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);
		putPkg(
			dir,
			"packages/web/src/v4/story-export.ts",
			"export function dl(b: Blob) { return URL.createObjectURL(b); }\n",
		);
		putPkg(
			dir,
			"packages/web/src/v4/tts-player.ts",
			"export function play(b: Blob) { return URL.createObjectURL(b); }\n",
		);
		putPkg(
			dir,
			"packages/web/src/v4/TtsSettingsSection.tsx",
			"export function preview(b: Blob) { return URL.createObjectURL(b); }\n",
		);
		putPkg(
			dir,
			"packages/web/src/v4/OkComment.tsx",
			"// never call URL.createObjectURL directly here\nexport const OK = true;\n",
		);
		expect((await gated(dir)).status).toBe(0);

		putPkg(
			dir,
			"packages/web/src/v4/BadDownload.tsx",
			'export function leak(b: Blob) { const { createObjectURL } = URL; return [URL.createObjectURL(b), URL["createObjectURL"](b), createObjectURL(b)]; }\n',
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[G3]");
		expect(r.out).toContain("packages/web/src/v4/BadDownload.tsx");
		expect(r.out).toContain("story-export.ts");
	});
});

describe("I10: live test CI safety guard", () => {
	it("rejects live tests without a DRAMATICER_*LIVE gate or with unconditional top-level loadDotEnv", async () => {
		const dir = makeFixture(BEFORE);
		await lockBaseline(dir);

		putPkg(
			dir,
			"packages/visual-stage/test/good.live.test.ts",
			[
				'import { existsSync } from "node:fs";',
				'import { loadDotEnv } from "@dramaticer/core";',
				'const enabled = process.env.DRAMATICER_NOVELAI_LIVE === "1";',
				'if (enabled && existsSync(".env")) { loadDotEnv(".env"); }',
				"export const ok = enabled;",
				"",
			].join("\n"),
		);
		expect((await gated(dir)).status).toBe(0);

		putPkg(
			dir,
			"packages/visual-stage/test/bad.live.test.ts",
			[
				'import { loadDotEnv } from "@dramaticer/core";',
				'loadDotEnv(".env");',
				'export const key = process.env.NOVELAI_API_KEY ?? "";',
				"",
			].join("\n"),
		);
		const r = await gated(dir);
		expect(r.status).toBe(1);
		expect(r.out).toContain("[I10]");
		expect(r.out).toContain("packages/visual-stage/test/bad.live.test.ts");
		expect(r.out).toContain("loadDotEnv()");
		expect(r.out).toContain("DRAMATICER_*LIVE");
	});
});
