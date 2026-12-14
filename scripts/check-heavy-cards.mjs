import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startFakeChannel } from "../packages/web/e2e/fake-channel.mjs";

const root = join(import.meta.dirname, "..");
const defaultFixtures = join(root, "packages", "web", "e2e", "fixtures", "heavy-cards");
const fixtureDir = process.argv[2] ?? defaultFixtures;
const workDir = join(root, ".devloop", "scratch", "heavy-cards");
const families = [
	["worldbook.json", "WORLDBOOK_LIGHTHOUSE"],
	["ensemble.json", "ENSEMBLE_LEADER"],
	["regex.json", "REGEX_CODE=7:13"],
	["ejs.json", "EJS_RESULT=42"],
	["mvu.json", "MVU_LIGHTHOUSE_GUIDE"],
	["card-ui.json", "CARD_UI_WORLDBOOK"],
];

rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
const fake = await startFakeChannel({ streamDelayMs: 0 });
const channelsPath = join(workDir, "channels.yaml");
writeFileSync(channelsPath, `channels:
  writer:
    baseUrl: ${fake.baseUrl}/writer/v1
    apiKey: \${HEAVY_FAKE_KEY}
    requestsPerMinute: 0
    maxRetries: 0
  background:
    baseUrl: ${fake.baseUrl}/background/v1
    apiKey: \${HEAVY_FAKE_KEY}
    requestsPerMinute: 0
    maxRetries: 0
models:
  writer:
    id: fake-writer
    channels: [writer]
    maxTokens: 4096
    tools:
      transport: text
  background:
    id: fake-background
    channels: [background]
    maxTokens: 32768
roles:
  writer: writer
  settler: background
  planner: background
  judge: background
`, "utf8");

const serverModule = await import(
	pathToFileURL(join(root, "packages", "server", "dist", "index.js")).href
);
const server = await serverModule.startServer({
	dbPath: join(workDir, "gate.db"),
	webRoot: join(root, "packages", "web", "dist"),
	host: "127.0.0.1",
	port: 0,
	password: null,
	channels: { path: channelsPath, env: { HEAVY_FAKE_KEY: "offline" } },
	log: () => {},
});

async function request(path, init = {}) {
	const response = await fetch(`${server.origin}${path}`, {
		...init,
		headers: { "Content-Type": "application/json", ...init.headers },
		signal: AbortSignal.timeout(90_000),
	});
	if (!response.ok) {
		throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${await response.text()}`);
	}
	return response;
}

function loadFixtures() {
	if (process.argv[2] !== undefined) {
		return readdirSync(fixtureDir)
			.filter((file) => file.endsWith(".json"))
			.sort()
			.map((file) => ({ file, card: JSON.parse(readFileSync(join(fixtureDir, file), "utf8")) }));
	}
	return families.flatMap(([file, evidence], familyIndex) =>
		Array.from({ length: 5 }, (_, variant) => {
			const card = structuredClone(JSON.parse(readFileSync(join(defaultFixtures, file), "utf8")));
			const index = familyIndex * 5 + variant + 1;
			card.data.name = `${card.data.name}·门禁${index}`;
			card.data.description = `${card.data.description} 合成门禁变体 ${index}。`;
			const entries = card.data.character_book?.entries;
			if (Array.isArray(entries)) {
				for (let extra = 0; extra < 12 + variant * 4; extra += 1) {
					entries.push({
						id: 1000 + index * 100 + extra,
						keys: [`补充${extra}`],
						comment: `合成扩展 ${extra}`,
						content: `HEAVY_VARIANT_${index}_ENTRY_${extra}：用于增加导入与上下文编译负载的离线事实。`,
						enabled: true,
					});
				}
			}
			return { file: `${file}#${index}`, card, evidence };
		}),
	);
}

function capturedText(sinceSeq) {
	return fetch(`${fake.baseUrl}/__capture/requests?channel=writer&sinceSeq=${sinceSeq}`)
		.then((response) => response.json())
		.then((body) => body.requests.flatMap((item) => item.messages.map((message) =>
			typeof message.content === "string" ? message.content : JSON.stringify(message.content),
		)).join("\n"));
}

async function runCard({ file, card, evidence }, index) {
	const storyId = `heavy-gate-${index + 1}`;
	await request("/api/stories", {
		method: "POST",
		body: JSON.stringify({ id: storyId, title: file }),
	});
	await request(`/api/stories/${storyId}/import`, {
		method: "POST",
		body: JSON.stringify({ card: { format: "json", data: JSON.stringify(card) } }),
	});
	await request(`/api/stories/${storyId}/plugins`, {
		method: "PUT",
		body: JSON.stringify({ switches: {
			"native.world-codex": false,
			"compat.st-worldbook": true,
			"compat.st-preset": true,
			"compat.st-mvu": true,
			"compat.st-card-sandbox": true,
		} }),
	});
	for (const capability of ["mutateFloors", "writeState"]) {
		await request(`/api/stories/${storyId}/sandbox/capabilities`, {
			method: "POST",
			body: JSON.stringify({ capability, granted: true }),
		});
	}
	const before = await (await request(`/api/stories/${storyId}/path`)).json();
	const capture = await fetch(`${fake.baseUrl}/__capture/requests`).then((response) => response.json());
	const turn = await request(`/api/stories/${storyId}/turns`, {
		method: "POST",
		body: JSON.stringify({ text: "我查看灯塔与档案，推进变量，<raw-token>玩家秘密</raw-token>。" }),
	});
	const stream = await turn.text();
	if (!stream.includes("event: turn.completed")) {
		throw new Error(`${file}: 首轮未完成：${stream.slice(-500)}`);
	}
	const after = await (await request(`/api/stories/${storyId}/path`)).json();
	if (after.nodes.length <= before.nodes.length + 1) {
		throw new Error(`${file}: 首轮没有追加助手楼层`);
	}
	const prompt = await capturedText(capture.latestSeq);
	if (evidence !== undefined && !prompt.includes(evidence)) {
		throw new Error(`${file}: 首轮提示词缺少 ${evidence}`);
	}
	if (prompt.includes("<raw-token>")) {
		throw new Error(`${file}: 首轮提示词保留未替换原文`);
	}
	console.log(`通过 ${index + 1}: ${file}`);
}

let failed = 0;
try {
	const cards = loadFixtures();
	for (const [index, card] of cards.entries()) {
		try {
			await runCard(card, index);
		} catch (error) {
			failed += 1;
			console.error(`失败 ${index + 1}: ${card.file}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	console.log(`重卡门禁：${cards.length} 张，失败 ${failed} 张。`);
	if (failed > 0) process.exitCode = 1;
} finally {
	await server.close();
	await fake.close();
}
