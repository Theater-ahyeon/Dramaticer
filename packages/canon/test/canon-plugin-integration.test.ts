import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	StoryPluginAssembler,
	type StoryStore,
	assembleContext,
	createDefaultContextTemplate,
	createEventStream,
	emptyHostExtensions,
	exportStoryPack,
	importStoryPack,
	readDirectionView,
	replayBackgroundFromNode,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import {
	CANON_PACKAGE_FORMAT,
	CANON_PACKAGE_VERSION,
	type CanonDirectionView,
	type CanonPackage,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	canonStore,
	createCanonStoryPackSectionCodec,
	importCanonPackage,
	resolveCanonCursor,
	startCanonStory,
	withCanonHostExtensions,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

function samplePackage(): CanonPackage {
	return {
		format: CANON_PACKAGE_FORMAT,
		version: CANON_PACKAGE_VERSION,
		exportedAt: "2026-12-05T00:00:00.000Z",
		book: {
			title: "集成测试原著",
			filename: "integration.txt",
			encoding: "utf-8",
			charCount: 300,
			chapterCount: 3,
			hasText: true,
		},
		chapters: [1, 2, 3].map((ordinal) => ({
			ordinal,
			volumeTitle: null,
			title: `第${ordinal}章`,
			kind: "chapter" as const,
			charCount: 100,
			paragraphCount: 1,
			paragraphs: [`第${ordinal}章原文段落。`],
		})),
		entities: [
			{
				name: "少年",
				aliases: [],
				kind: "人物",
				lead: "山门弟子。",
				base: "第1章 少年站在山门外。",
				baseEntries: [{ chapterOrdinal: 1, text: "少年站在山门外。" }],
				firstChapterOrdinal: 1,
				lastChapterOrdinal: 1,
			},
			{
				name: "守门人",
				aliases: [],
				kind: "人物",
				lead: "山门守卫。",
				base: "第1章 守门人放少年进山。",
				baseEntries: [{ chapterOrdinal: 1, text: "守门人放少年进山。" }],
				firstChapterOrdinal: 1,
				lastChapterOrdinal: 1,
			},
		],
		events: [
			{
				chapterOrdinal: 1,
				seq: 1,
				title: "雨夜入门",
				summary: "守门人在雨夜放少年进山。",
				digest: "雨夜敲门，守门人开山门。",
				participants: ["少年", "守门人"],
				location: "山门",
				timeText: "雨夜",
				paragraphStart: 1,
				paragraphEnd: 1,
				isInterlude: false,
				timelineOrder: 1,
				isTurningPoint: false,
			},
			{
				chapterOrdinal: 2,
				seq: 1,
				title: "石阶试剑",
				summary: "少年在石阶前拔剑试招。",
				digest: "少年练剑。",
				participants: ["少年"],
				location: "石阶",
				timeText: "清晨",
				paragraphStart: 1,
				paragraphEnd: 1,
				isInterlude: false,
				timelineOrder: 2,
				isTurningPoint: true,
			},
			{
				chapterOrdinal: 3,
				seq: 1,
				title: "山巅约定",
				summary: "两人在山巅立下约定。",
				digest: "山巅相约。",
				participants: ["少年", "守门人"],
				location: "山巅",
				timeText: "黄昏",
				paragraphStart: 1,
				paragraphEnd: 1,
				isInterlude: false,
				timelineOrder: 3,
				isTurningPoint: false,
			},
		],
		voices: [],
		facts: [],
	};
}

function makeStreamingClient(replies: readonly string[]): LlmStreamingClient {
	let idx = 0;
	const makeResult = (text: string): LlmResult => ({
		text,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: {
			promptTokens: 10,
			completionTokens: 10,
			totalTokens: 20,
			reasoningTokens: null,
			cachedTokens: null,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: null,
	});
	return {
		async complete(_request: LlmRequest) {
			const text = replies[Math.min(idx++, replies.length - 1)] ?? "";
			return makeResult(text);
		},
		stream(request: LlmRequest) {
			return createEventStream(async (emit) => {
				const result = await this.complete(request);
				emit({ type: "text_delta", delta: result.text });
				return result;
			});
		},
	};
}

function startSampleCanonStory(
	store: StoryStore,
	bookId: string,
): { readonly storyId: string; readonly headId: string } {
	const story = store.createStory({ title: "原著协作集成测试" });
	const first = canonStore(store).listCanonEvents(bookId)[0];
	if (first === undefined) throw new Error("合成原著缺少开局事件");
	const started = startCanonStory(store, {
		storyId: story.id,
		bookId,
		startEventId: first.id,
		identity: { kind: "custom", name: "旅人", persona: "山外行客。" },
	});
	return { storyId: story.id, headId: started.openingNode.id };
}

describe("native.canon 插件总线与宿主协作集成", () => {
	it("开关 native.canon 停用时保留原著库数据（retain），重新启用后无损恢复", async () => {
		const { store } = openTempStore();
		const bookId = importCanonPackage(store, samplePackage()).book.id;
		const { storyId, headId } = startSampleCanonStory(store, bookId);
		const userNode = store.appendNode({
			storyId,
			parentId: headId,
			role: "user",
			raw: "我走上山门台阶。",
		});

		const assembler = new StoryPluginAssembler();
		const extensions = withCanonHostExtensions(emptyHostExtensions());

		// 1. 默认启用：原著槽位、后台任务、走向贡献、回合钩子全部装配
		const enabledScope = await assembler.assemble({
			store,
			storyId,
			characterPrompt: null,
			extensions,
		});
		expect(enabledScope.backgroundRegistry.has("canon_extract")).toBe(true);
		expect(enabledScope.backgroundRegistry.has("canon_compile")).toBe(true);
		expect(enabledScope.directionContributors.map((c) => c.id)).toContain(
			"native.canon",
		);
		expect(enabledScope.turnCommitHooks.map((h) => h.pluginId)).toContain(
			"native.canon",
		);
		const beforeCtx = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 20_000,
			storyId,
			nodeId: userNode.id,
			providers: enabledScope.providers,
		});
		expect(beforeCtx.messages.map((m) => m.content).join("\n")).toContain(
			"【原著窗口】",
		);
		await enabledScope.dispose();

		// 2. 关闭 native.canon：扩展能力卸载，但 story_canon 与 canon_cursors 仍保留（retain）
		const toggledOff = updateStoryPluginScope(store, storyId, {
			switches: { "native.canon": false },
		});
		expect(toggledOff.ok).toBe(true);
		const disabledScope = await assembler.assemble({
			store,
			storyId,
			characterPrompt: null,
			extensions,
		});
		expect(disabledScope.backgroundRegistry.has("canon_extract")).toBe(false);
		expect(disabledScope.backgroundRegistry.has("canon_compile")).toBe(false);
		expect(disabledScope.directionContributors).toHaveLength(0);
		expect(disabledScope.turnCommitHooks).toHaveLength(0);
		const offCtx = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 20_000,
			storyId,
			nodeId: userNode.id,
			providers: disabledScope.providers,
		});
		expect(offCtx.messages.map((m) => m.content).join("\n")).not.toContain(
			"【原著窗口】",
		);
		expect(canonStore(store).getStoryCanonBinding(storyId)?.bookId).toBe(
			bookId,
		);
		expect(
			canonStore(store).getCanonCursor(storyId, headId)?.eventOrdinal,
		).toBe(1);
		await disabledScope.dispose();

		// 3. 重新启用 native.canon：原著绑定与游标原样恢复进入上下文
		const toggledOn = updateStoryPluginScope(store, storyId, {
			switches: { "native.canon": true },
		});
		expect(toggledOn.ok).toBe(true);
		const restoredScope = await assembler.assemble({
			store,
			storyId,
			characterPrompt: null,
			extensions,
		});
		expect(restoredScope.backgroundRegistry.has("canon_extract")).toBe(true);
		expect(restoredScope.directionContributors.map((c) => c.id)).toContain(
			"native.canon",
		);
		const restoredCtx = await assembleContext({
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			budgetTokens: 20_000,
			storyId,
			nodeId: userNode.id,
			providers: restoredScope.providers,
		});
		expect(restoredCtx.messages.map((m) => m.content).join("\n")).toContain(
			"雨夜入门",
		);
		await restoredScope.dispose();
	});

	it(".dramaticer.zip 通过 StoryPackSectionCodec 无损往返 storyCanon 与 canonCursors", () => {
		const { store } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-canon-pack-src-");
		const dstMediaDir = makeTempDir(".tmp-canon-pack-dst-");

		const pkg = samplePackage();
		const srcBook = importCanonPackage(store, pkg).book;
		const { storyId: srcStoryId, headId: srcHeadId } = startSampleCanonStory(
			store,
			srcBook.id,
		);
		const sections = withCanonHostExtensions(
			emptyHostExtensions(),
		).storyPackSections;

		const exported = exportStoryPack(store, srcStoryId, {
			imagesMediaDir: srcMediaDir,
			sections,
		});
		const outcome = importStoryPack(store, exported.zipBytes, {
			imagesMediaDir: dstMediaDir,
			sections,
		});

		expect(outcome.storyId).not.toBe(srcStoryId);
		const importedBinding = canonStore(store).getStoryCanonBinding(
			outcome.storyId,
		);
		expect(importedBinding).not.toBeNull();
		expect(importedBinding?.bookId).toBe(srcBook.id);
		expect(importedBinding?.playerEntityName).toBe("旅人");

		const importedHead = store.getHead(outcome.storyId);
		expect(importedHead).not.toBeNull();
		expect(importedHead?.id).not.toBe(srcHeadId);
		const importedCursor = canonStore(store).getCanonCursor(
			outcome.storyId,
			importedHead?.id ?? "",
		);
		expect(importedCursor?.eventOrdinal).toBe(1);
		expect(importedCursor?.chapterOrdinal).toBe(1);
	});

	it("跨库导入 .dramaticer.zip 时若目标库缺少对应原著与事件，优雅跳过 story_canon 与 canon_cursors 且不触发 FK 崩溃", () => {
		const { store: db1 } = openTempStore();
		const { store: freshDb2 } = openTempStore();
		const { store: otherBookDb3 } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-canon-cross-src-");
		const dstMediaDir2 = makeTempDir(".tmp-canon-cross-dst2-");
		const dstMediaDir3 = makeTempDir(".tmp-canon-cross-dst3-");

		const srcBook = importCanonPackage(db1, samplePackage()).book;
		const { storyId: srcStoryId, headId: srcHeadId } = startSampleCanonStory(
			db1,
			srcBook.id,
		);
		db1.appendNode({
			storyId: srcStoryId,
			parentId: srcHeadId,
			role: "user",
			raw: "跨库测试用户输入。",
		});

		const sections = withCanonHostExtensions(
			emptyHostExtensions(),
		).storyPackSections;
		const exported = exportStoryPack(db1, srcStoryId, {
			imagesMediaDir: srcMediaDir,
			sections,
		});

		// 1. 全新空目标库（无任何 canon_books / canon_events）
		const importedFresh = importStoryPack(freshDb2, exported.zipBytes, {
			imagesMediaDir: dstMediaDir2,
			sections,
		});
		expect(importedFresh.storyId).not.toBe(srcStoryId);
		expect(freshDb2.listStoryNodes(importedFresh.storyId)).toHaveLength(2);
		expect(
			canonStore(freshDb2).getStoryCanonBinding(importedFresh.storyId),
		).toBeNull();
		expect(
			canonStore(freshDb2).listCanonCursors(importedFresh.storyId),
		).toHaveLength(0);

		// 2. 目标库存在另一本自增 event_id=1 碰撞的原著，也不应误绑或触发 FK 崩溃
		importCanonPackage(otherBookDb3, samplePackage());
		const importedOther = importStoryPack(otherBookDb3, exported.zipBytes, {
			imagesMediaDir: dstMediaDir3,
			sections,
		});
		expect(otherBookDb3.listStoryNodes(importedOther.storyId)).toHaveLength(2);
		expect(
			canonStore(otherBookDb3).getStoryCanonBinding(importedOther.storyId),
		).toBeNull();
		expect(
			canonStore(otherBookDb3).listCanonCursors(importedOther.storyId),
		).toHaveLength(0);

		// 3. 缺省 start_event_id / 缺失 cursor.event_id / 未知列名均优雅跳过并过滤
		const codec = createCanonStoryPackSectionCodec();
		const missingEventStory = otherBookDb3.createStory({ title: "边界测试" });
		const node = otherBookDb3.appendNode({
			storyId: missingEventStory.id,
			parentId: null,
			role: "assistant",
			raw: "开局",
		});
		const otherBooks = canonStore(otherBookDb3).listCanonBooks();
		const otherBook = otherBooks[0];
		if (otherBook === undefined) throw new Error("缺少测试原著");
		const otherEvents = canonStore(otherBookDb3).listCanonEvents(otherBook.id);
		const firstEvent = otherEvents[0];
		if (firstEvent === undefined) throw new Error("缺少测试事件");

		expect(() =>
			codec.importSection({
				db: otherBookDb3.extensionDb,
				storyId: missingEventStory.id,
				worldData: {
					storyCanon: {
						book_id: otherBook.id,
						start_event_id: firstEvent.id,
						start_chapter_ordinal: 1,
						identity_kind: "custom",
						player_entity_name: "旅人",
						player_page: null,
						allow_full_book_spoilers: 0,
						window_mode: "summary_voice",
						pending_advance: 0,
						created_at: "2026-12-05T00:00:00.000Z",
						unknown_evil_col: "ignored",
					},
					canonCursors: [
						{
							node_id: "old-n1",
							event_id: 999_999,
							event_ordinal: 1,
							chapter_ordinal: 1,
							from_here: 0,
							created_at: "2026-12-05T00:00:00.000Z",
						},
						{
							node_id: "old-n1",
							event_id: firstEvent.id,
							event_ordinal: 1,
							chapter_ordinal: 1,
							from_here: 0,
							created_at: "2026-12-05T00:00:00.000Z",
							unknown_cursor_col: "ignored",
						},
					],
				},
				files: new Map(),
				nodeIdMap: new Map([["old-n1", node.id]]),
				entityIdMap: new Map(),
			}),
		).not.toThrow();
		expect(
			canonStore(otherBookDb3).getStoryCanonBinding(missingEventStory.id)
				?.bookId,
		).toBe(otherBook.id);
		expect(
			canonStore(otherBookDb3).listCanonCursors(missingEventStory.id),
		).toHaveLength(1);
	});

	it("G5 ACID：onFloorCommit 抛出异常时整个楼层写入与事务前序变更全部回滚", async () => {
		const { store } = openTempStore();
		const bookId = importCanonPackage(store, samplePackage()).book.id;
		const { storyId, headId } = startSampleCanonStory(store, bookId);
		canonStore(store).updateStoryCanonSettings(storyId, { pendingAdvance: 2 });

		const assembler = new StoryPluginAssembler();
		const extensions = withCanonHostExtensions(emptyHostExtensions());
		const scope = await assembler.assemble({
			store,
			storyId,
			characterPrompt: null,
			extensions,
		});

		const client = makeStreamingClient(["这一段正文不会提交成功。"]);
		await expect(
			runChatTurn({
				store,
				client,
				storyId,
				userText: "我推开山门。",
				template: createDefaultContextTemplate({
					structuredOutput: "text-tags",
				}),
				providers: scope.providers,
				turnCommitHooks: [
					...scope.turnCommitHooks,
					{
						pluginId: "test.boom",
						onFloorCommit() {
							throw new Error("模拟提交钩子失败");
						},
					},
				],
				budgetTokens: 20_000,
				structuredOutput: "text-tags",
			}),
		).rejects.toThrow("模拟提交钩子失败");
		await scope.dispose();

		// 同一 UoW 内的助手楼层写入与 native.canon.onFloorCommit（清除 pendingAdvance）必须全部原子回滚
		const currentHead = store.getHead(storyId);
		expect(currentHead?.role).toBe("user");
		expect(currentHead?.parentId).toBe(headId);
		expect(store.listStoryNodes(storyId)).toHaveLength(2);
		expect(
			canonStore(store).getStoryCanonBinding(storyId)?.pendingAdvance,
		).toBe(2);
	});

	it("DirectionView 与 Replay 通过 L0 扩展钩子协同工作", async () => {
		const { store } = openTempStore();
		const bookId = importCanonPackage(store, samplePackage()).book.id;
		const { storyId, headId } = startSampleCanonStory(store, bookId);
		const userNode = store.appendNode({
			storyId,
			parentId: headId,
			role: "user",
			raw: "我顺着石阶往上走。",
		});
		const assistantNode = store.appendNode({
			storyId,
			parentId: userNode.id,
			role: "assistant",
			raw: "少年在雨夜走入山门，石阶上传来回声。",
		});

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId,
			characterPrompt: null,
			extensions: withCanonHostExtensions(emptyHostExtensions()),
		});

		const dirView = readDirectionView(
			store,
			storyId,
			null,
			scope.directionContributors,
		);
		expect(dirView.pushDirections.some((p) => p.from === "canon")).toBe(true);
		const canonExt = dirView.extensions?.canon as
			| CanonDirectionView
			| undefined;
		expect(canonExt?.bookId).toBe(bookId);
		expect(canonExt?.eventOrdinal).toBe(1);
		expect(canonExt?.upcoming.map((u) => u.title)).toEqual([
			"石阶试剑",
			"山巅约定",
		]);

		// 通过 L0 turnCommitHooks 重放该楼层：prepareSceneObservation + flushReplayStage 应把游标推进到第 2 件
		const replayClient = makeStreamingClient([
			JSON.stringify({
				beat: "推进",
				states: [],
				present: ["少年", "守门人"],
				sceneEnds: false,
				canonCompleted: true,
			}),
			JSON.stringify({
				states: [],
				events: [],
				decisions: [],
			}),
		]);
		const replayed = await replayBackgroundFromNode({
			store,
			storyId,
			startNodeId: assistantNode.id,
			mode: "llm",
			client: replayClient,
			turnCommitHooks: scope.turnCommitHooks,
		});
		expect(replayed.status).toBe("committed");
		const resolvedAfter = resolveCanonCursor(store, storyId, assistantNode.id);
		expect(resolvedAfter?.eventOrdinal).toBe(2);
		expect(resolvedAfter?.event.title).toBe("石阶试剑");
		await scope.dispose();
	});
});
