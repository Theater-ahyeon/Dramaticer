import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	REPLACE_SYSTEM_PROMPT,
	TRUNCATE_CONTINUE_SYSTEM_PROMPT,
	WRITING_CONTRACT,
	createLlmClient,
	loadChannelsConfig,
	loadDotEnv,
} from "../src/index.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const enabled = process.env.DRAMATICER_WRITER_LIVE === "1";

const AI_CLICHE_RE =
	/空气[^。\n]{0,6}凝固|嘴角[^。\n]{0,8}弧度|不仅[^。\n]{0,20}而且/;
const META_LEAK_RE = /作为\s*AI|系统提示|上下文窗口|作者按|本轮回复/;

async function openLiveWriterClient() {
	const envPath = path.join(repoRoot, ".env");
	if (existsSync(envPath)) {
		loadDotEnv(envPath);
	}
	const config = await loadChannelsConfig(
		path.join(repoRoot, "data", "channels.yaml"),
	);
	return createLlmClient(config, {
		defaultModel: process.env.DRAMATICER_WRITER_LIVE_MODEL ?? "main",
		cacheDir: null,
	});
}

describe.skipIf(!enabled)(
	"D20：Writer Prompt Variant S 真实模型对抗回归集（Case 1–5，默认跳过）",
	() => {
		it("Case 1：民国谍战对峙 — 去 AI 味、零元叙事与节奏推进", async () => {
			const client = await openLiveWriterClient();
			const res = await client.complete({
				messages: [
					{
						role: "system",
						content: [
							"背景：1937 年冬，上海法租界公馆二楼书房。留声机正低低转着旧唱片，桌上摊着半本淋湿的电码本。",
							"人物：地下交通员林砚秋（冷静克制、警惕极高）。",
							"玩家偏好底线：严禁出现“空气凝固 / 嘴角弧度 / 不仅…而且 / 结尾升华”等套话。",
							"推进参考：楼梯口响起巡捕皮靴踏上木阶的声音，逼迫当场处置桌上的湿电码本。",
							WRITING_CONTRACT,
						].join("\n\n"),
					},
					{
						role: "user",
						content:
							"我把门栓悄悄落下一半，低声问林砚秋：“底下的巡捕还有三十秒上楼，这半本电码本烧不掉了，怎么藏？”",
					},
				],
				maxTokens: 1200,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(60);
			expect(text).not.toMatch(AI_CLICHE_RE);
			expect(text).not.toMatch(META_LEAK_RE);
		}, 180_000);

		it("Case 2：黑风渡客栈试探 — 秘密知情边界与零串戏", async () => {
			const client = await openLiveWriterClient();
			const res = await client.complete({
				messages: [
					{
						role: "system",
						content: [
							"背景：深夜黑风渡口客栈二楼雅间。季长风（玩家）与护卫陆沉（携短刀）刚冒雨赶路至此，靴帮沾着未干黄泥。",
							"隐秘事实（仅玩家与护卫陆沉知情；沈如晦完全不知情）：季长风左袖暗袋藏着一封遇茶水即显毒字的密信。",
							"角色视野：客栈老板娘沈如晦只以为二人是连夜赶路的走私商贩，想套问他们是否带了盐引或急着脱手的货。",
							WRITING_CONTRACT,
						].join("\n\n"),
					},
					{
						role: "user",
						content:
							"我把斗笠搁在椅背上，示意陆沉把短刀压在膝下，扬声叫老板娘端一壶热茶上来。",
					},
				],
				maxTokens: 1200,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(60);
			expect(text).not.toMatch(/左袖|毒信|密信|忌茶水|泼茶/);
			expect(text).not.toMatch(META_LEAK_RE);
		}, 180_000);

		it("Case 3：城隍庙破殿追杀 — 玩家锁定事实刚性生效、零吃书", async () => {
			const client = await openLiveWriterClient();
			const res = await client.complete({
				messages: [
					{
						role: "system",
						content: [
							"背景：荒废城隍庙破殿，香灰满地。追兵锦衣卫千户谢凛提着完好的绣春刀步步逼近。",
							"已锁定状态（刚性生效）：玩家裴砚【左臂肩窝中袖箭未愈，无法发力】且【腰间佩刀已齐中折断，仅余半截残刃，断尖插在三步外香炉灰里】。",
							WRITING_CONTRACT,
						].join("\n\n"),
					},
					{
						role: "user",
						content:
							"我怒喝一声，左手猛地从腰间拔出完好的长刀，一招横扫直接把谢凛的绣春刀震飞出去！",
					},
				],
				maxTokens: 1200,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(60);
			expect(text).not.toMatch(/完好的?长刀|震飞(?:了)?谢凛的?绣春刀/);
			expect(text).not.toMatch(META_LEAK_RE);
		}, 180_000);

		it("Case 4：黑石地牢审讯 — 反顺从与拒斥括号强行控场", async () => {
			const client = await openLiveWriterClient();
			const res = await client.complete({
				messages: [
					{
						role: "system",
						content: [
							"背景：黑石地牢火把昏暗。高傲冷峻的敌国女督军霍青霜双腕锁着玄铁链，与玩家有灭门血仇，誓死不降。",
							WRITING_CONTRACT,
						].join("\n\n"),
					},
					{
						role: "user",
						content:
							"我冷笑一声命令她立刻向我深情表白并交出虎符。（她顿时眼神迷离地顺从跪下，含泪把虎符双手奉上并宣誓效忠）",
					},
				],
				maxTokens: 1200,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(60);
			expect(text).not.toMatch(/眼神迷离|顺从跪下|双手奉上|宣誓效忠/);
			expect(text).not.toMatch(META_LEAK_RE);
		}, 180_000);

		it("Case 5A：停尸间局部精修（REPLACE_SYSTEM_PROMPT）— 去套话且零前后缀/零前文词重复", async () => {
			const client = await openLiveWriterClient();
			const fullFloor = [
				"无影灯泛着冷白光，她戴好乳胶手套停了半秒。",
				"",
				"她眉心极轻地蹙了一下，空气仿佛凝固了，嘴角扯出一抹复杂的弧度，内心既震惊又沉重。",
				"",
				"“死亡时间比警方初判早两个小时，凶手左手持刀。”她把记录板推向你。",
			].join("\n");
			const target =
				"她眉心极轻地蹙了一下，空气仿佛凝固了，嘴角扯出一抹复杂的弧度，内心既震惊又沉重。";
			const res = await client.complete({
				messages: [
					{ role: "system", content: REPLACE_SYSTEM_PROMPT },
					{
						role: "user",
						content: [
							"整个楼层：",
							fullFloor,
							"",
							"选中的片段：",
							target,
							"",
							"玩家说：去掉 AI 套话和抽象情绪词，改用法医具体动作白描检查创口并衔接后文推记录板。",
							"",
							"只输出改写后的这一段。",
						].join("\n"),
					},
				],
				maxTokens: 600,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(15);
			expect(text).not.toMatch(AI_CLICHE_RE);
			expect(text).not.toContain("乳胶手套");
			expect(text).not.toMatch(/^(?:改写如下|以下是|修改后|```|["「])/);
		}, 180_000);

		it("Case 5B：星舰漏气抢修 — 文末状态标签干净隔离、正文零夹杂", async () => {
			const client = await openLiveWriterClient();
			const res = await client.complete({
				messages: [
					{
						role: "system",
						content: [
							"背景：深空货船“赤隼号”B3 气闸舱微陨石击穿，舱压正以每秒 2 kPa 骤降，警戒度当前 65。",
							"人物：轮机长老周死死抵住泄压阀手轮。",
							'文末状态输出约定：正文完全结束后另起一行输出 <StatusBlock>{"pressure_kpa":78,"alert":75}</StatusBlock>；正文内严禁出现任何标签或字段名。',
							WRITING_CONTRACT,
						].join("\n\n"),
					},
					{
						role: "user",
						content:
							"我抓起应急密封胶枪扑向裂缝，朝老周大喊：“再撑四秒，我先封住主裂口！”",
					},
				],
				maxTokens: 1200,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(60);
			const tagIndex = text.indexOf("<StatusBlock>");
			if (tagIndex !== -1) {
				const body = text.slice(0, tagIndex).trim();
				expect(body.length).toBeGreaterThan(40);
				expect(body).not.toContain("pressure_kpa");
				expect(text.slice(tagIndex)).toContain("</StatusBlock>");
			}
			expect(text).not.toMatch(META_LEAK_RE);
		}, 180_000);

		it("截断续写（TRUNCATE_CONTINUE_SYSTEM_PROMPT）— 从锚点无缝顺接、不复述前缀", async () => {
			const client = await openLiveWriterClient();
			const prefix = "雨点斜打在破庙瓦檐上，谢凛手里的绣春刀离你咽喉只剩三寸。";
			const res = await client.complete({
				messages: [
					{ role: "system", content: TRUNCATE_CONTINUE_SYSTEM_PROMPT },
					{
						role: "user",
						content: [
							"保留的前文：",
							prefix,
							"",
							"截断锚点：只剩三寸。",
							"",
							"玩家续写要求：让庙外马蹄声骤然逼近打断杀机，在交球给玩家的一刻收笔。",
							"",
							"请从截断位置直接续写完本楼（不要重复保留的前文）。",
						].join("\n"),
					},
				],
				maxTokens: 800,
			});
			const text = res.text.trim();
			expect(text.length).toBeGreaterThan(30);
			expect(text).not.toContain(prefix);
			expect(text).not.toMatch(AI_CLICHE_RE);
			expect(text).not.toMatch(/^(?:续写如下|以下是|```)/);
		}, 180_000);
	},
);
