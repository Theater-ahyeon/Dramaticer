import { readFileSync } from "node:fs";
import type { PersonaDto } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { HttpTransport } from "../src/api/http";
import { createPersonasApi } from "../src/api/personas-api";
import { GlobalSettings } from "../src/v4/GlobalSettings";
import {
	PersonaLibrarySection,
	formatPersonaImportSummary,
} from "../src/v4/PersonaLibrarySection";
import { PlayHeader, resolveActiveStoryPersona } from "../src/v4/PlayHeader";

const readSrc = (rel: string): string =>
	readFileSync(new URL(rel, import.meta.url), "utf8");

const SAMPLE_PERSONAS: readonly PersonaDto[] = [
	{
		id: "p-1",
		name: "游方药师",
		description: "背着旧木药箱穿行雾港的江湖客。",
		defaultRoleSlot: "主角",
		createdAt: "2026-12-07T00:00:00.000Z",
		updatedAt: "2026-12-07T00:00:00.000Z",
	},
	{
		id: "p-2",
		name: "港务督察",
		description: "随身带着怀表与调查笔记的督察官。",
		defaultRoleSlot: null,
		createdAt: "2026-12-07T00:00:00.000Z",
		updatedAt: "2026-12-07T00:00:00.000Z",
	},
];

describe("主角人设库、ST 互通 API 与游玩页快切 UI", () => {
	it("createPersonasApi 发送正确的 HTTP 方法、路径与负载", async () => {
		const calls: { url: string; method?: string; body?: string }[] = [];
		const apiClient = createPersonasApi(
			new HttpTransport({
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
			}),
		);

		await apiClient.listPersonas();
		await apiClient.createPersona({
			name: "游方药师",
			description: "背着药箱的旅人",
			defaultRoleSlot: "主角",
		});
		await apiClient.updatePersona("p/1", { name: "游方名医" });
		await apiClient.setDefaultPersona("p/1", true);
		await apiClient.deletePersona("p/1");
		await apiClient.importStPersonas({ rawJson: "[]", dryRun: true });
		await apiClient.exportStPersonas();

		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET /api/personas",
			"POST /api/personas",
			"PATCH /api/personas/p%2F1",
			"POST /api/personas/p%2F1/default",
			"DELETE /api/personas/p%2F1",
			"POST /api/personas/import-st",
			"GET /api/personas/export-st",
		]);
		expect(JSON.parse(calls[3]?.body ?? "{}")).toEqual({ isDefault: true });
		expect(JSON.parse(calls[5]?.body ?? "{}")).toEqual({
			rawJson: "[]",
			dryRun: true,
		});
	});

	it("formatPersonaImportSummary 正确格式化预览与导入完成摘要", () => {
		expect(
			formatPersonaImportSummary({
				dryRun: true,
				totalParsed: 3,
				imported: 2,
				created: 1,
				renamed: 1,
				overwritten: 0,
				skipped: 1,
				defaultPersonaId: null,
				personas: [],
				items: [],
			}),
		).toBe("解析到 3 条人设 · 预计新增 1 条 · 重名另存 1 条 · 跳过 1 条");

		expect(
			formatPersonaImportSummary({
				dryRun: false,
				totalParsed: 2,
				imported: 2,
				created: 1,
				renamed: 1,
				overwritten: 0,
				skipped: 0,
				defaultPersonaId: "p-1",
				personas: [],
				items: [],
			}),
		).toBe("已导入 2 条人设，含 1 条重名另存");
	});

	it("PersonaLibrarySection 与 GlobalSettings?section=personas 渲染完整管理入口与默认标记", () => {
		const html = renderToStaticMarkup(
			<PersonaLibrarySection
				initialPersonas={SAMPLE_PERSONAS}
				initialDefaultPersonaId="p-1"
			/>,
		);
		expect(html).toContain("主角人设库");
		expect(html).toContain("导入 personas.json");
		expect(html).toContain("导出 personas.json");
		expect(html).toContain("新建人设");
		expect(html).toContain("游方药师");
		expect(html).toContain("港务督察");
		expect(html).toContain('data-default="true"');
		expect(html).toContain("取消默认");
		expect(html).toContain("设为默认");

		const settingsHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings?section=personas"]}>
				<GlobalSettings />
			</MemoryRouter>,
		);
		expect(settingsHtml).toContain("主角人设库");
		expect(settingsHtml).toContain('data-testid="persona-library-section"');

		// 门禁复核：PersonaLibrarySection 必须复用 story-export.ts，不得裸写 URL.createObjectURL
		const src = readSrc("../src/v4/PersonaLibrarySection.tsx");
		expect(src).toContain('from "./story-export"');
		expect(src).not.toContain("createObjectURL");
	});

	it("resolveActiveStoryPersona 准确解析未指定、库内匹配、首选消歧与自定义人设", () => {
		expect(resolveActiveStoryPersona(null, SAMPLE_PERSONAS)).toEqual({
			label: "未指定人设",
			activePersonaId: null,
			isCustom: false,
		});
		expect(
			resolveActiveStoryPersona(
				"背着旧木药箱穿行雾港的江湖客。",
				SAMPLE_PERSONAS,
			),
		).toEqual({
			label: "游方药师",
			activePersonaId: "p-1",
			isCustom: false,
		});
		expect(
			resolveActiveStoryPersona(
				"一段只写在本故事里的临时主角背景设定文本。",
				SAMPLE_PERSONAS,
			),
		).toEqual({
			label: "自定义：一段只写在本故事里的临时主角…",
			activePersonaId: null,
			isCustom: true,
		});
	});

	it("PlayHeader 渲染稳定且在故事菜单源码内提供「切换主角人设」快切入口", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s-1"
					title="测试故事"
					branches={[]}
					headNodeId="n-1"
					treeNodeCount={1}
					floorCount={2}
					busy={false}
					dockOpen={false}
					writerModelLabel="demo-writer"
					mode="fast"
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("测试故事");

		const turnConfigSrc = readSrc("../src/v4/TurnConfigPopover.tsx");
		expect(turnConfigSrc).toContain("切换主角人设");
		expect(turnConfigSrc).toContain('data-testid="play-persona-switcher"');
		expect(turnConfigSrc).toContain("api.updateSettings(storyId");
		expect(turnConfigSrc).toContain("/settings?section=personas");
	});
});
