import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
	CasConflictError,
	DEFAULT_CONTEXT_TEMPLATE,
	LATEST_SCHEMA_VERSION,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	type LlmToolCall,
	SCENE_ARCHIVE_JOB_KIND,
	type StoryStore,
	TURN_GUIDANCE_PREFIX,
	type TurnRunHandle,
	WRITING_MODE_KEY,
	WRITING_REVISION_KV_KEY,
	compileChatTurn,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createSceneArchiveHandler,
	createStateSlotProvider,
	createStaticSlotProvider,
	cutSceneFacts,
	drainBackgroundJobs,
	formatWritingDials,
	isPlanWritingMode,
	locateCorrectionSpan,
	readWritingView,
	rewriteFloorSegment,
	runChatTurn,
	saveRecommendedWriting,
	updateStoryPluginScope,
	validateBlockSpanBoundary,
	writeSessionZero,
	writeStyleExemplars,
	writeWritingOverrides,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const USAGE = {
	promptTokens: 10,
	completionTokens: 20,
	totalTokens: 30,
	reasoningTokens: 0,
	cachedTokens: 0,
};

function okResult(
	text: string,
	toolCalls: readonly LlmToolCall[] = [],
): LlmResult {
	return {
		text,
		reasoning: "",
		toolCalls,
		finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
		stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
		model: "fake-model",
		channel: "fake-channel",
		usage: USAGE,
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: text.length > 0 ? { text, reasoning: "" } : null,
	};
}

function scriptedClient(
	replies: readonly (
		| string
		| { readonly text: string; readonly toolCalls?: readonly LlmToolCall[] }
	)[],
	onRound?: (index: number) => void,
): { readonly client: LlmStreamingClient; readonly requests: LlmRequest[] } {
	const requests: LlmRequest[] = [];
	const client: LlmStreamingClient = {
		async complete(request) {
			const idx = requests.length;
			const spec = replies[idx] ?? "默认改写结果。";
			requests.push(request);
			onRound?.(idx);
			return typeof spec === "string"
				? okResult(spec)
				: okResult(spec.text, spec.toolCalls ?? []);
		},
		stream(request) {
			const idx = requests.length;
			const spec = replies[idx] ?? "默认生成正文。";
			requests.push(request);
			onRound?.(idx);
			const res =
				typeof spec === "string"
					? okResult(spec)
					: okResult(spec.text, spec.toolCalls ?? []);
			return createEventStream(async (emit) => {
				if (res.text.length > 0) emit({ type: "text_delta", delta: res.text });
				return res;
			});
		},
	};
	return { client, requests };
}

function providers(store: StoryStore) {
	return {
		character: createStaticSlotProvider(
			[{ role: "system", content: "你扮演林晚。" }],
			"card:林晚",
		),
		history: createHistorySlotProvider(store, { limit: 20 }),
		state: createStateSlotProvider(store),
	};
}

describe("Ticket 04 Part A: native.narrative-craft 叙事创作底座", () => {
	it("迁移 v92 新增 node_metadata 四列并保持 nodes_immutable / nodes_no_delete 触发器", () => {
		const { store, path } = openTempStore();
		expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
		expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(93);

		const db = new Database(path, { readonly: true });
		try {
			const cols = (
				db.prepare("PRAGMA table_info(node_metadata)").all() as {
					readonly name: string;
				}[]
			).map((c) => c.name);
			expect(cols).toEqual(
				expect.arrayContaining([
					"ooc_directive",
					"turn_kind",
					"rewrite_source_node_id",
					"rewrite_range_json",
				]),
			);
			const triggers = (
				db
					.prepare(
						"SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'nodes'",
					)
					.all() as { readonly name: string }[]
			).map((t) => t.name);
			expect(triggers).toEqual(
				expect.arrayContaining(["nodes_immutable", "nodes_no_delete"]),
			);
		} finally {
			db.close();
		}
	});

	it("IC+OOC 附注物理分离：ooc_directive 仅进当轮 hotSuffix，下一轮 historyBlocks 零残留", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-ic-ooc", title: "IC+OOC" });
		store.appendNode({
			id: "n0",
			storyId: "s-ic-ooc",
			parentId: null,
			role: "assistant",
			raw: "灯影在窗纸上摇晃。",
		});
		const { client, requests } = scriptedClient([
			"林晚推开木窗，夜风立刻涌进屋里。",
			"下一楼接续正文。",
		]);

		const r1 = await runChatTurn({
			store,
			client,
			storyId: "s-ic-ooc",
			userText: "我把茶盏放在桌上，看她一眼。",
			oocDirective: "本轮让她略微警惕但别直接翻脸",
			turnKind: "normal",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});

		expect(r1.userNode.raw).toBe("我把茶盏放在桌上，看她一眼。");
		const meta = store
			.listNodeMetadataForNodes([r1.userNode.id])
			.get(r1.userNode.id);
		expect(meta?.turnKind).toBeUndefined();
		expect(meta?.oocDirective).toBe("本轮让她略微警惕但别直接翻脸");

		const req1Text = (requests[0]?.messages ?? [])
			.map((m) => m.content)
			.join("\n");
		expect(req1Text).toContain("本轮让她略微警惕但别直接翻脸");

		await runChatTurn({
			store,
			client,
			storyId: "s-ic-ooc",
			userText: "我继续倒茶。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});

		const req2Text = (requests[1]?.messages ?? [])
			.map((m) => m.content)
			.join("\n");
		expect(req2Text).toContain("我把茶盏放在桌上，看她一眼。");
		expect(req2Text).not.toContain("本轮让她略微警惕但别直接翻脸");
	});

	it("纯 OOC (director_cue) 为不可变 user 节点且保留 swipe/branch，同时从 historyBlocks 与归档中剥离 (I8)", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-ooc", title: "纯OOC" });
		store.appendNode({
			id: "n0",
			storyId: "s-ooc",
			parentId: null,
			role: "assistant",
			raw: "雨声渐密。",
		});
		const { client, requests } = scriptedClient([
			"巷口突然响起急促的马蹄声。",
			"第三楼常规展开。",
		]);

		const r1 = await runChatTurn({
			store,
			client,
			storyId: "s-ooc",
			userText: "让外部使者提前到场，营造紧迫感",
			oocDirective: "让外部使者提前到场，营造紧迫感",
			turnKind: "director_cue",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		expect(r1.userNode.role).toBe("user");
		expect(
			(requests[0]?.messages ?? [])
				.map((m) => `${m.role}:${m.content}`)
				.join("\n"),
		).toContain("让外部使者提前到场，营造紧迫感");

		// 支持 swipe/branch：为 director_cue 节点创建兄弟候选不会报错，且原节点保持不变
		const swiped = store.swipeNode(
			r1.userNode.id,
			"改写导演提示：推迟使者入场",
		);
		expect(swiped.parentId).toBe(r1.userNode.parentId);
		// 切回 r1.node 以测试后续楼层的历史剥离
		store.setHead("s-ooc", r1.node.id);

		const r2 = await runChatTurn({
			store,
			client,
			storyId: "s-ooc",
			userText: "我走到廊下查看。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});

		const req2Text = (requests[1]?.messages ?? [])
			.map((m) => m.content)
			.join("\n");
		expect(req2Text).toContain("巷口突然响起急促的马蹄声。");
		expect(req2Text).not.toContain("让外部使者提前到场，营造紧迫感");

		// 场次归档剥离 director_cue 楼层，保留常规楼层（场末整理按设计滞后一楼）
		cutSceneFacts({ store, storyId: "s-ooc", nodeId: r2.node.id });
		store.appendNode({
			id: "u3-next",
			storyId: "s-ooc",
			parentId: r2.node.id,
			role: "user",
			raw: "天亮了。",
		});
		const { client: archiveClient, requests: archiveReqs } = scriptedClient([
			JSON.stringify({
				summary: "夜间巷口异动后的常规排查。",
				present: [],
				profiles: [],
				informed: [],
				stateChanges: [],
				cluesOpened: [],
				cluesClosed: [],
				notebook: [],
			}),
		]);
		await createSceneArchiveHandler()({
			store,
			client: archiveClient,
			job: {
				id: 1,
				storyId: "s-ooc",
				kind: SCENE_ARCHIVE_JOB_KIND,
				nodeId: r2.node.id,
				attempts: 0,
				maxAttempts: 3,
				priority: 0,
				status: "running",
				runAfter: "",
				createdAt: "",
				updatedAt: "",
				error: null,
				startedAt: null,
				finishedAt: null,
			},
			signal: new AbortController().signal,
		});
		expect(archiveReqs).toHaveLength(1);
		const archiveUserPrompt = (archiveReqs[0]?.messages ?? [])
			.map((m) => m.content)
			.join("\n");
		expect(archiveUserPrompt).toContain("我走到廊下查看。");
		expect(archiveUserPrompt).not.toContain("让外部使者提前到场，营造紧迫感");
	});

	it("段落级局部重写与截断续写：校验跨块/跨段边界，新建兄弟节点+CAS 409+溯源，绝不 UPDATE nodes", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-rewrite", title: "局部重写" });
		const raw =
			"第一段：屋檐滴水。\n\n第二段：<旁白>旧灯摇曳</旁白>。\n\n第三段：门口有人。";
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-rewrite",
			parentId: null,
			role: "user",
			raw: "我环顾四周。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-rewrite",
			parentId: u1.id,
			role: "assistant",
			raw,
		});

		// 跨未闭合块标签边界 -> 拒绝
		const tagBreakStart = raw.indexOf("<旁白>") + 2;
		const tagBreakEnd = raw.indexOf("</旁白>") - 1;
		expect(() =>
			validateBlockSpanBoundary(raw, tagBreakStart, tagBreakEnd, "replace"),
		).toThrow();

		// 跨段落锯齿边界 -> replace 拒绝
		const jaggedStart = raw.indexOf("滴水");
		const jaggedEnd = raw.indexOf("旧灯") + 2;
		expect(() =>
			locateCorrectionSpan(raw, raw.slice(jaggedStart, jaggedEnd), {
				mode: "replace",
			}),
		).toThrow();

		// 合法局部 replace + CAS 冲突拒绝
		const { client } = scriptedClient([
			"第二段：<旁白>青灯骤熄</旁白>。",
			"第二段：<旁白>青灯骤熄</旁白>。",
		]);
		const headBefore = store.getHead("s-rewrite");
		await expect(
			rewriteFloorSegment({
				store,
				client,
				storyId: "s-rewrite",
				nodeId: a1.id,
				quote: "第二段：<旁白>旧灯摇曳</旁白>。",
				instruction: "把旧灯摇曳改成骤然熄灭",
				mode: "replace",
				cas: { expectedHeadId: "wrong-head" },
			}),
		).rejects.toBeInstanceOf(CasConflictError);

		const replaced = await rewriteFloorSegment({
			store,
			client,
			storyId: "s-rewrite",
			nodeId: a1.id,
			quote: "第二段：<旁白>旧灯摇曳</旁白>。",
			instruction: "把旧灯摇曳改成骤然熄灭",
			mode: "replace",
			cas: {
				expectedHeadId: headBefore?.id ?? null,
				expectedRevision: store.getHeadState("s-rewrite").headRevision,
			},
		});
		expect(replaced.node.parentId).toBe(u1.id);
		expect(replaced.node.id).not.toBe(a1.id);
		expect(replaced.node.raw).toBe(
			"第一段：屋檐滴水。\n\n第二段：<旁白>青灯骤熄</旁白>。\n\n第三段：门口有人。",
		);
		// 原楼层原文完全不可变 (I4)
		expect(store.getNode(a1.id)?.raw).toBe(raw);
		const meta1 = store
			.listNodeMetadataForNodes([replaced.node.id])
			.get(replaced.node.id);
		expect(meta1?.rewriteSourceNodeId).toBe(a1.id);
		expect(meta1?.rewriteRange?.mode).toBe("replace");

		// truncate_continue 模式：保留前缀至截断锚点，截断后半并由模型续写
		const { client: tcClient } = scriptedClient(["第三段：黑影翻入屋内。"]);
		const truncated = await rewriteFloorSegment({
			store,
			client: tcClient,
			storyId: "s-rewrite",
			nodeId: replaced.node.id,
			quote: "第二段：<旁白>青灯骤熄</旁白>。",
			instruction: "从熄灯后改写为黑影翻窗而入",
			mode: "truncate_continue",
		});
		expect(truncated.node.raw).toBe(
			"第一段：屋檐滴水。\n\n第二段：<旁白>青灯骤熄</旁白>。\n\n第三段：黑影翻入屋内。",
		);
		const meta2 = store
			.listNodeMetadataForNodes([truncated.node.id])
			.get(truncated.node.id);
		expect(meta2?.rewriteRange?.mode).toBe("truncate_continue");
	});

	it("steer 修复：深回合 commit_draft 已提交后收到迟到追加指令时重开草稿并执行下一轮", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-steer", title: "steer修复" });
		store.appendNode({
			id: "n0",
			storyId: "s-steer",
			parentId: null,
			role: "assistant",
			raw: "街灯初上。",
		});
		let handle: TurnRunHandle | null = null;
		const { client, requests } = scriptedClient(
			[
				{
					text: "",
					toolCalls: [
						{
							id: "c1",
							name: "commit_draft",
							arguments: { text: "初稿：平静收尾。" },
						},
					],
				},
				{ text: "修改稿：暴雨骤至，他撑伞转身。" },
			],
			(index) => {
				if (index === 0) {
					handle?.pushGuidance("改用暴雨天骤变收尾");
				}
			},
		);

		const res = await runChatTurn({
			store,
			client,
			storyId: "s-steer",
			userText: "我走向长街尽头。",
			template: createDefaultContextTemplate({
				structuredOutput: "function-call",
			}),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "function-call",
			turnMode: "deep",
			onTurnStarted: ({ handle: started }) => {
				handle = started;
			},
		});

		expect(requests).toHaveLength(2);
		expect(
			(requests[1]?.messages ?? []).map((m) => m.content).join("\n"),
		).toContain(`${TURN_GUIDANCE_PREFIX}\n改用暴雨天骤变收尾`);
		expect(res.node.raw).toBe("修改稿：暴雨骤至，他撑伞转身。");
	});

	it("升级写作拨盘 (双人称/三档inputHandling/防媚/去油腻) + 示范片段 + Session Zero 紧致注入与切场原子事务", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-dials", title: "拨盘与校准" });
		const root = store.appendNode({
			id: "n0",
			storyId: "s-dials",
			parentId: null,
			role: "assistant",
			raw: "开场。",
		});

		// 兼容旧 actForMe=false 推荐配置
		saveRecommendedWriting(store, "s-dials", { actForMe: false });
		let view = readWritingView(store, "s-dials");
		expect(view.dials.inputHandling).toBe("strict");
		expect(view.dials.actForMe).toBe(false);

		view = writeWritingOverrides(store, "s-dials", {
			protagonistPerson: "first",
			characterPerson: "first",
			inputHandling: "polish",
			antiSycophancy: true,
			antiGrease: true,
		});
		expect(view.dials.protagonistPerson).toBe("first");
		expect(view.dials.characterPerson).toBe("first");
		expect(view.dials.inputHandling).toBe("polish");
		expect(view.dials.antiSycophancy).toBe(true);
		expect(view.dials.antiGrease).toBe(true);

		const promptRules = formatWritingDials(store, "s-dials");
		expect(promptRules).toContain("第一人称");
		expect(promptRules).toContain("仅润色");
		expect(promptRules).toContain("关系边界");
		expect(promptRules).toContain("行文质地");

		const revBefore = Number(
			store.getStoryValue("s-dials", WRITING_REVISION_KV_KEY) ?? 0,
		);
		writeStyleExemplars(store, "s-dials", [
			"示范一：雨水顺着檐角滴落，他没有回头。",
			"示范二：话只说到一半，茶已经凉了。",
		]);
		writeSessionZero(store, "s-dials", {
			entryPoint: "以落魄账房身份进府",
			initialTension: "互相猜忌却不得不合账",
			boundaries: "保持克制悬疑，禁止强行发糖",
		});
		expect(
			Number(store.getStoryValue("s-dials", WRITING_REVISION_KV_KEY) ?? 0),
		).toBeGreaterThan(revBefore);

		const { client, requests } = scriptedClient([
			"我翻开旧账簿，指尖触到纸页间的霉斑。",
		]);
		const turnRes = await runChatTurn({
			store,
			client,
			storyId: "s-dials",
			userText: "我翻开旧账簿。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
		});
		const reqText = (requests[0]?.messages ?? [])
			.map((m) => m.content)
			.join("\n");
		expect(reqText).toContain("雨水顺着檐角滴落");
		expect(reqText).toContain("以落魄账房身份进府");
		const segIds = turnRes.trace.context.entries
			.filter((s) => s.status === "included")
			.map((s) => s.segmentId);
		expect(segIds).toEqual(
			expect.arrayContaining(["craft:style-exemplars", "craft:session-zero"]),
		);
		expect(
			turnRes.trace.context.entries.find(
				(s) => s.segmentId === "craft:style-exemplars",
			)?.zone,
		).toBe("coldPrefix");
		expect(
			turnRes.trace.context.entries.find(
				(s) => s.segmentId === "craft:session-zero",
			)?.zone,
		).toBe("coldPrefix");
		expect(turnRes.trace.cache.zoneTokens?.hotSuffix ?? 0).toBeLessThanOrEqual(
			800,
		);

		// 原子切场事务 + 后台 scene_archive 验证
		const cut = cutSceneFacts({
			store,
			storyId: "s-dials",
			nodeId: root.id,
			note: "夜谈结束",
			time: "次日清晨",
		});
		expect(cut.endControl.kind).toBe("end-scene");
		expect(cut.jumpControl?.kind).toBe("jump-time");
		expect(cut.timeDiff?.value).toBe("次日清晨");
		expect(
			store.listSceneControlKindsOnPath(root.id, "end-scene"),
		).toHaveLength(1);
		expect(
			store.listSceneControlKindsOnPath(root.id, "jump-time"),
		).toHaveLength(1);

		// 规划写法严格隔离至 native.plan-mode，单开 narrative-craft 不启用 plan
		store.setStoryValue("s-dials", WRITING_MODE_KEY, "plan");
		updateStoryPluginScope(store, "s-dials", {
			switches: { "native.narrative-craft": true, "native.plan-mode": false },
		});
		expect(isPlanWritingMode(store, "s-dials")).toBe(false);
		updateStoryPluginScope(store, "s-dials", {
			switches: { "native.plan-mode": true },
		});
		expect(isPlanWritingMode(store, "s-dials")).toBe(true);
		expect(SCENE_ARCHIVE_JOB_KIND).toBe("scene_archive");
		expect(drainBackgroundJobs).toBeTypeOf("function");
	});

	it("steer 修复：深回合首轮空正文结束但存在待处理追加指令时继续下一轮并注入指引", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-steer-empty", title: "深回合空正文steer" });
		store.appendNode({
			id: "n0",
			storyId: "s-steer-empty",
			parentId: null,
			role: "assistant",
			raw: "暮色四合。",
		});
		let handle: TurnRunHandle | null = null;
		const { client, requests } = scriptedClient(
			[{ text: "   " }, { text: "改写稿：钟声忽然敲响，街上行人纷纷回头。" }],
			(index) => {
				if (index === 0) {
					handle?.pushGuidance("加入忽然敲响的钟声");
				}
			},
		);

		const res = await runChatTurn({
			store,
			client,
			storyId: "s-steer-empty",
			userText: "我站在长街中央。",
			template: createDefaultContextTemplate({ structuredOutput: "text-tags" }),
			providers: providers(store),
			budgetTokens: 4_000,
			structuredOutput: "text-tags",
			turnMode: "deep",
			onTurnStarted: ({ handle: started }) => {
				handle = started;
			},
		});

		expect(requests).toHaveLength(2);
		const secondMsgs = requests[1]?.messages ?? [];
		expect(secondMsgs.map((m) => m.content).join("\n")).toContain(
			`${TURN_GUIDANCE_PREFIX}\n加入忽然敲响的钟声`,
		);
		expect(res.node.raw).toBe("改写稿：钟声忽然敲响，街上行人纷纷回头。");
	});

	it("inputHandling 与 actForMe 双向同步：切回 strict 时同步关闭 actForMe 且不被旧值降级", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-sync", title: "拨盘同步" });

		// 先开 actForMe=true -> inputHandling 同步为 followthrough
		const followed = writeWritingOverrides(store, "s-sync", {
			actForMe: true,
		});
		expect(followed.dials.inputHandling).toBe("followthrough");
		expect(followed.dials.actForMe).toBe(true);

		// 再切 inputHandling="strict" -> actForMe 同步清为 false，prompt 必须输出严格防抢话
		const strict = writeWritingOverrides(store, "s-sync", {
			inputHandling: "strict",
		});
		expect(strict.dials.inputHandling).toBe("strict");
		expect(strict.dials.actForMe).toBe(false);
		expect(formatWritingDials(store, "s-sync")).toContain(
			"不要替玩家角色说话、行动或做决定",
		);

		// 切到 polish 再关 actForMe=false 保持 polish
		writeWritingOverrides(store, "s-sync", { inputHandling: "polish" });
		const stillPolish = writeWritingOverrides(store, "s-sync", {
			actForMe: false,
		});
		expect(stillPolish.dials.inputHandling).toBe("polish");
		expect(stillPolish.dials.actForMe).toBe(false);
	});
});
