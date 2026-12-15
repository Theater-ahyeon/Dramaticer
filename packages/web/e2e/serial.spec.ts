import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

const STORY_ID = "e2e-serial";

interface SerialBody {
	readonly nodeId: string;
	readonly recap: {
		readonly stale: boolean;
		readonly scenes: readonly { readonly summary: string }[];
	};
	readonly chapters: readonly { readonly ordinal: number }[];
	readonly cast: readonly {
		readonly who: string;
		readonly status: string | null;
		readonly notes: readonly { readonly text: string }[];
	}[];
	readonly timeline: readonly {
		readonly storyTime: string | null;
		readonly place: string | null;
	}[];
}

async function readSerial(
	page: Parameters<typeof login>[0],
): Promise<SerialBody> {
	const response = await page.request.get(`/api/stories/${STORY_ID}/serial`);
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as SerialBody;
}

async function readCharacterStatus(
	page: Parameters<typeof login>[0],
	nodeId: string,
	who: string,
): Promise<string | null> {
	const response = await page.request.get(`/api/nodes/${nodeId}/ledger`);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		state: { character?: Record<string, { status?: string }> };
	};
	return body.state.character?.[who]?.status ?? null;
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

// 旧「连载」面板拆除后（ui-v2/05），四块派生数据只剩接口；成书导出（`GET /serial/export`）
// 同样只剩接口，故事页顶栏与「更多」里都没有导出正文的入口。
// 这里核对接口与成书内容，并把「故事页缺少成书导出入口」记为能力缺口。
test("连载的四块派生数据读同一份响应，成书导出不含私有路径", async ({
	page,
}) => {
	const serial = await readSerial(page);
	expect(serial.recap.stale).toBe(true);
	expect(serial.chapters[0]?.ordinal).toBe(1);
	expect(serial.recap.scenes.length).toBeGreaterThan(0);
	const lin = serial.cast.find((character) => character.who === "林雪");
	expect(lin).toBeDefined();
	expect(lin?.status ?? null).toBe(
		await readCharacterStatus(page, serial.nodeId, "林雪"),
	);
	const timeline = serial.timeline.find((entry) => entry.place === "天台");
	expect(timeline?.storyTime).toBe("第二天清晨");

	// 成书导出走真实接口（`api/memory.ts:92` 的 exportBook 对应同一条路由）。
	const bookResponse = await page.request.get(
		`/api/stories/${STORY_ID}/serial/export`,
	);
	expect(bookResponse.ok()).toBeTruthy();
	const book = (await bookResponse.json()) as {
		readonly fileName: string;
		readonly markdown: string;
	};
	expect(book.fileName).toBe("连载视图.md");
	const markdown = book.markdown;
	expect(markdown).toContain("# 连载视图");
	expect(markdown).toContain("## 第 1 章");
	expect(markdown).toContain("门厅里只剩一盏灯。");
	expect(markdown).toContain("林雪在门厅试探你，阿宁在旁边翻信。");
	for (const secret of ["E:\\", "/api/", ".devloop", "apiKey", "e2e.db"]) {
		expect(markdown).not.toContain(secret);
	}

	// 故事页能正常打开，且页面本身不泄露私有路径。
	await page.goto(`/stories/${STORY_ID}/play`);
	await expect(page.locator("body")).not.toContainText("/api/");
	await expect(page.locator("body")).not.toContainText(".devloop");
	await expectNoHorizontalOverflow(page);
});
