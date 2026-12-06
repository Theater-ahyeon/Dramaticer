import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	ContextBreakdownResponse,
	LanAccessStatus,
	StoryTree,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BranchTreeDrawer } from "../src/v4/BranchTreeDrawer";
import {
	Inspector,
	InspectorContextSection,
	InspectorError,
} from "../src/v4/Inspector";
import { LanAccessSection } from "../src/v4/LanAccessSection";
import {
	LedgerBoundsPanel,
	boundsMapToRows,
	serializeBoundRows,
} from "../src/v4/LedgerBoundsPanel";
import { formatMemoryWriteToast } from "../src/v4/Memory";
import {
	PresetLibrarySection,
	presetExportFileName,
} from "../src/v4/PresetLibrarySection";
import { ShortcutsModal } from "../src/v4/ShortcutsModal";
import {
	buildWorldbookJson,
	exportStoryLoreFile,
} from "../src/v4/story-export";
import { ToastProvider } from "../src/v4/ui";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const repoFile = (relativePath: string) =>
	readFileSync(resolve(import.meta.dirname, "../../..", relativePath), "utf8");

describe("Wave 4 封版精修回归测试", () => {
	it("1. Android MainActivity 修复文件选择器自定义后缀灰选、API 30+ 安全区消费与返回键优先关弹窗", () => {
		const java = repoFile(
			"apps/android/src/app/dramaticer/android/MainActivity.java",
		);
		// 仅全标准 MIME 才写 EXTRA_MIME_TYPES，排除 .charx/.jsonl/.sqlite/.db/.zip 等自定义扩展名
		expect(java).toContain("resolveStandardMimeTypes(params.getAcceptTypes())");
		expect(java).toContain('lower.contains(".charx")');
		expect(java).toContain('lower.contains(".jsonl")');
		expect(java).toContain('lower.contains(".sqlite")');
		expect(java).toContain('lower.contains(".db")');
		expect(java).toContain('lower.contains(".zip")');
		// Android 11+ 返回 WindowInsets.CONSUMED，低版本回退 consumeSystemWindowInsets()
		expect(java).toContain("return WindowInsets.CONSUMED;");
		expect(java).toContain("return insets.consumeSystemWindowInsets();");
		// 硬件返回键先检查并派发 Escape 关闭弹窗/抽屉，无弹窗再 goBack / 菜单
		expect(java).toContain("JS_TRY_CLOSE_OVERLAY");
		expect(java).toContain('role=\\"dialog\\"');
		expect(java).toContain('aria-modal=\\"true\\"');
		expect(java).toContain("key:'Escape'");
		expect(java).toContain("webView.evaluateJavascript(JS_TRY_CLOSE_OVERLAY");
	});

	it("2. Inspector 展示分层 Token 堆叠占比条、预算使用率、完整上下文入口、5 路错态重试与焦点管理", () => {
		const ctxData: ContextBreakdownResponse = {
			storyId: "s1",
			nodeId: "n5",
			droppedCount: 2,
			breakdown: {
				nodeId: "n5",
				totalTokens: 6000,
				budgetTokens: 10000,
				categories: [
					{ id: "raw", label: "近期正文", tokens: 3600, items: [] },
					{ id: "lore", label: "世界书", tokens: 1800, items: [] },
					{ id: "wiki", label: "百科记忆", tokens: 600, items: [] },
				],
			},
		};

		const okHtml = renderToStaticMarkup(
			<InspectorContextSection data={ctxData} error={null} onRetry={vi.fn()} />,
		);
		expect(okHtml).toContain("insp-ctx-bar");
		expect(okHtml).toContain("总预算使用率 60%");
		expect(okHtml).toContain("未带入 2 项");
		expect(okHtml).toContain("var(--ctx-raw)");
		expect(okHtml).toContain("var(--ctx-lore)");
		expect(okHtml).toContain("var(--ctx-wiki)");
		expect(okHtml).toContain("60%");
		expect(okHtml).toContain("30%");
		expect(okHtml).toContain("10%");

		const errHtml = renderToStaticMarkup(
			<InspectorContextSection
				data={null}
				error="读取上下文超时"
				onRetry={vi.fn()}
			/>,
		);
		expect(errHtml).toContain('role="alert"');
		expect(errHtml).toContain("读取上下文超时");
		expect(errHtml).toContain(">重试<");

		const genericErrHtml = renderToStaticMarkup(
			<InspectorError message="网络异常" onRetry={vi.fn()} />,
		);
		expect(genericErrHtml).toContain('role="alert"');
		expect(genericErrHtml).toContain("网络异常");

		const drawerHtml = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<Inspector storyId="s1" onClose={vi.fn()} />
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(drawerHtml).toContain('role="dialog"');
		expect(drawerHtml).toContain('aria-modal="true"');
		expect(drawerHtml).toContain('tabindex="-1"');

		const inspectorSrc = repoFile("packages/web/src/v4/Inspector.tsx");
		expect(inspectorSrc).toContain("查看完整上下文");
		expect(inspectorSrc).toContain("<ContextFullModal");
		expect(inspectorSrc).toContain("floors.error !== null");
		expect(inspectorSrc).toContain("jobs.error !== null");
		expect(inspectorSrc).toContain("memory.error !== null");
		expect(inspectorSrc).toContain("sandbox.error !== null");
		expect(inspectorSrc).toContain("document.activeElement");
	});

	it("3. 预设导出与世界书 JSON 导出闭环及书架 .charx 文案与错态重试", () => {
		expect(presetExportFileName("沉静长文")).toBe("沉静长文.json");
		expect(presetExportFileName("雾港/预设:v2.json")).toBe("雾港_预设_v2.json");
		expect(presetExportFileName("   ")).toBe("preset.json");

		const presets: WritingPresetDto[] = [
			{
				id: "p1",
				name: "沉静长文",
				isDefault: true,
				createdAt: "2026-12-06T00:00:00Z",
				updatedAt: "2026-12-06T00:00:00Z",
				summary: {
					sizeBytes: 1024,
					promptCount: 4,
					enabledPromptCount: 3,
					regexCount: 0,
					temperature: 0.75,
					maxTokens: 2048,
				},
			},
		];
		const presetHtml = renderToStaticMarkup(
			<PresetLibrarySection initialPresets={presets} />,
		);
		expect(presetHtml).toContain('aria-label="导出：沉静长文"');
		expect(presetHtml).toContain(">导出<");

		const json = buildWorldbookJson([
			{
				id: "e1",
				name: "雾港宵禁",
				content: "午夜后全城熄灯。",
				constant: true,
				keywords: ["宵禁", "午夜"],
				disabled: false,
			},
			{
				id: "e2",
				name: "旧档案",
				content: "已停用条目。",
				constant: false,
				keywords: ["档案"],
				disabled: true,
			},
		]);
		const parsed = JSON.parse(json) as {
			entries: Record<string, Record<string, unknown>>;
		};
		expect(Object.keys(parsed.entries)).toEqual(["0", "1"]);
		expect(parsed.entries["0"]).toMatchObject({
			uid: 0,
			comment: "雾港宵禁",
			content: "午夜后全城熄灯。",
			key: ["宵禁", "午夜"],
			constant: true,
			disable: false,
		});
		expect(parsed.entries["1"]).toMatchObject({
			uid: 1,
			comment: "旧档案",
			disable: true,
		});

		const downloads: { fileName: string; blobText: string }[] = [];
		const blobs: Blob[] = [];
		vi.stubGlobal("URL", {
			createObjectURL: (blob: Blob) => {
				blobs.push(blob);
				return "blob:lore-export";
			},
			revokeObjectURL: () => {},
		});
		vi.stubGlobal("window", { setTimeout: () => 0 });
		vi.stubGlobal("document", {
			createElement: () => ({
				href: "",
				download: "",
				rel: "",
				click() {
					downloads.push({ fileName: this.download, blobText: json });
				},
				remove() {},
			}),
			body: { appendChild: () => {} },
		});
		exportStoryLoreFile("雾港:旧案", [
			{
				id: "e1",
				name: "雾港宵禁",
				content: "午夜后全城熄灯。",
				constant: true,
				keywords: ["宵禁"],
				disabled: false,
			},
		]);
		expect(downloads[0]?.fileName).toBe("雾港_旧案-lore.json");
		expect(blobs[0]?.type).toBe("application/json;charset=utf-8");

		const loreSrc = repoFile("packages/web/src/v4/Lore.tsx");
		expect(loreSrc).toContain("导出设定");
		expect(loreSrc).toContain("exportStoryLoreFile");

		const librarySrc = repoFile("packages/web/src/v4/Library.tsx");
		expect(librarySrc).toContain("(.png / .json / .charx)");
		expect(librarySrc).toContain("PNG / JSON / .charx");
		expect(librarySrc).toContain('role="alert"');
		expect(librarySrc).toContain("loadArchived()");
	});

	it("4. Memory 按 body.kind 区分删除/恢复与偏好停用提示文案", () => {
		expect(formatMemoryWriteToast({ kind: "wiki", disabled: true })).toBe(
			"已删除",
		);
		expect(formatMemoryWriteToast({ kind: "wiki", disabled: false })).toBe(
			"已恢复",
		);
		expect(formatMemoryWriteToast({ kind: "secret", disabled: true })).toBe(
			"已删除",
		);
		expect(formatMemoryWriteToast({ kind: "secret", disabled: false })).toBe(
			"已恢复",
		);
		expect(formatMemoryWriteToast({ id: "pref-1", disabled: true })).toBe(
			"已停用该偏好",
		);
		expect(formatMemoryWriteToast({ id: "pref-1", disabled: false })).toBe(
			"已恢复该偏好",
		);
		expect(formatMemoryWriteToast({ locked: false })).toBe(
			"已解锁，后台可继续更新",
		);
		expect(formatMemoryWriteToast({ reset: true })).toBe("已恢复默认");
	});

	it("5. LanAccessSection 报错后隐藏读取中并暴露 alert+重试，断开设备具备二次确认", () => {
		const errHtml = renderToStaticMarkup(
			<ToastProvider>
				<LanAccessSection initialError="无法连接本地接口" />
			</ToastProvider>,
		);
		expect(errHtml).toContain('role="alert"');
		expect(errHtml).toContain("无法连接本地接口");
		expect(errHtml).toContain(">重试<");
		expect(errHtml).not.toContain("读取状态中…");

		const activeStatus: LanAccessStatus = {
			enabled: true,
			mode: "dynamic",
			canManage: true,
			port: 8787,
			urls: [],
			activeSessions: 2,
			activeTokenExpiresAt: null,
			passwordEnabled: false,
		};
		const okHtml = renderToStaticMarkup(
			<ToastProvider>
				<LanAccessSection initialStatus={activeStatus} />
			</ToastProvider>,
		);
		expect(okHtml).toContain("断开全部已配对设备（2）");

		const lanSrc = repoFile("packages/web/src/v4/LanAccessSection.tsx");
		expect(lanSrc).toContain("confirmRevoke");
		expect(lanSrc).toContain("确认断开");
	});

	it("6. LedgerBoundsPanel、SandboxStoragePanel、LoreSimulatePanel、BranchTreeDrawer 与 ShortcutsModal 收尾修复", () => {
		const cleanRows = boundsMapToRows({
			"*.好感度": { min: 0, max: 100, maxDeltaPerTurn: 15 },
		});
		const editedRows = [
			...cleanRows,
			{
				id: "r2",
				pattern: "*.生命值",
				min: "0",
				max: "100",
				maxDeltaPerTurn: "30",
			},
		];
		expect(serializeBoundRows(cleanRows)).not.toBe(
			serializeBoundRows(editedRows),
		);
		const boundsHtml = renderToStaticMarkup(
			<ToastProvider>
				<LedgerBoundsPanel
					storyId="s1"
					initialBounds={{
						"*.好感度": { min: 0, max: 100, maxDeltaPerTurn: 15 },
					}}
				/>
			</ToastProvider>,
		);
		expect(boundsHtml).not.toContain("有未保存修改");
		expect(boundsHtml).toContain(">保存规则<");
		const boundsSrc = repoFile("packages/web/src/v4/LedgerBoundsPanel.tsx");
		expect(boundsSrc).toContain("有未保存修改");
		expect(boundsSrc).toContain("保存规则 *");

		const sandboxSrc = repoFile("packages/web/src/v4/SandboxStoragePanel.tsx");
		expect(sandboxSrc).toContain("confirmDeleteKey");
		expect(sandboxSrc).toContain('className="v4err" role="alert"');

		const loreSimSrc = repoFile("packages/web/src/v4/LoreSimulatePanel.tsx");
		expect(loreSimSrc).toContain('className="v4err" role="alert"');

		const tree: StoryTree = {
			storyId: "s1",
			headNodeId: "n1",
			roots: ["n1"],
			nodes: [
				{
					id: "n1",
					parentId: null,
					role: "assistant",
					createdAt: "2026-12-06T00:00:00Z",
					preview: "雨夜开端。",
					childIds: [],
				},
			],
		};
		const branchHtml = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<BranchTreeDrawer
						open={true}
						storyId="s1"
						tree={tree}
						busy={false}
						checkpoints={{
							n1: { label: "雨夜", createdAt: "2026-12-06T00:00:00Z" },
						}}
						onClose={vi.fn()}
						onSelectNode={vi.fn()}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(branchHtml).toContain('tabindex="-1"');
		expect(branchHtml).toContain('role="dialog"');
		const branchSrc = repoFile("packages/web/src/v4/BranchTreeDrawer.tsx");
		expect(branchSrc).toContain("confirmDeleteCheckpointNodeId");
		expect(branchSrc).toContain("prevFocusRef");

		const shortcutsHtml = renderToStaticMarkup(
			<ShortcutsModal open={true} onClose={vi.fn()} />,
		);
		expect(shortcutsHtml).toContain("切换右侧边栏");
		expect(shortcutsHtml).not.toContain("沉浸纯阅读");
		expect(shortcutsHtml).toContain("空框回填上一句");
		expect(shortcutsHtml).toContain(">↑<");
		expect(shortcutsHtml).toContain("加粗选中文本");
		expect(shortcutsHtml).toContain("斜体选中文本");
	});
});
