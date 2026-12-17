// ADR-0191 过渡合并组的集成验收：真实子进程执行门禁，合成仓库树不写仓库根产物。
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(repoRoot, "scripts", "check-invariants.mjs");
const GATE_MODULES = [
	"check-invariants.mjs",
	"sqlite-table-classification.mjs",
	"sqlite-table-classification.json",
	"check-agent-hygiene.mjs",
	"check-live-wiring.mjs",
	"check-security-ratchet.mjs",
	"check-st-vocab-ratchet.mjs",
];
const tmpDirs: string[] = [];

// 所有文件先进入基线，后续只替换等行数内容，避免 G3 目录增量干扰环与层序断言。
const BEFORE: Record<string, string> = {
	"store/merge-a.ts": "export const mergeA = 1;\n",
	"store/merge-d.ts": "export const mergeD = 1;\n",
	"store/reverse.ts": "export const reverse = 1;\n",
	"storage/merge-b.ts": "export const mergeB = 1;\n",
	"storage/merge-c.ts": "export const mergeC = 1;\n",
	"storage/file-a.ts": "export const fileA = 1;\n",
	"storage/file-b.ts": "export const fileB = 1;\n",
	"storage/real-a.ts": "export const realA = 1;\n",
	"storage/real-d.ts": "export const realD = 1;\n",
	"llm/real-b.ts": "export const realB = 1;\n",
	"llm/real-c.ts": "export const realC = 1;\n",
	"blocks/low.ts": "export const low = 1;\n",
	"cli/high.ts": "export const high = 1;\n",
	"memory/m.ts": "export const memory = 1;\n",
	"plugins/p.ts": "export const plugin = 1;\n",
};

const MERGE_PAIR = {
	"store/merge-a.ts": 'import { mergeB } from "../storage/merge-b.js"; export const mergeA = mergeB;\n',
	"storage/merge-c.ts": 'import { mergeD } from "../store/merge-d.js"; export const mergeC = mergeD;\n',
} satisfies Record<string, string>;

const FILE_CYCLE = {
	"storage/file-a.ts": 'import { fileB } from "./file-b.js"; export const fileA = fileB;\n',
	"storage/file-b.ts": 'import { fileA } from "./file-a.js"; export const fileB = fileA;\n',
} satisfies Record<string, string>;

const LAYER_REVERSE = {
	"blocks/low.ts": 'import { high } from "../cli/high.js"; export const low = high;\n',
} satisfies Record<string, string>;

const STORE_REVERSE = {
	"store/reverse.ts":
		'import { memory } from "../memory/m.js"; import { plugin } from "../plugins/p.js"; export const reverse = memory + plugin;\n',
} satisfies Record<string, string>;

function put(dir: string, files: Record<string, string>) {
	for (const [rel, content] of Object.entries(files)) {
		const path = join(dir, "packages", "core", "src", rel);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
}

function makeFixture(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-gate-merge-"));
	tmpDirs.push(dir);
	put(dir, BEFORE);
	return dir;
}

function runGate(
	cwd: string,
	script: string,
	args: string[],
): Promise<{ status: number | null; out: string }> {
	const { promise, resolve: resolvePromise, reject } = Promise.withResolvers<{
		status: number | null;
		out: string;
	}>();
	const child = spawn(process.execPath, [script, ...args], {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 120_000,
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
	child.on("error", reject);
	child.on("close", (status) => {
		resolvePromise({ status, out });
	});
	return promise;
}

async function lockBaseline(dir: string): Promise<string> {
	const baseline = join(dir, "baseline.json");
	const result = await runGate(dir, SCRIPT, ["--write-baseline", baseline]);
	expect(result.status, result.out).toBe(0);
	return baseline;
}

function makePreRelaxationGate(dir: string): string {
	const scriptsDir = join(dir, "scripts");
	// 旧规则副本也要加载同一份 TypeScript，夹具留在全仓扫描范围外。
	mkdirSync(join(dir, "node_modules"), { recursive: true });
	symlinkSync(join(repoRoot, "node_modules", "typescript"), join(dir, "node_modules", "typescript"), "junction");
	mkdirSync(scriptsDir, { recursive: true });
	for (const module of GATE_MODULES) {
		cpSync(join(repoRoot, "scripts", module), join(scriptsDir, module));
	}
	const source = readFileSync(SCRIPT, "utf8");
	const relaxedRule =
		'\tconst mergeOwner = (owner) =>\n\t\towner === "store" || owner === "storage" ? "storage" : owner;';
	const strictRule = "\tconst mergeOwner = (owner) => owner;";
	expect(source.split(relaxedRule)).toHaveLength(2);
	const script = join(scriptsDir, "check-invariants.mjs");
	writeFileSync(script, source.replace(relaxedRule, strictRule));
	return script;
}

function cycleLines(out: string, label: string): string[] {
	return out.split("\n").filter((line) => line.includes(label));
}

afterAll(() => {
	for (const dir of tmpDirs) {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
});

describe("ADR-0191 store/storage 过渡合并组", () => {
	it("store 与 storage 互相引用：旧规则报子域环，当前规则通过", async () => {
		const dir = makeFixture();
		const baseline = await lockBaseline(dir);
		put(dir, MERGE_PAIR);

		const strictScript = makePreRelaxationGate(dir);
		const strict = await runGate(dir, strictScript, ["--baseline", baseline]);
		expect(strict.status, strict.out).toBe(1);
		expect(cycleLines(strict.out, "new subdomain cycle edge"), strict.out).toEqual([
			"  [G1] new subdomain cycle edge: storage -> store",
			"  [G1] new subdomain cycle edge: store -> storage",
		]);

		const current = await runGate(dir, SCRIPT, ["--baseline", baseline]);
		expect(current.status, current.out).toBe(0);
		expect(current.out).toContain("check-invariants: ok");
	});

	it("storage 与 llm 形成真实子域环：当前规则报 G1", async () => {
		const dir = makeFixture();
		const baseline = await lockBaseline(dir);
		put(dir, {
			"storage/real-a.ts": 'import { realB } from "../llm/real-b.js"; export const realA = realB;\n',
			"llm/real-c.ts": 'import { realD } from "../storage/real-d.js"; export const realC = realD;\n',
		});

		const result = await runGate(dir, SCRIPT, ["--baseline", baseline]);
		expect(result.status, result.out).toBe(1);
		expect(cycleLines(result.out, "new subdomain cycle edge")).toEqual([
			"  [G1] new subdomain cycle edge: llm -> storage",
			"  [G1] new subdomain cycle edge: storage -> llm",
		]);
	});

	it("同一子域内两个文件互相 import：当前规则报文件级环", async () => {
		const dir = makeFixture();
		const baseline = await lockBaseline(dir);
		put(dir, FILE_CYCLE);

		const result = await runGate(dir, SCRIPT, ["--baseline", baseline]);
		expect(result.status, result.out).toBe(1);
		expect(cycleLines(result.out, "new file-level cycle edge")).toEqual([
			"  [G1] new file-level cycle edge: storage/file-a.ts -> storage/file-b.ts",
			"  [G1] new file-level cycle edge: storage/file-b.ts -> storage/file-a.ts",
		]);
	});

	it("低层引用高层：当前规则报层序反向", async () => {
		const dir = makeFixture();
		const baseline = await lockBaseline(dir);
		put(dir, LAYER_REVERSE);

		const result = await runGate(dir, SCRIPT, ["--baseline", baseline]);
		expect(result.status, result.out).toBe(1);
		expect(result.out).toContain("[G1] new layer-order violation: blocks -> cli");
	});

	it("store 引用 L2 与 L3：当前规则报 G2 反引", async () => {
		const dir = makeFixture();
		const baseline = await lockBaseline(dir);
		put(dir, STORE_REVERSE);

		const result = await runGate(dir, SCRIPT, ["--baseline", baseline]);
		expect(result.status, result.out).toBe(1);
		expect(result.out).toContain("[G2] new store reverse dependency: memory");
		expect(result.out).toContain("[G2] new store reverse dependency: plugins");
	});

	it("合并组与文件级环、层序反向、store 反引同夹具时互不干扰", async () => {
		const dir = makeFixture();
		const baseline = await lockBaseline(dir);
		put(dir, { ...MERGE_PAIR, ...FILE_CYCLE, ...LAYER_REVERSE, ...STORE_REVERSE });

		const result = await runGate(dir, SCRIPT, ["--baseline", baseline]);
		expect(result.status, result.out).toBe(1);
		expect(cycleLines(result.out, "new subdomain cycle edge")).toEqual([]);
		expect(cycleLines(result.out, "new file-level cycle edge")).toEqual([
			"  [G1] new file-level cycle edge: storage/file-a.ts -> storage/file-b.ts",
			"  [G1] new file-level cycle edge: storage/file-b.ts -> storage/file-a.ts",
		]);
		expect(result.out).toContain("[G1] new layer-order violation: blocks -> cli");
		expect(result.out).toContain("[G2] new store reverse dependency: memory");
		expect(result.out).toContain("[G2] new store reverse dependency: plugins");
	});
});
