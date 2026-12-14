import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { CasConflictError } from "../src/domain/cas.js";
import type { UnitOfWork, UnitOfWorkPorts } from "../src/domain/ports.js";
import { CoreDb } from "../src/storage/core-db.js";
import { assembleRepositories } from "../src/storage/repos/index.js";
import { configureSqliteConnection } from "../src/store/housekeeping.js";
import {
	LATEST_SCHEMA_VERSION,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";
import { tryLoadSqliteVec } from "../src/store/sqlite-driver.js";
import {
	REPOS,
	type Repos,
	type StoryStoreMethods,
	attachStoryStoreDelegates,
	runWithStoreReadScope,
} from "../src/store/story-store-delegates.js";
import {
	StoryStore,
	type StoryStoreOpenOptions,
} from "../src/store/story-store.js";
import {
	SqliteUnitOfWork,
	createSqliteExtensionPort,
	createUnitOfWorkPorts,
} from "../src/store/uow.js";

const CORE_DB = Symbol.for("dramaticer.StoryStore.coreDb");
const tempDirs: string[] = [];
const openStores: StoryStore[] = [];
const openDatabases: Database.Database[] = [];

afterEach(() => {
	for (const store of openStores.splice(0)) store.close();
	for (const db of openDatabases.splice(0)) db.close();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	}
});

function databasePath(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-facade-diff-"));
	tempDirs.push(dir);
	return join(dir, "story.db");
}

function prepareDatabase(path: string): Database.Database {
	const db = new Database(path);
	openDatabases.push(db);
	configureSqliteConnection(db, true);
	const vec0Available = tryLoadSqliteVec(db);
	applyMigrations(db, buildMigrations(1536, { vec0Available }));
	return db;
}

class LegacyRepositoryStore {
	readonly [REPOS]: Repos;
	readonly #ports: UnitOfWorkPorts;
	readonly uow: SqliteUnitOfWork;

	constructor(db: Database.Database, options: StoryStoreOpenOptions = {}) {
		const assembled = assembleRepositories(db, {
			embeddingDimensions: options.embeddingDimensions ?? 1536,
			chunkStrategy: options.chunkStrategy ?? "parent-child",
			mediaDir: options.mediaDir,
		});
		this[REPOS] = assembled.slots;
		this.#ports = createUnitOfWorkPorts(() => ({
			...assembled.slots,
			sqlite: createSqliteExtensionPort(() => db),
			nodes: assembled.slots.nodesPort,
			ledgerDiffs: assembled.slots.ledgerDiffsPort,
			playerEdits: assembled.slots.playerEditsPort,
			directorLines: assembled.slots["director-lines"],
			directorPlan: assembled.slots["director-plan"],
			preferences: assembled.slots.nodes,
		}));
		this.uow = new SqliteUnitOfWork(db, this.#ports);
	}

	withReadScope<T>(fn: () => T): T {
		return runWithStoreReadScope(this, fn);
	}
}

attachStoryStoreDelegates(LegacyRepositoryStore.prototype);
type LegacyStoryStore = LegacyRepositoryStore & StoryStoreMethods;

function openLegacyStore(
	db: Database.Database,
	options: StoryStoreOpenOptions,
): LegacyStoryStore {
	return new LegacyRepositoryStore(db, options) as LegacyStoryStore;
}

function captureError(fn: () => unknown): unknown {
	try {
		fn();
	} catch (error) {
		return error;
	}
	throw new Error("操作应当抛出异常");
}

function normalize(value: unknown): unknown {
	if (typeof value === "string") {
		return value
			.replace(
				/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi,
				"<uuid>",
			)
			.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<time>");
	}
	if (Array.isArray(value)) return value.map(normalize);
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, normalize(item)]),
		);
	}
	return value;
}

function snapshot(path: string): unknown {
	const db = new Database(path, { readonly: true });
	try {
		tryLoadSqliteVec(db);
		const tables = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
			)
			.all() as { readonly name: string }[];
		return Object.fromEntries(
			tables.map(({ name }) => {
				const rows = db.prepare(`SELECT * FROM "${name}"`).all().map(normalize);
				rows.sort((left, right) =>
					JSON.stringify(left).localeCompare(JSON.stringify(right)),
				);
				return [name, rows];
			}),
		);
	} finally {
		db.close();
	}
}

function exercise(
	api: StoryStoreMethods & {
		withReadScope<T>(fn: () => T): T;
		uow: UnitOfWork;
	},
): unknown {
	const result: Record<string, unknown> = {};
	result.story = api.createStory({ id: "story-1", title: "门面差分" });
	result.cacheIdentity = api.withReadScope(() => {
		const first = api.getStory("story-1");
		return first === api.getStory("story-1");
	});
	api.setStoryValue("story-1", "cache-key", "before");
	result.cachedBefore = api.withReadScope(() => {
		const first = api.getStoryValue("story-1", "cache-key");
		api.setStoryValue("story-1", "cache-key", "after");
		return [first, api.getStoryValue("story-1", "cache-key")];
	});
	const root = api.appendNode({
		id: "root",
		storyId: "story-1",
		parentId: null,
		role: "system",
		raw: "系统原文",
	});
	const user = api.appendNode({
		id: "user",
		storyId: "story-1",
		parentId: root.id,
		role: "user",
		raw: "玩家原文",
	});
	const assistant = api.appendNode({
		id: "assistant",
		storyId: "story-1",
		parentId: user.id,
		role: "assistant",
		raw: "旧回复",
	});
	result.swipe = api.swipeNode(assistant.id, "滑动回复");
	result.edit = api.editNode(assistant.id, "编辑回复");
	result.variant = api.appendReplyVariant(assistant.id, "重掷回复");
	result.original = api.getNode(assistant.id);
	result.head = api.getHeadState("story-1");
	result.path = api.getPathToHead("story-1");
	result.cas = captureError(() =>
		api.appendNode({
			id: "stale",
			storyId: "story-1",
			parentId: user.id,
			role: "assistant",
			raw: "过期写入",
			cas: { expectedHeadId: assistant.id, expectedRevision: 2 },
		}),
	);
	result.casName = result.cas instanceof CasConflictError;
	result.casStatus =
		result.cas instanceof CasConflictError ? result.cas.statusCode : null;
	result.casDetails =
		result.cas instanceof CasConflictError ? result.cas.details : null;
	result.lock = api.savePlayerEdit({
		storyId: "story-1",
		kind: "line",
		target: "line-locked",
		value: { text: "玩家文本" },
		locked: true,
	});
	result.lockRejection = captureError(() =>
		api.saveDirectorLines({
			nodeId: assistant.id,
			storyId: "story-1",
			diffs: [
				{
					action: "set",
					line: {
						id: "line-locked",
						kind: "main",
						who: "旅人",
						want: "回家",
						obstacle: "暴雪",
						countdown: null,
						preparations: [],
					},
				},
			],
		}),
	);
	result.lockRejectionMessage =
		result.lockRejection instanceof Error
			? result.lockRejection.message
			: String(result.lockRejection);
	result.rollback = captureError(() =>
		api.uow.run(({ stories, personas }) => {
			stories.createStory({ id: "rolled-back", title: "回滚" });
			personas.createPersona({
				id: "rolled-back",
				name: "人设",
				description: "描述",
			});
			throw new Error("停止写入");
		}),
	);
	result.rollbackState = [
		api.getStory("rolled-back"),
		api.getPersona("rolled-back"),
	];
	const [job] = api.enqueueStoryBackgroundJobs({
		storyId: "story-1",
		kinds: ["memory"],
	});
	api.startBackgroundJob(job.id);
	api.setHead("story-1", assistant.id);
	result.backgroundAfterHeadMove = api.getBackgroundJob(job.id);
	result.entity = api.upsertEntity({
		storyId: "story-1",
		kind: "character",
		name: "旅人",
		source: "fixture",
	});
	result.persona = api.createPersona({
		id: "persona-1",
		name: "叙述者",
		description: "冷静",
	});
	result.conversation = api.createAssistantConversation({
		id: "conversation-1",
		storyId: "story-1",
		skill: "write",
	});
	result.turn = api.startTurnRun({
		runId: "turn-1",
		storyId: "story-1",
		userNodeId: user.id,
		mode: "fast",
	});
	api.setSandboxStorageItem("story-1", "local", "key", "value");
	result.sandbox = api.getSandboxStorageUsageBytes("story-1");
	result.usage = api.recordLlmUsage({
		storyId: "story-1",
		sourceRef: "usage-1",
		channel: "main",
		role: "writer",
		source: "turn",
		model: "fixture-model",
		promptTokens: 10,
		completionTokens: 5,
	});
	return result;
}

describe("StoryStore 七仓储门面差分", () => {
	it("委托 CoreDb，并与旧槽位路径结果及数据库副作用完全一致", () => {
		const legacyPath = databasePath();
		const facadePath = databasePath();
		const legacyDb = prepareDatabase(legacyPath);
		const legacy = openLegacyStore(legacyDb, { mediaDir: "unused" });
		const facade = StoryStore.open(facadePath, { mediaDir: "unused" });
		openStores.push(facade);
		expect(Reflect.get(facade, CORE_DB)).toBeInstanceOf(CoreDb);
		expect(facade.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);

		const legacyResult = exercise(legacy);
		const facadeResult = exercise(facade);
		expect(normalize(facadeResult)).toEqual(normalize(legacyResult));
		expect(normalize(snapshot(facadePath))).toEqual(
			normalize(snapshot(legacyPath)),
		);
	});

	it("CoreDb 工作单元回滚跨域写入", () => {
		const path = databasePath();
		const facade = StoryStore.open(path);
		openStores.push(facade);
		expect(() =>
			facade.uow.run(({ stories, personas }) => {
				stories.createStory({ id: "rolled-back", title: "回滚" });
				personas.createPersona({
					id: "rolled-back",
					name: "人设",
					description: "描述",
				});
				throw new Error("停止写入");
			}),
		).toThrow("停止写入");
		expect(facade.getStory("rolled-back")).toBeNull();
		expect(facade.getPersona("rolled-back")).toBeNull();
	});
});
