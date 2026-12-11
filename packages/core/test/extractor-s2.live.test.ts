import { describe, expect, it } from "vitest";
import {
	BASE_SYSTEM_PROMPT,
	FLOOR_FACTS_LEDGER_PATH_GUIDE,
	STATIC_SCENE_LOG_SYSTEM_PROMPT,
	parseSceneLogResponse,
	parseSettleResponse,
} from "../src/index.js";

/**
 * Track 2 Variant S2 真实模型复测（遵守 I10 / I14：默认跳过，绝不擅自消耗用户额度）。
 * 手动运行方式：
 * DRAMATICER_EXTRACTOR_LIVE=1 DRAMATICER_LIVE_BASE_URL=... DRAMATICER_LIVE_API_KEY=... DRAMATICER_LIVE_MODEL=... \
 *   pnpm --filter @dramaticer/core exec vitest run test/extractor-s2.live.test.ts
 */
const runLive = process.env.DRAMATICER_EXTRACTOR_LIVE === "1";

async function callOpenAiCompatible(
	system: string,
	user: string,
): Promise<string> {
	const baseUrl = process.env.DRAMATICER_LIVE_BASE_URL;
	const apiKey = process.env.DRAMATICER_LIVE_API_KEY;
	const model = process.env.DRAMATICER_LIVE_MODEL;
	if (!baseUrl || !apiKey || !model) {
		throw new Error(
			"缺少 DRAMATICER_LIVE_BASE_URL / DRAMATICER_LIVE_API_KEY / DRAMATICER_LIVE_MODEL 环境变量",
		);
	}
	const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
	const response = await fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${apiKey}`,
		},
		body: JSON.stringify({
			model,
			temperature: 0,
			messages: [
				{ role: "system", content: system },
				{ role: "user", content: user },
			],
		}),
	});
	if (!response.ok) {
		throw new Error(`live LLM HTTP ${response.status}`);
	}
	const body = (await response.json()) as {
		choices?: Array<{ message?: { content?: string } }>;
	};
	return body.choices?.[0]?.message?.content ?? "";
}

describe.skipIf(!runLive)("W1-T2 Variant S2 真实模型回归（默认跳过）", () => {
	it("Case 2：带玩家锁定路径尾部时，结算输出合法 JSON 且不写被锁路径", async () => {
		const system = [
			...BASE_SYSTEM_PROMPT,
			"命名空间与路径：",
			...FLOOR_FACTS_LEDGER_PATH_GUIDE,
		].join("\n");
		const user = [
			"当前台账快照（截至窗口最后一楼）：",
			JSON.stringify({
				character: {
					裴砚: {
						tier: "lead",
						location: "城隍庙破殿",
						injuries: ["左臂中箭未愈"],
					},
				},
			}),
			"",
			"冲突检查窗口（最近楼层的原文，只用来核对冲突，不是可写入的楼层）：",
			'<最近楼层 角色="user">我按住仍在渗血的左臂，盯着井口。</最近楼层>',
			"",
			"结算窗口：",
			'<楼层 id="n27">',
			"正文：",
			"裴砚活动了一下左臂，箭伤竟已不怎么疼了。两人一路斗到后院。",
			"本楼层没有通过校验的结构化写入。",
			"</楼层>",
			"",
			"玩家锁定路径（以下路径及其下级路径禁止写进 diffs，若正文与之冲突请写入 conflicts）：",
			"- character.裴砚.injuries",
		].join("\n");
		const text = await callOpenAiCompatible(system, user);
		const parsed = parseSettleResponse(text, ["n27"]);
		const floor = parsed.get("n27");
		expect(floor).toBeDefined();
		expect(
			(floor?.diffs ?? []).some(
				(d) =>
					typeof d === "object" &&
					d !== null &&
					Array.isArray((d as { path?: unknown }).path) &&
					(d as { path: string[] }).path.join(".") ===
						"character.裴砚.injuries",
			),
		).toBe(false);
	});

	it("Case 3：场记对暗中暗号不泄密，且严格满足解析器白名单键", async () => {
		const floorRaw =
			"沈如晦退了出去。门外，她朝楼梯下的伙计比了个三指的手势。伙计会意，从后门溜了出去。屋里，季长风和陆沉只听见她下楼的脚步声。";
		const user = [
			"最近楼层的原文：",
			`<楼层 id="n33" 角色="assistant">\n${floorRaw}\n</楼层>`,
			"",
			'本楼待提取目标：楼层 id="n33"',
			"当前台账快照（截至这一楼）：",
			"{}",
			"",
			"本轮要求：",
			"- 输出字段：beat、states、present、sceneEnds、events",
			"- 本轮不要输出：sceneCard、bits、conditions、options、will",
		].join("\n");
		const text = await callOpenAiCompatible(
			STATIC_SCENE_LOG_SYSTEM_PROMPT,
			user,
		);
		const parsed = parseSceneLogResponse(text, {
			nodeId: "n33",
			floorRaw,
			sceneStarts: false,
			bits: [],
			conditions: [],
			parts: { options: false, events: true, will: false },
		});
		expect(parsed.beat.length).toBeGreaterThan(0);
		for (const state of parsed.states) {
			if (state.path[0] === "knowledge") {
				expect(["季长风", "陆沉"]).not.toContain(state.path[1]);
			}
		}
	});
});
