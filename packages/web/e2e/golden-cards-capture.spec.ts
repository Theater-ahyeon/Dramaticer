import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { login, pathNodeCount } from "./helpers";

interface CapturedMessage {
	readonly role: string;
	readonly content: unknown;
}

interface CapturedLlmRequest {
	readonly seq: number;
	readonly channel: "writer" | "background";
	readonly path: string;
	readonly capturedAt: string;
	readonly model: string | null;
	readonly temperature: number | null;
	readonly maxTokens: number | null;
	readonly messages: readonly CapturedMessage[];
}

interface CaptureResponse {
	readonly total: number;
	readonly latestSeq: number;
	readonly requests: readonly CapturedLlmRequest[];
}

/**
 * 离线合成黄金重卡夹具：
 * - 多开场白（first_mes + alternate_greetings）验证第 0 楼切换真实影响发往 LLM 的开场历史；
 * - 内嵌世界书词条验证动态触发注入；
 * - 配合 text_transforms 绑定、人设修改与二维台账玩家锁，做字节级 HTTP 抓包验证。
 */
const GOLDEN_CAPTURE_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "雾港旧宅的守夜人，总在门厅留一盏油灯。",
		first_mes: "【开场一】雾港码头的石灯笼熄了，潮水淹过石阶。",
		alternate_greetings: [
			"【开场二】钟楼十二响，林雪把一枚编号 K-77 的铜钥匙按在柜台上。",
		],
		character_book: {
			name: "雾港秘录",
			entries: [
				{
					id: 1,
					keys: ["灯塔"],
					comment: "灯塔秘钥",
					content: "灯塔底层铁箱锁着十年前的旧航道海图。",
					enabled: true,
				},
			],
		},
	},
};

function flattenMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			typeof part === "object" && part !== null && "text" in part
				? String((part as { text: unknown }).text)
				: "",
		)
		.join("");
}

function flattenRequestMessages(req: CapturedLlmRequest): string {
	return req.messages
		.map((msg) => `[${msg.role}] ${flattenMessageText(msg.content)}`)
		.join("\n");
}

async function discoverFakeOrigin(page: Page): Promise<string> {
	const res = await page.request.get("/api/channels");
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as {
		readonly channels: readonly {
			readonly id: string;
			readonly baseUrl: string;
		}[];
	};
	const writer = body.channels.find((ch) => ch.id === "writer");
	expect(writer).toBeDefined();
	return new URL((writer as { readonly baseUrl: string }).baseUrl).origin;
}

async function clearCapturedRequests(
	page: Page,
	fakeOrigin: string,
): Promise<number> {
	const res = await page.request.delete(`${fakeOrigin}/__capture/requests`);
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as {
		readonly cleared: boolean;
		readonly latestSeq: number;
	};
	expect(body.cleared).toBe(true);
	return body.latestSeq;
}

async function fetchCapturedWriterRequests(
	page: Page,
	fakeOrigin: string,
	sinceSeq = 0,
): Promise<readonly CapturedLlmRequest[]> {
	const res = await page.request.get(
		`${fakeOrigin}/__capture/requests?channel=writer&sinceSeq=${sinceSeq}`,
	);
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as CaptureResponse;
	return body.requests;
}

async function createGoldenStory(page: Page, title: string): Promise<string> {
	const id = `e2e-capture-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: {
			card: { format: "json", data: JSON.stringify(GOLDEN_CAPTURE_CARD) },
		},
	});
	expect(imported.ok()).toBeTruthy();
	return id;
}

async function sendTurnViaComposer(
	page: Page,
	storyId: string,
	text: string,
): Promise<void> {
	const before = await pathNodeCount(page, storyId);
	const composer = page
		.locator('[data-testid="next-composer-input"], .say textarea, textarea')
		.first();
	await expect(composer).toBeVisible({ timeout: 15_000 });
	await composer.fill(text);
	const sendBtn = page
		.locator('[data-testid="next-composer-send-btn"]')
		.or(page.getByRole("button", { name: "发送" }))
		.first();
	await sendBtn.click();
	await expect
		.poll(() => pathNodeCount(page, storyId), { timeout: 30_000 })
		.toBeGreaterThan(before + 1);
}

test.describe("黄金重卡 Fake-LLM HTTP 抓包 E2E（/__capture/requests 字节级反安慰剂验证）", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("绑定 text_transforms、切换备用开场白与人设后，发往 LLM 的真实 messages HTTP 请求体按预期字节级变化且原文不可变（I4/I8）", async ({
		page,
	}) => {
		const fakeOrigin = await discoverFakeOrigin(page);
		const storyId = await createGoldenStory(page, "抓包验证-变换与人设开场");
		let createdTransformId: string | null = null;

		try {
			// 1. 切换第 0 楼为备用开场白 #1
			const switched = await page.request.post(
				`/api/stories/${storyId}/greetings/1`,
			);
			expect(switched.ok()).toBe(true);

			// 2. 更新故事人设
			const personaText =
				"代号「灰隼」的雾港夜班电报员，左袖藏有编号 P-88 的旧铜哨。";
			const settingsRes = await page.request.put(
				`/api/stories/${storyId}/settings`,
				{ data: { persona: personaText } },
			);
			expect(settingsRes.ok()).toBe(true);

			// 3. 创建并绑定故事级 text_transforms（仅作用于 prompt 视图，严守 I4/I8）
			const transformRes = await page.request.post(
				"/api/assets/text-transforms",
				{
					data: {
						name: "抓包密文重写规则",
						findRegex: "/OLD_CIPHER_TOKEN/g",
						replaceString: "NEW_REWRITTEN_CIPHER_909",
						trimStrings: [],
						placement: ["user_input", "prompt"],
						disabled: false,
						displayOnly: false,
						promptOnly: true,
						ext: { storyIds: [storyId] },
					},
				},
			);
			expect(transformRes.ok()).toBe(true);
			const createdTransform = (await transformRes.json()) as {
				readonly id: string;
			};
			createdTransformId = createdTransform.id;

			// 4. 清空抓包缓冲，在真实界面发送回合
			const sinceSeq = await clearCapturedRequests(page, fakeOrigin);
			await page.goto(`/stories/${storyId}/play`);
			await expect(page.getByText("【开场二】")).toBeVisible({
				timeout: 15_000,
			});

			await sendTurnViaComposer(
				page,
				storyId,
				"请核查 OLD_CIPHER_TOKEN 与灯塔底层的密室。",
			);

			// 5. 抓包校验真实发往 Fake-LLM /writer/v1/chat/completions 的 HTTP 请求体
			const captured = await fetchCapturedWriterRequests(
				page,
				fakeOrigin,
				sinceSeq,
			);
			expect(captured.length).toBeGreaterThanOrEqual(1);
			const writerReq = captured[captured.length - 1] as CapturedLlmRequest;
			const wireDump = flattenRequestMessages(writerReq);

			// 5a. 备用开场白 #1 真实进入 messages，且旧开场白 #0 未泄漏
			expect(wireDump).toContain("【开场二】");
			expect(wireDump).toContain("K-77");
			expect(wireDump).not.toContain("【开场一】");

			// 5b. 人设真实进入 messages
			expect(wireDump).toContain("代号「灰隼」的雾港夜班电报员");
			expect(wireDump).toContain("P-88");

			// 5c. text_transforms 真实改写了发给 LLM 的用户消息字节，且未保留原 token
			const userMessages = writerReq.messages
				.filter((m) => m.role === "user")
				.map((m) => flattenMessageText(m.content))
				.join("\n");
			expect(userMessages).toContain("NEW_REWRITTEN_CIPHER_909");
			expect(userMessages).not.toContain("OLD_CIPHER_TOKEN");

			// 5d. 世界书关键词「灯塔」动态触发注入
			expect(wireDump).toContain("灯塔底层铁箱锁着十年前的旧航道海图");

			// 5e. 校验 I4/I8：落盘楼层 raw 原文未被 text_transforms 篡改
			const pathRes = await page.request.get(`/api/stories/${storyId}/path`, {
				params: { limit: 50 },
			});
			expect(pathRes.ok()).toBe(true);
			const pathBody = (await pathRes.json()) as {
				readonly nodes: readonly {
					readonly role: string;
					readonly raw: string;
				}[];
			};
			const savedUserNode = pathBody.nodes.find(
				(n) => n.role === "user" && n.raw.includes("灯塔底层"),
			);
			expect(savedUserNode?.raw).toContain("OLD_CIPHER_TOKEN");
			expect(savedUserNode?.raw).not.toContain("NEW_REWRITTEN_CIPHER_909");
		} finally {
			if (createdTransformId !== null) {
				await page.request.delete(
					`/api/assets/text-transforms/${encodeURIComponent(createdTransformId)}`,
				);
			}
		}
	});

	test("二维台账写入与玩家锁（I12）：锁后发往 LLM 的 HTTP messages 真实注入锁定态，且模型 <state_update> 无法覆盖", async ({
		page,
	}) => {
		const fakeOrigin = await discoverFakeOrigin(page);
		const storyId = await createGoldenStory(page, "抓包验证-台账锁与防覆盖");

		const seq0 = await clearCapturedRequests(page, fakeOrigin);
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByText("【开场一】")).toBeVisible({
			timeout: 15_000,
		});

		// Turn 1（上锁前）：抓包确认锁定值尚未出现在 prompt 中
		await sendTurnViaComposer(page, storyId, "我先在门厅外停下脚步。");
		const beforeRequests = await fetchCapturedWriterRequests(
			page,
			fakeOrigin,
			seq0,
		);
		expect(beforeRequests.length).toBeGreaterThanOrEqual(1);
		const beforeDump = flattenRequestMessages(
			beforeRequests[beforeRequests.length - 1] as CapturedLlmRequest,
		);
		expect(beforeDump).not.toContain("LOCKED_HARBOR_LEDGER_VAL_404");

		// 写入并锁定二维台账项 character.林雪.status
		const lockWriteRes = await page.request.post(
			`/api/stories/${storyId}/memory/state`,
			{
				data: {
					path: ["character", "林雪", "status"],
					value: "LOCKED_HARBOR_LEDGER_VAL_404",
					locked: true,
				},
			},
		);
		expect(lockWriteRes.ok()).toBe(true);

		const memBeforeTurn2 = await page.request.get(
			`/api/stories/${storyId}/memory`,
		);
		expect(memBeforeTurn2.ok()).toBe(true);
		const memBody1 = (await memBeforeTurn2.json()) as {
			readonly state: readonly {
				readonly path: readonly string[];
				readonly value: unknown;
				readonly locked: boolean;
			}[];
		};
		const lockedRow1 = memBody1.state.find(
			(row) => row.path.join(".") === "character.林雪.status",
		);
		expect(lockedRow1?.value).toBe("LOCKED_HARBOR_LEDGER_VAL_404");
		expect(lockedRow1?.locked).toBe(true);

		// Turn 2（上锁后）：Fake-LLM 回复会带 <state_update> 试图将 character.林雪.status 改为「警觉」
		const seq1 = await clearCapturedRequests(page, fakeOrigin);
		await sendTurnViaComposer(
			page,
			storyId,
			"我推开旧宅门厅，听见门后的脚步。",
		);

		const afterRequests = await fetchCapturedWriterRequests(
			page,
			fakeOrigin,
			seq1,
		);
		expect(afterRequests.length).toBeGreaterThanOrEqual(1);
		const afterDump = flattenRequestMessages(
			afterRequests[afterRequests.length - 1] as CapturedLlmRequest,
		);

		// 抓包断言：锁定后的台账状态真实字节级注入了发往 LLM 的 HTTP messages
		expect(afterDump).toContain("LOCKED_HARBOR_LEDGER_VAL_404");

		// I12 断言：回合结束后，模型输出的 <state_update>("警觉") 绝不能覆盖玩家锁定项
		const memAfterTurn2 = await page.request.get(
			`/api/stories/${storyId}/memory`,
		);
		expect(memAfterTurn2.ok()).toBe(true);
		const memBody2 = (await memAfterTurn2.json()) as {
			readonly state: readonly {
				readonly path: readonly string[];
				readonly value: unknown;
				readonly locked: boolean;
			}[];
		};
		const lockedRow2 = memBody2.state.find(
			(row) => row.path.join(".") === "character.林雪.status",
		);
		expect(lockedRow2?.value).toBe("LOCKED_HARBOR_LEDGER_VAL_404");
		expect(lockedRow2?.locked).toBe(true);
	});
});
