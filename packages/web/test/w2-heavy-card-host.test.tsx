import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const portalCalls: { node: ReactNode; target: unknown }[] = [];

vi.mock("react-dom", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react-dom")>();
	return {
		...actual,
		createPortal: (node: ReactNode, target: Element) => {
			portalCalls.push({ node, target });
			return node as unknown as ReturnType<typeof actual.createPortal>;
		},
	};
});

import {
	HEAVY_CARD_SANDBOX_ATTR,
	HeavyCardCircuitBreaker,
	HeavyCardPoolManager,
	HeavyCardStageHost,
	MvuAtomicStatusBarGate,
	clampHeavyCardPoolCapacity,
	evaluateJitCapabilityRequest,
	resolveCardImportAuthTier,
} from "../src/features/heavy-card";

const FORBIDDEN_SANDBOX_TOKEN = ["allow", "same", "origin"].join("-");

describe("D14 楼层级重卡 LRU 视口池（K=4–6）", () => {
	it("容量钳制在 4..6，优先驱逐离屏 LRU 项，重入时恢复 sandbox_storage 快照并保留防 CLS 高度", () => {
		expect(clampHeavyCardPoolCapacity(2)).toBe(4);
		expect(clampHeavyCardPoolCapacity(10)).toBe(6);

		const evictedIds: string[] = [];
		const restored: {
			floorId: string;
			snapshot: Readonly<Record<string, string>>;
		}[] = [];
		const pool = new HeavyCardPoolManager({
			capacity: 4,
			onEvict: (ev) => evictedIds.push(ev.floorId),
			onRestore: (floorId, snapshot) => restored.push({ floorId, snapshot }),
		});

		for (let i = 1; i <= 4; i += 1) {
			pool.activate(`floor-${i}`, { estimatedHeightPx: 300 + i * 20 });
			pool.saveStorageSnapshot(`floor-${i}`, { tab: `tab-${i}` });
			pool.recordMeasuredHeight(`floor-${i}`, 360 + i * 10);
		}
		// 标定 floor-2 离屏，使其在池满时先于在屏项被驱逐
		pool.setViewportVisibility("floor-2", false);

		const act5 = pool.activate("floor-5", { estimatedHeightPx: 280 });
		expect(act5.evicted.map((e) => e.floorId)).toEqual(["floor-2"]);
		expect(evictedIds).toEqual(["floor-2"]);
		expect(pool.listMountedFloorIds()).toHaveLength(4);
		expect(pool.getEntry("floor-2")?.mounted).toBe(false);
		expect(pool.getIntrinsicSizeStyle("floor-2")).toEqual({
			contentVisibility: "auto",
			containIntrinsicSize: "auto 380px",
		});

		// floor-2 再次滚入视口：自动恢复先前的 sandbox_storage 快照
		pool.setViewportVisibility("floor-1", false);
		const reEnter = pool.activate("floor-2");
		expect(reEnter.restoredFromStorage).toBe(true);
		expect(restored).toEqual([
			{ floorId: "floor-2", snapshot: { tab: "tab-2" } },
		]);
		expect(reEnter.entry.storageSnapshot).toEqual({ tab: "tab-2" });
	});
});

describe("D14 熔断器、三档导卡授权与 JIT 运行时拦截", () => {
	it("连续 3 次运行时异常触发熔断并退回纸墨；成功一次重置计数", () => {
		const cb = new HeavyCardCircuitBreaker();
		expect(
			cb.recordFault({ kind: "runtime_error", source: "card", message: "err1" })
				.state,
		).toBe("closed");
		expect(
			cb.recordFault({ kind: "runtime_error", source: "card", message: "err2" })
				.state,
		).toBe("closed");
		cb.recordSuccess();
		expect(cb.snapshot().consecutiveFaults).toBe(0);

		cb.recordFault({ kind: "runtime_error", source: "card", message: "e1" });
		cb.recordFault({ kind: "runtime_error", source: "card", message: "e2" });
		const tripped = cb.recordFault({
			kind: "runtime_error",
			source: "card",
			message: "e3",
		});
		expect(tripped.state).toBe("tripped");
		expect(tripped.fallbackMode).toBe("paper-and-ink");
		expect(tripped.trippedReason).toContain("连续发生 3 次异常");
	});

	it("单次 I17 超时或越权（parent.document / xiaobaix-tasks）立即熔断", () => {
		const cb1 = new HeavyCardCircuitBreaker();
		expect(
			cb1.recordFault({
				kind: "i17_timeout",
				source: "ejs",
				message: "hook > 2000ms",
			}).state,
		).toBe("tripped");

		const cb2 = new HeavyCardCircuitBreaker();
		const res = evaluateJitCapabilityRequest({
			id: "req-xb",
			capability: "backgroundGenerate",
			method: "xiaobaix-tasks:registerTask",
			detail: "每 100ms 触发",
			grantedCapabilities: new Set(),
			circuitBreaker: cb2,
		});
		expect(res.allowed).toBe(false);
		if (!res.allowed) expect(res.intercept.forbidden).toBe(true);
		expect(cb2.snapshot().state).toBe("tripped");
	});

	it("三档导卡授权：纯静态卡 L1 零弹窗；高风险脚本卡默认安全模式先玩", () => {
		expect(
			resolveCardImportAuthTier({
				hasEmbeddedScripts: false,
				hasEjsTemplates: false,
				externalDomains: [],
				hasXiaobaixTasks: false,
				requestedCapabilities: [],
			}),
		).toMatchObject({
			tier: "L1_ZERO_POPUP",
			requiresPopupOnImport: false,
			initialMode: "sandbox",
		});

		expect(
			resolveCardImportAuthTier({
				hasEmbeddedScripts: true,
				hasEjsTemplates: false,
				externalDomains: ["cdn.example.org"],
				hasXiaobaixTasks: true,
				requestedCapabilities: ["writeState"],
			}),
		).toMatchObject({
			tier: "HIGH_RISK_SAFE_MODE_FIRST",
			requiresPopupOnImport: false,
			initialMode: "safe-paper-and-ink",
		});
	});
});

describe("U13 MVU 状态栏原子刷新门", () => {
	it("未闭合 </UpdateVariable> 前不刷出半成品状态；闭合且结算确认后原子刷新并上报被拒写入", () => {
		const gate = new MvuAtomicStatusBarGate({ hp: 100, mood: "平静" });

		// 流式未闭合
		gate.ingestStreamText(
			'正文开始<UpdateVariable><JSONPatch>[{"op":"replace","path":"/hp","value":50}]',
		);
		const blocked = gate.confirmSettlerResult({
			nextState: { hp: 50, mood: "受伤" },
		});
		expect(blocked.flushed).toBe(false);
		expect(blocked.snapshot.committedState).toEqual({ hp: 100, mood: "平静" });

		// 闭合 </UpdateVariable> 后经结算器与玩家锁确认
		gate.ingestStreamText(
			'正文开始<UpdateVariable><JSONPatch>[{"op":"replace","path":"/hp","value":50}]</UpdateVariable>',
		);
		const committed = gate.confirmSettlerResult({
			nextState: { hp: 100, mood: "警觉" },
			rejections: [{ path: "mvu.hp", reason: "该路径已被玩家锁定" }],
		});
		expect(committed.flushed).toBe(true);
		expect(committed.snapshot.committedState).toEqual({
			hp: 100,
			mood: "警觉",
		});
		expect(committed.snapshot.alerts[0]).toContain("mvu.hp");
		expect(committed.snapshot.diagnostics[0]).toMatchObject({
			section: "sandbox_rejections",
			path: "mvu.hp",
		});
	});
});

describe("HeavyCardStageHost 单 Portal、响应式断点（R2/D6/D14）与 D2 边界", () => {
	it("桌面故事舞台走 [stage 1fr][prose 64ch]，手机 <720px 强制 65dvh 底屉且零 inline-slot 追踪", () => {
		const fakeBody = { nodeName: "BODY" } as unknown as HTMLElement;
		vi.stubGlobal("document", { body: fakeBody });
		try {
			portalCalls.length = 0;
			const desktopHtml = renderToStaticMarkup(
				<HeavyCardStageHost
					storyId="s-1"
					title="原卡舞台 · Lyra"
					active={true}
					mode="story-stage"
					srcDoc="<p>stage</p>"
					proseNode={<article>正文 64ch</article>}
					rawProseText="不可变原文"
					viewportWidthOverride={1280}
				/>,
			);
			expect(portalCalls.at(-1)?.target).toBe(fakeBody);
			expect(desktopHtml).toContain('data-layout="desktop-split-stage"');
			expect(desktopHtml).toContain("1fr minmax(0, 64ch)");
			expect(desktopHtml).toContain(`sandbox="${HEAVY_CARD_SANDBOX_ATTR}"`);
			expect(desktopHtml).not.toContain(FORBIDDEN_SANDBOX_TOKEN);
			expect(desktopHtml).toContain("查看原文");
			expect(desktopHtml).toContain("回退纸墨");

			const mobileHtml = renderToStaticMarkup(
				<HeavyCardStageHost
					storyId="s-1"
					title="原卡舞台 · Lyra"
					active={true}
					mode="story-stage"
					srcDoc="<p>stage</p>"
					viewportWidthOverride={390}
				/>,
			);
			expect(mobileHtml).toContain('data-layout="mobile-bottom-drawer"');
			expect(mobileHtml).toContain('role="dialog"');
			expect(mobileHtml).toContain("height:65dvh");
			expect(mobileHtml).toContain('data-inline-geometry-tracking="none"');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("熔断状态自动切入纸墨模式，展示 role=alert、服务端 mvu.* 状态与沙箱拒绝诊断", () => {
		const fakeBody = { nodeName: "BODY" } as unknown as HTMLElement;
		vi.stubGlobal("document", { body: fakeBody });
		try {
			const cb = new HeavyCardCircuitBreaker();
			cb.recordFault({
				kind: "privilege_violation",
				source: "parent.document",
				message: "企图读取宿主文档",
			});
			const gate = new MvuAtomicStatusBarGate({ hp: 100 });
			gate.ingestStreamText("<UpdateVariable></UpdateVariable>");
			gate.confirmSettlerResult({
				nextState: { hp: 100, mood: "冷静" },
				rejections: [{ path: "mvu.hp", reason: "玩家已锁定" }],
			});

			const html = renderToStaticMarkup(
				<HeavyCardStageHost
					storyId="s-2"
					title="原卡舞台"
					active={true}
					mode="story-stage"
					srcDoc="<p>blocked</p>"
					circuitSnapshot={cb.snapshot()}
					mvuGateSnapshot={gate.snapshot()}
					viewportWidthOverride={1280}
				/>,
			);
			expect(html).toContain('data-fallback="paper-and-ink"');
			expect(html).toContain('role="alert"');
			expect(html).toContain("企图读取宿主文档");
			expect(html).toContain('data-testid="heavy-card-paper-fallback"');
			expect(html).toContain('data-testid="heavy-card-sandbox-rejections"');
			expect(html).not.toContain('data-testid="heavy-card-iframe"');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("features/heavy-card/** 严守 D2（零导入 v4/ 或 shell/）且全目录零违禁同源标记", () => {
		const dir = join(import.meta.dirname, "../src/features/heavy-card");
		const files = readdirSync(dir).filter((f) => /\.[cm]?[jt]sx?$/.test(f));
		expect(files.length).toBeGreaterThanOrEqual(3);
		for (const file of files) {
			const text = readFileSync(join(dir, file), "utf8");
			expect(text).not.toMatch(/from\s+["'][^"']*\/(?:v4|shell)(?:\/|["'])/);
			expect(text).not.toContain(FORBIDDEN_SANDBOX_TOKEN);
		}
	});
});
