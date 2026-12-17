import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { login, pathNodeCount } from "./helpers";

interface CapturedRequest {
	readonly channel: string;
	readonly seq: number;
	readonly messages: readonly {
		readonly role: string;
		readonly content: unknown;
	}[];
}

interface CardFixture {
	readonly file: string;
	readonly probeId: string;
	readonly evidence: string;
	readonly label: string;
}

const FIXTURES: readonly CardFixture[] = [
	{
		file: "worldbook.json",
		probeId: "worldbook-probe",
		evidence: "WORLDBOOK_LIGHTHOUSE",
		label: "长世界书",
	},
	{
		file: "ensemble.json",
		probeId: "ensemble-probe",
		evidence: "ENSEMBLE_LEADER",
		label: "多角色群像",
	},
	{
		file: "regex.json",
		probeId: "regex-probe",
		evidence: "REGEX_CODE=7:13",
		label: "正则脚本",
	},
	{
		file: "ejs.json",
		probeId: "ejs-probe",
		evidence: "EJS_RESULT=42",
		label: "EJS 助手脚本",
	},
	{
		file: "mvu.json",
		probeId: "mvu-probe",
		evidence: "MVU_LIGHTHOUSE_GUIDE",
		label: "MVU 变量",
	},
	{
		file: "card-ui.json",
		probeId: "cardui-probe",
		evidence: "CARD_UI_WORLDBOOK",
		label: "Card-UI 前端",
	},
];

function readCard(file: string): Record<string, unknown> {
	return JSON.parse(
		readFileSync(
			join(import.meta.dirname, "fixtures", "heavy-cards", file),
			"utf8",
		),
	) as Record<string, unknown>;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			typeof part === "object" && part !== null && "text" in part
				? String(part.text)
				: "",
		)
		.join("");
}

async function fakeOrigin(page: Page): Promise<string> {
	const response = await page.request.get("/api/channels");
	expect(response.ok()).toBe(true);
	const body = (await response.json()) as {
		channels: readonly { id: string; baseUrl: string }[];
	};
	const writer = body.channels.find((channel) => channel.id === "writer");
	if (writer === undefined) throw new Error("假渠道缺少 writer");
	return new URL(writer.baseUrl).origin;
}

async function capturedText(page: Page, origin: string): Promise<string> {
	const response = await page.request.get(
		`${origin}/__capture/requests?channel=writer`,
	);
	expect(response.ok()).toBe(true);
	const body = (await response.json()) as {
		requests: readonly CapturedRequest[];
	};
	return body.requests
		.map((request) =>
			request.messages.map((message) => textOf(message.content)).join("\n"),
		)
		.join("\n");
}

async function importStory(page: Page, file: string): Promise<string> {
	const id = `heavy-matrix-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title: file },
	});
	expect(created.ok()).toBe(true);
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(readCard(file)) } },
	});
	expect(imported.ok()).toBe(true);
	const plugins = await page.request.put(`/api/stories/${id}/plugins`, {
		data: {
			switches: {
				"native.world-codex": false,
				"compat.st-worldbook": true,
				"compat.st-preset": true,
				"compat.st-mvu": true,
				"compat.st-card-sandbox": true,
			},
		},
	});
	expect(plugins.ok()).toBe(true);
	for (const name of ["mutateFloors", "writeState"]) {
		const capability = await page.request.post(
			`/api/stories/${id}/sandbox/capabilities`,
			{ data: { capability: name, granted: true } },
		);
		expect(capability.ok()).toBe(true);
	}
	return id;
}

async function latestMvu(page: Page, storyId: string): Promise<unknown> {
	const path = await page.request.get(`/api/stories/${storyId}/path`);
	expect(path.ok()).toBe(true);
	const body = (await path.json()) as {
		nodes: readonly { id: string; role: string }[];
	};
	const node = [...body.nodes]
		.reverse()
		.find((item) => item.role === "assistant");
	if (node === undefined) throw new Error("首轮后没有助手楼层");
	const query = new URLSearchParams({
		nodeId: node.id,
		path: JSON.stringify(["mvu"]),
	});
	const state = await page.request.get(
		`/api/stories/${storyId}/sandbox/state?${query}`,
	);
	expect(state.ok()).toBe(true);
	const stateBody = (await state.json()) as { value: unknown };
	return stateBody.value;
}

for (const fixture of FIXTURES) {
	test(`${fixture.label}：导入、正则双向、脚本行为与首轮`, async ({ page }) => {
		const pageErrors: string[] = [];
		const consoleErrors: string[] = [];
		page.on("pageerror", (error) => pageErrors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error") consoleErrors.push(message.text());
		});
		await login(page);
		const origin = await fakeOrigin(page);
		const cleared = await page.request.delete(`${origin}/__capture/requests`);
		expect(cleared.ok()).toBe(true);

		const storyId = await importStory(page, fixture.file);
		await page.goto(`/stories/${storyId}/play`);
		const iframe = page.locator('iframe[title^="楼层渲染"]').first();
		await expect(iframe).toBeVisible({ timeout: 20_000 });
		await expect(
			iframe.contentFrame().locator(`#${fixture.probeId}`),
		).toContainText("原始秘密");
		await expect(
			iframe.contentFrame().locator(`#${fixture.probeId}`),
		).not.toContainText("<raw-token>");

		if (fixture.file === "card-ui.json") {
			const frame = iframe.contentFrame();
			await expect(frame.locator("#offline-vendor")).toHaveText("true|true");
			await frame.locator("#heavy-action").click();
			await expect(frame.locator("#heavy-energy")).toHaveText("气力：4");
			await expect(page.getByText("Card-UI 已响应")).toBeVisible();
			await expect(
				page.getByTestId("sandbox-script-buttons-bar"),
			).toContainText("控制台诊断");
			await expect(page.getByTestId("sandbox-floating-widget")).toContainText(
				"控制台",
			);
		}

		const before = await pathNodeCount(page, storyId);
		const composer = page.getByTestId(NEXT_TESTIDS.composerTextarea);
		await expect(composer).toHaveAccessibleName(
			"写下你的行动、对白或场外说明…",
		);
		await expect(composer).toHaveAttribute("placeholder", /行动或对白…/);
		const action =
			fixture.file === "mvu.json"
				? "我查看灯塔与档案，推进变量，<raw-token>玩家秘密</raw-token>。"
				: "我查看灯塔与档案，<raw-token>玩家秘密</raw-token>。";
		await composer.fill(action);
		await page.getByRole("button", { name: "发送" }).click();
		await expect
			.poll(() => pathNodeCount(page, storyId), { timeout: 40_000 })
			.toBeGreaterThan(before + 1);
		await expect(page.getByRole("button", { name: "停下" })).toHaveCount(0, {
			timeout: 40_000,
		});

		const prompt = await capturedText(page, origin);
		expect(prompt).toContain(fixture.evidence);
		expect(prompt).toMatch(/：玩家秘密</);
		expect(prompt).not.toContain("<raw-token>");
		expect(prompt).not.toContain("DISABLED_WORLDBOOK_ENTRY");
		expect(prompt).not.toContain("DISABLED_REGEX_MUST_NOT_APPEAR");
		if (fixture.file === "regex.json") {
			expect(prompt).toContain("REGEX_PROMPT_CODEBOOK");
			expect(prompt).toContain("REGEX_PROMPT_WAITING");
			expect(prompt).toContain("REGEX_REDACTED");
			expect(prompt).not.toContain("<redact>");
			expect(prompt).not.toContain("<coded>");
		}

		const mvu = await latestMvu(page, storyId);
		if (fixture.file === "mvu.json") {
			expect(mvu).toMatchObject({
				round: 3,
				灯塔: { 信号: "已建立" },
				观测: { 能见度: "低" },
			});
		}
		if (fixture.file === "ejs.json") {
			expect(mvu).toMatchObject({ ejsTemplateRuns: 4 });
		}

		const overflowPx = await page.evaluate(() =>
			Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
		);
		expect(overflowPx).toBe(0);
		expect(pageErrors).toEqual([]);
		expect(consoleErrors).toEqual([]);
	});
}
