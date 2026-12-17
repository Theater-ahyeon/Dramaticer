#!/usr/bin/env node
/**
 * 本地私有 ST 角色卡基准（D11 / I2 / I10）：
 * 仅在本机针对私有语料目录离线运行，绝不输出任何卡名、文件名、SHA 或原文片段，
 * 只统计并输出聚合通过率与脱敏错误类别计数。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
	StoryStore,
	deriveCanonicalProseView,
} from "../packages/core/dist/index.js";
import {
	importCardContent,
	parseCharacterCardFile,
	registerStCompatCoreHooks,
	renderCharacterPrompt,
} from "../packages/st-compat/dist/index.js";

function parseCliArgs(argv) {
	const out = {
		dir:
			process.env.DRAMATICER_ST_BENCH_DIR ??
			path.join(process.cwd(), ["eval", "private"].join("-"), "st-cards"),
		minPassRate: 95,
	};
	for (let i = 0; i < argv.length; i += 1) {
		if (argv[i] === "--dir" && argv[i + 1]) {
			out.dir = path.resolve(argv[++i]);
		} else if (argv[i] === "--min-pass-rate" && argv[i + 1]) {
			out.minPassRate = Number(argv[++i]);
		}
	}
	return out;
}

function collectCorpusFiles(rootDir) {
	const manifestPath = path.join(rootDir, "manifest.json");
	if (existsSync(manifestPath)) {
		const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		const entries = Array.isArray(manifest)
			? manifest
			: Array.isArray(manifest?.cards)
				? manifest.cards
				: [];
		return entries
			.map((entry) =>
				typeof entry === "string"
					? path.resolve(rootDir, entry)
					: typeof entry?.file === "string"
						? path.resolve(rootDir, entry.file)
						: null,
			)
			.filter((p) => p !== null && existsSync(p));
	}
	const files = [];
	const walk = (dir) => {
		for (const ent of readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, ent.name);
			if (ent.isDirectory()) walk(full);
			else if (/\.(png|json|charx)$/i.test(ent.name)) files.push(full);
		}
	};
	walk(rootDir);
	return files;
}

function classifyError(error) {
	const msg = error instanceof Error ? error.message : String(error);
	if (/png|chunk|chara|ccv3/i.test(msg)) return "png_metadata_missing_or_corrupt";
	if (/json|unexpected token|parse/i.test(msg)) return "invalid_json_payload";
	if (/charx|zip/i.test(msg)) return "invalid_charx_archive";
	if (/sqlite|constraint|trigger/i.test(msg)) return "store_constraint_error";
	return "other_import_error";
}

// 保持原基准的开场 HTML 统计口径。只识别文本特征，不执行卡片脚本。
function hasOpeningHtml(raw) {
	const text = raw.trim();
	if (/<!doctype|<html|<script|<style/i.test(text)) return true;
	if (text.startsWith("<") && text.endsWith(">")) return true;
	for (const match of text.matchAll(/```[ \t]*html[ \t]*\r?\n([\s\S]*?)```/gi)) {
		if (match[1].trim()) return true;
	}
	return false;
}

async function main() {
	const { dir, minPassRate } = parseCliArgs(process.argv.slice(2));
	if (!existsSync(dir)) {
		console.error(
			JSON.stringify(
				{
					ok: false,
					reason: "corpus_dir_missing",
					hint: "Pass --dir <path> or set DRAMATICER_ST_BENCH_DIR",
				},
				null,
				2,
			),
		);
		process.exit(1);
	}
	registerStCompatCoreHooks();
	const files = collectCorpusFiles(dir);
	let passed = 0;
	let failed = 0;
	let heavyCardCount = 0;
	let withWorldbookCount = 0;
	const byExt = {};
	const errorBuckets = {};
	const startedAt = Date.now();

	for (let idx = 0; idx < files.length; idx += 1) {
		const filePath = files[idx];
		const ext = path.extname(filePath).toLowerCase() || ".unknown";
		byExt[ext] = (byExt[ext] ?? 0) + 1;
		const store = StoryStore.open(":memory:");
		try {
			const card = await parseCharacterCardFile(filePath);
			const story = store.createStory({ title: `bench-${idx}` });
			importCardContent(store, story.id, { card });
			const prompt = renderCharacterPrompt(card);
			if (typeof prompt !== "string") {
				throw new Error("renderCharacterPrompt did not return string");
			}
			const firstMes = card.firstMessage ?? "";
			const prose = deriveCanonicalProseView(firstMes);
			if (typeof prose !== "string") {
				throw new Error("deriveCanonicalProseView failed");
			}
			if (hasOpeningHtml(firstMes)) {
				heavyCardCount += 1;
			}
			if (card.characterBook !== null) {
				withWorldbookCount += 1;
			}
			passed += 1;
		} catch (error) {
			failed += 1;
			const bucket = classifyError(error);
			errorBuckets[bucket] = (errorBuckets[bucket] ?? 0) + 1;
		} finally {
			store.close();
		}
	}

	const total = files.length;
	const passRate = total === 0 ? 0 : Number(((passed / total) * 100).toFixed(2));
	const ok = total > 0 && passRate >= minPassRate;
	console.log(
		JSON.stringify(
			{
				ok,
				total,
				passed,
				failed,
				passRatePercent: passRate,
				thresholdPercent: minPassRate,
				heavyCardCount,
				withWorldbookCount,
				byExt,
				errorBuckets,
				durationMs: Date.now() - startedAt,
			},
			null,
			2,
		),
	);
	if (!ok) process.exit(1);
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});
