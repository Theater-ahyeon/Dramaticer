import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	CasConflictError,
	LATEST_SCHEMA_VERSION,
	ReplayConflictError,
	StoryNotFoundError,
	StoryStore,
} from "../src/index.js";
import { buildSchemaStatements } from "../src/storage/schema.js";
import { mediaBlobFilePath } from "../src/store/media-blobs.js";
import { CANON_TABLE_STATEMENTS } from "../src/store/migrations-canon.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";
import { garbageCollectMediaBlobs } from "../src/store/repos/story-purge.js";
import {
	openSqliteDatabase,
	tryLoadSqliteVec,
} from "../src/store/sqlite-driver.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "dramaticer-purge-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		}
	}
});

describe("W1-M4 / ADR-0179 故事级原子物理删除与单楼撤回（双 SQLite 驱动）", () => {
	it.each([
		{ driver: "better-sqlite3" as const, vec0Available: true },
		{ driver: "node" as const, vec0Available: false },
	])(
		"V1 冻结结构与迁移触发器等价、整本物理清除连带清理媒体并保留全局与他库数据（驱动：$driver）",
		({ driver, vec0Available }) => {
			process.env.DRAMATICER_SQLITE_DRIVER = driver;
			const dir = createTempDir(`dramaticer-purge-${driver}-`);
			const dbPath = join(dir, "story.db");
			const mediaDir = join(dir, "media");
			const imagesMediaDir = join(dir, "images");
			mkdirSync(mediaDir, { recursive: true });
			mkdirSync(imagesMediaDir, { recursive: true });

			// 1. 验证 V1 冻结结构与唯一迁移的触发器完全一致
			const baselineDb = openSqliteDatabase(":memory:");
			const incDb = openSqliteDatabase(":memory:");
			try {
				if (vec0Available) {
					expect(tryLoadSqliteVec(baselineDb)).toBe(true);
					expect(tryLoadSqliteVec(incDb)).toBe(true);
				}
				const migrations = buildMigrations(1024, { vec0Available });
				applyMigrations(baselineDb, [
					{
						version: 1,
						description: "冻结结构",
						statements: [
							...buildSchemaStatements({
								vec0Available,
								embeddingDimensions: 1024,
							}),
							...CANON_TABLE_STATEMENTS,
						],
					},
				]);
				applyMigrations(incDb, migrations);
				const readTriggers = (db: ReturnType<typeof openSqliteDatabase>) =>
					(
						db
							.prepare(
								"SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
							)
							.all() as { readonly name: string; readonly sql: string }[]
					).map((row) => ({
						name: row.name,
						sql: row.sql
							.replace(/\s+/g, " ")
							.replace(/\(\s+/g, "(")
							.replace(/\s+\)/g, ")")
							.trim(),
					}));
				expect(readTriggers(baselineDb)).toEqual(readTriggers(incDb));
				expect(LATEST_SCHEMA_VERSION).toBe(1);
			} finally {
				baselineDb.close();
				incDb.close();
			}

			// 2. 在 StoryStore 中写入 Story A（含大量子表与独占媒体）、Story B（含共享媒体）与全局资产
			const store = StoryStore.open(dbPath, { mediaDir });
			try {
				const storyA = store.createStory({ title: "待清除故事 A" });
				const nodeA1 = store.appendNode({
					storyId: storyA.id,
					parentId: null,
					role: "assistant",
					raw: "故事 A 第一楼正文",
				});
				const nodeA2 = store.appendNode({
					storyId: storyA.id,
					parentId: nodeA1.id,
					role: "user",
					raw: "故事 A 第二楼用户输入",
				});

				const storyB = store.createStory({ title: "保留故事 B" });
				const nodeB1 = store.appendNode({
					storyId: storyB.id,
					parentId: null,
					role: "assistant",
					raw: "故事 B 开场白",
				});
				const nodeB2 = store.appendNode({
					storyId: storyB.id,
					parentId: nodeB1.id,
					role: "assistant",
					raw: "故事 B 第二楼准备撤回",
				});

				// 独占 blob（仅 Story A 引用）与共享 blob（Story A 与 Story B 共同引用）
				const blobOnlyA = store.putMediaBlob({
					kind: "attachment",
					mimeType: "image/png",
					filename: "only-a.png",
					content: new Uint8Array([1, 2, 3, 4, 5]),
				});
				const blobShared = store.putMediaBlob({
					kind: "attachment",
					mimeType: "image/png",
					filename: "shared.png",
					content: new Uint8Array([6, 7, 8, 9, 10]),
				});
				store.addNodeAttachment({
					storyId: storyA.id,
					nodeId: nodeA1.id,
					mediaId: blobOnlyA.id,
					mimeType: "image/png",
					filename: "only-a.png",
				});
				store.addNodeAttachment({
					storyId: storyA.id,
					nodeId: nodeA2.id,
					mediaId: blobShared.id,
					mimeType: "image/png",
					filename: "shared.png",
				});
				store.addNodeAttachment({
					storyId: storyB.id,
					nodeId: nodeB1.id,
					mediaId: blobShared.id,
					mimeType: "image/png",
					filename: "shared.png",
				});

				// 故事插图磁盘文件与 story_media
				const relCoverA = "story-media/digest-a/cover.png";
				mkdirSync(join(imagesMediaDir, "story-media", "digest-a"), {
					recursive: true,
				});
				writeFileSync(
					join(imagesMediaDir, ...relCoverA.split("/")),
					"fake-png",
				);
				store.insertStoryMedia(storyA.id, {
					slot: "cover",
					name: "cover",
					fileName: relCoverA,
					mediaType: "image/png",
					byteSize: 8,
				});

				// 全局资产 + sync_oplog + player_edits + 向量块 + 助手记录
				store.setAppValue("global_pref_test", { keep: true });
				const profile = store.createCharacterProfile({
					name: "全局角色卡",
					format: "dramaticer",
					payloadJson: "{}",
				});
				store.savePlayerEdit({
					storyId: storyA.id,
					nodeId: nodeA1.id,
					kind: "state",
					target: "hp",
					value: "99",
					locked: true,
				});
				store.setNodeFlags(storyA.id, nodeA2.id, { hiddenFromPrompt: true });
				store.appendSyncOplogEntry({
					hlc: "1000000:0001:dev1",
					deviceId: "dev1",
					entityTable: "stories",
					entityId: storyA.id,
					op: "upsert",
					payloadJson: JSON.stringify({ id: storyA.id, title: storyA.title }),
				});
				store.appendSyncOplogEntry({
					hlc: "1000001:0001:dev1",
					deviceId: "dev1",
					entityTable: "nodes",
					entityId: nodeA1.id,
					op: "upsert",
					payloadJson: JSON.stringify({ id: nodeA1.id, story_id: storyA.id }),
				});
				store.appendSyncOplogEntry({
					hlc: "1000002:0001:dev1",
					deviceId: "dev1",
					entityTable: "stories",
					entityId: storyB.id,
					op: "upsert",
					payloadJson: JSON.stringify({ id: storyB.id, title: storyB.title }),
				});

				// 验证单楼直接 DELETE 仍然触发 I4 异常
				store.uow.run((ports) => {
					expect(() => {
						ports.sqlite.exec(`DELETE FROM nodes WHERE id = '${nodeA1.id}'`);
					}).toThrow(/I4 violation: nodes cannot be deleted/);
					expect(() => {
						ports.sqlite.exec(
							`UPDATE nodes SET raw = 'hack' WHERE id = '${nodeA1.id}'`,
						);
					}).toThrow(/不可修改/);
				});

				// 归档后执行整本物理清除 Story A
				store.archiveStory(storyA.id);
				const purged = store.purgeStoryPermanently(storyA.id, {
					imagesMediaDir,
					mediaDir,
				});
				expect(purged.storyId).toBe(storyA.id);
				expect(purged.purgedNodes).toBe(2);
				expect(purged.removedMediaFiles).toBe(1);
				expect(purged.garbageCollectedBlobs).toBe(1);
				expect(existsSync(join(imagesMediaDir, ...relCoverA.split("/")))).toBe(
					false,
				);

				// Story A 已彻底消失，Story B 与全局表、共享 blob 完好无损
				expect(store.listStories({ archived: "all" }).map((s) => s.id)).toEqual(
					[storyB.id],
				);
				expect(store.getNode(nodeA1.id)).toBeNull();
				expect(store.getMediaBlob(blobOnlyA.id)).toBeNull();
				expect(store.getMediaBlob(blobShared.id)?.id).toBe(blobShared.id);
				expect(store.getAppValue("global_pref_test")).toEqual({ keep: true });
				expect(store.getCharacterProfile(profile.id)?.name).toBe("全局角色卡");

				const remainingOplog = store.listSyncOplogEntries();
				expect(remainingOplog.map((e) => e.entityId)).toEqual([storyB.id]);

				store.uow.run((ports) => {
					const guardRow = ports.sqlite
						.prepare("SELECT COUNT(*) AS c FROM story_purge_guard")
						.get() as { readonly c: number };
					expect(guardRow.c).toBe(0);
					const chunkCount = ports.sqlite
						.prepare("SELECT COUNT(*) AS c FROM chunks WHERE story_id = ?")
						.get(storyA.id) as { readonly c: number };
					expect(chunkCount.c).toBe(0);
					const vecCount = ports.sqlite
						.prepare(
							"SELECT COUNT(*) AS c FROM chunk_vectors WHERE story_id = ?",
						)
						.get(storyA.id) as { readonly c: number };
					expect(vecCount.c).toBe(0);
					// 删除后单行 DELETE 依然受 I4 保护
					expect(() => {
						ports.sqlite.exec(`DELETE FROM nodes WHERE id = '${nodeB1.id}'`);
					}).toThrow(/I4 violation: nodes cannot be deleted/);
					expect(
						garbageCollectMediaBlobs(ports.sqlite as never, mediaDir),
					).toBe(0);
				});

				// 3. 验证单楼撤回 retractNodeBranch + CAS 校验 + I4 原文保留
				const beforeState = store.getHeadState(storyB.id);
				expect(() =>
					store.retractNodeBranch(storyB.id, nodeB2.id, {
						expectedRevision: beforeState.headRevision + 99,
					}),
				).toThrow(CasConflictError);

				const retracted = store.retractNodeBranch(storyB.id, nodeB2.id, {
					expectedHeadId: beforeState.headNodeId,
					expectedRevision: beforeState.headRevision,
				});
				expect(retracted.headNodeId).toBe(nodeB1.id);
				expect(retracted.headRevision).toBe(beforeState.headRevision + 1);
				// 被撤回楼层原文仍完好保存在 nodes（I4），并标记为归档隐藏分支
				expect(store.getNode(nodeB2.id)?.raw).toBe("故事 B 第二楼准备撤回");
				expect(store.getNodeFlags(nodeB2.id)).toMatchObject({
					branchArchived: true,
					hiddenFromPrompt: true,
				});

				// 不存在的故事物理删除抛出 StoryNotFoundError
				expect(() => store.purgeStoryPermanently("missing-story")).toThrow(
					StoryNotFoundError,
				);
			} finally {
				store.close();
			}
		},
	);

	it.each([
		{ driver: "better-sqlite3" as const, vec0Available: true },
		{ driver: "node" as const, vec0Available: false },
	])(
		"增量迁移库（assistant_conversations 先于 ledger_change_cards）物理清除、并发待用 blob 保护与 sync_oplog 通配符隔离（驱动：$driver）",
		({ driver, vec0Available }) => {
			process.env.DRAMATICER_SQLITE_DRIVER = driver;
			const dir = createTempDir(`dramaticer-purge-inc-${driver}-`);
			const dbPath = join(dir, "inc.db");
			const mediaDir = join(dir, "media");
			mkdirSync(mediaDir, { recursive: true });

			// 1. 以 forceIncremental 方式完成全量增量迁移（sqlite_master 中 assistant_conversations 在 ledger_change_cards 之前）
			const initDb = openSqliteDatabase(dbPath);
			try {
				if (vec0Available) {
					expect(tryLoadSqliteVec(initDb)).toBe(true);
				}
				const migrations = buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS, {
					vec0Available,
				});
				applyMigrations(initDb, migrations, { forceIncremental: true });
			} finally {
				initDb.close();
			}

			const store = StoryStore.open(dbPath, { mediaDir });
			try {
				const storyA = store.createStory({
					id: "story_a%1",
					title: "增量库待清除故事",
				});
				const storyB = store.createStory({
					id: "storyxax1",
					title: "通配符对照组故事",
				});
				const nodeA1 = store.appendNode({
					storyId: storyA.id,
					parentId: null,
					role: "assistant",
					raw: "雾港夜灯初亮，海风带着盐味吹进档案室。",
				});
				const nodeA2 = store.appendNode({
					storyId: storyA.id,
					parentId: nodeA1.id,
					role: "user",
					raw: "我翻开桌上的航行日志。",
				});

				// assistant_conversations + 关联 ledger_change_cards（旧版 <= v45 增量顺序下曾经触发不可变触发器中止）
				const conv = store.createAssistantConversation({
					storyId: storyA.id,
					skill: "review",
					title: "增量迁移助手会话",
				});
				store.insertLedgerChangeCard({
					id: "card-inc-1",
					storyId: storyA.id,
					source: "assistant",
					assistantConversationId: conv.id,
					sourceNodeId: nodeA1.id,
					text: "体力发生变化",
					status: "pending",
					diffs: [{ op: "set", path: ["mvu", "hp"], value: 8 }],
					before: [{ path: ["mvu", "hp"], existed: true, value: 10 }],
				});

				// turn_runs + turn_run_events
				const run = store.startTurnRun({
					storyId: storyA.id,
					userNodeId: nodeA2.id,
					mode: "deep",
				});
				store.appendTurnRunEvent({
					runId: run.runId,
					kind: "model.request",
					payload: { round: 1 },
				});

				// chunks + chunk_vectors
				const missingChunks = store.listChunksMissingVectors(nodeA1.id);
				expect(missingChunks.length).toBeGreaterThan(0);
				store.insertChunkVectors(
					missingChunks.map((chunk) => ({
						chunkId: chunk.chunkId,
						embedding: Array.from(
							{ length: DEFAULT_EMBEDDING_DIMENSIONS },
							() => 0.1,
						),
					})),
				);

				// 并发场景：上传但尚未绑定到任何楼层/人设的待用 blob 绝不能被另一故事清除误删
				const blobAttachedA = store.putMediaBlob({
					kind: "attachment",
					mimeType: "image/png",
					filename: "attached-a.png",
					content: new Uint8Array([11, 22, 33]),
				});
				const blobPendingOther = store.putMediaBlob({
					kind: "attachment",
					mimeType: "image/png",
					filename: "pending-upload.png",
					content: new Uint8Array([44, 55, 66]),
				});
				store.addNodeAttachment({
					storyId: storyA.id,
					nodeId: nodeA2.id,
					mediaId: blobAttachedA.id,
					mimeType: "image/png",
					filename: "attached-a.png",
				});

				// sync_oplog 通配符隔离：story_a%1::cast1 应被清，storyxax1::cast1 必须保留
				store.appendSyncOplogEntry({
					hlc: "2000001:0001:dev1",
					deviceId: "dev1",
					entityTable: "story_cast_members",
					entityId: `${storyA.id}::cast1`,
					op: "upsert",
					payloadJson: JSON.stringify({ role: "a" }),
				});
				store.appendSyncOplogEntry({
					hlc: "2000002:0001:dev1",
					deviceId: "dev1",
					entityTable: "story_cast_members",
					entityId: `${storyB.id}::cast1`,
					op: "upsert",
					payloadJson: JSON.stringify({ role: "b" }),
				});

				store.archiveStory(storyA.id);
				const purged = store.purgeStoryPermanently(storyA.id, { mediaDir });
				expect(purged.purgedNodes).toBe(2);
				expect(purged.garbageCollectedBlobs).toBe(1);

				expect(store.getMediaBlob(blobAttachedA.id)).toBeNull();
				expect(store.getMediaBlob(blobPendingOther.id)?.id).toBe(
					blobPendingOther.id,
				);
				expect(
					existsSync(mediaBlobFilePath(mediaDir, blobPendingOther.sha256)),
				).toBe(true);
				expect(store.listSyncOplogEntries().map((e) => e.entityId)).toEqual([
					`${storyB.id}::cast1`,
				]);

				store.uow.run((ports) => {
					for (const [sql, param] of [
						[
							"SELECT COUNT(*) AS c FROM assistant_conversations WHERE story_id = ?",
							storyA.id,
						],
						[
							"SELECT COUNT(*) AS c FROM ledger_change_cards WHERE story_id = ?",
							storyA.id,
						],
						[
							"SELECT COUNT(*) AS c FROM turn_runs WHERE story_id = ?",
							storyA.id,
						],
						[
							"SELECT COUNT(*) AS c FROM turn_run_events WHERE run_id = ?",
							run.runId,
						],
						["SELECT COUNT(*) AS c FROM chunks WHERE story_id = ?", storyA.id],
						[
							"SELECT COUNT(*) AS c FROM chunk_vectors WHERE story_id = ?",
							storyA.id,
						],
					] as const) {
						const row = ports.sqlite.prepare(sql).get(param) as {
							readonly c: number;
						};
						expect(row.c, sql).toBe(0);
					}
				});
			} finally {
				store.close();
			}
		},
	);

	it("活跃 staging 后台重放期间拒绝 retractNodeBranch 与 purgeStoryPermanently（抛出 ReplayConflictError）", () => {
		const store = StoryStore.open(":memory:");
		try {
			const story = store.createStory({ title: "并发重放守卫测试" });
			const f1 = store.appendNode({
				storyId: story.id,
				parentId: null,
				role: "assistant",
				raw: "首楼正文",
			});
			const f2 = store.appendNode({
				storyId: story.id,
				parentId: f1.id,
				role: "assistant",
				raw: "尾楼正文",
			});
			const gen = store.allocateNextGeneration(story.id);
			const run = store.createReplayRun({
				storyId: story.id,
				mode: "llm",
				status: "staging",
				branchPathHash: "hash-purge-guard",
				startNodeId: f1.id,
				endNodeId: f2.id,
				replayGeneration: gen,
			});

			const headBefore = store.getHeadState(story.id);
			const editRevBefore = store.getEditRevision(story.id);

			expect(() =>
				store.retractNodeBranch(story.id, f2.id, {
					expectedHeadId: f2.id,
					expectedRevision: headBefore.headRevision,
				}),
			).toThrow(ReplayConflictError);
			expect(store.getHeadState(story.id)).toEqual(headBefore);
			expect(store.getEditRevision(story.id)).toBe(editRevBefore);
			expect(store.getNodeFlags(f2.id)?.branchArchived ?? false).toBe(false);

			expect(() => store.purgeStoryPermanently(story.id)).toThrow(
				ReplayConflictError,
			);
			expect(store.getStory(story.id)?.id).toBe(story.id);
			expect(store.getReplayRun(run.id)?.status).toBe("staging");

			// 重放失败结束后，撤回与物理删除恢复正常
			store.failReplayRun({
				runId: run.id,
				failedNodeId: f2.id,
				error: "手动终止",
			});
			const retracted = store.retractNodeBranch(story.id, f2.id, {
				expectedHeadId: f2.id,
				expectedRevision: headBefore.headRevision,
			});
			expect(retracted.headNodeId).toBe(f1.id);
			const purged = store.purgeStoryPermanently(story.id);
			expect(purged.purgedNodes).toBe(2);
			expect(store.getStory(story.id)).toBeNull();
		} finally {
			store.close();
		}
	});
});
