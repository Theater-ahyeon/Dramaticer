import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	type ContextSlotProviders,
	type LlmRequest,
	type LlmResult,
	type LlmStreamingClient,
	REPLACE_SYSTEM_PROMPT,
	TRUNCATE_CONTINUE_SYSTEM_PROMPT,
	WRITING_CONTRACT,
	assembleContext,
	compileTurnContext,
	createDefaultContextTemplate,
	createEventStream,
	createHistorySlotProvider,
	createLoreConstantSlotProvider,
	createLoreDynamicSlotProvider,
	createNaiveContextTemplate,
	createStaticSlotProvider,
	createTokenEstimator,
	prepareBreakpointMessages,
	rewriteFloorSegment,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const EXPECTED_WRITING_CONTRACT = `写作契约：
- 动机与交球：玩家输入只是意图或尝试，遇越界强迫或括号控场依人设拒斥反制；在场人物各怀欲求与顾忌，推演至必须接招处收笔留白，绝不代演玩家台词与决定。
- 事实与盲区：伤残、断器等已定状态刚性生效，不愈合、不吃书；角色只依自身视野与已知行事，对未见隐秘彻底盲视，连试探措辞与潜台词也不透风。
- 镜头白描：用具体动作、器物声响与微反应显露心理并推进局面（推进提示仅作参考）；舍弃抽象情绪词、AI套话（凝固空气、嘴角弧度、不仅…而且）与结尾升华。
- 沉浸与标签：严守用户偏好底线，零破壁元叙事；不强求固定结构，若约定文末输出标签，正文收束后另起行干净输出，正文零夹杂。`;

const EXPECTED_REPLACE_SYSTEM_PROMPT = [
	"你在精修一段剧情正文。玩家选中了局部片段并说明修改意图。",
	"- 只重写选中片段，严格承接前后文的人称、时态、叙述视角与语调；避开与紧邻前文重复的动作词或意象，确保无缝衔接。",
	"- 严守既定物理状态与角色知情边界，保留原段关键事实锚点；不新增未出场人物，不抢写后文事件。",
	"- 用具体动作、器物细节与感官白描替代抽象情绪词和 AI 套话。",
	"- 篇幅与原段相近（玩家另有要求除外）；只输出替换后的这一段正文，零引号、零解释、零前后缀。",
].join("\n");

const EXPECTED_TRUNCATE_CONTINUE_SYSTEM_PROMPT = [
	"你在从截断锚点无缝接续一段剧情正文。前缀原文已锁定，严禁改写或复述。",
	"- 从断口后第一个字顺接写完本楼，严禁重复前缀内容，并保持人称、时态、视角与文风一致。",
	"- 严守既定物理状态、锁定事实与角色知情边界，不吃书、不借不知情角色剧透。",
	"- 用具体动作、器物声响与潜台词推进局面，杜绝 AI 套话与结尾升华；在把行动权自然交还玩家的一刻收笔。",
	"- 严格遵循玩家续写要求；若约定文末状态标签，正文收束后另起行干净输出。只输出续写正文，零引号、零解释、零前后缀。",
].join("\n");

const EXPECTED_WRITING_CONTRACT_SHA256 =
	"c0a01d801f265281dac88b012f3c04f33636fc83d7cae10604b6eccc891bdbce";
const EXPECTED_REPLACE_SHA256 =
	"2a12c1e8a859fe63a908af7f754d74501006ee827024de72415f331b89d86b15";
const EXPECTED_TRUNCATE_CONTINUE_SHA256 =
	"53aa4d9ccf1c0a7bad43d00f365950b0ef6d56764c6c1a8cb219ad0de34c0e6d";

const FORBIDDEN_ST_VOCAB_RE =
	/sillytavern|mvu|updatevariable|jsonpatch|worldinfo|lorebook|regex|statusplaceholder/i;

const FORBIDDEN_SLOT_NAMES = [
	"character_state",
	"world_lore",
	"scene_card",
	"director_plan",
	"lore_constant",
	"lore_dynamic",
	"world_index",
	"user_will",
	"此刻局面",
	"私密事实",
	"局部认知",
	"导演建议",
	"用户意志",
] as const;

function sha256Hex(value: string): string {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

function createRecordingCompleteClient(replyText: string): {
	readonly client: LlmStreamingClient;
	readonly requests: LlmRequest[];
} {
	const requests: LlmRequest[] = [];
	const result: LlmResult = {
		text: replyText,
		reasoning: "",
		toolCalls: [],
		finishReason: "stop",
		stopReason: "stop",
		model: "fake-writer",
		channel: "fake-channel",
		usage: {
			promptTokens: 120,
			completionTokens: 32,
			totalTokens: 152,
			reasoningTokens: 0,
			cachedTokens: 0,
		},
		raw: null,
		cached: false,
		attempts: 1,
		rounds: 1,
		truncation: null,
		continuation: { text: replyText, reasoning: "" },
	};
	const client: LlmStreamingClient = {
		async complete(request) {
			requests.push(request);
			return result;
		},
		stream() {
			return createEventStream(async () => result);
		},
	};
	return { client, requests };
}

describe("D20：Writer Prompt Variant S 黄金契约与不变量门禁", () => {
	it("WRITING_CONTRACT 精确锁定 Variant S 文本、SHA-256 与 ≤ 320 字长度上限", () => {
		expect(WRITING_CONTRACT).toBe(EXPECTED_WRITING_CONTRACT);
		expect(WRITING_CONTRACT.includes("\r")).toBe(false);
		expect(WRITING_CONTRACT.length).toBe(290);
		expect(WRITING_CONTRACT.length).toBeLessThanOrEqual(320);
		expect(sha256Hex(WRITING_CONTRACT)).toBe(EXPECTED_WRITING_CONTRACT_SHA256);

		// 核心戏剧与规则锚点：反顺从/交球、锁定事实/盲区、白描去套话/I9 参考、零破壁/I13/文末标签隔离
		expect(WRITING_CONTRACT).toContain("绝不代演玩家台词与决定");
		expect(WRITING_CONTRACT).toContain("对未见隐秘彻底盲视");
		expect(WRITING_CONTRACT).toContain("推进提示仅作参考");
		expect(WRITING_CONTRACT).toContain("零破壁元叙事");
		expect(WRITING_CONTRACT).toContain("不强求固定结构");
		expect(WRITING_CONTRACT).toContain("正文收束后另起行干净输出");

		// 默认模板与朴素模式共享同一静态字节引用，未破坏槽位结构
		const defaultText = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const defaultFc = createDefaultContextTemplate({
			structuredOutput: "function-call",
		});
		const naive = createNaiveContextTemplate();
		for (const tpl of [defaultText, defaultFc, naive]) {
			const protocol = tpl.segments.at(-1);
			expect(protocol?.kind).toBe("static");
			if (protocol?.kind === "static") {
				expect(protocol.text).toBe(WRITING_CONTRACT);
			}
		}
	});

	it("三段 Variant S 提示词零 ST 术语（I1/I15）且零内部槽位名耦合", () => {
		const prompts = [
			["WRITING_CONTRACT", WRITING_CONTRACT],
			["REPLACE_SYSTEM_PROMPT", REPLACE_SYSTEM_PROMPT],
			["TRUNCATE_CONTINUE_SYSTEM_PROMPT", TRUNCATE_CONTINUE_SYSTEM_PROMPT],
		] as const;

		for (const [name, prompt] of prompts) {
			expect(prompt, `${name} 不得包含 ST 专属术语`).not.toMatch(
				FORBIDDEN_ST_VOCAB_RE,
			);
			expect(prompt, `${name} 不得诱导默认原生结构化标签`).not.toContain(
				"<state_update>",
			);
			expect(prompt, `${name} 不得诱导 plot_note 标签`).not.toContain(
				"plot_note",
			);
			for (const slotName of FORBIDDEN_SLOT_NAMES) {
				expect(
					prompt,
					`${name} 不得硬编码内部槽位名或标题 ${slotName}`,
				).not.toContain(slotName);
			}
		}
	});

	it("多轮 CompiledTurnIR 编译下 BP1 冷前缀 100% 字节一致，且 WRITING_CONTRACT 保持纯静态字节", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-variant-s", title: "Variant S 静态前缀校验" });
		store.appendNode({
			id: "a0",
			storyId: "s-variant-s",
			parentId: null,
			role: "assistant",
			raw: "黑风渡口夜雨未歇，灯笼在廊下轻轻晃动。",
		});
		store.insertLoreEntries([
			{
				id: "lore-const",
				storyId: "s-variant-s",
				name: "渡口规矩",
				content: "黑风渡子时封渡，过往客船须验腰牌。",
				constant: true,
				source: "variant-s:const",
			},
			{
				id: "lore-dyn-tea",
				storyId: "s-variant-s",
				name: "茶楼",
				content: "二楼临江雅间能一眼望见码头的栓马桩。",
				constant: false,
				keywords: ["茶楼", "雅间"],
				source: "variant-s:dyn-tea",
			},
			{
				id: "lore-dyn-dock",
				storyId: "s-variant-s",
				name: "渡船",
				content: "渡船船头挂着一盏褪色的青铜风灯。",
				constant: false,
				keywords: ["渡船", "风灯"],
				source: "variant-s:dyn-dock",
			},
		]);

		let situationText = "第一轮局面：茶楼掌柜正在柜台拨算盘。";
		const providers: ContextSlotProviders = {
			character: createStaticSlotProvider(
				[{ role: "system", content: "你扮演黑风渡客栈女掌柜沈如晦。" }],
				"card:沈如晦",
			),
			persona: createStaticSlotProvider(
				[{ role: "system", content: "玩家扮演夜行客季长风。" }],
				"persona:季长风",
			),
			lore_constant: createLoreConstantSlotProvider(store),
			lore_dynamic: createLoreDynamicSlotProvider(store),
			history: createHistorySlotProvider(store, { limit: 40 }),
			situation: {
				provide() {
					return {
						messages: [{ role: "system" as const, content: situationText }],
						source: "situation:variant-s",
					};
				},
			},
		};
		const template = createDefaultContextTemplate({
			structuredOutput: "text-tags",
		});
		const tokenEstimator = createTokenEstimator();

		// 第 1 轮：触发茶楼动态世界书 + 第一轮局面
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-variant-s",
			parentId: "a0",
			role: "user",
			raw: "我迈步走上茶楼雅间。",
		});
		const assembled1 = await assembleContext({
			template,
			budgetTokens: 16_000,
			storyId: "s-variant-s",
			nodeId: u1.id,
			providers,
			tokenEstimator,
		});
		const compiled1 = compileTurnContext({
			assembled: assembled1,
			budgetTokens: 16_000,
			tokenEstimator,
		});

		// 第 2 轮：推进历史、切换动态世界书与局面
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-variant-s",
			parentId: u1.id,
			role: "assistant",
			raw: "沈如晦拎起粗陶茶壶往桌心一搁，抬眼打量你靴帮上的黄泥。",
		});
		const u2 = store.appendNode({
			id: "u2",
			storyId: "s-variant-s",
			parentId: a1.id,
			role: "user",
			raw: "我转身下楼去看渡船的风灯。",
		});
		situationText = "第二轮局面：后院传来拴马响，渡船已靠岸。";

		const assembled2 = await assembleContext({
			template,
			budgetTokens: 16_000,
			storyId: "s-variant-s",
			nodeId: u2.id,
			providers,
			tokenEstimator,
		});
		const compiled2 = compileTurnContext({
			assembled: assembled2,
			budgetTokens: 16_000,
			tokenEstimator,
		});

		expect(compiled1.ir.historyBlocks.length).toBeGreaterThan(0);
		expect(compiled2.ir.historyBlocks.length).toBeGreaterThan(
			compiled1.ir.historyBlocks.length,
		);
		expect(compiled1.ir.hotSuffix.some((m) => m.content.includes("茶楼"))).toBe(
			true,
		);
		expect(compiled2.ir.hotSuffix.some((m) => m.content.includes("渡船"))).toBe(
			true,
		);
		expect(
			compiled1.ir.coldPrefix.some((m) => m.content.includes("局面")),
		).toBe(false);
		expect(
			compiled2.ir.coldPrefix.some((m) => m.content.includes("局面")),
		).toBe(false);

		const breakpoints1 = compiled1.ir.cache.breakpoints;
		const breakpoints2 = compiled2.ir.cache.breakpoints;
		expect(breakpoints1).toBeDefined();
		expect(breakpoints2).toBeDefined();
		const bp1Index1 = breakpoints1?.bp1MessageIndex;
		const bp1Index2 = breakpoints2?.bp1MessageIndex;
		expect(bp1Index1).not.toBeNull();
		expect(bp1Index2).not.toBeNull();
		if (bp1Index1 === null || bp1Index1 === undefined) {
			throw new Error("第一次编译缺少 BP1 断点");
		}
		if (bp1Index2 === null || bp1Index2 === undefined) {
			throw new Error("第二次编译缺少 BP1 断点");
		}
		expect(bp1Index1).toBeGreaterThanOrEqual(0);
		expect(bp1Index2).toBe(bp1Index1);
		expect(compiled1.cache.degraded).toBe(false);
		expect(compiled2.cache.degraded).toBe(false);

		const bp1Slice1 = compiled1.messages.slice(0, bp1Index1 + 1);
		const bp1Slice2 = compiled2.messages.slice(0, bp1Index2 + 1);
		expect(bp1Slice1).toEqual(bp1Slice2);
		const bp1Bytes1 = Buffer.from(JSON.stringify(bp1Slice1), "utf8");
		const bp1Bytes2 = Buffer.from(JSON.stringify(bp1Slice2), "utf8");
		expect(bp1Bytes1.equals(bp1Bytes2)).toBe(true);
		expect(sha256Hex(bp1Bytes1.toString("utf8"))).toBe(
			sha256Hex(bp1Bytes2.toString("utf8")),
		);

		// Anthropic 断点预处理下 BP1 系统块同样逐字节一致
		const prep1 = prepareBreakpointMessages(
			compiled1.messages,
			breakpoints1,
			"anthropic-messages",
		);
		const prep2 = prepareBreakpointMessages(
			compiled2.messages,
			breakpoints2,
			"anthropic-messages",
		);
		expect(prep1.plan?.bp1Index).toBe(prep2.plan?.bp1Index);
		expect(
			Buffer.from(
				JSON.stringify(
					prep1.messages.slice(0, (prep1.plan?.bp1Index ?? 0) + 1),
				),
				"utf8",
			).equals(
				Buffer.from(
					JSON.stringify(
						prep2.messages.slice(0, (prep2.plan?.bp1Index ?? 0) + 1),
					),
					"utf8",
				),
			),
		).toBe(true);

		// WRITING_CONTRACT 在两轮中均保持完全一致的静态字节
		expect(compiled1.ir.contract?.content).toBe(WRITING_CONTRACT);
		expect(compiled2.ir.contract?.content).toBe(WRITING_CONTRACT);
		expect(compiled1.messages.some((m) => m.content === WRITING_CONTRACT)).toBe(
			true,
		);
		expect(compiled2.messages.some((m) => m.content === WRITING_CONTRACT)).toBe(
			true,
		);
	});

	it("REPLACE_SYSTEM_PROMPT 与 TRUNCATE_CONTINUE_SYSTEM_PROMPT 黄金校验且通过 rewriteFloorSegment 精确下发", async () => {
		expect(REPLACE_SYSTEM_PROMPT).toBe(EXPECTED_REPLACE_SYSTEM_PROMPT);
		expect(REPLACE_SYSTEM_PROMPT.includes("\r")).toBe(false);
		expect(sha256Hex(REPLACE_SYSTEM_PROMPT)).toBe(EXPECTED_REPLACE_SHA256);
		expect(REPLACE_SYSTEM_PROMPT).toContain("零引号、零解释、零前后缀");
		expect(REPLACE_SYSTEM_PROMPT).toContain("避开与紧邻前文重复的动作词或意象");
		expect(REPLACE_SYSTEM_PROMPT).toContain("严守既定物理状态与角色知情边界");

		expect(TRUNCATE_CONTINUE_SYSTEM_PROMPT).toBe(
			EXPECTED_TRUNCATE_CONTINUE_SYSTEM_PROMPT,
		);
		expect(TRUNCATE_CONTINUE_SYSTEM_PROMPT.includes("\r")).toBe(false);
		expect(sha256Hex(TRUNCATE_CONTINUE_SYSTEM_PROMPT)).toBe(
			EXPECTED_TRUNCATE_CONTINUE_SHA256,
		);
		expect(TRUNCATE_CONTINUE_SYSTEM_PROMPT).toContain(
			"零引号、零解释、零前后缀",
		);
		expect(TRUNCATE_CONTINUE_SYSTEM_PROMPT).toContain("严禁重复前缀内容");
		expect(TRUNCATE_CONTINUE_SYSTEM_PROMPT).toContain(
			"不吃书、不借不知情角色剧透",
		);

		const { store } = openTempStore();
		store.createStory({ id: "s-corr", title: "精修与截断续写提示词校验" });
		const raw =
			"无影灯泛着冷白光，她戴好乳胶手套停了半秒。\n\n她眉头微蹙，空气瞬间凝固。\n\n她抬起头，把记录板推向你。";
		store.appendNode({
			id: "a1",
			storyId: "s-corr",
			parentId: null,
			role: "assistant",
			raw,
		});

		const replaceMock = createRecordingCompleteClient(
			"她拉低无影灯罩，用无齿镊拨开衣料，取过钢尺量完深度，在记录板上落下一笔。",
		);
		const replaced = await rewriteFloorSegment({
			store,
			client: replaceMock.client,
			storyId: "s-corr",
			nodeId: "a1",
			quote: "她眉头微蹙，空气瞬间凝固。",
			instruction: "去掉 AI 套话，改为法医具体动作白描",
			mode: "replace",
		});
		expect(replaceMock.requests).toHaveLength(1);
		expect(replaceMock.requests[0]?.messages[0]).toEqual({
			role: "system",
			content: REPLACE_SYSTEM_PROMPT,
		});

		const truncateMock = createRecordingCompleteClient(
			"走廊尽头忽然传来铁门合拢的闷响，她合上记录板抬眼看向你：“时间比报告早了两个小时。”",
		);
		await rewriteFloorSegment({
			store,
			client: truncateMock.client,
			storyId: "s-corr",
			nodeId: replaced.node.id,
			quote:
				"她拉低无影灯罩，用无齿镊拨开衣料，取过钢尺量完深度，在记录板上落下一笔。",
			instruction: "从这里续写走廊来人打断的悬疑转折",
			mode: "truncate_continue",
		});
		expect(truncateMock.requests).toHaveLength(1);
		expect(truncateMock.requests[0]?.messages[0]).toEqual({
			role: "system",
			content: TRUNCATE_CONTINUE_SYSTEM_PROMPT,
		});
	});
});
