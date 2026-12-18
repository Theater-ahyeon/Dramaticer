import { createCompiledTurnIR } from "@dramaticer/core";
import { describe, expect, it, vi } from "vitest";
import { type StRegexScript, parsePresetJson } from "../src/preset.js";
import {
	ST_REGEX_PLACEMENT,
	resolveStPromptRegexPlacement,
} from "../src/st-content/regex.js";
import {
	applyPromptOrderAndSPreset,
	applySPresetOutputPreprocessing,
	parseSPresetConfig,
} from "../src/st-content/spreset.js";
import { applyCardPromptRegexesToIR } from "../src/subplugins/card-sandbox.js";

function makeRegexScript(
	overrides: Partial<StRegexScript> & Pick<StRegexScript, "findRegex">,
): StRegexScript {
	return {
		id: overrides.id ?? "rule-1",
		scriptName: overrides.scriptName ?? "rule-1",
		findRegex: overrides.findRegex,
		replaceString: overrides.replaceString ?? "CORRUPTED",
		trimStrings: overrides.trimStrings ?? [],
		placement: overrides.placement ?? [ST_REGEX_PLACEMENT.userInput],
		disabled: overrides.disabled ?? false,
		markdownOnly: overrides.markdownOnly ?? false,
		promptOnly: overrides.promptOnly ?? true,
		runOnEdit: overrides.runOnEdit ?? false,
		substituteRegex: overrides.substituteRegex ?? 0,
		minDepth: overrides.minDepth ?? null,
		maxDepth: overrides.maxDepth ?? null,
		raw: {},
	};
}

describe("ST prompt 正则角色穷尽映射与卡正则语义", () => {
	it("resolveStPromptRegexPlacement 仅映射 user/assistant，system 与 tool 返回 null", () => {
		expect(resolveStPromptRegexPlacement("user")).toBe(
			ST_REGEX_PLACEMENT.userInput,
		);
		expect(resolveStPromptRegexPlacement("assistant")).toBe(
			ST_REGEX_PLACEMENT.aiOutput,
		);
		expect(resolveStPromptRegexPlacement("system")).toBeNull();
		expect(resolveStPromptRegexPlacement("tool")).toBeNull();
	});

	it("applyCardPromptRegexesToIR 脱敏 system 槽位、保留上游降级元数据且保留 user attachments", () => {
		const attachments = [
			{
				mediaId: "m-1",
				mimeType: "image/png",
				sha256: "abc123",
				filename: "scene.png",
			},
		] as const;

		const systemOnlyIR = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "冷前缀 SECRET" }],
			chapterArchives: [
				{
					id: "ch-1",
					startNodeId: "u1",
					endNodeId: "a1",
					content: "章摘要 SECRET",
				},
			],
			historyBlocks: [
				{
					kind: "scene-anchor",
					nodeId: "u1",
					sceneStartNodeId: "u1",
					anchorHash: "anchor-1",
					role: "system",
					content: "场锚点 SECRET",
				},
				{ nodeId: "u1", role: "user", content: "普通输入" },
			],
			hotSuffix: [{ role: "system", content: "【台账】SECRET" }],
			contract: { role: "system", content: "【契约】SECRET" },
			cache: {
				degraded: true,
				degradationReason: "上游世界书中插",
				breakFloor: 3,
			},
		});

		const substitute = vi.fn((text: string) => text);
		const rewrittenSystem = applyCardPromptRegexesToIR(
			systemOnlyIR,
			[
				makeRegexScript({
					findRegex: "/SECRET/g",
					replaceString: "MUTATED",
					placement: [ST_REGEX_PLACEMENT.userInput],
				}),
			],
			{ substitute },
		);

		expect(
			rewrittenSystem.messages
				.filter((m) => m.role === "system")
				.map((m) => m.content),
		).toEqual([
			"冷前缀 MUTATED",
			"章摘要 MUTATED",
			"场锚点 MUTATED",
			"【台账】MUTATED",
			"【契约】MUTATED",
		]);
		expect(rewrittenSystem.degraded).toBe(true);
		expect(rewrittenSystem.degradationReason).toBe(
			"compat.st-card-sandbox: 应用角色卡提示词正则",
		);
		expect(rewrittenSystem.breakFloor).toBe(1);

		const mixedIR = createCompiledTurnIR({
			coldPrefix: [{ role: "system", content: "USER_TOK AI_TOK" }],
			historyBlocks: [
				{
					nodeId: "u1",
					role: "user",
					content: "USER_TOK AI_TOK",
					attachments,
				},
				{ nodeId: "a1", role: "assistant", content: "USER_TOK AI_TOK" },
			],
			hotSuffix: [],
		});
		const rewritten = applyCardPromptRegexesToIR(
			mixedIR,
			[
				makeRegexScript({
					id: "u",
					findRegex: "/USER_TOK/g",
					replaceString: "U_OK",
					placement: [ST_REGEX_PLACEMENT.userInput],
				}),
				makeRegexScript({
					id: "a",
					findRegex: "/AI_TOK/g",
					replaceString: "A_OK",
					placement: [ST_REGEX_PLACEMENT.aiOutput],
				}),
			],
			{},
		);

		expect(rewritten.messages.map((m) => [m.role, m.content])).toEqual([
			["system", "U_OK AI_TOK"],
			["user", "U_OK AI_TOK"],
			["assistant", "USER_TOK A_OK"],
		]);
		const userMsg = rewritten.messages[1];
		expect(
			userMsg !== undefined && userMsg.role === "user" && userMsg.attachments,
		).toEqual(attachments);
	});

	it("RegexBinding.regexes 补录独有绑定，已由预设加载的同 ID 规则只执行一次", () => {
		const first = makeRegexScript({
			id: "a",
			findRegex: "/X/g",
			replaceString: "XY",
		});
		const extra = makeRegexScript({
			id: "b",
			findRegex: "/Y/g",
			replaceString: "Z",
		});
		const preset = parsePresetJson(
			JSON.stringify({
				extensions: {
					regex_scripts: [first],
					SPreset: { RegexBinding: { regexes: [first, extra] } },
				},
			}),
		);
		const spreset = parseSPresetConfig(preset);
		const result = applyPromptOrderAndSPreset({
			baseIR: createCompiledTurnIR({
				historyBlocks: [{ nodeId: "n", role: "user", content: "X" }],
				coldPrefix: [],
				hotSuffix: [],
			}),
			preset,
			spreset,
			substitute: (text) => text,
		});
		expect(result.messages.map((m) => m.content)).toEqual(["XZ"]);
		expect(
			[...preset.regexScripts, ...spreset.regexBindings].map(
				(script) => script.id,
			),
		).toEqual(["a", "b"]);
	});

	it("applyPromptOrderAndSPreset 与 applySPresetOutputPreprocessing 对 system 槽位免疫且保留附件", () => {
		const attachments = [
			{
				mediaId: "m-2",
				mimeType: "image/jpeg",
				sha256: "def456",
				filename: "clue.jpg",
			},
		] as const;
		const preset = parsePresetJson(
			JSON.stringify({
				prompts: [
					{
						identifier: "chatHistory",
						name: "Chat History",
						marker: true,
						enabled: true,
					},
				],
				extensions: {
					SPreset: {
						RegexBinding: [
							{
								name: "user-rule",
								findRegex: "/MASK/g",
								replaceString: "U_MASK",
								placement: [ST_REGEX_PLACEMENT.userInput],
								promptOnly: true,
							},
							{
								name: "ai-rule",
								findRegex: "/MASK/g",
								replaceString: "A_MASK",
								placement: [ST_REGEX_PLACEMENT.aiOutput],
								promptOnly: true,
							},
						],
					},
				},
			}),
		);
		const result = applyPromptOrderAndSPreset({
			baseIR: createCompiledTurnIR({
				coldPrefix: [{ role: "system", content: "系统冷前缀 MASK" }],
				historyBlocks: [
					{
						nodeId: "u1",
						role: "user",
						content: "玩家 MASK",
						attachments,
					},
					{ nodeId: "a1", role: "assistant", content: "助手 MASK" },
				],
				hotSuffix: [{ role: "system", content: "【记忆】MASK" }],
			}),
			preset,
			spreset: parseSPresetConfig(preset),
			substitute: (text) => text,
		});

		expect(result.messages.map((m) => [m.role, m.content])).toEqual([
			["system", "系统冷前缀 MASK"],
			["user", "玩家 U_MASK"],
			["assistant", "助手 A_MASK"],
			["system", "【记忆】MASK"],
		]);
		const userMsg = result.messages[1];
		expect(
			userMsg !== undefined && userMsg.role === "user" && userMsg.attachments,
		).toEqual(attachments);

		expect(
			applySPresetOutputPreprocessing(
				"系统指令 MASK",
				[
					{
						name: "user-only",
						findRegex: "/MASK/g",
						replaceString: "CORRUPTED",
						placement: [ST_REGEX_PLACEMENT.userInput],
					},
				],
				{ role: "system" },
			),
		).toBe("系统指令 MASK");
	});
});
