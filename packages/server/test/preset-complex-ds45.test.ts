import { describe, expect, it } from "vitest";
import {
	bindPreset,
	buildComplexPreset,
	createStory,
	enableCompatPreset,
	messagesContain,
	readPresetReport,
	runTurn,
	simplePreset,
	startRecordingServer,
} from "./preset-ds45-test-support.js";

const SAMPLING_PRESET = {
	temperature: "0",
	top_p: "0.6",
	top_k: "40",
	top_a: "0.5",
	min_p: "0.05",
	frequency_penalty: "0.2",
	presence_penalty: 0.3,
	repetition_penalty: "1.1",
	openai_max_context: "8192",
	openai_max_tokens: "1024",
	thinking_budget_tokens: "256",
	seed: "0",
	n: "1",
	reasoning_effort: "low",
	assistant_prefill: "从此刻继续",
	prompt_post_processing: "merge_consecutive",
	prompts: [
		{
			identifier: "main",
			name: "主体",
			role: "system",
			content: "SAMPLING_GAP_MARKER",
			enabled: true,
		},
	],
	prompt_order: [
		{
			character_id: 100001,
			order: [{ identifier: "main", enabled: true }],
		},
	],
};

describe("复杂预设热切与真实采样透传（ds45）", () => {
	it("411 定义复杂预设 A 热切 B 后下一次真实 writer 请求使用 B，第二故事不受污染", async () => {
		const { running, client } = await startRecordingServer();
		const { origin } = running;
		const markerA = "COMPLEX_PRESET_A_MARKER_7f3a";
		const markerB = "COMPLEX_PRESET_B_MARKER_9c1d";
		const markerC = "COMPLEX_PRESET_C_MARKER_2b8e";
		const presetA = buildComplexPreset("复杂预设A", markerA);
		const presetB = buildComplexPreset("复杂预设B", markerB);
		const presetC = buildComplexPreset("复杂预设C", markerC);

		const storyA = await createStory(origin, "复杂预设热切故事");
		const boundA = await bindPreset(
			origin,
			storyA,
			JSON.stringify(presetA),
			presetA.name,
			{ presetLibraryId: null },
		);
		expect(boundA.preset?.total).toBe(91);
		expect(boundA.report.inHistory).toBe(1);
		expect(
			boundA.entries.some((entry) => entry.content.includes(markerA)),
		).toBe(true);
		const reportA = await readPresetReport(origin, storyA);
		expect(reportA.report?.totalEntries).toBe(411);
		expect(reportA.report?.enabledEntries).toBe(91);
		await enableCompatPreset(origin, storyA);

		const storyC = await createStory(origin, "第二故事对照");
		const presetCRaw = simplePreset(markerC);
		await bindPreset(origin, storyC, presetCRaw, "第二故事预设", {
			presetLibraryId: null,
		});
		await enableCompatPreset(origin, storyC);

		const firstA = await runTurn(origin, client, storyA, "第一步");
		expect(messagesContain(firstA, markerA)).toBe(true);
		expect(messagesContain(firstA, markerB)).toBe(false);
		const firstC = await runTurn(origin, client, storyC, "第一步");
		expect(messagesContain(firstC, markerC)).toBe(true);
		expect(messagesContain(firstC, markerA)).toBe(false);

		await bindPreset(origin, storyA, JSON.stringify(presetB), presetB.name, {
			presetLibraryId: null,
		});
		const secondA = await runTurn(origin, client, storyA, "第二步");
		expect(messagesContain(secondA, markerB)).toBe(true);
		expect(messagesContain(secondA, markerA)).toBe(false);
		const secondC = await runTurn(origin, client, storyC, "第二步");
		expect(messagesContain(secondC, markerC)).toBe(true);
		expect(messagesContain(secondC, markerA)).toBe(false);
		expect(messagesContain(secondC, markerB)).toBe(false);
	});

	it("采样参数核对：top_p/频率/存在惩罚进入 writer 请求，其余不支持字段保持跳过与报告", async () => {
		const { running, client } = await startRecordingServer();
		const { origin } = running;
		const storyId = await createStory(origin, "采样参数核对");
		const bound = await bindPreset(
			origin,
			storyId,
			JSON.stringify(SAMPLING_PRESET),
			"采样核对预设",
			{ presetLibraryId: null },
		);
		expect(bound.entries.map((entry) => entry.content)).toEqual([
			"SAMPLING_GAP_MARKER",
		]);
		const report = await readPresetReport(origin, storyId);
		const conflicts = report.report?.conflicts ?? [];
		for (const conflict of [
			"sampling:top_k=40",
			"sampling:top_a=0.5",
			"sampling:min_p=0.05",
			"sampling:repetition_penalty=1.1",
			"sampling:seed=0",
			"sampling:n=1",
			"sampling:openai_max_context=8192",
		]) {
			expect(conflicts.some((item) => item.includes(conflict))).toBe(true);
		}
		expect(
			conflicts.some((item) => item.includes("thinking_budget_tokens")),
		).toBe(true);
		expect(
			conflicts.some((item) => item.includes("prompt_post_processing")),
		).toBe(true);
		expect(conflicts.some((item) => item.includes("sampling:top_p"))).toBe(
			false,
		);
		expect(
			conflicts.some((item) => item.includes("sampling:frequency_penalty")),
		).toBe(false);
		expect(
			conflicts.some((item) => item.includes("sampling:presence_penalty")),
		).toBe(false);
		expect(
			conflicts.some((item) => item.includes("sampling:temperature")),
		).toBe(false);
		expect(
			conflicts.some((item) => item.includes("sampling:reasoning_effort")),
		).toBe(false);

		const settings = running.store.getStorySettings(storyId);
		expect(settings.temperature).toBe(0);
		expect(settings.maxTokens).toBe(1024);
		expect(settings.reasoning).toBe("low");

		const requests = await runTurn(origin, client, storyId, "采样核对一步");
		const writer = requests.find((request) =>
			request.messages.some(
				(message) =>
					typeof message.content === "string" &&
					message.content.includes("SAMPLING_GAP_MARKER"),
			),
		);
		expect(writer).toBeDefined();
		if (writer === undefined) return;
		expect(writer.temperature).toBe(0);
		expect(writer.maxTokens).toBe(1024);
		expect(writer.reasoning).toBe("low");
		expect(writer.topP).toBe(0.6);
		expect(writer.frequencyPenalty).toBe(0.2);
		expect(writer.presencePenalty).toBe(0.3);
		expect(writer.topK).toBeUndefined();
		expect(writer.topA).toBeUndefined();
		expect(writer.minP).toBeUndefined();
		expect(writer.repetitionPenalty).toBeUndefined();
		expect(writer.seed).toBeUndefined();
		expect(writer.thinkingBudgetTokens).toBeUndefined();
		expect(writer.promptPostProcessing).toBeUndefined();
		expect(
			writer.messages.some(
				(message) =>
					message.role === "assistant" && message.content === "从此刻继续",
			),
		).toBe(true);
	});
});
