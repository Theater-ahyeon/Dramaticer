import type { StoryView } from "@dramaticer/protocol";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import { NextShelfStoryCard } from "../src/shell/NextShelfStoryCard";
import { NEXT_TESTIDS } from "../src/shell/testids";

const ARCHIVED_STORY: StoryView = {
	id: "s-archived",
	title: "封存手稿",
	createdAt: "2026-01-01T00:00:00.000Z",
	headNodeId: "n-arch",
	archivedAt: "2026-01-05T00:00:00.000Z",
	floors: 2,
};

describe("永久删除的后果说明与可逆替代操作", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("打开彻底删除弹窗先说明不可撤销后果，且不调用删除；取消与恢复都保留故事", async () => {
		const restoreStory = vi
			.spyOn(api, "restoreStory")
			.mockResolvedValue({ ...ARCHIVED_STORY, archivedAt: undefined });
		const purgeStory = vi
			.spyOn(api, "deleteStoryPermanently")
			.mockResolvedValue(undefined as never);
		const onRestored = vi.fn();
		const onPurged = vi.fn();
		render(
			<OverlayStackProvider>
				<ToastProvider>
					<NextShelfStoryCard
						story={ARCHIVED_STORY}
						isArchived
						onOpen={() => {}}
						onRenamed={() => {}}
						onMetaUpdated={() => {}}
						onArchived={() => {}}
						onRestored={onRestored}
						onPurged={onPurged}
						onError={() => {}}
					/>
				</ToastProvider>
			</OverlayStackProvider>,
		);
		const purgeButton = screen.getByTestId(
			`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}${ARCHIVED_STORY.id}`,
		);
		fireEvent.click(purgeButton);
		const modal = await screen.findByTestId(NEXT_TESTIDS.shelfPurgeModal);
		expect(modal.textContent).toContain(
			"永久删除全部楼层原文、记忆、台账与本地插图",
		);
		expect(modal.textContent).toContain("不可撤销");
		expect(purgeStory).not.toHaveBeenCalled();

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfPurgeCancelBtn));
		await waitFor(() => {
			expect(screen.queryByTestId(NEXT_TESTIDS.shelfPurgeModal)).toBeNull();
		});
		expect(purgeStory).not.toHaveBeenCalled();

		const restoreButton = screen.getByTestId(
			`${NEXT_TESTIDS.shelfStoryRestoreBtnPrefix}${ARCHIVED_STORY.id}`,
		);
		fireEvent.click(restoreButton);
		await waitFor(() => {
			expect(restoreStory).toHaveBeenCalledWith(ARCHIVED_STORY.id);
			expect(onRestored).toHaveBeenCalledTimes(1);
		});
		expect(purgeStory).not.toHaveBeenCalled();
		expect(onPurged).not.toHaveBeenCalled();
	});

	it("只有点击确认彻底删除才调用删除接口（合成组件与拦截 API）", async () => {
		const restoreStory = vi.spyOn(api, "restoreStory");
		const purgeStory = vi
			.spyOn(api, "deleteStoryPermanently")
			.mockResolvedValue(undefined as never);
		const onPurged = vi.fn();
		render(
			<OverlayStackProvider>
				<ToastProvider>
					<NextShelfStoryCard
						story={ARCHIVED_STORY}
						isArchived
						onOpen={() => {}}
						onRenamed={() => {}}
						onMetaUpdated={() => {}}
						onArchived={() => {}}
						onRestored={() => {}}
						onPurged={onPurged}
						onError={() => {}}
					/>
				</ToastProvider>
			</OverlayStackProvider>,
		);
		fireEvent.click(
			screen.getByTestId(
				`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}${ARCHIVED_STORY.id}`,
			),
		);
		await screen.findByTestId(NEXT_TESTIDS.shelfPurgeModal);
		expect(purgeStory).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.shelfPurgeConfirmBtn));
		await waitFor(() => {
			expect(purgeStory).toHaveBeenCalledTimes(1);
		});
		expect(purgeStory).toHaveBeenCalledWith(ARCHIVED_STORY.id);
		expect(onPurged).toHaveBeenCalledWith(ARCHIVED_STORY.id);
		expect(restoreStory).not.toHaveBeenCalled();
	});
});
