import { describe, expect, it } from "vitest";
import {
	type GroupChatSpeakerContext,
	type LlmResult,
	type LlmStreamingClient,
	type StoryStore,
	buildGroupChatSpeakerContext,
	createDefaultContextTemplate,
	createHistorySlotProvider,
	createStateSlotProvider,
	createStaticSlotProvider,
	readKnowledgeView,
	readMemorySecrets,
	runChatTurn,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 10,
	completionTokens: 20,
	totalTokens: 30,
	reasoningTokens: 0,
	cachedTokens: 0,
};

const SECRET_ID = "sec-key";
const SECRET_TEXT = "铜钥匙藏在柜台下暗格-KEY-731";
const MISTAKEN_N = "以为钥匙还在门房抽屉里";
const MISTAKEN_L = "以为钥匙挂在门厅墙上";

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

function providers(store: StoryStore) {
	return {
		character: createStaticSlotProvider(
			[{ role: "system", content: "你扮演夜班掌柜阿澈。" }],
			"card:阿澈",
		),
		history: createHistorySlotProvider(store, { limit: 10 }),
		situation: createStateSlotProvider(store),
	};
}

interface Fixture {
	readonly store: StoryStore;
	readonly rootId: string;
	readonly profiles: { readonly A: string; readonly N: string; readonly L: string };
}

function seedFixture(): Fixture {
	const { store } = openTempStore();
	store.createStory({ id: "s1", title: "群聊知情与台账" });
	const root = store.appendNode({
		id: "root",
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "铜灯在门厅里晃了一下。",
	});
	store.setHead("s1", root.id);

	const entityA = store.upsertEntity({
		id: "entity-a",
		storyId: "s1",
		kind: "character",
		name: "阿澈",
		description: "夜班掌柜",
		source: "card",
	});
	const entityN = store.upsertEntity({
		id: "entity-n",
		storyId: "s1",
		kind: "character",
		name: "阿宁",
		description: "常客",
		source: "card",
	});
	const entityL = store.upsertEntity({
		id: "entity-l",
		storyId: "s1",
		kind: "character",
		name: "陆客",
		description: "生客",
		source: "card",
	});
	const pA = store.createCharacterProfile({
		id: "profile-a",
		name: "阿澈",
		format: "dramaticer",
		payloadJson: "{}",
	});
	const pN = store.createCharacterProfile({
		id: "profile-n",
		name: "阿宁",
		format: "dramaticer",
		payloadJson: "{}",
	});
	const pL = store.createCharacterProfile({
		id: "profile-l",
		name: "陆客",
		format: "dramaticer",
		payloadJson: "{}",
	});

	store.upsertEntityProfile({
		entityId: entityA.id,
		storyId: "s1",
		roleInStory: "protagonist",
		summary: "夜班掌柜",
		publicProfile: "守在柜台后。",
		deepProfile: "",
		secrets: [
			{
				id: SECRET_ID,
				fact: SECRET_TEXT,
				knownBy: ["阿澈"],
				mistakenBeliefs: { 阿宁: MISTAKEN_N, 陆客: MISTAKEN_L },
				unlockWhen: "阿澈亲口说明暗格",
			},
		],
		habits: [],
	});

	store.upsertStoryCastMember({
		storyId: "s1",
		profileId: pA.id,
		entityId: entityA.id,
		talkativeness: 0.5,
		sortOrder: 0,
		triggerKeywords: ["阿澈"],
	});
	store.upsertStoryCastMember({
		storyId: "s1",
		profileId: pN.id,
		entityId: entityN.id,
		talkativeness: 0.5,
		sortOrder: 1,
		triggerKeywords: ["阿宁"],
	});
	store.upsertStoryCastMember({
		storyId: "s1",
		profileId: pL.id,
		entityId: entityL.id,
		talkativeness: 0.5,
		sortOrder: 2,
		triggerKeywords: ["陆客"],
	});

	return { store, rootId: root.id, profiles: { A: pA.id, N: pN.id, L: pL.id } };
}

function appendSiblingBranch(store: StoryStore): {
	readonly altUser: string;
	readonly altAssistant: string;
} {
	const altUser = store.appendNode({
		id: "alt-user",
		storyId: "s1",
		parentId: "root",
		role: "user",
		raw: "另一条分支：玩家没有让阿澈透露暗格。",
		moveHead: false,
	});
	const altAssistant = store.appendNode({
		id: "alt-assistant",
		storyId: "s1",
		parentId: altUser.id,
		role: "assistant",
		raw: "另一条分支：阿澈没有告诉陆客暗格的事。",
		moveHead: false,
	});
	store.setHead("s1", "root");
	return { altUser: altUser.id, altAssistant: altAssistant.id };
}

async function runKnowledgeTurn(
	store: StoryStore,
	userText: string,
	entryId: string,
	factText: string,
	reason: string,
) {
	const reply = [
		"阿澈抬手指了指柜台下方。",
		`<state_update>{"path":["knowledge","陆客",${JSON.stringify(entryId)}],"op":"set","value":{"factId":${JSON.stringify(SECRET_ID)},"text":${JSON.stringify(factText)}},"reason":${JSON.stringify(reason)}}</state_update>`,
	].join("\n");
	return await runChatTurn({
		store,
		client: streamingClient(reply),
		storyId: "s1",
		userText,
		template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
		providers: providers(store),
		budgetTokens: 4_000,
		structuredOutput: "text-tags",
		model: "fake-model",
	});
}

function contextText(context: GroupChatSpeakerContext): string {
	return [
		...context.hotSuffix.map((message) => String(message.content)),
		...context.derivedHistory.map((entry) => String(entry.content)),
	].join("\n");
}

describe("群聊知情读取 knowledge 台账（K2 回归）", () => {
	it("模型台账写入 knowledge 后：learnedNodeId 有效、合法角色在群聊输入中可见且不保留过时误解、其他角色仍不可见", async () => {
		const fixture = seedFixture();
		const turn = await runKnowledgeTurn(
			fixture.store,
			"我让阿澈把暗格指给陆客看。",
			"k-lu",
			"陆客已经得知柜台暗格的位置。",
			"阿澈告诉陆客暗格位置",
		);
		const knowledgeNode = turn.node;
		expect(fixture.store.getHead("s1")?.id).toBe(knowledgeNode.id);
		const knowledgeDiff = fixture.store
			.getStateDiffs(knowledgeNode.id)
			.find(
				(diff) =>
					diff.path[0] === "knowledge" &&
					diff.path[1] === "陆客" &&
					diff.op === "set",
			);
		expect(knowledgeDiff).toBeDefined();
		expect(knowledgeDiff?.source).toBe("model");

		const viewL = readKnowledgeView(
			fixture.store,
			"s1",
			knowledgeNode.id,
			"陆客",
		);
		const knownL = viewL.selected?.known.find(
			(fact) => fact.id === SECRET_ID,
		);
		expect(knownL).toBeDefined();
		expect(knownL?.learnedNodeId).toBe(knowledgeNode.id);
		expect(knownL?.learnedNodeId).not.toBeNull();
		expect(knownL?.learnedFloorNo).toBe(
			fixture.store.getPathToNode(knowledgeNode.id).length,
		);
		expect(
			viewL.selected?.mistaken.some((fact) => fact.id === SECRET_ID) ?? false,
		).toBe(false);

		const secretAfter = readMemorySecrets(fixture.store, "s1").find(
			(item) => item.id === SECRET_ID,
		);
		expect(secretAfter?.knowers).toEqual(
			expect.arrayContaining(["阿澈", "陆客"]),
		);
		expect(secretAfter?.mistakenBeliefs["陆客"]).toBeUndefined();
		expect(secretAfter?.mistakenBeliefs["阿宁"]).toBe(MISTAKEN_N);

		const viewN = readKnowledgeView(fixture.store, "s1", knowledgeNode.id, "阿宁");
		expect(
			viewN.selected?.known.some((fact) => fact.id === SECRET_ID) ?? false,
		).toBe(false);

		const ctxL = buildGroupChatSpeakerContext(
			fixture.store,
			"s1",
			fixture.profiles.L,
		);
		expect(ctxL.visibleSecrets.map((item) => item.id)).toContain(SECRET_ID);
		expect(
			ctxL.visibleSecrets.find((item) => item.id === SECRET_ID)?.text,
		).toBe(SECRET_TEXT);
		expect(ctxL.withheldSecretIds).not.toContain(SECRET_ID);
		const textL = contextText(ctxL);
		expect(textL).toContain(SECRET_TEXT);
		expect(textL).not.toContain(MISTAKEN_L);
		expect(
			ctxL.hotSuffix.some((message) => String(message.content).includes(MISTAKEN_L)),
		).toBe(false);

		const ctxN = buildGroupChatSpeakerContext(
			fixture.store,
			"s1",
			fixture.profiles.N,
		);
		expect(ctxN.visibleSecrets).toHaveLength(0);
		expect(ctxN.withheldSecretIds).toContain(SECRET_ID);
		const textN = contextText(ctxN);
		expect(textN).not.toContain(SECRET_TEXT);
		expect(textN).toContain(MISTAKEN_N);
	});

	it("分支隔离：未获知的兄弟分支看不到知识，切回获知分支后知识视图与群聊输入恢复", async () => {
		const fixture = seedFixture();
		const sibling = appendSiblingBranch(fixture.store);
		const turn = await runKnowledgeTurn(
			fixture.store,
			"我让阿澈把暗格指给陆客看。",
			"k-lu",
			"陆客已经得知柜台暗格的位置。",
			"阿澈告诉陆客暗格位置",
		);
		const knowledgeNode = turn.node;
		expect(fixture.store.getHead("s1")?.id).toBe(knowledgeNode.id);

		fixture.store.setHead("s1", sibling.altAssistant);
		expect(fixture.store.getHead("s1")?.id).toBe(sibling.altAssistant);
		const secretAlt = readMemorySecrets(fixture.store, "s1").find(
			(item) => item.id === SECRET_ID,
		);
		expect(secretAlt?.knowers).not.toContain("陆客");
		expect(secretAlt?.knowers).toContain("阿澈");
		expect(secretAlt?.mistakenBeliefs["陆客"]).toBe(MISTAKEN_L);
		const viewAlt = readKnowledgeView(
			fixture.store,
			"s1",
			sibling.altAssistant,
			"陆客",
		);
		expect(
			viewAlt.selected?.known.some((fact) => fact.id === SECRET_ID) ?? false,
		).toBe(false);
		expect(
			viewAlt.selected?.mistaken.find((fact) => fact.id === SECRET_ID)?.belief,
		).toBe(MISTAKEN_L);
		const ctxAlt = buildGroupChatSpeakerContext(
			fixture.store,
			"s1",
			fixture.profiles.L,
		);
		expect(ctxAlt.visibleSecrets).toHaveLength(0);
		expect(ctxAlt.withheldSecretIds).toContain(SECRET_ID);
		const textAlt = contextText(ctxAlt);
		expect(textAlt).not.toContain(SECRET_TEXT);
		expect(textAlt).toContain(MISTAKEN_L);

		fixture.store.setHead("s1", knowledgeNode.id);
		expect(fixture.store.getHead("s1")?.id).toBe(knowledgeNode.id);
		const viewBack = readKnowledgeView(
			fixture.store,
			"s1",
			knowledgeNode.id,
			"陆客",
		);
		const knownBack = viewBack.selected?.known.find(
			(fact) => fact.id === SECRET_ID,
		);
		expect(knownBack?.learnedNodeId).toBe(knowledgeNode.id);
		expect(
			viewBack.selected?.mistaken.some((fact) => fact.id === SECRET_ID) ?? false,
		).toBe(false);
		const ctxBack = buildGroupChatSpeakerContext(
			fixture.store,
			"s1",
			fixture.profiles.L,
		);
		expect(ctxBack.visibleSecrets.map((item) => item.id)).toContain(SECRET_ID);
		const textBack = contextText(ctxBack);
		expect(textBack).toContain(SECRET_TEXT);
		expect(textBack).not.toContain(MISTAKEN_L);
	});

	it("对照：玩家明确设为不知情后，后续模型 knowledge 写入不会让该角色在投影与群聊输入中重新知情", async () => {
		const fixture = seedFixture();
		await runKnowledgeTurn(
			fixture.store,
			"我让阿澈把暗格指给陆客看。",
			"k-lu",
			"陆客已经得知柜台暗格的位置。",
			"阿澈告诉陆客暗格位置",
		);
		const before = readMemorySecrets(fixture.store, "s1").find(
			(item) => item.id === SECRET_ID,
		);
		expect(before?.knowers).toContain("陆客");
		if (before === undefined) throw new Error("缺少秘密投影");

		const nextKnowers = before.knowers.filter((name) => name !== "陆客");
		const nextBeliefs = Object.fromEntries(
			Object.entries(before.mistakenBeliefs).filter(
				([name]) => name !== "陆客",
			),
		);
		fixture.store.savePlayerEdit({
			storyId: "s1",
			nodeId: fixture.store.getHead("s1")?.id ?? null,
			kind: "secret",
			target: SECRET_ID,
			value: {
				text: before.text,
				knowers: nextKnowers,
				mistakenBeliefs: nextBeliefs,
				unlockWhen: before.unlockWhen,
				...(before.acquisition === undefined
					? {}
					: { acquisition: before.acquisition }),
			},
			locked: true,
			source: "player",
		});
		const afterPlayer = readMemorySecrets(fixture.store, "s1").find(
			(item) => item.id === SECRET_ID,
		);
		expect(afterPlayer?.knowers).not.toContain("陆客");
		expect(afterPlayer?.edited).toBe(true);
		expect(afterPlayer?.locked).toBe(true);
		expect(
			contextText(
				buildGroupChatSpeakerContext(
					fixture.store,
					"s1",
					fixture.profiles.L,
				),
			),
		).not.toContain(SECRET_TEXT);

		await runKnowledgeTurn(
			fixture.store,
			"阿澈又把暗格的事说了一遍。",
			"k-lu-stale",
			"陆客再次得知柜台暗格位置。",
			"阿澈再次告诉陆客暗格位置",
		);
		const afterStale = readMemorySecrets(fixture.store, "s1").find(
			(item) => item.id === SECRET_ID,
		);
		expect(afterStale?.knowers).not.toContain("陆客");
		expect(afterStale?.edited).toBe(true);
		expect(afterStale?.locked).toBe(true);
		const viewAfter = readKnowledgeView(
			fixture.store,
			"s1",
			fixture.store.getHead("s1")?.id ?? null,
			"陆客",
		);
		expect(
			viewAfter.selected?.known.some((fact) => fact.id === SECRET_ID) ?? false,
		).toBe(false);
		const ctxAfter = buildGroupChatSpeakerContext(
			fixture.store,
			"s1",
			fixture.profiles.L,
		);
		expect(ctxAfter.visibleSecrets).toHaveLength(0);
		expect(ctxAfter.withheldSecretIds).toContain(SECRET_ID);
		expect(contextText(ctxAfter)).not.toContain(SECRET_TEXT);
	});
});
