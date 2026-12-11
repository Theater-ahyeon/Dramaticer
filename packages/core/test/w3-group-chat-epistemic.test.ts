import { describe, expect, it, onTestFinished } from "vitest";
import {
	GROUP_CHAT_BURST_DIRECTOR_KIND,
	GROUP_CHAT_BURST_SCENE_LOG_KIND,
	StoryStore,
	buildGroupChatPromptCacheKey,
	buildGroupChatSpeakerContext,
	recordGroupChatSpeakerMetadata,
	runGroupChatBurst,
	selectNextGroupChatSpeaker,
} from "../src/index.js";

function openTestStore(): StoryStore {
	const store = StoryStore.open(":memory:");
	onTestFinished(() => store.close());
	return store;
}

describe("W3-B 防串戏多人卡群聊（entity_id 认知隔离、独立缓存键与 burstFinal 合并）", () => {
	it("3人群聊：A 私语给 B 后 A/B 改名，C 发言时上下文零泄密且各角色拥有独立 promptCacheKey，burst 最多触发 2 条后台任务", async () => {
		const store = openTestStore();
		const story = store.createStory({ title: "雾港夜谈" });

		// 1. 创建 3 位角色档案与绑定实体（entity_id 外键锚定身份）
		const profileA = store.createCharacterProfile({
			id: "profile-a",
			name: "阿青",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const profileB = store.createCharacterProfile({
			id: "profile-b",
			name: "白露",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const profileC = store.createCharacterProfile({
			id: "profile-c",
			name: "陈墨",
			format: "dramaticer",
			payloadJson: "{}",
		});

		const entityA = store.upsertEntity({
			id: "entity-a",
			storyId: story.id,
			kind: "character",
			name: "阿青",
			description: "守塔人",
			source: "card",
		});
		const entityB = store.upsertEntity({
			id: "entity-b",
			storyId: story.id,
			kind: "character",
			name: "白露",
			description: "信使",
			source: "card",
		});
		const entityC = store.upsertEntity({
			id: "entity-c",
			storyId: story.id,
			kind: "character",
			name: "陈墨",
			description: "船长",
			source: "card",
		});

		store.upsertStoryCastMember({
			storyId: story.id,
			profileId: profileA.id,
			entityId: entityA.id,
			talkativeness: 0.7,
			sortOrder: 0,
			triggerKeywords: ["灯塔"],
		});
		store.upsertStoryCastMember({
			storyId: story.id,
			profileId: profileB.id,
			entityId: entityB.id,
			talkativeness: 0.6,
			sortOrder: 1,
			triggerKeywords: ["密信"],
		});
		store.upsertStoryCastMember({
			storyId: story.id,
			profileId: profileC.id,
			entityId: entityC.id,
			talkativeness: 0.8,
			sortOrder: 2,
			triggerKeywords: ["船舱", "启航"],
		});

		// 2. 写入一条公开楼层 + 一条 A 向 B 私语秘密的楼层与结构化秘密
		const publicFloor = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "大雾笼罩港口，大家聚在甲板上。",
		});
		const WHISPER_SECRET = "铜钥匙藏在钟楼第三块松动青砖下-SECRET-991";
		const CODEX_SECRET = "真正纵火的是港务长-CODEX-774";
		const whisperFloor = store.appendNode({
			storyId: story.id,
			parentId: publicFloor.id,
			role: "assistant",
			raw: `她压低声音对同伴耳语：「${WHISPER_SECRET}。」`,
		});
		recordGroupChatSpeakerMetadata(
			store,
			story.id,
			whisperFloor.id,
			profileA.id,
		);
		store.setHead(story.id, whisperFloor.id);

		store.insertMemoryEvents([
			{
				id: "ev-whisper-ab",
				storyId: story.id,
				sourceNodeId: whisperFloor.id,
				ordinal: 0,
				participants: [entityA.id, entityB.id],
				importance: 0.9,
				knowers: [entityA.id, entityB.id],
				text: WHISPER_SECRET,
			},
		]);

		store.upsertEntityProfile({
			entityId: entityA.id,
			storyId: story.id,
			roleInStory: "main",
			secrets: [
				{
					id: "sec-arson",
					fact: CODEX_SECRET,
					knownBy: [entityA.id, entityB.id],
					mistakenBeliefs: {
						[entityC.id]: "仓库失火只是油灯翻倒引起的意外",
					},
				},
			],
		});

		// 3. A 与 B 同时改名（验证 entity_id 认知隔离完全免疫改名与别名变化）
		store.renameEntity(entityA.id, "沈青梧");
		store.renameEntity(entityB.id, "陆清霜");

		// 4. C 发言：校验 C 的完整提示词上下文绝对不包含任何秘密，且保留正向误解认知
		const ctxC = buildGroupChatSpeakerContext(store, story.id, profileC.id);
		const allCText = [
			...ctxC.hotSuffix.map((m) => m.content),
			...ctxC.derivedHistory.map((h) => h.content),
			...ctxC.visibleSecrets.map((s) => s.text),
		].join("\n");

		expect(allCText).not.toContain(WHISPER_SECRET);
		expect(allCText).not.toContain(CODEX_SECRET);
		expect(ctxC.visibleSecrets).toHaveLength(0);
		expect(ctxC.withheldSecretIds).toEqual(
			expect.arrayContaining(["ev-whisper-ab", "sec-arson"]),
		);
		expect(allCText).toContain("仓库失火只是油灯翻倒引起的意外");
		// C 的派生历史把 A→B 私语楼层屏蔽，且绝不改写 nodes.raw（I4/I8）
		expect(
			ctxC.derivedHistory.find((h) => h.nodeId === whisperFloor.id)
				?.withheldPrivate,
		).toBe(true);
		expect(store.getNode(whisperFloor.id)?.raw).toContain(WHISPER_SECRET);

		// 5. 改名后的 A 与 B 依然能看到秘密，且显示为新名字
		const ctxA = buildGroupChatSpeakerContext(store, story.id, profileA.id);
		const ctxB = buildGroupChatSpeakerContext(store, story.id, profileB.id);
		expect(ctxA.speakerDisplayName).toBe("沈青梧");
		expect(ctxB.speakerDisplayName).toBe("陆清霜");
		expect(ctxA.visibleSecrets.map((s) => s.id)).toEqual(
			expect.arrayContaining(["ev-whisper-ab", "sec-arson"]),
		);
		expect(ctxB.visibleSecrets.map((s) => s.id)).toEqual(
			expect.arrayContaining(["ev-whisper-ab", "sec-arson"]),
		);
		// 多助手楼层在派生视图中带说话人标签，原文 nodes.raw 保持原样
		expect(
			ctxB.derivedHistory.find((h) => h.nodeId === whisperFloor.id)?.content,
		).toMatch(/^\[沈青梧\] /);

		// 6. A / B / C 拥有彼此独立的 promptCacheKey
		expect(ctxA.promptCacheKey).toBe(
			buildGroupChatPromptCacheKey(story.id, profileA.id),
		);
		expect(ctxB.promptCacheKey).toBe(
			buildGroupChatPromptCacheKey(story.id, profileB.id),
		);
		expect(ctxC.promptCacheKey).toBe(
			buildGroupChatPromptCacheKey(story.id, profileC.id),
		);
		expect(
			new Set([ctxA.promptCacheKey, ctxB.promptCacheKey, ctxC.promptCacheKey])
				.size,
		).toBe(3);

		// 7. 3 人接力 burst：总共最多入队 2 条合并后台任务（1 scene_log_burst + 1 director_plan），而非 3×2=6
		const burst = await runGroupChatBurst(store, story.id, {
			burstFinal: true,
			turns: [
				{
					speakerProfileId: profileA.id,
					generateReply: () => "雾散前我们必须守住灯塔。",
				},
				{
					speakerProfileId: profileB.id,
					generateReply: () => "我已经把回信封好。",
				},
				{
					speakerProfileId: profileC.id,
					generateReply: (ctx) => {
						expect(
							ctx.hotSuffix.map((m) => m.content).join("\n"),
						).not.toContain(WHISPER_SECRET);
						return "风向转正，准备启航。";
					},
				},
			],
		});

		expect(burst.turns).toHaveLength(3);
		expect(burst.coalescedJobs.length).toBeLessThanOrEqual(2);
		expect(burst.coalescedJobs.map((j) => j.kind).sort()).toEqual(
			[GROUP_CHAT_BURST_DIRECTOR_KIND, GROUP_CHAT_BURST_SCENE_LOG_KIND].sort(),
		);
		const allJobs = store.listBackgroundJobs({ storyId: story.id });
		expect(allJobs.length).toBeLessThanOrEqual(2);
		for (const turn of burst.turns) {
			expect(store.getNodeMetadata(turn.node.id)?.speakerProfileId).toBe(
				turn.speaker.member.profileId,
			);
		}
	});

	it("支持 natural / round_robin / random_pool / manual_call 四种发言调度策略", () => {
		const store = openTestStore();
		const story = store.createStory({ title: "策略测试" });
		const p1 = store.createCharacterProfile({
			id: "p1",
			name: "甲",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const p2 = store.createCharacterProfile({
			id: "p2",
			name: "乙",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const p3 = store.createCharacterProfile({
			id: "p3",
			name: "丙",
			format: "dramaticer",
			payloadJson: "{}",
		});
		store.upsertStoryCastMember({
			storyId: story.id,
			profileId: p1.id,
			sortOrder: 0,
			talkativeness: 0.2,
			triggerKeywords: ["机关"],
		});
		store.upsertStoryCastMember({
			storyId: story.id,
			profileId: p2.id,
			sortOrder: 1,
			talkativeness: 0.8,
			triggerKeywords: ["药草"],
		});
		store.upsertStoryCastMember({
			storyId: story.id,
			profileId: p3.id,
			sortOrder: 2,
			muted: true,
		});

		// natural 命中触发词
		const nat = selectNextGroupChatSpeaker(store, story.id, {
			strategy: "natural",
			recentText: "你检查了墙上的机关。",
		});
		expect(nat.member.profileId).toBe("p1");

		// 记录 p1 发言后，round_robin 轮到 p2（自动跳过静音的 p3）
		const n1 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "甲检查完毕。",
		});
		recordGroupChatSpeakerMetadata(store, story.id, n1.id, p1.id);
		store.setHead(story.id, n1.id);

		const rr = selectNextGroupChatSpeaker(store, story.id, {
			strategy: "round_robin",
		});
		expect(rr.member.profileId).toBe("p2");

		// random_pool 使用确定性 rng
		const rand = selectNextGroupChatSpeaker(store, story.id, {
			strategy: "random_pool",
			rng: () => 0.1,
		});
		expect(rand.member.profileId).toBe("p2");

		// manual_call 可直接点名（包括静音成员）
		const manual = selectNextGroupChatSpeaker(store, story.id, {
			strategy: "manual_call",
			profileId: "p3",
		});
		expect(manual.member.profileId).toBe("p3");
	});
});
