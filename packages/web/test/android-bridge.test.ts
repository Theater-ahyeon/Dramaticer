import type {
	ImportAuditWarning,
	ImportChatResult,
	ImportStoryResult,
	StArchiveImportResponse,
} from "@dramaticer/protocol";
import { act, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import {
	type AndroidShareImportResult,
	processAndroidSharedImport,
	useAndroidShareBridge,
} from "../src/shell/android-bridge";
import { processDesktopDroppedFile } from "../src/shell/desktop-bridge";

type ShareWindow = Window & {
	DramaticerShare?: { consumePendingImport?: () => string | null };
};

function BridgeHarness({
	active,
	onImported,
}: {
	readonly active: boolean;
	readonly onImported: (result: AndroidShareImportResult) => void;
}) {
	useAndroidShareBridge(active, onImported);
	return null;
}

afterEach(() => {
	(window as ShareWindow).DramaticerShare = undefined;
	vi.restoreAllMocks();
});

describe("W0-M3 Android Share Bridge", () => {
	it("active=false 时不注册全局监听也不消费 pendingImport；active=true 时消费并导入卡片与归档", async () => {
		const activeListeners = new Set<EventListenerOrEventListenerObject>();
		const origAdd = window.addEventListener.bind(window);
		const origRemove = window.removeEventListener.bind(window);
		vi.spyOn(window, "addEventListener").mockImplementation(
			(type, listener, options) => {
				if (type === "dramaticer:shared-import" && listener) {
					activeListeners.add(listener);
				}
				return origAdd(type, listener, options);
			},
		);
		vi.spyOn(window, "removeEventListener").mockImplementation(
			(type, listener, options) => {
				if (type === "dramaticer:shared-import" && listener) {
					activeListeners.delete(listener);
				}
				return origRemove(type, listener, options);
			},
		);

		const consumeSpy = vi.fn<() => string | null>(() => null);
		(window as ShareWindow).DramaticerShare = {
			consumePendingImport: consumeSpy,
		};

		const cardSpy = vi.spyOn(api, "createStoryFromCard").mockResolvedValue({
			story: {
				id: "story-imported-1",
				title: "雾港夜话",
				createdAt: "2026-12-13T00:00:00Z",
				headNodeId: null,
			},
			cardName: "雾港夜话",
		} as unknown as ImportStoryResult);
		const archiveSpy = vi.spyOn(api, "importStArchive").mockResolvedValue({
			dryRun: false,
			importBatchId: "b1",
			manifest: {} as StArchiveImportResponse["manifest"],
			imported: {
				storyIds: ["story-archive-1"],
				characterProfileIds: [],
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
		});

		const onImported = vi.fn();

		// 1. active=false 不注册 window.addEventListener 且不消费 pendingImport
		const view = render(
			createElement(
				ToastProvider,
				null,
				createElement(BridgeHarness, { active: false, onImported }),
			),
		);
		expect(activeListeners.size).toBe(0);
		expect(consumeSpy).not.toHaveBeenCalled();

		// 2. active=true 挂载时立即消费挂起分享（JSON 卡）
		const cardJson = JSON.stringify({
			spec: "chara_card_v2",
			data: { name: "雾港夜话" },
		});
		consumeSpy.mockReturnValueOnce(
			JSON.stringify({
				name: "fog.json",
				mime: "application/json",
				base64: Buffer.from(cardJson, "utf8").toString("base64"),
			}),
		);
		view.rerender(
			createElement(
				ToastProvider,
				null,
				createElement(BridgeHarness, { active: true, onImported }),
			),
		);
		await waitFor(() => {
			expect(onImported).toHaveBeenCalledWith(
				expect.objectContaining({ storyId: "story-imported-1" }),
			);
		});
		expect(activeListeners.size).toBe(1);
		expect(cardSpy).toHaveBeenCalledWith({
			card: { format: "json", data: cardJson },
		});

		// 3. dramaticer:shared-import 事件触发导入 PNG 卡
		const pngB64 = Buffer.from([137, 80, 78, 71]).toString("base64");
		consumeSpy.mockReturnValueOnce(
			JSON.stringify({
				name: "hero.png",
				mime: "image/png",
				base64: pngB64,
			}),
		);
		await act(async () => {
			window.dispatchEvent(new Event("dramaticer:shared-import"));
		});
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "png", data: pngB64 },
			});
		});

		// 4. dramaticer:shared-import 事件触发导入 CharX 与 ZIP 归档
		const charxB64 = Buffer.from("PK\u0003\u0004").toString("base64");
		consumeSpy.mockReturnValueOnce(
			JSON.stringify({
				name: "card.charx",
				mime: "application/zip",
				base64: charxB64,
			}),
		);
		await act(async () => {
			window.dispatchEvent(new Event("dramaticer:shared-import"));
		});
		await waitFor(() => {
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "charx", data: charxB64 },
			});
		});

		consumeSpy.mockReturnValueOnce(
			JSON.stringify({
				name: "backup.zip",
				mime: "application/zip",
				base64: charxB64,
			}),
		);
		await act(async () => {
			window.dispatchEvent(new Event("dramaticer:shared-import"));
		});
		await waitFor(() => {
			expect(archiveSpy).toHaveBeenCalledTimes(1);
			expect(onImported).toHaveBeenLastCalledWith(
				expect.objectContaining({ storyId: "story-archive-1" }),
			);
		});

		// 5. 卸载后移除监听
		view.unmount();
		expect(activeListeners.size).toBe(0);
	});

	it("分享对话与 ZIP/TGZ 归档时摘要包含去重后的恢复标题、不泄露详情，桌面分享复用同一摘要", async () => {
		const restoredTitle = "已按正文恢复候选位置_ANDROID_TITLE";
		const otherTitle = "归档次要提示_ANDROID_TITLE";
		const detailBody = "详情正文_PRIVATE_BODY_MARK";
		const secondDetail = "第二条详情_PRIVATE_BODY2";
		const thirdDetail = "其他详情_PRIVATE_BODY3";
		const warnings: readonly ImportAuditWarning[] = [
			{
				code: "st-chat-selection-restored",
				severity: "info",
				title: restoredTitle,
				message: detailBody,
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
				id: "s-share-chat",
				title: "分享对话",
				createdAt: "2026-01-03T00:00:00Z",
				headNodeId: "n-share-chat",
			},
			mainPathNodeIds: ["n-share-chat"],
			nodeCount: 4,
			stateDiffCount: 0,
			authorNoteImported: false,
			warnings,
		} satisfies ImportChatResult);
		const jsonlContent = '{"user_name":"分享用户"}';
		const jsonlPayload = JSON.stringify({
			name: "share.jsonl",
			mime: "application/x-ndjson",
			base64: Buffer.from(jsonlContent, "utf8").toString("base64"),
		});
		const jsonlResult = await processAndroidSharedImport(jsonlPayload);
		expect(chatSpy).toHaveBeenCalledWith({ content: jsonlContent });
		const jsonlMessage = jsonlResult?.message ?? "";
		expect(jsonlMessage).toContain("已导入对话记录「分享对话」（共 4 楼）");
		expect(jsonlMessage).toContain(restoredTitle);
		expect(jsonlMessage).toContain(otherTitle);
		expect(jsonlMessage.split(restoredTitle).length - 1).toBe(1);
		expect(jsonlMessage.split(otherTitle).length - 1).toBe(1);
		expect(jsonlMessage).not.toContain(detailBody);
		expect(jsonlMessage).not.toContain(secondDetail);
		expect(jsonlMessage).not.toContain(thirdDetail);

		const manifest: StArchiveImportResponse["manifest"] = {
			format: "sillytavern-archive",
			counts: {
				characterCards: 0,
				chats: 1,
				matchedChats: 1,
				unmatchedChats: 0,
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
		const archiveResponse: StArchiveImportResponse = {
			dryRun: false,
			importBatchId: "batch-share-1",
			manifest,
			imported: {
				characterProfileIds: [],
				storyIds: ["s-share-archive"],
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
			.mockResolvedValue(archiveResponse);
		const archiveBytes = new Uint8Array([80, 75, 3, 4]);
		const archiveBase64 = Buffer.from(archiveBytes).toString("base64");
		const assertArchiveMessage = (message: string | undefined) => {
			const text = message ?? "";
			expect(text).toContain("已导入备份归档（1 个故事）");
			expect(text).toContain(restoredTitle);
			expect(text).toContain(otherTitle);
			expect(text.split(restoredTitle).length - 1).toBe(1);
			expect(text.split(otherTitle).length - 1).toBe(1);
			expect(text).not.toContain(detailBody);
			expect(text).not.toContain(secondDetail);
			expect(text).not.toContain(thirdDetail);
		};

		const zipResult = await processAndroidSharedImport(
			JSON.stringify({
				name: "backup.zip",
				mime: "application/zip",
				base64: archiveBase64,
			}),
		);
		expect(archiveSpy).toHaveBeenLastCalledWith(expect.any(Uint8Array), {
			dryRun: false,
			contentType: "application/zip",
		});
		assertArchiveMessage(zipResult?.message);

		const tgzBase64 = Buffer.from(new Uint8Array([0x1f, 0x8b, 8, 0])).toString(
			"base64",
		);
		const tgzResult = await processAndroidSharedImport(
			JSON.stringify({ name: "backup.tgz", mime: "", base64: tgzBase64 }),
		);
		expect(archiveSpy).toHaveBeenLastCalledWith(expect.any(Uint8Array), {
			dryRun: false,
			contentType: "application/gzip",
		});
		assertArchiveMessage(tgzResult?.message);

		const desktopResult = await processDesktopDroppedFile({
			name: "desktop-backup.zip",
			mime: "application/zip",
			base64: archiveBase64,
		});
		expect(archiveSpy).toHaveBeenLastCalledWith(expect.any(Uint8Array), {
			dryRun: false,
			contentType: "application/zip",
		});
		assertArchiveMessage(desktopResult?.message);

		archiveSpy.mockResolvedValueOnce({
			...archiveResponse,
			manifest: { ...manifest, warnings: [] },
		});
		const cleanResult = await processAndroidSharedImport(
			JSON.stringify({
				name: "clean.zip",
				mime: "application/zip",
				base64: archiveBase64,
			}),
		);
		expect(cleanResult?.message).toBe("已导入备份归档（1 个故事）");
	});
});
