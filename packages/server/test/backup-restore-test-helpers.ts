import { randomBytes } from "node:crypto";
import {
	createReadStream,
	createWriteStream,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	type LlmChannelsConfig,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamEvent,
	type LlmStreamingClient,
	createBackgroundJobRegistry,
	emptyHostExtensions,
} from "@dramaticer/core";
import { onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const USAGE = {
	promptTokens: 5,
	completionTokens: 5,
	totalTokens: 10,
	reasoningTokens: 0,
	cachedTokens: 0,
};

export function makeTempDir(prefix: string): string {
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

export class ControllableClient implements LlmStreamingClient {
	private gate: Promise<void> | null = null;
	private releaseGate: (() => void) | null = null;
	private onRequest: (() => void) | null = null;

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

export async function startBackupTestServer(opts?: {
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
		images: { path: join(dir, "images.yaml"), mediaDir: imagesMediaDir },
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

export async function postFileStream(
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
			res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
			res.on("error", reject);
		},
	);
	req.on("error", reject);
	void pipeline(createReadStream(filePath), req).catch(reject);
	return promise;
}

export async function createRandomFile(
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
