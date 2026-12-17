import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StoryStore } from "@dramaticer/core";
import {
	type JsonObject,
	ST_WORLDBOOKS_ARCHIVE_KV_KEY,
	buildStoryCharacterCardPayloads,
	createStCardContentCodec,
	parseCharacterCardCharx,
	readArchivedWorldBooks,
} from "@dramaticer/st-compat";
import { decode as decodeText } from "png-chunk-text";
import extractChunks from "png-chunks-extract";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const SOURCE_CARD_NAME = "雾港档案员";
const EMBEDDED_BOOK_NAME = "旧港藏钟册";
const EMBEDDED_BOOK_DESCRIPTION = "只记录旧港钟楼与潮汐条目。";
const ATTACHED_CONTENT = "随行箱夹层里放着一把备用钥匙。";
const ATTACHED_KEY = "备用钥匙";
const NATIVE_TITLE = "原生自建钟表铺";
const NATIVE_LORE_CONTENT = "广场中央有一张原生长椅。";

interface BookEntry extends Record<string, unknown> {
	readonly id: number;
	readonly content: string;
	readonly keys: string[];
	enabled: boolean;
}

interface CharacterBook extends Record<string, unknown> {
	readonly name: string;
	readonly description: string;
	readonly scan_depth: number;
	readonly token_budget: number;
	readonly recursive_scanning: boolean;
	readonly entries: BookEntry[];
}

const EMBEDDED_BOOK: CharacterBook = {
	name: EMBEDDED_BOOK_NAME,
	description: EMBEDDED_BOOK_DESCRIPTION,
	scan_depth: 6,
	token_budget: 1400,
	recursive_scanning: true,
	entries: [
		{
			id: 42,
			keys: ["铜钟", "潮钟"],
			secondary_keys: ["大潮"],
			comment: "潮钟规则",
			name: "潮钟规则",
			content: "退潮以后，第三码头会露出刻着潮纹的铜钟。",
			constant: false,
			selective: true,
			insertion_order: 35,
			enabled: true,
			position: "after_char",
			case_sensitive: false,
			extensions: {
				position: 1,
				depth: 4,
				probability: 80,
				useProbability: true,
				synthetic_unknown_extension: { keep: ["原样", 1] },
			},
		},
		{
			id: 105,
			keys: ["雾灯"],
			secondary_keys: [],
			comment: "",
			name: "",
			content: "北堤的雾灯遇到潮雾才会点亮。",
			constant: false,
			selective: false,
			insertion_order: 12,
			enabled: false,
			position: "before_char",
			case_sensitive: true,
			extensions: {
				synthetic_only_extension: { note: "保留" },
			},
		},
		{
			id: 7,
			keys: [],
			secondary_keys: [],
			comment: "",
			name: "",
			content: "",
			constant: false,
			selective: false,
			insertion_order: 0,
			enabled: true,
			position: "before_char",
			case_sensitive: false,
			extensions: {},
		},
	],
};

const ATTACHED_WORLD = {
	name: "随行补给册",
	description: "附加来源说明",
	scan_depth: 2,
	token_budget: 150,
	recursive_scanning: false,
	entries: {
		"902": {
			uid: 902,
			key: [ATTACHED_KEY],
			keysecondary: [],
			comment: "备用钥匙",
			content: ATTACHED_CONTENT,
			constant: false,
			disable: false,
			order: 50,
			position: 0,
			depth: 4,
			probability: 100,
			useProbability: true,
			selective: false,
			extensions: {},
		},
	},
};

const SOURCE_CARD = {
	spec: "chara_card_v3",
	spec_version: "3.0",
	data: {
		name: SOURCE_CARD_NAME,
		description: "合成角色描述。",
		personality: "谨慎。",
		scenario: "旧港钟楼。",
		first_mes: "潮声退去，钟楼的门虚掩着。",
		mes_example: "",
		creator_notes: "合成卡。",
		system_prompt: "",
		post_history_instructions: "",
		alternate_greetings: ["雾从码头漫上来。"],
		group_only_greetings: [],
		tags: ["合成"],
		creator: "合成",
		character_version: "1.0",
		extensions: {},
		character_book: EMBEDDED_BOOK,
	},
};

function asRecord(value: unknown, label: string): JsonObject {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${label} 不是 JSON 对象`);
	}
	return value as JsonObject;
}

function expectedEntries(): BookEntry[] {
	const entries = structuredClone(EMBEDDED_BOOK.entries);
	const disabledEntry = entries.find((entry) => entry.id === 42);
	if (disabledEntry === undefined) throw new Error("合成条目 42 缺失");
	disabledEntry.enabled = false;
	return entries;
}

function cardBookOf(root: JsonObject, label: string): JsonObject {
	const data = asRecord(root.data, `${label}.data`);
	return asRecord(data.character_book, `${label}.character_book`);
}

function extractPngPayloads(bytes: Uint8Array): {
	readonly v2: JsonObject;
	readonly v3: JsonObject;
} {
	const textChunks = new Map<string, string>();
	for (const chunk of extractChunks(bytes)) {
		if (chunk.name !== "tEXt") continue;
		const decoded = decodeText(chunk);
		textChunks.set(decoded.keyword, decoded.text);
	}
	const chara = textChunks.get("chara");
	const ccv3 = textChunks.get("ccv3");
	if (chara === undefined || ccv3 === undefined) {
		throw new Error("PNG 缺少 chara 或 ccv3 文本块");
	}
	const decodePayload = (text: string, label: string): JsonObject =>
		asRecord(JSON.parse(Buffer.from(text, "base64").toString("utf8")), label);
	return {
		v2: decodePayload(chara, "PNG chara 载荷"),
		v3: decodePayload(ccv3, "PNG ccv3 载荷"),
	};
}

function assertEmbeddedBookPreserved(book: unknown, label: string): void {
	const actual = asRecord(book, `${label}.character_book`);
	for (const field of [
		"name",
		"description",
		"scan_depth",
		"token_budget",
		"recursive_scanning",
	] as const) {
		expect(actual[field], `${label}.${field}`).toEqual(EMBEDDED_BOOK[field]);
	}
	const rawEntries = actual.entries;
	expect(Array.isArray(rawEntries), `${label}.entries`).toBe(true);
	if (!Array.isArray(rawEntries)) return;
	const entries = rawEntries as unknown[];
	const expected = expectedEntries();
	expect(
		entries.slice(0, expected.length),
		`${label}.entries 原始条目`,
	).toEqual(expected);

	const appended = entries.slice(expected.length);
	expect(appended, `${label} 仅追加外部条目`).toHaveLength(1);
	const attachedMatches = appended.filter(
		(entry) =>
			asRecord(entry, `${label} 附加条目`).content === ATTACHED_CONTENT,
	);
	expect(attachedMatches, `${label} 附加来源条目数量`).toHaveLength(1);
	const attached = asRecord(attachedMatches[0], `${label} 附加条目`);
	expect(attached.keys, `${label} 附加关键词`).toContain(ATTACHED_KEY);
	expect(attached.id, `${label} 附加条目 ID`).not.toBe(42);
	expect(attached.id, `${label} 附加条目 ID`).not.toBe(105);
	expect(attached.id, `${label} 附加条目 ID`).not.toBe(7);

	const originalContents = expected
		.map((entry) => entry.content)
		.filter((content) => content.length > 0);
	for (const entry of appended) {
		expect(originalContents, `${label} 附加来源不应重复内嵌条目`).not.toContain(
			asRecord(entry, `${label} 附加条目`).content,
		);
	}
}

function storageSnapshot(
	store: RunningServer["store"],
	storyId: string,
): string {
	return JSON.stringify({
		story: store.getStory(storyId),
		settings: store.getStorySettings(storyId),
		lore: store.listLoreEntries(storyId),
		edits: store.listPlayerEdits(storyId),
		nodes: store.listStoryNodes(storyId),
		worldbooks: store.getStoryValue(storyId, ST_WORLDBOOKS_ARCHIVE_KV_KEY),
		archivedWorlds: readArchivedWorldBooks(store, storyId),
	});
}

async function postJson(
	origin: string,
	pathname: string,
	body: unknown,
): Promise<Response> {
	return fetch(`${origin}${pathname}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function exportCardBytes(
	origin: string,
	storyId: string,
	format: "png" | "charx",
): Promise<Uint8Array> {
	const response = await fetch(
		`${origin}/api/stories/${encodeURIComponent(storyId)}/export-card?format=${format}`,
	);
	expect(response.status).toBe(200);
	return new Uint8Array(await response.arrayBuffer());
}

async function startBookServer(): Promise<RunningServer> {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-card-book-"));
	onTestFinished(() =>
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		}),
	);
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

// 双块 PNG 优先读取 CCv3，单独移除该块才能验证旧版读入路径。
function v2OnlyPng(bytes: Uint8Array): Uint8Array {
	let offset = 8;
	for (const chunk of extractChunks(bytes)) {
		const next = offset + chunk.data.length + 12;
		if (chunk.name === "tEXt" && decodeText(chunk).keyword === "ccv3") {
			return Buffer.concat([bytes.subarray(0, offset), bytes.subarray(next)]);
		}
		offset = next;
	}
	throw new Error("缺少 CCv3 块");
}

describe("角色卡内嵌世界书导出保真", () => {
	it("V3 卡内嵌书经 PNG(CCv2/CCv3)/CharX 导出再导入再导出保留书与条目结构，并区分附加来源", async () => {
		const running = await startBookServer();

		const imported = await postJson(running.origin, "/api/stories/from-card", {
			title: "旧港档案迁移",
			card: { format: "json", data: JSON.stringify(SOURCE_CARD) },
			worlds: [JSON.stringify(ATTACHED_WORLD)],
		});
		expect(imported.status).toBe(201);
		const importedBody = (await imported.json()) as {
			readonly story: { readonly id: string };
			readonly cardName: string;
		};
		expect(importedBody.cardName).toBe(SOURCE_CARD_NAME);
		const storyId = importedBody.story.id;

		const embeddedLore = running.store
			.listLoreEntries(storyId)
			.find(
				(entry) => entry.source === `character-book:${SOURCE_CARD_NAME}:42`,
			);
		expect(embeddedLore).toBeDefined();
		if (embeddedLore === undefined) return;
		const disabled = await postJson(
			running.origin,
			`/api/stories/${storyId}/lore-copy/${embeddedLore.id}`,
			{ disabled: true },
		);
		expect(disabled.status).toBe(200);

		const sourceStorageBefore = storageSnapshot(running.store, storyId);

		const pngBytes = await exportCardBytes(running.origin, storyId, "png");
		const pngPayloads = extractPngPayloads(pngBytes);
		expect(pngPayloads.v2.spec).toBe("chara_card_v2");
		expect(pngPayloads.v3.spec).toBe("chara_card_v3");
		assertEmbeddedBookPreserved(
			cardBookOf(pngPayloads.v2, "PNG CCv2"),
			"PNG CCv2",
		);
		assertEmbeddedBookPreserved(
			cardBookOf(pngPayloads.v3, "PNG CCv3"),
			"PNG CCv3",
		);

		const charxBytes = await exportCardBytes(running.origin, storyId, "charx");
		const sourceCharx = parseCharacterCardCharx(charxBytes);
		expect(sourceCharx.card.spec).toBe("chara_card_v3");
		assertEmbeddedBookPreserved(
			cardBookOf(sourceCharx.card.raw, "源故事 CharX"),
			"源故事 CharX",
		);
		expect(storageSnapshot(running.store, storyId)).toBe(sourceStorageBefore);

		for (const [format, bytes, label] of [
			["png", pngBytes, "PNG"],
			["png", v2OnlyPng(pngBytes), "PNG CCv2"],
			["charx", charxBytes, "CharX"],
		] as const) {
			const reimported = await postJson(
				running.origin,
				"/api/stories/from-card",
				{
					card: {
						format,
						data: Buffer.from(bytes).toString("base64"),
					},
				},
			);
			expect(reimported.status, `${label} 再导入`).toBe(201);
			const reimportedBody = (await reimported.json()) as {
				readonly story: { readonly id: string };
			};
			const reimportedId = reimportedBody.story.id;

			const reexportPng = await exportCardBytes(
				running.origin,
				reimportedId,
				"png",
			);
			const reexportPngPayloads = extractPngPayloads(reexportPng);
			assertEmbeddedBookPreserved(
				cardBookOf(reexportPngPayloads.v2, `${label} 回导再导出 PNG CCv2`),
				`${label} 回导再导出 PNG CCv2`,
			);
			assertEmbeddedBookPreserved(
				cardBookOf(reexportPngPayloads.v3, `${label} 回导再导出 PNG CCv3`),
				`${label} 回导再导出 PNG CCv3`,
			);

			const reexportCharx = await exportCardBytes(
				running.origin,
				reimportedId,
				"charx",
			);
			const reexportParsed = parseCharacterCardCharx(reexportCharx);
			const expectedBook = cardBookOf(pngPayloads.v3, "首轮导出");
			for (const payload of [
				reexportPngPayloads.v2,
				reexportPngPayloads.v3,
				reexportParsed.card.raw,
			]) {
				expect(cardBookOf(payload, label), label).toEqual(expectedBook);
			}
			assertEmbeddedBookPreserved(
				cardBookOf(reexportParsed.card.raw, `${label} 回导再导出 CharX`),
				`${label} 回导再导出 CharX`,
			);
		}
	});

	it("混合来源保留原生设定和玩家编辑，避开字符串 ID 与隐式下标并排除迁移副本", () => {
		const store = StoryStore.open(":memory:");
		onTestFinished(() => store.close());
		const { id } = store.createStory({ id: "mixed", title: NATIVE_TITLE });
		const codec = createStCardContentCodec();
		const embedded = {
			id: "2",
			name: "旧名",
			comment: "旧名",
			key: ["旧键"],
			constant: true,
			content: "旧正文",
			extensions: { extra: "保留" },
		};
		const implicit = { keys: ["暗礁"], content: "  西岸有暗礁。  " };
		const book = { ...EMBEDDED_BOOK, entries: [embedded, implicit] };
		const card = codec.parseCard({
			format: "json",
			data: JSON.stringify({
				...SOURCE_CARD,
				data: { ...SOURCE_CARD.data, character_book: book },
			}),
		});
		codec.importContent(store, id, { card });
		const entity = store.upsertEntity({
			storyId: id,
			name: "人物：守灯人",
			kind: "character",
			source: "native",
		});
		store.upsertEntityProfile({
			storyId: id,
			entityId: entity.id,
			roleInStory: "main",
			summary: "原生档案",
		});
		const worlds = [
			codec.parseWorld(
				JSON.stringify({
					entries: {
						...ATTACHED_WORLD.entries,
						"903": {
							...ATTACHED_WORLD.entries["902"],
							uid: 903,
							key: ["暗格"],
							disable: true,
						},
						"904": {
							comment: entity.name,
							key: ["守灯人"],
							content: "外接人物设定",
						},
					},
				}),
			),
		];
		codec.importContent(store, id, { worlds });
		codec.importContent(store, id, { worlds });
		store.upsertWorldAxiom({
			storyId: id,
			title: "长椅",
			content: NATIVE_LORE_CONTENT,
			sortOrder: 9,
			enabled: true,
		});
		const original = store
			.listLoreEntries(id)
			.find((item) => item.name === "旧名");
		if (!original) throw new Error("缺少原始条目");
		store.savePlayerEdit({
			storyId: id,
			nodeId: null,
			kind: "lore",
			target: original.id,
			source: "player",
			value: {
				name: "新名",
				keywords: ["新键"],
				constant: false,
				content: "新正文",
			},
		});
		const { ccv3 } = buildStoryCharacterCardPayloads(store, id);
		const entries = cardBookOf(ccv3, "混合来源").entries;
		expect(entries).toHaveLength(7);
		if (!Array.isArray(entries)) throw new Error("缺少条目数组");
		expect(entries.slice(0, 2)).toEqual([
			{
				id: "2",
				name: "新名",
				comment: "新名",
				keys: ["新键"],
				constant: false,
				content: "新正文",
				extensions: embedded.extensions,
			},
			implicit,
		]);
		const preview = codec.listEmbeddedWorldEntries(
			codec.parseCard({ format: "json", data: JSON.stringify(ccv3) }),
		);
		expect(preview.filter((item) => item.content === ATTACHED_CONTENT)).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ keywords: [ATTACHED_KEY], disabled: false }),
				expect.objectContaining({ keywords: ["暗格"], disabled: true }),
			]),
		);
		expect(preview.map((item) => item.content).sort()).toEqual(
			[
				"新正文",
				implicit.content,
				NATIVE_LORE_CONTENT,
				"原生档案",
				"外接人物设定",
				ATTACHED_CONTENT,
				ATTACHED_CONTENT,
			].sort(),
		);
	});

	it("纯原生自建故事只附加外部世界书时仍按原生导出生成 character_book", async () => {
		const running = await startBookServer();

		const created = await postJson(running.origin, "/api/stories", {
			id: "native-card-book-story",
			title: NATIVE_TITLE,
		});
		expect(created.status).toBe(201);
		const nativeId = "native-card-book-story";
		running.store.insertLoreEntries([
			{
				storyId: nativeId,
				entityId: null,
				name: "原生长椅",
				content: NATIVE_LORE_CONTENT,
				constant: true,
				keywords: ["长椅"],
				source: "native:long-chair",
			},
		]);
		const importedWorld = await postJson(
			running.origin,
			`/api/stories/${nativeId}/import`,
			{ worlds: [JSON.stringify(ATTACHED_WORLD)] },
		);
		expect(importedWorld.status).toBe(200);

		const nativePng = await exportCardBytes(running.origin, nativeId, "png");
		const payloads = extractPngPayloads(nativePng);
		const nativeBook = cardBookOf(payloads.v3, "原生故事 PNG CCv3");
		expect(nativeBook.name).toBe(NATIVE_TITLE);
		expect(nativeBook.name).not.toBe(ATTACHED_WORLD.name);
		const rawEntries = nativeBook.entries;
		expect(Array.isArray(rawEntries)).toBe(true);
		if (!Array.isArray(rawEntries)) return;
		const contents = rawEntries.map(
			(entry) => asRecord(entry, "原生条目").content,
		);
		expect(contents).toContain(NATIVE_LORE_CONTENT);
		expect(contents).toContain(ATTACHED_CONTENT);
	});
});
