import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
	evaluateR6ContradictionGate,
	evaluateR6InstrumentGate,
} from "../dist/evalset/gates.js";

const args = process.argv.slice(2);
const instrumentIndex = args.indexOf("--instrument");
assert.ok(instrumentIndex >= 0, "缺少 --instrument <G0 JSON>");
const instrumentPath = args[instrumentIndex + 1];
assert.ok(instrumentPath, "--instrument 需要文件路径");
const instrument = JSON.parse(await readFile(instrumentPath, "utf8"));
const g0 = evaluateR6InstrumentGate(instrument.gateInput);
const comparePaths = [];
	for (let index = 0; index < args.length; index += 1) {
		if (args[index] === "--compare") {
			const value = args[index + 1];
			assert.ok(value, "--compare 需要文件路径");
			comparePaths.push(value);
			index += 1;
		}
	}
if (!args.includes("--g0-only")) {
	assert.ok(comparePaths.length > 0, "至少需要一个 --compare <JSON>");
}
const reports = await Promise.all(
		comparePaths.map(async (file) => JSON.parse(await readFile(file, "utf8"))),
	);
const modes = ["fast", "plan", "deep"];
const results = modes.map((mode) => {
		const candidates = reports.flatMap((report) =>
			report.candidates.filter((candidate) => candidate.mode === mode),
		);
		assert.equal(candidates.length, reports.length, `${mode} 缺少故事结果`);
		const input = candidates.reduce(
			(total, candidate) => ({
				consistent: total.consistent + candidate.probes.consistent,
				contradictory: total.contradictory + candidate.probes.contradicted,
				undecidable: total.undecidable + candidate.probes.unknown,
				failed: total.failed + candidate.probes.failed,
			}),
			{ consistent: 0, contradictory: 0, undecidable: 0, failed: 0 },
		);
		return { mode, ...evaluateR6ContradictionGate(input) };
	});
	const output = {
		g0,
		contradiction: args.includes("--g0-only") ? [] : results,
	};
	console.log(JSON.stringify(output, null, 2));
	process.exitCode =
		g0.status === "pass" &&
		(args.includes("--g0-only") ||
			results.every((result) => result.status === "pass"))
			? 0
			: 1;
