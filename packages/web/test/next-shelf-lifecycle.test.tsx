import type {
	GlobalPluginsView,
	ImportAuditWarning,
	ImportCanonBookResult,
	ImportChatResult,
	ImportStoryPackResult,
	ImportStoryResult,
	StArchiveImportResponse,
	StoryMetaView,
	StoryView,
} from "@dramaticer/protocol";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
import { NextShelfView } from "../src/shell/NextShelfView";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

function makeFakeFile(name: string, bytes: Uint8Array, type = ""): File {
	return {
		name,
		type,
		size: bytes.byteLength,
		arrayBuffer: async () =>
			bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as File;
}

const ACTIVE_STORIES: StoryView[] = [
	{
		id: "s-1",
		title: "雨夜旧账",
		createdAt: "2026-01-01T00:00:00Z",
		headNodeId: "n-1",
		floors: 3,
		lines: 1,
		openPromises: 2,
		pinned: false,
	},
	{
		id: "s-2",
		title: "雾港电报",
		createdAt: "2026-01-02T00:00:00Z",
		headNodeId: "n-2",
		floors: 5,
		lines: 2,
		openPromises: 1,
		pinned: false,
	},
];

const ARCHIVED_STORIES: StoryView[] = [
	{
		id: "s-arch",
		title: "封存手稿",
		createdAt: "2026-01-01T00:00:00Z",
		headNodeId: "n-arch",
		archivedAt: "2026-01-05T00:00:00Z",
		floors: 2,
	},
];

function stubShelfBaselineApis(overrides?: {
	canonEnabled?: boolean;
}) {
	const activeList = [...ACTIVE_STORIES];
	const archivedList = [...ARCHIVED_STORIES];

	vi.spyOn(api, "listStories").mockImplementation(async (opts) => {
		if (opts?.archived === "archived") return [...archivedList];
		return [...activeList];
	});
	vi.spyOn(api, "listCanonBooks").mockResolvedValue([]);
	vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
		plugins: [
			{
				id: "native.canon",
				enabled: overrides?.canonEnabled !== false,
			},
		],
		switches: {
			"native.canon": overrides?.canonEnabled !== false,
		},
	} as unknown as GlobalPluginsView);

	return { activeList, archivedList };
}

describe("W0-M2 书架拖拽导入、floorZero 持久化与故事卡生命周期", () => {
	const origVisualViewport = Object.getOwnPropertyDescriptor(
		window,
		"visualViewport",
	);

	beforeEach(() => {
		Object.defineProperty(window, "visualViewport", {
			value: null,
			configurable: true,
			writable: true,
		});
	});

	afterEach(() => {
		if (origVisualViewport) {
			Object.defineProperty(window, "visualViewport", origVisualViewport);
		}
		vi.restoreAllMocks();
	});

	it("点击开局预览「开始这个故事」时将 selectedPreset.floorZero 作为 openingText 传给 api.createStory", async () => {
		stubShelfBaselineApis();
		const createSpy = vi
			.spyOn(api, "createStory")
			.mockImplementation(async (req) => ({
				id: "s-new-floorzero",
				title: req.title,
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-zero",
			}));

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const previewDetails = await screen.findByTestId(
			NEXT_TESTIDS.onboardingPreviewCard,
		);
		expect(previewDetails.tagName).toBe("DETAILS");
		expect(previewDetails.hasAttribute("open")).toBe(false);
		const summary = within(previewDetails).getByText("新建故事", {
			exact: true,
		});
		expect(summary.tagName).toBe("SUMMARY");
		fireEvent.click(summary);
		expect(previewDetails.hasAttribute("open")).toBe(true);

		const presetBtn = await screen.findByTestId(
			`${NEXT_TESTIDS.onboardingPresetPrefix}frontier-relay`,
		);
		fireEvent.click(presetBtn);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.onboardingStartBtn));

		await waitFor(() => {
			expect(createSpy).toHaveBeenCalledTimes(1);
		});
		expect(createSpy).toHaveBeenCalledWith({
			title: "雾港电报站",
			openingText: expect.stringContaining("雾笛响了第三遍"),
		});
	});

	it("多格式拖拽区支持 .png/.json/.charx/.jsonl/.dramaticer.zip、.tar.gz dryRun 预检与确认、以及 .epub/.txt 原著流转", async () => {
		stubShelfBaselineApis({ canonEnabled: true });

		const cardSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "s-card",
				title: "导入角色卡",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-card",
			},
			cardName: "Lyra",
		} as unknown as ImportStoryResult);
		const chatSpy = vi.spyOn(api, "importChat").mockResolvedValue({
			story: {
				id: "s-chat",
				title: "导入聊天",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-chat",
			},
			mainPathNodeIds: ["n-chat"],
			nodeCount: 4,
			stateDiffCount: 0,
			authorNoteImported: false,
		} satisfies ImportChatResult);
		const packSpy = vi.spyOn(api, "importStoryPack").mockResolvedValue({
			story: {
				id: "s-pack",
				title: "导入故事包",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-pack",
			},
			counts: {
				nodes: 6,
				entities: 2,
				axioms: 1,
				rules: 0,
				playerEdits: 0,
				mediaFiles: 0,
			},
		} satisfies ImportStoryPackResult);

		const archivePreviewPayload: StArchiveImportResponse = {
			dryRun: true,
			importBatchId: "batch-tar-1",
			manifest: {
				format: "sillytavern-archive",
				counts: {
					characterCards: 2,
					chats: 1,
					matchedChats: 1,
					unmatchedChats: 0,
					worldbooks: 1,
					presets: 1,
					personas: 1,
					quickReplies: 0,
					regexScripts: 1,
				},
				skippedOrDowngraded: [],
				riskSummary: {
					highRiskScripts: [],
					externalDomains: [],
					xiaobaixTaskCards: [],
					redosRegexScripts: [],
				},
				tierBPreview: {
					acuChats: 1,
					reasoningFloors: 2,
					lwbChats: 1,
					qrfPlotChats: 1,
					chatu8Chats: 0,
				},
				warnings: [],
			},
			imported: null,
		};
		const archiveCommitPayload: StArchiveImportResponse = {
			dryRun: false,
			importBatchId: "batch-tar-1",
			manifest: archivePreviewPayload.manifest,
			imported: {
				characterProfileIds: ["p-1", "p-2"],
				storyIds: ["s-tar-1"],
				loreLibraryIds: ["l-1"],
				writingPresetIds: ["pr-1"],
				personaIds: ["pe-1"],
				textTransformIds: ["tt-1"],
				quickReplySetIds: [],
				rescuedAcuStories: 1,
				preservedReasoningFloors: 2,
				rescuedOutlineStories: 1,
				rescuedMediaRecords: 0,
			},
		};
		const archiveSpy = vi
			.spyOn(api, "importStArchive")
			.mockImplementation(async (_bytes, opts) =>
				opts?.dryRun ? archivePreviewPayload : archiveCommitPayload,
			);
		const canonSpy = vi.spyOn(api, "importCanonBook").mockResolvedValue({
			book: {
				id: "book-1",
				title: "雾港志",
				filename: "novel.epub",
				encoding: "utf-8",
				charCount: 12000,
				chapterCount: 8,
				createdAt: "2026-01-03T00:00:00Z",
			},
			chapters: [],
		} as unknown as ImportCanonBookResult);

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		const dropFile = async (file: File) => {
			await act(async () => {
				fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });
			});
		};

		await dropFile(makeFakeFile("hero.png", new Uint8Array([137, 80, 78, 71])));
		await dropFile(
			makeFakeFile("hero.json", new TextEncoder().encode('{"name":"A"}')),
		);
		await dropFile(makeFakeFile("hero.charx", new Uint8Array([80, 75, 3, 4])));
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledTimes(3);
		});

		await dropFile(
			makeFakeFile("chat.jsonl", new TextEncoder().encode('{"user_name":"U"}')),
		);
		await waitFor(() => {
			expect(chatSpy).toHaveBeenCalledTimes(1);
		});

		await dropFile(
			makeFakeFile("my.dramaticer.zip", new Uint8Array([80, 75, 3, 4])),
		);
		await waitFor(() => {
			expect(packSpy).toHaveBeenCalledTimes(1);
		});

		// .tar.gz 先触发 dryRun 预检展示，再由用户确认正式导入
		await dropFile(
			makeFakeFile("st-backup.tar.gz", new Uint8Array([0x1f, 0x8b, 8, 0])),
		);
		await waitFor(() => {
			expect(archiveSpy).toHaveBeenCalledWith(expect.any(Uint8Array), {
				dryRun: true,
				contentType: "application/gzip",
			});
		});
		const previewBox = await screen.findByTestId(
			NEXT_TESTIDS.shelfArchivePreview,
		);
		expect(previewBox.textContent).toContain("备份归档预检");
		expect(previewBox.textContent).toContain("台账记忆 1 局");

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfArchiveConfirmBtn));
		await waitFor(() => {
			expect(archiveSpy).toHaveBeenCalledWith(expect.any(Uint8Array), {
				dryRun: false,
				importBatchId: "batch-tar-1",
				contentType: "application/gzip",
			});
			expect(
				screen.getByTestId(NEXT_TESTIDS.shelfImportStatus).textContent,
			).toContain("已入库 1 个故事");
		});

		// .epub / .txt 原著导入
		await dropFile(makeFakeFile("novel.epub", new Uint8Array([80, 75, 3, 4])));
		await dropFile(
			makeFakeFile("novel.txt", new TextEncoder().encode("第一章 风起")),
		);
		await waitFor(() => {
			expect(canonSpy).toHaveBeenCalledTimes(2);
		});
	});

	it("原著能力关闭或返回 404 时给出中文启用提示并支持一键启用重试", async () => {
		stubShelfBaselineApis({ canonEnabled: false });
		const enableSpy = vi.spyOn(api, "updateGlobalPlugins").mockResolvedValue({
			plugins: [{ id: "native.canon", enabled: true }],
			switches: { "native.canon": true },
		} as unknown as GlobalPluginsView);
		const canonSpy = vi.spyOn(api, "importCanonBook").mockResolvedValue({
			book: {
				id: "book-2",
				title: "旧港长卷",
				filename: "book.txt",
				encoding: "utf-8",
				charCount: 500,
				chapterCount: 2,
				createdAt: "2026-01-03T00:00:00Z",
			},
			chapters: [],
		} as unknown as ImportCanonBookResult);

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [makeFakeFile("book.txt", new TextEncoder().encode("第一章"))],
				},
			});
		});
		expect(canonSpy).not.toHaveBeenCalled();
		const prompt = await screen.findByTestId(NEXT_TESTIDS.shelfCanonPrompt);
		expect(prompt.textContent).toContain("原著能力未启用");

		const enableBtn = prompt.querySelector(".next-row button");
		expect(enableBtn).not.toBeNull();
		if (enableBtn) fireEvent.click(enableBtn);
		await waitFor(() => {
			expect(enableSpy).toHaveBeenCalledWith({
				switches: { "native.canon": true },
			});
			expect(canonSpy).toHaveBeenCalledTimes(1);
			expect(screen.queryByTestId(NEXT_TESTIDS.shelfCanonPrompt)).toBeNull();
		});
	});

	it("原著自动启用写入故事作用域失败时显示错误、不导入、不报成功", async () => {
		stubShelfBaselineApis({ canonEnabled: false });
		const enableSpy = vi.spyOn(api, "updateGlobalPlugins").mockResolvedValue({
			plugins: [{ id: "native.canon", enabled: true }],
			switches: { "native.canon": true },
		} as unknown as GlobalPluginsView);
		const updateStorySpy = vi
			.spyOn(api, "updateStoryPlugins")
			.mockRejectedValue(new Error("保存故事原著开关失败"));
		const canonSpy = vi.spyOn(api, "importCanonBook");

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active initialStoryId="s-1">
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [makeFakeFile("book.txt", new TextEncoder().encode("第一章"))],
				},
			});
		});
		const prompt = await screen.findByTestId(NEXT_TESTIDS.shelfCanonPrompt);
		const enableBtn = prompt.querySelector(".next-row button");
		expect(enableBtn).not.toBeNull();
		if (enableBtn) fireEvent.click(enableBtn);
		await waitFor(() => {
			expect(enableSpy).toHaveBeenCalledWith({
				switches: { "native.canon": true },
			});
			expect(updateStorySpy).toHaveBeenCalledWith("s-1", {
				switches: { "native.canon": true },
			});
			expect(screen.getByRole("alert").textContent).toContain(
				"保存故事原著开关失败",
			);
		});
		expect(canonSpy).not.toHaveBeenCalled();
		expect(screen.getByTestId(NEXT_TESTIDS.shelfCanonPrompt)).toBeTruthy();
		expect(screen.queryByText(/已导入原著/)).toBeNull();
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
	});

	it("原著自动启用写入全局作用域失败时显示错误、不调用故事作用域且不报成功", async () => {
		stubShelfBaselineApis({ canonEnabled: false });
		const enableSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockRejectedValue(new Error("保存全局原著开关失败"));
		const updateStorySpy = vi.spyOn(api, "updateStoryPlugins");
		const canonSpy = vi.spyOn(api, "importCanonBook");

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active initialStoryId="s-1">
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [makeFakeFile("book.txt", new TextEncoder().encode("第一章"))],
				},
			});
		});
		const prompt = await screen.findByTestId(NEXT_TESTIDS.shelfCanonPrompt);
		const enableBtn = prompt.querySelector(".next-row button");
		expect(enableBtn).not.toBeNull();
		if (enableBtn) fireEvent.click(enableBtn);
		await waitFor(() => {
			expect(enableSpy).toHaveBeenCalledWith({
				switches: { "native.canon": true },
			});
			expect(screen.getByRole("alert").textContent).toContain(
				"保存全局原著开关失败",
			);
		});
		expect(updateStorySpy).not.toHaveBeenCalled();
		expect(canonSpy).not.toHaveBeenCalled();
		expect(screen.getByTestId(NEXT_TESTIDS.shelfCanonPrompt)).toBeTruthy();
		expect(screen.queryByText(/已导入原著/)).toBeNull();
		expect(localStorage.getItem("dramaticer.onDemandModules")).toBeNull();
	});

	it("故事卡支持封面加载与 404 占位回退、内联重命名、置顶重排、归档与切换已归档后恢复", async () => {
		const { activeList, archivedList } = stubShelfBaselineApis();

		const renameSpy = vi
			.spyOn(api, "updateStory")
			.mockImplementation(async (id, req) => ({
				id,
				title: req.title ?? "未知",
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-1",
			}));
		const metaSpy = vi.spyOn(api, "updateStoryMeta").mockImplementation(
			async (id, req) =>
				({
					storyId: id,
					pinned: req.pinned ?? false,
					tags: req.tags ?? [],
				}) satisfies StoryMetaView,
		);
		const deleteSpy = vi
			.spyOn(api, "deleteStory")
			.mockImplementation(async (id) => {
				const idx = activeList.findIndex((s) => s.id === id);
				if (idx >= 0) {
					const [removed] = activeList.splice(idx, 1);
					if (removed) {
						archivedList.push({
							...removed,
							archivedAt: "2026-01-06T00:00:00Z",
						});
					}
				}
				return { archived: true };
			});
		const restoreSpy = vi
			.spyOn(api, "restoreStory")
			.mockImplementation(async (id) => {
				const idx = archivedList.findIndex((s) => s.id === id);
				const [restored] = idx >= 0 ? archivedList.splice(idx, 1) : [];
				const view: StoryView = {
					...(restored ?? {
						id,
						title: "封存手稿",
						createdAt: "2026-01-01T00:00:00Z",
						headNodeId: "n-arch",
					}),
					archivedAt: null,
				};
				activeList.push(view);
				return view;
			});

		const { container } = render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		// 封面图与 404 onError 回退占位符
		const coverImg = await screen.findByTestId(
			`${NEXT_TESTIDS.shelfStoryCoverPrefix}s-1`,
		);
		expect(coverImg.tagName).toBe("IMG");
		expect(coverImg.getAttribute("src")).toBe("/api/stories/s-1/media/cover");
		fireEvent.error(coverImg);
		const coverFallback = screen.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCoverPrefix}s-1`,
		);
		expect(coverFallback.tagName).toBe("DIV");
		expect(coverFallback.textContent).toBe("雨");

		// 内联重命名（位于故事卡原生 details 的「管理」summary 内）
		const cardBeforeRename = screen.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCardPrefix}s-1`,
		);
		const manageSummary = within(cardBeforeRename).getByText("管理", {
			exact: true,
		});
		expect(manageSummary.tagName).toBe("SUMMARY");
		const manageDetails = manageSummary.closest("details");
		expect(manageDetails?.hasAttribute("open")).toBe(false);
		fireEvent.click(manageSummary);
		expect(manageDetails?.hasAttribute("open")).toBe(true);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}s-1`),
		);
		const renameInput = screen.getByTestId(
			`${NEXT_TESTIDS.shelfStoryRenameInputPrefix}s-1`,
		);
		fireEvent.change(renameInput, { target: { value: "雨夜茶馆新卷" } });
		const form = renameInput.closest("form");
		expect(form).not.toBeNull();
		if (form) fireEvent.submit(form);
		await waitFor(() => {
			expect(renameSpy).toHaveBeenCalledWith("s-1", { title: "雨夜茶馆新卷" });
			expect(
				screen.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}s-1`)
					.textContent,
			).toContain("雨夜茶馆新卷");
		});

		// 置顶 s-2，置顶卡片排序提前
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.shelfStoryPinBtnPrefix}s-2`),
		);
		await waitFor(() => {
			expect(metaSpy).toHaveBeenCalledWith("s-2", { pinned: true });
		});
		const cardsAfterPin = container.querySelectorAll(
			`[data-testid^="${NEXT_TESTIDS.shelfStoryCardPrefix}"]`,
		);
		expect(cardsAfterPin[0]?.getAttribute("data-testid")).toBe(
			`${NEXT_TESTIDS.shelfStoryCardPrefix}s-2`,
		);

		// 归档 s-1
		const cardBeforeArchive = screen.getByTestId(
			`${NEXT_TESTIDS.shelfStoryCardPrefix}s-1`,
		);
		const archiveManageSummary = within(cardBeforeArchive).getByText("管理", {
			exact: true,
		});
		const archiveManageDetails = archiveManageSummary.closest("details");
		if (!archiveManageDetails?.hasAttribute("open")) {
			fireEvent.click(archiveManageSummary);
		}
		expect(archiveManageDetails?.hasAttribute("open")).toBe(true);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}s-1`),
		);
		await waitFor(() => {
			expect(deleteSpy).toHaveBeenCalledWith("s-1");
			expect(
				screen.queryByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}s-1`),
			).toBeNull();
		});

		// 切换到已归档视图并恢复 s-arch
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfFilterArchived));
		const restoreBtn = await screen.findByTestId(
			`${NEXT_TESTIDS.shelfStoryRestoreBtnPrefix}s-arch`,
		);
		fireEvent.click(restoreBtn);
		await waitFor(() => {
			expect(restoreSpy).toHaveBeenCalledWith("s-arch");
			expect(
				screen.queryByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}s-arch`),
			).toBeNull();
		});
	});

	it("彻底删除确认弹窗注册 useOverlay 与 data-overlay-open，支持 Esc 与遮罩点击关闭", () => {
		render(
			<ToastProvider>
				<OverlayStackProvider active>
					<NextShelfStoryCard
						story={ARCHIVED_STORIES[0] as StoryView}
						isArchived
						active
						onOpen={() => {}}
						onRenamed={() => {}}
						onMetaUpdated={() => {}}
						onArchived={() => {}}
						onRestored={() => {}}
						onError={() => {}}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}s-arch`),
		);
		const modal = screen.getByTestId(NEXT_TESTIDS.shelfPurgeModal);
		const backdrop = modal.parentElement;
		expect(backdrop?.getAttribute("data-overlay-open")).toBe("1");

		fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
		expect(screen.queryByTestId(NEXT_TESTIDS.shelfPurgeModal)).toBeNull();

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}s-arch`),
		);
		const modal2 = screen.getByTestId(NEXT_TESTIDS.shelfPurgeModal);
		if (modal2.parentElement) fireEvent.click(modal2.parentElement);
		expect(screen.queryByTestId(NEXT_TESTIDS.shelfPurgeModal)).toBeNull();
	});

	it("书架直接导入 JSONL 摘要显示去重后的恢复标题、不带详情正文且不被后续提示覆盖", async () => {
		stubShelfBaselineApis();
		const restoredTitle = "已按正文恢复候选位置_SHELF_TITLE";
		const otherTitle = "归档次要提示_SHELF_TITLE";
		const privateDetail = "详情正文_PRIVATE_BODY_MARK";
		const secondDetail = "第二条详情_PRIVATE_BODY2";
		const thirdDetail = "其他详情_PRIVATE_BODY3";
		const warnings: readonly ImportAuditWarning[] = [
			{
				code: "st-chat-selection-restored",
				severity: "info",
				title: restoredTitle,
				message: privateDetail,
			},
			{
				code: "st-chat-selection-restored",
				severity: "info",
				title: restoredTitle,
				message: secondDetail,
			},
			{
				code: "other-warning",
				severity: "warning",
				title: otherTitle,
				message: thirdDetail,
			},
		];
		const chatSpy = vi.spyOn(api, "importChat").mockResolvedValue({
			story: {
				id: "s-chat-notice",
				title: "提示聊天",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-chat-notice",
			},
			mainPathNodeIds: ["n-chat-notice"],
			nodeCount: 4,
			stateDiffCount: 0,
			authorNoteImported: false,
			warnings,
		} satisfies ImportChatResult);
		const cardSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "s-later-card",
				title: "后续角色",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-later-card",
			},
			cardName: "后续角色",
		} as unknown as ImportStoryResult);

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [
						makeFakeFile(
							"chat.jsonl",
							new TextEncoder().encode('{"user_name":"U"}'),
						),
					],
				},
			});
		});
		await waitFor(() => {
			expect(chatSpy).toHaveBeenCalledTimes(1);
			const text = screen
				.queryAllByRole("status")
				.map((node) => node.textContent ?? "")
				.join("\n");
			expect(text).toContain("已导入对话记录「提示聊天」（共 4 楼）");
		});
		const notificationText = screen
			.queryAllByRole("status")
			.map((node) => node.textContent ?? "")
			.join("\n");
		expect(notificationText).toContain(restoredTitle);
		expect(notificationText).toContain(otherTitle);
		expect(notificationText.split(restoredTitle).length - 1).toBe(1);
		expect(notificationText.split(otherTitle).length - 1).toBe(1);
		expect(notificationText).not.toContain(privateDetail);
		expect(notificationText).not.toContain(secondDetail);
		expect(notificationText).not.toContain(thirdDetail);

		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [makeFakeFile("later.png", new Uint8Array([137, 80, 78, 71]))],
				},
			});
		});
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledTimes(1);
			const text = screen
				.queryAllByRole("status")
				.map((node) => node.textContent ?? "")
				.join("\n");
			expect(text).toContain("已导入角色卡「后续角色」");
		});
		const afterLaterToast = screen
			.queryAllByRole("status")
			.map((node) => node.textContent ?? "")
			.join("\n");
		expect(afterLaterToast).toContain("已导入对话记录「提示聊天」（共 4 楼）");
		expect(afterLaterToast).toContain(restoredTitle);
		expect(afterLaterToast).toContain(otherTitle);
		expect(afterLaterToast.split(restoredTitle).length - 1).toBe(1);
	});

	it("书架归档预览按不同 message 去重、确认消息追加去重标题且不被后续提示覆盖", async () => {
		stubShelfBaselineApis();
		const restoredTitle = "已按正文恢复候选位置_ARCHIVE_TITLE";
		const otherTitle = "归档其他提示_ARCHIVE_TITLE";
		const anotherTitle = "归档再一条提示_ARCHIVE_TITLE";
		const detailOne = "恢复详情一_ARCHIVE_MSG_MARK";
		const detailTwo = "恢复详情二_ARCHIVE_MSG_MARK";
		const warnings: readonly ImportAuditWarning[] = [
			{
				code: "st-chat-selection-restored",
				severity: "info",
				title: restoredTitle,
				message: detailOne,
			},
			{
				code: "st-chat-selection-restored",
				severity: "info",
				title: restoredTitle,
				message: detailOne,
			},
			{
				code: "other-warning",
				severity: "warning",
				title: otherTitle,
				message: detailTwo,
			},
			{
				code: "another-warning",
				severity: "warning",
				title: anotherTitle,
				message: detailTwo,
			},
		];
		const manifest: StArchiveImportResponse["manifest"] = {
			format: "sillytavern-archive",
			counts: {
				characterCards: 0,
				chats: 1,
				matchedChats: 0,
				unmatchedChats: 1,
				worldbooks: 0,
				presets: 0,
				personas: 0,
				quickReplies: 0,
				regexScripts: 0,
			},
			skippedOrDowngraded: [],
			riskSummary: {
				highRiskScripts: [],
				externalDomains: [],
				xiaobaixTaskCards: [],
				redosRegexScripts: [],
			},
			tierBPreview: {
				acuChats: 0,
				reasoningFloors: 0,
				lwbChats: 0,
				qrfPlotChats: 0,
				chatu8Chats: 0,
			},
			warnings: [...warnings],
		};
		const previewPayload: StArchiveImportResponse = {
			dryRun: true,
			importBatchId: "batch-archive-notice",
			manifest,
			imported: null,
		};
		const commitPayload: StArchiveImportResponse = {
			dryRun: false,
			importBatchId: "batch-archive-notice",
			manifest,
			imported: {
				characterProfileIds: [],
				storyIds: ["s-archive-notice"],
				loreLibraryIds: [],
				writingPresetIds: [],
				personaIds: [],
				textTransformIds: [],
				quickReplySetIds: [],
				rescuedAcuStories: 0,
				preservedReasoningFloors: 0,
				rescuedOutlineStories: 0,
				rescuedMediaRecords: 0,
			},
		};
		const archiveSpy = vi
			.spyOn(api, "importStArchive")
			.mockImplementation(async (_bytes, opts) =>
				opts?.dryRun ? previewPayload : commitPayload,
			);
		const cardSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "s-archive-later-card",
				title: "归档后续角色",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-archive-later-card",
			},
			cardName: "归档后续角色",
		} as unknown as ImportStoryResult);

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [
						makeFakeFile("backup.tar.gz", new Uint8Array([0x1f, 0x8b, 8, 0])),
					],
				},
			});
		});
		await waitFor(() => {
			expect(archiveSpy).toHaveBeenCalledWith(expect.any(Uint8Array), {
				dryRun: true,
				contentType: "application/gzip",
			});
		});
		const previewBox = await screen.findByTestId(
			NEXT_TESTIDS.shelfArchivePreview,
		);
		const previewText = previewBox.textContent ?? "";
		expect(previewText).toContain(detailOne);
		expect(previewText).toContain(detailTwo);
		expect(previewText.split(detailOne).length - 1).toBe(1);
		expect(previewText.split(detailTwo).length - 1).toBe(1);

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfArchiveConfirmBtn));
		await waitFor(() => {
			expect(archiveSpy).toHaveBeenCalledWith(expect.any(Uint8Array), {
				dryRun: false,
				importBatchId: "batch-archive-notice",
				contentType: "application/gzip",
			});
			const text = screen
				.queryAllByRole("status")
				.map((node) => node.textContent ?? "")
				.join("\n");
			expect(text).toContain("已导入归档：1 个故事、0 份角色档案");
		});
		const confirmText = screen
			.queryAllByRole("status")
			.map((node) => node.textContent ?? "")
			.join("\n");
		expect(confirmText).toContain(restoredTitle);
		expect(confirmText).toContain(otherTitle);
		expect(confirmText).toContain(anotherTitle);
		expect(confirmText.split(restoredTitle).length - 1).toBe(1);
		expect(confirmText.split(otherTitle).length - 1).toBe(1);
		expect(confirmText.split(anotherTitle).length - 1).toBe(1);
		expect(confirmText).not.toContain(detailOne);

		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [
						makeFakeFile(
							"archive-later.png",
							new Uint8Array([137, 80, 78, 71]),
						),
					],
				},
			});
		});
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledTimes(1);
			const text = screen
				.queryAllByRole("status")
				.map((node) => node.textContent ?? "")
				.join("\n");
			expect(text).toContain("已导入角色卡「归档后续角色」");
		});
		const afterLaterToast = screen
			.queryAllByRole("status")
			.map((node) => node.textContent ?? "")
			.join("\n");
		expect(afterLaterToast).toContain("已导入归档：1 个故事、0 份角色档案");
		expect(afterLaterToast.split(restoredTitle).length - 1).toBe(1);
	});

	it("书架无警告归档的预览与确认消息不追加恢复提示", async () => {
		stubShelfBaselineApis();
		const manifest: StArchiveImportResponse["manifest"] = {
			format: "sillytavern-archive",
			counts: {
				characterCards: 0,
				chats: 1,
				matchedChats: 0,
				unmatchedChats: 1,
				worldbooks: 0,
				presets: 0,
				personas: 0,
				quickReplies: 0,
				regexScripts: 0,
			},
			skippedOrDowngraded: [],
			riskSummary: {
				highRiskScripts: [],
				externalDomains: [],
				xiaobaixTaskCards: [],
				redosRegexScripts: [],
			},
			tierBPreview: {
				acuChats: 0,
				reasoningFloors: 0,
				lwbChats: 0,
				qrfPlotChats: 0,
				chatu8Chats: 0,
			},
			warnings: [],
		};
		const previewPayload: StArchiveImportResponse = {
			dryRun: true,
			importBatchId: "batch-archive-clean",
			manifest,
			imported: null,
		};
		const commitPayload: StArchiveImportResponse = {
			dryRun: false,
			importBatchId: "batch-archive-clean",
			manifest,
			imported: {
				characterProfileIds: [],
				storyIds: ["s-archive-clean"],
				loreLibraryIds: [],
				writingPresetIds: [],
				personaIds: [],
				textTransformIds: [],
				quickReplySetIds: [],
				rescuedAcuStories: 0,
				preservedReasoningFloors: 0,
				rescuedOutlineStories: 0,
				rescuedMediaRecords: 0,
			},
		};
		vi.spyOn(api, "importStArchive").mockImplementation(async (_bytes, opts) =>
			opts?.dryRun ? previewPayload : commitPayload,
		);

		render(
			<MemoryRouter initialEntries={["/"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextShelfView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		const dropzone = await screen.findByTestId(NEXT_TESTIDS.shelfDropzone);
		await act(async () => {
			fireEvent.drop(dropzone, {
				dataTransfer: {
					files: [
						makeFakeFile("clean.tar.gz", new Uint8Array([0x1f, 0x8b, 8, 0])),
					],
				},
			});
		});
		const previewBox = await screen.findByTestId(
			NEXT_TESTIDS.shelfArchivePreview,
		);
		expect(previewBox.textContent).not.toContain("已按正文恢复候选位置");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfArchiveConfirmBtn));
		await waitFor(() => {
			const text = screen
				.queryAllByRole("status")
				.map((node) => node.textContent ?? "")
				.join("\n");
			expect(text).toContain("已导入归档：1 个故事、0 份角色档案");
		});
		const cleanText = screen
			.queryAllByRole("status")
			.map((node) => node.textContent ?? "")
			.join("\n");
		expect(cleanText).toBe("已导入归档：1 个故事、0 份角色档案");
		expect(cleanText).not.toContain("已按正文恢复候选位置");
	});
});
