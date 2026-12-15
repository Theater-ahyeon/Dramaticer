import { execFileSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	LEGACY_EMBEDDING_DIMENSIONS,
	LEGACY_VERSIONS,
	generateLegacyDatabase,
} from "../../../scripts/legacy-v109/generator.js";
import { fileSha256 } from "../../../scripts/legacy-v109/normalized-export.js";
import { StoryStore } from "../src/index.js";
import {
	isNodeSqliteAdapter,
	openSqliteDatabase,
} from "../src/store/sqlite-driver.js";
import type { TimelineNode } from "../src/timeline.js";

const tempDirs: string[] = [];
const CREATED_AT = "2026-01-15T08:00:00.000Z";
const CONTINUED_AT = "2026-01-15T09:00:00.000Z";

interface NodeRow {
	readonly id: string;
	readonly story_id: string;
	readonly parent_id: string | null;
	readonly role: string;
	readonly raw: string;
	readonly created_at: string;
}

function tempDir(): string {
	const directory = mkdtempSync(
		join(tmpdir(), "dramaticer-runtime-migration-"),
	);
	tempDirs.push(directory);
	return directory;
}

function runMigrationCli(
	input: string,
	output: string,
	extraArgs: readonly string[] = [],
): string {
	return execFileSync(
		process.execPath,
		[
			"--experimental-strip-types",
			"--experimental-transform-types",
			"--import",
			"./scripts/ts-loader.mjs",
			"./scripts/migrate-legacy-v109.ts",
			"--input",
			input,
			"--output",
			output,
			"--embedding-dimensions",
			String(LEGACY_EMBEDDING_DIMENSIONS),
			...extraArgs,
		],
		{ encoding: "utf8", cwd: process.cwd() },
	);
}

function readSourceNodes(path: string): NodeRow[] {
	const db = openSqliteDatabase(path, { readonly: true });
	try {
		return db
			.prepare(
				"SELECT id, story_id, parent_id, role, raw, created_at FROM nodes ORDER BY id",
			)
			.all() as NodeRow[];
	} finally {
		db.close();
	}
}

function toNodeRows(nodes: readonly TimelineNode[]): NodeRow[] {
	return nodes
		.map((node) => ({
			id: node.id,
			story_id: node.storyId,
			parent_id: node.parentId,
			role: node.role,
			raw: node.raw,
			created_at: node.createdAt,
		}))
		.sort((left, right) => left.id.localeCompare(right.id));
}

function readRuntimeNodes(store: StoryStore): NodeRow[] {
	return toNodeRows([
		...store.listStoryNodes("story-a"),
		...store.listStoryNodes("story-b"),
	]).sort((left, right) => left.id.localeCompare(right.id));
}

function addSideBranch(source: string): void {
	const db = openSqliteDatabase(source);
	try {
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
		).run(
			"node-a-side-user",
			"story-a",
			"node-a-assistant",
			"user",
			"我沿右侧楼梯上去。",
			CREATED_AT,
		);
	} finally {
		db.close();
	}
}

function mediaSnapshot(directory: string): Record<string, Buffer> {
	const files: Record<string, Buffer> = {};
	for (const name of ["cover.png", "nested/note.bin"]) {
		files[name] = readFileSync(join(directory, name));
	}
	return files;
}

afterEach(() => {
	for (const directory of tempDirs.splice(0)) {
		rmSync(directory, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 50,
		});
	}
});

describe.each(LEGACY_VERSIONS)(
	"v%i 真实 CLI 迁移后的现行存储回归",
	(version) => {
		it("保留正文与分支，并可在一支续写后持久化", () => {
			const sourceDir = tempDir();
			const source = join(sourceDir, `legacy-v${version}.sqlite`);
			generateLegacyDatabase(source, version, join(sourceDir, "images"));
			addSideBranch(source);
			const sourceHash = fileSha256(source);
			const sourceNodes = readSourceNodes(source);

			const outputDir = tempDir();
			const output = join(outputDir, "migrated.sqlite");
			const result = JSON.parse(runMigrationCli(source, output)) as {
				schemaVersion: number;
				sourceSha256: string;
			};
			expect(result.schemaVersion).toBe(1);
			expect(result.sourceSha256).toBe(sourceHash);
			expect(fileSha256(source)).toBe(sourceHash);

			const store = StoryStore.open(output, {
				embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
			});
			try {
				expect(store.getSchemaVersion()).toBe(1);
				expect(readRuntimeNodes(store)).toEqual(sourceNodes);
				expect(store.getNode("node-a-side-user")?.parentId).toBe(
					"node-a-assistant",
				);
				expect(store.getNode("node-a-branch-user")?.parentId).toBe(
					"node-a-assistant",
				);

				const continued = store.appendNode({
					id: `node-continued-v${version}`,
					storyId: "story-a",
					parentId: "node-a-side-user",
					role: "assistant",
					raw: "续写内容只追加到右侧分支。",
					createdAt: CONTINUED_AT,
				});
				expect(continued.parentId).toBe("node-a-side-user");
			} finally {
				store.close();
			}

			const reopened = StoryStore.open(output, {
				embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS,
			});
			try {
				const persisted = reopened.getNode(`node-continued-v${version}`);
				expect(persisted).toMatchObject({
					storyId: "story-a",
					parentId: "node-a-side-user",
					role: "assistant",
					raw: "续写内容只追加到右侧分支。",
					createdAt: CONTINUED_AT,
				});
				const originalNodes = readRuntimeNodes(reopened).filter(
					(node) => node.id !== `node-continued-v${version}`,
				);
				expect(originalNodes).toEqual(sourceNodes);
				expect(reopened.getNode("node-a-branch-assistant")?.raw).toBe(
					"旅人在楼上留下了记录。",
				);
			} finally {
				reopened.close();
			}
			expect(fileSha256(source)).toBe(sourceHash);
		});
	},
);

describe("旧库迁移源文件保护", () => {
	it("真实 CLI 拒绝同路径、同文件硬链接和已存在输出，且不覆盖源库", () => {
		const directory = tempDir();
		const source = join(directory, "source.sqlite");
		generateLegacyDatabase(source, 1, join(directory, "images"));
		const sourceHash = fileSha256(source);

		expect(() => runMigrationCli(source, source)).toThrow(/不同的新文件/);

		const hardlink = join(directory, "hardlink.sqlite");
		linkSync(source, hardlink);
		expect(() => runMigrationCli(source, hardlink)).toThrow(/不同的新文件/);
		expect(fileSha256(hardlink)).toBe(sourceHash);

		const existing = join(directory, "existing.sqlite");
		writeFileSync(existing, "KEEP-EXISTING-OUTPUT");
		expect(() => runMigrationCli(source, existing)).toThrow(/已存在/);
		expect(readFileSync(existing, "utf8")).toBe("KEEP-EXISTING-OUTPUT");
		expect(fileSha256(source)).toBe(sourceHash);
	});
});

describe("损坏旧库失败清理", () => {
	it("截断源库副本后迁移失败，不留下输出、临时数据库或媒体目录", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "source.sqlite");
		generateLegacyDatabase(source, 109, join(sourceDir, "media"));
		truncateSync(source, 128);
		const sourceHash = fileSha256(source);

		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");
		expect(() => runMigrationCli(source, output)).toThrow();
		expect(existsSync(output)).toBe(false);
		expect(readdirSync(outputDir)).toEqual([]);
		expect(fileSha256(source)).toBe(sourceHash);
	});
});

describe("旧库附件与运行时媒体路径", () => {
	it("默认参数与显式参数都把附件复制到运行时 images", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const sourceFiles = mediaSnapshot(sourceImages);
		const sourceMediaHashes = Object.fromEntries(
			Object.entries(sourceFiles).map(([name, bytes]) => [
				name,
				fileSha256(join(sourceImages, name)),
			]),
		);

		const defaultDir = tempDir();
		const defaultOutput = join(defaultDir, "migrated.sqlite");
		runMigrationCli(source, defaultOutput);

		const explicitDir = tempDir();
		const explicitOutput = join(explicitDir, "migrated.sqlite");
		const explicitImages = join(explicitDir, "images");
		runMigrationCli(source, explicitOutput, [
			"--source-media-dir",
			sourceImages,
			"--media-dir",
			explicitImages,
		]);

		expect(mediaSnapshot(explicitImages)).toEqual(sourceFiles);
		expect(fileSha256(source)).toBe(sourceHash);
		for (const [name, hash] of Object.entries(sourceMediaHashes)) {
			expect(fileSha256(join(sourceImages, name))).toBe(hash);
		}

		expect(existsSync(join(defaultDir, "images", "cover.png"))).toBe(true);
		expect(mediaSnapshot(join(defaultDir, "images"))).toEqual(sourceFiles);
	});
});

describe("旧库迁移媒体来源选择", () => {
	it("images 与 media 共存时拒绝猜测来源", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		const sourceMedia = join(sourceDir, "media");
		generateLegacyDatabase(source, 109, sourceImages);
		mkdirSync(sourceMedia);
		writeFileSync(join(sourceMedia, "sentinel.bin"), "keep-media");
		const sourceHash = fileSha256(source);
		const imagesHash = fileSha256(join(sourceImages, "cover.png"));
		const mediaHash = fileSha256(join(sourceMedia, "sentinel.bin"));

		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");
		expect(() => runMigrationCli(source, output)).toThrow(/--source-media-dir/);
		expect(existsSync(output)).toBe(false);
		expect(readdirSync(outputDir)).toEqual([]);
		expect(fileSha256(source)).toBe(sourceHash);
		expect(fileSha256(join(sourceImages, "cover.png"))).toBe(imagesHash);
		expect(fileSha256(join(sourceMedia, "sentinel.bin"))).toBe(mediaHash);
	});

	it("显式源路径不存在或不是目录时拒绝迁移", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 1, join(sourceDir, "unused"));
		const sourceHash = fileSha256(source);
		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");

		expect(() =>
			runMigrationCli(source, output, [
				"--source-media-dir",
				join(sourceDir, "missing"),
			]),
		).toThrow(/源媒体目录不存在/);
		const notDirectory = join(sourceDir, "not-directory");
		writeFileSync(notDirectory, "keep");
		expect(() =>
			runMigrationCli(source, output, ["--source-media-dir", notDirectory]),
		).toThrow(/源媒体路径必须是目录/);
		expect(existsSync(output)).toBe(false);
		expect(readdirSync(outputDir)).toEqual([]);
		expect(readFileSync(notDirectory, "utf8")).toBe("keep");
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("同目录 images 默认迁移复用原目录且不改源文件", () => {
		const directory = tempDir();
		const source = join(directory, "legacy.sqlite");
		const sourceImages = join(directory, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const sourceFiles = mediaSnapshot(sourceImages);
		const output = join(directory, "migrated.sqlite");

		runMigrationCli(source, output);

		expect(existsSync(output)).toBe(true);
		expect(mediaSnapshot(sourceImages)).toEqual(sourceFiles);
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("同目录 media 默认迁移复制到 images 并保留 media", () => {
		const directory = tempDir();
		const source = join(directory, "legacy.sqlite");
		const sourceMedia = join(directory, "media");
		generateLegacyDatabase(source, 109, sourceMedia);
		const sourceHash = fileSha256(source);
		const sourceFiles = mediaSnapshot(sourceMedia);
		const output = join(directory, "migrated.sqlite");

		runMigrationCli(source, output);

		expect(existsSync(output)).toBe(true);
		expect(mediaSnapshot(join(directory, "images"))).toEqual(sourceFiles);
		expect(mediaSnapshot(sourceMedia)).toEqual(sourceFiles);
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("没有源媒体时允许迁移且不触碰预存 images", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 1, join(sourceDir, "unused"));
		const sourceHash = fileSha256(source);
		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");
		const existingImages = join(outputDir, "images");
		mkdirSync(existingImages);
		writeFileSync(join(existingImages, "sentinel.bin"), "keep");

		runMigrationCli(source, output);

		expect(existsSync(output)).toBe(true);
		expect(readFileSync(join(existingImages, "sentinel.bin"), "utf8")).toBe(
			"keep",
		);
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("拒绝覆盖已有目标媒体目录", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");
		const targetImages = join(outputDir, "images");
		mkdirSync(targetImages);
		writeFileSync(join(targetImages, "sentinel.bin"), "keep");

		expect(() => runMigrationCli(source, output)).toThrow(/输出媒体目录已存在/);
		expect(existsSync(output)).toBe(false);
		expect(readFileSync(join(targetImages, "sentinel.bin"), "utf8")).toBe(
			"keep",
		);
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("拒绝把目标媒体目录放进源媒体目录", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const outputDir = tempDir();
		const output = join(outputDir, "migrated.sqlite");

		expect(() =>
			runMigrationCli(source, output, [
				"--media-dir",
				join(sourceImages, "nested-output"),
			]),
		).toThrow(/请换到空目录/);
		expect(existsSync(output)).toBe(false);
		expect(existsSync(join(sourceImages, "nested-output"))).toBe(false);
		expect(fileSha256(source)).toBe(sourceHash);
	});
});

describe("输出数据库路径保护", () => {
	it("拒绝把输出库写进源媒体树且不创建子目录", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const before = readdirSync(sourceImages, { recursive: true }).sort();
		const output = join(sourceImages, "sub", "new.db");
		const externalDir = tempDir();

		expect(() =>
			runMigrationCli(source, output, [
				"--media-dir",
				join(externalDir, "external-media"),
			]),
		).toThrow(/输出数据库.*源媒体目录/);
		expect(readdirSync(sourceImages, { recursive: true }).sort()).toEqual(
			before,
		);
		expect(existsSync(join(sourceImages, "sub"))).toBe(false);
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("无源媒体时拒绝输出库占用默认 images", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 1, join(sourceDir, "unused"));
		const outputDir = join(tempDir(), "new");
		const output = join(outputDir, "images");

		expect(() => runMigrationCli(source, output)).toThrow(
			/输出数据库.*媒体目录/,
		);
		expect(existsSync(outputDir)).toBe(false);
	});

	it("无源媒体时拒绝显式媒体目标与输出库同路径", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 1, join(sourceDir, "unused"));
		const outputDir = join(tempDir(), "new");
		const output = join(outputDir, "same-path");

		expect(() =>
			runMigrationCli(source, output, ["--media-dir", output]),
		).toThrow(/输出数据库.*媒体目录/);
		expect(existsSync(outputDir)).toBe(false);
	});

	it("有源媒体时拒绝输出库占用默认 images 即使显式目标在外部", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 109, join(sourceDir, "images"));
		const sourceHash = fileSha256(source);
		const outputDir = join(tempDir(), "new");
		const output = join(outputDir, "images");
		const externalDir = tempDir();
		const externalMedia = join(externalDir, "external-media");

		expect(() =>
			runMigrationCli(source, output, ["--media-dir", externalMedia]),
		).toThrow(/输出数据库.*媒体目录/);
		expect(existsSync(outputDir)).toBe(false);
		expect(existsSync(externalMedia)).toBe(false);
		expect(fileSha256(source)).toBe(sourceHash);
	});
});

describe("目标媒体路径边界", () => {
	it("有源媒体时拒绝输出库位于显式目标媒体目录内", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const sourceFiles = mediaSnapshot(sourceImages);
		const outputParent = join(tempDir(), "new");
		const outputMedia = join(outputParent, "media");

		expect(() =>
			runMigrationCli(source, join(outputMedia, "new.db"), [
				"--media-dir",
				outputMedia,
			]),
		).toThrow(/输出数据库.*媒体目录/);
		expect(existsSync(outputParent)).toBe(false);
		expect(fileSha256(source)).toBe(sourceHash);
		expect(mediaSnapshot(sourceImages)).toEqual(sourceFiles);
	});

	it("无源媒体时拒绝输出库位于显式目标媒体目录内", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 1, join(sourceDir, "unused"));
		const outputParent = join(tempDir(), "new");
		const outputMedia = join(outputParent, "media");

		expect(() =>
			runMigrationCli(source, join(outputMedia, "new.db"), [
				"--media-dir",
				outputMedia,
			]),
		).toThrow(/输出数据库.*媒体目录/);
		expect(existsSync(outputParent)).toBe(false);
	});

	it("Windows 大小写同路径不能绕过显式目标媒体校验", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		generateLegacyDatabase(source, 1, join(sourceDir, "unused"));
		const imagesParent = join(tempDir(), "images-case");
		expect(() =>
			runMigrationCli(source, join(imagesParent, "images"), [
				"--media-dir",
				join(imagesParent, "Images"),
			]),
		).toThrow(/输出数据库.*媒体目录/);
		expect(existsSync(imagesParent)).toBe(false);

		const mediaParent = join(tempDir(), "media-case");
		expect(() =>
			runMigrationCli(source, join(mediaParent, "media"), [
				"--media-dir",
				join(mediaParent, "Media"),
			]),
		).toThrow(/输出数据库.*媒体目录/);
		expect(existsSync(mediaParent)).toBe(false);
	});

	it("Windows 大小写包含不能绕过源媒体树保护", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "Images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const before = readdirSync(sourceImages, { recursive: true }).sort();

		expect(() =>
			runMigrationCli(source, join(sourceDir, "images", "sub", "new.db"), [
				"--media-dir",
				join(tempDir(), "external-media"),
			]),
		).toThrow(/输出数据库.*源媒体目录/);
		expect(readdirSync(sourceImages, { recursive: true }).sort()).toEqual(
			before,
		);
		expect(fileSha256(source)).toBe(sourceHash);
	});

	it("目录联接别名不能绕过源媒体树保护", () => {
		const sourceDir = tempDir();
		const source = join(sourceDir, "legacy.sqlite");
		const sourceImages = join(sourceDir, "images");
		generateLegacyDatabase(source, 109, sourceImages);
		const sourceHash = fileSha256(source);
		const before = readdirSync(sourceImages, { recursive: true }).sort();
		const alias = join(sourceDir, "media-alias");
		symlinkSync(sourceImages, alias, "junction");

		expect(() =>
			runMigrationCli(source, join(alias, "sub", "new.db"), [
				"--source-media-dir",
				alias,
				"--media-dir",
				join(tempDir(), "external-media"),
			]),
		).toThrow(/输出数据库.*源媒体目录/);
		expect(readdirSync(sourceImages, { recursive: true }).sort()).toEqual(
			before,
		);
		expect(fileSha256(source)).toBe(sourceHash);
	});
});

describe("SQLite 驱动选择", () => {
	it("按环境实际选择 better-sqlite3 或 node 适配器", () => {
		const expectedNodeDriver =
			process.env.DRAMATICER_SQLITE_DRIVER?.trim().toLowerCase() === "node";
		const db = openSqliteDatabase(":memory:");
		try {
			expect(isNodeSqliteAdapter(db)).toBe(expectedNodeDriver);
		} finally {
			db.close();
		}
	});
});
