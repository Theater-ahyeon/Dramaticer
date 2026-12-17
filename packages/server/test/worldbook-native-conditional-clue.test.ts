import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LlmRequest, createBackgroundJobRegistry } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { RecordingClient, channelsConfig } from "./preset-ds45-test-support.js";

const NEUTRAL_INPUT = "我站在铺子门口，没有碰任何东西。";
const DISABLED_INPUT = "我念出禁断铜钥。";
const TRIGGER_INPUT = "我凑近木匣，想看看青瓷缺口。";

type Suffix = "A" | "B";

function markers(suffix: Suffix) {
	return {
		summary: `摘要标记-SUMMARY_${suffix}`,
		secret: `隐藏密文-SECRET_${suffix}`,
		full: `摘要标记-SUMMARY_${suffix}。隐藏密文-SECRET_${suffix}。`,
		character: `公开人物档案-VISIBLE_${suffix}`,
		constant: `常驻公开事实-CONSTANT_${suffix}`,
		disabledSummary: `禁用摘要-DISABLED_SUMMARY_${suffix}`,
		disabledSecret: `禁用密文-DISABLED_SECRET_${suffix}`,
	};
}

function syntheticCard(suffix: Suffix) {
	return {
		spec: "chara_card_v3",
		spec_version: "3.0",
		data: {
			name: `旧铺主${suffix}`,
			description: `公开人物档案-VISIBLE_${suffix}：守着一间旧铺。`,
			personality: "沉稳。",
			scenario: "旧铺里有一只未查明的旧木匣。",
			first_mes: "暮色里，铺主抬眼。柜台上放着一只旧木匣和一本账册。",
			alternate_greetings: [],
			mes_example: "",
			creator_notes: "合成最小测试卡",
			system_prompt: "",
			post_history_instructions: "",
			creator: "test",
			character_version: "1.0",
			tags: [],
			extensions: {},
			character_book: {
				name: `合成线索册${suffix}`,
				description: "物件条件线索",
				scan_depth: 3,
				token_budget: 600,
				recursive_scanning: false,
				extensions: {},
				entries: [
					{
						id: 1,
						keys: ["青瓷缺口"],
						secondary_keys: [],
						comment: `匣中纸条标题-${suffix}`,
						content: `摘要标记-SUMMARY_${suffix}。隐藏密文-SECRET_${suffix}。`,
						enabled: true,
						constant: false,
						selective: false,
						insertion_order: 100,
						position: "before_char",
						use_regex: false,
						case_sensitive: false,
						extensions: {
							position: 0,
							probability: 100,
							useProbability: true,
						},
					},
					{
						id: 2,
						keys: ["禁断铜钥"],
						secondary_keys: [],
						comment: `禁用线索标题-${suffix}`,
						content: `禁用摘要-DISABLED_SUMMARY_${suffix}。禁用密文-DISABLED_SECRET_${suffix}。`,
						enabled: false,
						constant: false,
						selective: false,
						insertion_order: 101,
						position: "before_char",
						use_regex: false,
						case_sensitive: false,
						extensions: {
							position: 0,
							probability: 100,
							useProbability: true,
						},
					},
					{
						id: 3,
						keys: ["常驻灯牌"],
						secondary_keys: [],
						comment: `常驻桥牌标题-${suffix}`,
						content: `常驻公开事实-CONSTANT_${suffix}：码头停摆。`,
						enabled: true,
						constant: true,
						selective: false,
						insertion_order: 102,
						position: "before_char",
						use_regex: false,
						case_sensitive: false,
						extensions: {
							position: 0,
							probability: 100,
							useProbability: true,
						},
					},
				],
			},
		},
	};
}

function countOccurrences(text: string, needle: string): number {
	let count = 0;
	let index = 0;
	while (index < text.length) {
		const found = text.indexOf(needle, index);
		if (found === -1) break;
		count += 1;
		index = found + needle.length;
	}
	return count;
}

function expectUntriggered(request: string, suffix: Suffix): void {
	const marker = markers(suffix);
	expect(request).not.toContain(marker.summary);
	expect(request).not.toContain(marker.secret);
	expect(request).not.toContain(marker.full);
	expect(request).not.toContain(marker.disabledSummary);
	expect(request).not.toContain(marker.disabledSecret);
	expect(request).toContain(marker.character);
	expect(request).toContain(marker.constant);
}

function expectTriggeredOnce(request: string, suffix: Suffix): void {
	const marker = markers(suffix);
	expect(request).toContain(marker.full);
	expect(countOccurrences(request, marker.full)).toBe(1);
	expect(countOccurrences(request, marker.secret)).toBe(1);
	expect(request).not.toContain(marker.disabledSummary);
	expect(request).not.toContain(marker.disabledSecret);
	expect(request).toContain(marker.character);
	expect(request).toContain(marker.constant);
}

describe("世界书条件线索（CARD-01 回归）", () => {
	it("默认原生模式：未触发的条件线索不泄露摘要与隐藏内容，命中后只注入一份完整内容", async () => {
		expect(
			syntheticCard("A").data.character_book.entries[0].content,
		).not.toContain("青瓷缺口");
		expect(
			syntheticCard("A").data.character_book.entries[1].content,
		).not.toContain("禁断铜钥");
		expect(NEUTRAL_INPUT).not.toContain("青瓷缺口");
		expect(NEUTRAL_INPUT).not.toContain("禁断铜钥");
		expect(TRIGGER_INPUT).toContain("青瓷缺口");

		const fixture = await openFixture();
		try {
			const storyId = await importCard(fixture.running, "A");
			const first = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				NEUTRAL_INPUT,
			);
			expectUntriggered(first, "A");
			const disabled = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				DISABLED_INPUT,
			);
			expectUntriggered(disabled, "A");
			const triggered = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				TRIGGER_INPUT,
			);
			expectTriggeredOnce(triggered, "A");
		} finally {
			await fixture.close();
		}
	});

	it("默认原生模式：线索与档案按故事隔离，空白与禁用输入不互相触发", async () => {
		const fixture = await openFixture();
		try {
			const storyA = await importCard(fixture.running, "A");
			const storyB = await importCard(fixture.running, "B");
			const neutralA = await sendTurn(
				fixture.running,
				fixture.client,
				storyA,
				NEUTRAL_INPUT,
			);
			expectUntriggered(neutralA, "A");
			expect(neutralA).not.toContain(markers("B").summary);
			expect(neutralA).not.toContain(markers("B").secret);
			expect(neutralA).not.toContain(markers("B").character);
			expect(neutralA).not.toContain(markers("B").constant);

			const neutralB = await sendTurn(
				fixture.running,
				fixture.client,
				storyB,
				NEUTRAL_INPUT,
			);
			expectUntriggered(neutralB, "B");
			expect(neutralB).not.toContain(markers("A").summary);
			expect(neutralB).not.toContain(markers("A").secret);
			expect(neutralB).not.toContain(markers("A").character);
			expect(neutralB).not.toContain(markers("A").constant);

			const triggeredA = await sendTurn(
				fixture.running,
				fixture.client,
				storyA,
				TRIGGER_INPUT,
			);
			expectTriggeredOnce(triggeredA, "A");
			expect(triggeredA).not.toContain(markers("B").summary);
			expect(triggeredA).not.toContain(markers("B").secret);
			expect(triggeredA).not.toContain(markers("B").character);
			expect(triggeredA).not.toContain(markers("B").constant);

			const triggeredB = await sendTurn(
				fixture.running,
				fixture.client,
				storyB,
				TRIGGER_INPUT,
			);
			expectTriggeredOnce(triggeredB, "B");
			expect(triggeredB).not.toContain(markers("A").summary);
			expect(triggeredB).not.toContain(markers("A").secret);
			expect(triggeredB).not.toContain(markers("A").character);
			expect(triggeredB).not.toContain(markers("A").constant);
		} finally {
			await fixture.close();
		}
	});

	it("默认原生模式：关服重开后未触发仍不泄露摘要，命中后仍只注入一份完整内容", async () => {
		const fixture = await openFixture();
		try {
			const storyId = await importCard(fixture.running, "A");
			const first = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				NEUTRAL_INPUT,
			);
			expectUntriggered(first, "A");
			await fixture.reopen();

			const second = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				NEUTRAL_INPUT,
			);
			expectUntriggered(second, "A");
			const triggered = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				TRIGGER_INPUT,
			);
			expectTriggeredOnce(triggered, "A");
			await fixture.reopen();

			const pathResponse = await fetch(
				`${fixture.running.origin}/api/stories/${storyId}/path`,
			);
			expect(pathResponse.status).toBe(200);
			const pathText = await pathResponse.text();
			expect(pathText).toContain(NEUTRAL_INPUT);
			expect(pathText).toContain(TRIGGER_INPUT);
			const triggeredAgain = await sendTurn(
				fixture.running,
				fixture.client,
				storyId,
				TRIGGER_INPUT,
			);
			expectTriggeredOnce(triggeredAgain, "A");
		} finally {
			await fixture.close();
		}
	});
});

interface Fixture {
	readonly dir: string;
	readonly webRoot: string;
	readonly dbPath: string;
	client: RecordingClient;
	running: RunningServer;
	reopen: () => Promise<void>;
	close: () => Promise<void>;
}

async function startFixtureServer(
	dbPath: string,
	webRoot: string,
	client: RecordingClient,
): Promise<RunningServer> {
	return startServer({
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
}

async function openFixture(): Promise<Fixture> {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-worldbook-native-"));
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>探针</title>",
	);
	const dbPath = join(dir, "story.db");
	const initialClient = new RecordingClient();
	let running = await startFixtureServer(dbPath, webRoot, initialClient);
	let closed = false;
	const fixture: Fixture = {
		dir,
		webRoot,
		dbPath,
		client: initialClient,
		get running() {
			return running;
		},
		reopen: async () => {
			await running.close();
			fixture.client = new RecordingClient();
			running = await startFixtureServer(dbPath, webRoot, fixture.client);
		},
		close: async () => {
			if (closed) return;
			closed = true;
			await running.close();
			rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
		},
	};
	onTestFinished(() => fixture.close());
	return fixture;
}

async function importCard(
	running: RunningServer,
	suffix: Suffix,
): Promise<string> {
	const response = await fetch(`${running.origin}/api/stories/from-card`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			title: `最小卡${suffix}`,
			card: { format: "json", data: JSON.stringify(syntheticCard(suffix)) },
		}),
	});
	const json = (await response.json()) as { story?: { id?: string } };
	expect(response.status).toBe(201);
	const storyId = json.story?.id;
	expect(typeof storyId).toBe("string");
	if (typeof storyId !== "string") throw new Error("导入未返回故事 ID");
	return storyId;
}

async function sendTurn(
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
	if (request === undefined) throw new Error("回合未产生模型请求");
	return request.messages.map((message) => message.content).join("\n");
}
