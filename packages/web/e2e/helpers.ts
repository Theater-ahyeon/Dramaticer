import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type ConsoleMessage,
	type Locator,
	type Page,
	type Request,
	type Response,
	expect,
	request,
} from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";

export const PASSWORD = "e2e-password";
export const DB_PATH = join(
	import.meta.dirname,
	"..",
	"..",
	"..",
	".devloop",
	"scratch",
	"e2e",
	"work",
	"e2e.db",
);

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "林雪",
		description: "旧宅的守夜人，习惯在门厅点一盏灯。",
		first_mes: "门外的雨下了一整夜。",
		character_book: {
			name: "旧宅",
			entries: [
				{
					id: 1,
					keys: ["门厅"],
					comment: "门厅",
					content: "门厅的灯总是亮着，直到有人敲门。",
					enabled: true,
				},
			],
		},
	},
};

function describeProbeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * 登录页拿不到「访问密码」输入框时收集可判定现场：URL、请求时间线、
 * `document.readyState` 与 `#root` 子节点数，以及独立短超时探针读取的主文档、
 * 主 JS 与 `/api/auth/methods` 的状态码与响应长度。诊断不输出响应体正文或页面
 * 可见文本，不覆盖原错误，也不改登录页。
 */
async function describeLoginFormFailure(
	page: Page,
	timeline: readonly string[],
	startedAt: number,
): Promise<string> {
	const url = page.url();
	let origin = `http://127.0.0.1:${process.env.E2E_APP_PORT ?? 4517}`;
	let probePath = "/login";
	try {
		const parsed = new URL(url);
		if (parsed.protocol === "http:" || parsed.protocol === "https:") {
			origin = parsed.origin;
			probePath = `${parsed.pathname}${parsed.search}`;
		}
	} catch {
		// URL 不可解析时保留默认探针地址
	}
	let pageState = "未取到";
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const state = await Promise.race([
			page.evaluate(() => ({
				readyState: document.readyState,
				rootChildren: document.getElementById("root")?.childElementCount ?? -1,
			})),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("读取超时(2s)")), 2_000);
			}),
		]);
		pageState = `readyState=${state.readyState}；rootChildren=${state.rootChildren}`;
	} catch (error) {
		pageState = `读取失败：${describeProbeError(error)}`;
	} finally {
		clearTimeout(timer);
	}
	const probeResults: string[] = [];
	try {
		const probeCtx = await request.newContext({ baseURL: origin });
		const probe = async (
			label: string,
			path: string,
		): Promise<string | null> => {
			const begin = Date.now();
			try {
				const res = await probeCtx.get(path, { timeout: 4_000 });
				const body = await res.text();
				probeResults.push(
					`${label} ${path} -> ${res.status()} (${body.length}B, ${Date.now() - begin}ms)`,
				);
				return body;
			} catch (error) {
				probeResults.push(
					`${label} ${path} 失败：${describeProbeError(error)} (${Date.now() - begin}ms)`,
				);
				return null;
			}
		};
		try {
			const doc = await probe("主文档", probePath);
			if (doc !== null) {
				const match = /<script[^>]+src="([^"]+)"/i.exec(doc);
				if (match?.[1] !== undefined) {
					await probe("主JS", match[1]);
				} else {
					probeResults.push("主JS：主文档中未找到 script src");
				}
			}
			await probe("auth", "/api/auth/methods");
		} finally {
			await probeCtx.dispose();
		}
	} catch (error) {
		probeResults.push(`探针失败：${describeProbeError(error)}`);
	}
	const elapsed = Date.now() - startedAt;
	const recentTimeline = timeline.slice(-60).join(" | ");
	return `login 无法定位「访问密码」：url=${url}；页面=${pageState}；独立探针=${probeResults.join("；")}；相对耗时=${elapsed}ms；请求时间线=${recentTimeline}`;
}

export async function login(
	page: Page,
	password: string = PASSWORD,
): Promise<void> {
	// 服务端没有设置访问密码时接口不校验会话，登录页的表单也提交不了空密码。
	if (password === "") {
		await page.goto("/");
		await page.waitForURL("**/");
		return;
	}
	const startedAt = Date.now();
	const timeline: string[] = [];
	const pushTimeline = (line: string): void => {
		if (timeline.length < 160) {
			timeline.push(`+${Date.now() - startedAt}ms ${line}`);
		}
	};
	const pathOf = (url: string): string => {
		try {
			const parsed = new URL(url);
			return `${parsed.pathname}${parsed.search}`.slice(0, 180);
		} catch {
			return url.slice(0, 180);
		}
	};
	const isLoginRelevant = (url: string, resourceType?: string): boolean => {
		if (url.includes("/api/auth/") || url.includes("/api/login")) return true;
		if (resourceType === "document") return true;
		return resourceType === "script" || resourceType === "stylesheet";
	};
	const onRequest = (req: Request): void => {
		if (isLoginRelevant(req.url(), req.resourceType())) {
			pushTimeline(
				`request ${req.method()} ${pathOf(req.url())} [${req.resourceType()}]`,
			);
		}
	};
	const onResponse = (res: Response): void => {
		if (isLoginRelevant(res.url(), res.request().resourceType())) {
			pushTimeline(`response ${res.status()} ${pathOf(res.url())}`);
		}
	};
	const onRequestFailed = (req: Request): void => {
		if (isLoginRelevant(req.url(), req.resourceType())) {
			pushTimeline(
				`requestfailed ${req.method()} ${pathOf(req.url())} ${req.failure()?.errorText ?? "unknown"}`,
			);
		}
	};
	const onConsole = (msg: ConsoleMessage): void => {
		if (msg.type() === "error") {
			pushTimeline(`console.error ${msg.text().slice(0, 200)}`);
		}
	};
	const onPageError = (error: Error): void => {
		pushTimeline(`pageerror ${error.message.slice(0, 200)}`);
	};
	page.on("request", onRequest);
	page.on("response", onResponse);
	page.on("requestfailed", onRequestFailed);
	page.on("console", onConsole);
	page.on("pageerror", onPageError);
	try {
		await page.goto("/login");
		try {
			await page.getByLabel("访问密码").fill(password);
		} catch (error) {
			const detail = await describeLoginFormFailure(page, timeline, startedAt);
			console.log("[login-diagnostic]", detail);
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`${message}\n${detail}`, { cause: error });
		}
		await page.getByRole("button", { name: "登录" }).click();
		await page.waitForURL("**/");
	} finally {
		page.off("request", onRequest);
		page.off("response", onResponse);
		page.off("requestfailed", onRequestFailed);
		page.off("console", onConsole);
		page.off("pageerror", onPageError);
	}
}

export async function createImportedStory(
	page: Page,
	title: string,
): Promise<string> {
	const id = `e2e-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(CARD) } },
	});
	expect(imported.ok()).toBeTruthy();
	return id;
}

/** 在故事页发一轮并等它写完。调用前页面要停在 `/stories/:id/play`。 */
export async function sendTurn(
	page: Page,
	storyId: string,
	text: string,
): Promise<void> {
	const before = await pathNodeCount(page, storyId);
	await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill(text);
	await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
	await expect
		.poll(() => pathNodeCount(page, storyId), { timeout: 30_000 })
		.toBeGreaterThan(before + 1);
	await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(0, {
		timeout: 30_000,
	});
}

export function readPreferenceCounts(storyId: string): Map<string, number> {
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		const rows = db
			.prepare(
				"SELECT kind, COUNT(*) AS count FROM preference_events WHERE story_id = ? GROUP BY kind",
			)
			.all(storyId) as { kind: string; count: number }[];
		return new Map(rows.map((row) => [row.kind, Number(row.count)]));
	} finally {
		db.close();
	}
}

/** 重 roll 记录的载荷；按写入顺序，最后一条是最近一次重 roll。 */
export function readSwipeReasons(
	storyId: string,
): readonly (string | undefined)[] {
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		const rows = db
			.prepare(
				"SELECT payload FROM preference_events WHERE story_id = ? AND kind = 'swipe' ORDER BY created_at ASC, rowid ASC",
			)
			.all(storyId) as { payload: string }[];
		return rows.map((row) => {
			const payload: unknown = JSON.parse(row.payload);
			if (typeof payload !== "object" || payload === null) return undefined;
			if (!("reason" in payload)) return undefined;
			return typeof payload.reason === "string" ? payload.reason : undefined;
		});
	} finally {
		db.close();
	}
}

export function insertChangeCard(input: {
	readonly storyId: string;
	readonly sourceNodeId: string;
	readonly id: string;
	readonly text: string;
	readonly diffs: unknown;
	readonly before: unknown;
}): void {
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		db.prepare(
			`INSERT INTO ledger_change_cards
				(id, story_id, source, source_node_id, text, diffs, before, status, rejection_reason, created_at, decided_at)
			VALUES (?, ?, 'settler', ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
		).run(
			input.id,
			input.storyId,
			input.sourceNodeId,
			input.text,
			JSON.stringify(input.diffs),
			JSON.stringify(input.before),
			new Date().toISOString(),
		);
	} finally {
		db.close();
	}
}

export async function latestAssistantNodeId(page: Page, storyId: string) {
	const response = await page.request.get(`/api/stories/${storyId}/path`, {
		params: { limit: 200 },
	});
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		nodes: readonly { id: string; role: string }[];
	};
	const assistant = [...body.nodes]
		.reverse()
		.find((node) => node.role === "assistant");
	expect(assistant).toBeDefined();
	return assistant?.id as string;
}

/** 路径上最后一条玩家楼层；导演决策记录写在这里。 */
export async function latestUserNodeId(
	page: Page,
	storyId: string,
): Promise<string> {
	const response = await page.request.get(`/api/stories/${storyId}/path`, {
		params: { limit: 200 },
	});
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		nodes: readonly { id: string; role: string }[];
	};
	const user = [...body.nodes].reverse().find((node) => node.role === "user");
	expect(user).toBeDefined();
	return user?.id as string;
}

export async function pathNodeCount(
	page: Page,
	storyId: string,
): Promise<number> {
	const response = await page.request.get(`/api/stories/${storyId}/path`, {
		params: { limit: 200 },
	});
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		nodes: readonly { id: string }[];
	};
	return body.nodes.length;
}

export async function totalNodeCount(
	page: Page,
	storyId: string,
): Promise<number> {
	const response = await page.request.get(`/api/stories/${storyId}/tree`);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		nodes: readonly { id: string }[];
	};
	return body.nodes.length;
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
	const viewport = page.viewportSize();
	expect(viewport).not.toBeNull();
	const scrollWidth = await page.evaluate(
		() => document.documentElement.scrollWidth,
	);
	expect(scrollWidth).toBeLessThanOrEqual(viewport?.width ?? 0);
}

/** 保存渠道或重排序配置前的整份快照，用于用例结束后原样写回。 */
export interface ChannelsSnapshot {
	readonly channels: readonly {
		readonly id: string;
		readonly api: string;
		readonly baseUrl: string;
		readonly apiKeyEnv: string | null;
		readonly requestsPerMinute: number;
		readonly maxRetries: number;
		readonly retryBaseDelayMs: number;
		readonly timeoutMs: number;
		readonly idleTimeoutMs?: number;
		readonly cacheRetention: string;
		readonly autoContinueOnTruncation: boolean;
		readonly vertexProject?: string | null;
		readonly vertexLocation?: string | null;
		readonly vertexCredentialsPath?: string | null;
	}[];
	readonly models: readonly {
		readonly alias: string;
		readonly id: string;
		readonly contextWindow: number;
		readonly maxTokens: number;
		readonly reasoning: boolean;
		readonly enabled: boolean;
		readonly channels: readonly string[];
	}[];
	readonly embeddings: readonly {
		readonly id: string;
		readonly api: string;
		readonly baseUrl: string;
		readonly apiKeyEnv: string | null;
		readonly model: string;
		readonly dimensions: number;
		readonly batchSize: number;
		readonly requestsPerMinute: number;
		readonly maxRetries: number;
		readonly retryBaseDelayMs: number;
		readonly timeoutMs: number;
	}[];
	readonly reranker: {
		readonly api: "openai-rerank";
		readonly enabled: boolean;
		readonly baseUrl: string;
		readonly apiKeyEnv: string | null;
		readonly model: string;
		readonly batchSize: number;
		readonly requestsPerMinute: number;
		readonly maxRetries: number;
		readonly retryBaseDelayMs: number;
		readonly timeoutMs: number;
		readonly maxDocumentChars: number;
	} | null;
	readonly configuredRoles: Readonly<Record<string, string>>;
}

/**
 * 读出整份渠道配置。会持久化改配置的用例必须在改动前调用它，
 * 并在结束后用 `restoreChannels` 原样写回，否则同一轮的后续 spec 会被限流。
 */
export async function readChannelsSnapshot(
	page: Page,
): Promise<ChannelsSnapshot> {
	const response = await page.request.get("/api/channels");
	expect(response.ok()).toBeTruthy();
	return (await response.json()) as ChannelsSnapshot;
}

/** 把 `readChannelsSnapshot` 读到的整份配置原样写回；写回失败直接让用例失败。 */
export async function restoreChannels(
	page: Page,
	snapshot: ChannelsSnapshot,
): Promise<void> {
	const response = await page.request.put("/api/channels", {
		data: {
			channels: Object.fromEntries(
				snapshot.channels.map((channel) => [
					channel.id,
					{
						api: channel.api,
						baseUrl: channel.baseUrl,
						apiKeyEnv: channel.apiKeyEnv ?? "",
						requestsPerMinute: channel.requestsPerMinute,
						maxRetries: channel.maxRetries,
						retryBaseDelayMs: channel.retryBaseDelayMs,
						timeoutMs: channel.timeoutMs,
						...(channel.idleTimeoutMs === undefined
							? {}
							: { idleTimeoutMs: channel.idleTimeoutMs }),
						cacheRetention: channel.cacheRetention,
						autoContinueOnTruncation: channel.autoContinueOnTruncation,
						...(channel.vertexProject == null
							? {}
							: { vertexProject: channel.vertexProject }),
						...(channel.vertexLocation == null
							? {}
							: { vertexLocation: channel.vertexLocation }),
						...(channel.vertexCredentialsPath == null
							? {}
							: { vertexCredentialsPath: channel.vertexCredentialsPath }),
					},
				]),
			),
			models: Object.fromEntries(
				snapshot.models.map((model) => [
					model.alias,
					{
						id: model.id,
						contextWindow: model.contextWindow,
						maxTokens: model.maxTokens,
						reasoning: model.reasoning,
						enabled: model.enabled,
						channels: model.channels,
					},
				]),
			),
			embeddings: Object.fromEntries(
				snapshot.embeddings.map((embedding) => [
					embedding.id,
					{
						api: embedding.api,
						baseUrl: embedding.baseUrl,
						apiKeyEnv: embedding.apiKeyEnv ?? "",
						model: embedding.model,
						dimensions: embedding.dimensions,
						batchSize: embedding.batchSize,
						requestsPerMinute: embedding.requestsPerMinute,
						maxRetries: embedding.maxRetries,
						retryBaseDelayMs: embedding.retryBaseDelayMs,
						timeoutMs: embedding.timeoutMs,
					},
				]),
			),
			...(snapshot.reranker === null
				? {}
				: {
						reranker: {
							api: snapshot.reranker.api,
							enabled: snapshot.reranker.enabled,
							baseUrl: snapshot.reranker.baseUrl,
							apiKeyEnv: snapshot.reranker.apiKeyEnv ?? "",
							model: snapshot.reranker.model,
							batchSize: snapshot.reranker.batchSize,
							requestsPerMinute: snapshot.reranker.requestsPerMinute,
							maxRetries: snapshot.reranker.maxRetries,
							retryBaseDelayMs: snapshot.reranker.retryBaseDelayMs,
							timeoutMs: snapshot.reranker.timeoutMs,
							maxDocumentChars: snapshot.reranker.maxDocumentChars,
						},
					}),
			roles: snapshot.configuredRoles,
		},
	});
	if (!response.ok()) {
		throw new Error(
			`恢复渠道配置失败：${response.status()} ${await response.text()}`,
		);
	}
}

export async function openTopbarMore(page: Page): Promise<Locator> {
	const trigger = page.getByTestId(NEXT_TESTIDS.topbarMoreBtn);
	await expect(trigger).toBeVisible();
	await expect(trigger).toHaveText("更多 ▾");
	if ((await trigger.getAttribute("aria-expanded")) !== "true") {
		await trigger.click();
	}
	const popover = page.getByTestId(NEXT_TESTIDS.topbarMorePopover);
	await expect(popover).toBeVisible();
	return popover;
}

export async function clickTopbarMoreAction(
	page: Page,
	testId: string,
): Promise<void> {
	const popover = await openTopbarMore(page);
	const action = popover.getByTestId(testId);
	await expect(action).toBeVisible();
	await action.click();
	await expect(popover).toHaveCount(0);
}

export async function openNewStoryPreview(page: Page): Promise<Locator> {
	const details = page.getByTestId(NEXT_TESTIDS.onboardingPreviewCard);
	await expect(details).toBeVisible();
	await expect(details).toHaveAttribute("aria-label", "开局预览");
	await expect(details).not.toHaveAttribute("open", "");
	const summary = details.locator(":scope > summary");
	await expect(summary).toHaveText("新建故事");
	await summary.click();
	await expect(details).toHaveAttribute("open", "");
	return details;
}

export async function openLastFloorMore(page: Page): Promise<Locator> {
	const lastActions = page.getByTestId(NEXT_TESTIDS.floorLastActionLine).last();
	await expect(lastActions).toBeVisible();
	const details = lastActions.locator("details");
	await expect(details).toHaveCount(1);
	const summary = details.locator(":scope > summary");
	await expect(summary).toHaveText("更多操作");
	if ((await details.getAttribute("open")) === null) {
		await summary.click();
	}
	await expect(details).toHaveAttribute("open", "");
	return details;
}

export async function openStoryCardManagement(
	page: Page,
	storyId: string,
): Promise<Locator> {
	const card = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryCardPrefix}${storyId}`,
	);
	await expect(card).toBeVisible();
	const details = card.locator("details", {
		has: page.getByTestId(
			`${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}${storyId}`,
		),
	});
	await expect(details).toHaveCount(1);
	const summary = details.locator(":scope > summary");
	await expect(summary).toHaveText("管理");
	if ((await details.getAttribute("open")) === null) {
		await summary.click();
	}
	await expect(details).toHaveAttribute("open", "");
	return details;
}
