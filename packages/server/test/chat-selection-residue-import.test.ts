import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ExportChatResult,
	ImportAuditReportView,
	ImportAuditWarning,
	ImportChatResult,
	NodeLedgerView,
	StArchiveImportResponse,
	StoryPath,
	StoryTree,
} from "@dramaticer/protocol";
import { isJsonObject, parseChatDocument } from "@dramaticer/st-compat";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

type ImportChatResultWithWarnings = ImportChatResult & {
	readonly warnings?: readonly ImportAuditWarning[];
};

const HEADER = {
	user_name: "合成用户",
	character_name: "残留下标角色",
	chat_metadata: {},
};

const BASE_TEXT = "基础用户消息_MARK";
const SWIPE_TEXTS = [
	"残留候选甲_MARK",
	"残留候选乙_MARK",
	"残留候选丙_MARK",
] as const;
const VARIABLES = [
	{ stat_data: { base: "B0", lane: "A" } },
	{ stat_data: { base: "B0", lane: "B" } },
	{ stat_data: { base: "B0", lane: "C" } },
];
const LANES = ["A", "B", "C"] as const;

const BASE_MESSAGE = {
	name: "合成用户",
	is_user: true,
	is_system: false,
	mes: BASE_TEXT,
	send_date: "2026-01-01T00:00:00.000Z",
	variables: [{ stat_data: { base: "B0" } }],
};

interface ResidueOptions {
	readonly target?: number;
	readonly mes?: string;
	readonly swipeId?: unknown;
	readonly swipes?: readonly string[];
	readonly variables?: readonly unknown[];
	readonly swipeInfo?: readonly unknown[];
}

function residueMessage(options: ResidueOptions = {}): Record<string, unknown> {
	const target = options.target ?? 1;
	return {
		name: "残留下标角色",
		is_user: false,
		is_system: false,
		mes: options.mes ?? SWIPE_TEXTS[target],
		swipe_id: "swipeId" in options ? options.swipeId : SWIPE_TEXTS.length,
		swipes: options.swipes ?? [...SWIPE_TEXTS],
		variables: options.variables ?? VARIABLES,
		send_date: "2026-01-01T00:00:01.000Z",
		...(options.swipeInfo === undefined
			? {}
			: { swipe_info: options.swipeInfo }),
	};
}

function buildChatJsonl(messages: readonly Record<string, unknown>[]): string {
	return `${[HEADER, ...messages].map((record) => JSON.stringify(record)).join("\n")}\n`;
}

function tempDir(): string {
	const dir = mkdtempSync(
		join(import.meta.dirname, ".tmp-chat-selection-residue-"),
	);
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

interface Runtime {
	readonly open: () => Promise<RunningServer>;
}

function createRuntime(): Runtime {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const dbPath = join(dir, "story.db");
	const servers: RunningServer[] = [];
	onTestFinished(async () => {
		for (const server of servers) await server.close();
	});
	return {
		open: async () => {
			const running = await startServer({
				dbPath,
				webRoot,
				host: "127.0.0.1",
				port: 0,
				password: null,
				log: () => {},
			});
			servers.push(running);
			return running;
		},
	};
}

async function getJson<T>(
	origin: string,
	path: string,
): Promise<{ status: number; body: T }> {
	const response = await fetch(`${origin}${path}`);
	return {
		status: response.status,
		body: (await response.json()) as T,
	};
}

async function postFromChat(
	origin: string,
	content: string,
	title: string,
): Promise<{
	status: number;
	body: ImportChatResultWithWarnings;
}> {
	const response = await fetch(`${origin}/api/stories/from-chat`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title, content }),
	});
	return {
		status: response.status,
		body: (await response.json()) as ImportChatResultWithWarnings,
	};
}

async function listStories(
	origin: string,
): Promise<readonly { id: string; title: string }[]> {
	const result = await getJson<readonly { id: string; title: string }[]>(
		origin,
		"/api/stories?archived=all",
	);
	expect(result.status).toBe(200);
	return result.body;
}

async function getPath(
	origin: string,
	storyId: string,
	query = "",
): Promise<StoryPath> {
	const result = await getJson<StoryPath>(
		origin,
		`/api/stories/${storyId}/path?limit=20${query}`,
	);
	expect(result.status).toBe(200);
	return result.body;
}

async function getTree(origin: string, storyId: string): Promise<StoryTree> {
	const result = await getJson<StoryTree>(
		origin,
		`/api/stories/${storyId}/tree`,
	);
	expect(result.status).toBe(200);
	return result.body;
}

async function getLedger(
	origin: string,
	nodeId: string,
): Promise<NodeLedgerView> {
	const result = await getJson<NodeLedgerView>(
		origin,
		`/api/nodes/${nodeId}/ledger`,
	);
	expect(result.status).toBe(200);
	return result.body;
}

function mvuStatData(state: unknown): Record<string, unknown> | null {
	if (typeof state !== "object" || state === null || !("mvu" in state)) {
		return null;
	}
	const mvu = state.mvu;
	if (!isJsonObject(mvu) || !("stat_data" in mvu)) return null;
	const stat = mvu.stat_data;
	return isJsonObject(stat) ? stat : null;
}

async function getAudit(
	origin: string,
	storyId: string,
): Promise<ImportAuditReportView> {
	const result = await getJson<ImportAuditReportView>(
		origin,
		`/api/stories/${storyId}/import-audit`,
	);
	expect(result.status).toBe(200);
	return result.body;
}

async function exportChat(
	origin: string,
	storyId: string,
): Promise<ExportChatResult> {
	const result = await getJson<ExportChatResult>(
		origin,
		`/api/stories/${storyId}/export-chat`,
	);
	expect(result.status).toBe(200);
	return result.body;
}

async function postArchive(
	origin: string,
	zipBytes: Uint8Array,
	dryRun: boolean,
): Promise<{ status: number; body: StArchiveImportResponse }> {
	const response = await fetch(
		`${origin}/api/import/sillytavern-archive${dryRun ? "?dryRun=1" : ""}`,
		{
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: Buffer.from(zipBytes),
		},
	);
	return {
		status: response.status,
		body: (await response.json()) as StArchiveImportResponse,
	};
}

function buildArchive(chatContent: string): Uint8Array {
	return zipSync({
		"default-user/chats/残留下标角色/session.jsonl": strToU8(chatContent),
	});
}

const BODY_LEAK_MARKERS = [BASE_TEXT, ...SWIPE_TEXTS];

function expectNoBodyLeak(value: unknown): void {
	const text = JSON.stringify(value);
	for (const marker of BODY_LEAK_MARKERS) {
		expect(text).not.toContain(marker);
	}
}

describe("越界 swipe_id 的唯一候选恢复", () => {
	it("from-chat 恢复首中末项的唯一匹配并保留正文、变量、路径、审计、重开与严格导出", async () => {
		const runtime = createRuntime();
		let server = await runtime.open();
		const importedStories: {
			readonly storyId: string;
			readonly target: number;
			readonly lane: string;
		}[] = [];
		const targets = [0, 1, 2] as const;
		for (const target of targets) {
			const title = `残留恢复_${target}`;
			const content = buildChatJsonl([
				BASE_MESSAGE,
				residueMessage({
					target,
					...(target === 0
						? {
								swipeInfo: SWIPE_TEXTS.map((_, index) => ({
									send_date: `2026-01-01T00:00:0${index + 1}.000Z`,
								})),
							}
						: {}),
				}),
			]);
			const imported = await postFromChat(server.origin, content, title);
			expect(imported.status).toBe(201);
			expect(
				imported.body.warnings?.some(
					(warning) => warning.code === "st-chat-selection-restored",
				),
			).toBe(true);
			expectNoBodyLeak(imported.body.warnings ?? []);

			const storyId = imported.body.story.id;
			const path = await getPath(server.origin, storyId);
			expect(path.nodes).toHaveLength(2);
			const userNode = path.nodes[0];
			const assistantNode = path.nodes[1];
			if (userNode === undefined || assistantNode === undefined) {
				throw new Error("恢复后的路径缺少节点");
			}
			expect(userNode.role).toBe("user");
			expect(userNode.raw).toBe(BASE_TEXT);
			expect(assistantNode.role).toBe("assistant");
			expect(assistantNode.raw).toBe(SWIPE_TEXTS[target]);
			expect(assistantNode.parentId).toBe(userNode.id);
			expect(imported.body.mainPathNodeIds).toEqual([
				userNode.id,
				assistantNode.id,
			]);

			const tree = await getTree(server.origin, storyId);
			const root = tree.nodes.find((node) => node.id === userNode.id);
			expect(root?.childIds).toHaveLength(3);
			const candidateStates: {
				readonly raw: string;
				readonly state: Record<string, unknown> | null;
			}[] = [];
			for (const childId of root?.childIds ?? []) {
				const childPath = await getPath(
					server.origin,
					storyId,
					`&nodeId=${encodeURIComponent(childId)}&limit=2`,
				);
				const child = childPath.nodes.at(-1);
				const ledger = await getLedger(server.origin, childId);
				candidateStates.push({
					raw: child?.raw ?? "",
					state: mvuStatData(ledger.state),
				});
			}
			expect(candidateStates).toHaveLength(3);
			for (const index of targets) {
				expect(candidateStates).toContainEqual({
					raw: SWIPE_TEXTS[index],
					state: VARIABLES[index]?.stat_data,
				});
			}
			expect(
				mvuStatData((await getLedger(server.origin, assistantNode.id)).state),
			).toEqual({ base: "B0", lane: LANES[target] });

			const audit = await getAudit(server.origin, storyId);
			expect(
				audit.warnings?.some(
					(warning) => warning.code === "st-chat-selection-restored",
				),
			).toBe(true);
			expectNoBodyLeak(audit);

			const exported = await exportChat(server.origin, storyId);
			const parsed = await parseChatDocument([exported.content]);
			expect(parsed.messages).toHaveLength(2);
			const exportedLast = parsed.messages[1];
			expect(exportedLast?.swipeId).toBe(target);
			expect(exportedLast?.text).toBe(SWIPE_TEXTS[target]);
			expect(exportedLast?.swipes.map((swipe) => swipe.text)).toEqual([
				...SWIPE_TEXTS,
			]);
			expect(exportedLast?.variables).toEqual(VARIABLES[target]);

			importedStories.push({
				storyId,
				target,
				lane: LANES[target],
			});
		}

		await server.close();
		server = await runtime.open();
		for (const story of importedStories) {
			const path = await getPath(server.origin, story.storyId);
			expect(path.nodes).toHaveLength(2);
			const last = path.nodes[1];
			expect(last?.raw).toBe(SWIPE_TEXTS[story.target]);
			if (last === undefined) throw new Error("重开后路径缺少节点");
			expect(
				mvuStatData((await getLedger(server.origin, last.id)).state),
			).toEqual({ base: "B0", lane: story.lane });
		}
	});

	it("from-chat 在非开局后续助手楼层恢复中间候选并保持父子链", async () => {
		const runtime = createRuntime();
		const server = await runtime.open();
		const content = buildChatJsonl([
			BASE_MESSAGE,
			{
				name: "残留下标角色",
				is_user: false,
				is_system: false,
				mes: "前楼正文_MARK",
				swipe_id: 0,
				swipes: ["前楼正文_MARK"],
				variables: [{ stat_data: { base: "B0", lane: "EARLY" } }],
				send_date: "2026-01-01T00:00:01.000Z",
			},
			{
				name: "合成用户",
				is_user: true,
				is_system: false,
				mes: "第二句用户消息_MARK",
				send_date: "2026-01-01T00:00:02.000Z",
			},
			residueMessage({
				target: 1,
				swipeId: 3,
				variables: [
					{ stat_data: { base: "B0", lane: "A" } },
					{ stat_data: { base: "B0", lane: "B" } },
					{ stat_data: { base: "B0", lane: "C" } },
				],
			}),
		]);
		const imported = await postFromChat(server.origin, content, "非开局恢复");
		expect(imported.status).toBe(201);
		expect(
			imported.body.warnings?.some(
				(warning) => warning.code === "st-chat-selection-restored",
			),
		).toBe(true);
		const path = await getPath(server.origin, imported.body.story.id);
		expect(path.nodes.map((node) => node.raw)).toEqual([
			BASE_TEXT,
			"前楼正文_MARK",
			"第二句用户消息_MARK",
			SWIPE_TEXTS[1],
		]);
		for (let index = 1; index < path.nodes.length; index += 1) {
			expect(path.nodes[index]?.parentId).toBe(path.nodes[index - 1]?.id);
		}
		const head = path.nodes.at(-1);
		if (head === undefined) throw new Error("恢复路径缺少头部");
		expect(
			mvuStatData((await getLedger(server.origin, head.id)).state),
		).toEqual({ base: "B0", lane: "B" });
	});

	it("正常范围内的 swipe_id 优先且不报修复，即使 mes 有编辑或匹配其他候选", async () => {
		const runtime = createRuntime();
		const server = await runtime.open();
		const cases = [
			{
				title: "正常索引编辑正文",
				mes: "编辑后的正文_MARK",
				swipeId: 1,
				expectedRaw: "编辑后的正文_MARK",
				expectedLane: "B",
			},
			{
				title: "正常索引匹配其他候选",
				mes: SWIPE_TEXTS[0],
				swipeId: 1,
				expectedRaw: SWIPE_TEXTS[0],
				expectedLane: "B",
			},
		] as const;
		for (const item of cases) {
			const content = buildChatJsonl([
				BASE_MESSAGE,
				residueMessage({
					mes: item.mes,
					swipeId: item.swipeId,
				}),
			]);
			const imported = await postFromChat(server.origin, content, item.title);
			expect(imported.status).toBe(201);
			expect(
				imported.body.warnings?.some(
					(warning) => warning.code === "st-chat-selection-restored",
				),
			).not.toBe(true);
			const path = await getPath(server.origin, imported.body.story.id);
			expect(path.nodes).toHaveLength(2);
			const head = path.nodes[1];
			expect(head?.raw).toBe(item.expectedRaw);
			if (head === undefined) throw new Error("正常索引路径缺少头部");
			expect(
				mvuStatData((await getLedger(server.origin, head.id)).state),
			).toEqual({ base: "B0", lane: item.expectedLane });
			const audit = await getAudit(server.origin, imported.body.story.id);
			expect(
				audit.warnings?.some(
					(warning) => warning.code === "st-chat-selection-restored",
				),
			).not.toBe(true);
		}
	});

	it("多处同文、空白、无匹配、越界多格、末尾额外字段、非法整数与错误 JSON 均拒绝且不留半份故事", async () => {
		const runtime = createRuntime();
		const server = await runtime.open();
		const unique = SWIPE_TEXTS[1];
		const rejections: readonly {
			readonly name: string;
			readonly records: readonly Record<string, unknown>[];
		}[] = [
			{
				name: "多处同文",
				records: [
					BASE_MESSAGE,
					residueMessage({
						mes: SWIPE_TEXTS[0],
						swipes: [SWIPE_TEXTS[0], SWIPE_TEXTS[1], SWIPE_TEXTS[0]],
					}),
				],
			},
			{
				name: "同文不同状态",
				records: [
					BASE_MESSAGE,
					residueMessage({
						mes: SWIPE_TEXTS[0],
						swipes: [SWIPE_TEXTS[0], SWIPE_TEXTS[1], SWIPE_TEXTS[0]],
						variables: [
							{ stat_data: { base: "B0", lane: "A" } },
							{ stat_data: { base: "B0", lane: "B" } },
							{ stat_data: { base: "B0", lane: "C" } },
						],
					}),
				],
			},
			{
				name: "空白正文",
				records: [BASE_MESSAGE, residueMessage({ mes: "   " })],
			},
			{
				name: "无匹配正文",
				records: [BASE_MESSAGE, residueMessage({ mes: "不存在匹配_MARK" })],
			},
			{
				name: "非精确空白不匹配",
				records: [BASE_MESSAGE, residueMessage({ mes: ` ${unique} ` })],
			},
			{
				name: "不止越界一格",
				records: [
					BASE_MESSAGE,
					residueMessage({ mes: unique, swipeId: SWIPE_TEXTS.length + 1 }),
				],
			},
			{
				name: "末尾额外变量",
				records: [
					BASE_MESSAGE,
					residueMessage({
						mes: unique,
						variables: [
							...VARIABLES,
							{ stat_data: { base: "B0", lane: "TAIL" } },
						],
					}),
				],
			},
			{
				name: "末尾额外 swipe_info",
				records: [
					BASE_MESSAGE,
					residueMessage({
						mes: unique,
						swipeInfo: [
							...SWIPE_TEXTS.map((_, index) => ({
								send_date: `2026-01-01T00:00:0${index + 1}.000Z`,
							})),
							{ send_date: "2026-01-01T00:00:09.000Z" },
						],
					}),
				],
			},
			{
				name: "变量数组比候选多含空项",
				records: [
					BASE_MESSAGE,
					residueMessage({
						mes: unique,
						variables: [...VARIABLES, null],
					}),
				],
			},
			{
				name: "swipe_info 数组比候选多含空对象",
				records: [
					BASE_MESSAGE,
					residueMessage({
						mes: unique,
						swipeInfo: [...SWIPE_TEXTS.map(() => ({})), {}],
					}),
				],
			},
			{
				name: "非法负整数",
				records: [BASE_MESSAGE, residueMessage({ mes: unique, swipeId: -1 })],
			},
			{
				name: "非法小数",
				records: [BASE_MESSAGE, residueMessage({ mes: unique, swipeId: 1.5 })],
			},
			{
				name: "非法字符串",
				records: [BASE_MESSAGE, residueMessage({ mes: unique, swipeId: "3" })],
			},
			{
				name: "非法布尔值",
				records: [BASE_MESSAGE, residueMessage({ mes: unique, swipeId: true })],
			},
		];
		for (const rejection of rejections) {
			const before = await listStories(server.origin);
			const imported = await postFromChat(
				server.origin,
				buildChatJsonl(rejection.records),
				`拒绝_${rejection.name}`,
			);
			expect(imported.status, rejection.name).toBe(400);
			expect(await listStories(server.origin), rejection.name).toEqual(before);
		}

		const beforeMalformed = await listStories(server.origin);
		const malformed = buildChatJsonl([BASE_MESSAGE, residueMessage()]);
		const broken = `${malformed}{bad-json\n`;
		const malformedRes = await postFromChat(
			server.origin,
			broken,
			"拒绝_错误JSON",
		);
		expect(malformedRes.status).toBe(400);
		expect(await listStories(server.origin)).toEqual(beforeMalformed);
	});
});

describe("归档导入与预览的下标恢复", () => {
	it("dry-run 预览与正式归档导入都恢复唯一匹配并给出不泄露正文的提示", async () => {
		const runtime = createRuntime();
		let server = await runtime.open();
		const content = buildChatJsonl([
			BASE_MESSAGE,
			residueMessage({ target: 1, swipeId: 3 }),
		]);
		const zipBytes = buildArchive(content);

		const preview = await postArchive(server.origin, zipBytes, true);
		expect(preview.status).toBe(200);
		expect(preview.body.dryRun).toBe(true);
		expect(preview.body.manifest.counts.chats).toBe(1);
		expect(
			preview.body.manifest.warnings.some(
				(warning) => warning.code === "st-chat-selection-restored",
			),
		).toBe(true);
		expectNoBodyLeak(preview.body.manifest.warnings);
		expect(await listStories(server.origin)).toEqual([]);

		const imported = await postArchive(server.origin, zipBytes, false);
		expect(imported.status).toBe(201);
		expect(imported.body.dryRun).toBe(false);
		const storyIds = imported.body.imported?.storyIds ?? [];
		expect(storyIds).toHaveLength(1);
		const storyId = storyIds[0];
		if (storyId === undefined) throw new Error("归档未创建故事");

		const path = await getPath(server.origin, storyId);
		expect(path.nodes).toHaveLength(2);
		expect(path.nodes[0]?.raw).toBe(BASE_TEXT);
		expect(path.nodes[1]?.raw).toBe(SWIPE_TEXTS[1]);
		expect(path.nodes[1]?.parentId).toBe(path.nodes[0]?.id);
		const head = path.nodes[1];
		if (head === undefined) throw new Error("归档恢复路径缺少头部");
		expect(
			mvuStatData((await getLedger(server.origin, head.id)).state),
		).toEqual({ base: "B0", lane: "B" });

		const audit = await getAudit(server.origin, storyId);
		expect(
			audit.warnings?.some(
				(warning) => warning.code === "st-chat-selection-restored",
			),
		).toBe(true);
		expectNoBodyLeak(audit);

		const exported = await exportChat(server.origin, storyId);
		const parsed = await parseChatDocument([exported.content]);
		const exportedLast = parsed.messages[1];
		expect(exportedLast?.swipeId).toBe(1);
		expect(exportedLast?.text).toBe(SWIPE_TEXTS[1]);
		expect(exportedLast?.swipes.map((swipe) => swipe.text)).toEqual([
			...SWIPE_TEXTS,
		]);

		await server.close();
		server = await runtime.open();
		const reopened = await getPath(server.origin, storyId);
		expect(reopened.nodes.map((node) => node.raw)).toEqual([
			BASE_TEXT,
			SWIPE_TEXTS[1],
		]);
		const reopenedHead = reopened.nodes.at(-1);
		if (reopenedHead === undefined) throw new Error("归档重开路径缺少头部");
		expect(
			mvuStatData((await getLedger(server.origin, reopenedHead.id)).state),
		).toEqual({ base: "B0", lane: "B" });
	});

	it("归档预览与导入对多处同文和错误 JSON 拒绝且不留下故事", async () => {
		const runtime = createRuntime();
		const server = await runtime.open();
		const invalidChats = [
			buildChatJsonl([
				BASE_MESSAGE,
				residueMessage({
					mes: SWIPE_TEXTS[0],
					swipes: [SWIPE_TEXTS[0], SWIPE_TEXTS[1], SWIPE_TEXTS[0]],
				}),
			]),
			`${buildChatJsonl([BASE_MESSAGE, residueMessage()])}{bad-json\n`,
		];
		for (const content of invalidChats) {
			const zipBytes = buildArchive(content);
			const preview = await postArchive(server.origin, zipBytes, true);
			if (preview.status === 200) {
				expect(preview.body.manifest.counts.chats).toBe(0);
				expect(
					preview.body.manifest.warnings.some(
						(warning) => warning.code === "st-chat-selection-restored",
					),
				).not.toBe(true);
				expectNoBodyLeak(preview.body.manifest.warnings);
				expect(
					preview.body.manifest.skippedOrDowngraded.some(
						(item) => item.kind === "chat",
					),
				).toBe(true);
			} else {
				expect(preview.status).toBe(400);
			}
			expect(await listStories(server.origin)).toEqual([]);

			const imported = await postArchive(server.origin, zipBytes, false);
			expect([201, 400]).toContain(imported.status);
			if (imported.status === 201) {
				expect(imported.body.imported?.storyIds ?? []).toEqual([]);
			}
			expect(await listStories(server.origin)).toEqual([]);
		}
	});
});
