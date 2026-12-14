import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	StoryStore,
	attachStoryAsset,
	upsertObjectRef,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runObjectGcPass } from "../src/jobs/object-gc.js";
import {
	LocalObjectStore,
	type ObjectStore,
} from "../src/storage/object-store.js";
import { parseWorkerArgs } from "../src/worker-cli.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-gc-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function seedTenant(
	dataDir: string,
	orgId: string,
): {
	readonly store: StoryStore;
	readonly orphanKey: string;
	readonly attachedKey: string;
} {
	const tenantDir = join(dataDir, "tenants", orgId);
	mkdirSync(tenantDir, { recursive: true });
	const store = StoryStore.open(join(tenantDir, "story.sqlite"));
	store.createStory({ id: "story-1", title: "山门" });
	const orphanKey = `tenants/${orgId}/stories/story-1/assets/orphan`;
	const attachedKey = `tenants/${orgId}/stories/story-1/assets/attached`;
	store.uow.run((ports) => {
		upsertObjectRef(ports.sqlite, {
			sha256: "orphan",
			sizeBytes: 4,
			mime: "image/png",
			storageKey: orphanKey,
			id: "ref-orphan",
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const attached = upsertObjectRef(ports.sqlite, {
			sha256: "attached",
			sizeBytes: 8,
			mime: "image/png",
			storageKey: attachedKey,
			id: "ref-attached",
			createdAt: "2026-01-02T00:00:00.000Z",
		});
		attachStoryAsset(ports.sqlite, {
			storyId: "story-1",
			objectRefId: attached.id,
			createdAt: "2026-01-02T00:00:00.000Z",
		});
	});
	return { store, orphanKey, attachedKey };
}

describe("对象 GC", () => {
	it("只回收超过宽限期且没有故事引用的对象", async () => {
		const dataDir = tempDir();
		const { store, orphanKey, attachedKey } = seedTenant(dataDir, "org-a");
		const objects = new LocalObjectStore(join(dataDir, "objects"));
		await objects.put(orphanKey, new Uint8Array([1, 2, 3, 4]), {
			contentType: "image/png",
		});
		await objects.put(attachedKey, new Uint8Array(8), {
			contentType: "image/png",
		});

		const result = await runObjectGcPass({
			dataDir,
			objects,
			graceMs: 0,
			now: () => Date.parse("2026-07-01T00:00:00.000Z"),
		});
		expect(result).toEqual({ tenants: 1, scanned: 1, deleted: 1, failed: 0 });
		expect(await objects.head(orphanKey)).toBeNull();
		expect(await objects.head(attachedKey)).not.toBeNull();
		expect(
			store.uow.run((ports) =>
				ports.sqlite.prepare("SELECT id FROM object_refs ORDER BY id").all(),
			),
		).toEqual([{ id: "ref-attached" }]);
		store.close();
	});

	it("删除存储对象失败时保留引用，下一轮重试", async () => {
		const dataDir = tempDir();
		const { store, orphanKey } = seedTenant(dataDir, "org-a");
		const local = new LocalObjectStore(join(dataDir, "objects"));
		await local.put(orphanKey, new Uint8Array(4), {
			contentType: "image/png",
		});
		const failing: ObjectStore = {
			put: (key, body, options) => local.put(key, body, options),
			get: (key) => local.get(key),
			head: (key) => local.head(key),
			delete: async () => {
				throw new Error("存储不可用");
			},
			list: (prefix, options) => local.list(prefix, options),
			presignGet: (key, expires) => local.presignGet(key, expires),
		};

		const result = await runObjectGcPass({
			dataDir,
			objects: failing,
			graceMs: 0,
			now: () => Date.parse("2026-07-01T00:00:00.000Z"),
		});
		expect(result).toEqual({ tenants: 1, scanned: 1, deleted: 0, failed: 1 });
		expect(
			store.uow.run((ports) =>
				ports.sqlite.prepare("SELECT id FROM object_refs").all(),
			),
		).toHaveLength(2);
		store.close();
	});
});

describe("worker 参数", () => {
	it("支持 gc 任务与宽限期参数", () => {
		const options = parseWorkerArgs([
			"--data-dir",
			"/tmp/dramaticer-worker",
			"--task",
			"gc",
			"--once",
			"--gc-grace-ms",
			"1000",
			"--gc-batch-size",
			"5",
		]);
		expect(options.task).toBe("gc");
		expect(options.once).toBe(true);
		expect(options.gcGraceMs).toBe(1000);
		expect(options.gcBatchSize).toBe(5);
	});

	it("拒绝未知任务", () => {
		expect(() =>
			parseWorkerArgs(["--data-dir", "/tmp/dramaticer-worker", "--task", "x"]),
		).toThrow(/--task/);
	});
});
