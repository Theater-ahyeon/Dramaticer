import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type GroupChatSpeakerContext,
	buildGroupChatSpeakerContext,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

const UNIQUE_ALIAS_SECRET = "唯一别名秘密-ALIAS-936";
const MINIMAL_ALIAS_SECRET = "最小撤回别名秘密";

async function postJson(
	origin: string,
	path: string,
	body: unknown,
): Promise<{ status: number; json: unknown }> {
	const response = await fetch(`${origin}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
	const text = await response.text();
	let json: unknown = null;
	try {
		json = JSON.parse(text);
	} catch {
		json = null;
	}
	return { status: response.status, json };
}

async function getJson(origin: string, path: string): Promise<unknown> {
	const response = await fetch(`${origin}${path}`);
	expect(response.status).toBe(200);
	return (await response.json()) as unknown;
}

interface KnowledgePayload {
	readonly selected?: {
		readonly known?: readonly { readonly id: string }[];
		readonly mistaken?: readonly { readonly id: string }[];
	};
}

interface MemoryPayload {
	readonly secrets?: readonly {
		readonly id?: string;
		readonly knowers?: readonly string[];
	}[];
}

function memorySecretOf(
	payload: unknown,
	secretId: string,
): { readonly knowers?: readonly string[] } | undefined {
	return (payload as MemoryPayload | null)?.secrets?.find(
		(secret) => secret.id === secretId,
	);
}

function inputText(context: GroupChatSpeakerContext): string {
	return [
		...context.derivedHistory.map((entry) => `${entry.role}:${entry.content}`),
		...context.hotSuffix.map(
			(message) => `${message.role}:${String(message.content)}`,
		),
	].join("\n");
}

function knownIds(payload: unknown): string[] {
	return (
		(payload as KnowledgePayload | null)?.selected?.known?.map(
			(fact) => fact.id,
		) ?? []
	);
}

describe("群聊别名冲突的 HTTP 知识视图与玩家撤回", () => {
	it("本名优先命中阿宁、共享别名不扩张，玩家按本名撤回唯一别名知情后即时不可见", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-alias-http-"));
		mkdirSync(join(dir, "web"), { recursive: true });
		writeFileSync(
			join(dir, "web", "index.html"),
			"<!doctype html><title>alias http test</title>",
		);
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(async () => {
			await running.close();
			rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
		});

		const store = running.store;
		const storyId = "s-http-alias";
		store.createStory({ id: storyId, title: "HTTP 别名冲突" });
		const root = store.appendNode({
			storyId,
			parentId: null,
			role: "assistant",
			raw: "铜灯在门厅里晃了一下。",
		});
		store.setHead(storyId, root.id);

		const entityA = store.upsertEntity({
			storyId,
			kind: "character",
			name: "阿澈",
			aliases: ["阿宁", "掌柜"],
			description: "夜班掌柜",
			source: "card",
		});
		const entityL = store.upsertEntity({
			storyId,
			kind: "character",
			name: "陆客",
			aliases: ["掌柜"],
			description: "生客",
			source: "card",
		});
		const entityN = store.upsertEntity({
			storyId,
			kind: "character",
			name: "阿宁",
			aliases: ["小二"],
			description: "常客",
			source: "card",
		});
		const profileA = store.createCharacterProfile({
			id: "alias-http-profile-a",
			name: "阿澈",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const profileL = store.createCharacterProfile({
			id: "alias-http-profile-l",
			name: "陆客",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const profileN = store.createCharacterProfile({
			id: "alias-http-profile-n",
			name: "阿宁",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const cast = [
			{ profile: profileA, entityId: entityA.id, order: 0, keyword: "阿澈" },
			{ profile: profileL, entityId: entityL.id, order: 1, keyword: "陆客" },
			{ profile: profileN, entityId: entityN.id, order: 2, keyword: "阿宁" },
		];
		for (const member of cast) {
			store.upsertStoryCastMember({
				storyId,
				profileId: member.profile.id,
				entityId: member.entityId,
				talkativeness: 0.5,
				sortOrder: member.order,
				triggerKeywords: [member.keyword],
			});
		}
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
					fact: "本名秘密-NAME-417",
					knownBy: ["阿宁"],
					mistakenBeliefs: {},
					unlockWhen: "本名",
				},
				{
					id: "sec-id",
					fact: "显式ID秘密-ID-824",
					knownBy: [entityA.id],
					mistakenBeliefs: {},
					unlockWhen: "ID",
				},
				{
					id: "sec-unique",
					fact: UNIQUE_ALIAS_SECRET,
					knownBy: ["小二"],
					mistakenBeliefs: {},
					unlockWhen: "别名",
				},
				{
					id: "sec-shared",
					fact: "共享别名秘密-AMBIG-508",
					knownBy: ["掌柜"],
					mistakenBeliefs: {},
					unlockWhen: "共享别名",
				},
			],
			habits: [],
		});

		const beforeA = buildGroupChatSpeakerContext(store, storyId, profileA.id);
		const beforeN = buildGroupChatSpeakerContext(store, storyId, profileN.id);
		const beforeL = buildGroupChatSpeakerContext(store, storyId, profileL.id);
		expect(beforeA.visibleSecrets.map((secret) => secret.id)).toContain(
			"sec-id",
		);
		expect(beforeA.visibleSecrets.map((secret) => secret.id)).not.toContain(
			"sec-name",
		);
		expect(beforeA.visibleSecrets.map((secret) => secret.id)).not.toContain(
			"sec-shared",
		);
		expect(beforeN.visibleSecrets.map((secret) => secret.id)).toEqual(
			expect.arrayContaining(["sec-name", "sec-unique"]),
		);
		expect(beforeL.visibleSecrets.map((secret) => secret.id)).not.toContain(
			"sec-shared",
		);
		expect(beforeL.withheldSecretIds).toContain("sec-shared");

		const viewNBefore = await getJson(
			running.origin,
			`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("阿宁")}`,
		);
		const viewABefore = await getJson(
			running.origin,
			`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("阿澈")}`,
		);
		const viewLBefore = await getJson(
			running.origin,
			`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("陆客")}`,
		);
		expect(knownIds(viewNBefore)).toEqual(
			expect.arrayContaining(["sec-name", "sec-unique"]),
		);
		expect(knownIds(viewABefore)).toContain("sec-id");
		expect(knownIds(viewABefore)).not.toContain("sec-shared");
		expect(knownIds(viewLBefore)).not.toContain("sec-shared");

		// 用户界面的 who 传入角色本名；撤回唯一别名引用时必须命中阿宁本人。
		const retractUnique = await postJson(
			running.origin,
			`/api/stories/${storyId}/memory/knowledge`,
			{ secretId: "sec-unique", who: "阿宁", knows: false },
		);
		expect(retractUnique.status).toBe(200);
		const afterN = buildGroupChatSpeakerContext(store, storyId, profileN.id);
		expect(afterN.visibleSecrets.map((secret) => secret.id)).not.toContain(
			"sec-unique",
		);
		expect(afterN.withheldSecretIds).toContain("sec-unique");
		expect(
			afterN.hotSuffix.some((message) =>
				String(message.content).includes(UNIQUE_ALIAS_SECRET),
			),
		).toBe(false);
		const viewNAfter = await getJson(
			running.origin,
			`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("阿宁")}`,
		);
		expect(knownIds(viewNAfter)).not.toContain("sec-unique");

		// 显式实体 ID 引用由本名撤回仍正常（对照）。
		const retractId = await postJson(
			running.origin,
			`/api/stories/${storyId}/memory/knowledge`,
			{ secretId: "sec-id", who: "阿澈", knows: false },
		);
		expect(retractId.status).toBe(200);
		const afterA = buildGroupChatSpeakerContext(store, storyId, profileA.id);
		expect(afterA.visibleSecrets.map((secret) => secret.id)).not.toContain(
			"sec-id",
		);
	});

	it("最小反例：本名撤回唯一别名知情后关服重开，未授权者、无关知情人与未知文本隔离，其他分支不受影响", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-alias-http-min-"));
		mkdirSync(join(dir, "web"), { recursive: true });
		writeFileSync(
			join(dir, "web", "index.html"),
			"<!doctype html><title>minimal alias http test</title>",
		);
		const serverOptions = {
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		};
		let running = await startServer(serverOptions);
		onTestFinished(async () => {
			await running.close();
			rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
		});

		const store = running.store;
		const storyId = "s-http-min";
		store.createStory({ id: storyId, title: "匿名合成最小别名撤回" });
		const root = store.appendNode({
			storyId,
			parentId: null,
			role: "assistant",
			raw: "匿名合成开场。",
		});
		const mainHead = store.appendNode({
			storyId,
			parentId: root.id,
			role: "assistant",
			raw: "主分支开场。",
		});
		const altHead = store.appendNode({
			storyId,
			parentId: root.id,
			role: "assistant",
			raw: "兄弟分支开场。",
			moveHead: false,
		});
		store.setHead(storyId, mainHead.id);
		const entityA = store.upsertEntity({
			storyId,
			kind: "character",
			name: "甲",
			aliases: ["小甲"],
			description: "别名知情者",
			source: "card",
		});
		const entityB = store.upsertEntity({
			storyId,
			kind: "character",
			name: "乙",
			aliases: ["小乙"],
			description: "未授权者",
			source: "card",
		});
		const entityC = store.upsertEntity({
			storyId,
			kind: "character",
			name: "丙",
			description: "无关知情人",
			source: "card",
		});
		const profileA = store.createCharacterProfile({
			id: "min-profile-a",
			name: "甲",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const profileB = store.createCharacterProfile({
			id: "min-profile-b",
			name: "乙",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const profileC = store.createCharacterProfile({
			id: "min-profile-c",
			name: "丙",
			format: "dramaticer",
			payloadJson: "{}",
		});
		for (const member of [
			{ profile: profileA, entityId: entityA.id, order: 0, keyword: "甲" },
			{ profile: profileB, entityId: entityB.id, order: 1, keyword: "乙" },
			{ profile: profileC, entityId: entityC.id, order: 2, keyword: "丙" },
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
		store.upsertEntityProfile({
			entityId: entityA.id,
			storyId,
			roleInStory: "protagonist",
			summary: "别名知情者",
			publicProfile: "甲",
			deepProfile: "",
			secrets: [
				{
					id: "sec-min",
					fact: MINIMAL_ALIAS_SECRET,
					knownBy: ["小甲", "丙"],
					mistakenBeliefs: {},
					unlockWhen: "别名与直接知情",
				},
			],
			habits: [],
		});

		const snapshot = async () => {
			const activeStore = running.store;
			const origin = running.origin;
			const memory = await getJson(origin, `/api/stories/${storyId}/memory`);
			const secret = memorySecretOf(memory, "sec-min");
			const ctxA = buildGroupChatSpeakerContext(
				activeStore,
				storyId,
				profileA.id,
			);
			const ctxB = buildGroupChatSpeakerContext(
				activeStore,
				storyId,
				profileB.id,
			);
			const ctxC = buildGroupChatSpeakerContext(
				activeStore,
				storyId,
				profileC.id,
			);
			const viewA = await getJson(
				origin,
				`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("甲")}`,
			);
			const viewB = await getJson(
				origin,
				`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("乙")}`,
			);
			const viewC = await getJson(
				origin,
				`/api/stories/${storyId}/knowledge?who=${encodeURIComponent("丙")}`,
			);
			return {
				memoryKnowers: secret?.knowers ?? [],
				A: {
					visible: ctxA.visibleSecrets.some((item) => item.id === "sec-min"),
					withheld: ctxA.withheldSecretIds.includes("sec-min"),
					inputHasSecret: inputText(ctxA).includes(MINIMAL_ALIAS_SECRET),
					knowledgeKnown: knownIds(viewA).includes("sec-min"),
				},
				B: {
					visible: ctxB.visibleSecrets.some((item) => item.id === "sec-min"),
					withheld: ctxB.withheldSecretIds.includes("sec-min"),
					inputHasSecret: inputText(ctxB).includes(MINIMAL_ALIAS_SECRET),
					knowledgeKnown: knownIds(viewB).includes("sec-min"),
				},
				C: {
					visible: ctxC.visibleSecrets.some((item) => item.id === "sec-min"),
					withheld: ctxC.withheldSecretIds.includes("sec-min"),
					inputHasSecret: inputText(ctxC).includes(MINIMAL_ALIAS_SECRET),
					knowledgeKnown: knownIds(viewC).includes("sec-min"),
				},
			};
		};

		const before = await snapshot();
		expect(before.memoryKnowers).toEqual(expect.arrayContaining(["丙"]));
		expect(before.A).toEqual({
			visible: true,
			withheld: false,
			inputHasSecret: true,
			knowledgeKnown: true,
		});
		expect(before.B).toEqual({
			visible: false,
			withheld: true,
			inputHasSecret: false,
			knowledgeKnown: false,
		});
		expect(before.C).toEqual({
			visible: true,
			withheld: false,
			inputHasSecret: true,
			knowledgeKnown: true,
		});

		const retract = await postJson(
			running.origin,
			`/api/stories/${storyId}/memory/knowledge`,
			{ secretId: "sec-min", who: "甲", knows: false },
		);
		expect(retract.status).toBe(200);
		expect(retract.json).toEqual({ ok: true });
		const afterRetract = await snapshot();

		await running.close();
		running = await startServer(serverOptions);
		const afterReopen = await snapshot();

		expect(afterReopen).toEqual(afterRetract);
		expect(afterReopen).toEqual({
			memoryKnowers: ["丙"],
			A: {
				visible: false,
				withheld: true,
				inputHasSecret: false,
				knowledgeKnown: false,
			},
			B: {
				visible: false,
				withheld: true,
				inputHasSecret: false,
				knowledgeKnown: false,
			},
			C: {
				visible: true,
				withheld: false,
				inputHasSecret: true,
				knowledgeKnown: true,
			},
		});

		// 未知但非歧义的 who 不命中名单内任何人，撤回不得误删无关知情者。
		const retractUnknown = await postJson(
			running.origin,
			`/api/stories/${storyId}/memory/knowledge`,
			{ secretId: "sec-min", who: "未登记客人", knows: false },
		);
		expect(retractUnknown.status).toBe(200);
		expect(retractUnknown.json).toEqual({ ok: true });
		expect(await snapshot()).toEqual(afterReopen);

		// 撤回写在主分支节点，切到兄弟分支时原始知情恢复；切回主分支保持撤回。
		running.store.setHead(storyId, altHead.id);
		const onSibling = await snapshot();
		expect(onSibling.memoryKnowers).toEqual(expect.arrayContaining(["丙"]));
		expect(
			onSibling.memoryKnowers.some((name) => name === "小甲" || name === "甲"),
		).toBe(true);
		expect(onSibling.A).toEqual({
			visible: true,
			withheld: false,
			inputHasSecret: true,
			knowledgeKnown: true,
		});
		expect(onSibling.B).toEqual({
			visible: false,
			withheld: true,
			inputHasSecret: false,
			knowledgeKnown: false,
		});
		expect(onSibling.C).toEqual({
			visible: true,
			withheld: false,
			inputHasSecret: true,
			knowledgeKnown: true,
		});
		running.store.setHead(storyId, mainHead.id);
		expect(await snapshot()).toEqual(afterReopen);
	});
});
