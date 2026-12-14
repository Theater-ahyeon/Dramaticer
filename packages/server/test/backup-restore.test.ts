import { randomBytes } from "node:crypto";
import {
	closeSync,
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { type ServerResponse, request as httpRequest } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { setImmediate } from "node:timers/promises";
import {
	ALL_STORY_REVISION_KEYS,
	LATEST_SCHEMA_VERSION,
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	createBackgroundJobRegistry,
	createBackupArchive,
	emptyHostExtensions,
	readBackupArchive,
	validateSqliteBackupFile,
} from "@dramaticer/core";
import type {
	BackupStatusView,
	ImportStoryPackResult,
	PersonaDto,
	PersonaListResponse,
	RestoreResult,
	StoryStagePanelsResponse,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { BACKUP_RESTORE_MAX_BODY_BYTES } from "../src/routes-backup.js";
import { streamZipArchive } from "../src/zip-stream.js";

const USAGE = {
	promptTokens: 5,
	completionTokens: 5,
	totalTokens: 10,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function fakeChannelsConfig(): LlmChannelsConfig {
	return {
		channels: new Map([
			[
				"fake",
				{
					id: "fake",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:9",
					apiKey: "",
					requestsPerMinute: 0,
					maxRetries: 0,
					retryBaseDelayMs: 0,
					timeoutMs: 2_000,
					cacheRetention: "none",
				},
			],
		]),
		models: new Map([
			[
				"main",
				{
					alias: "main",
					id: "fake-model",
					contextWindow: 8_192,
					maxTokens: 1_024,
					reasoning: false,
					enabled: true,
					channels: ["fake"],
					tools: null,
					probe: null,
				},
			],
		]),
		roles: new Map<"writer" | "settler" | "planner" | "judge", string>([
			["writer", "main"],
		]),
		embeddings: new Map(),
		reranker: null,
	};
}

class ControllableClient implements LlmStreamingClient {
	private gate: Promise<void> | null = null;
	private releaseGate: (() => void) | null = null;

	armPause(): Promise<void> {
		let notifyStarted!: () => void;
		const started = new Promise<void>((resolve) => {
			notifyStarted = resolve;
		});
		this.gate = new Promise<void>((resolve) => {
			this.releaseGate = resolve;
		});
		this.onRequest = notifyStarted;
		return started;
	}

	private onRequest: (() => void) | null = null;

	release(): void {
		this.releaseGate?.();
		this.gate = null;
		this.releaseGate = null;
	}

	async complete(_request: LlmRequest): Promise<LlmResult> {
		this.onRequest?.();
		this.onRequest = null;
		if (this.gate !== null) await this.gate;
		return {
			text: "新落成的回响。",
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "fake-model",
			channel: "fake",
			usage: USAGE,
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: null,
		};
	}

	stream(request: LlmRequest): LlmStream {
		let done = false;
		const resultPromise = this.complete(request);
		const stream: LlmStream & AsyncIterator<LlmStreamEvent> = {
			[Symbol.asyncIterator]() {
				return stream;
			},
			async next(): Promise<IteratorResult<LlmStreamEvent>> {
				if (done) return { done: true, value: undefined };
				const res = await resultPromise;
				done = true;
				return { done: false, value: { type: "text_delta", delta: res.text } };
			},
			async result() {
				return resultPromise;
			},
		};
		return stream;
	}
}

async function startBackupTestServer(opts?: {
	readonly disableStExtensions?: boolean;
	readonly client?: ControllableClient;
}): Promise<{
	readonly dir: string;
	readonly dbPath: string;
	readonly imagesMediaDir: string;
	readonly mediaDir: string;
	readonly server: RunningServer;
	readonly url: string;
	readonly client: ControllableClient;
}> {
	const dir = makeTempDir(".tmp-backup-srv-");
	const webRoot = join(dir, "web");
	const dbPath = join(dir, "story.db");
	const imagesMediaDir = join(dir, "images");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(imagesMediaDir, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>test</title>",
	);
	const client = opts?.client ?? new ControllableClient();

	const server = await startServer({
		dbPath,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		mediaDir,
		log: () => undefined,
		images: {
			path: join(dir, "images.yaml"),
			mediaDir: imagesMediaDir,
		},
		...(opts?.disableStExtensions ? { extensions: emptyHostExtensions() } : {}),
		channels: {
			load: async () => fakeChannelsConfig(),
			createClient: () => client,
			createBackgroundRegistry: () => createBackgroundJobRegistry({}),
		},
	});
	onTestFinished(() => server.close());
	return {
		dir,
		dbPath,
		imagesMediaDir,
		mediaDir,
		server,
		url: server.origin,
		client,
	};
}

async function postFileStream(
	url: string,
	filePath: string,
): Promise<{ readonly status: number; readonly body: string }> {
	const parsedUrl = new URL(`${url}/api/restore`);
	const { promise, resolve, reject } = Promise.withResolvers<{
		status: number;
		body: string;
	}>();
	const req = httpRequest(
		{
			hostname: parsedUrl.hostname,
			port: Number(parsedUrl.port),
			path: parsedUrl.pathname,
			method: "POST",
			headers: { "content-type": "application/zip" },
		},
		(res) => {
			let body = "";
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				body += chunk;
			});
			res.on("end", () => {
				resolve({ status: res.statusCode ?? 0, body });
			});
			res.on("error", reject);
		},
	);
	req.on("error", reject);
	void pipeline(createReadStream(filePath), req).catch(reject);
	return promise;
}

async function createRandomFile(
	filePath: string,
	sizeBytes: number,
): Promise<void> {
	const chunkBytes = 64 * 1024;
	async function* chunks(): AsyncGenerator<Buffer> {
		for (let remaining = sizeBytes; remaining > 0; remaining -= chunkBytes) {
			yield randomBytes(Math.min(chunkBytes, remaining));
		}
	}
	await pipeline(Readable.from(chunks()), createWriteStream(filePath));
}

describe("Ticket 05 Server：备份恢复、舞台面板、统一玩家人设与开放故事包", () => {
	it("GET /api/backup/status 与 light/full 导出 + 409 活跃阻断 + 原子恢复与媒体替换 + 修订刷新", async () => {
		const client = new ControllableClient();
		const { dir, dbPath, imagesMediaDir, mediaDir, server, url } =
			await startBackupTestServer({ client });

		// 准备基线故事（含活跃与归档故事）+ 媒体文件
		server.store.createStory({ id: "s-active", title: "在架故事" });
		const node = server.store.appendNode({
			id: "n-1",
			storyId: "s-active",
			parentId: null,
			role: "assistant",
			raw: "风吹过长廊。",
		});
		server.store.createStory({ id: "s-archived", title: "归档故事" });
		server.store.archiveStory("s-archived");
		const defaultPersona = server.store.createPersona({
			name: "备份点人设",
			description: "默认人设随数据库一起恢复",
		});
		const setDefaultRes = await fetch(
			`${url}/api/personas/${defaultPersona.id}/default`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ isDefault: true }),
			},
		);
		expect(setDefaultRes.status).toBe(200);

		const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
		mkdirSync(join(imagesMediaDir, "story-media", "s-active"), {
			recursive: true,
		});
		writeFileSync(
			join(imagesMediaDir, "story-media", "s-active", "cover.png"),
			imgBytes,
		);
		writeFileSync(join(mediaDir, "custom-asset.txt"), "media-v1");

		const statusRes = await fetch(`${url}/api/backup/status`);
		expect(statusRes.status).toBe(200);
		const status = (await statusRes.json()) as BackupStatusView;
		expect(status.fileBacked).toBe(true);
		expect(status.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
		expect(status.mediaFileCount).toBeGreaterThanOrEqual(2);
		expect(status.activeTurnCount).toBe(0);

		// 1. 导出轻量备份（.sqlite）与完整备份（.zip）
		const lightRes = await fetch(`${url}/api/backup?mode=light`);
		expect(lightRes.status).toBe(200);
		const lightBytes = new Uint8Array(await lightRes.arrayBuffer());
		expect(Buffer.from(lightBytes.subarray(0, 15)).toString("utf8")).toBe(
			"SQLite format 3",
		);
		const lightCheckPath = join(dir, "light-check.sqlite");
		writeFileSync(lightCheckPath, lightBytes);
		expect(
			validateSqliteBackupFile(lightCheckPath, {
				requireNoDeleteTrigger: true,
			}).schemaVersion,
		).toBe(LATEST_SCHEMA_VERSION);

		const fullRes = await fetch(`${url}/api/backup?mode=full`);
		expect(fullRes.status).toBe(200);
		const fullBytes = new Uint8Array(await fullRes.arrayBuffer());
		const archive = readBackupArchive(fullBytes);
		expect(archive["database.sqlite"]).toBeDefined();
		expect(archive["backup-manifest.json"]).toBeDefined();
		expect(archive["images/story-media/s-active/cover.png"]).toEqual(
			new Uint8Array(imgBytes),
		);
		expect(
			Buffer.from(archive["media/custom-asset.txt"] ?? []).toString("utf8"),
		).toBe("media-v1");

		// 2. 损坏或缺少 database.sqlite 的归档会被拒绝（400）
		const badRes = await fetch(`${url}/api/restore`, {
			method: "POST",
			body: Buffer.from("not-a-sqlite-or-zip"),
		});
		expect(badRes.status).toBe(400);

		const badZip = createBackupArchive({
			"backup-manifest.json": Buffer.from("{}"),
		});
		const missingDbZipRes = await fetch(`${url}/api/restore`, {
			method: "POST",
			body: Buffer.from(badZip),
		});
		expect(missingDbZipRes.status).toBe(400);

		// 3. 活跃回合期间调用恢复 -> 必须返回 409 conflict
		const started = client.armPause();
		const turnPromise = fetch(`${url}/api/stories/s-active/turns`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ text: "向前一步", mode: "fast" }),
		});
		await started;
		const conflictRes = await fetch(`${url}/api/restore`, {
			method: "POST",
			body: fullBytes,
		});
		expect(conflictRes.status).toBe(409);
		client.release();
		const turnDone = await turnPromise;
		expect(turnDone.status).toBe(200);

		// 4. 在恢复前修改实时库与媒体，再执行全量恢复，确认回滚到备份状态、修订刷新与缓存清空
		// 同时捕获 store.ports 与解构后的子端口，验证跨恢复保持有效。
		const heldPorts = server.store.ports;
		const { nodes: heldNodesPort } = server.store.ports;
		server.store.createStory({ id: "s-after-backup", title: "备份后新增故事" });
		writeFileSync(join(mediaDir, "custom-asset.txt"), "mutated-media");
		writeFileSync(join(imagesMediaDir, "extra-unwanted.txt"), "remove-me");
		const readRev = (storyId: string, key: string): number => {
			const val = server.store.getStoryValue(storyId, key);
			return typeof val === "number" ? val : 0;
		};
		const prevRevActive = readRev("s-active", ALL_STORY_REVISION_KEYS[0]);
		const prevRevArchived = readRev("s-archived", ALL_STORY_REVISION_KEYS[0]);

		const restoreRes = await fetch(`${url}/api/restore`, {
			method: "POST",
			body: fullBytes,
		});
		expect(restoreRes.status).toBe(200);
		const restored = (await restoreRes.json()) as RestoreResult;
		expect(restored.ok).toBe(true);
		expect(restored.kind).toBe("full");
		expect(restored.restoredStoriesCount).toBe(2);

		// 验证数据库与媒体恢复到了备份点，且持有的 StoryStore.ports 与子端口句柄仍可查询新库
		expect(server.store.getStory("s-after-backup")).toBeNull();
		expect(server.store.getAppValue("personas.defaultPersonaId")).toEqual({
			defaultPersonaId: defaultPersona.id,
		});
		const restoredPersonas = (await (
			await fetch(`${url}/api/personas`)
		).json()) as PersonaListResponse;
		expect(restoredPersonas.defaultPersonaId).toBe(defaultPersona.id);
		expect(server.store.getNode(node.id)?.raw).toBe("风吹过长廊。");
		expect(heldPorts.nodes.getNode(node.id)?.raw).toBe("风吹过长廊。");
		expect(heldNodesPort.getNode(node.id)?.raw).toBe("风吹过长廊。");
		expect(existsSync(dbPath)).toBe(true);
		expect(existsSync(join(imagesMediaDir, "extra-unwanted.txt"))).toBe(false);
		expect(readFileSync(join(mediaDir, "custom-asset.txt"), "utf8")).toBe(
			"media-v1",
		);
		for (const revKey of ALL_STORY_REVISION_KEYS) {
			expect(readRev("s-active", revKey)).toBeGreaterThan(prevRevActive);
			expect(readRev("s-archived", revKey)).toBeGreaterThan(prevRevArchived);
		}
		// 轻量恢复（使用轻备份再试一次确保 live Store 句柄始终可用）
		const lightRestore = await fetch(`${url}/api/restore`, {
			method: "POST",
			body: lightBytes,
		});
		expect(lightRestore.status).toBe(200);
		expect(heldPorts.nodes.getNode(node.id)?.raw).toBe("风吹过长廊。");
		const listAfter = await fetch(`${url}/api/stories`);
		expect(listAfter.status).toBe(200);
	});

	it("并发 POST /api/restore 在读取请求体期间即被互斥锁定（409），并在双媒体交换失败时回滚 imagesMediaDir", async () => {
		const { imagesMediaDir, mediaDir, server, url } =
			await startBackupTestServer();
		server.store.createStory({ id: "s-race", title: "并发恢复测试" });
		mkdirSync(join(imagesMediaDir, "story-media", "s-race"), {
			recursive: true,
		});
		writeFileSync(
			join(imagesMediaDir, "story-media", "s-race", "v1.txt"),
			"images-v1",
		);
		writeFileSync(join(mediaDir, "custom.txt"), "media-v1");

		const fullRes = await fetch(`${url}/api/backup?mode=full`);
		expect(fullRes.status).toBe(200);
		const fullBytes = Buffer.from(await fullRes.arrayBuffer());

		// 1. 先发起流式 POST /api/restore（仅发送前半段并暂停，模拟正在读取 body）
		const parsedUrl = new URL(`${url}/api/restore`);
		const midpoint = Math.floor(fullBytes.length / 2);
		const firstStatus = await new Promise<number>((resolveStatus, reject) => {
			const req = httpRequest(
				{
					hostname: parsedUrl.hostname,
					port: Number(parsedUrl.port),
					path: parsedUrl.pathname,
					method: "POST",
					headers: { "content-type": "application/zip" },
				},
				(res) => {
					res.resume();
					res.on("end", () => resolveStatus(res.statusCode ?? 0));
				},
			);
			req.on("error", reject);
			req.write(fullBytes.subarray(0, midpoint));
			// 给事件循环一拍确保首个请求已进入路由并持有 restoring 锁
			setTimeout(() => {
				void fetch(`${url}/api/restore`, {
					method: "POST",
					body: fullBytes,
				}).then(async (secondRes) => {
					expect(secondRes.status).toBe(409);
					req.end(fullBytes.subarray(midpoint));
				}, reject);
			}, 30);
		});
		expect(firstStatus).toBe(200);

		// 2. 篡改 imagesMediaDir 并锁定 mediaDir 内文件使第二次 swapMediaDirectory 失败（Windows NTFS）
		writeFileSync(
			join(imagesMediaDir, "story-media", "s-race", "v1.txt"),
			"images-v2",
		);
		if (process.platform === "win32") {
			const lockPath = join(mediaDir, "custom.txt");
			const fd = openSync(lockPath, "r+");
			try {
				const failRes = await fetch(`${url}/api/restore`, {
					method: "POST",
					body: fullBytes,
				});
				expect(failRes.status).toBe(500);
				// 第一步 imagesMediaDir 必须回滚为交换前的内容（images-v2），而非被清理删掉备份
				expect(
					readFileSync(
						join(imagesMediaDir, "story-media", "s-race", "v1.txt"),
						"utf8",
					),
				).toBe("images-v2");
			} finally {
				closeSync(fd);
			}
		}
	});

	it("统一玩家人设 API 与开放故事包在禁用 ST 兼容插件下全链路往返通过", async () => {
		const { server, url } = await startBackupTestServer({
			disableStExtensions: true,
		});

		// 1. 创建与查询玩家人设
		const createPersona = await fetch(`${url}/api/personas`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				name: "游方药师",
				description: "背着旧药箱、口风极严的江湖客。",
			}),
		});
		expect(createPersona.status).toBe(201);
		const persona = (await createPersona.json()) as PersonaDto;

		const listRes = await fetch(`${url}/api/personas`);
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as PersonaListResponse;
		expect(listBody.personas.some((p) => p.id === persona.id)).toBe(true);

		// 2. 新建故事时挂载 personaId
		const createStoryRes = await fetch(`${url}/api/stories`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ title: "带人设开局", personaId: persona.id }),
		});
		expect(createStoryRes.status).toBe(201);
		const createdStory = (await createStoryRes.json()) as StoryView;
		expect(server.store.getStorySettings(createdStory.id).persona).toBe(
			"背着旧药箱、口风极严的江湖客。",
		);

		// 3. 舞台面板端点：开启与关闭插件开关
		const node = server.store.appendNode({
			id: "n-sp-1",
			storyId: createdStory.id,
			parentId: null,
			role: "assistant",
			raw: "炉火旁放着一只木药箱。",
		});
		server.store.appendStateDiffs([
			{
				storyId: createdStory.id,
				nodeId: node.id,
				op: "set",
				path: ["scene", "location"],
				value: "山野医馆",
				source: "manual",
			},
			{
				storyId: createdStory.id,
				nodeId: node.id,
				op: "set",
				path: ["inventory", "旧药箱"],
				value: "常备伤药",
				source: "manual",
			},
		]);

		const stageRes = await fetch(
			`${url}/api/stories/${createdStory.id}/stage-panel`,
		);
		expect(stageRes.status).toBe(200);
		const stageBody = (await stageRes.json()) as StoryStagePanelsResponse;
		expect(stageBody.enabled).toBe(true);
		expect(stageBody.panels.length).toBeGreaterThan(0);

		const disableRes = await fetch(
			`${url}/api/stories/${createdStory.id}/plugins`,
			{
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					switches: { "native.stage-panel": false },
				}),
			},
		);
		expect(disableRes.status).toBe(200);
		const disabledStageRes = await fetch(
			`${url}/api/stories/${createdStory.id}/stage-panel`,
		);
		expect(disabledStageRes.status).toBe(200);
		const disabledStageBody =
			(await disabledStageRes.json()) as StoryStagePanelsResponse;
		expect(disabledStageBody.enabled).toBe(false);
		expect(disabledStageBody.panels).toEqual([]);

		// 4. 导出与导入 .dramaticer.zip 开放故事包（即使无 ST 兼容扩展）
		const exportRes = await fetch(
			`${url}/api/stories/${createdStory.id}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		expect(exportRes.headers.get("content-type")).toContain("application/zip");
		const packBytes = new Uint8Array(await exportRes.arrayBuffer());

		const importRes = await fetch(
			`${url}/api/stories/from-pack?title=${encodeURIComponent("山野医馆（重开）")}`,
			{
				method: "POST",
				headers: { "content-type": "application/zip" },
				body: packBytes,
			},
		);
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportStoryPackResult;
		expect(imported.story.title).toBe("山野医馆（重开）");
		expect(imported.counts.nodes).toBe(1);
		expect(server.store.getStorySettings(imported.story.id).persona).toBe(
			"背着旧药箱、口风极严的江湖客。",
		);

		// 5. 更新与删除人设
		const putPersona = await fetch(`${url}/api/personas/${persona.id}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: "游方名医" }),
		});
		expect(putPersona.status).toBe(200);
		const delPersona = await fetch(`${url}/api/personas/${persona.id}`, {
			method: "DELETE",
		});
		expect(delPersona.status).toBe(200);
	});

	it("128 MiB 合成 ZIP 流式恢复的峰值堆内存增长低于 64 MiB", async () => {
		const { dir, imagesMediaDir, server, url } = await startBackupTestServer();
		server.store.createStory({ id: "s-stream", title: "流式恢复测试" });
		const lightRes = await fetch(`${url}/api/backup?mode=light`);
		expect(lightRes.status).toBe(200);
		const databasePath = join(dir, "database.sqlite");
		writeFileSync(databasePath, Buffer.from(await lightRes.arrayBuffer()));

		const largeMediaPath = join(dir, "large-media.bin");
		const largeMediaBytes = 128 * 1024 * 1024;
		await createRandomFile(largeMediaPath, largeMediaBytes);
		const zipPath = join(dir, "large-backup.zip");
		const zipOutput = createWriteStream(zipPath);
		await streamZipArchive(zipOutput as unknown as ServerResponse, [
			{
				archivePath: "database.sqlite",
				filePath: databasePath,
				mtime: new Date(),
			},
			{
				archivePath: "images/large-media.bin",
				filePath: largeMediaPath,
				mtime: new Date(),
			},
			{
				archivePath: "backup-manifest.json",
				content: Buffer.from(
					JSON.stringify({
						format: "dramaticer-backup",
						version: 1,
						kind: "full",
						createdAt: new Date().toISOString(),
						schemaVersion: LATEST_SCHEMA_VERSION,
						includesMedia: true,
						mediaFileCount: 1,
					}),
				),
				mtime: new Date(),
			},
		]);
		await finished(zipOutput);

		const baselineHeap = process.memoryUsage().heapUsed;
		let peakHeap = baselineHeap;
		const sampleHeap = (): void => {
			peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
		};
		let sampling = true;
		const sampler = (async (): Promise<void> => {
			while (sampling) {
				sampleHeap();
				await setImmediate();
			}
		})();
		let response: { readonly status: number; readonly body: string };
		try {
			response = await postFileStream(url, zipPath);
			sampleHeap();
		} finally {
			sampling = false;
			await sampler;
		}
		expect(response.status).toBe(200);
		const restored = JSON.parse(response.body) as RestoreResult;
		expect(restored.ok).toBe(true);
		expect(restored.kind).toBe("full");
		expect(restored.restoredMediaFiles).toBe(1);
		expect(statSync(join(imagesMediaDir, "large-media.bin")).size).toBe(
			largeMediaBytes,
		);
		expect(
			readdirSync(dir).filter((name) => name.startsWith(".restore-work-")),
		).toEqual([]);
		const heapGrowthBytes = peakHeap - baselineHeap;
		console.info(
			`[backup-restore-memory] uploaded=${statSync(zipPath).size} restored=${largeMediaBytes} baselineHeap=${baselineHeap} peakHeap=${peakHeap} growth=${heapGrowthBytes}`,
		);
		expect(heapGrowthBytes).toBeLessThan(64 * 1024 * 1024);
	}, 120_000);

	it("声明的恢复请求体超过上限时在落盘前返回 413", async () => {
		const { dir, url } = await startBackupTestServer();
		const parsedUrl = new URL(`${url}/api/restore`);
		const { promise, resolve, reject } = Promise.withResolvers<number>();
		const req = httpRequest(
			{
				hostname: parsedUrl.hostname,
				port: Number(parsedUrl.port),
				path: parsedUrl.pathname,
				method: "POST",
				agent: false,
				headers: {
					"content-type": "application/zip",
					"content-length": String(BACKUP_RESTORE_MAX_BODY_BYTES + 1),
				},
			},
			(res) => {
				res.resume();
				res.on("end", () => resolve(res.statusCode ?? 0));
				res.on("error", reject);
			},
		);
		req.on("error", reject);
		req.end();
		expect(await promise).toBe(413);
		expect(
			readdirSync(dir).filter((name) => name.startsWith(".restore-work-")),
		).toEqual([]);
	});

	it("恢复上传中断后自动清理临时目录", async () => {
		const { dir, url } = await startBackupTestServer();
		const parsedUrl = new URL(`${url}/api/restore`);
		const { promise, reject } = Promise.withResolvers<void>();
		const req = httpRequest({
			hostname: parsedUrl.hostname,
			port: Number(parsedUrl.port),
			path: parsedUrl.pathname,
			method: "POST",
			headers: { "content-type": "application/zip" },
		});
		req.on("error", reject);
		req.write(Buffer.from("PK\x03\x04partial-upload"));
		req.flushHeaders();
		await expect
			.poll(
				() =>
					readdirSync(dir).some((name) => name.startsWith(".restore-work-")),
				{ timeout: 3_000 },
			)
			.toBe(true);
		req.destroy();
		await promise.catch(() => undefined);
		await expect
			.poll(
				() =>
					readdirSync(dir).filter((name) => name.startsWith(".restore-work-")),
				{ timeout: 3_000 },
			)
			.toEqual([]);
	});
});
