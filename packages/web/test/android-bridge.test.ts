import type {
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
	useAndroidShareBridge,
} from "../src/shell/android-bridge";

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
});
