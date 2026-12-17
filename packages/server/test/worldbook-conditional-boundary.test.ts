import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LlmRequest, createBackgroundJobRegistry } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { RecordingClient, channelsConfig } from "./preset-ds45-test-support.js";

const NEUTRAL_INPUT = "我站在铺子门口，没有碰任何东西。";

function boundaryCard(
	suffix: string,
	entries: readonly {
		readonly title: string;
		readonly keys: readonly string[];
		readonly content: string;
	}[],
	charName = `铺主${suffix}`,
	charDescription = `公开人物档案-${suffix}。`,
) {
	return {
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: {
			name: charName,
			description: charDescription,
			personality: "沉稳。",
			scenario: "旧铺里有一只旧木匣。",
			first_mes: "暮色里，铺主抬眼。柜台上放着一只旧木匣和一本账册。",
			alternate_greetings: [],
			mes_example: "",
			creator_notes: "合成边界测试卡",
			system_prompt: "",
			post_history_instructions: "",
			creator: "test",
			character_version: "1.0",
			tags: [],
			extensions: {},
			character_book: {
				name: `线索册${suffix}`,
				description: "合成边界测试",
				scan_depth: 3,
				token_budget: 600,
				recursive_scanning: false,
				extensions: {},
				entries: entries.map((entry, index) => ({
					id: index + 1,
					keys: [...entry.keys],
					secondary_keys: [],
					comment: entry.title,
					content: entry.content,
					enabled: true,
					constant: false,
					selective: false,
					insertion_order: 100 + index,
					position: "before_char",
					use_regex: false,
					case_sensitive: false,
					extensions: {
						position: 0,
						probability: 100,
						useProbability: true,
					},
				})),
			},
		},
	};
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

interface Fixture {
	readonly running: RunningServer;
	readonly client: RecordingClient;
	readonly close: () => Promise<void>;
}

async function openFixture(): Promise<Fixture> {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-cond-boundary-"));
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>boundary</title>",
	);
	const client = new RecordingClient();
	const running = await startServer({
		dbPath: join(dir, "story.db"),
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
	const close = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		await running.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
	};
	onTestFinished(close);
	return { running, client, close };
}

async function importBoundaryCard(
	running: RunningServer,
	suffix: string,
	entries: readonly {
		readonly title: string;
		readonly keys: readonly string[];
		readonly content: string;
	}[],
	charName?: string,
	charDescription?: string,
): Promise<string> {
	const response = await fetch(`${running.origin}/api/stories/from-card`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			title: `边界-${suffix}`,
			card: {
				format: "json",
				data: JSON.stringify(
					boundaryCard(suffix, entries, charName, charDescription),
				),
			},
		}),
	});
	const json = (await response.json()) as { story?: { id?: string } };
	expect(response.status).toBe(201);
	const storyId = json.story?.id;
	expect(typeof storyId).toBe("string");
	if (typeof storyId !== "string") throw new Error("导入没有返回故事 ID");
	return storyId;
}

async function sendWriterTurn(
	running: RunningServer,
	client: RecordingClient,
	storyId: string,
	text: string,
): Promise<string> {
	const before = client.requests.length;
	const response = await fetch(
		`${running.origin}/api/stories/${storyId}/turns`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text }),
		},
	);
	expect(response.status).toBe(200);
	await response.text();
	const requests = client.requests.slice(before);
	expect(requests.length).toBeGreaterThan(0);
	const request = requests.at(-1);
	if (request === undefined) throw new Error("回合没有发出模型请求");
	return request.messages.map((message) => message.content).join("\n");
}

describe("条件世界书边界回归", () => {
	it("同名人物且标题等于关键词时，人物档案保持公开且秘密只在触发后出现一次", async () => {
		const fixture = await openFixture();
		try {
			const full = "隐藏钥匙-SAMENAME_SECRET。";
			const storyId = await importBoundaryCard(
				fixture.running,
				"SAME",
				[
					{
						title: "铺主SAME",
						keys: ["铺主SAME", "青瓷缺口SAME"],
						content: full,
					},
				],
				"铺主SAME",
				"公开人物档案-SAME-VISIBLE。",
			);
			const neutral = await sendWriterTurn(
				fixture.running,
				fixture.client,
				storyId,
				NEUTRAL_INPUT,
			);
			expect(neutral).toContain("公开人物档案-SAME-VISIBLE");
			expect(neutral).not.toContain("SAMENAME_SECRET");
			expect(neutral).not.toContain(full);
			const triggered = await sendWriterTurn(
				fixture.running,
				fixture.client,
				storyId,
				"我凑近木匣，想看看青瓷缺口SAME。",
			);
			expect(triggered).toContain("公开人物档案-SAME-VISIBLE");
			expect(countOccurrences(triggered, full)).toBe(1);
			expect(countOccurrences(triggered, "SAMENAME_SECRET")).toBe(1);
		} finally {
			await fixture.close();
		}
	});

	it("互换两个关键词顺序时，默认原生实际 writer 的可见性保持一致", async () => {
		const fixture = await openFixture();
		try {
			const runOrder = async (
				suffix: string,
				keys: readonly string[],
			): Promise<{
				neutralSecret: number;
				neutralFull: number;
				triggerFull: number;
				triggerSecret: number;
			}> => {
				const full = `顺序秘密-${suffix}-SECRET。`;
				const storyId = await importBoundaryCard(fixture.running, suffix, [
					{
						title: `青瓷缺口${suffix}`,
						keys,
						content: full,
					},
				]);
				const neutral = await sendWriterTurn(
					fixture.running,
					fixture.client,
					storyId,
					NEUTRAL_INPUT,
				);
				const triggered = await sendWriterTurn(
					fixture.running,
					fixture.client,
					storyId,
					`我凑近木匣，想看看青瓷缺口${suffix}。`,
				);
				return {
					neutralSecret: countOccurrences(neutral, `${suffix}-SECRET`),
					neutralFull: countOccurrences(neutral, full),
					triggerFull: countOccurrences(triggered, full),
					triggerSecret: countOccurrences(triggered, `${suffix}-SECRET`),
				};
			};
			const first = await runOrder("ORDA", ["青瓷缺口ORDA", "备用钥匙ORDA"]);
			const second = await runOrder("ORDB", ["备用钥匙ORDB", "青瓷缺口ORDB"]);
			expect(first).toEqual(second);
			expect(first).toEqual({
				neutralSecret: 0,
				neutralFull: 0,
				triggerFull: 1,
				triggerSecret: 1,
			});
		} finally {
			await fixture.close();
		}
	});

	it("短多行条件线索不进入中性请求，命中后只注入完整正文一次", async () => {
		const fixture = await openFixture();
		try {
			const full = "铜匣密码-MULTI\n潮汐退去-MULTI";
			const storyId = await importBoundaryCard(fixture.running, "MULTI", [
				{
					title: "匣中纸条标题-MULTI",
					keys: ["青瓷缺口MULTI"],
					content: full,
				},
			]);
			const neutral = await sendWriterTurn(
				fixture.running,
				fixture.client,
				storyId,
				NEUTRAL_INPUT,
			);
			expect(neutral).not.toContain("铜匣密码-MULTI");
			expect(neutral).not.toContain("潮汐退去-MULTI");
			expect(neutral).not.toContain(full);
			const triggered = await sendWriterTurn(
				fixture.running,
				fixture.client,
				storyId,
				"我凑近木匣，想看看青瓷缺口MULTI。",
			);
			expect(countOccurrences(triggered, full)).toBe(1);
			expect(countOccurrences(triggered, "潮汐退去-MULTI")).toBe(1);
		} finally {
			await fixture.close();
		}
	});

	it("父预筛不能让本轮未命中的动态线索进入，本轮命中的线索必须注入", async () => {
		const fixture = await openFixture();
		try {
			const alphaFull = "线索甲正文-ALPHA_PREF。隐藏密文-ALPHASECRET_PREF。";
			const betaFull = "线索乙正文-BETA_PREF。隐藏密文-BETASECRET_PREF。";
			const storyId = await importBoundaryCard(fixture.running, "PREF", [
				{
					title: "线索甲PREF",
					keys: ["甲钥匙PREF"],
					content: alphaFull,
				},
				{
					title: "线索乙PREF",
					keys: ["乙钥匙PREF"],
					content: betaFull,
				},
			]);
			const entries = fixture.running.store.listLoreEntries(storyId);
			const alpha = entries.find((entry) => entry.name === "线索甲PREF");
			const beta = entries.find((entry) => entry.name === "线索乙PREF");
			expect(alpha).toBeDefined();
			expect(beta).toBeDefined();
			if (alpha === undefined || beta === undefined)
				throw new Error("缺少世界书条目");
			const rootId = fixture.running.store.getHead(storyId)?.id;
			expect(rootId).toBeDefined();
			if (rootId === undefined) throw new Error("缺少根节点");
			fixture.running.store.saveLorePrefilter({
				nodeId: rootId,
				storyId,
				entryIds: [alpha.id],
			});
			const neutral = await sendWriterTurn(
				fixture.running,
				fixture.client,
				storyId,
				NEUTRAL_INPUT,
			);
			expect(neutral).not.toContain("ALPHA_PREF");
			expect(neutral).not.toContain("ALPHASECRET_PREF");
			expect(neutral).not.toContain("BETA_PREF");
			expect(neutral).not.toContain("BETASECRET_PREF");
			const afterNeutralHeadId = fixture.running.store.getHead(storyId)?.id;
			expect(afterNeutralHeadId).toBeDefined();
			if (afterNeutralHeadId === undefined) throw new Error("缺少中性回合节点");
			fixture.running.store.saveLorePrefilter({
				nodeId: afterNeutralHeadId,
				storyId,
				entryIds: [alpha.id],
			});
			const betaHit = await sendWriterTurn(
				fixture.running,
				fixture.client,
				storyId,
				"我拿起乙钥匙PREF。",
			);
			expect(betaHit).not.toContain("ALPHA_PREF");
			expect(betaHit).not.toContain("ALPHASECRET_PREF");
			expect(countOccurrences(betaHit, betaFull)).toBe(1);
			expect(countOccurrences(betaHit, "BETASECRET_PREF")).toBe(1);

			const alphaStoryId = await importBoundaryCard(fixture.running, "PREFA", [
				{
					title: "线索甲PREFA",
					keys: ["甲钥匙PREFA"],
					content: "线索甲正文-ALPHA_A。隐藏密文-ALPHASECRET_A。",
				},
				{
					title: "线索乙PREFA",
					keys: ["乙钥匙PREFA"],
					content: "线索乙正文-BETA_A。隐藏密文-BETASECRET_A。",
				},
			]);
			const entriesA = fixture.running.store.listLoreEntries(alphaStoryId);
			const alphaA = entriesA.find((entry) => entry.name === "线索甲PREFA");
			expect(alphaA).toBeDefined();
			if (alphaA === undefined) throw new Error("缺少甲条目");
			const alphaRootId = fixture.running.store.getHead(alphaStoryId)?.id;
			expect(alphaRootId).toBeDefined();
			if (alphaRootId === undefined) throw new Error("缺少甲故事根节点");
			fixture.running.store.saveLorePrefilter({
				nodeId: alphaRootId,
				storyId: alphaStoryId,
				entryIds: [alphaA.id],
			});
			const alphaHit = await sendWriterTurn(
				fixture.running,
				fixture.client,
				alphaStoryId,
				"我拿起甲钥匙PREFA。",
			);
			expect(
				countOccurrences(
					alphaHit,
					"线索甲正文-ALPHA_A。隐藏密文-ALPHASECRET_A。",
				),
			).toBe(1);
			expect(alphaHit).not.toContain("BETA_A");
		} finally {
			await fixture.close();
		}
	});

	it("明示人物档案与纯名单在默认原生 writer 中保持公开可见", async () => {
		const fixture = await openFixture();
		try {
			const profileStory = await importBoundaryCard(
				fixture.running,
				"PROFILE",
				[
					{
						title: "值夜档案",
						keys: ["值夜档案"],
						content: "姓名：守夜人\n性别：女\n身份：巡夜人\n外貌：左眉有旧疤。",
					},
				],
				"守夜人",
				"人物描述-SENTINEL_VISIBLE。",
			);
			const profileNeutral = await sendWriterTurn(
				fixture.running,
				fixture.client,
				profileStory,
				NEUTRAL_INPUT,
			);
			expect(profileNeutral).toContain("人物描述-SENTINEL_VISIBLE");
			expect(profileNeutral).toContain("姓名：守夜人");
			expect(profileNeutral).toContain("巡夜人");
			expect(profileNeutral).toContain("左眉有旧疤");

			const listStory = await importBoundaryCard(fixture.running, "LIST", [
				{
					title: "巡夜名册",
					keys: ["名册"],
					content: "苏瑾\n陆沉\n白鹿",
				},
			]);
			const listNeutral = await sendWriterTurn(
				fixture.running,
				fixture.client,
				listStory,
				NEUTRAL_INPUT,
			);
			expect(listNeutral).toContain("苏瑾");
			expect(listNeutral).toContain("陆沉");
			expect(listNeutral).toContain("白鹿");
		} finally {
			await fixture.close();
		}
	});
});
