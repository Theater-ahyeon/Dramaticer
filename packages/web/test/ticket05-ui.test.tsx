import type { StoryStagePanelsResponse } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { BackupSection } from "../src/v4/BackupSection";
import { NewStoryDialog } from "../src/v4/NewStoryDialog";
import { PersonaPicker } from "../src/v4/PersonaPicker";
import { PlayHeader } from "../src/v4/PlayHeader";
import { StagePanelContent } from "../src/v4/StagePanelView";
import { ToastProvider } from "../src/v4/ui";

describe("Ticket 05 Web UI 与客户端", () => {
	it("StagePanelContent 纯数据只读渲染 5 类组件且不含脚本/iframe/内部英文键", () => {
		const response: StoryStagePanelsResponse = {
			enabled: true,
			nodeId: "n-1",
			panels: [
				{
					panelId: "native.stage-panel.default",
					title: "当前局面",
					placement: "dock",
					sections: [
						{
							id: "sec-1",
							title: "场景与角色",
							widgets: [
								{
									id: "w-bars",
									kind: "stat_bars",
									title: "状态条",
									items: [
										{
											key: "hp",
											label: "林雪 · 体力",
											value: 75,
											max: 100,
											displayValue: "75/100",
											tone: "ok",
										},
									],
								},
								{
									id: "w-kv",
									kind: "kv_grid",
									title: "场面信息",
									items: [{ label: "地点", value: "暮雨客栈" }],
								},
								{
									id: "w-cards",
									kind: "entity_cards",
									title: "在场人物",
									items: [
										{
											id: "e1",
											name: "林雪",
											role: "主角",
											summary: "守夜剑客",
											dynamicNow: "正在观察窗外",
										},
									],
								},
								{
									id: "w-inv",
									kind: "inventory_list",
									title: "行囊物品",
									items: [
										{
											id: "i1",
											name: "青霜剑",
											holder: "林雪",
											detail: "入鞘",
										},
									],
								},
								{
									id: "w-rel",
									kind: "relation_list",
									title: "人物关系",
									items: [
										{
											fromName: "林雪",
											toName: "苏晚",
											label: "旧识",
											tension: "各怀心思",
										},
									],
								},
							],
						},
					],
				},
			],
		};
		const html = renderToStaticMarkup(
			<StagePanelContent response={response} />,
		);
		expect(html).toContain("暮雨客栈");
		expect(html).toContain("75/100");
		expect(html).toContain("青霜剑");
		expect(html).toContain("林雪 → 苏晚");
		expect(html).not.toContain("<script");
		expect(html).not.toContain("<iframe");
	});

	it("StagePanelContent 关闭或空数据时展示纯中文占位说明", () => {
		const disabledHtml = renderToStaticMarkup(
			<StagePanelContent
				response={{ enabled: false, nodeId: null, panels: [] }}
			/>,
		);
		expect(disabledHtml).toContain("关闭舞台面板");

		const emptyHtml = renderToStaticMarkup(
			<StagePanelContent
				response={{ enabled: true, nodeId: null, panels: [] }}
			/>,
		);
		expect(emptyHtml).toContain("暂无舞台面板数据");
	});

	it("PersonaPicker、BackupSection 与 NewStoryDialog 故事包入口渲染完整", () => {
		const personaHtml = renderToStaticMarkup(
			<PersonaPicker
				value={{ personaId: null, personaText: "旅人" }}
				onChange={vi.fn()}
			/>,
		);
		expect(personaHtml).toContain("选择玩家人设");
		expect(personaHtml).toContain("新建人设");

		const backupHtml = renderToStaticMarkup(<BackupSection />);
		expect(backupHtml).toContain("备份与恢复");
		expect(backupHtml).toContain("导出轻量备份");
		expect(backupHtml).toContain("导出完整备份");
		expect(backupHtml).toContain("选择备份文件恢复");

		const dialogHtml = renderToStaticMarkup(
			<MemoryRouter>
				<NewStoryDialog initialMode="pack" onClose={vi.fn()} />
			</MemoryRouter>,
		);
		expect(dialogHtml).toContain("导入故事包");
		expect(dialogHtml).toContain(".dramaticer.zip");

		const headerHtml = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<PlayHeader
						storyId="s-1"
						title="测试故事"
						branches={[]}
						headNodeId={null}
						treeNodeCount={1}
						floorCount={1}
						busy={false}
						dockOpen={false}
						recap={undefined}
						onSwitchBranch={vi.fn()}
						onOpenTree={vi.fn()}
						onOpenDock={vi.fn()}
						onReloadStory={vi.fn()}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(headerHtml).toContain("测试故事");
	});

	it("ApiClient 对舞台面板、人设、备份恢复与故事包路由发起正确的 HTTP 请求", async () => {
		const calls: { url: string; method?: string }[] = [];
		const client = new ApiClient({
			fetch: async (url, init) => {
				calls.push({ url, method: init.method });
				if (url.includes("/api/backup?")) {
					return new Response(new Uint8Array([1, 2, 3]), {
						status: 200,
						headers: {
							"content-disposition": 'attachment; filename="snap.zip"',
						},
					});
				}
				return new Response(JSON.stringify({ ok: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			},
		});

		await client.getStoryStagePanel("s/1", "n 2");
		await client.listPersonas();
		await client.createPersona({ name: "旅人", description: "来自北方" });
		await client.getBackupStatus();
		const dl = await client.downloadBackup("full");
		expect(dl.filename).toBe("snap.zip");
		await client.importStoryPack(new Uint8Array([80, 75]), "重开标题");

		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			"GET /api/stories/s%2F1/stage-panel?nodeId=n+2",
			"GET /api/personas",
			"POST /api/personas",
			"GET /api/backup/status",
			"GET /api/backup?mode=full",
			"POST /api/stories/from-pack?title=%E9%87%8D%E5%BC%80%E6%A0%87%E9%A2%98",
		]);
	});
});
