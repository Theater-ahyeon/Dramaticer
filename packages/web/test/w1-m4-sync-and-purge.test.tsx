import type {
	StoryPathNode,
	StoryView,
	SyncApplyDeltaResponse,
	SyncExportDeltaResponse,
	SyncOplogListResponse,
} from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, syncAutoApi } from "../src/api";
import { compileEntityMatcher } from "../src/lib/entity-matcher";
import * as storyExport from "../src/lib/story-export";
import { ToastProvider } from "../src/lib/toast";
import { NextFloorList } from "../src/shell/NextFloorList";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
import { NextSyncPanel } from "../src/shell/NextSyncPanel";
import { NEXT_TESTIDS } from "../src/shell/testids";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W1-M4 Web 加密同步面板、彻底删除故事与撤回尾楼 UI", () => {
	it("NextSyncPanel 支持导出加密增量包、导入合并及 409 重放冲突横幅提示", async () => {
		const oplogData: SyncOplogListResponse = {
			deviceId: "device-abcdef1234",
			latestSeq: 3,
			latestHlc: "1700000:0001:dev1",
			entries: [],
		};
		const envelope = {
			version: 1 as const,
			kdf: "scrypt" as const,
			kdfParams: { N: 16384, r: 8, p: 1, keyLen: 32 },
			cipher: "aes-256-gcm" as const,
			saltBase64: "c2FsdA==",
			ivBase64: "aXY=",
			authTagBase64: "dGFn",
			ciphertextBase64: "Y2lwaGVy",
			exportedAt: "2026-12-13T00:00:00.000Z",
			sourceDeviceId: "device-abcdef1234",
			fromSeq: 1,
			toSeq: 3,
			latestHlc: "1700000:0001:dev1",
		};
		const exportRes: SyncExportDeltaResponse = {
			envelope,
			summary: {
				sourceDeviceId: "device-abcdef1234",
				entryCount: 3,
				storyCount: 1,
				nodeCount: 2,
				playerEditCount: 0,
				assetCount: 0,
				mediaBlobCount: 0,
				fromSeq: 1,
				toSeq: 3,
			},
		};
		const applyRes: SyncApplyDeltaResponse = {
			ok: true,
			summary: {
				applied: 2,
				skipped: 1,
				rejected: 0,
				branchCount: 0,
				storiesMerged: 1,
				nodesInserted: 2,
				playerEditsInserted: 0,
				assetsMerged: 0,
				mediaBlobsMerged: 0,
				divergingStoryIds: [],
				mergedHlc: "1700001:0001:dev1",
			},
		};

		vi.spyOn(api, "getSyncOplog").mockResolvedValue(oplogData);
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
				deviceId: "device-abcdef1234",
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
		const exportSpy = vi
			.spyOn(api, "exportSyncDelta")
			.mockResolvedValue(exportRes);
		const downloadSpy = vi
			.spyOn(storyExport, "downloadTextFile")
			.mockImplementation(() => {});
		const applySpy = vi
			.spyOn(api, "applySyncDelta")
			.mockResolvedValue(applyRes);

		render(
			<ToastProvider>
				<NextSyncPanel />
			</ToastProvider>,
		);

		await waitFor(() => {
			expect(screen.getByTestId(NEXT_TESTIDS.syncStatus).textContent).toContain(
				"最新序号 3",
			);
			expect(
				(screen.getByTestId(NEXT_TESTIDS.syncExportBtn) as HTMLButtonElement)
					.disabled,
			).toBe(false);
		});

		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.syncPassphraseInput), {
			target: { value: "my-sync-pass" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.syncExportBtn));
		await waitFor(() => {
			expect(exportSpy).toHaveBeenCalledWith({ passphrase: "my-sync-pass" });
			expect(
				screen.getByTestId(NEXT_TESTIDS.syncSummaryBanner).textContent,
			).toContain("已导出加密增量包");
			expect(
				(screen.getByTestId(NEXT_TESTIDS.syncExportBtn) as HTMLButtonElement)
					.disabled,
			).toBe(false);
		});
		expect(downloadSpy).toHaveBeenCalledWith(
			"dramaticer-sync-delta-1-3.json",
			JSON.stringify(envelope, null, 2),
			"application/json;charset=utf-8",
		);

		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.syncApplyJsonInput), {
			target: { value: JSON.stringify(envelope) },
		});
		const applyBtn = screen.getByTestId(
			NEXT_TESTIDS.syncApplyBtn,
		) as HTMLButtonElement;
		await waitFor(() => {
			expect(applyBtn.disabled).toBe(false);
		});
		fireEvent.click(applyBtn);
		await waitFor(() => {
			expect(applySpy).toHaveBeenCalledWith({
				passphrase: "my-sync-pass",
				envelope,
			});
			expect(
				screen.getByTestId(NEXT_TESTIDS.syncSummaryBanner).textContent,
			).toContain("新增楼层 2 条");
			expect(applyBtn.disabled).toBe(false);
		});

		// 模拟 409 重放冲突错误并验证显式冲突横幅
		applySpy.mockRejectedValueOnce(
			new ApiError(409, {
				code: "conflict",
				message: "检测到正在进行的重放会话",
			}),
		);
		fireEvent.click(applyBtn);
		await waitFor(() => {
			expect(
				screen.getByTestId(NEXT_TESTIDS.syncConflictBanner).textContent,
			).toContain("同步冲突（409）");
		});
	});

	it("NextShelfStoryCard 归档卡片支持打开彻底删除确认弹窗并调用 deleteStoryPermanently", async () => {
		const story: StoryView = {
			id: "story-archived-1",
			title: "雾港旧档",
			createdAt: "2026-12-13T00:00:00.000Z",
			headNodeId: "n1",
			archivedAt: "2026-12-13T01:00:00.000Z",
		};
		const purgeSpy = vi.spyOn(api, "deleteStoryPermanently").mockResolvedValue({
			storyId: story.id,
			purged: true,
			purgedNodes: 3,
			removedMediaFiles: 0,
			garbageCollectedBlobs: 0,
		});
		const onPurged = vi.fn();

		render(
			<ToastProvider>
				<NextShelfStoryCard
					story={story}
					isArchived={true}
					onOpen={vi.fn()}
					onRenamed={vi.fn()}
					onMetaUpdated={vi.fn()}
					onArchived={vi.fn()}
					onRestored={vi.fn()}
					onPurged={onPurged}
					onError={vi.fn()}
				/>
			</ToastProvider>,
		);

		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}${story.id}`),
		);
		expect(screen.queryByTestId(NEXT_TESTIDS.shelfPurgeModal)).not.toBeNull();
		expect(
			screen.getByTestId(NEXT_TESTIDS.shelfPurgeModal).textContent,
		).toContain("彻底删除故事");

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfPurgeConfirmBtn));
		await waitFor(() => {
			expect(purgeSpy).toHaveBeenCalledWith(story.id);
			expect(onPurged).toHaveBeenCalledWith(story.id);
		});
	});

	it("NextFloorList 末楼显示「撤回本楼」按钮并触发 onRetractLast", () => {
		const nodes: StoryPathNode[] = [
			{
				id: "n-root",
				storyId: "s1",
				parentId: null,
				role: "assistant",
				raw: "开场白",
				createdAt: "2026-12-13T00:00:00.000Z",
				images: [],
			},
			{
				id: "n-tail",
				storyId: "s1",
				parentId: "n-root",
				role: "assistant",
				raw: "尾楼正文",
				createdAt: "2026-12-13T00:01:00.000Z",
				images: [],
			},
		];
		const onRetractLast = vi.fn();
		const onRerollLast = vi.fn();

		render(
			<NextFloorList
				nodes={nodes}
				floorMetaById={new Map()}
				entityMatcher={compileEntityMatcher([])}
				entityUnderlines={false}
				stageMode="book"
				userAvatarUrl={null}
				isMobile={false}
				focusedNodeId={null}
				inlineEditNodeId={null}
				replaceSession={null}
				onFocusNode={vi.fn()}
				onEntityClick={vi.fn()}
				onOpenVersions={vi.fn()}
				onRerollLast={onRerollLast}
				onAddCandidate={vi.fn()}
				onRetractLast={onRetractLast}
				onStartInlineEdit={vi.fn()}
				onSaveInlineEdit={vi.fn()}
				onCancelInlineEdit={vi.fn()}
				onStartReplace={vi.fn()}
				onUpdateReplaceInstruction={vi.fn()}
				onRunReplacePreview={vi.fn()}
				onAdoptReplace={vi.fn()}
				onCancelReplace={vi.fn()}
				onLongPressAction={vi.fn()}
			/>,
		);

		expect(
			screen.getByTestId(NEXT_TESTIDS.floorRerollBtn).closest("details"),
		).toBeNull();
		expect(
			screen.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn).closest("details"),
		).toBeNull();
		const moreSummary = screen.getByText("更多操作", { exact: true });
		expect(moreSummary.tagName).toBe("SUMMARY");
		const moreDetails = moreSummary.closest("details");
		expect(moreDetails?.hasAttribute("open")).toBe(false);
		fireEvent.click(moreSummary);
		expect(moreDetails?.hasAttribute("open")).toBe(true);

		const btn = screen.getByTestId(NEXT_TESTIDS.floorRetractBtn);
		expect(btn.closest("details")).toBe(moreDetails);
		expect(btn.textContent).toContain("撤回本楼");
		fireEvent.click(btn);
		expect(onRetractLast).toHaveBeenCalledWith(nodes[1]);
	});
});
