import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, {
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { StoryStore, editState } from "@dramaticer/core";
import type {
	SyncAutoStatusResponse,
	SyncRunResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import {
	S3SyncTransport,
	SyncEngine,
	type SyncTransport,
	WebDavSyncTransport,
} from "../src/sync/index.js";

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function sha256Hex(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

function observeNextPull(transport: SyncTransport): Promise<void> {
	const listed = Promise.withResolvers<void>();
	const listSegments = transport.listSegments.bind(transport);
	transport.listSegments = async (signal) => {
		transport.listSegments = listSegments;
		try {
			return await listSegments(signal);
		} finally {
			listed.resolve();
		}
	};
	return listed.promise;
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

async function readReqBuffer(req: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(
			typeof chunk === "string"
				? Buffer.from(chunk, "utf8")
				: Buffer.from(chunk),
		);
	}
	return Buffer.concat(chunks);
}

interface DualProtocolRemoteServer {
	readonly origin: string;
	readonly davBaseUrl: string;
	readonly s3Endpoint: string;
	readonly bucket: string;
	readonly objects: Map<string, Buffer>;
	readonly stats: {
		s3VerifiedRequests: number;
		davVerifiedRequests: number;
	};
	close(): Promise<void>;
}

/**
 * 本地零外网双协议内存远端：同一份对象空间同时暴露 WebDAV（Basic Auth）与 S3（SigV4 验签），
 * 用于验证 Peer A (S3 + better-sqlite3) ↔ Peer B (WebDAV + node:sqlite) 跨驱动跨协议收敛。
 */
async function startDualProtocolRemoteServer(options: {
	readonly davUser: string;
	readonly davPass: string;
	readonly bucket: string;
	readonly accessKeyId: string;
}): Promise<DualProtocolRemoteServer> {
	const objects = new Map<string, Buffer>();
	const collections = new Set<string>(["", "segments", "blobs"]);
	const expectedBasic = `Basic ${Buffer.from(`${options.davUser}:${options.davPass}`, "utf8").toString("base64")}`;
	const stats = { s3VerifiedRequests: 0, davVerifiedRequests: 0 };

	const handleWebDav = async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
	): Promise<void> => {
		if (req.headers.authorization !== expectedBasic) {
			res.writeHead(401, { "www-authenticate": 'Basic realm="sync"' });
			res.end("Unauthorized");
			return;
		}
		stats.davVerifiedRequests += 1;
		const rel = decodeURIComponent(url.pathname.slice("/dav".length)).replace(
			/^\/+/,
			"",
		);
		const cleanKey = rel.replace(/\/+$/, "");

		if (req.method === "MKCOL") {
			if (collections.has(cleanKey)) {
				res.writeHead(405);
				res.end();
				return;
			}
			collections.add(cleanKey);
			res.writeHead(201);
			res.end();
			return;
		}

		if (req.method === "PROPFIND") {
			const prefix = cleanKey.length > 0 ? `${cleanKey}/` : "";
			const childEntries = new Set<string>();
			for (const col of collections) {
				if (!col.startsWith(prefix) || col === cleanKey) continue;
				const rest = col.slice(prefix.length);
				if (rest.length > 0 && !rest.includes("/")) {
					childEntries.add(`/dav/${col}/`);
				}
			}
			for (const key of objects.keys()) {
				if (!key.startsWith(prefix)) continue;
				const rest = key.slice(prefix.length);
				if (rest.length === 0) continue;
				const slashIdx = rest.indexOf("/");
				if (slashIdx >= 0) {
					const dir = `${prefix}${rest.slice(0, slashIdx)}`;
					childEntries.add(`/dav/${dir}/`);
				} else {
					childEntries.add(`/dav/${key}`);
				}
			}
			if (
				cleanKey.length > 0 &&
				!collections.has(cleanKey) &&
				childEntries.size === 0
			) {
				res.writeHead(404);
				res.end();
				return;
			}
			const selfHref = `/dav/${cleanKey}${cleanKey.length > 0 ? "/" : ""}`;
			const responses = [selfHref, ...childEntries]
				.map(
					(href) =>
						`<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`,
				)
				.join("");
			const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses}</D:multistatus>`;
			res.writeHead(207, { "content-type": "application/xml; charset=utf-8" });
			res.end(xml);
			return;
		}

		if (req.method === "PUT") {
			const body = await readReqBuffer(req);
			objects.set(cleanKey, body);
			const parts = cleanKey.split("/");
			let acc = "";
			for (let i = 0; i < parts.length - 1; i += 1) {
				acc = acc.length === 0 ? (parts[i] ?? "") : `${acc}/${parts[i] ?? ""}`;
				collections.add(acc);
			}
			res.writeHead(201);
			res.end();
			return;
		}

		if (req.method === "HEAD") {
			if (!objects.has(cleanKey)) {
				res.writeHead(404);
				res.end();
				return;
			}
			res.writeHead(200);
			res.end();
			return;
		}

		if (req.method === "GET") {
			const found = objects.get(cleanKey);
			if (found === undefined) {
				res.writeHead(404);
				res.end();
				return;
			}
			res.writeHead(200, { "content-length": found.length });
			res.end(found);
			return;
		}

		res.writeHead(405);
		res.end();
	};

	const handleS3 = async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
	): Promise<void> => {
		const auth = req.headers.authorization;
		const amzDate = req.headers["x-amz-date"];
		if (
			typeof auth !== "string" ||
			!auth.startsWith(`AWS4-HMAC-SHA256 Credential=${options.accessKeyId}/`) ||
			!auth.includes("Signature=") ||
			typeof amzDate !== "string" ||
			!/^\d{8}T\d{6}Z$/.test(amzDate)
		) {
			res.writeHead(403);
			res.end("Forbidden: invalid SigV4 headers");
			return;
		}
		const body = await readReqBuffer(req);
		const contentHash = req.headers["x-amz-content-sha256"];
		if (
			typeof contentHash === "string" &&
			contentHash !== "UNSIGNED-PAYLOAD" &&
			contentHash !== sha256Hex(body)
		) {
			res.writeHead(403);
			res.end("Forbidden: body hash mismatch");
			return;
		}
		stats.s3VerifiedRequests += 1;

		const bucketPrefix = `/s3/${encodeURIComponent(options.bucket)}`;
		if (!url.pathname.startsWith(bucketPrefix)) {
			res.writeHead(404);
			res.end();
			return;
		}
		const key = decodeURIComponent(
			url.pathname.slice(bucketPrefix.length),
		).replace(/^\/+/, "");

		if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
			const prefix = url.searchParams.get("prefix") ?? "";
			const matching = [...objects.keys()]
				.filter((k) => k.startsWith(prefix))
				.sort();
			const startIdx = Number(
				url.searchParams.get("continuation-token") ?? "0",
			);
			const pageSize = 3;
			const slice = matching.slice(startIdx, startIdx + pageSize);
			const nextIdx = startIdx + slice.length;
			const truncated = nextIdx < matching.length;
			const contents = slice
				.map((k) => `<Contents><Key>${escapeXml(k)}</Key></Contents>`)
				.join("");
			const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${truncated ? "true" : "false"}</IsTruncated>${truncated ? `<NextContinuationToken>${nextIdx}</NextContinuationToken>` : ""}${contents}</ListBucketResult>`;
			res.writeHead(200, { "content-type": "application/xml; charset=utf-8" });
			res.end(xml);
			return;
		}

		if (req.method === "PUT") {
			objects.set(key, body);
			res.writeHead(200, { etag: `"${sha256Hex(body)}"` });
			res.end();
			return;
		}

		if (req.method === "HEAD") {
			const found = objects.get(key);
			if (found === undefined) {
				res.writeHead(404);
				res.end();
				return;
			}
			res.writeHead(200, { "content-length": found.length });
			res.end();
			return;
		}

		if (req.method === "GET") {
			const found = objects.get(key);
			if (found === undefined) {
				res.writeHead(404);
				res.end();
				return;
			}
			res.writeHead(200, { "content-length": found.length });
			res.end(found);
			return;
		}

		res.writeHead(405);
		res.end();
	};

	const server: Server = http.createServer((req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const handler = url.pathname.startsWith("/dav")
			? handleWebDav(req, res, url)
			: url.pathname.startsWith("/s3/")
				? handleS3(req, res, url)
				: Promise.resolve().then(() => {
						res.writeHead(404);
						res.end();
					});
		void handler.catch((err: unknown) => {
			res.writeHead(500);
			res.end(err instanceof Error ? err.message : String(err));
		});
	});

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const addr = server.address() as AddressInfo;
	const origin = `http://127.0.0.1:${addr.port}`;
	const close = async () =>
		await new Promise<void>((resolve, reject) => {
			server.close((err) => (err ? reject(err) : resolve()));
		});
	onTestFinished(() => close());
	return {
		origin,
		davBaseUrl: `${origin}/dav`,
		s3Endpoint: `${origin}/s3`,
		bucket: options.bucket,
		objects,
		stats,
		close,
	};
}

function openStoreWithDriver(
	dbPath: string,
	mediaDir: string,
	driver: "better-sqlite3" | "node",
): StoryStore {
	const prev = process.env.DRAMATICER_SQLITE_DRIVER;
	process.env.DRAMATICER_SQLITE_DRIVER = driver;
	try {
		const store = StoryStore.open(dbPath, { mediaDir });
		onTestFinished(() => store.close());
		return store;
	} finally {
		if (prev === undefined) {
			Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
		} else {
			process.env.DRAMATICER_SQLITE_DRIVER = prev;
		}
	}
}

function isUsingVec0(store: StoryStore): boolean {
	const row = store.extensionDb
		.prepare(
			"SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vectors'",
		)
		.get() as { readonly sql: string | null } | undefined;
	return typeof row?.sql === "string" && /USING\s+vec0\b/i.test(row.sql);
}

function computeStoreConvergenceHashes(store: StoryStore, storyId: string) {
	const nodes = (
		store.extensionDb
			.prepare(
				"SELECT id, story_id, parent_id, role, raw, created_at FROM nodes WHERE story_id = ? ORDER BY id ASC",
			)
			.all(storyId) as Record<string, unknown>[]
	).map((r) => ({
		id: r.id,
		story_id: r.story_id,
		parent_id: r.parent_id,
		role: r.role,
		raw: r.raw,
	}));

	const snapshotsByNode = nodes.map((n) => ({
		nodeId: n.id,
		state: store.getStateSnapshot(String(n.id)).state,
	}));

	const edits = (
		store.extensionDb
			.prepare(
				"SELECT sync_uid, story_id, node_id, kind, target, value, locked, disabled, source FROM player_edits WHERE story_id = ? ORDER BY sync_uid ASC",
			)
			.all(storyId) as Record<string, unknown>[]
	).map((r) => ({ ...r }));

	const blobs = (
		store.extensionDb
			.prepare(
				"SELECT id, sha256, mime_type, byte_size, kind, filename FROM media_blobs ORDER BY sha256 ASC",
			)
			.all() as { readonly id: string; readonly sha256: string }[]
	).map((b) => ({
		...b,
		diskSha256: sha256Hex(store.readMediaBlobContent(b.id)),
	}));

	const profiles = store.extensionDb
		.prepare(
			"SELECT id, name, format, payload_json, favorite, deleted_at FROM character_profiles ORDER BY id ASC",
		)
		.all();

	return {
		nodeCount: nodes.length,
		blobCount: blobs.length,
		editCount: edits.length,
		treeHash: sha256Hex(JSON.stringify(nodes)),
		ledgerHash: sha256Hex(JSON.stringify(snapshotsByNode)),
		editsHash: sha256Hex(JSON.stringify(edits)),
		blobsHash: sha256Hex(JSON.stringify(blobs)),
		profilesHash: sha256Hex(JSON.stringify(profiles)),
	};
}

async function startPeerServer(tag: string): Promise<RunningServer> {
	const dir = tempDir(`.tmp-sync-lan-${tag}-`);
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>D</title>");
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

describe("Stage 1 · Stream D：SyncEngine 自动加密同步（WebDAV / S3 / LAN Peer）与双驱动收敛", () => {
	it("better-sqlite3 (S3 aws4fetch) ↔ node:sqlite (WebDAV) 并发离线分叉 + 同槽 LWW + 媒体块 + 活跃重放 409 退避后 100% 哈希一致", async () => {
		const remote = await startDualProtocolRemoteServer({
			davUser: "dramaticer",
			davPass: "dav-secret-123",
			bucket: "dramaticer-sync-bucket",
			accessKeyId: "AKIAEXAMPLESTAGE1",
		});

		const dirA = tempDir(".tmp-sync-a-");
		const dirB = tempDir(".tmp-sync-b-");
		const mediaA = join(dirA, "media");
		const mediaB = join(dirB, "media");
		mkdirSync(mediaA, { recursive: true });
		mkdirSync(mediaB, { recursive: true });

		const storeA = openStoreWithDriver(
			join(dirA, "peer-a.db"),
			mediaA,
			"better-sqlite3",
		);
		const storeB = openStoreWithDriver(join(dirB, "peer-b.db"), mediaB, "node");
		expect(isUsingVec0(storeA)).toBe(true);
		expect(isUsingVec0(storeB)).toBe(false);

		const passphrase = "dual-driver-zero-knowledge-pass";
		let clockA = 1_760_000_000_000;
		let clockB = 1_760_000_000_000;

		const transportA = new S3SyncTransport({
			kind: "s3",
			endpoint: remote.s3Endpoint,
			region: "auto",
			bucket: remote.bucket,
			prefix: "vault-v1",
			accessKeyId: "AKIAEXAMPLESTAGE1",
			secretAccessKey: "secret-key-stage1-sync",
			forcePathStyle: true,
			allowPrivateNetworks: true,
		});
		const transportB = new WebDavSyncTransport({
			kind: "webdav",
			baseUrl: remote.davBaseUrl,
			username: "dramaticer",
			password: "dav-secret-123",
			prefix: "vault-v1",
			allowPrivateNetworks: true,
		});

		const engineA = new SyncEngine({
			store: storeA,
			mediaDir: mediaA,
			passphrase,
			transport: transportA,
			retryBaseDelayMs: 30,
			retryMaxDelayMs: 120,
			now: () => {
				clockA += 10;
				return clockA;
			},
		});
		const engineB = new SyncEngine({
			store: storeB,
			mediaDir: mediaB,
			passphrase,
			transport: transportB,
			retryBaseDelayMs: 30,
			retryMaxDelayMs: 120,
			now: () => {
				clockB += 10;
				return clockB;
			},
		});
		onTestFinished(async () => {
			await engineA.close();
			await engineB.close();
		});

		// 1. 建立初始共同基线并同步到 Peer B
		const story = storeA.createStory({ title: "雾港双端并发测试" });
		const rootFloor = storeA.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "基线开场：海雾笼罩旧码头。",
		});
		await engineA.syncNow();
		await engineB.syncNow();
		expect(storeB.getNode(rootFloor.id)?.raw).toBe(
			"基线开场：海雾笼罩旧码头。",
		);

		// 2. 双端离线并发分叉 + 媒体块 + 同槽 (node_id, target) 冲突修改 + 角色资产 LWW
		let parentA = rootFloor.id;
		let parentB = rootFloor.id;
		for (let i = 1; i <= 5; i += 1) {
			const nA = storeA.appendNode({
				storyId: story.id,
				parentId: parentA,
				role: i % 2 === 1 ? "user" : "assistant",
				raw: `PeerA 离线分支第 ${i} 楼 SECRET_PROSE_MARKER_A_${i}`,
			});
			parentA = nA.id;

			const nB = storeB.appendNode({
				storyId: story.id,
				parentId: parentB,
				role: i % 2 === 1 ? "user" : "assistant",
				raw: `PeerB 离线分支第 ${i} 楼 SECRET_PROSE_MARKER_B_${i}`,
			});
			parentB = nB.id;
		}

		// 同槽并发改写（Peer B 时间戳更大，WS-0 max-HLC LWW 必须双端一致胜出 Peer B）
		clockA = 1_760_000_010_000;
		editState(
			storeA,
			story.id,
			rootFloor.id,
			["character", "沈青", "location"],
			"旧茶馆",
		);

		clockB = 1_760_000_020_000;
		editState(
			storeB,
			story.id,
			rootFloor.id,
			["character", "沈青", "location"],
			"钟楼码头",
		);

		// 双方各自写入 16 KiB 加密媒体块与角色档案
		const blobBytesA = randomBytes(16 * 1024);
		const blobBytesB = randomBytes(16 * 1024);
		const blobA = storeA.putMediaBlob({
			content: blobBytesA,
			mimeType: "image/png",
			kind: "attachment",
			filename: "peer-a-clue.png",
		});
		const blobB = storeB.putMediaBlob({
			content: blobBytesB,
			mimeType: "image/png",
			kind: "attachment",
			filename: "peer-b-map.png",
		});

		storeA.createCharacterProfile({
			id: "prof-shen",
			name: "沈青",
			format: "dramaticer",
			payloadJson: JSON.stringify({ role: "tea-master" }),
		});

		// 3. Peer A 推送到 S3（SigV4），同时在 Peer B 制造活跃 staging 重放窗口触发 409 静默退避
		const pushA = await engineA.push();
		expect(pushA.pushed).toBe(true);
		expect(pushA.blobsUploaded).toBe(1);

		const gen = storeB.allocateNextGeneration(story.id);
		const replayRun = storeB.createReplayRun({
			storyId: story.id,
			branchPathHash: "hash-sync-409-window",
			startNodeId: rootFloor.id,
			endNodeId: rootFloor.id,
			replayGeneration: gen,
			mode: "llm",
		});

		// Peer B 在重放期间拉取：不抛未处理 409，静默入队并进入 backoff 状态
		const blockedPullB = await engineB.pull();
		expect(blockedPullB.segmentsDeferred).toBeGreaterThanOrEqual(1);
		expect(engineB.getStatus().state).toBe("backoff");
		expect(engineB.getStatus().pendingConflictCount).toBeGreaterThanOrEqual(1);
		expect(engineB.getStatus().conflictRetryCount).toBeGreaterThanOrEqual(1);

		// 结束重放窗口，等待自动退避重试实际发起并排空队列
		const retryListed = observeNextPull(transportB);
		storeB.failReplayRun({
			runId: replayRun.id,
			failedNodeId: rootFloor.id,
			error: "aborted",
		});
		await retryListed;
		await engineB.syncNow();
		expect(engineB.getStatus().pendingConflictCount).toBe(0);

		// 4. 双方再做一次完整收尾同步，验证双端 100% 收敛
		await engineB.syncNow();
		await engineA.syncNow();
		await engineB.syncNow();

		const hashA = computeStoreConvergenceHashes(storeA, story.id);
		const hashB = computeStoreConvergenceHashes(storeB, story.id);

		expect(hashA.nodeCount).toBe(11);
		expect(hashB.nodeCount).toBe(11);
		expect(hashA.blobCount).toBe(2);
		expect(hashB.blobCount).toBe(2);
		expect(hashA.editCount).toBe(2);
		expect(hashB.editCount).toBe(2);
		expect(hashA).toEqual(hashB);

		// 验证同槽 LWW 在双端台账快照均收敛为 "钟楼码头"
		const snapA = storeA.getStateSnapshot(rootFloor.id).state;
		const snapB = storeB.getStateSnapshot(rootFloor.id).state;
		expect(snapA).toEqual(snapB);
		expect(JSON.stringify(snapA)).toContain("钟楼码头");
		expect(
			Buffer.compare(storeA.readMediaBlobContent(blobB.id), blobBytesB),
		).toBe(0);
		expect(
			Buffer.compare(storeB.readMediaBlobContent(blobA.id), blobBytesA),
		).toBe(0);

		// 验证远端双协议真实鉴权与零知识密文（绝无明文泄露）
		expect(remote.stats.s3VerifiedRequests).toBeGreaterThanOrEqual(4);
		expect(remote.stats.davVerifiedRequests).toBeGreaterThanOrEqual(4);
		for (const buf of remote.objects.values()) {
			const text = buf.toString("utf8");
			expect(text).not.toContain("SECRET_PROSE_MARKER");
			expect(text).not.toContain("钟楼码头");
			expect(text).not.toContain(passphrase);
			expect(buf.includes(blobBytesA.subarray(0, 64))).toBe(false);
			expect(buf.includes(blobBytesB.subarray(0, 64))).toBe(false);
		}
	});

	it("支持防抖自动 Push 合并高频写入，以及 syncMediaOnPull=false 下的媒体块按需懒同步", async () => {
		const remote = await startDualProtocolRemoteServer({
			davUser: "u",
			davPass: "p",
			bucket: "lazy-bucket",
			accessKeyId: "AKIALAZY",
		});

		const dirA = tempDir(".tmp-sync-lazy-a-");
		const dirB = tempDir(".tmp-sync-lazy-b-");
		const mediaA = join(dirA, "media");
		const mediaB = join(dirB, "media");
		mkdirSync(mediaA, { recursive: true });
		mkdirSync(mediaB, { recursive: true });

		const storeA = openStoreWithDriver(join(dirA, "a.db"), mediaA, "node");
		const storeB = openStoreWithDriver(join(dirB, "b.db"), mediaB, "node");
		const transportA = new WebDavSyncTransport({
			kind: "webdav",
			baseUrl: remote.davBaseUrl,
			username: "u",
			password: "p",
			allowPrivateNetworks: true,
		});
		const transportB = new WebDavSyncTransport({
			kind: "webdav",
			baseUrl: remote.davBaseUrl,
			username: "u",
			password: "p",
			allowPrivateNetworks: true,
		});

		const engineA = new SyncEngine({
			store: storeA,
			mediaDir: mediaA,
			passphrase: "lazy-sync-pass",
			transport: transportA,
			debounceMs: 60,
		});
		const engineB = new SyncEngine({
			store: storeB,
			mediaDir: mediaB,
			passphrase: "lazy-sync-pass",
			transport: transportB,
			syncMediaOnPull: false,
		});
		onTestFinished(async () => {
			await engineA.close();
			await engineB.close();
		});

		const automaticPullListed = observeNextPull(transportA);
		const story = storeA.createStory({ title: "防抖与懒同步" });
		const f1 = storeA.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "第 1 楼",
		});
		engineA.notifyLocalChange();
		storeA.appendNode({
			storyId: story.id,
			parentId: f1.id,
			role: "user",
			raw: "第 2 楼",
		});
		engineA.notifyLocalChange();
		const payload = randomBytes(4096);
		const blob = storeA.putMediaBlob({
			content: payload,
			mimeType: "image/webp",
			kind: "avatar",
			filename: "lazy-avatar.webp",
		});
		engineA.notifyLocalChange();

		await automaticPullListed;
		await engineA.syncNow();
		// 连续 3 次 notifyLocalChange 合并为 1 次分段推送
		expect(engineA.getStatus().pushedSegments).toBe(1);
		expect(engineA.getStatus().pushedBlobs).toBe(1);

		// Peer B 开启按需懒同步：拉取元数据但暂不下载磁盘媒体字节
		const pullRes = await engineB.pull();
		expect(pullRes.segmentsApplied).toBe(1);
		expect(pullRes.blobsDownloaded).toBe(0);
		expect(storeB.getMediaBlob(blob.id)).not.toBeNull();
		expect(() => storeB.readMediaBlobContent(blob.id)).toThrow();

		// 触发单块按需懒拉取后立即可读且字节一致
		expect(await engineB.ensureMediaBlob(blob.sha256)).toBe(true);
		expect(await engineB.ensureMediaBlob(blob.sha256)).toBe(false);
		expect(Buffer.compare(storeB.readMediaBlobContent(blob.id), payload)).toBe(
			0,
		);
	});

	it("LAN Peer 零外部云依赖端到端：/api/sync/config 脱敏 + /api/sync/run 双服务端自动收敛 + 独占锁 409 退避", async () => {
		const serverA = await startPeerServer("a");
		const serverB = await startPeerServer("b");

		const passphrase = "lan-peer-shared-passphrase";
		const cfgResA = await fetch(`${serverA.origin}/api/sync/config`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				enabled: false,
				passphrase,
				pollIntervalMs: 30_000,
				transport: {
					kind: "lan-peer",
					peerUrl: serverB.origin,
					token: "pair-token-xyz",
					allowPrivateNetworks: true,
				},
			}),
		});
		expect(cfgResA.status).toBe(200);
		const cfgTextA = await cfgResA.text();
		expect(cfgTextA).not.toContain(passphrase);
		expect(cfgTextA).not.toContain("pair-token-xyz");
		const parsedCfgA = JSON.parse(cfgTextA) as SyncAutoStatusResponse;
		expect(parsedCfgA.config.hasPassphrase).toBe(true);
		expect(parsedCfgA.config.transport?.kind).toBe("lan-peer");
		if (parsedCfgA.config.transport?.kind === "lan-peer") {
			expect(parsedCfgA.config.transport.hasToken).toBe(true);
		}

		const cfgResB = await fetch(`${serverB.origin}/api/sync/config`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				enabled: false,
				passphrase,
				pollIntervalMs: 30_000,
				transport: {
					kind: "lan-peer",
					peerUrl: serverB.origin,
					allowPrivateNetworks: true,
				},
			}),
		});
		expect(cfgResB.status).toBe(200);

		const storyA = serverA.store.createStory({ title: "局域网零云同步" });
		const floor1 = serverA.store.appendNode({
			storyId: storyA.id,
			parentId: null,
			role: "assistant",
			raw: "来自 A 设备的局域网首楼。",
		});

		const runA1 = await fetch(`${serverA.origin}/api/sync/run`, {
			method: "POST",
		});
		expect(runA1.status).toBe(200);
		const runA1Body = (await runA1.json()) as SyncRunResponse;
		expect(runA1Body.push.pushed).toBe(true);

		const runB1 = await fetch(`${serverB.origin}/api/sync/run`, {
			method: "POST",
		});
		expect(runB1.status).toBe(200);
		const runB1Body = (await runB1.json()) as SyncRunResponse;
		expect(runB1Body.pull.segmentsApplied).toBe(1);
		expect(serverB.store.getNode(floor1.id)?.raw).toBe(
			"来自 A 设备的局域网首楼。",
		);

		// B 端续写并推送后，在 A 端制造活跃重放窗口：POST /api/sync/run 必须静默 409 排队而非崩溃
		const floor2 = serverB.store.appendNode({
			storyId: storyA.id,
			parentId: floor1.id,
			role: "user",
			raw: "来自 B 设备的局域网续写。",
		});
		await fetch(`${serverB.origin}/api/sync/run`, { method: "POST" });

		const genA = serverA.store.allocateNextGeneration(storyA.id);
		const replayA = serverA.store.createReplayRun({
			storyId: storyA.id,
			branchPathHash: "hash-lan-409-guard",
			startNodeId: floor1.id,
			endNodeId: floor1.id,
			replayGeneration: genA,
			mode: "llm",
		});
		const deferredRunA = await fetch(`${serverA.origin}/api/sync/run`, {
			method: "POST",
		});
		expect(deferredRunA.status).toBe(200);
		const deferredBodyA = (await deferredRunA.json()) as SyncRunResponse;
		expect(deferredBodyA.pull.segmentsDeferred).toBeGreaterThanOrEqual(1);
		expect(deferredBodyA.status.state).toBe("backoff");

		serverA.store.failReplayRun({
			runId: replayA.id,
			failedNodeId: floor1.id,
			error: "aborted",
		});
		const runA2 = await fetch(`${serverA.origin}/api/sync/run`, {
			method: "POST",
		});
		expect(runA2.status).toBe(200);
		const runA2Body = (await runA2.json()) as SyncRunResponse;
		expect(runA2Body.status.pendingConflictCount).toBe(0);
		expect(serverA.store.getNode(floor2.id)?.raw).toBe(
			"来自 B 设备的局域网续写。",
		);

		// 状态接口验证累计统计
		const statusResA = await fetch(`${serverA.origin}/api/sync/status`);
		expect(statusResA.status).toBe(200);
		const statusA = (await statusResA.json()) as SyncAutoStatusResponse;
		expect(statusA.status.pushedSegments).toBeGreaterThanOrEqual(1);
		expect(statusA.status.pulledSegments).toBeGreaterThanOrEqual(1);
	});
});
