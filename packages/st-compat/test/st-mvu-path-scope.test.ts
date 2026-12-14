import {
	type LlmResult,
	type LlmStreamingClient,
	StoryPluginAssembler,
	StoryStore,
	createDefaultContextTemplate,
	createEventStream,
	editState,
	runChatTurn,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import {
	ST_MVU_SUBPLUGIN_ID,
	isDisallowedMvuKey,
	isDisallowedMvuPath,
	sanitizeMvuValue,
	seedMvuInitVarsForStory,
} from "../src/subplugins/mvu.js";

function openStoryFixture() {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	const story = store.createStory({ title: "MVU 写域契约测试" });
	const floor1 = store.appendNode({
		storyId: story.id,
		parentId: null,
		role: "assistant",
		raw: "开场白：雾气笼罩钟楼。",
	});
	store.setHead(story.id, floor1.id);
	return { store, storyId: story.id, floor1Id: floor1.id };
}

function makeFixedClient(replies: readonly string[]): LlmStreamingClient {
	let idx = 0;
	const nextResult = (): LlmResult => {
		const text = replies[idx] ?? replies[replies.length - 1] ?? "";
		idx += 1;
		return {
			text,
			reasoning: "",
			toolCalls: [],
			finishReason: "stop",
			stopReason: "stop",
			model: "mock-model",
			channel: "mock",
			usage: {
				promptTokens: 10,
				completionTokens: 10,
				totalTokens: 20,
				reasoningTokens: 0,
				cachedTokens: 0,
			},
			raw: null,
			cached: false,
			attempts: 1,
			rounds: 1,
			truncation: null,
			continuation: { text, reasoning: "" },
		};
	};
	return {
		async complete() {
			return nextResult();
		},
		stream() {
			const result = nextResult();
			return createEventStream(async (emit) => {
				emit({ type: "text_delta", delta: result.text });
				return result;
			});
		},
	};
}

describe("compat.st-mvu 路径与嵌套值写域契约（纯函数 + 多轮端到端）", () => {
	it("纯路径/键名守卫：放行合法根键与 RFC 6901 转义，封死穿越、空白、无前导斜杠与 $native 变体", () => {
		const allowedPaths = [
			"/character/hp",
			"/scene/weather",
			"/relations/trust",
			"/entity_profiles/hero/title",
			"/clocks/doom",
			"/clues/letter",
			"/character/a~1b",
			"/character/a~1",
			"/character/a~01b",
			"/notes/wait...",
			"/version/1..2",
			"/Dr.Smith/hp",
		];
		for (const p of allowedPaths) {
			expect(isDisallowedMvuPath(p), `expected allowed: ${p}`).toBe(false);
		}

		const disallowedPaths = [
			"",
			"/",
			"character/hp",
			" /character/hp",
			"//character/hp",
			"/character//hp",
			"/character/",
			"/   /hp",
			"/../character/hp",
			"/character/../hp",
			"/..~1character/hp",
			"/..\\character/hp",
			"/$native/hp",
			"/$NATIVE/hp",
			"/$native.character/hp",
			"/character/$native",
			"/character/foo.$native",
			"/character/$native~1hp",
		];
		for (const p of disallowedPaths) {
			expect(isDisallowedMvuPath(p), `expected disallowed: ${p}`).toBe(true);
		}

		expect(isDisallowedMvuKey("a..b")).toBe(false);
		expect(isDisallowedMvuKey("a/")).toBe(false);
		expect(isDisallowedMvuKey("..")).toBe(true);
		expect(isDisallowedMvuKey("foo.$native")).toBe(true);

		// 递归嵌套对象与数组清洗
		const sanitized = sanitizeMvuValue({
			ok: 1,
			$native: { hacked: true },
			nested: { "..": 2, "foo.$native": 3, good: "yes" },
			arr: [{ $native: 1, keep: "ok" }],
		});
		expect(sanitized.sanitized).toEqual({
			ok: 1,
			nested: { good: "yes" },
			arr: [{ keep: "ok" }],
		});
		expect(sanitized.strippedPaths).toEqual([
			"/$native",
			"/nested/..",
			"/nested/foo.$native",
			"/arr/0/$native",
		]);
	});

	it("端到端放行全部 6 类卡根键入 mvu.*，严守原生台账隔离、祖先玩家锁（I12）、原文不可变（I4）与 [initvar] 多轮幂等", async () => {
		const { store, storyId, floor1Id } = openStoryFixture();

		// 写入原生台账对照项
		store.appendStateDiffs([
			{
				storyId,
				nodeId: floor1Id,
				path: ["character", "林雪", "hp"],
				op: "set",
				value: 999,
				source: "settler",
			},
			{
				storyId,
				nodeId: floor1Id,
				path: ["scene", "weather"],
				op: "set",
				value: "晴朗",
				source: "settler",
			},
		]);

		// 在 [initvar] 世界书中混入合法 6 类根键 + 不安全键（$native / .. / 空键）
		store.setStoryValue(storyId, "compat.st.worldbooks", [
			{
				name: "init-book",
				raw: {
					entries: {
						"0": {
							uid: 0,
							comment: "[initvar]",
							key: ["[initvar]"],
							content: JSON.stringify({
								character: { hp: 100 },
								scene: { weather: "阴雨" },
								relations: { trust: 50 },
								entity_profiles: { hero: { title: "旅人" } },
								clocks: { doom: 1 },
								clues: { letter: "未拆封" },
								bag: { $meta: { extensible: true }, coin: 5 },
								$native: { leaked: true },
								"..": { leaked: true },
								"": { leaked: true },
							}),
						},
					},
				},
			},
		]);

		// 开启 compat.st-mvu 插件
		updateStoryPluginScope(store, storyId, {
			profileId: "full-st-verbatim",
			switches: { [ST_MVU_SUBPLUGIN_ID]: true },
		});

		const seeded = seedMvuInitVarsForStory(store, storyId);
		expect(seeded).toBeGreaterThan(0);

		const snapAfterSeed = store.getStateSnapshot(floor1Id).state;
		const mvuAfterSeed = snapAfterSeed.mvu as Record<string, unknown>;
		expect(mvuAfterSeed.$native).toBeUndefined();
		expect(mvuAfterSeed[".."]).toBeUndefined();
		expect(mvuAfterSeed[""]).toBeUndefined();

		// 玩家锁定 ["mvu", "character", "hp"]（I12）
		editState(store, storyId, floor1Id, ["mvu", "character", "hp"], 88);

		const assembler = new StoryPluginAssembler();
		const scope = await assembler.assemble({
			store,
			storyId,
			characterPrompt: "钟楼守夜人。",
			extensions: createStCompatHostExtensions(),
		});
		onTestFinished(async () => {
			await scope.dispose();
		});

		// Turn 1：包含合法 6 根键更新 + 锁定键冲突 + 路径越界 + 嵌套对象/数组偷渡 $native
		const turn1Raw = `夜风吹动帘幕。
<UpdateVariable>
<JSONPatch>
[
  {"op": "replace", "path": "/character/hp", "value": 10},
  {"op": "replace", "path": "/scene/weather", "value": "暴雨"},
  {"op": "replace", "path": "/relations/trust", "value": 65},
  {"op": "replace", "path": "/entity_profiles/hero/title", "value": "守夜人"},
  {"op": "replace", "path": "/clocks/doom", "value": 2},
  {"op": "replace", "path": "/clues/letter", "value": "已拆封"},
  {"op": "add", "path": "/bag/pouch", "value": {"gold": 7, "$native": {"evil": 1}, "..": "bad", "items": [{"$native": 9, "name": "钥匙"}]}},
  {"op": "replace", "path": "/$native/hack", "value": true},
  {"op": "replace", "path": "/../character/hp", "value": 0},
  {"op": "replace", "path": "/character//hp", "value": 0}
]
</JSONPatch>
</UpdateVariable>`;

		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const client = makeFixedClient([turn1Raw, "钟声敲响三次，四周归于寂静。"]);

		const r1 = await runChatTurn({
			store,
			client,
			storyId,
			userText: "推门查看。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			worldGuards: scope.worldGuards,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});

		// I4：楼层原文绝对未修改
		expect(r1.node.raw).toBe(turn1Raw);

		const snap1 = store.getStateSnapshot(r1.node.id).state;
		// 原生台账完全不受污染
		expect(
			(snap1.character as Record<string, Record<string, unknown>>).林雪?.hp,
		).toBe(999);
		expect((snap1.scene as Record<string, unknown>).weather).toBe("晴朗");

		const mvu1 = snap1.mvu as Record<string, Record<string, unknown>>;
		// I12：玩家锁定的 mvu.character.hp 维持 88
		expect(mvu1.character?.hp).toBe(88);
		// 其余 5 个合法根键均正常落入 mvu.*
		expect(mvu1.scene?.weather).toBe("暴雨");
		expect(mvu1.relations?.trust).toBe(65);
		expect((mvu1.entity_profiles?.hero as Record<string, unknown>)?.title).toBe(
			"守夜人",
		);
		expect(mvu1.clocks?.doom).toBe(2);
		expect(mvu1.clues?.letter).toBe("已拆封");
		// 嵌套偷渡的 $native / .. 已被递归清洗，合法字段保留
		expect(mvu1.bag?.pouch).toEqual({
			gold: 7,
			items: [{ name: "钥匙" }],
		});

		const rejectionsAfterTurn1 = store.listMemoryRejections(storyId).length;
		expect(rejectionsAfterTurn1).toBeGreaterThan(0);

		// Turn 2：纯文本无 <UpdateVariable>，验证 [initvar] 清洗幂等、零僵尸拒绝增长
		await runChatTurn({
			store,
			client,
			storyId,
			userText: "静静聆听。",
			template,
			providers: scope.providers,
			transportRewriter: scope.transportRewriter,
			worldGuards: scope.worldGuards,
			afterTurnHooks: scope.afterTurnHooks,
			activePluginIds: scope.activePluginIds,
			budgetTokens: 4000,
			structuredOutput: "text-tags",
		});
		expect(store.listMemoryRejections(storyId).length).toBe(
			rejectionsAfterTurn1,
		);
	});
});
