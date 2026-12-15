import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-legacy-refusal-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function writeWebRoot(dir: string): string {
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	return webRoot;
}

function writeDocsRoot(dir: string): string {
	const docsRoot = join(dir, "docs");
	mkdirSync(docsRoot, { recursive: true });
	writeFileSync(join(docsRoot, "DESIGN.md"), "# 合成测试文档\n");
	return docsRoot;
}

function treeEntries(root: string): string[] {
	const entries: string[] = [];
	const visit = (relativePath: string): void => {
		const absolutePath = join(root, relativePath);
		for (const entry of readdirSync(absolutePath, { withFileTypes: true })) {
			const entryPath = join(relativePath, entry.name);
			entries.push(`${entry.isDirectory() ? "d" : "f"}:${entryPath}`);
			if (entry.isDirectory()) visit(entryPath);
		}
	};
	visit("");
	return entries.sort();
}

function sha256(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("旧库拒开时对数据目录零写入", () => {
	it("旧库拒开前不生成沙箱资产、不改写目录或旧库", async () => {
		const dir = tempDir();
		const dbPath = join(dir, "dramaticer.db");
		const database = new DatabaseSync(dbPath);
		database.exec("PRAGMA user_version = 109");
		database.close();
		const mediaDir = join(dir, "images");
		mkdirSync(mediaDir, { recursive: true });
		writeFileSync(join(mediaDir, "cover.png"), "synthetic-cover");
		const webRoot = writeWebRoot(dir);
		const docsRoot = writeDocsRoot(dir);
		const beforeEntries = treeEntries(dir);
		const beforeHash = sha256(dbPath);

		await expect(
			startServer({
				dbPath,
				mediaDir,
				webRoot,
				docsRoot,
				host: "127.0.0.1",
				port: 0,
				password: null,
				log: () => {},
			}),
		).rejects.toThrow("检测到旧版数据库");

		expect(existsSync(join(mediaDir, "sandbox-assets"))).toBe(false);
		expect(treeEntries(dir)).toEqual(beforeEntries);
		expect(sha256(dbPath)).toBe(beforeHash);
	});

	it("新库正常启动后生成沙箱资产并可关闭", async () => {
		const dir = tempDir();
		const mediaDir = join(dir, "images");
		mkdirSync(mediaDir, { recursive: true });
		const running = await startServer({
			dbPath: join(dir, "dramaticer.db"),
			mediaDir,
			webRoot: writeWebRoot(dir),
			docsRoot: writeDocsRoot(dir),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		try {
			expect(existsSync(join(mediaDir, "sandbox-assets"))).toBe(true);
			const response = await fetch(`${running.origin}/api/health`);
			expect(response.status).toBe(200);
		} finally {
			await running.close();
		}
	});
});
