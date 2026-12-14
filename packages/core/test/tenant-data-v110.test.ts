import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	StoryStore,
	appendOutboxEvent,
	appendStoryAudit,
	attachStoryAsset,
	claimOutboxEvent,
	deleteObjectRef,
	findObjectRefBySha,
	findStoryAsset,
	listOrphanObjectRefs,
	listPendingOutboxEvents,
	listStoryAssets,
	listStoryAudit,
	listTenantMeta,
	markOutboxDeadLettered,
	markOutboxDelivered,
	readTenantMeta,
	rescheduleOutboxEvent,
	tenantStorageUsage,
	upsertObjectRef,
	writeTenantMeta,
} from "../src/index.js";
import { applyMigrations, buildMigrations } from "../src/store/migrations.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-v110-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function openStore(version = "v110") {
	const dir = tempDir();
	const store = StoryStore.open(join(dir, `${version}.sqlite`));
	onTestFinished(() => store.close());
	store.createStory({ id: "story-1", title: "山门" });
	return { store, dir };
}

describe("v110 租户平台表", () => {
	it("从 v109 增量迁移到最新版本且新库直接包含全部表", () => {
		const dir = tempDir();
		const dbPath = join(dir, "migrate.sqlite");
		const migrations = buildMigrations(1024, { vec0Available: false });
		const db = new Database(dbPath);
		try {
			applyMigrations(db, migrations.slice(0, 109));
			expect(db.pragma("user_version", { simple: true })).toBe(109);
			applyMigrations(db, migrations);
			expect(db.pragma("user_version", { simple: true })).toBe(
				migrations[migrations.length - 1]?.version,
			);
			const tables = (
				db
					.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
					.all() as { name: string }[]
			).map((row) => row.name);
			expect(tables).toEqual(
				expect.arrayContaining([
					"tenant_meta",
					"object_refs",
					"outbox_events",
					"story_audit",
					"story_assets",
				]),
			);
			const outboxColumns = (
				db.prepare("PRAGMA table_info(outbox_events)").all() as {
					name: string;
				}[]
			).map((row) => row.name);
			expect(outboxColumns).toEqual(
				expect.arrayContaining(["dead_lettered_at", "last_error"]),
			);
		} finally {
			db.close();
		}
	});

	it("tenant_meta 支持写入、读取与按 key 排序", () => {
		const { store } = openStore();
		expect(
			readTenantMeta(
				store.uow.run((ports) => ports.sqlite),
				"missing",
			),
		).toBeNull();
		store.uow.run((ports) => {
			writeTenantMeta(ports.sqlite, "region", "cn-east");
			writeTenantMeta(ports.sqlite, "plan", "pro");
			writeTenantMeta(ports.sqlite, "plan", "team");
			expect(readTenantMeta(ports.sqlite, "plan")).toBe("team");
			expect(listTenantMeta(ports.sqlite)).toEqual({
				plan: "team",
				region: "cn-east",
			});
		});
	});

	it("object_refs 按 sha256 去重并保留首次存储键", () => {
		const { store } = openStore();
		store.uow.run((ports) => {
			const first = upsertObjectRef(ports.sqlite, {
				sha256: "abc123",
				sizeBytes: 10,
				mime: "image/png",
				storageKey: "objects/abc123",
				id: "ref-1",
				createdAt: "2026-01-01T00:00:00.000Z",
			});
			const second = upsertObjectRef(ports.sqlite, {
				sha256: "abc123",
				sizeBytes: 10,
				mime: "image/png",
				storageKey: "objects/other",
				id: "ref-2",
				createdAt: "2026-01-02T00:00:00.000Z",
			});
			expect(second.storageKey).toBe("objects/abc123");
			expect(second.id).toBe(first.id);
			expect(findObjectRefBySha(ports.sqlite, "abc123")?.sizeBytes).toBe(10);
			expect(findObjectRefBySha(ports.sqlite, "nope")).toBeNull();
		});
	});

	it("story_assets 关联对象并保持首次挂接时间", () => {
		const { store } = openStore();
		const ref = store.uow.run((ports) =>
			upsertObjectRef(ports.sqlite, {
				sha256: "asset-sha",
				sizeBytes: 3,
				mime: "image/png",
				storageKey: "objects/asset-sha",
				id: "ref-asset",
				createdAt: "2026-01-01T00:00:00.000Z",
			}),
		);
		store.uow.run((ports) => {
			const first = attachStoryAsset(ports.sqlite, {
				storyId: "story-1",
				objectRefId: ref.id,
				createdAt: "2026-01-02T00:00:00.000Z",
			});
			const again = attachStoryAsset(ports.sqlite, {
				storyId: "story-1",
				objectRefId: ref.id,
				createdAt: "2026-01-03T00:00:00.000Z",
			});
			expect(again.attachedAt).toBe(first.attachedAt);
			expect(first.attachedAt).toBe("2026-01-02T00:00:00.000Z");
			expect(first.sha256).toBe("asset-sha");
			expect(first.storageKey).toBe("objects/asset-sha");

			const list = listStoryAssets(ports.sqlite, "story-1");
			expect(list).toHaveLength(1);
			expect(list[0]?.objectRefId).toBe(ref.id);
			expect(findStoryAsset(ports.sqlite, "story-1", "missing-ref")).toBeNull();
			expect(listStoryAssets(ports.sqlite, "other-story")).toHaveLength(0);
		});
	});

	it("outbox 幂等写入、延迟投递与重试计数", () => {
		const { store } = openStore();
		store.uow.run((ports) => {
			const first = appendOutboxEvent(ports.sqlite, {
				kind: "usage",
				payload: "{}",
				idempotencyKey: "usage:1",
				id: "event-1",
				createdAt: "2026-01-01T00:00:00.000Z",
			});
			const duplicate = appendOutboxEvent(ports.sqlite, {
				kind: "usage",
				payload: "{}",
				idempotencyKey: "usage:1",
				id: "event-2",
				createdAt: "2026-01-01T00:00:01.000Z",
			});
			expect(duplicate.id).toBe(first.id);
			const sync = appendOutboxEvent(ports.sqlite, {
				kind: "sync",
				payload: "{}",
				idempotencyKey: "sync:1",
				nextAttemptAt: "2026-01-02T00:00:00.000Z",
			});
			expect(
				listPendingOutboxEvents(ports.sqlite, {
					now: "2026-01-01T12:00:00.000Z",
				}).map((event) => event.id),
			).toEqual(["event-1"]);
			rescheduleOutboxEvent(
				ports.sqlite,
				"event-1",
				"2026-01-03T00:00:00.000Z",
			);
			const retried = listPendingOutboxEvents(ports.sqlite, {
				now: "2026-01-02T00:00:00.000Z",
			});
			expect(retried.map((event) => event.id)).toEqual([sync.id]);
			expect(retried[0]?.attempts).toBe(0);
			markOutboxDelivered(ports.sqlite, "event-1", "2026-01-04T00:00:00.000Z");
			markOutboxDelivered(ports.sqlite, sync.id, "2026-01-04T00:00:00.000Z");
			expect(
				listPendingOutboxEvents(ports.sqlite, {
					now: "2026-01-05T00:00:00.000Z",
				}),
			).toHaveLength(0);
		});
	});

	it("outbox 租约抢占、失败记录与死信终止重试", () => {
		const { store } = openStore();
		store.uow.run((ports) => {
			const event = appendOutboxEvent(ports.sqlite, {
				kind: "webhook",
				payload: "{}",
				idempotencyKey: "webhook:1",
				id: "event-lease",
				createdAt: "2026-01-01T00:00:00.000Z",
			});
			expect(event.deadLetteredAt).toBeNull();
			expect(event.lastError).toBeNull();

			expect(
				claimOutboxEvent(
					ports.sqlite,
					"event-lease",
					"2026-01-01T00:01:00.000Z",
					"2026-01-01T00:00:00.000Z",
				),
			).toBe(true);
			expect(
				claimOutboxEvent(
					ports.sqlite,
					"event-lease",
					"2026-01-01T00:02:00.000Z",
					"2026-01-01T00:00:30.000Z",
				),
			).toBe(false);
			expect(
				listPendingOutboxEvents(ports.sqlite, {
					now: "2026-01-01T00:00:30.000Z",
				}),
			).toHaveLength(0);

			rescheduleOutboxEvent(
				ports.sqlite,
				"event-lease",
				"2026-01-01T00:03:00.000Z",
				"webhook 不可达",
			);
			const retried = listPendingOutboxEvents(ports.sqlite, {
				now: "2026-01-01T00:04:00.000Z",
			});
			expect(retried[0]?.attempts).toBe(1);
			expect(retried[0]?.lastError).toBe("webhook 不可达");

			markOutboxDeadLettered(
				ports.sqlite,
				"event-lease",
				"超过重试上限",
				"2026-01-01T00:05:00.000Z",
			);
			expect(
				listPendingOutboxEvents(ports.sqlite, {
					now: "2026-01-02T00:00:00.000Z",
				}),
			).toHaveLength(0);
			expect(
				claimOutboxEvent(
					ports.sqlite,
					"event-lease",
					"2026-01-02T00:10:00.000Z",
					"2026-01-02T00:00:00.000Z",
				),
			).toBe(false);
		});
	});

	it("对象用量统计与孤儿引用回收", () => {
		const { store } = openStore();
		store.uow.run((ports) => {
			const orphanOld = upsertObjectRef(ports.sqlite, {
				sha256: "orphan-old",
				sizeBytes: 10,
				mime: "image/png",
				storageKey: "objects/orphan-old",
				id: "ref-orphan-old",
				createdAt: "2026-01-01T00:00:00.000Z",
			});
			const attached = upsertObjectRef(ports.sqlite, {
				sha256: "attached",
				sizeBytes: 20,
				mime: "image/png",
				storageKey: "objects/attached",
				id: "ref-attached",
				createdAt: "2026-01-02T00:00:00.000Z",
			});
			upsertObjectRef(ports.sqlite, {
				sha256: "orphan-new",
				sizeBytes: 30,
				mime: "image/png",
				storageKey: "objects/orphan-new",
				id: "ref-orphan-new",
				createdAt: "2026-03-01T00:00:00.000Z",
			});
			attachStoryAsset(ports.sqlite, {
				storyId: "story-1",
				objectRefId: attached.id,
				createdAt: "2026-01-02T00:00:00.000Z",
			});

			expect(tenantStorageUsage(ports.sqlite)).toEqual({
				bytes: 60,
				objects: 3,
			});
			expect(
				listOrphanObjectRefs(ports.sqlite, {
					olderThan: "2026-02-01T00:00:00.000Z",
				}).map((ref) => ref.id),
			).toEqual([orphanOld.id]);
			expect(
				listOrphanObjectRefs(ports.sqlite, {
					olderThan: "2026-01-01T00:00:00.000Z",
				}).map((ref) => ref.id),
			).toEqual([orphanOld.id]);

			expect(deleteObjectRef(ports.sqlite, orphanOld.id)).toBe(true);
			expect(deleteObjectRef(ports.sqlite, orphanOld.id)).toBe(false);
			expect(tenantStorageUsage(ports.sqlite)).toEqual({
				bytes: 50,
				objects: 2,
			});
			expect(
				listOrphanObjectRefs(ports.sqlite, {
					olderThan: "2026-04-01T00:00:00.000Z",
				}).map((ref) => ref.id),
			).toEqual(["ref-orphan-new"]);
		});
	});

	it("story_audit 只追加，仅在 purge guard 下允许整本删除", () => {
		const { store } = openStore();
		store.uow.run((ports) => {
			appendStoryAudit(ports.sqlite, {
				storyId: "story-1",
				actor: "user-1",
				action: "story.update",
				afterHash: "hash-2",
				requestId: "req-1",
				id: "audit-1",
				createdAt: "2026-01-01T00:00:00.000Z",
			});
			appendStoryAudit(ports.sqlite, {
				storyId: "story-1",
				actor: "user-1",
				action: "story.update",
				id: "audit-2",
				createdAt: "2026-01-01T00:00:01.000Z",
			});
			expect(
				listStoryAudit(ports.sqlite, "story-1").map((entry) => entry.id),
			).toEqual(["audit-2", "audit-1"]);
			expect(() =>
				ports.sqlite
					.prepare("UPDATE story_audit SET action = 'tampered' WHERE id = ?")
					.run("audit-1"),
			).toThrow(/只追加/);
			expect(() =>
				ports.sqlite
					.prepare("DELETE FROM story_audit WHERE id = ?")
					.run("audit-1"),
			).toThrow(/只追加/);
			ports.sqlite
				.prepare("INSERT INTO story_purge_guard (story_id) VALUES (?)")
				.run("story-1");
			expect(() =>
				ports.sqlite
					.prepare("DELETE FROM story_audit WHERE id = ?")
					.run("audit-1"),
			).not.toThrow();
		});
	});
});
