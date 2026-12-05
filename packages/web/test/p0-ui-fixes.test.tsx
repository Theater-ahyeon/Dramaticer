import type { DirectionWantItem } from "@dramaticer/core";
import type { WritingMode } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WantRow, wantActionKind } from "../src/v4/Direction";
import {
	PLAY_TURN_MODE_SCOPE_HINT,
	getPlayTurnModeOptions,
	switchStoryTurnMode,
} from "../src/v4/turn-mode";
import {
	Seg,
	TOAST_DEFAULT_MS,
	TOAST_UNDO_MS,
	ToastCountdown,
	toastDurationMs,
} from "../src/v4/ui";

afterEach(() => {
	vi.useRealTimers();
});

function wantItemFixture(
	overrides: Partial<DirectionWantItem> = {},
): DirectionWantItem {
	return {
		id: "milestone:m-1",
		kind: "milestone",
		label: "关键事件",
		text: "灯塔再次亮起",
		detail: null,
		source: "player",
		locked: false,
		done: false,
		volumeId: null,
		deletable: true,
		...overrides,
	};
}

describe("P0-1：故事页写法可达、故事作用域提示与失败回滚", () => {
	it("默认 fast 且未启用 native.plan-mode 时仅渲染快速与深度（实验），手动启用后露出规划（实验）", () => {
		const defaultHtml = renderToStaticMarkup(
			<Seg<WritingMode>
				small
				label="写法"
				value="fast"
				onChange={() => {}}
				options={getPlayTurnModeOptions(false)}
			/>,
		);
		expect(defaultHtml).toContain(">快速<");
		expect(defaultHtml).not.toContain(">规划（实验）<");
		expect(defaultHtml).toContain(">深度（实验）<");
		expect(defaultHtml).toContain('aria-pressed="true"');

		const planHtml = renderToStaticMarkup(
			<Seg<WritingMode>
				small
				label="写法"
				value="fast"
				onChange={() => {}}
				options={getPlayTurnModeOptions(true)}
			/>,
		);
		expect(planHtml).toContain(">快速<");
		expect(planHtml).toContain(">规划（实验）<");
		expect(planHtml).toContain(">深度（实验）<");
		expect(PLAY_TURN_MODE_SCOPE_HINT).toContain("本故事");
		expect(PLAY_TURN_MODE_SCOPE_HINT).toContain("手动切换");
		expect(PLAY_TURN_MODE_SCOPE_HINT).not.toMatch(/token|turnMode/i);
	});

	it("手动切换写法成功时持久化新值，未变更时不重复请求", async () => {
		let current: WritingMode = "fast";
		const calls: WritingMode[] = [];
		const errors: unknown[] = [];

		const noopOk = await switchStoryTurnMode({
			storyId: "s-1",
			next: "fast",
			previous: current,
			setMode: (m) => {
				current = m;
			},
			updateSettings: async (_id, update) => {
				calls.push(update.turnMode);
			},
			onError: (err) => errors.push(err),
		});
		expect(noopOk).toBe(true);
		expect(calls).toEqual([]);

		const ok = await switchStoryTurnMode({
			storyId: "s-1",
			next: "plan",
			previous: current,
			setMode: (m) => {
				current = m;
			},
			updateSettings: async (_id, update) => {
				calls.push(update.turnMode);
			},
			onError: (err) => errors.push(err),
		});
		expect(ok).toBe(true);
		expect(current).toBe("plan");
		expect(calls).toEqual(["plan"]);
		expect(errors).toEqual([]);
	});

	it("updateSettings 失败时回滚本地 mode 并通过 onError 暴露错误", async () => {
		let current: WritingMode = "fast";
		const history: WritingMode[] = [];
		const errors: unknown[] = [];

		const ok = await switchStoryTurnMode({
			storyId: "s-1",
			next: "deep",
			previous: current,
			setMode: (m) => {
				current = m;
				history.push(m);
			},
			updateSettings: async () => {
				throw new Error("保存失败：网络断开");
			},
			onError: (err) => errors.push(err),
		});

		expect(ok).toBe(false);
		expect(history).toEqual(["deep", "fast"]);
		expect(current).toBe("fast");
		expect(errors).toHaveLength(1);
		expect((errors[0] as Error).message).toBe("保存失败：网络断开");
	});

	it("并发切换时旧请求的失败不会把最新已选 mode 覆写成旧值", async () => {
		let current: WritingMode = "fast";
		let latestSeq = 1;
		const errors: unknown[] = [];

		const p1 = switchStoryTurnMode({
			storyId: "s-1",
			next: "plan",
			previous: "fast",
			setMode: (m) => {
				current = m;
			},
			updateSettings: () =>
				new Promise((_, reject) => {
					setTimeout(() => reject(new Error("旧请求超时")), 10);
				}),
			onError: (err) => errors.push(err),
			isLatest: () => latestSeq === 1,
		});

		latestSeq = 2;
		const p2 = switchStoryTurnMode({
			storyId: "s-1",
			next: "deep",
			previous: "plan",
			setMode: (m) => {
				current = m;
			},
			updateSettings: async () => {},
			onError: (err) => errors.push(err),
			isLatest: () => latestSeq === 2,
		});

		expect(await p2).toBe(true);
		expect(await p1).toBe(false);
		expect(current).toBe("deep");
		expect(errors).toHaveLength(1);
	});

	it("连续两次失败后按 confirmedModeRef 回退到服务端已确认写法，且允许切回已确认写法", async () => {
		let current: WritingMode = "fast";
		let confirmed: WritingMode = "fast";
		let reqSeq = 0;
		const errors: unknown[] = [];

		const failSwitch = (next: WritingMode) => {
			const reqId = ++reqSeq;
			return switchStoryTurnMode({
				storyId: "s-1",
				next,
				current,
				previous: confirmed,
				getRollbackMode: () => confirmed,
				onConfirmed: (mode) => {
					confirmed = mode;
				},
				setMode: (m) => {
					current = m;
				},
				updateSettings: async () => {
					throw new Error(`保存 ${next} 失败`);
				},
				onError: (err) => errors.push(err),
				isLatest: () => reqId === reqSeq,
			});
		};

		// 第一次 fast -> plan 在途时，第二次再点 deep 也失败，必须回到 confirmed ("fast") 而不是 "plan"。
		const p1 = failSwitch("plan");
		expect(current).toBe("plan");
		const p2 = failSwitch("deep");
		expect(current).toBe("deep");

		expect(await p1).toBe(false);
		expect(await p2).toBe(false);
		expect(current).toBe("fast");
		expect(confirmed).toBe("fast");
		expect(errors).toHaveLength(2);

		// 当本地还处于未确认的乐观 "plan" 时，直接点回 "fast" 也能把 UI 切回 "fast"。
		let resolveSlow!: () => void;
		const slowReqId = ++reqSeq;
		const slowPlan = switchStoryTurnMode({
			storyId: "s-1",
			next: "plan",
			current,
			previous: confirmed,
			getRollbackMode: () => confirmed,
			onConfirmed: (mode) => {
				if (slowReqId >= reqSeq) confirmed = mode;
			},
			setMode: (m) => {
				current = m;
			},
			updateSettings: () =>
				new Promise<void>((resolve) => {
					resolveSlow = resolve;
				}),
			onError: (err) => errors.push(err),
			isLatest: () => slowReqId === reqSeq,
		});
		expect(current).toBe("plan");

		const backReqId = ++reqSeq;
		const backFast = switchStoryTurnMode({
			storyId: "s-1",
			next: "fast",
			current,
			previous: confirmed,
			getRollbackMode: () => confirmed,
			onConfirmed: (mode) => {
				confirmed = mode;
			},
			setMode: (m) => {
				current = m;
			},
			updateSettings: async () => {},
			onError: (err) => errors.push(err),
			isLatest: () => backReqId === reqSeq,
		});
		expect(await backFast).toBe(true);
		resolveSlow();
		expect(await slowPlan).toBe(true);
		expect(current).toBe("fast");
		expect(confirmed).toBe("fast");
	});
});

describe("P0-2：走向删除视觉区分与 6 秒可暂停撤销轻提示", () => {
	it("WantRow 区分可逆「完成」与不可逆危险「删除」按钮样式", () => {
		const lineItem = wantItemFixture({
			id: "line:l-1",
			kind: "line",
			label: "剧情线",
		});
		const milestoneItem = wantItemFixture({
			id: "milestone:m-1",
			kind: "milestone",
			label: "关键事件",
		});
		expect(wantActionKind(lineItem)).toBe("complete");
		expect(wantActionKind(milestoneItem)).toBe("delete");

		const lineHtml = renderToStaticMarkup(
			<WantRow
				item={lineItem}
				busy={false}
				onEdit={() => {}}
				onDelete={() => {}}
			/>,
		);
		expect(lineHtml).toContain('class="btn ghost sm"');
		expect(lineHtml).toContain(">完成<");
		expect(lineHtml).not.toContain("danger");
		expect(lineHtml).not.toContain(">删除<");

		const milestoneHtml = renderToStaticMarkup(
			<WantRow
				item={milestoneItem}
				busy={false}
				onEdit={() => {}}
				onDelete={() => {}}
			/>,
		);
		expect(milestoneHtml).toContain('class="btn ghost sm danger"');
		expect(milestoneHtml).toContain(">删除<");
		expect(milestoneHtml).not.toContain(">确认删除<");
	});

	it("ToastProvider 时长：无撤销 3800 ms，带撤销延长至 6000 ms", () => {
		expect(TOAST_DEFAULT_MS).toBe(3800);
		expect(TOAST_UNDO_MS).toBe(6000);
		expect(toastDurationMs(false)).toBe(3800);
		expect(toastDurationMs(true)).toBe(6000);
	});

	it("ToastCountdown 支持 6000 ms 倒计时及悬停/聚焦暂停与恢复", () => {
		vi.useFakeTimers();
		let expired = 0;
		const countdown = new ToastCountdown(
			() => {
				expired += 1;
			},
			() => Date.now(),
		);

		// 带撤销：6000 ms 前不消失，到点消失。
		countdown.start(toastDurationMs(true));
		vi.advanceTimersByTime(5999);
		expect(expired).toBe(0);
		vi.advanceTimersByTime(1);
		expect(expired).toBe(1);

		// 悬停暂停：先走 2000 ms，悬停 10 秒也不消失，离开后再走剩余 4000 ms 才消失。
		expired = 0;
		countdown.start(toastDurationMs(true));
		vi.advanceTimersByTime(2000);
		countdown.setHovered(true);
		expect(countdown.paused).toBe(true);
		expect(countdown.remainingMs).toBe(4000);
		vi.advanceTimersByTime(10_000);
		expect(expired).toBe(0);

		// 期间又键盘聚焦撤销按钮，随后鼠标移走：聚焦仍在，继续保持暂停。
		countdown.setFocused(true);
		countdown.setHovered(false);
		expect(countdown.paused).toBe(true);
		vi.advanceTimersByTime(10_000);
		expect(expired).toBe(0);

		// 失焦后恢复剩余 4000 ms 倒计时。
		countdown.setFocused(false);
		expect(countdown.paused).toBe(false);
		vi.advanceTimersByTime(3999);
		expect(expired).toBe(0);
		vi.advanceTimersByTime(1);
		expect(expired).toBe(1);

		// clear() 彻底取消倒计时。
		expired = 0;
		countdown.start(toastDurationMs(true));
		countdown.clear();
		vi.advanceTimersByTime(10_000);
		expect(expired).toBe(0);
	});

	it("ToastCountdown 同文案重复提示时 preservePause 保留悬停与聚焦暂停态", () => {
		vi.useFakeTimers();
		let expired = 0;
		const countdown = new ToastCountdown(
			() => {
				expired += 1;
			},
			() => Date.now(),
		);

		countdown.start(toastDurationMs(true));
		countdown.setHovered(true);
		countdown.setFocused(true);
		expect(countdown.paused).toBe(true);

		// preservePause: true 时刷新时长但不清掉 hovered/focused 暂停态。
		countdown.start(toastDurationMs(true), { preservePause: true });
		expect(countdown.paused).toBe(true);
		expect(countdown.remainingMs).toBe(6000);
		vi.advanceTimersByTime(10_000);
		expect(expired).toBe(0);

		// 恢复后从新的 6000 ms 开始倒计时。
		countdown.setHovered(false);
		countdown.setFocused(false);
		expect(countdown.paused).toBe(false);
		vi.advanceTimersByTime(5999);
		expect(expired).toBe(0);
		vi.advanceTimersByTime(1);
		expect(expired).toBe(1);

		// 文案切换（preservePause: false）会重置暂停态并立即开始计时。
		expired = 0;
		countdown.start(toastDurationMs(false));
		countdown.setHovered(true);
		countdown.start(toastDurationMs(false), { preservePause: false });
		expect(countdown.paused).toBe(false);
		vi.advanceTimersByTime(3800);
		expect(expired).toBe(1);
	});
});
