import type { FloorRenderView } from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	ThinSurfaceFloor,
	ThinSurfacePoolProvider,
	useWindowedFloorRenders,
} from "../src/sandbox/ThinSurfaceHost";
import { parseFloorSandboxMessage } from "../src/sandbox/floor-sandbox";
import {
	THIN_SURFACE_LIVE_LIMIT,
	ThinSurfaceLruPool,
	selectWindowedFloorRenderIds,
} from "../src/sandbox/surface-lru-pool";
import {
	sanitizeFrozenSurfaceCss,
	sanitizeFrozenSurfaceHtml,
} from "../src/sandbox/surface-snapshot-sanitizer";

function makeFloorRender(
	nodeId: string,
	html: string,
	style = ".card { color: #333; }",
): FloorRenderView {
	return {
		nodeId,
		renderer: "st-content-regex",
		name: `卡片-${nodeId}`,
		html,
		style,
		script: null,
		permissions: ["readState"],
		failures: [],
	};
}

describe("Stage 2 · Stream B：3 活体 iframe LRU 窗口 + 零 JS 静态快照冻结与唤醒", () => {
	it("最多同时存活 3 个 iframe，严守 sandbox='allow-scripts'（零同源），历史楼冻结为零 JS 快照且点击按需唤醒", async () => {
		const pool = new ThinSurfaceLruPool({ capacity: 3 });
		const wakeEvents: { readonly floorId: string; readonly ms: number }[] = [];
		const floors = Array.from({ length: 6 }, (_, i) =>
			makeFloorRender(
				`floor-${i + 1}`,
				`<div class="status-card">第 ${i + 1} 楼状态<script>window.__evil=${i + 1}</script><img src="/assets/floor-${i + 1}.png" onerror="window.__xss=1" /></div>`,
			),
		);

		const { container } = render(
			<ThinSurfacePoolProvider pool={pool}>
				{floors.map((item) => (
					<ThinSurfaceFloor
						key={item.nodeId}
						render={item}
						onWake={(floorId, ms) => wakeEvents.push({ floorId, ms })}
					/>
				))}
			</ThinSurfacePoolProvider>,
		);

		await waitFor(() => {
			expect(pool.getStats().totalEntries).toBe(6);
		});

		// 1. 任何时刻同时挂载的活体 iframe 严格 ≤ 3（最近激活的 floor-4/5/6）
		const liveIframes = container.querySelectorAll("iframe");
		expect(liveIframes.length).toBe(THIN_SURFACE_LIVE_LIMIT);
		expect(pool.listLiveFloorIds()).toEqual(["floor-6", "floor-5", "floor-4"]);
		expect(pool.listFrozenFloorIds()).toEqual([
			"floor-3",
			"floor-2",
			"floor-1",
		]);

		// 2. 全部活体 iframe 严格保持 sandbox="allow-scripts"，绝无同源放宽（G10）
		for (const iframe of liveIframes) {
			expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
			expect(iframe.getAttribute("sandbox")?.includes("same-origin")).toBe(
				false,
			);
		}

		// 3. 历史冻结楼完全卸载 iframe，且静态快照零 <script>、零 onerror 事件处理器
		for (const frozenId of ["floor-1", "floor-2", "floor-3"]) {
			const el = screen.getByTestId(`thin-surface-floor-${frozenId}`);
			expect(el.getAttribute("data-surface-state")).toBe("frozen");
			expect(el.querySelector("iframe")).toBeNull();
			expect(el.querySelector("script")).toBeNull();
			const img = el.querySelector("img");
			expect(img?.getAttribute("onerror")).toBeNull();
			expect(el.textContent).toContain(`第 ${frozenId.split("-")[1]} 楼状态`);
		}

		// 4. 点击历史冻结楼 floor-1 的唤醒按钮 -> floor-1 即时恢复活体 iframe，最旧活体 floor-4 被驱逐冻结
		fireEvent.click(screen.getByTestId("thin-surface-wake-floor-1"));

		await waitFor(() => {
			expect(
				screen
					.getByTestId("thin-surface-floor-floor-1")
					.getAttribute("data-surface-state"),
			).toBe("live");
		});
		expect(container.querySelectorAll("iframe").length).toBe(3);
		expect(pool.listLiveFloorIds()).toEqual(["floor-1", "floor-6", "floor-5"]);
		expect(
			screen
				.getByTestId("thin-surface-floor-floor-4")
				.getAttribute("data-surface-state"),
		).toBe("frozen");
		expect(wakeEvents).toHaveLength(1);
		expect(wakeEvents[0]?.floorId).toBe("floor-1");
		expect(wakeEvents[0]?.ms).toBeGreaterThanOrEqual(0);
	});

	it("静态快照清洗器彻底剥离脚本、内联事件、嵌套 iframe 与危险 CSS，并正确解析 floor:snapshot 消息", () => {
		const dirty =
			'<section onclick="hack()">安全文本<script>alert(1)</script><iframe src="/nested-frame.html"></iframe><a href="javascript:alert(2)">链接</a></section>';
		const clean = sanitizeFrozenSurfaceHtml(dirty);
		expect(clean).toContain("安全文本");
		expect(clean).not.toMatch(/<script/i);
		expect(clean).not.toMatch(/<iframe/i);
		expect(clean).not.toMatch(/onclick/i);
		expect(clean).not.toMatch(/javascript:/i);

		const dirtyCss =
			"@import url('/ext/x.css'); .box { width: expression(alert(1)); color: red; }";
		const cleanCss = sanitizeFrozenSurfaceCss(dirtyCss);
		expect(cleanCss).toContain("color: red");
		expect(cleanCss).not.toMatch(/@import/i);
		expect(cleanCss).not.toMatch(/expression\s*\(/i);

		const parsed = parseFloorSandboxMessage({
			type: "floor:snapshot",
			html: "<div>ok</div>",
			height: 312.4,
		});
		expect(parsed).toEqual({
			kind: "snapshot",
			html: "<div>ok</div>",
			height: 313,
		});
		expect(
			parseFloorSandboxMessage({
				type: "floor:snapshot",
				html: "",
				height: 100,
			}),
		).toBeNull();
	});

	it("彻底修复长故事仅渲染前 60 楼截断：150 楼故事按尾部与可视窗口滑动全量加载", async () => {
		const allIds = Array.from({ length: 150 }, (_, i) => `floor-${i}`);

		// 1. 默认锚定尾部：首批必须优先覆盖最新楼层 floor-149（而非旧版 slice(0, 60) 截断）
		const tailBatch = selectWindowedFloorRenderIds(allIds, { batchSize: 60 });
		expect(tailBatch).toHaveLength(60);
		expect(tailBatch[0]).toBe("floor-149");
		expect(tailBatch).toContain("floor-90");
		expect(tailBatch).not.toContain("floor-0");

		// 2. 滚动到中段可视窗口 [70, 82]：优先拉取中段可视区 + overscan
		const cached = new Set(tailBatch);
		const midBatch = selectWindowedFloorRenderIds(allIds, {
			cachedIds: cached,
			visibleRange: [70, 82],
			overscan: 6,
			batchSize: 60,
		});
		expect(midBatch).toContain("floor-70");
		expect(midBatch).toContain("floor-82");
		expect(midBatch).toContain("floor-64");

		// 3. 持续多批拉取，100% 覆盖全部 150 楼且零重复
		for (const id of midBatch) cached.add(id);
		const finalBatch = selectWindowedFloorRenderIds(allIds, {
			cachedIds: cached,
			batchSize: 60,
		});
		for (const id of finalBatch) cached.add(id);
		expect(cached.size).toBe(150);

		// 4. Hook 端到端验证：渲染 120 楼故事时，首屏窗口自动包含第 120 楼（floor-119），切可视区到前段时补齐 floor-0
		const fetchBatch = vi.fn(async (_storyId: string, ids: readonly string[]) =>
			ids.map((id) => makeFloorRender(id, `<p>${id}</p>`)),
		);
		const ids120 = Array.from({ length: 120 }, (_, i) => `floor-${i}`);

		function Harness({
			visibleRange,
		}: { readonly visibleRange?: readonly [number, number] | null }) {
			const map = useWindowedFloorRenders({
				storyId: "story-long-120",
				floorIds: ids120,
				enabled: true,
				visibleRange,
				batchSize: 60,
				fetchBatch,
			});
			return (
				<div data-testid="windowed-summary">
					{`${map.size}:${map.has("floor-119")}:${map.has("floor-0")}`}
				</div>
			);
		}

		const { rerender } = render(<Harness visibleRange={null} />);
		await waitFor(() => {
			expect(screen.getByTestId("windowed-summary").textContent).toBe(
				"60:true:false",
			);
		});

		rerender(<Harness visibleRange={[0, 10]} />);
		await waitFor(() => {
			expect(screen.getByTestId("windowed-summary").textContent).toBe(
				"120:true:true",
			);
		});
		expect(fetchBatch).toHaveBeenCalledTimes(2);
	});
});
