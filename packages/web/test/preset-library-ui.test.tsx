import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { GlobalSettings } from "../src/v4/GlobalSettings";
import { NewStoryDialog } from "../src/v4/NewStoryDialog";
import {
	PresetLibrarySection,
	formatPresetSummary,
} from "../src/v4/PresetLibrarySection";
import { PresetPicker } from "../src/v4/PresetPicker";

describe("全局预设库与新建故事随卡导预设 UI 与 API 客户端", () => {
	it("formatPresetSummary 按可用字段拼装可读摘要", () => {
		expect(
			formatPresetSummary({
				sizeBytes: 2048,
				promptCount: 12,
				enabledPromptCount: 8,
				regexCount: 2,
				temperature: 0.78,
				maxTokens: 2400,
			}),
		).toBe(
			"12 条提示词（启用 8） · 2 条正则 · 温度 0.78 · 最大输出 2400 · 2.0 KB",
		);

		expect(
			formatPresetSummary({
				sizeBytes: 512,
				promptCount: null,
				enabledPromptCount: null,
				regexCount: 0,
				temperature: null,
				maxTokens: null,
			}),
		).toBe("512 B");
	});

	it("PresetLibrarySection 与 GlobalSettings?section=presets 渲染预设库入口", () => {
		const sectionHtml = renderToStaticMarkup(<PresetLibrarySection />);
		expect(sectionHtml).toContain("预设库");
		expect(sectionHtml).toContain("导入预设（.json）");
		expect(sectionHtml).toContain("导入预设文件");

		const settingsHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings?section=presets"]}>
				<GlobalSettings />
			</MemoryRouter>,
		);
		expect(settingsHtml).toContain("预设库");
		expect(settingsHtml).toContain('data-testid="preset-library-section"');
	});

	it("NewStoryDialog 在导入角色卡面板提供预设选择器、默认不勾选的前端放行选项，并将创世工坊移至弹窗底部", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<NewStoryDialog initialMode="card" onClose={vi.fn()} />
			</MemoryRouter>,
		);

		// 3 张意图卡片不含「创世工坊」
		const fieldsetMatch =
			/<fieldset class="new-story-modes"[\s\S]*?<\/fieldset>/.exec(html);
		expect(fieldsetMatch).not.toBeNull();
		const fieldsetHtml = fieldsetMatch?.[0] ?? "";
		expect(fieldsetHtml).toContain("导入文件");
		expect(fieldsetHtml).toContain("原创故事");
		expect(fieldsetHtml).toContain("从原著开局");
		expect(fieldsetHtml).not.toContain("创世工坊");
		expect(html).toContain("导入角色卡");
		expect(html).toContain("导入聊天记录");
		expect(html).toContain("导入故事包");
		expect(html).toContain('data-testid="new-story-optional-fold"');

		// 弹窗底部保留前往创世工坊引导链接
		expect(html).toContain("前往创世工坊 →");

		// 提示词预设选择器与默认不勾选的前端放行复选框（I18）
		expect(html).toContain("提示词预设（可选）");
		expect(html).toContain("选择提示词预设");
		expect(html).toContain("上传 .json");
		expect(html).toContain("卡片含前端界面时，导入后自动启用并放行图片与公共");
		const checkboxMatch = /<input[^>]*type="checkbox"[^>]*>/.exec(html);
		expect(checkboxMatch).not.toBeNull();
		expect(checkboxMatch?.[0] ?? "").not.toContain("checked");
	});

	it("PresetPicker 在未选择与本地文件状态下渲染正确", () => {
		const emptyHtml = renderToStaticMarkup(
			<PresetPicker value={{ kind: "default" }} onChange={vi.fn()} />,
		);
		expect(emptyHtml).toContain("不使用预设");
		expect(emptyHtml).toContain("提示词预设文件");
	});

	it("ApiClient 预设库方法发送正确的 HTTP 方法、路径与负载", async () => {
		const calls: { url: string; method?: string; body?: string }[] = [];
		const client = new ApiClient({
			fetch: async (url, init) => {
				calls.push({
					url,
					method: init.method,
					body: typeof init.body === "string" ? init.body : undefined,
				});
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			},
		});

		await client.listPresets();
		await client.getPreset("p/1");
		await client.createPreset({
			name: "沉静长文",
			rawJson: '{"temperature":0.75}',
			isDefault: true,
		});
		await client.updatePreset("p/1", { name: "沉静长文 v2" });
		await client.setDefaultPreset("p/1", true);
		await client.setDefaultPreset("p/1", false);
		await client.deletePreset("p/1");

		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET /api/presets",
			"GET /api/presets/p%2F1",
			"POST /api/presets",
			"PATCH /api/presets/p%2F1",
			"POST /api/presets/p%2F1/default",
			"POST /api/presets/p%2F1/default",
			"DELETE /api/presets/p%2F1",
		]);
		expect(JSON.parse(calls[2]?.body ?? "{}")).toEqual({
			name: "沉静长文",
			rawJson: '{"temperature":0.75}',
			isDefault: true,
		});
		expect(JSON.parse(calls[4]?.body ?? "{}")).toEqual({ isDefault: true });
		expect(JSON.parse(calls[5]?.body ?? "{}")).toEqual({ isDefault: false });
	});
});
