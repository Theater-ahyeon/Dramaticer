// StoryStore 组合根：打开数据库、迁移、UoW 事务与领域仓储委托。
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import type { UnitOfWork, UnitOfWorkPorts } from "../domain/ports.js";
import {
	type ChunkStrategy,
	DEFAULT_CHUNK_STRATEGY,
	isChunkStrategy,
} from "../domain/retrieval.js";
import { ensurePreMigrationSnapshot } from "./migration-snapshot.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	LATEST_SCHEMA_VERSION,
	applyMigrations,
	buildMigrations,
} from "./migrations.js";
import { SqliteLedgerDiffsPort } from "./ports/ledger-diffs-port.js";
import { SqliteNodesPort } from "./ports/nodes-port.js";
import { SqlitePlayerEditsPort } from "./ports/player-edits-port.js";
import { AssistantRepo } from "./repos/assistant.js";
import { BackgroundRepo } from "./repos/background.js";
import { CanonRepo } from "./repos/canon.js";
import { DirectorLinesRepo } from "./repos/director-lines.js";
import { DirectorPlanRepo } from "./repos/director-plan.js";
import { EntitiesRepo } from "./repos/entities.js";
import { ImagesRepo } from "./repos/images.js";
import { LedgerRepo } from "./repos/ledger.js";
import { LoreRepo } from "./repos/lore.js";
import { MemoryRepo } from "./repos/memory.js";
import { NodesRepo } from "./repos/nodes.js";
import { OpeningsRepo } from "./repos/openings.js";
import { OutlineRepo } from "./repos/outline.js";
import { ReplayRepo } from "./repos/replay.js";
import { SandboxRepo } from "./repos/sandbox.js";
import { ScenesRepo } from "./repos/scenes.js";
import {
	type StoryStoreOpenOptions,
	assertNonEmptyString,
} from "./repos/shared.js";
import { StoriesRepo } from "./repos/stories.js";
import { TurnsRepo } from "./repos/turns.js";
import { WorldCodexRepo } from "./repos/world-codex.js";
import {
	REPOS,
	type Repos,
	type StoryStoreMethods,
	attachStoryStoreDelegates,
} from "./story-store-delegates.js";
import {
	SqliteUnitOfWork,
	buildStoreRepoDeps,
	createUnitOfWorkPorts,
} from "./uow.js";

export type { CreateStoryInput } from "./repos/stories.js";
export type { AppendNodeInput } from "./repos/nodes.js";
export type {
	SearchChunksOptions,
	ChunkSearchMatch,
	ChunkWithoutVector,
	ChunkVectorInput,
	ChunkVectorForNode,
	SearchVectorsOptions,
	VectorSearchMatch,
	RecordEventExtractionsInput,
} from "./repos/memory.js";
export type { StoryStoreOpenOptions } from "./repos/shared.js";
export type {
	ListEntitiesOptions,
	ResolveEntitiesOptions,
} from "./repos/entities.js";
export type {
	EnqueueBackgroundJobsInput,
	EnqueueStoryBackgroundJobsInput,
	ListBackgroundJobsOptions,
	CountBackgroundJobsOptions,
	FailBackgroundJobInput,
} from "./repos/background.js";
export type {
	ListBlueprintSuggestionsOptions,
	SaveBlueprintSuggestionsInput,
} from "./repos/outline.js";
export type {
	CanonChapterExtractionDefaults,
	CanonChapterExtractionPatch,
	CanonChapterSplitResult,
	CanonChapterUpdate,
	CanonChunkResultsInput,
	CanonCompiledEntityInput,
	CanonEntityInput,
	CanonEventTimelinePatch,
	CanonStorySettingsUpdate,
	CreateCanonBookInput,
	AppendCanonEventEditInput,
	SaveCanonCursorInput,
	SaveStoryCanonBindingInput,
} from "./repos/canon.js";

export interface StoryStore extends StoryStoreMethods {}

// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: StoryStore 的公开仓储委托方法通过原型转发挂载
export class StoryStore {
	readonly [REPOS]: Repos;
	readonly ports: UnitOfWorkPorts;
	readonly uow: UnitOfWork;
	readonly #db: Database.Database;
	readonly #embeddingDimensions: number;

	private constructor(
		db: Database.Database,
		embeddingDimensions: number,
		chunkStrategy: ChunkStrategy,
	) {
		this.#db = db;
		this.#embeddingDimensions = embeddingDimensions;
		const nodesPort = new SqliteNodesPort(db, (node) =>
			this[REPOS].nodes.indexNodeChunks(node),
		);
		const playerEditsPort = new SqlitePlayerEditsPort(db, nodesPort);
		const ledgerDiffsPort = new SqliteLedgerDiffsPort(
			db,
			nodesPort,
			playerEditsPort,
		);
		const repoDeps = buildStoreRepoDeps({
			nodes: nodesPort,
			playerEdits: playerEditsPort,
			embeddingDimensions,
			chunkStrategy,
			getRepos: () => this[REPOS],
		});
		const args = [db, repoDeps] as const;
		this[REPOS] = {
			stories: new StoriesRepo(...args),
			canon: new CanonRepo(...args),
			entities: new EntitiesRepo(...args),
			nodesPort,
			nodes: new NodesRepo(...args),
			ledgerDiffsPort,
			playerEditsPort,
			ledger: new LedgerRepo(...args),
			scenes: new ScenesRepo(...args),
			"director-lines": new DirectorLinesRepo(...args),
			outline: new OutlineRepo(...args),
			openings: new OpeningsRepo(...args),
			images: new ImagesRepo(...args),
			memory: new MemoryRepo(...args),
			"director-plan": new DirectorPlanRepo(...args),
			lore: new LoreRepo(...args),
			turns: new TurnsRepo(...args),
			assistant: new AssistantRepo(...args),
			background: new BackgroundRepo(...args),
			replay: new ReplayRepo(...args),
			sandbox: new SandboxRepo(...args),
			worldCodex: new WorldCodexRepo(...args),
		};
		this.ports = createUnitOfWorkPorts({
			...this[REPOS],
			nodes: nodesPort,
			ledgerDiffs: ledgerDiffsPort,
			playerEdits: playerEditsPort,
			directorLines: this[REPOS]["director-lines"],
			directorPlan: this[REPOS]["director-plan"],
			preferences: this[REPOS].nodes,
			replay: this[REPOS].replay,
			worldCodex: this[REPOS].worldCodex,
		});
		this.uow = new SqliteUnitOfWork(db, this.ports);
	}

	static open(path: string, options: StoryStoreOpenOptions = {}): StoryStore {
		assertNonEmptyString(path, "数据库路径");
		const embeddingDimensions =
			options.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
		const chunkStrategy = options.chunkStrategy ?? DEFAULT_CHUNK_STRATEGY;
		if (!isChunkStrategy(chunkStrategy)) {
			throw new Error(`分块策略不合法：${String(chunkStrategy)}`);
		}
		const db = new Database(path);
		db.pragma("foreign_keys = ON");
		const store = new StoryStore(db, embeddingDimensions, chunkStrategy);
		try {
			sqliteVec.load(db);
			ensurePreMigrationSnapshot(db, path, LATEST_SCHEMA_VERSION);
			applyMigrations(db, buildMigrations(embeddingDimensions));
			store.#assertEmbeddingDimensions();
			store.#backfillChunks();
		} catch (error) {
			db.close();
			throw error;
		}
		return store;
	}

	close(): void {
		this.#db.close();
	}

	getSchemaVersion(): number {
		return this.#db.pragma("user_version", { simple: true }) as number;
	}

	/**
	 * 校验数据库里的 vec0 表维度与本次打开使用的配置一致。
	 * vec0 的维度创建后不能修改，维度不一致时写入与检索都会失败。
	 */
	#assertEmbeddingDimensions(): void {
		const row = this.#db
			.prepare("SELECT sql FROM sqlite_master WHERE name = 'chunk_vectors'")
			.get() as { readonly sql: string } | undefined;
		if (!row) throw new Error("数据库缺少 chunk_vectors 表");
		const match = /embedding\s+float\[(\d+)\]/i.exec(row.sql);
		if (!match) throw new Error("无法从 chunk_vectors 表读取向量维度");
		const actual = Number(match[1]);
		if (actual !== this.#embeddingDimensions) {
			throw new Error(
				`数据库的向量维度是 ${actual}，与配置的 ${this.#embeddingDimensions} 不一致`,
			);
		}
	}

	/**
	 * 为还没有任何块的楼层补建索引。迁移后首次打开会覆盖全部旧楼层；
	 * 空文本的楼层没有块，下次打开会再次尝试，但不会产生重复行。
	 */
	#backfillChunks(): void {
		const nodes = this.#db
			.prepare(
				`SELECT id, story_id, raw FROM nodes
				WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE chunks.node_id = nodes.id)
				ORDER BY row_id ASC`,
			)
			.all() as {
			readonly id: string;
			readonly story_id: string;
			readonly raw: string;
		}[];
		if (nodes.length === 0) return;
		this.#db.transaction(() => {
			for (const node of nodes) {
				this[REPOS].nodes.indexNodeChunks({
					id: node.id,
					storyId: node.story_id,
					raw: node.raw,
				});
			}
		})();
	}
}

attachStoryStoreDelegates(StoryStore.prototype);
