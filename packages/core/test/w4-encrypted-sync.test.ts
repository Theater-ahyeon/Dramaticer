import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	CasConflictError,
	LATEST_SCHEMA_VERSION,
	ReplayConflictError,
	StoryStore,
	SyncDecryptionError,
	appendReversePlayerEdit,
	applyEncryptedSyncDelta,
	compareHlc,
	decryptSyncDeltaEnvelope,
	editState,
	encryptSyncDeltaEnvelope,
	exportEncryptedSyncDelta,
	isSyncEntrySafe,
	mergeHlc,
	tickHlc,
} from "../src/index.js";
import { buildSchemaStatements } from "../src/storage/schema.js";
import { applyMigrations, buildMigrations } from "../src/store/migrations.js";
import { openSqliteDatabase } from "../src/store/sqlite-driver.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined)
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			});
	}
});

describe("W4-A sync_oplog 与端到端加密增量同步", () => {
	it("V1 空库结构与唯一迁移在当前 SQLite 驱动下严格等价", () => {
		expect(LATEST_SCHEMA_VERSION).toBe(1);
		const migrations = buildMigrations(1024, { vec0Available: false });
		const baselineDb = openSqliteDatabase(":memory:");
		const incrementalDb = openSqliteDatabase(":memory:");
		try {
			applyMigrations(baselineDb, [
				{
					version: 1,
					description: "冻结结构",
					statements: buildSchemaStatements({
						vec0Available: false,
						embeddingDimensions: 1024,
					}),
				},
			]);
			applyMigrations(incrementalDb, migrations);
			const readSyncSchema = (db: ReturnType<typeof openSqliteDatabase>) =>
				db
					.prepare(
						`SELECT type, name, sql FROM sqlite_master
						WHERE name IN ('sync_oplog', 'idx_sync_oplog_hlc')
						ORDER BY type, name`,
					)
					.all();
			expect(readSyncSchema(baselineDb)).toEqual(readSyncSchema(incrementalDb));
			expect(readSyncSchema(baselineDb)).toHaveLength(2);
		} finally {
			baselineDb.close();
			incrementalDb.close();
		}
	});

	it("HLC 混合逻辑时钟保持严格单调并能正确推进远端时钟", () => {
		const h1 = tickHlc(null, "dev-a", 1_700_000_000_000);
		const h2 = tickHlc(h1, "dev-a", 1_700_000_000_000);
		const h3 = tickHlc(h2, "dev-a", 1_699_999_999_000);
		expect(compareHlc(h1, h2)).toBeLessThan(0);
		expect(compareHlc(h2, h3)).toBeLessThan(0);

		const remoteFuture = tickHlc(null, "dev-b", 1_700_000_050_000);
		const merged = mergeHlc(h3, remoteFuture, "dev-a", 1_700_000_000_100);
		expect(compareHlc(merged, remoteFuture)).toBeGreaterThan(0);
		expect(compareHlc(merged, h3)).toBeGreaterThan(0);
	});

	it("两台离线设备各自演化不同故事与同一故事的不同分支：错误口令认证失败，正确口令无损幂等合并且零明文密钥泄露", () => {
		const dirA = makeTempDir("dramaticer-sync-a-");
		const dirB = makeTempDir("dramaticer-sync-b-");
		const storeA = StoryStore.open(join(dirA, "a.db"), {
			mediaDir: join(dirA, "media"),
		});
		const storeB = StoryStore.open(join(dirB, "b.db"), {
			mediaDir: join(dirB, "media"),
		});

		try {
			// 1. 构造共同祖先故事 S1 与根楼层 N1（模拟离线前的共同基线）
			const sharedStoryId = "story-shared";
			const sharedRootId = "node-root-1";
			const sharedCreatedAt = "2026-12-01T00:00:00.000Z";
			for (const s of [storeA, storeB]) {
				s.extensionDb
					.prepare(
						"INSERT INTO stories (id, title, created_at, head_node_id, head_revision, edit_revision) VALUES (?, ?, ?, NULL, 0, 0)",
					)
					.run(sharedStoryId, "共同冒险", sharedCreatedAt);
				s.extensionDb
					.prepare(
						"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
					)
					.run(sharedRootId, sharedStoryId, "雾港钟声响起。", sharedCreatedAt);
				s.extensionDb
					.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?")
					.run(sharedRootId, sharedStoryId);
			}

			// 2. 设备 A 离线演化：S1 分支 A、新故事 S-A、带 sync_uid 的玩家锁、角色档案、软删除资产、内容寻址媒体、以及绝不可同步的 app_kv 敏感键
			const nodeA = storeA.appendNode({
				storyId: sharedStoryId,
				parentId: sharedRootId,
				role: "assistant",
				raw: "设备 A 分支：推开灯塔铁门。",
			});
			const storyOnlyA = storeA.createStory({ title: "设备 A 独有故事" });
			const nodeOnlyA = storeA.appendNode({
				storyId: storyOnlyA.id,
				parentId: null,
				role: "user",
				raw: "A 独有开场",
			});
			const editA = storeA.savePlayerEdit({
				storyId: sharedStoryId,
				nodeId: nodeA.id,
				kind: "state",
				target: "character.hp",
				value: 85,
				locked: true,
				syncUid: "sync-edit-a-1",
			});
			const profileA = storeA.createCharacterProfile({
				id: "prof-shared-1",
				name: "守灯人·A版",
				payloadJson: JSON.stringify({ role: "keeper" }),
			});
			const deletedProfileA = storeA.createCharacterProfile({
				id: "prof-deleted-a",
				name: "已弃用角色",
				payloadJson: JSON.stringify({ role: "obsolete" }),
			});
			storeA.deleteCharacterProfile(deletedProfileA.id);
			const blobA = storeA.putMediaBlob({
				content: Uint8Array.from([137, 80, 78, 71, 1, 2, 3, 4]),
				mimeType: "image/png",
				kind: "avatar",
				filename: "keeper.png",
			});
			// 在 app_kv 中写入模拟敏感信息，确认导出绝不包含它
			storeA.setAppValue("secret.test", {
				apiKey: "sk-test-never-sync-1234567890abcdef",
			});

			// 3. 设备 B 离线演化：S1 分支 B、新故事 S-B、玩家编辑、同名档案旧版本
			const nodeB = storeB.appendNode({
				storyId: sharedStoryId,
				parentId: sharedRootId,
				role: "assistant",
				raw: "设备 B 分支：沿着海堤转身离开。",
			});
			const storyOnlyB = storeB.createStory({ title: "设备 B 独有故事" });
			storeB.appendNode({
				storyId: storyOnlyB.id,
				parentId: null,
				role: "user",
				raw: "B 独有开场",
			});
			storeB.savePlayerEdit({
				storyId: sharedStoryId,
				nodeId: nodeB.id,
				kind: "state",
				target: "character.mood",
				value: "alert",
				locked: true,
				syncUid: "sync-edit-b-1",
			});
			storeB.createCharacterProfile({
				id: deletedProfileA.id,
				name: "已弃用角色",
				payloadJson: JSON.stringify({ role: "obsolete" }),
			});

			// 先让设备 B 在较早时间点物化自身 oplog，使设备 A 的删除 HLC 更新
			const earlyMs = 1_733_900_000_000;
			const laterMs = 1_733_900_060_000;
			exportEncryptedSyncDelta(storeB, {
				passphrase: "correct-horse-battery-staple",
				nowMs: earlyMs,
				kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
			});

			const exportedA = exportEncryptedSyncDelta(storeA, {
				passphrase: "correct-horse-battery-staple",
				nowMs: laterMs,
				kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
			});

			// 密文载荷不可明文泄露业务内容或 API Key
			const envelopeJson = JSON.stringify(exportedA.envelope);
			expect(envelopeJson).not.toContain("设备 A 分支");
			expect(envelopeJson).not.toContain("sk-test-never-sync");
			expect(exportedA.summary.entryCount).toBeGreaterThan(0);

			// 4. 错误口令必须触发 AES-256-GCM 认证失败
			expect(() =>
				applyEncryptedSyncDelta(storeB, {
					passphrase: "wrong-passphrase",
					envelope: exportedA.envelope,
				}),
			).toThrow(SyncDecryptionError);

			// 篡改密文认证标签也必须失败
			expect(() =>
				decryptSyncDeltaEnvelope("correct-horse-battery-staple", {
					...exportedA.envelope,
					authTagBase64: Buffer.alloc(16, 0xaa).toString("base64"),
				}),
			).toThrow(SyncDecryptionError);

			// 5. 正确口令合并到设备 B：保留双方分支、零丢失、无明文密钥
			const applied1 = applyEncryptedSyncDelta(storeB, {
				passphrase: "correct-horse-battery-staple",
				envelope: exportedA.envelope,
				nowMs: laterMs + 1000,
			});
			expect(applied1.applied).toBeGreaterThan(0);
			expect(applied1.rejected).toBe(0);
			expect(applied1.nodesInserted).toBeGreaterThanOrEqual(2);
			expect(applied1.playerEditsInserted).toBe(1);
			expect(applied1.mediaBlobsMerged).toBe(1);
			expect(applied1.divergingStoryIds).toContain(sharedStoryId);
			expect(applied1.branchCount).toBeGreaterThanOrEqual(2);

			// 验证设备 B 上 S1 同时完整保留了分支 A 与分支 B（I4 无损）
			expect(storeB.getNode(nodeA.id)?.raw).toBe("设备 A 分支：推开灯塔铁门。");
			expect(storeB.getNode(nodeB.id)?.raw).toBe(
				"设备 B 分支：沿着海堤转身离开。",
			);
			expect(storeB.getStory(storyOnlyA.id)?.title).toBe("设备 A 独有故事");
			expect(storeB.getNode(nodeOnlyA.id)?.raw).toBe("A 独有开场");
			expect(storeB.getStory(storyOnlyB.id)?.title).toBe("设备 B 独有故事");

			// 验证 player_edits 双向保留且按 sync_uid 去重
			const editsOnB = storeB.listPlayerEdits(sharedStoryId);
			expect(editsOnB.map((e) => e.syncUid).sort()).toEqual([
				editA.syncUid,
				"sync-edit-b-1",
			]);

			// 验证资产合并与软删除 LWW 生效
			expect(storeB.getCharacterProfile(profileA.id)?.name).toBe("守灯人·A版");
			expect(storeB.getCharacterProfile(deletedProfileA.id)).toBeNull();
			expect(storeB.getMediaBlobBySha256(blobA.sha256)?.id).toBe(blobA.id);
			// 敏感 app_kv 从未同步过来
			expect(storeB.getAppValue("secret.test")).toBeNull();

			// 6. 幂等性校验：重复应用同一加密信封，applied === 0，分支和记录不重复
			const applied2 = applyEncryptedSyncDelta(storeB, {
				passphrase: "correct-horse-battery-staple",
				envelope: exportedA.envelope,
				nowMs: laterMs + 2000,
			});
			expect(applied2.applied).toBe(0);
			expect(applied2.nodesInserted).toBe(0);
			expect(applied2.playerEditsInserted).toBe(0);
			expect(storeB.listPlayerEdits(sharedStoryId)).toHaveLength(2);

			// 7. 恶意/误注入明文 API Key 或禁止表（app_kv / channels.yaml）的信封必须被安全门禁拒绝
			expect(
				isSyncEntrySafe(
					"app_kv",
					JSON.stringify({ key: "channels.yaml", value: "x" }),
				),
			).toBe(false);
			expect(
				isSyncEntrySafe(
					"stories",
					JSON.stringify({
						id: "s-evil",
						title: "OPENAI_API_KEY=sk-1234567890abcdefghijklmnop",
					}),
				),
			).toBe(false);

			const poisonedEnvelope = encryptSyncDeltaEnvelope(
				"secret-pass",
				{
					version: 1,
					sourceDeviceId: "dev-evil",
					exportedAt: new Date(laterMs + 3000).toISOString(),
					fromSeq: 1,
					toSeq: 2,
					latestHlc: tickHlc(null, "dev-evil", laterMs + 3000),
					entries: [
						{
							seq: 1,
							hlc: tickHlc(null, "dev-evil", laterMs + 3000),
							deviceId: "dev-evil",
							entityTable: "app_kv",
							entityId: "channels.yaml",
							op: "upsert",
							payloadHash: "1".repeat(64),
							payloadJson: JSON.stringify({
								key: "channels.yaml",
								apiKey: "sk-leak-999999999999999999",
							}),
							createdAt: new Date(laterMs + 3000).toISOString(),
						},
						{
							seq: 2,
							hlc: tickHlc(null, "dev-evil", laterMs + 3001),
							deviceId: "dev-evil",
							entityTable: "stories",
							entityId: "story-poisoned",
							op: "upsert",
							payloadHash: "2".repeat(64),
							payloadJson: JSON.stringify({
								id: "story-poisoned",
								title: "sk-ant-secretkey1234567890abcdef",
								created_at: new Date(laterMs + 3001).toISOString(),
							}),
							createdAt: new Date(laterMs + 3001).toISOString(),
						},
					],
				},
				{ kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 } },
			);
			const poisonedSummary = applyEncryptedSyncDelta(storeB, {
				passphrase: "secret-pass",
				envelope: poisonedEnvelope,
			});
			expect(poisonedSummary.applied).toBe(0);
			expect(poisonedSummary.rejected).toBe(2);
			expect(storeB.getStory("story-poisoned")).toBeNull();
		} finally {
			storeA.close();
			storeB.close();
		}
	});

	it("同步合入锁定 player_edits 时递增 edit_revision、物化台账快照，并在活跃重放期间抛出 ReplayConflictError", () => {
		const storeA = StoryStore.open(":memory:");
		const storeB = StoryStore.open(":memory:");
		try {
			const s = storeA.createStory({ title: "并发锁同步回归" });
			const n1 = storeA.appendNode({
				storyId: s.id,
				parentId: null,
				role: "user",
				raw: "一楼",
			});
			const n2 = storeA.appendNode({
				storyId: s.id,
				parentId: n1.id,
				role: "assistant",
				raw: "二楼",
			});
			storeA.setHead(s.id, n2.id);

			const d1 = exportEncryptedSyncDelta(storeA, {
				passphrase: "sync-cas-pass",
				kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: "sync-cas-pass",
				envelope: d1.envelope,
			});

			// A 锁定状态 -> 同步到 B：必须递增 edit_revision 且物化到快照
			editState(storeA, s.id, n2.id, ["mvu", "hp"], 99);
			const d2 = exportEncryptedSyncDelta(storeA, {
				passphrase: "sync-cas-pass",
				sinceSeq: d1.summary.toSeq,
				kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: "sync-cas-pass",
				envelope: d2.envelope,
			});
			expect(storeB.getEditRevision(s.id)).toBe(1);
			expect(storeB.getStateSnapshot(n2.id).state?.mvu).toEqual({ hp: 99 });

			// B 本地修改后再合入远端修改，过期 expectedEditRevision 撤销必须触发 CasConflictError
			const localEditB = editState(storeB, s.id, n2.id, ["mvu", "mp"], 50);
			const staleRev = storeB.getEditRevision(s.id);
			editState(storeA, s.id, n2.id, ["mvu", "hp"], 42);
			const d3 = exportEncryptedSyncDelta(storeA, {
				passphrase: "sync-cas-pass",
				sinceSeq: d2.summary.toSeq,
				kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: "sync-cas-pass",
				envelope: d3.envelope,
			});
			expect(storeB.getEditRevision(s.id)).toBe(staleRev + 1);
			expect(() =>
				appendReversePlayerEdit(storeB, {
					storyId: s.id,
					editId: localEditB.id,
					expectedEditRevision: staleRev,
				}),
			).toThrow(CasConflictError);

			// 活跃重放暂存态期间必须抛出 ReplayConflictError，零状态写入
			const gen = storeB.allocateNextGeneration(s.id);
			storeB.createReplayRun({
				storyId: s.id,
				branchPathHash: "hash-sync-test",
				startNodeId: n1.id,
				endNodeId: n2.id,
				replayGeneration: gen,
				mode: "llm",
			});
			editState(storeA, s.id, n2.id, ["mvu", "hp"], 10);
			const d4 = exportEncryptedSyncDelta(storeA, {
				passphrase: "sync-cas-pass",
				sinceSeq: d3.summary.toSeq,
				kdfParams: { N: 1024, r: 8, p: 1, keyLen: 32 },
			});
			const revBeforeBlocked = storeB.getEditRevision(s.id);
			expect(() =>
				applyEncryptedSyncDelta(storeB, {
					passphrase: "sync-cas-pass",
					envelope: d4.envelope,
				}),
			).toThrow(ReplayConflictError);
			expect(storeB.getEditRevision(s.id)).toBe(revBeforeBlocked);
		} finally {
			storeA.close();
			storeB.close();
		}
	});

	it("双端并发修改同一 (node_id, target) 双向乱序应用后按 max-HLC LWW（同 HLC 按 deviceId/opId 字典序）收敛为 100% 一致快照哈希", () => {
		const kdf = { N: 1024, r: 8, p: 1, keyLen: 32 };
		const pass = "lww-convergence-pass";
		const hashSnapshot = (store: StoryStore, storyId: string, nodeId: string) =>
			createHash("sha256")
				.update(
					JSON.stringify({
						state: store.getStateSnapshot(nodeId).state,
						lockedPaths: store.ports.playerEdits.listLockedStatePaths(
							storyId,
							nodeId,
						),
						lockedHp: store.ports.playerEdits.getLockedEditValue(
							storyId,
							"state",
							JSON.stringify(["mvu", "hp"]),
							nodeId,
						),
						lockedMp: store.ports.playerEdits.getLockedEditValue(
							storyId,
							"state",
							JSON.stringify(["mvu", "mp"]),
							nodeId,
						),
					}),
				)
				.digest("hex");

		const storeA = StoryStore.open(":memory:");
		const storeB = StoryStore.open(":memory:");
		try {
			const s = storeA.createStory({ title: "同格并发 LWW 回归" });
			const n1 = storeA.appendNode({
				storyId: s.id,
				parentId: null,
				role: "assistant",
				raw: "共同基线楼层",
			});
			storeA.setHead(s.id, n1.id);

			const baseDelta = exportEncryptedSyncDelta(storeA, {
				passphrase: pass,
				nowMs: 1_734_000_000_000,
				kdfParams: kdf,
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: pass,
				envelope: baseDelta.envelope,
				nowMs: 1_734_000_000_500,
			});

			// A 在较早时间点修改 (n1, hp) = 60；B 在较晚时间点并发修改同一 (n1, hp) = 95
			editState(storeA, s.id, n1.id, ["mvu", "hp"], 60);
			const deltaA = exportEncryptedSyncDelta(storeA, {
				passphrase: pass,
				sinceSeq: baseDelta.summary.toSeq,
				nowMs: 1_734_000_010_000,
				kdfParams: kdf,
			});

			editState(storeB, s.id, n1.id, ["mvu", "hp"], 95);
			const deltaB = exportEncryptedSyncDelta(storeB, {
				passphrase: pass,
				nowMs: 1_734_000_090_000,
				kdfParams: kdf,
			});

			// 双向交叉应用（A 后收到 B，B 后收到 A）
			applyEncryptedSyncDelta(storeA, {
				passphrase: pass,
				envelope: deltaB.envelope,
				nowMs: 1_734_000_100_000,
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: pass,
				envelope: deltaA.envelope,
				nowMs: 1_734_000_100_000,
			});

			expect(storeA.getStateSnapshot(n1.id).state).toEqual({
				mvu: { hp: 95 },
			});
			expect(storeB.getStateSnapshot(n1.id).state).toEqual({
				mvu: { hp: 95 },
			});
			expect(hashSnapshot(storeA, s.id, n1.id)).toBe(
				hashSnapshot(storeB, s.id, n1.id),
			);

			// 同 HLC 决胜：先按 deviceId 字典序，再按 opId (sync_uid) 字典序；反序单批与双批均须收敛
			const tiedHlc = "0001734000200000-0001-tie";
			const mpTarget = JSON.stringify(["mvu", "mp"]);
			const makeEditEntry = (
				seq: number,
				deviceId: string,
				syncUid: string,
				val: number,
			) => {
				const payloadJson = JSON.stringify({
					sync_uid: syncUid,
					story_id: s.id,
					node_id: n1.id,
					kind: "state",
					target: mpTarget,
					value: JSON.stringify(val),
					locked: 1,
					disabled: 0,
					source: "player",
					note: null,
					created_at: "2026-12-13T00:00:00.000Z",
				});
				return {
					seq,
					hlc: tiedHlc,
					deviceId,
					entityTable: "player_edits",
					entityId: syncUid,
					op: "upsert" as const,
					payloadHash: createHash("sha256").update(payloadJson).digest("hex"),
					payloadJson,
					createdAt: "2026-12-13T00:00:00.000Z",
				};
			};
			const entryLowDev = makeEditEntry(1, "dev-a", "op-999", 10);
			const entryHighDevLowOp = makeEditEntry(2, "dev-z", "op-001", 20);
			const entryHighDevHighOp = makeEditEntry(3, "dev-z", "op-999", 30);

			// A 按 [winner, mid, loser] 反序单批应用
			const envReverse = encryptSyncDeltaEnvelope(
				pass,
				{
					version: 1,
					sourceDeviceId: "dev-relay-1",
					exportedAt: "2026-12-13T00:00:01.000Z",
					fromSeq: 1,
					toSeq: 3,
					latestHlc: tiedHlc,
					entries: [entryHighDevHighOp, entryHighDevLowOp, entryLowDev],
				},
				{ kdfParams: kdf },
			);
			// B 分批乱序应用（先 winner 再 loser）
			const envWinnerOnly = encryptSyncDeltaEnvelope(
				pass,
				{
					version: 1,
					sourceDeviceId: "dev-relay-2",
					exportedAt: "2026-12-13T00:00:01.000Z",
					fromSeq: 1,
					toSeq: 1,
					latestHlc: tiedHlc,
					entries: [entryHighDevHighOp],
				},
				{ kdfParams: kdf },
			);
			const envLosers = encryptSyncDeltaEnvelope(
				pass,
				{
					version: 1,
					sourceDeviceId: "dev-relay-3",
					exportedAt: "2026-12-13T00:00:02.000Z",
					fromSeq: 2,
					toSeq: 3,
					latestHlc: tiedHlc,
					entries: [entryHighDevLowOp, entryLowDev],
				},
				{ kdfParams: kdf },
			);

			applyEncryptedSyncDelta(storeA, {
				passphrase: pass,
				envelope: envReverse,
				nowMs: 1_734_000_210_000,
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: pass,
				envelope: envWinnerOnly,
				nowMs: 1_734_000_210_000,
			});
			applyEncryptedSyncDelta(storeB, {
				passphrase: pass,
				envelope: envLosers,
				nowMs: 1_734_000_220_000,
			});

			expect(storeA.getStateSnapshot(n1.id).state).toEqual({
				mvu: { hp: 95, mp: 30 },
			});
			expect(storeB.getStateSnapshot(n1.id).state).toEqual({
				mvu: { hp: 95, mp: 30 },
			});
			expect(
				storeA.ports.playerEdits.getLockedEditValue(
					s.id,
					"state",
					mpTarget,
					n1.id,
				),
			).toBe(30);
			expect(
				storeB.ports.playerEdits.getLockedEditValue(
					s.id,
					"state",
					mpTarget,
					n1.id,
				),
			).toBe(30);
			expect(hashSnapshot(storeA, s.id, n1.id)).toBe(
				hashSnapshot(storeB, s.id, n1.id),
			);
		} finally {
			storeA.close();
			storeB.close();
		}
	});
});
