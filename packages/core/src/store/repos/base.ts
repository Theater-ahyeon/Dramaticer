import type Database from "better-sqlite3";
import type { AssistantConversation } from "../../domain/assistant.js";
import type { Entity } from "../../domain/entity.js";
import type { LedgerChangeCard } from "../../domain/ledger-records.js";
import type { MemoryEvent, NewMemoryEventInput } from "../../domain/memory.js";
import type { NodesPort, PlayerEditsPort } from "../../domain/ports.js";
import type {
	NewPreferenceEventInput,
	PreferenceEvent,
} from "../../domain/preferences.js";
import type { ReplayRunSummary } from "../../domain/replay.js";
import type { ChunkStrategy } from "../../domain/retrieval.js";
import { storyExists } from "./shared.js";

/**
 * 领域仓储跨领域协作所需的窄回调端口；取代原先的 `this.store` 外观反引，
 * 由组合根在构造仓储时按依赖方向注入。
 */
export interface StoreCrossRepoPorts {
	readonly getEntity: (entityId: string) => Entity | null;
	readonly insertMemoryEvents: (
		events: readonly NewMemoryEventInput[],
	) => MemoryEvent[];
	readonly clearContextPacks: (storyId: string) => void;
	readonly getAssistantConversation: (
		id: string,
	) => AssistantConversation | null;
	readonly recordPreference: (
		input: NewPreferenceEventInput,
	) => PreferenceEvent;
	readonly getLedgerChangeCard: (cardId: string) => LedgerChangeCard | null;
	readonly readPromiseLimit: (storyId: string) => number;
	readonly getActiveStagingReplay: (storyId: string) => ReplayRunSummary | null;
}

export interface StoreRepoDeps {
	readonly nodes: NodesPort;
	readonly playerEdits: PlayerEditsPort;
	readonly embeddingDimensions: number;
	readonly chunkStrategy: ChunkStrategy;
	readonly cross: StoreCrossRepoPorts;
	readonly onBeforeDestructiveOp?: (reason: string) => void;
}

/** 领域仓储共用的连接与窄依赖；严禁反向依赖外观 `StoryStore`。 */
export abstract class StoreRepo {
	constructor(
		protected readonly db: Database.Database,
		protected readonly deps: StoreRepoDeps,
	) {}

	protected storyExists(storyId: string): boolean {
		return storyExists(this.db, storyId);
	}
}
