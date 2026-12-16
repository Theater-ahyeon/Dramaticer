import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { PASSWORD, login } from "./helpers.js";

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "潮汐列岛",
		description: "被潮水切成许多块的列岛。",
		first_mes: "潮水退了。",
		character_book: {
			name: "潮汐列岛",
			entries: [
				{
					id: 1,
					keys: [],
					comment: "世界观",
					content: "这是一个被潮汐分开的列岛世界。",
					enabled: true,
					constant: true,
				},
				{
					id: 2,
					keys: ["林雪"],
					comment: "人物：林雪",
					content: "守夜人，习惯在门厅点一盏灯。",
					enabled: true,
				},
				{
					id: 3,
					keys: [],
					comment: "草稿",
					content: "还没有归类的段落，先放在这里。",
					enabled: true,
				},
				{
					id: 4,
					keys: [],
					comment: "总结",
					content: "前情提要：潮水退了，林雪点亮了灯。",
					enabled: true,
					constant: true,
				},
			],
		},
	},
};

interface KindCount {
	readonly kind: string;
	readonly count: number;
}

interface AuditEntry {
	readonly source: string;
	readonly title: string;
	readonly kind: string;
	readonly kindSource: string;
	readonly memory: boolean;
	readonly constant: boolean;
}

interface AuditReport {
	readonly storyId: string;
	readonly total: number;
	readonly counts: readonly KindCount[];
	readonly entries: readonly AuditEntry[];
	readonly unknown: readonly {
		readonly source: string;
		readonly title: string;
	}[];
	readonly pluginResidue: readonly {
		readonly source: string;
		readonly title: string;
		readonly memory: boolean;
	}[];
	readonly tokens: {
		readonly before: number;
		readonly after: number;
		readonly beforeEntries: number;
		readonly afterEntries: number;
	};
	readonly importMode: string;
}

async function createAuditedStory(
	page: Page,
	id: string,
	title: string,
): Promise<void> {
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(CARD) } },
	});
	expect(imported.ok()).toBeTruthy();
}

async function getAudit(page: Page, storyId: string): Promise<AuditReport> {
	const response = await page.request.get(
		`/api/stories/${storyId}/import-audit`,
	);
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as AuditReport;
}

function countOf(report: AuditReport, kind: string): number {
	return report.counts.find((item) => item.kind === kind)?.count ?? 0;
}

async function residueMemory(page: Page, id: string): Promise<boolean> {
	const response = await page.request.get(`/api/stories/${id}/lore-copy`);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		entries: { kind: string; memory: boolean }[];
	};
	return body.entries.some(
		(entry) => entry.kind === "plugin-residue" && entry.memory,
	);
}

// 旧「体检」面板拆除后（ui-v2/05），导入体检在设定页的「脚本与权限」签之外
// 没有任何面板承载；`packages/web/src` 里 `getImportAudit` 只有 `api/client.ts`
// 的客户端方法与 `api/settings.ts` 的类型导入，没有任何组件调用。本批按接口层
// 覆盖同一份契约（类型分布、每轮固定带入、逐条改类型、导入方式、插件残留转记忆）。
test.describe("导入体检（接口契约）", () => {
	test.beforeEach(async ({ page }) => {
		await login(page, PASSWORD);
	});

	test("显示类型条数与固定带入，改类型后数字重算", async ({ page }) => {
		const id = `e2e-audit-${randomUUID()}`;
		await createAuditedStory(page, id, `潮汐列岛 ${id}`);

		const report = await getAudit(page, id);
		expect(report.storyId).toBe(id);
		expect(report.total).toBe(4);
		expect(countOf(report, "common")).toBe(1);
		expect(countOf(report, "entity")).toBe(1);
		expect(countOf(report, "unknown")).toBe(1);
		expect(countOf(report, "plugin-residue")).toBe(1);

		// 每轮固定带入：原样模式按全文算，升级模式按类型算，前者严格更大。
		expect(report.tokens.before).toBeGreaterThan(report.tokens.after);
		expect(report.tokens.after).toBeGreaterThan(0);
		expect(report.tokens.beforeEntries).toBeGreaterThan(0);

		// 逐条改类型：草稿 unknown → common，unknown 归零、common 加一。
		const draft = report.entries.find((entry) => entry.title.includes("草稿"));
		expect(draft).toBeDefined();
		const draftSource = draft?.source ?? "";
		const updated = await page.request.patch(
			`/api/stories/${id}/import-audit/entries/${encodeURIComponent(draftSource)}`,
			{ data: { kind: "common" } },
		);
		expect(updated.ok()).toBeTruthy();
		const afterCommon = (await updated.json()) as {
			entry: AuditEntry;
			report: AuditReport;
		};
		expect(afterCommon.entry.kind).toBe("common");
		expect(afterCommon.entry.kindSource).toBe("player");
		expect(countOf(afterCommon.report, "common")).toBe(2);
		expect(countOf(afterCommon.report, "unknown")).toBe(0);

		// 撤销玩家改动，回到规则判定。
		const reverted = await page.request.patch(
			`/api/stories/${id}/import-audit/entries/${encodeURIComponent(draftSource)}`,
			{ data: { kind: "unknown", kindSource: "rule" } },
		);
		expect(reverted.ok()).toBeTruthy();
		const afterRevert = (await reverted.json()) as { report: AuditReport };
		expect(countOf(afterRevert.report, "common")).toBe(1);
		expect(countOf(afterRevert.report, "unknown")).toBe(1);
	});

	test("切换导入方式，插件残留转成初始记忆后可撤销", async ({ page }) => {
		const id = `e2e-audit-mode-${randomUUID()}`;
		await createAuditedStory(page, id, `潮汐列岛 ${id}`);

		const initial = await getAudit(page, id);
		expect(initial.importMode).toBe("upgrade");

		const toRaw = await page.request.put(`/api/stories/${id}/settings`, {
			data: { importMode: "raw" },
		});
		expect(toRaw.ok()).toBeTruthy();
		expect((await getAudit(page, id)).importMode).toBe("raw");

		const residue = initial.pluginResidue.find((entry) =>
			entry.title.includes("总结"),
		);
		expect(residue).toBeDefined();
		const residueSource = residue?.source ?? "";
		expect(residue?.memory).toBe(false);

		const converted = await page.request.put(
			`/api/stories/${id}/import-audit/entries/${encodeURIComponent(residueSource)}/memory`,
			{ data: { memory: true } },
		);
		expect(converted.ok()).toBeTruthy();
		const afterConvert = (await converted.json()) as {
			entry: { memory: boolean };
			report: AuditReport;
		};
		expect(afterConvert.entry.memory).toBe(true);
		expect(await residueMemory(page, id)).toBe(true);

		const undone = await page.request.put(
			`/api/stories/${id}/import-audit/entries/${encodeURIComponent(residueSource)}/memory`,
			{ data: { memory: false } },
		);
		expect(undone.ok()).toBeTruthy();
		expect(await residueMemory(page, id)).toBe(false);

		const toUpgrade = await page.request.put(`/api/stories/${id}/settings`, {
			data: { importMode: "upgrade" },
		});
		expect(toUpgrade.ok()).toBeTruthy();
		expect((await getAudit(page, id)).importMode).toBe("upgrade");
	});
});
