import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import type { PlayTurnStreaming } from "../src/lib/streaming-store";
import { usePlaySession } from "../src/shell/usePlaySession";

const onActivateStory = () => {};

function touchEvent(type: string, clientY: number): TouchEvent {
	return new TouchEvent(type, {
		bubbles: true,
		cancelable: true,
		changedTouches: [new Touch({ identifier: 1, target: window, clientY })],
	});
}

function streaming(text = "流式正文"): PlayTurnStreaming {
	return {
		mode: "fast",
		said: null,
		pushLabel: null,
		text,
		thinking: "",
		blocks: null,
		stages: [],
		checks: [],
		error: null,
		runId: "run-1",
	};
}

function installScrollMetrics() {
	let scrollY = 2_400;
	let scrollHeight = 3_000;
	vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(
		() => scrollHeight,
	);
	vi.spyOn(window, "innerHeight", "get").mockReturnValue(600);
	vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrollY);
	return {
		setScrollY(next: number) {
			scrollY = next;
		},
		setScrollHeight(next: number) {
			scrollHeight = next;
		},
	};
}

describe("移动端流式输出贴底锁", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("触屏上滑解除贴底锁，后续滚动与流式增高保持解锁", async () => {
		vi.spyOn(api, "getStoryBootstrap").mockRejectedValue(new Error("测试故事"));
		const metrics = installScrollMetrics();
		const { result } = renderHook(() =>
			usePlaySession({
				storyId: "s-touch",
				active: true,
				onActivateStory,
			}),
		);
		await waitFor(() => expect(result.current.loadError).not.toBeNull());

		act(() => {
			result.current.streamingStore.set(streaming());
			fireEvent.scroll(window);
		});
		expect(result.current.isStreaming).toBe(true);
		expect(result.current.showScrollPill).toBe(false);

		act(() => {
			window.dispatchEvent(touchEvent("touchstart", 500));
			window.dispatchEvent(touchEvent("touchmove", 540));
			fireEvent.scroll(window);
			metrics.setScrollHeight(3_400);
			fireEvent.scroll(window);
			result.current.streamingStore.set(streaming("流式正文继续"));
		});
		expect(result.current.showScrollPill).toBe(true);
	});

	it.each(["touchend", "touchcancel"])(
		"%s 结束当前手势，后续 touchmove 不会误解锁",
		async (endEvent) => {
			vi.spyOn(api, "getStoryBootstrap").mockRejectedValue(
				new Error("测试故事"),
			);
			const metrics = installScrollMetrics();
			const { result } = renderHook(() =>
				usePlaySession({
					storyId: "s-touch-end",
					active: true,
					onActivateStory,
				}),
			);
			await waitFor(() => expect(result.current.loadError).not.toBeNull());

			act(() => {
				result.current.streamingStore.set(streaming());
				fireEvent.scroll(window);
			});
			act(() => {
				window.dispatchEvent(touchEvent("touchstart", 500));
				window.dispatchEvent(touchEvent("touchmove", 540));
				metrics.setScrollHeight(3_400);
				fireEvent.scroll(window);
			});
			expect(result.current.showScrollPill).toBe(true);

			act(() => {
				result.current.handleJumpBottom();
				window.dispatchEvent(touchEvent("touchstart", 500));
				window.dispatchEvent(touchEvent(endEvent, 500));
				window.dispatchEvent(touchEvent("touchmove", 540));
				fireEvent.scroll(window);
			});
			expect(result.current.showScrollPill).toBe(false);
		},
	);

	it("桌面滚轮继续使用原有解除贴底锁行为", async () => {
		vi.spyOn(api, "getStoryBootstrap").mockRejectedValue(new Error("测试故事"));
		const metrics = installScrollMetrics();
		const { result } = renderHook(() =>
			usePlaySession({
				storyId: "s-desktop",
				active: true,
				onActivateStory,
			}),
		);
		await waitFor(() => expect(result.current.loadError).not.toBeNull());

		act(() => {
			result.current.streamingStore.set(streaming());
			fireEvent.scroll(window);
		});
		act(() => {
			fireEvent.wheel(window, { deltaY: -120 });
			metrics.setScrollY(2_100);
			fireEvent.scroll(window);
		});
		expect(result.current.showScrollPill).toBe(true);
	});
});
