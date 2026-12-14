import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../packages/visual-stage/src/", import.meta.url));
const limit = 2500;
const files = [];

async function collect(directory) {
	for (const entry of await readdir(directory, { withFileTypes: true })) {
		const target = path.join(directory, entry.name);
		if (entry.isDirectory()) {
			await collect(target);
		} else if (entry.isFile() && entry.name.endsWith(".ts")) {
			const text = await readFile(target, "utf8");
			files.push({ file: path.relative(root, target).replaceAll("\\", "/"), lines: text.split("\n").length - 1 });
		}
	}
}

await collect(root);
files.sort((a, b) => a.file.localeCompare(b.file));
const total = files.reduce((sum, file) => sum + file.lines, 0);
for (const file of files) console.log(`${String(file.lines).padStart(5)} ${file.file}`);
console.log(`TOTAL ${total} / ${limit}`);
if (total > limit) {
	console.error(`visual-stage src 行数超限：${total} > ${limit}`);
	process.exitCode = 1;
}
