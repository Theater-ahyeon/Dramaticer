import { describe, expect, it } from "vitest";
import { parseImportedPresets } from "../src/features/studios/studio-import-parsers";

describe("当前写作预设导入", () => {
	it("使用运行中的采样值和提示排列，不把其他连接设置带进写作库", () => {
		const prompts = [{ identifier: "main", content: "侧耳听潮" }];
		const prompt_order = [
			{ character_id: 100001, order: [{ identifier: "main", enabled: true }] },
		];
		const extensions = {
			regex_scripts: [
				{ id: "example", findRegex: "/海/", replaceString: "湖" },
			],
			SPreset: { MacroNest: true },
		};
		const [preset] = parseImportedPresets(
			JSON.stringify({
				main_api: "openai",
				selected_proxy: "unrelated",
				oai_settings: {
					preset_settings_openai: "潮汐",
					temp_openai: 0.7,
					temperature: 1,
					top_p_openai: 0.8,
					openai_max_tokens: 32768,
					openai_max_context: 2000000,
					freq_pen_openai: 0,
					pres_pen_openai: 0,
					prompts,
					prompt_order,
					extensions,
					custom_include_headers: "unrelated",
					custom_url: "unrelated",
					reverse_proxy: "unrelated",
					api_key: "unrelated",
				},
				extension_settings: {
					connectionManager: { selectedProfile: "unrelated" },
				},
			}),
			"presets.json",
		);
		expect(preset?.name).toBe("潮汐");
		expect(preset?.isDefault).toBe(false);
		expect(JSON.parse(preset?.rawJson ?? "{}")).toMatchObject({
			temperature: 0.7,
			top_p: 0.8,
			frequency_penalty: 0,
			presence_penalty: 0,
			openai_max_tokens: 32768,
			openai_max_context: 2000000,
			prompts,
			prompt_order,
			extensions,
		});
		expect(preset?.rawJson).not.toContain("unrelated");
	});

	it("缺少提示的整份设置不能冒充预设写入库", () => {
		expect(() =>
			parseImportedPresets(
				'{"oai_settings":{"custom_include_headers":"unrelated"}}',
				"presets.json",
			),
		).toThrow(/提示/);
	});
});
