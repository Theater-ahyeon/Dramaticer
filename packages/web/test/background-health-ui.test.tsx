import type { BackgroundHealthView } from "@dramaticer/protocol";
import { type ReactElement, type ReactNode, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { BackgroundNotice } from "../src/v4/BackgroundNotice";
import {
	DockHealthBar,
	DockHealthBarBody,
	resolveDockReplayTarget,
} from "../src/v4/DockHealthBar";

const FORBIDDEN_ENGLISH_KEYS = [
	"replay_generation",
	"branch_path_hash",
	"needs_replay",
	"exempt_replay",
	"staging",
	"committed",
	"failed",
	"deterministic",
	"llm",
	"token",
	"nodeId",
] as const;

function stripTags(html: string): string {
	return html.replace(/<[^>]+>/g, " ");
}

function makeHealth(
	overrides: Partial<BackgroundHealthView> = {},
): BackgroundHealthView {
	return {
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
		roles: ["settler"],
		...overrides,
	};
}

function assertPrimaryUiClean(html: string): void {
	const visibleText = stripTags(html);
	for (const key of FORBIDDEN_ENGLISH_KEYS) {
		expect(visibleText).not.toContain(key);
	}
	for (const attrMatch of html.matchAll(/\b(?:title|aria-label)="([^"]*)"/g)) {
		const attrValue = attrMatch[1] ?? "";
		for (const key of FORBIDDEN_ENGLISH_KEYS) {
			expect(attrValue).not.toContain(key);
		}
	}
}

describe("DockHealthBar 与 BackgroundNotice（G7 纯中文健康灯与定位）", () => {
	it("绿灯状态下默认静默隐身（零常驻噪声），展开体仍保持纯中文无英文内部键名", () => {
		const silentHtml = renderToStaticMarkup(
			<DockHealthBar
				health={makeHealth({ light: "green" })}
				replayBusy={false}
				fallbackStartNodeId="n1"
				onJumpToNode={vi.fn()}
				onReplay={vi.fn()}
			/>,
		);
		expect(silentHtml).toBe("");

		const expandedHtml = renderToStaticMarkup(
			<DockHealthBarBody
				health={makeHealth({ light: "green" })}
				replayBusy={false}
				fallbackStartNodeId="n1"
				onJumpToNode={vi.fn()}
				onReplay={vi.fn()}
				expanded={false}
				showDetails={false}
				onToggleExpanded={vi.fn()}
			/>,
		);
		expect(expandedHtml).toContain("is-green");
		expect(expandedHtml).toContain("后台正常");
		expect(expandedHtml).toContain("状态维护");
		assertPrimaryUiClean(expandedHtml);
	});

	it("黄灯状态下展示待重放分支数、切换查看与两个重放按钮，且无英文内部键名", () => {
		const html = renderToStaticMarkup(
			<DockHealthBar
				health={makeHealth({
					light: "yellow",
					pendingCount: 1,
					staleBranches: [
						{
							storyId: "s1",
							branchHeadId: "leaf-b",
							startNodeId: "n1",
							startFloorNo: 2,
							replayRunId: "run-1",
							reason: "共享祖先楼层已重放",
							markedAt: "2026-12-04T00:00:00.000Z",
						},
					],
					activeReplay: {
						id: "run-1",
						storyId: "s1",
						mode: "llm",
						status: "staging",
						branchPathHash: "hash-abc",
						startNodeId: "n1",
						endNodeId: "n2",
						replayGeneration: 2,
						failedNodeId: null,
						error: null,
						createdAt: "2026-12-04T00:00:00.000Z",
						committedAt: null,
					},
				})}
				replayBusy={false}
				fallbackStartNodeId="n2"
				onJumpToNode={vi.fn()}
				onReplay={vi.fn()}
				onSwitchBranch={vi.fn()}
			/>,
		);
		expect(html).toContain("is-yellow");
		expect(html).toContain("分叉自第 2 楼");
		expect(html).toContain("切换查看");
		expect(html).toContain("重新计算");
		expect(html).toContain("重新提取");
		assertPrimaryUiClean(html);
	});

	it("红灯与暂停通知展示失败楼层定位与纯中文操作按钮", () => {
		const redHealth = makeHealth({
			light: "red",
			paused: true,
			failures: 3,
			failedNodeId: "n2",
			failedFloorNo: 2,
			kind: "replay_settle",
			model: "deepseek/v4",
			channel: "bg",
			error: "渠道配额不足",
			activeReplay: {
				id: "run-2",
				storyId: "s1",
				mode: "deterministic",
				status: "failed",
				branchPathHash: "hash-xyz",
				startNodeId: "n2",
				endNodeId: "n3",
				replayGeneration: 3,
				failedNodeId: "n2",
				error: "渠道配额不足",
				createdAt: "2026-12-04T00:00:00.000Z",
				committedAt: null,
			},
		});
		const dockHtml = renderToStaticMarkup(
			<DockHealthBar
				health={redHealth}
				replayBusy={false}
				fallbackStartNodeId="n3"
				onJumpToNode={vi.fn()}
				onReplay={vi.fn()}
			/>,
		);
		expect(dockHtml).toContain("is-red");
		expect(dockHtml).toContain("后台已暂停（连续出错 3 次）");
		expect(dockHtml).toContain("第 2 楼");
		expect(dockHtml).toContain("定位失败楼层");
		assertPrimaryUiClean(dockHtml);

		const noticeHtml = renderToStaticMarkup(
			<MemoryRouter>
				<BackgroundNotice
					storyId="s1"
					tick={0}
					health={redHealth}
					onJumpToNode={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(noticeHtml).toContain("后台任务连续失败 3 次");
		expect(noticeHtml).toContain("定位失败楼层");
		expect(noticeHtml).toContain("检查渠道");
		expect(noticeHtml).toContain("关闭");
		assertPrimaryUiClean(noticeHtml);
	});

	it("旁支重放目标在当前旁支取 branchStartNodeId，在非旁支取 fallbackStartNodeId，绝不传共享祖先防止乒乓", () => {
		const findButtons = (
			node: ReactNode,
		): ReactElement<{
			readonly children?: ReactNode;
			readonly onClick?: () => void;
		}>[] => {
			if (Array.isArray(node)) return node.flatMap(findButtons);
			if (!isValidElement(node)) return [];
			const props = node.props as {
				readonly children?: ReactNode;
				readonly onClick?: () => void;
			};
			const own =
				node.type === "button" ? [node as ReactElement<typeof props>] : [];
			return [...own, ...findButtons(props.children)];
		};

		// 1. 仍在主分支（非旁支）查看待重放旁支：不得使用共享祖先 n1
		const onMainHealth = makeHealth({
			light: "yellow",
			staleBranches: [
				{
					storyId: "s1",
					branchHeadId: "b1",
					startNodeId: "n1",
					startFloorNo: 1,
					branchStartNodeId: "b1",
					onCurrentBranch: false,
					replayRunId: "run-1",
					reason: "共享祖先楼层已重放",
					markedAt: "2026-12-04T00:00:00.000Z",
				},
			],
		});
		expect(resolveDockReplayTarget(onMainHealth, "n3")).toBe("n3");

		const mainReplay = vi.fn();
		const switchBranch = vi.fn();
		const mainTree = DockHealthBarBody({
			health: onMainHealth,
			replayBusy: false,
			fallbackStartNodeId: "n3",
			onJumpToNode: vi.fn(),
			onReplay: mainReplay,
			onSwitchBranch: switchBranch,
			expanded: true,
			onToggleExpanded: vi.fn(),
		});
		const mainButtons = findButtons(mainTree);
		mainButtons
			.find((btn) => String(btn.props.children) === "切换查看")
			?.props.onClick?.();
		expect(switchBranch).toHaveBeenCalledWith("b1");
		mainButtons
			.find((btn) => String(btn.props.children) === "重新提取")
			?.props.onClick?.();
		expect(mainReplay).toHaveBeenCalledWith("llm", "n3");
		expect(mainReplay).not.toHaveBeenCalledWith("llm", "n1");

		// 2. 切到待重放旁支 b1：应从分叉后首楼 b1 重放，绝不传共享祖先 n1
		const onStaleHealth = makeHealth({
			light: "yellow",
			staleBranches: [
				{
					storyId: "s1",
					branchHeadId: "b1",
					startNodeId: "n1",
					startFloorNo: 1,
					branchStartNodeId: "b1",
					onCurrentBranch: true,
					replayRunId: "run-1",
					reason: "共享祖先楼层已重放",
					markedAt: "2026-12-04T00:00:00.000Z",
				},
			],
		});
		expect(resolveDockReplayTarget(onStaleHealth, "b1")).toBe("b1");

		const staleReplay = vi.fn();
		const staleTree = DockHealthBarBody({
			health: onStaleHealth,
			replayBusy: false,
			fallbackStartNodeId: "b2",
			onJumpToNode: vi.fn(),
			onReplay: staleReplay,
			onSwitchBranch: vi.fn(),
			expanded: true,
			onToggleExpanded: vi.fn(),
		});
		const staleButtons = findButtons(staleTree);
		staleButtons
			.find((btn) => String(btn.props.children) === "重新计算")
			?.props.onClick?.();
		staleButtons
			.find((btn) => String(btn.props.children) === "重新提取")
			?.props.onClick?.();
		expect(staleReplay).toHaveBeenNthCalledWith(1, "deterministic", "b1");
		expect(staleReplay).toHaveBeenNthCalledWith(2, "llm", "b1");
		expect(staleReplay).not.toHaveBeenCalledWith("llm", "n1");

		const staleHtml = renderToStaticMarkup(
			<DockHealthBar
				health={onStaleHealth}
				replayBusy={false}
				fallbackStartNodeId="b2"
				onJumpToNode={vi.fn()}
				onReplay={vi.fn()}
				onSwitchBranch={vi.fn()}
			/>,
		);
		expect(staleHtml).toContain("当前分支");
		expect(staleHtml).not.toContain("切换查看");
		assertPrimaryUiClean(staleHtml);
	});
});
