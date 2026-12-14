import type Database from "better-sqlite3";
import type { ChunkStrategy } from "../../domain/retrieval.js";
import { SqliteLedgerDiffsPort } from "../../store/ports/ledger-diffs-port.js";
import { SqliteNodesPort } from "../../store/ports/nodes-port.js";
import { SqlitePlayerEditsPort } from "../../store/ports/player-edits-port.js";
import { AssistantRepo } from "../../store/repos/assistant.js";
import { BackgroundRepo } from "../../store/repos/background.js";
import { CharacterProfilesRepo } from "../../store/repos/character-profiles.js";
import { DirectorLinesRepo } from "../../store/repos/director-lines.js";
import { DirectorPlanRepo } from "../../store/repos/director-plan.js";
import { EntitiesRepo } from "../../store/repos/entities.js";
import { LedgerRepo } from "../../store/repos/ledger.js";
import { LoreLibrariesRepo } from "../../store/repos/lore-libraries.js";
import { LoreRepo } from "../../store/repos/lore.js";
import { MediaBlobsRepo } from "../../store/repos/media-blobs.js";
import { MemoryRepo } from "../../store/repos/memory.js";
import { NodeAttachmentsRepo } from "../../store/repos/node-attachments.js";
import { NodeFlagsRepo } from "../../store/repos/node-flags.js";
import { NodesRepo } from "../../store/repos/nodes.js";
import { OpeningsRepo } from "../../store/repos/openings.js";
import { OutlineRepo } from "../../store/repos/outline.js";
import { PersonasRepo } from "../../store/repos/personas.js";
import { ReplayRepo } from "../../store/repos/replay.js";
import { SandboxRepo } from "../../store/repos/sandbox.js";
import { ScenesRepo } from "../../store/repos/scenes.js";
import { StoriesRepo } from "../../store/repos/stories.js";
import { StoryCastMembersRepo } from "../../store/repos/story-cast-members.js";
import { StoryPurgeRepo } from "../../store/repos/story-purge.js";
import { SyncOplogRepo } from "../../store/repos/sync-oplog.js";
import { TextTransformsRepo } from "../../store/repos/text-transforms.js";
import { TurnsRepo } from "../../store/repos/turns.js";
import { UsageRepo } from "../../store/repos/usage.js";
import { WorldCodexRepo } from "../../store/repos/world-codex.js";
import { WritingPresetsRepo } from "../../store/repos/writing-presets.js";
import type { Repos } from "../../store/story-store-types.js";
import { buildStoreRepoDeps } from "../../store/uow.js";
import {
	type AssistantRepository,
	createAssistantRepository,
} from "./assistant.js";
import {
	type AuthoringLibraryRepository,
	createAuthoringLibraryRepository,
} from "./authoring-library.js";
import {
	type DirectionRepository,
	createDirectionRepository,
} from "./direction.js";
import {
	type KnowledgeRepository,
	createKnowledgeRepository,
} from "./knowledge.js";
import {
	type NarrativeRepository,
	createNarrativeRepository,
} from "./narrative.js";
import { type RuntimeRepository, createRuntimeRepository } from "./runtime.js";
import { type StoryRepository, createStoryRepository } from "./story.js";

export interface CoreRepos {
	readonly story: StoryRepository;
	readonly narrative: NarrativeRepository;
	readonly direction: DirectionRepository;
	readonly knowledge: KnowledgeRepository;
	readonly runtime: RuntimeRepository;
	readonly assistant: AssistantRepository;
	readonly authoringLibrary: AuthoringLibraryRepository;
}

export interface RepositoryAssemblyInput {
	readonly embeddingDimensions: number;
	readonly chunkStrategy: ChunkStrategy;
	readonly mediaDir?: string;
	readonly onBeforeDestructiveOp?: (reason: string) => void;
}

export interface AssembledRepositories {
	readonly repos: CoreRepos;
	readonly slots: Repos;
}

export function assembleRepositories(
	db: Database.Database,
	input: RepositoryAssemblyInput,
): AssembledRepositories {
	class SlotHolder {
		slots!: Repos;
	}
	const holder = new SlotHolder();
	const nodesPort = new SqliteNodesPort(db, (node) =>
		holder.slots.nodes.indexNodeChunks(node),
	);
	const playerEditsPort = new SqlitePlayerEditsPort(db, nodesPort);
	const ledgerDiffsPort = new SqliteLedgerDiffsPort(
		db,
		nodesPort,
		playerEditsPort,
	);
	const deps = buildStoreRepoDeps({
		nodes: nodesPort,
		playerEdits: playerEditsPort,
		embeddingDimensions: input.embeddingDimensions,
		chunkStrategy: input.chunkStrategy,
		onBeforeDestructiveOp: input.onBeforeDestructiveOp,
		getRepos: () => holder.slots,
	});
	const args = [db, deps] as const;
	holder.slots = {
		stories: new StoriesRepo(...args),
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
		memory: new MemoryRepo(...args),
		"director-plan": new DirectorPlanRepo(...args),
		lore: new LoreRepo(...args),
		turns: new TurnsRepo(...args),
		assistant: new AssistantRepo(...args),
		background: new BackgroundRepo(...args),
		replay: new ReplayRepo(...args),
		sandbox: new SandboxRepo(...args),
		worldCodex: new WorldCodexRepo(...args),
		personas: new PersonasRepo(...args),
		characterProfiles: new CharacterProfilesRepo(...args),
		loreLibraries: new LoreLibrariesRepo(...args),
		textTransforms: new TextTransformsRepo(...args),
		storyCastMembers: new StoryCastMembersRepo(...args),
		storyPurge: new StoryPurgeRepo(db, deps, input.mediaDir),
		mediaBlobs: new MediaBlobsRepo(db, input.mediaDir),
		nodeFlags: new NodeFlagsRepo(...args),
		nodeAttachments: new NodeAttachmentsRepo(...args),
		writingPresets: new WritingPresetsRepo(...args),
		syncOplog: new SyncOplogRepo(...args),
		usage: new UsageRepo(...args),
	};
	const { slots } = holder;
	const repos: CoreRepos = Object.freeze({
		story: createStoryRepository(
			slots.stories,
			slots.storyCastMembers,
			slots.mediaBlobs,
		),
		narrative: createNarrativeRepository(
			slots.nodesPort,
			slots.nodes,
			slots.ledgerDiffsPort,
			slots.playerEditsPort,
			slots.ledger,
			slots.nodeFlags,
			slots.nodeAttachments,
		),
		direction: createDirectionRepository(
			slots.scenes,
			slots["director-lines"],
			slots.outline,
			slots.openings,
			slots["director-plan"],
		),
		knowledge: createKnowledgeRepository(
			slots.entities,
			slots.memory,
			slots.lore,
			slots.worldCodex,
			slots.loreLibraries,
		),
		runtime: createRuntimeRepository(
			slots.turns,
			slots.background,
			slots.replay,
			slots.sandbox,
			slots.storyPurge,
			slots.syncOplog,
			slots.usage,
		),
		assistant: createAssistantRepository(slots.assistant),
		authoringLibrary: createAuthoringLibraryRepository(
			slots.personas,
			slots.characterProfiles,
			slots.textTransforms,
			slots.writingPresets,
		),
	});
	return { repos, slots };
}
