import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import { migrateLegacyDatabase } from "../../../scripts/migrate-legacy-v109.js";
import {
	CHECKPOINTS_KV_KEY,
	CasConflictError,
	type CompiledAttachmentRef,
	type CompiledPromptMessage,
	ESTIMATED_TOKENS_PER_IMAGE_ATTACHMENT,
	type LlmMessage,
	type LlmRequest,
	type LlmResult,
	type LlmStream,
	type LlmStreamingClient,
	PiLlmChannel,
	StoryStore,
	appendReversePlayerEdit,
	buildAdaptiveContinuationPrompt,
	buildPiContext,
	computePrefixZones,
	createCompiledTurnIR,
	createHistorySlotProvider,
	createTokenEstimator,
	editNodeKeepDownstream,
	evaluateGeminiContextCacheEligibility,
	exportStoryPack,
	forkStoryAtNode,
	impersonatePlayerTurn,
	importStoryPack,
	mapGenerationParamsForProtocol,
	serializeCompiledTurnIR,
} from "../src/index.js";
import {
	openSqliteDatabase,
	tryLoadSqliteVec,
} from "../src/store/sqlite-driver.js";

function must<T>(value: T | null | undefined, label = "value"): T {
	if (value === null || value === undefined) {
		throw new Error(`Expected ${label} to be defined`);
	}
	return value;
}

function makeTempDb(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	onTestFinished(() => {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 30,
		});
	});
	return join(dir, "story.sqlite");
}

function listObjects(
	db: StoryStore["extensionDb"],
	type: "table" | "trigger" | "index",
): string[] {
	return (
		db
			.prepare(
				`SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`,
			)
			.all(type) as { readonly name: string }[]
	).map((row) => row.name);
}

function columnNames(db: StoryStore["extensionDb"], table: string): string[] {
	return (
		db.prepare(`PRAGMA table_info(${table})`).all() as {
			readonly name: string;
		}[]
	).map((row) => row.name);
}

function makeFakeStreamingClient(reply: string): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const usage = {
		promptTokens: 20,
		completionTokens: 12,
		totalTokens: 32,
		reasoningTokens: 0,
		cachedTokens: 0,
	};
	const makeResult = (): LlmResult => ({
		text: reply,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake",
		usage,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	});
	const client: LlmStreamingClient = {
		complete: async (req) => {
			requests.push(req);
			return makeResult();
		},
		stream: (req): LlmStream => {
			requests.push(req);
			const chunks = [reply.slice(0, 4), reply.slice(4)];
			return {
				async *[Symbol.asyncIterator]() {
					for (const delta of chunks) {
						if (delta.length > 0) yield { type: "text_delta", delta };
					}
				},
				result: async () => makeResult(),
			};
		},
	};
	return { client, requests };
}

describe("W2-C v106 离线迁移、空库基线一致与 StoryPack 往返", () => {
	it("v105 离线迁移保留空库核心结构，且触发器拒绝跨故事绑定", () => {
		const incPath = makeTempDb("dramaticer-v106-inc-");
		const outputPath = makeTempDb("dramaticer-v106-output-");
		const freshPath = makeTempDb("dramaticer-v106-fresh-");

		const rawDb = openSqliteDatabase(incPath);
		try {
			const vec0Available = tryLoadSqliteVec(rawDb);
			applyMigrations(
				rawDb,
				buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS, { vec0Available }).slice(
					0,
					105,
				),
				{ forceIncremental: true },
			);
			rawDb
				.prepare("INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)")
				.run("s1", "旧故事", "2026-06-01T00:00:00.000Z");
		} finally {
			rawDb.close();
		}

		migrateLegacyDatabase(incPath, outputPath);
		const upgraded = StoryStore.open(outputPath);
		const fresh = StoryStore.open(freshPath);
		onTestFinished(() => {
			upgraded.close();
			fresh.close();
		});

		expect(upgraded.extensionDb.prepare("PRAGMA user_version").get()).toEqual({
			user_version: 1,
		});
		expect(columnNames(upgraded.extensionDb, "stories")).toEqual(
			columnNames(fresh.extensionDb, "stories"),
		);
		expect(columnNames(upgraded.extensionDb, "node_flags")).toEqual(
			columnNames(fresh.extensionDb, "node_flags"),
		);
		expect(columnNames(upgraded.extensionDb, "node_attachments")).toEqual(
			columnNames(fresh.extensionDb, "node_attachments"),
		);
		const upgradedTriggers = listObjects(upgraded.extensionDb, "trigger");
		const freshTriggers = listObjects(fresh.extensionDb, "trigger");
		expect(upgradedTriggers).toEqual(expect.arrayContaining(freshTriggers));
		expect(upgradedTriggers).toEqual(
			expect.arrayContaining([
				"node_flags_story_matches_node",
				"node_flags_update_story_matches_node",
				"node_attachments_story_matches_node",
				"node_attachments_update_story_matches_node",
			]),
		);
		expect(upgraded.getEditRevision("s1")).toBe(0);

		// 跨故事触发器防护：story B 不能给 story A 的节点插 node_flags 或 node_attachments
		fresh.createStory({ id: "sa", title: "A" });
		fresh.createStory({ id: "sb", title: "B" });
		const nodeA = fresh.appendNode({
			id: "na",
			storyId: "sa",
			parentId: null,
			role: "user",
			raw: "hello",
		});
		const blob = fresh.putMediaBlob({
			kind: "attachment",
			mimeType: "image/png",
			content: Uint8Array.from([137, 80, 78, 71]),
			filename: "a.png",
		});
		expect(() =>
			fresh.extensionDb
				.prepare(
					`INSERT INTO node_flags (story_id, node_id, hidden_from_prompt, branch_archived, updated_at)
					VALUES (?, ?, 1, 0, ?)`,
				)
				.run("sb", nodeA.id, "2026-06-01T00:00:00.000Z"),
		).toThrow(/story_id 必须与所在楼层一致/);
		expect(() =>
			fresh.extensionDb
				.prepare(
					`INSERT INTO node_attachments (id, story_id, node_id, media_id, kind, mime_type, filename, caption, created_at)
					VALUES ('att-bad', ?, ?, ?, 'image', 'image/png', 'a.png', '', ?)`,
				)
				.run("sb", nodeA.id, blob.id, "2026-06-01T00:00:00.000Z"),
		).toThrow(/story_id 必须与所在楼层一致/);
	});

	it("v105 离线迁移失败时清理输出并保留源库", () => {
		const dbPath = makeTempDb("dramaticer-v106-rb-");
		const outputPath = makeTempDb("dramaticer-v106-failed-");
		const raw = openSqliteDatabase(dbPath);
		try {
			const vec0Available = tryLoadSqliteVec(raw);
			applyMigrations(
				raw,
				buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS, { vec0Available }).slice(
					0,
					105,
				),
				{ forceIncremental: true },
			);
			raw
				.prepare("INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)")
				.run("s-rb", "回滚故事", "2026-06-01T00:00:00.000Z");
			raw.exec("CREATE TABLE node_flags (id INTEGER PRIMARY KEY) STRICT");
		} finally {
			raw.close();
		}
		expect(() => migrateLegacyDatabase(dbPath, outputPath)).toThrow(
			/node_flags/,
		);
		expect(existsSync(outputPath)).toBe(false);
		expect(readdirSync(dirname(outputPath))).toEqual([]);
		const reopened = openSqliteDatabase(dbPath);
		try {
			expect(reopened.prepare("PRAGMA user_version").get()).toEqual({
				user_version: 105,
			});
			expect(
				reopened.prepare("SELECT title FROM stories WHERE id = ?").get("s-rb"),
			).toEqual({ title: "回滚故事" });
		} finally {
			reopened.close();
		}
	});

	it("StoryPackDbSnapshot 与 .dramaticer.zip 完整往返保留 node_flags、node_attachments 与媒体字节", () => {
		const srcStore = StoryStore.open(makeTempDb("dramaticer-pack-src-"));
		const dstStore = StoryStore.open(makeTempDb("dramaticer-pack-dst-"));
		onTestFinished(() => {
			srcStore.close();
			dstStore.close();
		});

		srcStore.createStory({ id: "s-pack", title: "多模态打包测试" });
		const n1 = srcStore.appendNode({
			id: "n1",
			storyId: "s-pack",
			parentId: null,
			role: "user",
			raw: "看看这张地图",
		});
		const n2 = srcStore.appendNode({
			id: "n2",
			storyId: "s-pack",
			parentId: n1.id,
			role: "assistant",
			raw: "这是一张旧港口地图。",
		});
		srcStore.setNodeFlags("s-pack", n2.id, {
			hiddenFromPrompt: true,
			branchArchived: true,
		});
		const imgBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]);
		const blob = srcStore.putMediaBlob({
			kind: "attachment",
			mimeType: "image/png",
			content: imgBytes,
			filename: "harbor.png",
		});
		srcStore.addNodeAttachment({
			storyId: "s-pack",
			nodeId: n1.id,
			mediaId: blob.id,
			kind: "image",
			mimeType: "image/png",
			filename: "harbor.png",
			caption: "旧港口手绘图",
		});

		const mediaDir = mkdtempSync(join(tmpdir(), "dramaticer-pack-media-"));
		onTestFinished(() => {
			rmSync(mediaDir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			});
		});
		const exported = exportStoryPack(srcStore, "s-pack", {
			imagesMediaDir: mediaDir,
		});
		const imported = importStoryPack(dstStore, exported.zipBytes, {
			imagesMediaDir: mediaDir,
		});
		const importedHead = must(
			dstStore.getHead(imported.storyId),
			"importedHead",
		);
		const path = dstStore.getPathToNode(importedHead.id);
		expect(path).toHaveLength(2);
		const restoredN1 = must(path[0], "restoredN1");
		const restoredN2 = must(path[1], "restoredN2");

		const restoredFlags = dstStore.getNodeFlags(restoredN2.id);
		expect(restoredFlags).toMatchObject({
			hiddenFromPrompt: true,
			branchArchived: true,
		});
		const restoredAtts = dstStore.listNodeAttachments(restoredN1.id);
		expect(restoredAtts).toHaveLength(1);
		const firstAtt = must(restoredAtts[0], "firstAtt");
		expect(firstAtt).toMatchObject({
			kind: "image",
			mimeType: "image/png",
			filename: "harbor.png",
			caption: "旧港口手绘图",
		});
		const restoredBytes = dstStore.readMediaBlobContent(firstAtt.mediaId);
		expect(new Uint8Array(restoredBytes)).toEqual(imgBytes);
	});
});

describe("W2-C 子树克隆、/hide 过滤与事件溯源撤销", () => {
	it("editNodeKeepDownstream 遵守 I4、克隆后代并重映射局部数据且跳过故事级 node_id IS NULL 锁", () => {
		const store = StoryStore.open(makeTempDb("dramaticer-clone-"));
		onTestFinished(() => store.close());

		store.createStory({ id: "s1", title: "分支编辑测试" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "原始第1楼",
		});
		const n2 = store.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "原始第2楼",
			metadata: { turnKind: "normal", oocDirective: "保持悬疑" },
		});
		const n3 = store.appendNode({
			id: "n3",
			storyId: "s1",
			parentId: n2.id,
			role: "user",
			raw: "原始第3楼",
		});

		store.setNodeFlags("s1", n2.id, { hiddenFromPrompt: true });
		const blob = store.putMediaBlob({
			kind: "attachment",
			mimeType: "image/png",
			content: Uint8Array.from([1, 2, 3, 4]),
			filename: "clue.png",
		});
		store.addNodeAttachment({
			storyId: "s1",
			nodeId: n3.id,
			mediaId: blob.id,
			kind: "image",
			mimeType: "image/png",
			filename: "clue.png",
		});
		// 故事级锁（node_id IS NULL）——克隆时必须跳过，绝不复制！
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: null,
			kind: "state",
			target: JSON.stringify(["hero", "hp"]),
			value: 100,
			locked: true,
			disabled: false,
			source: "player",
		});
		// 节点级编辑（node_id 非空）——克隆时必须映射到新节点！
		store.savePlayerEdit({
			storyId: "s1",
			nodeId: n2.id,
			kind: "summary",
			target: n2.id,
			value: "玩家改写的摘要",
			locked: false,
			disabled: false,
			source: "player",
		});
		store.setSandboxStorageItem("s1", "message", `floor:${n2.id}:flag`, "yes", {
			nodeId: n2.id,
		});
		store.setSandboxStorageItem("s1", "message", "bare-note", "hello", {
			nodeId: n3.id,
		});
		store.setStoryValue("s1", CHECKPOINTS_KV_KEY, {
			[n2.id]: { label: "关键拐点", createdAt: "2026-06-01T00:00:00.000Z" },
		});

		const result = editNodeKeepDownstream(store, {
			storyId: "s1",
			nodeId: n1.id,
			raw: "改写后的第1楼",
		});

		expect(result.clonedNodeCount).toBe(2);
		expect(result.rootNode.id).not.toBe(n1.id);
		expect(result.rootNode.raw).toBe("改写后的第1楼");
		// I4：原楼层与原后代原文纹丝不动
		expect(store.getNode(n1.id)?.raw).toBe("原始第1楼");
		expect(store.getNode(n2.id)?.raw).toBe("原始第2楼");
		expect(store.getNode(n3.id)?.raw).toBe("原始第3楼");

		const newN2Id = must(result.remappedNodeIds[n2.id], "newN2Id");
		const newN3Id = must(result.remappedNodeIds[n3.id], "newN3Id");
		expect(result.headNode.id).toBe(newN3Id);
		expect(store.getNodeMetadata(newN2Id)?.oocDirective).toBe("保持悬疑");
		expect(store.getNodeFlags(newN2Id)?.hiddenFromPrompt).toBe(true);
		expect(store.listNodeAttachments(newN3Id)).toHaveLength(1);
		expect(store.listNodeAttachments(newN3Id)[0]?.mediaId).toBe(blob.id);

		const allEdits = store.listPlayerEdits("s1");
		const storyLevelLocks = allEdits.filter((e) => e.nodeId === null);
		expect(storyLevelLocks).toHaveLength(1);
		const clonedSummaryEdit = allEdits.find((e) => e.nodeId === newN2Id);
		expect(clonedSummaryEdit).toMatchObject({
			kind: "summary",
			target: newN2Id,
			value: "玩家改写的摘要",
		});

		const msgStorage = store.listSandboxStorage("s1", "message");
		expect(msgStorage.find((item) => item.nodeId === newN2Id)?.key).toBe(
			`floor:${newN2Id}:flag`,
		);
		expect(msgStorage.find((item) => item.nodeId === newN3Id)?.key).toBe(
			`${newN3Id}:bare-note`,
		);

		const checkpoints = store.getStoryValue("s1", CHECKPOINTS_KV_KEY) as Record<
			string,
			{ label: string }
		>;
		expect(checkpoints[n2.id]?.label).toBe("关键拐点");
		expect(checkpoints[newN2Id]?.label).toBe("关键拐点");

		// forkStoryAtNode 复用共享重映射并保留路径上的 flags / attachments
		const forked = forkStoryAtNode(store, {
			storyId: "s1",
			nodeId: newN3Id,
		});
		const forkedHead = must(store.getHead(forked.story.id), "forkedHead");
		const forkedPath = store.getPathToNode(forkedHead.id);
		expect(forkedPath).toHaveLength(3);
		expect(
			store.getNodeFlags(must(forkedPath[1], "forkedPath[1]").id)
				?.hiddenFromPrompt,
		).toBe(true);
		expect(
			store.listNodeAttachments(must(forkedPath[2], "forkedPath[2]").id),
		).toHaveLength(1);
	});

	it("/hide 标记的楼层从 historyBlocks 中剔除、计 0 token，且使 packKey 变化", async () => {
		const store = StoryStore.open(makeTempDb("dramaticer-hide-"));
		onTestFinished(() => store.close());

		store.createStory({ id: "s-hide", title: "隐藏楼层测试" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s-hide",
			parentId: null,
			role: "user",
			raw: "可见第一楼",
		});
		const n2 = store.appendNode({
			id: "n2",
			storyId: "s-hide",
			parentId: n1.id,
			role: "assistant",
			raw: "将被隐藏的秘密楼层内容",
		});
		const n3 = store.appendNode({
			id: "n3",
			storyId: "s-hide",
			parentId: n2.id,
			role: "user",
			raw: "可见第三楼",
		});

		const provider = createHistorySlotProvider(store);
		const keyBefore = provider.packKey;
		const before = await provider.provide({
			storyId: "s-hide",
			nodeId: n3.id,
			slot: "history",
			switches: {},
			state: undefined,
			budgetTokens: 4000,
		});
		expect(before?.historyBlocks?.length).toBe(3);

		const headRevBefore = store.getHeadState("s-hide").headRevision;
		const flagRes = store.setNodeFlags("s-hide", n2.id, {
			hiddenFromPrompt: true,
		});
		expect(flagRes.editRevision).toBe(1);
		expect(store.getHeadState("s-hide").headRevision).toBe(headRevBefore);

		const keyAfter = provider.packKey;
		expect(keyAfter).not.toBe(keyBefore);
		const after = await provider.provide({
			storyId: "s-hide",
			nodeId: n3.id,
			slot: "history",
			switches: {},
			state: undefined,
			budgetTokens: 4000,
		});
		const estimator = createTokenEstimator();
		const totalTokens = (
			blocks: NonNullable<typeof before>["historyBlocks"],
		): number =>
			(blocks ?? []).reduce((sum, b) => sum + estimator(b.content), 0);
		expect(after?.historyBlocks?.length).toBe(2);
		expect(
			after?.historyBlocks?.some((b) => b.content.includes("秘密楼层")),
		).toBe(false);
		expect(totalTokens(after?.historyBlocks)).toBeLessThan(
			totalTokens(before?.historyBlocks),
		);
	});

	it("D17 appendReversePlayerEdit 带 editRevision CAS：匹配成功、过期抛 409、绝不 UPDATE/DELETE player_edits", () => {
		const store = StoryStore.open(makeTempDb("dramaticer-undo-"));
		onTestFinished(() => store.close());

		store.createStory({ id: "s-undo", title: "撤销测试" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s-undo",
			parentId: null,
			role: "user",
			raw: "开场",
		});
		const headRevBefore = store.getHeadState("s-undo").headRevision;
		expect(store.getEditRevision("s-undo")).toBe(0);

		store.savePlayerEdit({
			storyId: "s-undo",
			nodeId: n1.id,
			kind: "state",
			target: JSON.stringify(["hero", "gold"]),
			value: 50,
			locked: true,
			disabled: false,
			source: "player",
		});
		expect(store.getEditRevision("s-undo")).toBe(1);
		store.savePlayerEdit({
			storyId: "s-undo",
			nodeId: n1.id,
			kind: "state",
			target: JSON.stringify(["hero", "gold"]),
			value: 99,
			locked: false,
			disabled: false,
			source: "player",
		});
		expect(store.getEditRevision("s-undo")).toBe(2);
		expect(store.getHeadState("s-undo").headRevision).toBe(headRevBefore);

		// 过期 editRevision -> CasConflictError
		expect(() =>
			appendReversePlayerEdit(store, {
				storyId: "s-undo",
				expectedEditRevision: 1,
			}),
		).toThrow(CasConflictError);

		// 正确 editRevision -> 追加补偿行，恢复到 50 + locked=true
		const undone = appendReversePlayerEdit(store, {
			storyId: "s-undo",
			expectedEditRevision: 2,
		});
		expect(undone.editRevision).toBe(3);
		expect(undone.reverseEdit.source).toBe("restore");
		expect(undone.reverseEdit.value).toBe(50);
		expect(undone.reverseEdit.locked).toBe(true);
		expect(store.getHeadState("s-undo").headRevision).toBe(headRevBefore);

		// 原始 2 条记录完好无损，总计 3 条（只增不改）
		const rows = store.listPlayerEdits("s-undo");
		expect(rows).toHaveLength(3);
		expect(rows[0]?.value).toBe(50);
		expect(rows[1]?.value).toBe(99);
		expect(rows[2]?.value).toBe(50);
	});

	it("impersonatePlayerTurn 流式代写玩家草稿、跳过隐藏楼层且不写入任何楼层", async () => {
		const store = StoryStore.open(makeTempDb("dramaticer-impersonate-"));
		onTestFinished(() => store.close());

		store.createStory({ id: "s-imp", title: "代笔测试" });
		store.updateStorySettings("s-imp", { persona: "谨慎的侦探林默" });
		const n1 = store.appendNode({
			id: "n1",
			storyId: "s-imp",
			parentId: null,
			role: "assistant",
			raw: "雨夜的门铃忽然响了。",
		});
		const n2 = store.appendNode({
			id: "n2",
			storyId: "s-imp",
			parentId: n1.id,
			role: "user",
			raw: "这条隐藏楼层不能进代笔上下文",
		});
		store.setNodeFlags("s-imp", n2.id, { hiddenFromPrompt: true });

		const { client, requests } = makeFakeStreamingClient(
			"我按住腰间的手电，隔着猫眼向外张望。",
		);
		const deltas: string[] = [];
		const res = await impersonatePlayerTurn({
			store,
			client,
			storyId: "s-imp",
			draftHint: "谨慎查看门外",
			onTextDelta: (d) => deltas.push(d),
		});

		expect(res.text).toBe("我按住腰间的手电，隔着猫眼向外张望。");
		expect(deltas.join("")).toBe(res.text);
		expect(store.listStoryNodes("s-imp")).toHaveLength(2);
		const sentText = must(requests[0], "requests[0]")
			.messages.map((m) => m.content)
			.join("\n");
		expect(sentText).toContain("谨慎的侦探林默");
		expect(sentText).not.toContain("隐藏楼层");
	});
});

describe("W2-C G4 多模态前缀哈希、GenerationParams 白名单与 PiLlmChannel 429 轮换", () => {
	it("CompiledTurnIR 与 breakpoints 前缀哈希随附件 mediaId/sha256 变化，且保持 content 为 string", () => {
		const attA: CompiledAttachmentRef = {
			mediaId: "m-1",
			sha256: "aaaa1111",
			mimeType: "image/png",
			filename: "map-a.png",
		};
		const attB: CompiledAttachmentRef = {
			mediaId: "m-2",
			sha256: "bbbb2222",
			mimeType: "image/png",
			filename: "map-b.png",
		};
		const longSystem = "系统设定".repeat(9000);
		const baseMessages: CompiledPromptMessage[] = [
			{ role: "system", content: longSystem },
			{ role: "user", content: "观察这张图", attachments: [attA] },
		];
		const altMessages: CompiledPromptMessage[] = [
			{ role: "system", content: longSystem },
			{ role: "user", content: "观察这张图", attachments: [attB] },
		];

		const irA = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "世界设定" }],
			historyBlocks: [
				{
					kind: "floor",
					role: "user",
					nodeId: "n1",
					content: "观察这张图",
					attachments: [attA],
				},
			],
			hotSuffix: [],
			assistantPrefill: null,
			cache: {
				zoneTokens: {
					coldPrefix: 10,
					chapterArchives: 0,
					historyBlocks: 10,
					hotSuffix: 0,
					contract: 0,
				},
			},
		});
		const serializedA = serializeCompiledTurnIR(irA);
		const userMsgA = serializedA.find((m) => m.role === "user");
		expect(typeof userMsgA?.content).toBe("string");
		expect(userMsgA).toMatchObject({ attachments: [attA] });

		const zonesA = computePrefixZones(baseMessages, [], []);
		const zonesB = computePrefixZones(altMessages, [], []);
		expect(zonesA.coldHash).not.toBe(zonesB.coldHash);

		const bp = {
			bp1MessageIndex: 0,
			bp2MessageIndex: null,
			bp3MessageIndex: 1,
		};
		const gemA = evaluateGeminiContextCacheEligibility({
			api: "google-generative-ai",
			messages: baseMessages,
			breakpoints: bp,
		});
		const gemB = evaluateGeminiContextCacheEligibility({
			api: "google-generative-ai",
			messages: altMessages,
			breakpoints: bp,
		});
		const gemNoAtt = evaluateGeminiContextCacheEligibility({
			api: "google-generative-ai",
			messages: [
				{ role: "system", content: longSystem },
				{ role: "user", content: "观察这张图" },
			],
			breakpoints: bp,
		});
		expect(gemA.eligible).toBe(true);
		expect(gemB.eligible).toBe(true);
		expect(gemA.prefixHash).not.toBeNull();
		expect(gemA.prefixHash).not.toBe(gemB.prefixHash);
		expect(gemA.estimatedTokens - gemNoAtt.estimatedTokens).toBe(
			ESTIMATED_TOKENS_PER_IMAGE_ATTACHMENT,
		);
	});

	it("buildPiContext 正确编码多模态图片并在非视觉/缺字节时降级为 [附件: <filename>]", () => {
		const att: CompiledAttachmentRef = {
			mediaId: "m-img",
			sha256: "abc",
			mimeType: "image/png",
			filename: "scene.png",
		};
		const fakeModel = {
			id: "m",
			name: "m",
			api: "openai-completions" as const,
			provider: "test",
			baseUrl: "http://127.0.0.1:9",
			input: ["text", "image"] as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			reasoning: false,
			contextWindow: 8192,
			maxTokens: 1024,
		};
		const msgs: LlmMessage[] = [
			{ role: "user", content: "这是场景图", attachments: [att] },
		];

		const visionCtx = buildPiContext(msgs, undefined, fakeModel, undefined, {
			supportsVision: true,
			resolveMediaBlob: (id) =>
				id === "m-img" ? Uint8Array.from([1, 2, 3, 4]) : null,
		});
		const firstMsg = must(visionCtx.messages[0], "visionCtx.messages[0]");
		expect(Array.isArray(firstMsg.content)).toBe(true);
		const parts = firstMsg.content as {
			type: string;
			data?: string;
			mimeType?: string;
		}[];
		expect(parts[1]).toEqual({
			type: "image",
			data: Buffer.from([1, 2, 3, 4]).toString("base64"),
			mimeType: "image/png",
		});

		const downgradedCtx = buildPiContext(
			msgs,
			undefined,
			fakeModel,
			undefined,
			{
				supportsVision: false,
				resolveMediaBlob: () => Uint8Array.from([1, 2, 3, 4]),
			},
		);
		expect(downgradedCtx.messages[0]?.content).toBe(
			"这是场景图\n[附件: scene.png]",
		);
	});

	it("GenerationParams 协议白名单、无状态 openai-responses、续写语言自适应与多密钥 429 自动轮换", async () => {
		const openaiRes = mapGenerationParamsForProtocol(
			"openai-responses",
			"http://127.0.0.1:9",
			{
				topP: 0.9,
				topK: 40,
				minP: 0.05,
				frequencyPenalty: 0.2,
				stopStrings: ["END"],
			},
		);
		expect(openaiRes.samplingParams.top_p).toBe(0.9);
		expect(openaiRes.droppedParams).toEqual(
			expect.arrayContaining([
				"topK",
				"minP",
				"frequencyPenalty",
				"stopStrings",
			]),
		);

		const anthRes = mapGenerationParamsForProtocol(
			"anthropic-messages",
			"http://127.0.0.1:9",
			{
				topP: 0.85,
				topK: 32,
				presencePenalty: 0.5,
				seed: 7,
				stopStrings: ["</turn>"],
				thinkingBudgetTokens: 2048,
			},
		);
		expect(anthRes.payloadPatch.stop_sequences).toEqual(["</turn>"]);
		expect(anthRes.thinkingBudgetTokens).toBe(2048);
		expect(anthRes.droppedParams).toEqual(
			expect.arrayContaining(["presencePenalty", "seed"]),
		);

		expect(buildAdaptiveContinuationPrompt("The rain poured down.")).toContain(
			"Continue directly",
		);
		expect(buildAdaptiveContinuationPrompt("雨声敲打着窗棂")).toContain(
			"接着上面的内容",
		);

		// 多密钥 429 自动轮换 + extraBody + 无状态 openai-responses 剥离 previous_response_id + droppedParams 回传
		const seenAuths: string[] = [];
		const seenPayloads: Record<string, unknown>[] = [];
		const fakeFetch: typeof globalThis.fetch = async (_input, init) => {
			const headers = new Headers(init?.headers);
			seenAuths.push(headers.get("authorization") ?? "");
			const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<
				string,
				unknown
			>;
			seenPayloads.push(parsed);
			if (seenAuths.length === 1) {
				return new Response(
					JSON.stringify({ error: { message: "rate limit" } }),
					{
						status: 429,
						headers: { "content-type": "application/json" },
					},
				);
			}
			const sse = [
				`data: ${JSON.stringify({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } })}`,
				`data: ${JSON.stringify({ type: "response.content_part.added", item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: "" } })}`,
				`data: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "ok!" })}`,
				`data: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok!" }] } })}`,
				`data: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", model: "gpt-test", status: "completed", output: [{ type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "ok!" }] }], usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } })}`,
				"",
			].join("\n\n");
			return new Response(sse, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		};

		const channel = new PiLlmChannel({
			id: "ch-rot",
			api: "openai-responses",
			baseUrl: "http://127.0.0.1:9999/v1",
			apiKey: "key-1",
			apiKeyEnvs: ["ROT_KEY_2"],
			env: { ROT_KEY_2: "key-2" },
			headers: { "x-custom-trace": "w2c" },
			extraBody: { previous_response_id: "should-be-stripped", user: "u1" },
			requestsPerMinute: 0,
			maxRetries: 0,
			retryBaseDelayMs: 0,
			timeoutMs: 5_000,
			fetch: fakeFetch,
		});

		const stream = channel.stream({
			model: {
				id: "gpt-test",
				contextWindow: 16_000,
				maxTokens: 256,
				reasoning: false,
			},
			messages: [{ role: "user", content: "hi" }],
			topK: 40,
			topP: 0.9,
		});
		for await (const _ev of stream) {
			// drain stream
		}
		const finalRes = await stream.result();
		expect(seenAuths).toEqual(["Bearer key-1", "Bearer key-2"]);
		expect(channel.activeKeyIndex).toBe(1);
		expect(seenPayloads[1]?.previous_response_id).toBeUndefined();
		expect(seenPayloads[1]?.store).toBe(false);
		expect(seenPayloads[1]?.user).toBe("u1");
		expect(finalRes.droppedParams).toContain("topK");
		expect(finalRes.text).toBe("ok!");
	});
});
