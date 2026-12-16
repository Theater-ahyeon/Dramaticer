import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type GroupChatSpeakerContext,
	type LlmResult,
	type LlmStreamingClient,
	StoryStore,
	buildGroupChatSpeakerContext,
	createDefaultContextTemplate,
	createHistorySlotProvider,
	createStateSlotProvider,
	createStaticSlotProvider,
	readKnowledgeView,
	readMemorySecrets,
	runChatTurn,
} from "../src/index.js";

type CreationOrder = "a-first" | "n-first";
const ORDERS: readonly CreationOrder[] = ["a-first", "n-first"];

const NAME_SECRET_TEXT = "本名优先秘密-NAME-417";
const ID_SECRET_TEXT = "显式ID秘密-ID-824";
const UNIQUE_ALIAS_SECRET_TEXT = "唯一别名秘密-ALIAS-936";
const AMBIGUOUS_SECRET_TEXT = "共享别名不猜人-AMBIG-508";
const ALIAS_BELIEF_SECRET_TEXT = "唯一别名误解归属-BELIEF-272";
const AMBIGUOUS_BELIEF_SECRET_TEXT = "共享别名误解不扩张-AMBEL-615";
const LEDGER_SECRET_TEXT = "台账写入给本名角色-LEDGER-739";
const L_OWN_SECRET_TEXT = "陆客自己的独立事实-LOWN-319";
const MISTAKEN_NAME = "仍以为暗格在门房抽屉";
const MISTAKEN_ALIAS = "仍以为钥匙挂在门厅墙上";
const MISTAKEN_SHARED = "仍以为掌柜把暗格钥匙交给外人";
const FLOOR_NAME_MARKER = "FLOOR_NAME_MARKER_5c1";
const FLOOR_UNIQUE_MARKER = "FLOOR_UNIQUE_MARKER_a72";
const FLOOR_SHARED_MARKER = "FLOOR_SHARED_MARKER_8e4";
const LEDGER_MISTAKEN_N = "仍以为阿澈没有把暗格的事告诉过任何人";

const USAGE = {
	promptTokens: 10,
	completionTokens: 20,
	totalTokens: 30,
	reasoningTokens: 0,
	cachedTokens: 0,
};

interface AliasFixture {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly entities: {
		readonly A: string;
		readonly N: string;
		readonly L: string;
	};
	readonly profiles: {
		readonly A: string;
		readonly N: string;
		readonly L: string;
	};
	readonly headId: string;
	readonly floorIds: {
		readonly name: string;
		readonly unique: string;
		readonly shared: string;
	};
}

interface LedgerFixture {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly entities: {
		readonly A: string;
		readonly N: string;
		readonly L: string;
	};
	readonly profiles: {
		readonly A: string;
		readonly N: string;
		readonly L: string;
	};
	readonly rootId: string;
	readonly altAssistantId: string;
}

function tempDbPath(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-alias-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
	});
	return join(dir, "story.db");
}

function contextMessages(context: GroupChatSpeakerContext): {
	readonly role: "user" | "assistant" | "system";
	readonly content: string;
}[] {
	return [
		...context.derivedHistory.map((entry) => ({
			role:
				entry.role === "assistant" ? ("assistant" as const) : ("user" as const),
			content: entry.content,
		})),
		...context.hotSuffix.map((message) => ({
			role: message.role === "system" ? ("system" as const) : ("user" as const),
			content: String(message.content),
		})),
	];
}

function inputText(context: GroupChatSpeakerContext): string {
	return contextMessages(context)
		.map((message) => `${message.role}:${message.content}`)
		.join("\n");
}

function visibleIds(context: GroupChatSpeakerContext): string[] {
	return context.visibleSecrets.map((secret) => secret.id);
}

function historyOf(
	context: GroupChatSpeakerContext,
	nodeId: string,
): GroupChatSpeakerContext["derivedHistory"][number] | undefined {
	return context.derivedHistory.find((entry) => entry.nodeId === nodeId);
}

function streamingClient(text: string): LlmStreamingClient {
	const result: LlmResult = {
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: USAGE,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
	return {
		async complete() {
			return result;
		},
		stream() {
			return {
				async *[Symbol.asyncIterator]() {
					yield { type: "text_delta" as const, delta: text };
				},
				async result() {
					return result;
				},
			};
		},
	};
}

function chatProviders(store: StoryStore) {
	return {
		character: createStaticSlotProvider(
			[{ role: "system", content: "你扮演夜班掌柜阿澈。" }],
			"card:阿澈",
		),
		history: createHistorySlotProvider(store, { limit: 10 }),
		situation: createStateSlotProvider(store),
	};
}

function createProfilesAndCast(
	store: StoryStore,
	storyId: string,
	entityIds: { readonly A: string; readonly N: string; readonly L: string },
): { readonly A: string; readonly N: string; readonly L: string } {
	const pA = store.createCharacterProfile({
		id: `${storyId}-profile-a`,
		name: "阿澈",
		format: "dramaticer",
		payloadJson: "{}",
	});
	const pN = store.createCharacterProfile({
		id: `${storyId}-profile-n`,
		name: "阿宁",
		format: "dramaticer",
		payloadJson: "{}",
	});
	const pL = store.createCharacterProfile({
		id: `${storyId}-profile-l`,
		name: "陆客",
		format: "dramaticer",
		payloadJson: "{}",
	});
	for (const member of [
		{ profile: pA, entityId: entityIds.A, order: 0, keyword: "阿澈" },
		{ profile: pN, entityId: entityIds.N, order: 1, keyword: "阿宁" },
		{ profile: pL, entityId: entityIds.L, order: 2, keyword: "陆客" },
	]) {
		store.upsertStoryCastMember({
			storyId,
			profileId: member.profile.id,
			entityId: member.entityId,
			talkativeness: 0.5,
			sortOrder: member.order,
			triggerKeywords: [member.keyword],
		});
	}
	return { A: pA.id, N: pN.id, L: pL.id };
}

function seedAliasFixture(
	store: StoryStore,
	storyId: string,
	order: CreationOrder,
): AliasFixture {
	store.createStory({ id: storyId, title: `别名冲突与引用优先级-${order}` });
	const aInput = {
		id: `${storyId}-entity-a`,
		storyId,
		kind: "character" as const,
		name: "阿澈",
		aliases: ["阿宁", "掌柜"],
		description: "夜班掌柜",
		source: "card",
	};
	const nInput = {
		id: `${storyId}-entity-n`,
		storyId,
		kind: "character" as const,
		name: "阿宁",
		aliases: ["小二"],
		description: "常客",
		source: "card",
	};
	const lInput = {
		id: `${storyId}-entity-l`,
		storyId,
		kind: "character" as const,
		name: "陆客",
		aliases: ["掌柜"],
		description: "生客",
		source: "card",
	};

	const first = store.upsertEntity(order === "a-first" ? aInput : nInput);
	const second = store.upsertEntity(lInput);
	const third = store.upsertEntity(order === "a-first" ? nInput : aInput);
	const entityA = order === "a-first" ? first : third;
	const entityN = order === "a-first" ? third : first;
	const entityL = second;

	// 既有约束：同一规范化本名合并为同一实体，不生成第二个同名实体。
	const merged = store.upsertEntity({
		storyId,
		kind: "character",
		name: "阿 澈",
		description: "同规范化本名合并验证",
		source: "card",
	});
	expect(merged.id).toBe(entityA.id);
	expect(store.listEntities(storyId)).toHaveLength(3);

	const profiles = createProfilesAndCast(store, storyId, {
		A: entityA.id,
		N: entityN.id,
		L: entityL.id,
	});

	store.upsertEntityProfile({
		entityId: entityA.id,
		storyId,
		roleInStory: "protagonist",
		summary: "夜班掌柜",
		publicProfile: "守在柜台后。",
		deepProfile: "",
		secrets: [
			{
				id: "sec-name",
				fact: NAME_SECRET_TEXT,
				knownBy: ["阿宁"],
				mistakenBeliefs: {},
				unlockWhen: "有人说出本名",
			},
			{
				id: "sec-id",
				fact: ID_SECRET_TEXT,
				knownBy: [entityA.id],
				mistakenBeliefs: { 阿宁: MISTAKEN_NAME },
				unlockWhen: "有人打开暗格",
			},
			{
				id: "sec-unique",
				fact: UNIQUE_ALIAS_SECRET_TEXT,
				knownBy: ["小二"],
				mistakenBeliefs: {},
				unlockWhen: "有人叫出别名",
			},
			{
				id: "sec-unique-belief",
				fact: ALIAS_BELIEF_SECRET_TEXT,
				knownBy: [entityA.id],
				mistakenBeliefs: { 小二: MISTAKEN_ALIAS },
				unlockWhen: "有人核对别名误解",
			},
			{
				id: "sec-shared",
				fact: AMBIGUOUS_SECRET_TEXT,
				knownBy: ["掌柜"],
				mistakenBeliefs: {},
				unlockWhen: "两个角色共享该别名时不应猜人",
			},
			{
				id: "sec-ambiguous-belief",
				fact: AMBIGUOUS_BELIEF_SECRET_TEXT,
				knownBy: [entityN.id],
				mistakenBeliefs: { 掌柜: MISTAKEN_SHARED },
				unlockWhen: "共享别名的误解不应扩张",
			},
		],
		habits: [],
	});
	store.upsertEntityProfile({
		entityId: entityL.id,
		storyId,
		roleInStory: "supporting",
		summary: "生客",
		publicProfile: "陆客",
		deepProfile: "",
		secrets: [
			{
				id: "sec-l-own",
				fact: L_OWN_SECRET_TEXT,
				knownBy: [entityL.id],
				mistakenBeliefs: {},
				unlockWhen: "独立事实",
			},
		],
		habits: [],
	});

	const root = store.appendNode({
		id: `${storyId}-root`,
		storyId,
		parentId: null,
		role: "assistant",
		raw: "铜灯在门厅里晃了一下。",
	});
	const floorName = store.appendNode({
		id: `${storyId}-floor-name`,
		storyId,
		parentId: root.id,
		role: "assistant",
		raw: `阿澈只对阿宁低语：${FLOOR_NAME_MARKER}`,
		moveHead: false,
	});
	const floorUnique = store.appendNode({
		id: `${storyId}-floor-unique`,
		storyId,
		parentId: floorName.id,
		role: "assistant",
		raw: `阿澈只对阿宁的别名叫了一声：${FLOOR_UNIQUE_MARKER}`,
		moveHead: false,
	});
	const floorShared = store.appendNode({
		id: `${storyId}-floor-shared`,
		storyId,
		parentId: floorUnique.id,
		role: "assistant",
		raw: `共享别名掌柜的私语：${FLOOR_SHARED_MARKER}`,
		moveHead: false,
	});
	store.setHead(storyId, floorShared.id);
	store.insertMemoryEvents([
		{
			id: `${storyId}-ev-floor-name`,
			storyId,
			sourceNodeId: floorName.id,
			ordinal: 0,
			participants: ["阿宁"],
			importance: 0.8,
			knowers: ["阿宁"],
			text: `本名私语事件：${FLOOR_NAME_MARKER}`,
		},
		{
			id: `${storyId}-ev-floor-unique`,
			storyId,
			sourceNodeId: floorUnique.id,
			ordinal: 0,
			participants: ["小二"],
			importance: 0.8,
			knowers: ["小二"],
			text: `唯一别名私语事件：${FLOOR_UNIQUE_MARKER}`,
		},
		{
			id: `${storyId}-ev-floor-shared`,
			storyId,
			sourceNodeId: floorShared.id,
			ordinal: 0,
			participants: ["掌柜"],
			importance: 0.8,
			knowers: ["掌柜"],
			text: `共享别名私语事件：${FLOOR_SHARED_MARKER}`,
		},
	]);

	return {
		store,
		storyId,
		entities: { A: entityA.id, N: entityN.id, L: entityL.id },
		profiles,
		headId: floorShared.id,
		floorIds: {
			name: floorName.id,
			unique: floorUnique.id,
			shared: floorShared.id,
		},
	};
}

function seedLedgerFixture(
	store: StoryStore,
	storyId: string,
	order: CreationOrder,
): LedgerFixture {
	store.createStory({ id: storyId, title: `台账别名冲突-${order}` });
	const root = store.appendNode({
		id: `${storyId}-root`,
		storyId,
		parentId: null,
		role: "assistant",
		raw: "铜灯在门厅里晃了一下。",
	});
	const altUser = store.appendNode({
		id: `${storyId}-alt-user`,
		storyId,
		parentId: root.id,
		role: "user",
		raw: "另一条分支：玩家没有让阿澈告诉阿宁暗格。",
		moveHead: false,
	});
	const altAssistant = store.appendNode({
		id: `${storyId}-alt-assistant`,
		storyId,
		parentId: altUser.id,
		role: "assistant",
		raw: "另一条分支：阿宁仍保留旧误解。",
		moveHead: false,
	});
	store.setHead(storyId, root.id);

	const aInput = {
		id: `${storyId}-entity-a`,
		storyId,
		kind: "character" as const,
		name: "阿澈",
		aliases: ["阿宁"],
		description: "夜班掌柜",
		source: "card",
	};
	const nInput = {
		id: `${storyId}-entity-n`,
		storyId,
		kind: "character" as const,
		name: "阿宁",
		description: "常客",
		source: "card",
	};
	const lInput = {
		id: `${storyId}-entity-l`,
		storyId,
		kind: "character" as const,
		name: "陆客",
		description: "生客",
		source: "card",
	};
	const first = store.upsertEntity(order === "a-first" ? aInput : nInput);
	const second = store.upsertEntity(lInput);
	const third = store.upsertEntity(order === "a-first" ? nInput : aInput);
	const entityA = order === "a-first" ? first : third;
	const entityN = order === "a-first" ? third : first;
	const entityL = second;
	const profiles = createProfilesAndCast(store, storyId, {
		A: entityA.id,
		N: entityN.id,
		L: entityL.id,
	});
	store.upsertEntityProfile({
		entityId: entityA.id,
		storyId,
		roleInStory: "protagonist",
		summary: "夜班掌柜",
		publicProfile: "守在柜台后。",
		deepProfile: "",
		secrets: [
			{
				id: "sec-ledger",
				fact: LEDGER_SECRET_TEXT,
				knownBy: [entityA.id],
				mistakenBeliefs: { 阿宁: LEDGER_MISTAKEN_N },
				unlockWhen: "阿澈告诉阿宁暗格位置",
			},
		],
		habits: [],
	});
	return {
		store,
		storyId,
		entities: { A: entityA.id, N: entityN.id, L: entityL.id },
		profiles,
		rootId: root.id,
		altAssistantId: altAssistant.id,
	};
}

describe("别名冲突下群聊知情与引用归属", () => {
	it.each(ORDERS)(
		"纯文本引用按本名优先、唯一别名与显式 ID 命中；共享别名不给任何实体扩张知情（创建顺序 %s）",
		(order) => {
			const dbPath = tempDbPath();
			const store = StoryStore.open(dbPath);
			onTestFinished(() => store.close());
			const fixture = seedAliasFixture(store, "s-alias", order);
			const { storyId, profiles, headId, floorIds } = fixture;

			const ctxA = buildGroupChatSpeakerContext(store, storyId, profiles.A);
			const ctxN = buildGroupChatSpeakerContext(store, storyId, profiles.N);
			const ctxL = buildGroupChatSpeakerContext(store, storyId, profiles.L);
			const textA = inputText(ctxA);
			const textN = inputText(ctxN);
			const textL = inputText(ctxL);

			// 显式实体 ID：阿澈是唯一知情者。
			expect(visibleIds(ctxA)).toContain("sec-id");
			expect(visibleIds(ctxA)).toContain("sec-unique-belief");
			expect(ctxA.withheldSecretIds).not.toContain("sec-id");
			// 陆客只拥有自己的独立事实，确保 readKnowledgeView 能选中陆客，再验证共享秘密不扩张。
			expect(visibleIds(ctxL)).toEqual(["sec-l-own"]);
			expect(inputText(ctxL)).toContain(L_OWN_SECRET_TEXT);

			// 完全规范化本名“阿宁”优先于其他人共享的同文本别名。
			expect(visibleIds(ctxN)).toContain("sec-name");
			expect(ctxN.withheldSecretIds).not.toContain("sec-name");
			expect(visibleIds(ctxA)).not.toContain("sec-name");
			expect(ctxA.withheldSecretIds).toContain("sec-name");
			expect(inputText(ctxN)).toContain(NAME_SECRET_TEXT);
			expect(textA).not.toContain(NAME_SECRET_TEXT);

			// 唯一别名与普通别名仍然可用。
			expect(visibleIds(ctxN)).toContain("sec-unique");
			expect(inputText(ctxN)).toContain(UNIQUE_ALIAS_SECRET_TEXT);
			expect(ctxA.withheldSecretIds).toContain("sec-unique");
			expect(ctxL.withheldSecretIds).toContain("sec-unique");

			// 两个不同实体共享“掌柜”且无本名为“掌柜”时，不按创建顺序猜人。
			expect(visibleIds(ctxA)).not.toContain("sec-shared");
			expect(visibleIds(ctxL)).not.toContain("sec-shared");
			expect(visibleIds(ctxN)).not.toContain("sec-shared");
			expect(ctxA.withheldSecretIds).toContain("sec-shared");
			expect(ctxL.withheldSecretIds).toContain("sec-shared");
			expect(textA).not.toContain(AMBIGUOUS_SECRET_TEXT);
			expect(textL).not.toContain(AMBIGUOUS_SECRET_TEXT);
			expect(textN).not.toContain(AMBIGUOUS_SECRET_TEXT);

			// 误解归属使用同一解析规则：本名给阿宁，唯一别名“小二”也给阿宁，共享别名不扩张。
			expect(textN).toContain(MISTAKEN_NAME);
			expect(textN).toContain(MISTAKEN_ALIAS);
			expect(textA).not.toContain(MISTAKEN_NAME);
			expect(textA).not.toContain(MISTAKEN_ALIAS);
			expect(textA).not.toContain(MISTAKEN_SHARED);
			expect(textL).not.toContain(MISTAKEN_SHARED);
			expect(textN).not.toContain(MISTAKEN_SHARED);
			expect(visibleIds(ctxN)).toContain("sec-ambiguous-belief");
			expect(ctxA.withheldSecretIds).toContain("sec-ambiguous-belief");
			expect(ctxL.withheldSecretIds).toContain("sec-ambiguous-belief");
			// sec-ambiguous-belief 的 knownBy 是显式实体 ID，正文对阿宁可见；共享别名只在 mistakenBeliefs 键上，不能扩张。
			expect(textN).toContain(AMBIGUOUS_BELIEF_SECRET_TEXT);
			expect(textA).not.toContain(AMBIGUOUS_BELIEF_SECRET_TEXT);
			expect(textL).not.toContain(AMBIGUOUS_BELIEF_SECRET_TEXT);

			// 私有楼层：本名与唯一别名指向阿宁；共享别名指向无人，不能向任一实体公开。
			const nameFloorForN = historyOf(ctxN, floorIds.name);
			expect(nameFloorForN?.withheldPrivate).toBe(false);
			expect(nameFloorForN?.content).toContain(FLOOR_NAME_MARKER);
			const nameFloorForA = historyOf(ctxA, floorIds.name);
			expect(nameFloorForA?.withheldPrivate).toBe(true);
			expect(nameFloorForA?.content).not.toContain(FLOOR_NAME_MARKER);
			const nameFloorForL = historyOf(ctxL, floorIds.name);
			expect(nameFloorForL?.withheldPrivate).toBe(true);
			expect(nameFloorForL?.content).not.toContain(FLOOR_NAME_MARKER);

			const uniqueFloorForN = historyOf(ctxN, floorIds.unique);
			expect(uniqueFloorForN?.withheldPrivate).toBe(false);
			expect(uniqueFloorForN?.content).toContain(FLOOR_UNIQUE_MARKER);
			expect(historyOf(ctxA, floorIds.unique)?.withheldPrivate).toBe(true);
			expect(historyOf(ctxL, floorIds.unique)?.withheldPrivate).toBe(true);

			for (const context of [ctxA, ctxN, ctxL]) {
				const sharedFloor = historyOf(context, floorIds.shared);
				expect(sharedFloor?.withheldPrivate).toBe(true);
				expect(sharedFloor?.content).not.toContain(FLOOR_SHARED_MARKER);
			}

			// 知识视图与逐角色输入采用同一实体归属。
			const viewA = readKnowledgeView(store, storyId, headId, "阿澈");
			const viewN = readKnowledgeView(store, storyId, headId, "阿宁");
			const viewL = readKnowledgeView(store, storyId, headId, "陆客");
			expect(viewA.selected?.known.map((fact) => fact.id)).toEqual(
				expect.arrayContaining(["sec-id", "sec-unique-belief"]),
			);
			expect(viewA.selected?.known.map((fact) => fact.id)).not.toContain(
				"sec-shared",
			);
			expect(viewN.selected?.known.map((fact) => fact.id)).toEqual(
				expect.arrayContaining(["sec-name", "sec-unique"]),
			);
			expect(viewN.selected?.known.map((fact) => fact.id)).not.toContain(
				"sec-id",
			);
			expect(viewN.selected?.known.map((fact) => fact.id)).not.toContain(
				"sec-shared",
			);
			expect(
				viewN.selected?.mistaken.some((fact) => fact.id === "sec-id"),
			).toBe(true);
			expect(
				viewN.selected?.mistaken.some(
					(fact) => fact.id === "sec-unique-belief",
				),
			).toBe(true);
			expect(viewL.selected).not.toBeNull();
			expect(viewL.selected?.known.map((fact) => fact.id)).toEqual([
				"sec-l-own",
			]);
			expect(viewL.selected?.mistaken).toEqual([]);
			expect(viewL.selected?.known.map((fact) => fact.id)).not.toContain(
				"sec-shared",
			);
			expect(viewL.selected?.known.map((fact) => fact.id)).not.toContain(
				"sec-ambiguous-belief",
			);
			expect(
				viewL.selected?.mistaken.some(
					(fact) => fact.belief === MISTAKEN_SHARED,
				),
			).toBe(false);
			expect(
				viewL.selected?.mistaken.some(
					(fact) => fact.belief === MISTAKEN_SHARED,
				),
			).toBe(false);

			// 玩家撤回若写回明确的知情名单，唯一别名对应的角色在投影与输入中一致不可见。
			const current = readMemorySecrets(store, storyId, headId).find(
				(secret) => secret.id === "sec-unique",
			);
			if (current === undefined) throw new Error("缺少 sec-unique 投影");
			store.savePlayerEdit({
				storyId,
				nodeId: headId,
				kind: "secret",
				target: "sec-unique",
				value: {
					text: current.text,
					knowers: [],
					mistakenBeliefs: {},
					unlockWhen: current.unlockWhen,
					...(current.acquisition === undefined
						? {}
						: { acquisition: current.acquisition }),
				},
				locked: true,
				source: "player",
			});
			const ctxNAfterRetract = buildGroupChatSpeakerContext(
				store,
				storyId,
				profiles.N,
			);
			expect(visibleIds(ctxNAfterRetract)).not.toContain("sec-unique");
			expect(ctxNAfterRetract.withheldSecretIds).toContain("sec-unique");
			expect(inputText(ctxNAfterRetract)).not.toContain(
				UNIQUE_ALIAS_SECRET_TEXT,
			);
			const viewNAfterRetract = readKnowledgeView(
				store,
				storyId,
				headId,
				"阿宁",
			);
			expect(
				viewNAfterRetract.selected?.known.some(
					(fact) => fact.id === "sec-unique",
				) ?? false,
			).toBe(false);
		},
	);

	it.each(ORDERS)(
		"模型台账按本名给到正确角色，分支隔离、切回、玩家撤回与重开保持一致（创建顺序 %s）",
		async (order) => {
			const dbPath = tempDbPath();
			let store: StoryStore | null = StoryStore.open(dbPath);
			onTestFinished(() => store?.close());
			const fixture = seedLedgerFixture(store, "s-ledger", order);
			const { storyId, profiles } = fixture;

			const update = JSON.stringify({
				path: ["knowledge", "阿宁", "k-n"],
				op: "set",
				value: {
					factId: "sec-ledger",
					text: "阿宁已经得知柜台暗格的位置。",
				},
				reason: "阿澈告诉阿宁暗格位置",
			});
			const reply = `阿澈压低声音把暗格的事告诉了阿宁。\n<state_update>${update}</state_update>`;
			const turn = await runChatTurn({
				store,
				client: streamingClient(reply),
				storyId,
				userText: "我请阿澈把暗格的位置告诉阿宁。",
				template: createDefaultContextTemplate({
					structuredOutput: "text-tags",
				}),
				providers: chatProviders(store),
				budgetTokens: 4_000,
				structuredOutput: "text-tags",
				model: "fake-model",
			});
			const knowledgeNodeId = turn.node.id;
			expect(store.getHead(storyId)?.id).toBe(knowledgeNodeId);

			const viewN = readKnowledgeView(store, storyId, knowledgeNodeId, "阿宁");
			const knownN = viewN.selected?.known.find(
				(fact) => fact.id === "sec-ledger",
			);
			expect(knownN).toBeDefined();
			expect(knownN?.learnedNodeId).toBe(knowledgeNodeId);

			const ctxN = buildGroupChatSpeakerContext(store, storyId, profiles.N);
			const textN = inputText(ctxN);
			expect(visibleIds(ctxN)).toContain("sec-ledger");
			expect(ctxN.withheldSecretIds).not.toContain("sec-ledger");
			expect(textN).toContain(LEDGER_SECRET_TEXT);
			expect(textN).not.toContain(LEDGER_MISTAKEN_N);

			const ctxA = buildGroupChatSpeakerContext(store, storyId, profiles.A);
			expect(visibleIds(ctxA)).toContain("sec-ledger");
			expect(inputText(ctxA)).toContain(LEDGER_SECRET_TEXT);
			expect(inputText(ctxA)).not.toContain(LEDGER_MISTAKEN_N);

			const ctxL = buildGroupChatSpeakerContext(store, storyId, profiles.L);
			expect(visibleIds(ctxL)).not.toContain("sec-ledger");
			expect(ctxL.withheldSecretIds).toContain("sec-ledger");
			expect(inputText(ctxL)).not.toContain(LEDGER_SECRET_TEXT);

			// 兄弟分支没有本名角色的台账 diff：阿宁不可见并保留自己的旧误解。
			store.setHead(storyId, fixture.altAssistantId);
			const viewAlt = readKnowledgeView(
				store,
				storyId,
				fixture.altAssistantId,
				"阿宁",
			);
			expect(
				viewAlt.selected?.known.some((fact) => fact.id === "sec-ledger") ??
					false,
			).toBe(false);
			const siblingN = buildGroupChatSpeakerContext(store, storyId, profiles.N);
			expect(visibleIds(siblingN)).not.toContain("sec-ledger");
			expect(siblingN.withheldSecretIds).toContain("sec-ledger");
			expect(inputText(siblingN)).not.toContain(LEDGER_SECRET_TEXT);
			expect(inputText(siblingN)).toContain(LEDGER_MISTAKEN_N);
			const siblingA = buildGroupChatSpeakerContext(store, storyId, profiles.A);
			expect(visibleIds(siblingA)).toContain("sec-ledger");

			store.setHead(storyId, knowledgeNodeId);
			const backN = buildGroupChatSpeakerContext(store, storyId, profiles.N);
			expect(visibleIds(backN)).toContain("sec-ledger");
			expect(inputText(backN)).not.toContain(LEDGER_MISTAKEN_N);

			// 玩家在主分支撤回阿宁；撤回写入只影响当前路径，旧误解不重新出现。
			const current = readMemorySecrets(store, storyId, knowledgeNodeId).find(
				(secret) => secret.id === "sec-ledger",
			);
			if (current === undefined) throw new Error("缺少 sec-ledger 投影");
			store.savePlayerEdit({
				storyId,
				nodeId: knowledgeNodeId,
				kind: "secret",
				target: "sec-ledger",
				value: {
					text: current.text,
					knowers: current.knowers.filter((name) => name !== "阿宁"),
					mistakenBeliefs: Object.fromEntries(
						Object.entries(current.mistakenBeliefs).filter(
							([name]) => name !== "阿宁",
						),
					),
					unlockWhen: current.unlockWhen,
					...(current.acquisition === undefined
						? {}
						: { acquisition: current.acquisition }),
				},
				locked: true,
				source: "player",
			});
			const retractedN = buildGroupChatSpeakerContext(
				store,
				storyId,
				profiles.N,
			);
			expect(visibleIds(retractedN)).not.toContain("sec-ledger");
			expect(retractedN.withheldSecretIds).toContain("sec-ledger");
			expect(inputText(retractedN)).not.toContain(LEDGER_SECRET_TEXT);
			expect(inputText(retractedN)).not.toContain(LEDGER_MISTAKEN_N);
			expect(
				readKnowledgeView(
					store,
					storyId,
					knowledgeNodeId,
					"阿宁",
				).selected?.known.some((fact) => fact.id === "sec-ledger") ?? false,
			).toBe(false);
			expect(
				visibleIds(buildGroupChatSpeakerContext(store, storyId, profiles.A)),
			).toContain("sec-ledger");

			// 关闭后以新实例重开同一数据库，主分支撤回与兄弟分支隔离保持。
			store.close();
			store = StoryStore.open(dbPath);
			expect(store.getHead(storyId)?.id).toBe(knowledgeNodeId);
			const reopenedN = buildGroupChatSpeakerContext(
				store,
				storyId,
				profiles.N,
			);
			expect(visibleIds(reopenedN)).not.toContain("sec-ledger");
			expect(reopenedN.withheldSecretIds).toContain("sec-ledger");
			expect(inputText(reopenedN)).not.toContain(LEDGER_SECRET_TEXT);
			expect(inputText(reopenedN)).not.toContain(LEDGER_MISTAKEN_N);
			expect(
				visibleIds(buildGroupChatSpeakerContext(store, storyId, profiles.A)),
			).toContain("sec-ledger");
			expect(
				readKnowledgeView(
					store,
					storyId,
					knowledgeNodeId,
					"阿宁",
				).selected?.known.some((fact) => fact.id === "sec-ledger") ?? false,
			).toBe(false);
			store.setHead(storyId, fixture.altAssistantId);
			const reopenedSiblingN = buildGroupChatSpeakerContext(
				store,
				storyId,
				profiles.N,
			);
			expect(visibleIds(reopenedSiblingN)).not.toContain("sec-ledger");
			expect(reopenedSiblingN.withheldSecretIds).toContain("sec-ledger");
			expect(inputText(reopenedSiblingN)).toContain(LEDGER_MISTAKEN_N);
			expect(
				visibleIds(buildGroupChatSpeakerContext(store, storyId, profiles.A)),
			).toContain("sec-ledger");
		},
	);
});
