import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	CanonBookDetailView,
	CanonBookView,
	CanonChapterRecord,
	CanonCompiledView,
	CanonDirectionView,
	GlobalPluginsView,
	ImportCanonBookResult,
	StartCanonStoryResult,
	StoryBootstrapView,
	StoryCanonPageView,
	StoryCanonView,
	StoryView,
} from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, syncAutoApi } from "../src/api";
import {
	loadLocalCanonCursor,
	saveLocalCanonCursor,
} from "../src/features/canon/canon-cursor-state";
import { createComposerStore } from "../src/lib/composer-store";
import { loadOnDemandModuleSwitch } from "../src/lib/on-demand-modules";
import { createStreamingStore } from "../src/lib/streaming-store";
import { ToastProvider } from "../src/lib/toast";
import { NextPlayComposer } from "../src/shell/NextPlayComposer";
import { NextPlayView } from "../src/shell/NextPlayView";
import { NextSettingsView } from "../src/shell/NextSettingsView";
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

const SAMPLE_BOOK: CanonBookView = {
	id: "book-1",
	title: "雾港旧闻",
	filename: "fog-harbor.epub",
	encoding: "utf-8",
	charCount: 4200,
	chapterCount: 3,
	status: "ready",
	hasText: true,
	createdAt: "2026-01-01T00:00:00Z",
};

const SAMPLE_CHAPTERS: readonly CanonChapterRecord[] = [
	{
		id: "ch-1",
		bookId: "book-1",
		ordinal: 1,
		volumeTitle: "第一卷 潮起",
		title: "灯塔守夜",
		kind: "chapter",
		paragraphCount: 3,
		charCount: 300,
		paragraphs: [
			"夜潮拍打防波堤。",
			"铜铃响了三声，值夜人推门而出。",
			"雾中驶来一艘未点灯的黑船。",
		],
		createdAt: "2026-01-01T00:00:00Z",
	},
	{
		id: "ch-2",
		bookId: "book-1",
		ordinal: 2,
		volumeTitle: "第一卷 潮起",
		title: "旧账入港",
		kind: "chapter",
		paragraphCount: 2,
		charCount: 220,
		paragraphs: ["码头账房的煤油灯彻夜未熄。", "船长把半枚青铜徽记留在柜台。"],
		createdAt: "2026-01-01T00:00:00Z",
	},
	{
		id: "ch-3",
		bookId: "book-1",
		ordinal: 3,
		volumeTitle: "第二卷 暗门",
		title: "钟楼密信",
		kind: "chapter",
		paragraphCount: 2,
		charCount: 200,
		paragraphs: ["钟楼齿轮停在十一点。", "抽屉夹层藏着一封火漆信。"],
		createdAt: "2026-01-01T00:00:00Z",
	},
];

const SAMPLE_BOOK_DETAIL: CanonBookDetailView = {
	book: SAMPLE_BOOK,
	chapters: SAMPLE_CHAPTERS.map(({ paragraphs: _p, ...summary }) => summary),
};

function makeBootstrap(canon: CanonDirectionView | null): StoryBootstrapView {
	return {
		story: {
			id: "s-canon-1",
			title: "雾港同人线",
			createdAt: "2026-01-01T00:00:00Z",
			headNodeId: "n-1",
			cardId: null,
		},
		settings: {
			storyId: "s-canon-1",
			turnMode: "fast",
			persona: "旅人",
		} as unknown as StoryBootstrapView["settings"],
		path: {
			storyId: "s-canon-1",
			headNodeId: "n-1",
			headRevision: 1,
			hasMore: false,
			nodes: [
				{
					id: "n-1",
					storyId: "s-canon-1",
					parentId: null,
					role: "assistant",
					raw: "雾气漫过石阶。",
					createdAt: "2026-01-01T00:00:00Z",
					images: [],
				},
			],
		},
		floors: { floors: [] },
		direction: {
			wants: [],
			opens: [],
			pushDirections: [],
			canon,
		} as unknown as StoryBootstrapView["direction"],
		dock: { present: [] } as unknown as StoryBootstrapView["dock"],
		backgroundHealth: {
			light: "green",
			paused: false,
			failures: 0,
			failedNodeId: null,
			failedFloorNo: null,
			kind: null,
			model: null,
			channel: null,
			error: null,
			at: null,
			pendingCount: 0,
			runningCount: 0,
			staleBranches: [],
			activeReplay: null,
			roles: [],
		},
		plugins: {
			storyId: "s-canon-1",
			profileId: "next-gen-native",
			scopeRevision: 1,
			profiles: [],
			plugins: [],
			options: {},
			loreMigration: {
				totalCount: 0,
				migratedCount: 0,
				pendingCount: 0,
				migratedAt: null,
			},
		},
		activeTurn: { active: false, status: "idle", runId: null, mode: null },
		entities: [],
	} as unknown as StoryBootstrapView;
}

describe("W3-M1 按需原著同人引擎（零首屏开销、懒加载、切入开局与游标偏离条）", () => {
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

	it("默认关闭 native.canon 时：书架与写作台不挂载原著组件、零杂项 UI、零 canon HTTP 请求", async () => {
		vi.spyOn(api, "listStories").mockResolvedValue([]);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "compat.st-importer": true },
		} as unknown as GlobalPluginsView);
		const listCanonSpy = vi.spyOn(api, "listCanonBooks");
		const getStoryCanonSpy = vi.spyOn(api, "getStoryCanon");
		const getStoryCanonPageSpy = vi.spyOn(api, "getStoryCanonPage");
		const getCanonBookSpy = vi.spyOn(api, "getCanonBook");

		const composerStore = createComposerStore({
			initialStoryId: "s-normal",
			storage: null,
		});
		const streamingStore = createStreamingStore();

		try {
			const shelfView = render(
				<MemoryRouter initialEntries={["/"]}>
					<ToastProvider>
						<NextShellProvider active>
							<NextShelfView />
						</NextShellProvider>
					</ToastProvider>
				</MemoryRouter>,
			);
			await waitFor(() => {
				expect(api.getGlobalPlugins).toHaveBeenCalled();
			});

			expect(shelfView.queryByTestId(NEXT_TESTIDS.shelfTabCanon)).toBeNull();
			expect(shelfView.queryByTestId("canon-shelf-panel")).toBeNull();
			expect(listCanonSpy).not.toHaveBeenCalled();

			const noop = () => {};
			const playView = render(
				<ToastProvider>
					<NextPlayComposer
						storyId="s-normal"
						canonEnabled={false}
						canonInfo={null}
						composerStore={composerStore}
						streamingStore={streamingStore}
						turnMode="fast"
						isMobile={false}
						queuedMessage={null}
						onSend={noop}
						onQueue={noop}
						onCancelQueue={noop}
						onSteer={noop}
						onStop={noop}
						onPush={noop}
						onChangeMode={noop}
						onOpenWorkbench={noop}
					/>
				</ToastProvider>,
			);

			expect(playView.queryByTestId("canon-cursor-bar")).toBeNull();
			expect(getStoryCanonSpy).not.toHaveBeenCalled();
			expect(getStoryCanonPageSpy).not.toHaveBeenCalled();
			expect(getCanonBookSpy).not.toHaveBeenCalled();
		} finally {
			composerStore.dispose();
			streamingStore.dispose();
		}
	});

	it("设置页「按需故事模块」可开关原著同人引擎，且 Play 视图禁用开关时零 canon 请求与零杂项", async () => {
		vi.spyOn(api, "getChannels").mockResolvedValue({
			channels: [],
			models: [],
			roles: { writer: null, settler: null, planner: null },
			warnings: [],
		} as unknown as Awaited<ReturnType<typeof api.getChannels>>);
		vi.spyOn(api, "getBackupStatus").mockResolvedValue({
			dbSizeBytes: 2048,
		} as unknown as Awaited<ReturnType<typeof api.getBackupStatus>>);
		vi.spyOn(api, "getSyncOplog").mockResolvedValue({
			deviceId: "dev-1",
			latestSeq: 0,
			latestHlc: "",
			entries: [],
		});
		vi.spyOn(syncAutoApi, "getSyncAutoStatus").mockResolvedValue({
			config: {
				enabled: false,
				hasPassphrase: false,
				debounceMs: 2_000,
				pollIntervalMs: 15_000,
				syncMediaOnPull: true,
				transport: null,
			},
			status: {
				enabled: false,
				running: false,
				state: "idle",
				deviceId: "dev-1",
				transportKind: null,
				lastSyncAt: null,
				lastPushAt: null,
				lastPullAt: null,
				lastError: null,
				pendingConflictCount: 0,
				conflictRetryCount: 0,
				nextRetryAt: null,
				pushedSegments: 0,
				pulledSegments: 0,
				pushedBlobs: 0,
				pulledBlobs: 0,
			},
		});
		vi.spyOn(api.lan, "getStatus").mockResolvedValue({
			enabled: false,
			mode: "disabled",
			canManage: true,
			port: null,
			urls: [],
			activeTokenExpiresAt: null,
			activeSessions: 0,
			passwordEnabled: false,
			sessions: [],
		});
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [],
			switches: { "compat.st-importer": true },
		} as unknown as GlobalPluginsView);
		const updateGlobalSpy = vi
			.spyOn(api, "updateGlobalPlugins")
			.mockResolvedValue({
				plugins: [],
				switches: { "native.canon": true },
			} as unknown as GlobalPluginsView);
		vi.spyOn(api, "getStoryBootstrap").mockResolvedValue(
			makeBootstrap({
				bookId: "book-1",
				bookTitle: "雾港旧闻",
				eventId: 10,
				eventOrdinal: 1,
				chapterOrdinal: 1,
				title: "灯塔守夜",
				summary: "雾夜巡视",
				upcoming: [],
				pendingAdvance: 0,
				windowMode: "summary_only",
				allowFullBookSpoilers: false,
			}),
		);
		const getStoryCanonSpy = vi.spyOn(api, "getStoryCanon");

		const settingsView = render(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);

		expect(
			await settingsView.findByTestId(NEXT_TESTIDS.settingsGroupModules),
		).not.toBeNull();
		const canonToggle = settingsView.getByTestId(
			`${NEXT_TESTIDS.settingsModuleTogglePrefix}native.canon`,
		);
		expect(canonToggle.getAttribute("aria-checked")).toBe("false");
		expect(canonToggle.textContent).toBe("已关闭");

		fireEvent.click(canonToggle);
		await waitFor(() => {
			expect(canonToggle.getAttribute("aria-checked")).toBe("true");
			expect(canonToggle.textContent).toBe("已开启");
		});
		expect(loadOnDemandModuleSwitch("native.canon", false, localStorage)).toBe(
			true,
		);
		expect(updateGlobalSpy).toHaveBeenCalledWith({
			switches: { "native.canon": true },
		});

		// 即使服务端带回了 canon direction，若 capabilities=[] 显式禁用则不挂载游标条且零请求
		const playView = render(
			<MemoryRouter initialEntries={["/stories/s-canon-1/play"]}>
				<ToastProvider>
					<NextShellProvider active>
						<NextPlayView storyId="s-canon-1" active capabilities={[]} />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		await waitFor(() => {
			expect(api.getStoryBootstrap).toHaveBeenCalled();
		});

		expect(playView.queryByTestId(NEXT_TESTIDS.canonTrackBadge)).toBeNull();
		expect(playView.queryByTestId("canon-cursor-bar")).toBeNull();
		expect(getStoryCanonSpy).not.toHaveBeenCalled();
	});

	it("开启 native.canon 后：CanonShelfPanel 懒加载导入 EPUB/TXT、预览分卷章节并从章节切入开局", async () => {
		vi.spyOn(api, "listStories").mockResolvedValue([]);
		vi.spyOn(api, "getGlobalPlugins").mockResolvedValue({
			plugins: [{ id: "native.canon", enabled: true }],
			switches: { "native.canon": true },
		} as unknown as GlobalPluginsView);

		const booksState: CanonBookView[] = [];
		vi.spyOn(api, "listCanonBooks").mockImplementation(async () => [
			...booksState,
		]);
		const importSpy = vi
			.spyOn(api, "importCanonBook")
			.mockImplementation(async () => {
				booksState.push(SAMPLE_BOOK);
				return {
					book: SAMPLE_BOOK,
					chapters: SAMPLE_BOOK_DETAIL.chapters,
				} satisfies ImportCanonBookResult;
			});
		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getCanonChapter").mockImplementation(
			async (_bookId, chapterId) =>
				SAMPLE_CHAPTERS.find((c) => c.id === chapterId) ?? SAMPLE_CHAPTERS[0],
		);
		const createStorySpy = vi
			.spyOn(api, "createStory")
			.mockImplementation(async (req) => ({
				id: "s-cutin-1",
				title: req.title,
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-cutin-0",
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

		const canonTab = await screen.findByTestId(NEXT_TESTIDS.shelfTabCanon);
		fireEvent.click(canonTab);
		const panel = await screen.findByTestId("canon-shelf-panel");
		expect(panel).toBeTruthy();

		const fileInput = screen.getByTestId("canon-import-input");
		fireEvent.change(fileInput, {
			target: {
				files: [
					makeFakeFile("fog-harbor.epub", new Uint8Array([80, 75, 3, 4])),
				],
			},
		});
		await waitFor(() => {
			expect(importSpy).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId("canon-chapters-list").textContent).toContain(
				"第一卷 潮起",
			);
		});

		fireEvent.click(await screen.findByTestId("canon-chapter-item-2"));
		await waitFor(() => {
			expect(screen.getByTestId("canon-chapter-preview").textContent).toContain(
				"码头账房的煤油灯彻夜未熄",
			);
		});

		fireEvent.click(screen.getByTestId("canon-start-from-chapter-btn"));
		await waitFor(() => {
			expect(createStorySpy).toHaveBeenCalledWith({
				title: "雾港旧闻 · 旧账入港",
				openingText: expect.stringContaining("第 2 章「旧账入港」"),
			});
		});

		const savedCursor = loadLocalCanonCursor("s-cutin-1", localStorage);
		expect(savedCursor?.bookId).toBe("book-1");
		expect(savedCursor?.chapterOrdinal).toBe(2);
		expect(savedCursor?.startChapterOrdinal).toBe(2);
	});

	it("CanonShelfPanel 在已汇编原著下走 startCanonStory 绑定开局事件", async () => {
		const compiledBook: CanonBookView = {
			...SAMPLE_BOOK,
			status: "extracted",
		};
		vi.spyOn(api, "listCanonBooks").mockResolvedValue([compiledBook]);
		vi.spyOn(api, "getCanonBook").mockResolvedValue({
			book: compiledBook,
			chapters: SAMPLE_BOOK_DETAIL.chapters,
		});
		vi.spyOn(api, "getCanonChapter").mockResolvedValue(SAMPLE_CHAPTERS[1]);
		vi.spyOn(api, "getCanonCompiled").mockResolvedValue({
			compilation: {
				bookId: "book-1",
				status: "done",
				model: "m1",
				llmCalls: 1,
				llmTokens: 100,
				lastError: null,
				startedAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-01T00:00:00Z",
			},
			entities: [],
			events: [
				{
					id: 202,
					bookId: "book-1",
					chapterId: "ch-2",
					chapterOrdinal: 2,
					seq: 1,
					title: "船长留徽",
					summary: "船长把半枚青铜徽记留在柜台。",
					digest: "留徽",
					participants: ["船长"],
					location: "码头账房",
					timeText: null,
					paragraphStart: 1,
					paragraphEnd: 2,
					isInterlude: false,
					timelineOrder: 2,
					isTurningPoint: true,
					createdAt: "2026-01-01T00:00:00Z",
				},
			],
			voices: [],
			facts: [],
			pages: null,
			worldIndex: null,
		} as unknown as CanonCompiledView);

		const startCanonSpy = vi.spyOn(api, "startCanonStory").mockResolvedValue({
			story: {
				id: "s-compiled-1",
				title: "雾港旧闻 · 旧账入港",
				createdAt: "2026-01-01T00:00:00Z",
				headNodeId: "n-0",
			} as StoryView,
		} as unknown as StartCanonStoryResult);
		const openedIds: string[] = [];

		const { CanonShelfPanel } = await import(
			"../src/features/canon/CanonShelfPanel"
		);
		render(
			<ToastProvider>
				<CanonShelfPanel onOpenStory={(id) => openedIds.push(id)} />
			</ToastProvider>,
		);

		fireEvent.click(await screen.findByTestId("canon-chapter-item-2"));
		fireEvent.click(screen.getByTestId("canon-start-from-chapter-btn"));

		await waitFor(() => {
			expect(startCanonSpy).toHaveBeenCalledWith({
				title: "雾港旧闻 · 旧账入港",
				bookId: "book-1",
				startEventId: 202,
				identityKind: "custom",
				playerName: "旅人",
			});
			expect(openedIds).toEqual(["s-compiled-1"]);
		});
	});

	it("CanonShelfPanel 章节预览支持编辑标题与类型并读回", async () => {
		vi.spyOn(api, "listCanonBooks").mockResolvedValue([SAMPLE_BOOK]);
		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getCanonChapter").mockImplementation(
			async (_bookId, chapterId) =>
				SAMPLE_CHAPTERS.find((chapter) => chapter.id === chapterId) ??
				SAMPLE_CHAPTERS[0],
		);
		const updated: CanonChapterRecord = {
			...SAMPLE_CHAPTERS[1],
			title: "旧账入港·修订",
			kind: "extra",
		};
		const updateSpy = vi
			.spyOn(api, "updateCanonChapter")
			.mockResolvedValue(updated);
		const { CanonShelfPanel } = await import(
			"../src/features/canon/CanonShelfPanel"
		);
		render(
			<ToastProvider>
				<CanonShelfPanel onOpenStory={() => {}} />
			</ToastProvider>,
		);

		fireEvent.click(await screen.findByTestId("canon-chapter-item-2"));
		const titleInput = (await screen.findByTestId(
			NEXT_TESTIDS.canonChapterTitleInput,
		)) as HTMLInputElement;
		fireEvent.change(titleInput, { target: { value: "旧账入港·修订" } });
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.canonChapterKindSelect), {
			target: { value: "extra" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.canonChapterSaveBtn));

		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("book-1", "ch-2", {
				title: "旧账入港·修订",
				kind: "extra",
			});
			expect(screen.getByTestId("canon-chapters-list").textContent).toContain(
				"旧账入港·修订",
			);
		});
		expect(titleInput.value).toBe("旧账入港·修订");
	});

	it("CanonShelfPanel 章节预览提供合并与拆分操作并在 409 时保留输入与预览", async () => {
		vi.spyOn(api, "listCanonBooks").mockResolvedValue([SAMPLE_BOOK]);
		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getCanonChapter").mockImplementation(
			async (_bookId, chapterId) =>
				SAMPLE_CHAPTERS.find((chapter) => chapter.id === chapterId) ??
				SAMPLE_CHAPTERS[0],
		);
		const mergedDetail: CanonBookDetailView = {
			book: { ...SAMPLE_BOOK, chapterCount: 2 },
			chapters: SAMPLE_BOOK_DETAIL.chapters.slice(0, 2),
		};
		const mergeSpy = vi
			.spyOn(api, "mergeCanonChapter")
			.mockResolvedValue(mergedDetail);
		const splitDetail: CanonBookDetailView = {
			book: { ...SAMPLE_BOOK, chapterCount: 4 },
			chapters: [
				...SAMPLE_BOOK_DETAIL.chapters.slice(0, 2),
				{
					...(SAMPLE_BOOK_DETAIL.chapters[1] ?? SAMPLE_BOOK_DETAIL.chapters[0]),
					id: "ch-2b",
					ordinal: 3,
					title: "旧账入港（续）",
					paragraphCount: 1,
				},
				{
					...(SAMPLE_BOOK_DETAIL.chapters[2] ?? SAMPLE_BOOK_DETAIL.chapters[0]),
					ordinal: 4,
				},
			],
		};
		const splitSpy = vi
			.spyOn(api, "splitCanonChapter")
			.mockResolvedValueOnce(splitDetail)
			.mockRejectedValueOnce(
				new ApiError(409, {
					code: "canon_chapter_in_use",
					message:
						"这一章有故事绑定或游标引用，不能拆分或重新抽取：「旧账入港」（故事：s-bound）",
					bookId: "book-1",
					chapterId: "ch-2",
					chapterTitle: "旧账入港",
					storyIds: ["s-bound"],
				}),
			);
		const { CanonShelfPanel } = await import(
			"../src/features/canon/CanonShelfPanel"
		);
		render(
			<ToastProvider>
				<CanonShelfPanel onOpenStory={() => {}} />
			</ToastProvider>,
		);

		fireEvent.click(await screen.findByTestId("canon-chapter-item-2"));
		await screen.findByTestId(NEXT_TESTIDS.canonChapterPreview);
		expect(
			screen.getByText("合并会删除下一章并把它的内容并入当前章，且不可撤销。"),
		).toBeTruthy();
		expect(
			screen.getByText("拆分会生成「（续）」章，且不可撤销。"),
		).toBeTruthy();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.canonChapterMergeBtn));
		await waitFor(() => {
			expect(mergeSpy).toHaveBeenCalledWith("book-1", "ch-2");
			expect(
				screen.getByTestId("canon-chapters-list").textContent,
			).not.toContain("钟楼密信");
		});

		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.canonChapterSplitIndexInput),
			{
				target: { value: "1" },
			},
		);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.canonChapterSplitBtn));
		await waitFor(() => {
			expect(splitSpy).toHaveBeenCalledWith("book-1", "ch-2", 1);
			expect(screen.getByTestId("canon-chapters-list").textContent).toContain(
				"旧账入港（续）",
			);
		});

		fireEvent.click(await screen.findByTestId("canon-chapter-item-2"));
		const draftInput = (await screen.findByTestId(
			NEXT_TESTIDS.canonChapterTitleInput,
		)) as HTMLInputElement;
		fireEvent.change(draftInput, { target: { value: "未保存草稿标题" } });
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.canonChapterSplitBtn));
		const alert = await screen.findByTestId(
			NEXT_TESTIDS.canonChapterInUseAlert,
		);
		expect(alert.textContent).toContain("旧账入港");
		expect(alert.textContent).toContain("s-bound");
		expect(screen.getByTestId(NEXT_TESTIDS.canonChapterPreview)).toBeTruthy();
		expect(draftInput.value).toBe("未保存草稿标题");
		expect(screen.getByTestId("canon-chapters-list").textContent).toContain(
			"旧账入港（续）",
		);
	});

	it("CanonCursorBar 展示原著游标、支持上下章/跳章、防剧透开关与蝴蝶效应偏离度计算", async () => {
		saveLocalCanonCursor(
			"s-cutin-2",
			{
				storyId: "s-cutin-2",
				bookId: "book-1",
				bookTitle: "雾港旧闻",
				chapterId: "ch-1",
				chapterOrdinal: 1,
				chapterTitle: "灯塔守夜",
				totalChapters: 3,
				startChapterOrdinal: 1,
				paragraphStart: 1,
				paragraphEnd: 3,
				totalParagraphs: 3,
				allowFullBookSpoilers: false,
				manualJumpCount: 0,
			},
			localStorage,
		);

		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		vi.spyOn(api, "getCanonChapter").mockImplementation(
			async (_bookId, chapterId) =>
				SAMPLE_CHAPTERS.find((c) => c.id === chapterId) ?? SAMPLE_CHAPTERS[0],
		);

		const composerStore = createComposerStore({
			initialStoryId: "s-cutin-2",
			storage: null,
		});
		const streamingStore = createStreamingStore();

		try {
			const noop = () => {};
			render(
				<ToastProvider>
					<NextPlayComposer
						storyId="s-cutin-2"
						canonEnabled
						canonInfo={null}
						composerStore={composerStore}
						streamingStore={streamingStore}
						turnMode="fast"
						isMobile={false}
						queuedMessage={null}
						onSend={noop}
						onQueue={noop}
						onCancelQueue={noop}
						onSteer={noop}
						onStop={noop}
						onPush={noop}
						onChangeMode={noop}
						onOpenWorkbench={noop}
					/>
				</ToastProvider>,
			);

			const bar = await screen.findByTestId("canon-cursor-bar");
			expect(bar).toBeTruthy();
			expect(screen.getByTestId("canon-cursor-window").textContent).toContain(
				"第 1/3 章 · 第 1–3 段",
			);
			expect(
				screen
					.getByTestId("canon-butterfly-deviation")
					.getAttribute("data-deviation"),
			).toBe("0");

			// 下一章 -> 游标前进到第 2 章，偏离度上升至 12%
			fireEvent.click(screen.getByTestId("canon-cursor-next-btn"));
			await waitFor(() => {
				expect(screen.getByTestId("canon-cursor-window").textContent).toContain(
					"第 2/3 章",
				);
			});
			expect(
				Number(
					screen
						.getByTestId("canon-butterfly-deviation")
						.getAttribute("data-deviation"),
				),
			).toBeGreaterThan(0);

			// 跳章到第 3 章，偏离度进一步提升
			fireEvent.change(screen.getByTestId("canon-cursor-jump-select"), {
				target: { value: "3" },
			});
			fireEvent.click(screen.getByTestId("canon-cursor-jump-btn"));
			await waitFor(() => {
				expect(screen.getByTestId("canon-cursor-window").textContent).toContain(
					"第 3/3 章",
				);
			});
			expect(
				Number(
					screen
						.getByTestId("canon-butterfly-deviation")
						.getAttribute("data-deviation"),
				),
			).toBeGreaterThanOrEqual(32);

			// 防剧透切换
			const spoilerBtn = screen.getByTestId("canon-anti-spoiler-toggle");
			expect(spoilerBtn.getAttribute("aria-pressed")).toBe("true");
			fireEvent.click(spoilerBtn);
			expect(spoilerBtn.getAttribute("aria-pressed")).toBe("false");
			expect(spoilerBtn.textContent).toBe("防剧透：关闭");
		} finally {
			composerStore.dispose();
			streamingStore.dispose();
		}
	});

	it("CanonCursorBar 绑定服务端原著时调用 startCanonFromHere 与 updateStoryCanonSettings", async () => {
		const serverDirectionCanon: CanonDirectionView = {
			bookId: "book-1",
			bookTitle: "雾港旧闻",
			eventId: 101,
			eventOrdinal: 1,
			chapterOrdinal: 1,
			title: "灯塔守夜",
			summary: "夜潮初起",
			upcoming: [],
			pendingAdvance: 1,
			windowMode: "summary_voice",
			allowFullBookSpoilers: false,
		};
		const baseCursor = {
			storyId: "s-srv-1",
			nodeId: "n-1",
			eventId: 101,
			eventOrdinal: 1,
			chapterOrdinal: 1,
			fromHere: false,
			createdAt: "2026-01-01T00:00:00Z",
		};
		const baseBound: NonNullable<StoryCanonView["bound"]> = {
			storyId: "s-srv-1",
			bookId: "book-1",
			bookTitle: "雾港旧闻",
			startEventId: 101,
			startEventTitle: "灯塔守夜",
			startChapterOrdinal: 1,
			identityKind: "custom",
			playerEntityName: "旅人",
			playerPage: null,
			allowFullBookSpoilers: false,
			windowMode: "summary_voice",
			pendingAdvance: 1,
			createdAt: "2026-01-01T00:00:00Z",
			cursor: baseCursor,
			currentEvent: null,
			timeline: [
				{
					id: 101,
					title: "灯塔守夜",
					summary: "夜潮初起",
					eventOrdinal: 1,
					chapterOrdinal: 1,
					isTurningPoint: false,
				},
				{
					id: 102,
					title: "船长留徽",
					summary: "青铜徽记",
					eventOrdinal: 2,
					chapterOrdinal: 2,
					isTurningPoint: true,
				},
			],
		};

		vi.spyOn(api, "getCanonBook").mockResolvedValue(SAMPLE_BOOK_DETAIL);
		const getStoryCanonSpy = vi
			.spyOn(api, "getStoryCanon")
			.mockResolvedValue({ bound: baseBound });
		vi.spyOn(api, "getStoryCanonPage").mockResolvedValue({
			bound: {
				storyId: "s-srv-1",
				bookId: "book-1",
				bookTitle: "雾港旧闻",
				chapterCount: 3,
				hasText: true,
				identityKind: "custom",
				playerEntityName: "旅人",
				allowFullBookSpoilers: false,
				windowMode: "summary_voice",
				pendingAdvance: 1,
				cursor: baseBound.cursor,
				currentEventId: 101,
				events: [],
			},
		} as unknown as StoryCanonPageView);
		const jumpSpy = vi.spyOn(api, "startCanonFromHere").mockResolvedValue({
			cursor: { ...baseCursor, eventId: 102, chapterOrdinal: 2 },
			canon: {
				bound: {
					...baseBound,
					cursor: { ...baseCursor, eventId: 102, chapterOrdinal: 2 },
				},
			},
		});
		const settingsSpy = vi
			.spyOn(api, "updateStoryCanonSettings")
			.mockResolvedValue({
				bound: { ...baseBound, allowFullBookSpoilers: true },
			});

		const { CanonCursorBar } = await import(
			"../src/features/canon/CanonCursorBar"
		);
		render(
			<ToastProvider>
				<CanonCursorBar
					storyId="s-srv-1"
					headNodeId="n-1"
					canonInfo={serverDirectionCanon}
					active
				/>
			</ToastProvider>,
		);

		await waitFor(() => {
			expect(getStoryCanonSpy).toHaveBeenCalledWith("s-srv-1");
			expect(
				screen
					.getByTestId("canon-cursor-jump-select")
					.querySelectorAll("option").length,
			).toBe(3);
		});
		fireEvent.click(screen.getByTestId("canon-cursor-next-btn"));
		await waitFor(() => {
			expect(jumpSpy).toHaveBeenCalledWith("s-srv-1", {
				eventId: 102,
				nodeId: "n-1",
			});
		});

		fireEvent.click(screen.getByTestId("canon-anti-spoiler-toggle"));
		await waitFor(() => {
			expect(settingsSpy).toHaveBeenCalledWith("s-srv-1", {
				allowFullBookSpoilers: true,
			});
		});
	});

	it("D2 分层与懒加载契约：features/canon 零 shell 导入，canon.css 零硬编码色值，shell 仅 lazy 引入", () => {
		for (const rel of [
			"../src/features/canon/CanonShelfPanel.tsx",
			"../src/features/canon/CanonChapterPreview.tsx",
			"../src/features/canon/CanonCursorBar.tsx",
			"../src/features/canon/useCanonCursor.ts",
			"../src/features/canon/canon-cursor-state.ts",
		]) {
			const src = readFileSync(resolve(import.meta.dirname, rel), "utf8");
			expect(src, rel).not.toMatch(/from\s+["'][^"']*shell\//);
		}
		const shelfSrc = readFileSync(
			resolve(import.meta.dirname, "../src/shell/NextShelfView.tsx"),
			"utf8",
		);
		expect(shelfSrc).toContain("lazy(");
		expect(shelfSrc).toContain("CanonShelfPanel");
		expect(shelfSrc).not.toMatch(
			/import\s*\{[^}]*CanonShelfPanel[^}]*\}\s*from/,
		);

		const composerSrc = readFileSync(
			resolve(import.meta.dirname, "../src/shell/NextPlayComposer.tsx"),
			"utf8",
		);
		expect(composerSrc).toContain("lazy(");
		expect(composerSrc).toContain("CanonCursorBar");
		expect(composerSrc).not.toMatch(
			/import\s*\{[^}]*CanonCursorBar[^}]*\}\s*from/,
		);

		const css = readFileSync(
			resolve(import.meta.dirname, "../src/features/canon/canon.css"),
			"utf8",
		);
		expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
		expect(css).not.toMatch(/backdrop-filter/);
	});
});
