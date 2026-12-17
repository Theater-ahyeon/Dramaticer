import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type LlmRequest,
	StoryStore,
	createBackgroundJobRegistry,
} from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { RecordingClient, channelsConfig } from "./preset-ds45-test-support.js";

const MAIN_STORY_ID = "legacy-main-story";
const OTHER_STORY_ID = "legacy-other-story";
const OLD_MIGRATED_AT = "2026-12-16T00:00:00.000Z";

const OLD_CLUE_FULL = "旧档摘要-OLDARCH。隐藏密文-OLDARCHSECRET。";
const DISABLED_FULL = "停用摘要-DISABLED。隐藏密文-DISABLEDSECRET。";
const PROFILE_FULL =
	"姓名：旧档馆主\n性别：男\n身份：档案管理员。\n外貌：左眉有旧疤。";
const SAME_NAME_FULL = "同名钥匙-OWNERSECRET_SAME。";
const OTHER_FULL = "邻铺摘要-OTHERSTORY。隐藏密文-OTHERSTORYSECRET。";

const MAIN_OLD_NODES: readonly (readonly ["user" | "assistant", string])[] = [
	["assistant", "暮色里，旧档馆主抬眼。柜台上放着一只木匣和一本旧册。"],
	["user", "我站在铺子门口，没有碰任何东西。"],
	["assistant", "旧版本回复。"],
	["user", "我拿起旧档钥匙，想看看旧档线索。"],
	["assistant", "旧版本回复。"],
	["user", "我念出停用钥匙。"],
	["assistant", "旧版本回复。"],
];

interface StaticSnapshot {
	readonly entities: unknown;
	readonly profiles: unknown;
	readonly lore: unknown;
	readonly migrated: unknown;
	readonly audit: unknown;
}

interface SeededFixture {
	readonly mainStoryId: string;
	readonly otherStoryId: string;
	readonly oldNodes: readonly { readonly role: string; readonly raw: string }[];
	readonly beforeOpen: {
		readonly main: StaticSnapshot;
		readonly other: StaticSnapshot;
	};
}

function normalize<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function staticSnapshot(store: StoryStore, storyId: string): StaticSnapshot {
	const entities = normalize(store.listEntities(storyId)).sort((a, b) =>
		String(a.name).localeCompare(String(b.name)),
	);
	const profiles = normalize(store.listEntityProfiles(storyId)).sort((a, b) =>
		String(a.entityId).localeCompare(String(b.entityId)),
	);
	const lore = normalize(store.listLoreEntries(storyId)).sort((a, b) =>
		String(a.name).localeCompare(String(b.name)),
	);
	const audit = normalize(store.listImportAuditEntries(storyId)).sort((a, b) =>
		String(a.source).localeCompare(String(b.source)),
	);
	return {
		entities,
		profiles,
		lore,
		migrated: normalize(store.getStoryValue(storyId, "lore.migrated_entries")),
		audit,
	};
}

function seedLegacyDatabase(dbPath: string): SeededFixture {
	const store = StoryStore.open(dbPath);
	try {
		store.createStory({ id: MAIN_STORY_ID, title: "旧档主故事" });
		let parentId: string | null = null;
		for (const [role, raw] of MAIN_OLD_NODES) {
			const node = store.appendNode({
				storyId: MAIN_STORY_ID,
				parentId,
				role,
				raw,
			});
			parentId = node.id;
		}
		if (parentId === null) throw new Error("旧库没有起始节点");
		store.setHead(MAIN_STORY_ID, parentId);

		const oldOwner = store.upsertEntity({
			storyId: MAIN_STORY_ID,
			kind: "character",
			name: "旧档馆主",
			description: "公开人物档案-OWNER_VISIBLE。",
			source: "character-card",
			aliases: ["旧档馆主", "青瓷缺口"],
		});
		store.upsertEntityProfile({
			entityId: oldOwner.id,
			storyId: MAIN_STORY_ID,
			roleInStory: "supporting",
			summary: "同名钥匙-OWNERSECRET_SAME",
			publicProfile: SAME_NAME_FULL,
			deepProfile: "",
			secrets: [],
			habits: [],
		});

		const oldClueEntity = store.upsertEntity({
			storyId: MAIN_STORY_ID,
			kind: "lore",
			name: "旧档线索",
			description: OLD_CLUE_FULL,
			source: "character-book",
			aliases: ["旧档线索", "旧档钥匙"],
		});
		store.upsertEntityProfile({
			entityId: oldClueEntity.id,
			storyId: MAIN_STORY_ID,
			roleInStory: "supporting",
			summary: "旧档摘要-OLDARCH",
			publicProfile: OLD_CLUE_FULL,
			deepProfile: "",
			secrets: [],
			habits: [],
		});

		const oldProfileEntity = store.upsertEntity({
			storyId: MAIN_STORY_ID,
			kind: "lore",
			name: "旧档人物档案",
			description: PROFILE_FULL,
			source: "character-book",
			aliases: ["旧档人物档案", "旧档人物"],
		});
		store.upsertEntityProfile({
			entityId: oldProfileEntity.id,
			storyId: MAIN_STORY_ID,
			roleInStory: "supporting",
			summary: "姓名：旧档馆主 性别：男 身份：档案管理员",
			publicProfile: PROFILE_FULL,
			deepProfile: "",
			secrets: [],
			habits: [],
		});

		const manualEntity = store.upsertEntity({
			storyId: MAIN_STORY_ID,
			kind: "character",
			name: "手改人物",
			description: "玩家原档描述-MANUAL_DESC。",
			source: "card",
			aliases: ["手改人物"],
		});
		store.upsertEntityProfile({
			entityId: manualEntity.id,
			storyId: MAIN_STORY_ID,
			roleInStory: "supporting",
			summary: "玩家手改摘要-MANUAL_SUMMARY",
			publicProfile: "玩家手改公开档案-MANUAL_PUBLIC",
			deepProfile: "",
			secrets: [],
			habits: [],
		});

		const mainLoreEntries = store.insertLoreEntries([
			{
				storyId: MAIN_STORY_ID,
				entityId: null,
				name: "停用旧线索",
				content: DISABLED_FULL,
				constant: false,
				keywords: ["停用钥匙"],
				source: "character-book:旧档馆主:2",
			},
			{
				storyId: MAIN_STORY_ID,
				entityId: oldProfileEntity.id,
				name: "旧档人物档案",
				content: PROFILE_FULL,
				constant: false,
				keywords: ["旧档人物"],
				source: "character-book:旧档馆主:3",
			},
			{
				storyId: MAIN_STORY_ID,
				entityId: oldClueEntity.id,
				name: "旧档线索",
				content: OLD_CLUE_FULL,
				constant: false,
				keywords: ["旧档钥匙"],
				source: "character-book:旧档馆主:1",
			},
			{
				storyId: MAIN_STORY_ID,
				entityId: oldOwner.id,
				name: "旧档馆主",
				content: SAME_NAME_FULL,
				constant: false,
				keywords: ["旧档馆主", "青瓷缺口"],
				source: "character-book:旧档馆主:4",
			},
		]);
		const mainBySource = new Map(
			mainLoreEntries.map((entry) => [entry.source, entry]),
		);
		const mainDisabled = mainBySource.get("character-book:旧档馆主:2");
		const mainProfile = mainBySource.get("character-book:旧档馆主:3");
		const mainClue = mainBySource.get("character-book:旧档馆主:1");
		const mainSameName = mainBySource.get("character-book:旧档馆主:4");
		if (
			mainDisabled === undefined ||
			mainProfile === undefined ||
			mainClue === undefined ||
			mainSameName === undefined
		) {
			throw new Error("旧库条目插入失败");
		}
		store.setStoryValue(MAIN_STORY_ID, "lore.migrated_entries", {
			[mainDisabled.id]: {
				migratedAt: OLD_MIGRATED_AT,
				destination: "skipped",
			},
			[mainProfile.id]: {
				migratedAt: OLD_MIGRATED_AT,
				destination: "entity",
				targetId: oldProfileEntity.id,
			},
			[mainClue.id]: {
				migratedAt: OLD_MIGRATED_AT,
				destination: "entity",
				targetId: oldClueEntity.id,
			},
			[mainSameName.id]: {
				migratedAt: OLD_MIGRATED_AT,
				destination: "entity",
				targetId: oldOwner.id,
			},
		});
		store.saveImportAuditEntries(MAIN_STORY_ID, [
			{
				source: "character-book:旧档馆主:1",
				title: "旧档线索",
				content: OLD_CLUE_FULL,
				matches: [{ kind: "entity", rules: ["structure:keyed"] }],
				rulePrimary: "entity",
				constant: false,
			},
			{
				source: "character-book:旧档馆主:2",
				title: "停用旧线索",
				content: DISABLED_FULL,
				matches: [{ kind: "entity", rules: ["structure:keyed"] }],
				rulePrimary: "entity",
				constant: false,
			},
			{
				source: "character-book:旧档馆主:3",
				title: "旧档人物档案",
				content: PROFILE_FULL,
				matches: [
					{
						kind: "entity",
						rules: ["title:entity", "content:profile-fields"],
					},
				],
				rulePrimary: "entity",
				constant: false,
			},
			{
				source: "character-book:旧档馆主:4",
				title: "旧档馆主",
				content: SAME_NAME_FULL,
				matches: [{ kind: "entity", rules: ["structure:keyed"] }],
				rulePrimary: "entity",
				constant: false,
			},
		]);

		store.createStory({ id: OTHER_STORY_ID, title: "旧档邻铺" });
		const otherRoot = store.appendNode({
			storyId: OTHER_STORY_ID,
			parentId: null,
			role: "assistant",
			raw: "暮色里，邻铺馆主抬眼。",
		});
		store.setHead(OTHER_STORY_ID, otherRoot.id);
		store.upsertEntity({
			storyId: OTHER_STORY_ID,
			kind: "character",
			name: "邻铺馆主",
			description: "公开人物档案-OTHER_VISIBLE。",
			source: "character-card",
			aliases: ["邻铺馆主"],
		});
		const otherClueEntity = store.upsertEntity({
			storyId: OTHER_STORY_ID,
			kind: "lore",
			name: "邻铺旧册",
			description: OTHER_FULL,
			source: "character-book",
			aliases: ["邻铺旧册", "邻铺钥匙"],
		});
		store.upsertEntityProfile({
			entityId: otherClueEntity.id,
			storyId: OTHER_STORY_ID,
			roleInStory: "supporting",
			summary: "邻铺摘要-OTHERSTORY",
			publicProfile: OTHER_FULL,
			deepProfile: "",
			secrets: [],
			habits: [],
		});
		const [otherLore] = store.insertLoreEntries([
			{
				storyId: OTHER_STORY_ID,
				entityId: otherClueEntity.id,
				name: "邻铺旧册",
				content: OTHER_FULL,
				constant: false,
				keywords: ["邻铺钥匙"],
				source: "character-book:邻铺馆主:1",
			},
		]);
		if (otherLore === undefined) throw new Error("独立故事条目插入失败");
		store.setStoryValue(OTHER_STORY_ID, "lore.migrated_entries", {
			[otherLore.id]: {
				migratedAt: OLD_MIGRATED_AT,
				destination: "entity",
				targetId: otherClueEntity.id,
			},
		});
		store.saveImportAuditEntries(OTHER_STORY_ID, [
			{
				source: "character-book:邻铺馆主:1",
				title: "邻铺旧册",
				content: OTHER_FULL,
				matches: [{ kind: "entity", rules: ["structure:keyed"] }],
				rulePrimary: "entity",
				constant: false,
			},
		]);

		return {
			mainStoryId: MAIN_STORY_ID,
			otherStoryId: OTHER_STORY_ID,
			oldNodes: normalize(store.getPathToNode(parentId)).map(
				(node: { role: string; raw: string }) => ({
					role: node.role,
					raw: node.raw,
				}),
			),
			beforeOpen: {
				main: staticSnapshot(store, MAIN_STORY_ID),
				other: staticSnapshot(store, OTHER_STORY_ID),
			},
		};
	} finally {
		store.close();
	}
}

function countOccurrences(text: string, needle: string): number {
	let total = 0;
	let from = 0;
	while (from < text.length) {
		const at = text.indexOf(needle, from);
		if (at < 0) break;
		total += 1;
		from = at + needle.length;
	}
	return total;
}

interface LegacyServer {
	readonly running: RunningServer;
	readonly client: RecordingClient;
	readonly seeded: SeededFixture;
	readonly close: () => Promise<void>;
}

async function openLegacyFixture(): Promise<LegacyServer> {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-legacy-upgrade-"));
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>legacy</title>",
	);
	const dbPath = join(dir, "legacy.db");
	const seeded = seedLegacyDatabase(dbPath);
	const client = new RecordingClient();
	const running = await startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
		channels: {
			load: async () => channelsConfig(),
			createClient: () => client,
			createBackgroundRegistry: () => createBackgroundJobRegistry({}),
		},
	});
	let closed = false;
	return {
		running,
		client,
		seeded,
		close: async () => {
			if (closed) return;
			closed = true;
			await running.close();
			rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
		},
	};
}

async function sendTurn(
	fixture: LegacyServer,
	storyId: string,
	text: string,
): Promise<{ request: LlmRequest; text: string }> {
	const before = fixture.client.requests.length;
	const response = await fetch(
		`${fixture.running.origin}/api/stories/${storyId}/turns`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text }),
		},
	);
	expect(response.status).toBe(200);
	await response.text();
	const requests = fixture.client.requests.slice(before);
	expect(requests.length).toBeGreaterThan(0);
	const request = requests.at(-1);
	if (request === undefined) throw new Error("缺少实际 writer 请求");
	return {
		request,
		text: request.messages.map((message) => message.content).join("\n"),
	};
}

describe("旧版已迁移世界书条目的升级回归", () => {
	it("中性不提前投递，旧线索与同名条目分别命中时各注入一次完整正文", async () => {
		const fixture = await openLegacyFixture();
		try {
			const neutral = await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我站在铺子门口，没有碰任何东西。",
			);
			expect(neutral.text).not.toContain("旧档摘要-OLDARCH");
			expect(neutral.text).not.toContain("OLDARCHSECRET");
			expect(neutral.text).not.toContain("OWNERSECRET_SAME");

			const triggered = await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我拿起旧档钥匙，想看看旧档线索。",
			);
			expect(countOccurrences(triggered.text, OLD_CLUE_FULL)).toBe(1);
			expect(countOccurrences(triggered.text, "OLDARCHSECRET")).toBe(1);

			const sameName = await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我指着青瓷缺口处的刻痕。",
			);
			expect(countOccurrences(sameName.text, SAME_NAME_FULL)).toBe(1);
			expect(countOccurrences(sameName.text, "OWNERSECRET_SAME")).toBe(1);
			expect(sameName.text).not.toContain("旧档摘要-OLDARCH");
		} finally {
			await fixture.close();
		}
	});

	it("禁用条目保持隔离，显式人物档案、玩家手改档案和独立故事不受影响", async () => {
		const fixture = await openLegacyFixture();
		try {
			const neutral = await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我站在铺子门口，没有碰任何东西。",
			);
			expect(neutral.text).not.toContain("停用摘要-DISABLED");
			expect(neutral.text).not.toContain("DISABLEDSECRET");
			expect(neutral.text).toContain("姓名：旧档馆主");
			expect(neutral.text).toContain("身份：档案管理员");
			expect(neutral.text).toContain("玩家手改摘要-MANUAL_SUMMARY");
			expect(neutral.text).not.toContain("邻铺摘要-OTHERSTORY");
			expect(neutral.text).not.toContain("OTHERSTORYSECRET");
			const owner = fixture.running.store
				.listEntities(fixture.seeded.mainStoryId)
				.find((entity) => entity.name === "旧档馆主");
			expect(owner).toMatchObject({
				kind: "character",
				description: "公开人物档案-OWNER_VISIBLE。",
				aliases: ["旧档馆主", "青瓷缺口"],
			});

			const disabled = await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我念出停用钥匙。",
			);
			expect(disabled.text).not.toContain("停用摘要-DISABLED");
			expect(disabled.text).not.toContain("DISABLEDSECRET");
			expect(disabled.text).toContain("姓名：旧档馆主");
			expect(disabled.text).toContain("玩家手改摘要-MANUAL_SUMMARY");
		} finally {
			await fixture.close();
		}
	});

	it("旧条目仅按手改关键词投递，保留玩家改写的摘要，停用后不回退到原文", async () => {
		const fixture = await openLegacyFixture();
		try {
			const { store } = fixture.running;
			const storyId = fixture.seeded.mainStoryId;
			const entry = store
				.listLoreEntries(storyId)
				.find((item) => item.source === "character-book:旧档馆主:1");
			if (!entry?.entityId) throw new Error("缺少旧档线索实体");
			const profile = store.getEntityProfile(entry.entityId);
			if (!profile) throw new Error("缺少旧档线索档案");
			store.upsertEntityProfile({ ...profile, summary: "玩家改写的公开摘要" });
			const edit = {
				storyId,
				nodeId: null,
				kind: "lore",
				target: entry.id,
				source: "player",
			} as const;
			store.savePlayerEdit({
				...edit,
				value: { content: "重写后的密文-EDITED。", keywords: ["新印记"] },
			});
			const head = store.getHead(storyId);
			if (!head) throw new Error("旧库缺少当前节点");
			store.saveSceneLog({
				nodeId: head.id,
				storyId,
				beat: "试探",
				present: ["旧档馆主", "旧档线索"],
				sceneEnds: false,
				sceneCard: null,
				bits: [],
				conditions: [],
				states: [],
				quotes: { submitted: 0, verified: 0 },
				repairs: [],
			});
			const oldKey = await sendTurn(fixture, storyId, "我拿起旧档钥匙。");
			expect(oldKey.text).toContain("玩家改写的公开摘要");
			expect(oldKey.text).toContain("设定：公开人物档案-OWNER_VISIBLE。");
			expect(oldKey.text).not.toContain("OWNERSECRET_SAME");
			expect(oldKey.text).not.toContain("OLDARCH");
			expect(oldKey.text).not.toContain("EDITED");
			const hit = await sendTurn(fixture, storyId, "我看见新印记。");
			expect(countOccurrences(hit.text, "重写后的密文-EDITED。")).toBe(1);
			expect(hit.text).not.toContain("OLDARCH");
			store.savePlayerEdit({ ...edit, value: null, disabled: true });
			const disabled = await sendTurn(fixture, storyId, "旧档钥匙上有新印记。");
			expect(disabled.text).toContain("玩家改写的公开摘要");
			expect(disabled.text).not.toContain("OLDARCH");
			expect(disabled.text).not.toContain("EDITED");
		} finally {
			await fixture.close();
		}
	});

	it("打开旧库与继续游玩不改写存储，旧节点和独立故事均保持原样", async () => {
		const fixture = await openLegacyFixture();
		try {
			expect({
				main: staticSnapshot(fixture.running.store, fixture.seeded.mainStoryId),
				other: staticSnapshot(
					fixture.running.store,
					fixture.seeded.otherStoryId,
				),
			}).toEqual(fixture.seeded.beforeOpen);

			await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我站在铺子门口，没有碰任何东西。",
			);
			await sendTurn(
				fixture,
				fixture.seeded.mainStoryId,
				"我拿起旧档钥匙，想看看旧档线索。",
			);

			expect({
				main: staticSnapshot(fixture.running.store, fixture.seeded.mainStoryId),
				other: staticSnapshot(
					fixture.running.store,
					fixture.seeded.otherStoryId,
				),
			}).toEqual(fixture.seeded.beforeOpen);
			const head = fixture.running.store.getHead(fixture.seeded.mainStoryId);
			if (head === null) throw new Error("旧库缺少当前节点");
			const path = fixture.running.store.getPathToNode(head.id);
			expect(
				path.slice(0, fixture.seeded.oldNodes.length).map((node) => ({
					role: node.role,
					raw: node.raw,
				})),
			).toEqual(fixture.seeded.oldNodes);
		} finally {
			await fixture.close();
		}
	});
});
