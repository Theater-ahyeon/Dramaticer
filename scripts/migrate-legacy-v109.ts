import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	type MigrateLegacyResult,
	migrateLegacyDatabase,
} from "./legacy-v109/migrate.js";

export { migrateLegacyDatabase } from "./legacy-v109/migrate.js";
export type {
	MigrateLegacyOptions,
	MigrateLegacyResult,
} from "./legacy-v109/migrate.js";

export interface MigrationCliArgs {
	readonly input: string;
	readonly output: string;
	readonly embeddingDimensions?: number;
	readonly mediaDir?: string;
	readonly sourceMediaDir?: string;
}

export function parseMigrationCliArgs(args: readonly string[]): MigrationCliArgs {
	const values = new Map<string, string>();
	for (let index = 0; index < args.length; index += 2) {
		const flag = args[index];
		const value = args[index + 1];
		if (value === undefined || value.startsWith("--")) {
			throw new Error(`参数 ${String(flag)} 缺少值`);
		}
		values.set(flag, value);
	}
	for (const flag of values.keys()) {
		if (!["--input", "--output", "--embedding-dimensions", "--media-dir", "--source-media-dir"].includes(flag)) {
			throw new Error(`未知参数：${flag}`);
		}
	}
	const input = values.get("--input");
	const output = values.get("--output");
	if (input === undefined || output === undefined) {
		throw new Error("必须提供 --input 与 --output");
	}
	const dimensions = values.get("--embedding-dimensions");
	const embeddingDimensions = dimensions === undefined ? undefined : Number(dimensions);
	if (embeddingDimensions !== undefined && (!Number.isInteger(embeddingDimensions) || embeddingDimensions < 1)) {
		throw new Error("--embedding-dimensions 必须是正整数");
	}
	return {
		input,
		output,
		embeddingDimensions,
		mediaDir: values.get("--media-dir"),
		sourceMediaDir: values.get("--source-media-dir"),
	};
}

export function runMigrationCli(args: readonly string[]): MigrateLegacyResult {
	const options = parseMigrationCliArgs(args);
	return migrateLegacyDatabase(resolve(options.input), resolve(options.output), options);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const result = runMigrationCli(process.argv.slice(2));
	process.stdout.write(`${JSON.stringify(result)}\n`);
}
