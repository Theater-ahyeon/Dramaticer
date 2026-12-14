import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function git(args, cwd = ROOT) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.error) throw result.error;
	return result;
}

function digest(content) {
	return createHash("sha256").update(content).digest("hex");
}

/** old 必须唯一出现；所有改写都由审计过的字面量替换产生。 */
export function mutateSource(source, mutation) {
	if (typeof mutation.old !== "string" || mutation.old.length === 0) {
		throw new Error("变异必须提供非空 old 文本");
	}
	if (typeof mutation.new !== "string") {
		throw new Error("变异必须提供 new 文本");
	}
	const parts = source.split(mutation.old);
	if (parts.length !== 2) {
		throw new Error(`old 文本必须恰好出现一次，实际出现 ${parts.length - 1} 次`);
	}
	return parts.join(mutation.new);
}

function cleanFile(root, file) {
	const result = git(["status", "--porcelain", "--", file], root);
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout.length === 0;
}

	function execute(command, cwd, timeoutMs, signal) {
	return new Promise((resolvePromise, reject) => {
		const env = { ...process.env };
		// 嵌套 node --test 会继承父 runner 的上下文标记，导致子进程不执行断言。
		delete env.NODE_TEST_CONTEXT;
		const child = spawn(command[0], command.slice(1), {
			cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let output = "";
		const collect = (chunk) => {
			output = (output + chunk.toString()).slice(-4000);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		let timedOut = false;
		const abort = () => child.kill("SIGKILL");
		signal?.addEventListener("abort", abort, { once: true });
		child.on("error", (error) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			reject(error);
		});
		child.on("close", (code, exitSignal) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			resolvePromise({ code, exitSignal, output, timedOut });
		});
	});
}

/**
 * 只允许改写干净且已跟踪的文件。finally 用 git checkout 还原，并比较 HEAD 字节哈希；
 * 还原失败会直接抛出，运行器停止后续变异。
 */
export async function runMutation({
	root = ROOT,
	mutation,
	command,
	timeoutMs = 120_000,
	signal,
}) {
	const path = resolve(root, mutation.file);
	const relative = mutation.file;
	const baseline = git(["show", `HEAD:${relative}`], root);
	if (baseline.status !== 0) throw new Error(baseline.stderr);
	if (!cleanFile(root, relative)) {
		throw new Error(`${relative} 存在未提交改动，拒绝应用变异`);
	}
	const original = readFileSync(path);
	if (digest(original) !== digest(baseline.stdout)) {
		throw new Error(`${relative} 与 HEAD 不一致，拒绝应用变异`);
	}
	const controller = new AbortController();
	const onInterrupt = () => controller.abort();
	process.once("SIGINT", onInterrupt);
	process.once("SIGTERM", onInterrupt);
	let result;
	try {
		writeFileSync(
			path,
			mutateSource(original.toString("utf8").replace(/\r\n/g, "\n"), mutation),
		);
		result = await execute(command, root, timeoutMs, controller.signal);
		if (result.timedOut || controller.signal.aborted) {
			throw new Error(`测试超时或被中断，不能计为 killed\n${result.output}`);
		}
		return {
			id: mutation.id,
			status: result.code === 0 ? "survived" : "killed",
			exitCode: result.code,
			output: result.code === 0 ? "" : result.output,
		};
	} finally {
		try {
			const restored = git(["checkout", "--", relative], root);
			if (restored.status !== 0) throw new Error(restored.stderr);
			if (digest(readFileSync(path)) !== digest(baseline.stdout)) {
				throw new Error("还原后的字节哈希与 HEAD 不一致");
			}
			if (!cleanFile(root, relative)) {
				throw new Error("还原后文件仍然存在改动");
			}
		} finally {
			process.removeListener("SIGINT", onInterrupt);
			process.removeListener("SIGTERM", onInterrupt);
		}
	}
}

function score(results) {
	const killed = results.filter((entry) => entry.status === "killed").length;
	const survived = results.filter((entry) => entry.status === "survived");
	return {
		total: results.length,
		killed,
		survived,
		score: results.length === 0 ? 0 : Math.round((killed / results.length) * 10000) / 100,
	};
}

function printModule(name, results) {
	const summary = score(results);
	console.log(`\n${name}: ${summary.killed}/${summary.total} killed, ${summary.survived.length} survived, score ${summary.score}%`);
	for (const entry of results) {
		console.log(`  ${entry.status.padEnd(8)} ${entry.id}`);
		if (entry.status === "survived") console.log(`    rationale: ${entry.rationale ?? "待处理"}`);
	}
}

export async function runSuite(config, options = {}) {
	const root = options.root ?? ROOT;
	const results = [];
	for (const module of config.modules) {
		const baseline = await execute(module.command, root, module.timeoutMs ?? 120_000);
		if (baseline.code !== 0 || baseline.timedOut) {
			throw new Error(`基线测试失败：${module.name}\n${baseline.output}`);
		}
		const moduleResults = [];
		for (const mutation of module.mutations) {
			const entry = await runMutation({
				root,
				mutation,
				command: module.command,
				timeoutMs: module.timeoutMs ?? 120_000,
				signal: options.signal,
			});
			moduleResults.push({ ...entry, rationale: mutation.rationale });
			process.stdout.write(`${entry.status === "killed" ? "K" : "S"} ${module.name}/${entry.id}\n`);
		}
		printModule(module.name, moduleResults);
		results.push({ name: module.name, ...score(moduleResults), mutations: moduleResults });
	}
	const total = results.reduce((sum, entry) => sum + entry.total, 0);
	const killed = results.reduce((sum, entry) => sum + entry.killed, 0);
	console.log(`\nTOTAL: ${killed}/${total} killed, score ${Math.round((killed / total) * 10000) / 100}%`);
	return results;
}

async function main() {
	const args = process.argv.slice(2);
	const configPath = resolve(
		args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--module") ?? "scripts/mutation-suites.json",
	);
	const config = JSON.parse(readFileSync(configPath, "utf8"));
	const moduleIndex = args.indexOf("--module");
	if (moduleIndex !== -1) {
		const name = args[moduleIndex + 1];
		config.modules = config.modules.filter((module) => module.name === name);
		if (config.modules.length !== 1) throw new Error(`未知模块：${name}`);
	}
	await runSuite(config);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	await main();
}
