import { readFileSync } from "node:fs";
import type { LoreBatchAction, LoreBatchResponse } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoreBatchApi, buildLoreBatchPath } from "../src/api/lore-batch-api";
import {
	LoreBatchBar,
	exportSelectedLoreEntries,
	formatLoreSubtitle,
	toggleLoreSelection,
	toggleSelectFilteredLore,
} from "../src/v4/Lore";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("世界书多选批量管理：LoreBatchApi、选择逻辑、批量栏 UI 与导出所选 JSON", () => {
	it("LoreBatchApi 按协议路径发送 enable/disable/set_constant/unset_constant/delete 请求", async () => {
		expect(buildLoreBatchPath("s/1")).toBe("/api/stories/s%2F1/lore/batch");
		const actions: LoreBatchAction[] = [
			"enable",
			"disable",
			"set_constant",
			"unset_constant",
			"delete",
		];
		const seen: { url: string; method?: string; body: unknown }[] = [];
		const client = new LoreBatchApi({
			fetch: async (input, init) => {
				const parsedBody = JSON.parse(String(init.body)) as {
					action: LoreBatchAction;
					entryIds: string[];
				};
				seen.push({
					url: input,
					method: init.method,
					body: parsedBody,
				});
				const payload: LoreBatchResponse = {
					storyId: "story-1",
					action: parsedBody.action,
					updatedCount: parsedBody.entryIds.length,
					loreRevision: seen.length + 1,
				};
				return new Response(JSON.stringify(payload), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});

		for (const action of actions) {
			const res = await client.runAction("story-1", action, ["e1", "e2"]);
			expect(res.action).toBe(action);
			expect(res.updatedCount).toBe(2);
		}
		expect(seen).toHaveLength(5);
		for (const [index, call] of seen.entries()) {
			expect(call.url).toBe("/api/stories/story-1/lore/batch");
			expect(call.method).toBe("POST");
			expect(call.body).toEqual({
				action: actions[index],
				entryIds: ["e1", "e2"],
			});
		}
	});

	it("多选与「全选当前筛选 / 取消全选」支持 150 条重度世界书并保留跨筛选选择", () => {
		const allIds = Array.from({ length: 150 }, (_, i) => `e-${i + 1}`);
		const filteredA = allIds.slice(0, 40);
		const filteredB = allIds.slice(40, 70);

		let selected: ReadonlySet<string> = new Set();
		selected = toggleLoreSelection(selected, "e-1");
		expect(selected.has("e-1")).toBe(true);
		selected = toggleLoreSelection(selected, "e-1");
		expect(selected.size).toBe(0);

		// 全选筛选 A（40 条）
		selected = toggleSelectFilteredLore(selected, filteredA);
		expect(selected.size).toBe(40);
		expect(filteredA.every((id) => selected.has(id))).toBe(true);

		// 切到筛选 B 并勾选其中 1 条后再全选筛选 B -> 总计 70 条
		selected = toggleLoreSelection(selected, "e-41");
		selected = toggleSelectFilteredLore(selected, filteredB);
		expect(selected.size).toBe(70);

		// 再次点击取消全选筛选 B -> 仅移除筛选 B，保留筛选 A 的 40 条
		selected = toggleSelectFilteredLore(selected, filteredB);
		expect(selected.size).toBe(40);
		expect(filteredA.every((id) => selected.has(id))).toBe(true);
		expect(filteredB.some((id) => selected.has(id))).toBe(false);
	});

	it("LoreBatchBar 正确渲染未选态、已选态（启停/常驻/导出/删除）与删除二次确认态", () => {
		const noop = () => {};
		const emptyHtml = renderToStaticMarkup(
			<LoreBatchBar
				shownCount={12}
				selectedCount={0}
				allShownSelected={false}
				busy={false}
				confirmDelete={false}
				onToggleSelectAllShown={noop}
				onClearSelection={noop}
				onRunAction={noop}
				onExportSelected={noop}
				onRequestDelete={noop}
				onCancelDelete={noop}
			/>,
		);
		expect(emptyHtml).toContain("全选当前筛选");
		expect(emptyHtml).toContain("当前筛选 12 条");
		expect(emptyHtml).not.toContain("批量启用");
		expect(emptyHtml).not.toContain("批量删除");

		const activeHtml = renderToStaticMarkup(
			<LoreBatchBar
				shownCount={12}
				selectedCount={5}
				allShownSelected={false}
				busy={false}
				confirmDelete={false}
				onToggleSelectAllShown={noop}
				onClearSelection={noop}
				onRunAction={noop}
				onExportSelected={noop}
				onRequestDelete={noop}
				onCancelDelete={noop}
			/>,
		);
		expect(activeHtml).toContain("已选 5 条");
		expect(activeHtml).toContain("全选当前筛选");
		expect(activeHtml).toContain("清空选择");
		expect(activeHtml).toContain("批量启用");
		expect(activeHtml).toContain("批量停用");
		expect(activeHtml).toContain("设为常驻");
		expect(activeHtml).toContain("取消常驻");
		expect(activeHtml).toContain("导出所选");
		expect(activeHtml).toContain("批量删除");

		const allSelectedConfirmHtml = renderToStaticMarkup(
			<LoreBatchBar
				shownCount={5}
				selectedCount={5}
				allShownSelected={true}
				busy={false}
				confirmDelete={true}
				onToggleSelectAllShown={noop}
				onClearSelection={noop}
				onRunAction={noop}
				onExportSelected={noop}
				onRequestDelete={noop}
				onCancelDelete={noop}
			/>,
		);
		expect(allSelectedConfirmHtml).toContain("取消全选");
		expect(allSelectedConfirmHtml).toContain('aria-label="确认批量删除"');
		expect(allSelectedConfirmHtml).toContain("确认删除（5）");
		expect(allSelectedConfirmHtml).not.toContain(">批量删除<");
	});

	it("exportSelectedLoreEntries 复用 story-export.ts 仅导出所选条目为标准兼容世界书 JSON", async () => {
		const clicked: { download: string; href: string }[] = [];
		const blobs: Blob[] = [];
		vi.stubGlobal("URL", {
			createObjectURL: (blob: Blob) => {
				blobs.push(blob);
				return "blob:lore-selected";
			},
			revokeObjectURL: () => {},
		});
		vi.stubGlobal("window", {
			setTimeout: () => 0,
		});
		vi.stubGlobal("document", {
			createElement: () => ({
				href: "",
				download: "",
				rel: "",
				click() {
					clicked.push({ download: this.download, href: this.href });
				},
				remove() {},
			}),
			body: { appendChild: () => {} },
		});

		const fileName = exportSelectedLoreEntries("雾港:重度世界书", [
			{
				id: "e1",
				name: "北岬灯塔",
				content: "子时换油。",
				constant: true,
				keywords: ["灯塔", "北岬"],
				disabled: false,
			},
			{
				id: "e2",
				name: "旧钟楼",
				content: "十年前停摆。",
				constant: false,
				keywords: ["钟楼"],
				disabled: true,
			},
		]);

		expect(fileName).toBe("雾港_重度世界书-lore-selected.json");
		expect(clicked).toEqual([
			{
				download: "雾港_重度世界书-lore-selected.json",
				href: "blob:lore-selected",
			},
		]);
		expect(blobs).toHaveLength(1);
		const blob = blobs[0];
		expect(blob?.type).toBe("application/json;charset=utf-8");
		if (blob === undefined) throw new Error("未生成导出 Blob");
		const parsed = JSON.parse(await blob.text()) as {
			entries: Record<
				string,
				{
					uid: number;
					comment: string;
					content: string;
					constant: boolean;
					disable: boolean;
					key: string[];
				}
			>;
		};
		expect(Object.keys(parsed.entries)).toEqual(["0", "1"]);
		expect(parsed.entries["0"]).toMatchObject({
			uid: 0,
			comment: "北岬灯塔",
			content: "子时换油。",
			constant: true,
			disable: false,
			key: ["灯塔", "北岬"],
		});
		expect(parsed.entries["1"]).toMatchObject({
			uid: 1,
			comment: "旧钟楼",
			content: "十年前停摆。",
			constant: false,
			disable: true,
			key: ["钟楼"],
		});
	});

	it("Lore.tsx 与 v4.css 遵守零裸写 createObjectURL、零 backdrop-filter、390px 换行与既有副标题零退化", () => {
		const loreSrc = readFileSync(
			new URL("../src/v4/Lore.tsx", import.meta.url),
			"utf8",
		);
		expect(loreSrc).toContain("downloadTextFile");
		expect(loreSrc).toContain("loreBatchApi");
		expect(loreSrc).toContain("<CodexConsole");
		expect(loreSrc).not.toContain("createObjectURL");

		// 既有「共 N 条」与世界图谱副标题零退化
		expect(
			formatLoreSubtitle({
				entryCount: 120,
				editedCount: 3,
				showLoreCopy: true,
				hasCodex: false,
				codexCount: 0,
				codexLoading: false,
			}),
		).toBe("共 120 条，改的是这个故事自己的副本。你改过 3 条。");
		expect(
			formatLoreSubtitle({
				entryCount: 0,
				editedCount: 0,
				showLoreCopy: false,
				hasCodex: true,
				codexCount: 7,
				codexLoading: false,
			}),
		).toBe("世界图谱共 7 条，改的是这个故事自己的设定。");

		const v4Css = readFileSync(
			new URL("../src/v4/v4.css", import.meta.url),
			"utf8",
		);
		expect(v4Css).not.toMatch(/backdrop-filter/);
		expect(v4Css).toContain(".lore-batch-bar");
		expect(v4Css).toContain("flex-wrap: wrap;");
		expect(v4Css).toContain("min-width: 0;");
	});
});
