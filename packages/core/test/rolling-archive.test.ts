import { describe, expect, it } from "vitest";
import {
	type ContextSlotProviders,
	type LlmClient,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	PENDING_CHAPTER_ARCHIVE_KV_KEY,
	ROLLING_ARCHIVES_KV_KEY,
	type StoryStore,
	computeAncestorPathHash,
	createDefaultBackgroundJobRegistry,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
	createStandardChatSlots,
	createStaticSlotProvider,
	createSummarySlotProvider,
	drainBackgroundJobs,
	prewarmRollingArchive,
	readPendingChapterArchive,
	readRollingArchives,
	readRollingRevision,
	recomputeRollingChapterArchive,
	reconcileRollingArchiveForNode,
	runChatTurn,
	writeRollingArchiveConfig,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function createTurnClient(
	promptTokensBase = 1000,
	cachedTokens = 800,
): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete() {
			throw new Error("foreground complete unused");
		},
		stream(request) {
			const turnNo = requests.length + 1;
			requests.push(request);
			const text = `第${turnNo}回：长街灯火摇曳，行人低声交谈，石阶尽头传来钟声，潮水拍打青石堤岸，商船灯笼在雾中微明。`;
			const result: LlmResult = {
				text,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-writer",
				channel: "fake-ch",
				usage: {
					promptTokens: promptTokensBase + turnNo * 20,
					completionTokens: 40,
					totalTokens: promptTokensBase + turnNo * 20 + 40,
					reasoningTokens: 0,
					cachedTokens: turnNo === 1 ? 0 : cachedTokens,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: { text, reasoning: "" },
			};
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: text });
				return result;
			});
		},
	};
	return { client, requests };
}

function createSummaryClient(label = "章摘要"): {
	readonly client: LlmClient;
	readonly calls: LlmRequest[];
} {
	const calls: LlmRequest[] = [];
	const client: LlmClient = {
		async complete(request) {
			calls.push(request);
			const text = `${label}#${calls.length}：旧楼故事摘要。`;
			return {
				text,
				reasoning: "",
				toolCalls: [],
				finishReason: "stop",
				stopReason: "stop",
				model: "fake-bg",
				channel: "fake-bg-ch",
				usage: {
					promptTokens: 200,
					completionTokens: 30,
					totalTokens: 230,
					reasoningTokens: 0,
					cachedTokens: 0,
				},
				raw: null,
				cached: false,
				attempts: 1,
				rounds: 1,
				truncation: null,
				continuation: null,
			};
		},
	};
	return { client, calls };
}

function seedStory(store: StoryStore, hMaxTokens: number): void {
	store.createStory({ id: "s1", title: "双水位滚动测试" });
	store.updateStorySettings("s1", {
		featureTier: "lite",
		sceneLogEnabled: false,
		gapPassEnabled: false,
	});
	writeRollingArchiveConfig(store, "s1", {
		enabled: true,
		hMaxTokens,
		prewarmRatio: 0.72,
		swapRatio: 0.85,
		hardCapRatio: 0.95,
		archiveSliceRatio: 0.35,
	});
	store.appendNode({
		id: "a0",
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "古镇暮色四合，灯笼初亮，石桥边停着一叶乌篷船。",
	});
	store.insertLoreEntries([
		{
			id: "lore-const-1",
			storyId: "s1",
			name: "镇规",
			content: "青石镇子时闭市，逢朔夜钟楼自鸣。",
			constant: true,
			source: "test:const",
		},
		{
			id: "lore-dyn-1",
			storyId: "s1",
			name: "码头暗流",
			content: "黑帆商船夜里卸货。",
			constant: false,
			keywords: ["码头", "黑帆"],
			source: "test:dyn",
		},
	]);
}

function buildProviders(
	store: StoryStore,
	situationRef: { current: number },
): ContextSlotProviders {
	return {
		character: createStaticSlotProvider(
			[{ role: "system", content: `${"你扮演青石镇掌灯人。".repeat(20)}` }],
			"card:掌灯人",
		),
		lore_constant: createLoreConstantSlotProvider(store),
		summary: createSummarySlotProvider(store),
		history: createHistorySlotProvider(store),
		lore_dynamic: createLoreDynamicSlotProvider(store),
		situation: {
			provide() {
				return {
					messages: [
						{
							role: "system" as const,
							content: `此刻局面版本：${situationRef.current}`,
						},
					],
					source: "situation:test",
				};
			},
		},
	};
}

describe("p0a-kernel/07：双水位块状滚动预热与路径哈希守卫", () => {
	it("70%–75% H_max 后台预热生成 pending_chapter_archive（绑定路径哈希），冷前缀字节零变化", async () => {
		const { store } = openTempStore();
		// 每轮 user + assistant 约 55–65 token；设定 hMaxTokens = 500 便于精确触发 72% (360) / 85% (425)
		seedStory(store, 500);
		const { client } = createTurnClient();
		const { client: bgClient, calls: bgCalls } = createSummaryClient("预热");
		const registry = createDefaultBackgroundJobRegistry();
		const sit = { current: 0 };
		const providers = buildProviders(store, sit);
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		let prewarmSeen = false;
		let coldHashBeforePrewarm = "";
		let coldHashAfterPrewarm = "";

		for (let i = 1; i <= 12; i += 1) {
			sit.current = i;
			const turn = await runChatTurn({
				store,
				client,
				storyId: "s1",
				userText: `第${i}轮：我沿着青石路往前走，仔细打量两侧铺面的招牌与灯影，听见巷尾传来打更声。`,
				template,
				providers,
				budgetTokens: 16_000,
				structuredOutput: "text-tags",
				model: "fake",
			});

			const pendingBefore = readPendingChapterArchive(store, "s1");
			const drain = await drainBackgroundJobs({
				store,
				registry,
				client: bgClient,
				storyId: "s1",
				kinds: ["rolling_archive"],
				gapSeconds: 5,
			});
			const pendingAfter = readPendingChapterArchive(store, "s1");

			if (!prewarmSeen && pendingAfter !== null) {
				prewarmSeen = true;
				expect(pendingBefore).toBeNull();
				expect(drain.runs.some((r) => r.kind === "rolling_archive")).toBe(true);
				expect(pendingAfter.anchorNodeId).toBe(turn.node.id);
				expect(readRollingArchives(store, "s1")).toEqual([]);
				// 校验绑定了正确的 ancestorPathHash
				const path = store.getPathToHead("s1");
				const endIdx = path.findIndex((n) => n.id === pendingAfter.endNodeId);
				expect(endIdx).toBeGreaterThanOrEqual(0);
				expect(pendingAfter.ancestorPathHash).toBe(
					computeAncestorPathHash(path.slice(0, endIdx + 1)),
				);
				// 记录当前冷前缀（含 character + lore_constant）及预热前后的冷区字节
				coldHashBeforePrewarm = turn.trace.cache.prefixZones?.coldHash ?? "";
				// 再跑一轮仍在 72%..85% 之间（短输入），冷区与 archives 保持零变更
				sit.current = i + 100;
				const checkTurn = await runChatTurn({
					store,
					client,
					storyId: "s1",
					userText: "嗯。",
					template,
					providers,
					budgetTokens: 16_000,
					structuredOutput: "text-tags",
					model: "fake",
				});
				coldHashAfterPrewarm =
					checkTurn.trace.cache.prefixZones?.coldHash ?? "";
				expect(coldHashAfterPrewarm).toBe(coldHashBeforePrewarm);
				expect(checkTurn.trace.cache.prefixZones?.archiveBlocks).toEqual([]);
				expect(checkTurn.trace.cache.prefixRebuildReason).toBeNull();
				expect(checkTurn.trace.cache.prefixStabilityRate).toBe(1);
				break;
			}
		}

		expect(prewarmSeen).toBe(true);
		expect(bgCalls.length).toBe(1);
		store.close();
	});

	it("连续 25 轮对话在 85%–90% 同步原子切换（仅 1 次前缀重建），前缀字节稳定率 >= 95%", async () => {
		const { store } = openTempStore();
		// 每轮约 65-75 tokens，25 轮累计 ~1750 tokens；hMaxTokens = 1600 -> 72%=1152(约16轮), 85%=1360(约19轮), 切出35%留~885, 至25轮<1360
		seedStory(store, 1_600);
		const { client } = createTurnClient();
		const { client: bgClient } = createSummaryClient("滚动章");
		const registry = createDefaultBackgroundJobRegistry();
		const sit = { current: 0 };
		const providers = buildProviders(store, sit);
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});

		const rates: number[] = [];
		const rebuildReasons: string[] = [];

		for (let i = 1; i <= 25; i += 1) {
			sit.current = i;
			const userText =
				i % 3 === 0
					? `第${i}轮：走向码头查看黑帆商船动态并记下暗号与泊位编号，留意守夜人巡逻动静。`
					: `第${i}轮：继续沿着青石古镇巡夜并记录各处街巷灯火、商铺关门时间与巡防情况。`;
			const result = await runChatTurn({
				store,
				client,
				storyId: "s1",
				userText,
				template,
				providers,
				budgetTokens: 20_000,
				structuredOutput: "text-tags",
				model: "fake",
			});

			if (
				result.trace.cache.prefixStabilityRate !== null &&
				result.trace.cache.prefixStabilityRate !== undefined
			) {
				rates.push(result.trace.cache.prefixStabilityRate);
			}
			if (
				i > 1 &&
				result.trace.cache.prefixRebuildReason !== null &&
				result.trace.cache.prefixRebuildReason !== undefined
			) {
				rebuildReasons.push(result.trace.cache.prefixRebuildReason);
			}
			expect(result.trace.cache.cachedTokensRate).not.toBeUndefined();

			await drainBackgroundJobs({
				store,
				registry,
				client: bgClient,
				storyId: "s1",
				kinds: ["rolling_archive"],
				gapSeconds: 5,
			});
		}

		expect(rates.length).toBe(24);
		const avgRate = rates.reduce((a, b) => a + b, 0) / rates.length;
		expect(avgRate).toBeGreaterThanOrEqual(0.95);
		expect(rebuildReasons).toEqual(["chapter_archive_roll"]);
		const archives = readRollingArchives(store, "s1");
		expect(archives).toHaveLength(1);
		expect(archives[0]?.kind).toBe("archive");
		expect(readRollingRevision(store, "s1")).toBe(1);
		store.close();
	});

	it("70%–85% 之间编辑、swipe 或切分支时 100% 拒绝脏转正并丢弃旧 pending", async () => {
		const setupPrewarmed = async (label: string) => {
			const { store } = openTempStore();
			seedStory(store, 500);
			const { client } = createTurnClient();
			const { client: bgClient } = createSummaryClient(label);
			const sit = { current: 0 };
			const providers = buildProviders(store, sit);
			const template = createDefaultContextTemplate({
				structuredOutput: "text-tags",
			});
			const nodes: string[] = [];
			for (let i = 1; i <= 12; i += 1) {
				sit.current = i;
				const turn = await runChatTurn({
					store,
					client,
					storyId: "s1",
					userText: `第${i}轮：巡视街道与码头并记录各处细节与行人动向。`,
					template,
					providers,
					budgetTokens: 16_000,
					structuredOutput: "text-tags",
					model: "fake",
				});
				nodes.push(turn.userNode.id, turn.node.id);
				const pre = await prewarmRollingArchive({
					store,
					client: bgClient,
					storyId: "s1",
				});
				if (pre.status === "prewarmed") {
					return {
						store,
						client,
						providers,
						template,
						sit,
						pending: pre.pending,
						nodes,
					};
				}
			}
			throw new Error("未达到预热水位");
		};

		// 1. 编辑更早楼层
		{
			const { store, pending, nodes } = await setupPrewarmed("编辑前");
			const targetId = nodes[1] as string;
			const edited = store.editNode(
				targetId,
				"已被玩家编辑改写后的旧楼层内容。".repeat(8),
			);
			// 在编辑后的分支追加新楼层使其越过 85%
			let parent = edited.id;
			for (let k = 1; k <= 8; k += 1) {
				const u = store.appendNode({
					storyId: "s1",
					parentId: parent,
					role: "user",
					raw: `编辑后继续对话第${k}轮，写满足够长的字数以越过滚动水位线。`.repeat(
						3,
					),
				});
				parent = u.id;
			}
			const rec = reconcileRollingArchiveForNode(store, "s1", parent);
			expect(readPendingChapterArchive(store, "s1")).toBeNull();
			expect(
				readRollingArchives(store, "s1").some((r) => r.id === pending.id),
			).toBe(false);
			expect(rec.window.chapterArchives).toEqual([]);
			store.close();
		}

		// 2. swipe 助手楼层
		{
			const { store, pending, nodes } = await setupPrewarmed("swipe前");
			const lastAssistantId = nodes.at(-1) as string;
			const swiped = store.swipeNode(
				lastAssistantId,
				"swipe 改写后的回复正文。".repeat(4),
			);
			let parent = swiped.id;
			for (let k = 1; k <= 4; k += 1) {
				const u = store.appendNode({
					storyId: "s1",
					parentId: parent,
					role: "user",
					raw: `swipe后继续第${k}轮长对话输入，确保到达85%水位线。`.repeat(3),
				});
				parent = u.id;
			}
			const rec = reconcileRollingArchiveForNode(store, "s1", parent);
			expect(readPendingChapterArchive(store, "s1")).toBeNull();
			expect(
				readRollingArchives(store, "s1").some((r) => r.id === pending.id),
			).toBe(false);
			expect(rec.window.chapterArchives).toEqual([]);
			store.close();
		}

		// 3. 切分支
		{
			const { store, pending, nodes } = await setupPrewarmed("切分支前");
			const branchAnchor = nodes[2] as string;
			store.setHead("s1", branchAnchor);
			let parent = branchAnchor;
			for (let k = 1; k <= 8; k += 1) {
				const u = store.appendNode({
					storyId: "s1",
					parentId: parent,
					role: "user",
					raw: `支线B第${k}轮长输入内容，测试跨分支拒绝脏转正。`.repeat(3),
				});
				parent = u.id;
			}
			const rec = reconcileRollingArchiveForNode(store, "s1", parent);
			expect(readPendingChapterArchive(store, "s1")).toBeNull();
			expect(
				readRollingArchives(store, "s1").some((r) => r.id === pending.id),
			).toBe(false);
			expect(rec.window.chapterArchives).toEqual([]);
			store.close();
		}
	});

	it("95% 硬顶且 pending 未就绪时仅截断旧块不插摘要，在途迟到摘要被丢弃且绝不中途插队", async () => {
		const { store } = openTempStore();
		seedStory(store, 400);
		// 构造长楼层越过 95% (380 tokens) 但不生成 pending
		let parent = "a0";
		for (let i = 1; i <= 10; i += 1) {
			const u = store.appendNode({
				id: `u${i}`,
				storyId: "s1",
				parentId: parent,
				role: "user",
				raw: `第${i}轮长输入，记录古镇巡夜观察到的细枝末节、街角摊位与火光变化。`,
			});
			const a = store.appendNode({
				id: `a${i}`,
				storyId: "s1",
				parentId: u.id,
				role: "assistant",
				raw: `第${i}轮长回复：风声掠过屋檐，石板路泛着微光，巡夜人提起灯笼走过巷口并登记名册。`,
			});
			parent = a.id;
		}
		const uAsk = store.appendNode({
			id: "u-cap",
			storyId: "s1",
			parentId: parent,
			role: "user",
			raw: "继续前进。",
		});

		const beforeHead = store.getHeadState("s1");
		const rec = reconcileRollingArchiveForNode(store, "s1", uAsk.id);
		expect(rec.action).toBe("truncated");
		expect(rec.window.chapterArchives).toEqual([]);
		const recordsAfterCap = readRollingArchives(store, "s1");
		expect(recordsAfterCap).toHaveLength(1);
		expect(recordsAfterCap[0]?.kind).toBe("truncated");
		const truncatedEndId = recordsAfterCap[0]?.endNodeId as string;

		// 模拟一个在 95% 截断前出发、指向已截断区间（endIdx <= maxEndIdx）的迟到 pending
		const path = store.getPathToNode(uAsk.id);
		const truncIdx = path.findIndex((n) => n.id === truncatedEndId);
		store.setStoryValue("s1", PENDING_CHAPTER_ARCHIVE_KV_KEY, {
			id: "late-pending",
			storyId: "s1",
			startNodeId: "a0",
			endNodeId: truncatedEndId,
			anchorNodeId: beforeHead.headNodeId,
			ancestorPathHash: computeAncestorPathHash(path.slice(0, truncIdx + 1)),
			content: "绝不该中途插入的迟到摘要",
			tokenCount: 20,
			createdAt: new Date().toISOString(),
		});

		const recLate = reconcileRollingArchiveForNode(store, "s1", uAsk.id);
		expect(recLate.action).toBe("rejected_pending");
		expect(recLate.window.chapterArchives).toEqual([]);
		expect(readPendingChapterArchive(store, "s1")).toBeNull();

		// 下一滚动周期达到 72% 后，预热会自动以 unarchivedStartNodeId ("a0") 合并被截断的旧块
		const { client: bgClient } = createSummaryClient("合并");
		let p = uAsk.id;
		for (let k = 1; k <= 6; k += 1) {
			const a = store.appendNode({
				storyId: "s1",
				parentId: p,
				role: "assistant",
				raw: `续篇第${k}轮：码头黑帆靠岸，老掌柜取出铜钥匙打开仓库。`.repeat(2),
			});
			const u = store.appendNode({
				storyId: "s1",
				parentId: a.id,
				role: "user",
				raw: `续篇问询第${k}轮：仔细盘问船夫来历与货物去向。`.repeat(2),
			});
			p = u.id;
		}
		const mergedPre = await prewarmRollingArchive({
			store,
			client: bgClient,
			storyId: "s1",
		});
		expect(mergedPre.status).toBe("prewarmed");
		if (mergedPre.status === "prewarmed") {
			expect(mergedPre.pending.startNodeId).toBe("a0");
		}
		store.close();
	});

	it("重算旧档案以新版本追加（version + 1, supersedesId），不原地篡改已冻结冷前缀条目", async () => {
		const { store } = openTempStore();
		seedStory(store, 400);
		let parent = "a0";
		for (let i = 1; i <= 7; i += 1) {
			const u = store.appendNode({
				id: `u${i}`,
				storyId: "s1",
				parentId: parent,
				role: "user",
				raw: `第${i}轮长输入：沿着青石街向古庙走去并询问守门人昨夜钟响的缘由。`,
			});
			const a = store.appendNode({
				id: `a${i}`,
				storyId: "s1",
				parentId: u.id,
				role: "assistant",
				raw: `第${i}轮长回复：守门人低头拨亮灯芯，指着庙门内侧的刻痕与石碑上的旧字。`,
			});
			parent = a.id;
		}

		const { client: bgClient } = createSummaryClient("版本");
		const pre = await prewarmRollingArchive({
			store,
			client: bgClient,
			storyId: "s1",
		});
		expect(pre.status).toBe("prewarmed");
		const tail = store.appendNode({
			id: "u-swap",
			storyId: "s1",
			parentId: parent,
			role: "user",
			raw: "我用力推开沉重的古庙木门，观察殿内香炉与供桌上的牌位摆放情况。",
		});
		const swapped = reconcileRollingArchiveForNode(store, "s1", tail.id);
		expect(swapped.action).toBe("swapped");
		const v1 = readRollingArchives(store, "s1")[0];
		expect(v1?.version).toBe(1);
		if (v1 === undefined) throw new Error("missing v1");

		const recomputed = await recomputeRollingChapterArchive({
			store,
			client: bgClient,
			storyId: "s1",
			archiveId: v1.id,
		});
		expect(recomputed.previous).toEqual(v1);
		expect(recomputed.current.version).toBe(2);
		expect(recomputed.current.supersedesId).toBe(v1.id);

		// 底层存储追加保留 v1 原样不变
		const all = readRollingArchives(store, "s1");
		expect(all).toHaveLength(2);
		expect(all[0]).toEqual(v1);
		expect(all[1]?.id).toBe(recomputed.current.id);
		// 活动窗口仅投影最新版 v2，不重复注入 v1
		const after = reconcileRollingArchiveForNode(store, "s1", tail.id);
		expect(after.window.chapterArchives).toHaveLength(1);
		expect(after.window.chapterArchives[0]?.id).toBe(recomputed.current.id);
		expect(store.getStoryValue("s1", ROLLING_ARCHIVES_KV_KEY)).not.toBeNull();
		store.close();
	});

	it("Promise.all 并发组装 summary 与 history 槽位时通过 UoW 幂等协同，只切换一次", async () => {
		const { store } = openTempStore();
		seedStory(store, 400);
		let parent = "a0";
		for (let i = 1; i <= 7; i += 1) {
			const u = store.appendNode({
				id: `u${i}`,
				storyId: "s1",
				parentId: parent,
				role: "user",
				raw: `第${i}轮：青石镇夜巡记录，详细登记各处街道、商铺与行人动态。`,
			});
			const a = store.appendNode({
				id: `a${i}`,
				storyId: "s1",
				parentId: u.id,
				role: "assistant",
				raw: `第${i}轮：灯火摇曳中，远处码头传来号子声与木桨拍水声，雾气渐浓。`,
			});
			parent = a.id;
		}
		const { client: bgClient } = createSummaryClient("并发");
		const pre = await prewarmRollingArchive({
			store,
			client: bgClient,
			storyId: "s1",
		});
		expect(pre.status).toBe("prewarmed");
		const uHead = store.appendNode({
			id: "u-conc",
			storyId: "s1",
			parentId: parent,
			role: "user",
			raw: "我走近码头栈桥查看黑帆商船的船舱标志与卸货动静，同时仔细对照名册记录每一位水手的去向。".repeat(
				2,
			),
		});

		const summaryProvider = createSummarySlotProvider(store);
		const historyProvider = createHistorySlotProvider(store);
		const [sumRes, histRes] = await Promise.all([
			summaryProvider.provide({
				slot: "summary",
				storyId: "s1",
				nodeId: uHead.id,
				switches: {},
				state: undefined,
			}),
			historyProvider.provide({
				slot: "history",
				storyId: "s1",
				nodeId: uHead.id,
				switches: {},
				state: undefined,
			}),
		]);

		expect(sumRes?.chapterArchives).toHaveLength(1);
		const archivedEndId = sumRes?.chapterArchives?.[0]?.endNodeId;
		expect(
			histRes?.historyBlocks?.some((b) => b.nodeId === archivedEndId),
		).toBe(false);
		expect(readRollingArchives(store, "s1")).toHaveLength(1);
		store.close();
	});

	it("recomputeRollingChapterArchive 剥离 turnKind='director_cue' 的导演提示节点 (I8)", async () => {
		const { store } = openTempStore();
		seedStory(store, 400);
		let parent = "a0";
		for (let i = 1; i <= 7; i += 1) {
			const u = store.appendNode({
				id: `u${i}`,
				storyId: "s1",
				parentId: parent,
				role: "user",
				raw: `第${i}轮：青石镇夜巡记录，详细登记各处街道、商铺与行人动态。`,
			});
			if (i === 2) {
				store.saveNodeMetadata({
					storyId: "s1",
					nodeId: u.id,
					turnKind: "director_cue",
					oocDirective: "秘密导演提示：让暗哨在第三夜露面",
				});
			}
			const a = store.appendNode({
				id: `a${i}`,
				storyId: "s1",
				parentId: u.id,
				role: "assistant",
				raw: `第${i}轮：灯火摇曳中，远处码头传来号子声与木桨拍水声，雾气渐浓。`,
			});
			parent = a.id;
		}
		const { client: bgClient, calls } = createSummaryClient("过滤OOC");
		const pre = await prewarmRollingArchive({
			store,
			client: bgClient,
			storyId: "s1",
		});
		expect(pre.status).toBe("prewarmed");
		const tail = store.appendNode({
			id: "u-swap",
			storyId: "s1",
			parentId: parent,
			role: "user",
			raw: "我用力推开沉重的古庙木门，观察殿内香炉与供桌上的牌位摆放情况，同时核对值更名册。".repeat(
				2,
			),
		});
		reconcileRollingArchiveForNode(store, "s1", tail.id);
		const v1 = readRollingArchives(store, "s1")[0];
		if (v1 === undefined) throw new Error("missing v1");

		await recomputeRollingChapterArchive({
			store,
			client: bgClient,
			storyId: "s1",
			archiveId: v1.id,
		});
		expect(calls).toHaveLength(2);
		const recomputePrompt = (calls[1]?.messages ?? [])
			.map((m) => m.content)
			.join("\n");
		expect(recomputePrompt).not.toContain("第2轮：青石镇夜巡记录");
		expect(recomputePrompt).toContain("第1轮：青石镇夜巡记录");
		store.close();
	});
});
