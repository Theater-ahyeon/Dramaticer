import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
	StoryStore,
	createEventStream,
	loadChannelsConfig,
} from "@dramaticer/core";
import { runR6InstrumentCli } from "../dist/evalset/r6-instrument-cli.js";
import { runR6ReplayCli } from "../dist/evalset/r6-replay-cli.js";
import { runTurnModeCompareCli } from "../dist/evalset/turn-mode-compare-cli.js";

const root = process.cwd();
const output = path.join(root, ".tmp-live-gate-a");
const story = "live-gate-a-dry-run";
const dbPath = path.join(output, "source.db");
const channelsPath = path.join(output, "channels.yaml");
const calls = { writer: 0, judge: 0, background: 0 };
let aaJudgements = 0;
const usage = {
	promptTokens: 10,
	completionTokens: 20,
	totalTokens: 30,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function result(text, toolCalls = []) {
	return {
		text,
		reasoning: "",
		toolCalls,
		finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
		stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
		model: "offline-model",
		channel: "offline",
		usage,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	};
}

function contentOf(request) {
	return request.messages.map((message) => message.content).join("\n");
}

function chooseAccepted(content) {
	const first = content.indexOf("回复甲：");
	const second = content.indexOf("回复乙：");
	assert.ok(first >= 0 && second > first);
	const firstText = content.slice(first, second);
	const secondText = content.slice(second);
	if (firstText.includes("玩家接受")) return "A";
	if (secondText.includes("玩家接受")) return "B";
	throw new Error("真人标注样本缺少接受侧标记");
}

const judge = {
	async complete(request) {
		calls.judge += 1;
		const content = contentOf(request);
		if (content.includes("请回忆")) {
			return result(JSON.stringify({ consistent: true, reason: "离线判定" }));
		}
		if (content.includes("玩家更可能保留哪一个")) {
			return result(
				JSON.stringify({ choice: chooseAccepted(content), confidence: 1 }),
			);
		}
		if (content.includes("同一分支点有两次独立生成")) {
			const seed1Wins = Math.floor(aaJudgements / 2) % 2 === 0;
			aaJudgements += 1;
			const firstStart = content.indexOf("续写甲：");
			const secondStart = content.indexOf("续写乙：");
			const firstIsSeed1 = content
				.slice(firstStart, secondStart)
				.includes("seed-one-1");
			const winner = firstIsSeed1 === seed1Wins ? "A" : "B";
			return result(JSON.stringify({ winner, reason: "离线平衡判定" }));
		}
		return result(JSON.stringify({ winner: "A", reason: "离线判定" }));
	},
};

const background = {
	async complete(request) {
		calls.background += 1;
		const content = contentOf(request);
		if (content.includes("你是故事的场记")) {
			return result(
				JSON.stringify({
					beat: "试探",
					states: [],
					present: ["凛"],
					sceneEnds: false,
					sceneCard: {
						present: [{ who: "凛", want: "确认门外是谁" }],
						change: "门外的人现身",
					},
					events: [],
					will: [],
				}),
			);
		}
		return result("[]");
	},
};

const writer = {
	async complete(request) {
		calls.writer += 1;
		return result(contentOf(request).includes("请回忆") ? "他站在门口。" : "[]");
	},
	stream(request) {
		calls.writer += 1;
		const content = contentOf(request);
		const seed = request.seed ?? 1;
		const round = Number(content.match(/第\s*(\d+)\s*轮/)?.[1] ?? 0);
		const hasTools = request.messages.some((message) => message.role === "tool");
		if (content.includes("交稿前自查")) {
			const toolCalls = hasTools
				? [{ id: `c${round}`, name: "commit_draft", arguments: {} }]
				: [
						{
							id: `w${round}`,
							name: "draft_write",
							arguments: { text: `深度正文 第 ${round} 轮。` },
						},
					];
			return createEventStream(async () => result("", toolCalls));
		}
		const text = content.includes("【本轮准备】")
			? `规划正文 第 ${round} 轮。`
			: `快速正文 第 ${round} 轮，seed-one-${seed}。`;
		return createEventStream(async (emit) => {
			emit({ type: "text_delta", delta: text });
			return result(text);
		});
	},
};

function createClient(_config, alias) {
	if (alias === "judge") return judge;
	if (alias === "background") return background;
	return writer;
}

async function createInputs() {
	await rm(output, { recursive: true, force: true, maxRetries: 10 });
	await mkdir(output, { recursive: true });
	const store = StoryStore.open(dbPath);
	try {
		store.createStory({ id: story, title: "Live Gate A 离线干跑" });
		store.updateStorySettings(story, {
			characterPrompt: "你是测试角色。",
			maxTokens: 256,
			temperature: 0,
		});
		let parentId = null;
		for (let floor = 1; floor <= 36; floor += 1) {
			const user = store.appendNode({
				storyId: story,
				parentId,
				role: "user",
				raw: `历史第 ${floor} 轮：玩家发言。`,
			});
			let acceptedId = null;
			for (let swipe = 0; swipe < 2; swipe += 1) {
				const reply = store.appendNode({
					id: `${story}:m${floor}:s${swipe}`,
					storyId: story,
					parentId: user.id,
					role: "assistant",
					raw: `历史回复 ${floor}-${swipe}：剑客在客栈里。`,
				});
				if (swipe === 1) acceptedId = reply.id;
			}
			store.setHead(story, acceptedId);
			parentId = acceptedId;
		}
		const firstUser = store.getPathToHead(story)[0];
		assert.ok(firstUser);
		store.appendStateDiffs([
			{
				storyId: story,
				nodeId: firstUser.id,
				path: ["character", "凛", "status"],
				op: "set",
				value: "站在门口",
				source: "import",
			},
		]);
	} finally {
		store.close();
	}
	await writeFile(
		channelsPath,
		[
			"channels:",
			"  offline:",
			"    baseUrl: http://127.0.0.1:9/v1",
			"    apiKey: ${LIVE_GATE_OFFLINE_KEY}",
			"models:",
			"  writer:",
			"    id: offline-writer",
			"    channels: [offline]",
			"    tools:",
			"      transport: text",
			"  judge:",
			"    id: offline-judge",
			"    channels: [offline]",
			"  background:",
			"    id: offline-background",
			"    channels: [offline]",
			"roles:",
			"  writer: writer",
			"  judge: judge",
			"  settler: background",
		].join("\n"),
	);
	const pairs = Array.from({ length: 165 }, (_, index) => ({
		id: `pair-${index + 1}`,
		acceptedNotLast: false,
		context: [{ role: "user", text: "玩家发言。" }],
		acceptedText: "玩家接受的回复。",
		rejectedText: "玩家放弃的回复。",
	}));
	const pairsPath = path.join(output, "pairs.jsonl");
	const labelsPath = path.join(output, "judge.jsonl");
	const messagesPath = path.join(output, "messages.json");
	await writeFile(
		pairsPath,
		`${pairs.map((pair) => JSON.stringify(pair)).join("\n")}\n`,
	);
	await writeFile(
		labelsPath,
		`${pairs.map((pair) => JSON.stringify({ pair: pair.id })).join("\n")}\n`,
	);
	await writeFile(
		messagesPath,
		`${JSON.stringify(["第 1 轮：我推开门。", "第 2 轮：我问他为什么。"])}\n`,
	);
	return { pairsPath, labelsPath, messagesPath };
}

const { pairsPath, labelsPath, messagesPath } = await createInputs();
process.env.LIVE_GATE_OFFLINE_KEY = "offline-only";
const loadConfig = () => loadChannelsConfig(channelsPath);
const common = {
	channelsPath,
	envPath: path.join(output, "absent.env"),
	cacheDir: path.join(output, "cache"),
	loadEnv: () => undefined,
	loadConfig,
	createClient,
	log: () => undefined,
};
const aaPath = path.join(output, "aa-samples.jsonl");
await runR6ReplayCli({
	...common,
	dbPath,
	stories: [story],
	floors: null,
	dir: path.join(output, "replay"),
	jsonPath: path.join(output, "replay.json"),
	reportPath: path.join(output, "replay.md"),
	aaSamplesPath: aaPath,
	model: "writer",
	judgeModel: "judge",
	backgroundModel: "background",
	seed: 1,
	budgetTokens: 4_000,
	maxTokens: 256,
});
const instrument = await runR6InstrumentCli({
	...common,
	aaSamplesPath: aaPath,
	pairsPath,
	labelRecordsPath: labelsPath,
	dir: path.join(output, "instrument"),
	jsonPath: path.join(output, "instrument.json"),
	reportPath: path.join(output, "instrument.md"),
	judgeModel: "judge",
	maxTokens: 256,
});
const compare = await runTurnModeCompareCli({
	...common,
	dbPath,
	story,
	messagesPath,
	instrumentPath: path.join(output, "instrument.json"),
	rounds: 2,
	repetitions: 1,
	branchFloors: [14],
	dir: path.join(output, "compare"),
	jsonPath: path.join(output, "turn-mode-compare.json"),
	reportPath: path.join(output, "turn-mode-compare.md"),
	model: "writer",
	judgeModel: "judge",
	seed: 1,
	budgetTokens: 4_000,
	maxTokens: 256,
});
assert.equal(instrument.gateInput.sameConfig.plannedPairs, 36);
	assert.equal(instrument.gateInput.humanLabels.plannedPairs, 165);
assert.equal(compare.validity.status, "pass");
assert.equal(compare.runs.length, 3);
assert.ok(compare.runs.every((run) => run.status === "done"));
assert.ok(compare.candidates.every((candidate) => candidate.probes.done === 1));
assert.ok(compare.candidates.every((candidate) => candidate.contradictionRate === 0));
for (const file of [
	aaPath,
	path.join(output, "instrument.json"),
	path.join(output, "turn-mode-compare.json"),
]) {
	assert.ok((await readFile(file, "utf8")).length > 0);
}
await writeFile(
	path.join(output, "summary.json"),
	`${JSON.stringify(
		{
			offline: true,
			providerRequests: 0,
			calls,
			aaPairs: instrument.gateInput.sameConfig.plannedPairs,
			humanPairs: instrument.gateInput.humanLabels.plannedPairs,
			gate: compare.validity.status,
			runs: compare.runs.length,
			rounds: compare.runs.reduce((total, run) => total + run.records.length, 0),
			probes: compare.candidates.map((candidate) => candidate.probes),
		},
		null,
		2,
	)}\n`,
);
console.log(JSON.stringify({ output, calls, gate: compare.validity.status }));
