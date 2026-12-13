import type {
	ImportStoryResult,
	StArchiveImportResponse,
} from "@dramaticer/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { ToastProvider } from "../src/lib/toast";
import {
	type AndroidShareImportResult,
	useAndroidShareBridge,
} from "../src/shell/android-bridge";
import { installMiniDom } from "./helpers/mini-dom";

function installMiniWindow() {
	const dom = installMiniDom();
	const win = dom.win as Record<string, unknown> & {
		DramaticerShare?: { consumePendingImport?: () => string | null };
		dispatchEvent: (event: { type: string }) => boolean;
	};
	return {
		doc: dom.doc,
		win,
		listeners: dom.winListeners,
		restore: dom.restore,
	};
}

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
	vi.restoreAllMocks();
});

describe("W0-M3 Android Share Bridge", () => {
	it("active=false 时不注册全局监听也不消费 pendingImport；active=true 时消费并导入卡片与归档", async () => {
		const env = installMiniWindow();
		const container = env.doc.createElement("div");
		env.doc.body.appendChild(container);
		const root = createRoot(container as unknown as Element);

		const consumeSpy = vi.fn<() => string | null>(() => null);
		env.win.DramaticerShare = { consumePendingImport: consumeSpy };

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

		try {
			// 1. active=false 不注册 window.addEventListener 且不消费 pendingImport
			await act(async () => {
				root.render(
					createElement(
						ToastProvider,
						null,
						createElement(BridgeHarness, { active: false, onImported }),
					),
				);
			});
			expect(env.listeners.get("dramaticer:shared-import")?.size ?? 0).toBe(0);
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
			await act(async () => {
				root.render(
					createElement(
						ToastProvider,
						null,
						createElement(BridgeHarness, { active: true, onImported }),
					),
				);
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(env.listeners.get("dramaticer:shared-import")?.size).toBe(1);
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "json", data: cardJson },
			});
			expect(onImported).toHaveBeenCalledWith(
				expect.objectContaining({ storyId: "story-imported-1" }),
			);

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
				env.win.dispatchEvent({ type: "dramaticer:shared-import" });
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "png", data: pngB64 },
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
				env.win.dispatchEvent({ type: "dramaticer:shared-import" });
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(cardSpy).toHaveBeenCalledWith({
				card: { format: "charx", data: charxB64 },
			});

			consumeSpy.mockReturnValueOnce(
				JSON.stringify({
					name: "backup.zip",
					mime: "application/zip",
					base64: charxB64,
				}),
			);
			await act(async () => {
				env.win.dispatchEvent({ type: "dramaticer:shared-import" });
				await new Promise((r) => setTimeout(r, 10));
			});
			expect(archiveSpy).toHaveBeenCalledTimes(1);
			expect(onImported).toHaveBeenLastCalledWith(
				expect.objectContaining({ storyId: "story-archive-1" }),
			);

			// 5. 卸载后移除监听
			await act(async () => {
				root.unmount();
			});
			expect(env.listeners.get("dramaticer:shared-import")?.size ?? 0).toBe(0);
		} finally {
			env.restore();
		}
	});
});
