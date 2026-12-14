import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CasConflictError } from "../src/domain/cas.js";
import { CoreDb } from "../src/storage/core-db.js";

const tempDirs: string[] = [];
const openDatabases: CoreDb[] = [];

function openCore(): CoreDb {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-storage-repos-"));
	tempDirs.push(dir);
	const db = CoreDb.open(join(dir, "core.sqlite"));
	openDatabases.push(db);
	return db;
}

afterEach(() => {
	for (const db of openDatabases.splice(0)) db.close();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	}
});

function scalar(db: CoreDb, sql: string, ...params: string[]): unknown {
	return db.ports.sqlite.prepare(sql).get(...params);
}

describe("CoreDb domain repositories", () => {
	it("装配七个仓储并完整承接 32 个槽位", () => {
		const db = openCore();
		expect(Object.keys(db.repos).sort()).toEqual([
			"assistant",
			"authoringLibrary",
			"direction",
			"knowledge",
			"narrative",
			"runtime",
			"story",
		]);
		expect(db.repos.story.createStory({ id: "s1", title: "故事" }).id).toBe(
			"s1",
		);
		expect(db.repos.story.listStories().map((story) => story.id)).toEqual([
			"s1",
		]);
	});

	it("NarrativeRepository 只新增节点，并保留修订号与 CAS", () => {
		const db = openCore();
		const story = db.repos.story.createStory({ id: "s1", title: "故事" });
		const first = db.repos.narrative.appendNode({
			id: "n1",
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "第一版",
		});
		expect(db.repos.narrative.getHeadState(story.id).headRevision).toBe(1);
		const edited = db.repos.narrative.editNode(first.id, "第二版");
		expect(edited.id).not.toBe(first.id);
		expect(edited.raw).toBe("第二版");
		expect(db.repos.narrative.getNode(first.id)?.raw).toBe("第一版");
		expect(db.repos.narrative.listStoryNodes(story.id)).toHaveLength(2);
		expect(db.repos.narrative.getHeadState(story.id).headRevision).toBe(2);
		expect(() =>
			db.repos.narrative.setHead(story.id, first.id, {
				expectedRevision: 1,
			}),
		).toThrow(CasConflictError);
		expect("updateNode" in db.repos.narrative).toBe(false);
		expect("deleteNode" in db.repos.narrative).toBe(false);
		expect(() =>
			db.ports.sqlite.exec("UPDATE nodes SET raw = '篡改' WHERE id = 'n1'"),
		).toThrow();
		expect(scalar(db, "SELECT raw FROM nodes WHERE id = 'n1'")).toEqual({
			raw: "第一版",
		});
	});

	it("DirectionRepository 校验楼层关联并尊重玩家锁", () => {
		const db = openCore();
		db.repos.story.createStory({ id: "s1", title: "故事" });
		db.repos.story.createStory({ id: "s2", title: "另一个故事" });
		const node = db.repos.narrative.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "正文",
		});
		const line = {
			id: "line-1",
			kind: "main" as const,
			who: "旅人",
			want: "回家",
			obstacle: "暴雪",
			countdown: null,
			preparations: [],
		};
		expect(() =>
			db.repos.direction.saveDirectorLines({
				nodeId: node.id,
				storyId: "s2",
				diffs: [{ action: "set", line }],
			}),
		).toThrow(/storyId 与楼层所属故事不一致/);
		db.repos.narrative.savePlayerEdit({
			storyId: "s1",
			kind: "line",
			target: line.id,
			value: line,
			locked: true,
		});
		expect(() =>
			db.repos.direction.saveDirectorLines({
				nodeId: node.id,
				storyId: "s1",
				diffs: [{ action: "set", line }],
			}),
		).toThrow(/玩家锁定/);
	});

	it("KnowledgeRepository 与 AuthoringLibraryRepository 可读写", () => {
		const db = openCore();
		db.repos.story.createStory({ id: "s1", title: "故事" });
		const entity = db.repos.knowledge.upsertEntity({
			storyId: "s1",
			kind: "character",
			name: "旅人",
			source: "fixture",
		});
		expect(db.repos.knowledge.getEntity(entity.id)?.name).toBe("旅人");
		const persona = db.repos.authoringLibrary.createPersona({
			id: "p1",
			name: "叙述者",
			description: "冷静",
		});
		expect(db.repos.authoringLibrary.getPersona(persona.id)?.name).toBe(
			"叙述者",
		);
	});

	it("RuntimeRepository 与 AssistantRepository 可读写并校验助手关联", () => {
		const db = openCore();
		db.repos.story.createStory({ id: "s1", title: "故事" });
		const node = db.repos.narrative.appendNode({
			id: "u1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "出发",
		});
		const run = db.repos.runtime.startTurnRun({
			runId: "run-1",
			storyId: "s1",
			userNodeId: node.id,
			mode: "fast",
		});
		expect(db.repos.runtime.getTurnRun(run.runId)?.status).toBe("running");
		db.repos.runtime.setSandboxStorageItem("s1", "local", "key", "value");
		expect(db.repos.runtime.getSandboxStorageUsageBytes("s1")).toBe(8);
		const conversation = db.repos.assistant.createAssistantConversation({
			id: "a1",
			storyId: "s1",
			skill: "write",
		});
		expect(
			db.repos.assistant.getAssistantConversation(conversation.id),
		).toEqual(conversation);
		const card = {
			id: "card-1",
			storyId: "s1",
			source: "assistant" as const,
			assistantConversationId: "missing",
			sourceNodeId: node.id,
			text: "修改",
			diffs: [{ path: ["mvu", "value"], op: "set" as const, value: 1 }],
			before: [{ path: ["mvu", "value"], existed: false }],
			status: "pending" as const,
		};
		expect(() => db.repos.narrative.insertLedgerChangeCard(card)).toThrow(
			/助手会话不存在/,
		);
	});

	it("UnitOfWork 回滚跨域写入，不留下半成品", () => {
		const db = openCore();
		expect(() =>
			db.uow.run(() => {
				db.repos.story.createStory({ id: "rolled-back", title: "故事" });
				db.repos.authoringLibrary.createPersona({
					id: "rolled-back",
					name: "人设",
					description: "描述",
				});
				throw new Error("停止写入");
			}),
		).toThrow("停止写入");
		expect(db.repos.story.getStory("rolled-back")).toBeNull();
		expect(db.repos.authoringLibrary.getPersona("rolled-back")).toBeNull();
	});
});
