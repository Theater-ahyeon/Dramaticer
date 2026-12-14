import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mutateSource, runMutation } from "./mutation-run.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const file = "scripts/fixtures/mutation-run/target.mjs";
const command = [process.execPath, "--test", "scripts/fixtures/mutation-run/target.test.mjs"];
const hash = () => createHash("sha256").update(readFileSync(resolve(root, file))).digest("hex");

test("运行器杀死改变公开行为的精确变异，并还原文件", async () => {
	const before = hash();
	const result = await runMutation({
		root,
		mutation: { id: "less-than", file, old: "n < 2", new: "n <= 2" },
		command,
	});
	assert.equal(result.status, "killed");
	assert.match(result.output, /边界 2/);
	assert.equal(hash(), before);
});

test("运行器保留等价变异，并还原文件", async () => {
	const before = hash();
	const result = await runMutation({
		root,
		mutation: { id: "unused-name", file, old: "UNUSED_LIMIT", new: "UNUSED_BOUNDARY" },
		command,
	});
	assert.equal(result.status, "survived");
	assert.equal(hash(), before);
});

test("模糊匹配与缺失匹配直接拒绝，不接触文件", () => {
	const source = readFileSync(resolve(root, file), "utf8");
	const before = hash();
	assert.throws(() => mutateSource(source, { old: "n", new: "x" }), /恰好出现一次，实际出现 7 次/);
	assert.throws(() => mutateSource(source, { old: "missing", new: "x" }), /恰好出现一次，实际出现 0 次/);
	assert.equal(hash(), before);
});
