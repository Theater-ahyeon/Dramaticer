import type { DirectorPlan } from "@dramaticer/core";
import type {
	DirectorDecisionView,
	NodeDirectorView,
} from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	addDirectorArc,
	addDirectorBeat,
	addDirectorSequence,
	countPlanBeats,
	describePrefixRebuildReason,
	describeTurnMode,
	emptyDirectorPlan,
	findDirectorBeat,
	flattenSignalRows,
	joinPlanLines,
	nextDirectorEntryId,
	removeDirectorArc,
	removeDirectorBeat,
	removeDirectorSequence,
	splitPlanLines,
	summarizeDirectorDecision,
	summarizeDirectorView,
	updateDirectorArc,
	updateDirectorBeat,
	updateDirectorSequence,
} from "../src/v4/director-view";

const CREATED_AT = "2026-11-08T10:00:00.000Z";

function planFixture(): DirectorPlan {
	return {
		arcs: [
			{
				id: "arc-1",
				title: "归乡",
				throughLine: "主角必须面对旧身份",
				difficulty: 0.6,
				redLines: ["不复活死者"],
				sequences: [
					{
						id: "sequence-1",
						title: "旧宅",
						beats: [
							{
								id: "beat-1",
								goal: "让守门人认出主角",
								entrySigns: ["门铃声停了"],
								fitPoints: ["旧钥匙", "守门人的迟疑"],
							},
						],
					},
				],
			},
		],
	};
}

function decisionFixture(
	overrides: Partial<DirectorDecisionView> = {},
): DirectorDecisionView {
	return {
		nodeId: "node-1",
		storyId: "story-1",
		directive: "让守门人先开口。",
		mechanisms: [
			{ name: "beat", triggered: true, reason: "当前拍 beat-1" },
			{ name: "clue", triggered: false, reason: "没有未兑现线索" },
		],
		signals: {
			beat: {
				beatId: "beat-1",
				arcId: "arc-1",
				sequenceId: "sequence-1",
				intensity: "natural",
				difficulty: 0.6,
				floorDepth: 3,
				usedFitPoints: ["旧钥匙"],
			},
			clue: { openClues: 2, oldestAge: 4, countTriggered: true },
		},
		createdAt: CREATED_AT,
		...overrides,
	};
}

describe("导演决策展示", () => {
	it("透明模式给出当前拍、强度、指令与信号", () => {
		const view: NodeDirectorView = {
			nodeId: "node-1",
			mode: "transparent",
			decision: decisionFixture(),
		};
		const summary = summarizeDirectorView(view, planFixture());
		expect(summary.blind).toBe(false);
		expect(summary.label).toBe("透明");
		expect(summary.decision?.directive).toBe("让守门人先开口。");
		expect(summary.decision?.intensity).toBe("natural");
		expect(summary.decision?.beat).toMatchObject({
			beatId: "beat-1",
			arcTitle: "归乡",
			sequenceTitle: "旧宅",
			goal: "让守门人认出主角",
			floorDepth: 3,
			usedFitPoints: ["旧钥匙"],
		});
		expect(summary.decision?.signalRows).toEqual(
			expect.arrayContaining([
				{ label: "beat.beatId", value: "beat-1" },
				{ label: "beat.usedFitPoints", value: "旧钥匙" },
				{ label: "clue.openClues", value: "2" },
				{ label: "clue.countTriggered", value: "是" },
			]),
		);
		expect(summary.decision?.mechanisms).toEqual([
			{ name: "beat", label: "节拍", triggered: true, reason: "当前拍 beat-1" },
			{
				name: "clue",
				label: "线索",
				triggered: false,
				reason: "没有未兑现线索",
			},
		]);
	});

	it("盲盒模式没有信号，指令由服务端隐去", () => {
		const view: NodeDirectorView = {
			nodeId: "node-1",
			mode: "blind",
			decision: decisionFixture({ directive: null, signals: undefined }),
		};
		const summary = summarizeDirectorView(view, null);
		expect(summary.blind).toBe(true);
		expect(summary.decision?.directive).toBeNull();
		expect(summary.decision?.signalRows).toEqual([]);
		expect(summary.decision?.beat).toBeNull();
		expect(summary.decision?.mechanisms).toHaveLength(2);
	});

	it("没有评估过时决策为 null", () => {
		const view: NodeDirectorView = {
			nodeId: "node-1",
			mode: "off",
			decision: null,
		};
		expect(summarizeDirectorView(view, null)).toEqual({
			mode: "off",
			label: "关闭",
			blind: false,
			decision: null,
		});
	});

	it("信号按叶子展开，空数组与嵌套对象各有说明", () => {
		expect(
			flattenSignalRows({
				openClues: 0,
				ids: [],
				nested: { triggered: false, tags: ["甲", "乙"] },
				empty: {},
			}),
		).toEqual([
			{ label: "openClues", value: "0" },
			{ label: "ids", value: "（空数组）" },
			{ label: "nested.triggered", value: "否" },
			{ label: "nested.tags", value: "甲、乙" },
			{ label: "empty", value: "（空对象）" },
		]);
	});

	it("计划里的拍按 id 查找，没有计划时为 null", () => {
		expect(findDirectorBeat(planFixture(), "beat-1")?.beat.goal).toBe(
			"让守门人认出主角",
		);
		expect(findDirectorBeat(planFixture(), "beat-404")).toBeNull();
		expect(findDirectorBeat(null, "beat-1")).toBeNull();
	});

	it("决策缺少 beat 信号时用开场的强度", () => {
		const summary = summarizeDirectorDecision(
			decisionFixture({
				signals: { opening: { intensity: "detonate", floorDepth: 1 } },
			}),
			null,
		);
		expect(summary.beat).toBeNull();
		expect(summary.intensity).toBe("detonate");
	});
});

describe("导演计划的编辑操作", () => {
	it("新增弧线、序列与拍使用递增且不重复的 id", () => {
		let plan = addDirectorArc(emptyDirectorPlan());
		plan = addDirectorSequence(plan, 0);
		plan = addDirectorBeat(plan, 0, 0);
		plan = addDirectorBeat(plan, 0, 0);
		expect(plan.arcs[0]?.id).toBe("arc-1");
		expect(plan.arcs[0]?.sequences[0]?.id).toBe("sequence-1");
		expect(plan.arcs[0]?.sequences[0]?.beats.map((beat) => beat.id)).toEqual([
			"beat-1",
			"beat-2",
		]);
		expect(countPlanBeats(plan)).toBe(2);
		expect(nextDirectorEntryId("beat", plan)).toBe("beat-3");
	});

	it("字段更新保持其它条目不变", () => {
		const original = planFixture();
		const updated = updateDirectorBeat(
			updateDirectorSequence(
				updateDirectorArc(original, 0, { title: "新标题", redLines: ["乙"] }),
				0,
				0,
				{ title: "新序列" },
			),
			0,
			0,
			0,
			{ goal: "新目标", entrySigns: ["甲"], fitPoints: ["乙", "丙"] },
		);
		expect(updated.arcs[0]?.title).toBe("新标题");
		expect(updated.arcs[0]?.redLines).toEqual(["乙"]);
		expect(updated.arcs[0]?.sequences[0]?.title).toBe("新序列");
		expect(updated.arcs[0]?.sequences[0]?.beats[0]).toEqual({
			id: "beat-1",
			goal: "新目标",
			entrySigns: ["甲"],
			fitPoints: ["乙", "丙"],
		});
		expect(original.arcs[0]?.title).toBe("归乡");
	});

	it("删除弧线、序列与拍不影响其它层级", () => {
		let plan = planFixture();
		plan = addDirectorSequence(plan, 0);
		plan = addDirectorBeat(plan, 0, 0);
		plan = removeDirectorBeat(plan, 0, 0, 1);
		expect(plan.arcs[0]?.sequences[0]?.beats).toHaveLength(1);
		plan = removeDirectorSequence(plan, 0, 1);
		expect(plan.arcs[0]?.sequences).toHaveLength(1);
		plan = removeDirectorArc(plan, 0);
		expect(plan.arcs).toHaveLength(0);
	});

	it("多行文本按行去空，空行不进入数组", () => {
		expect(splitPlanLines(" 甲 \n\n乙\r\n  ")).toEqual(["甲", "乙"]);
		expect(joinPlanLines(["甲", "乙"])).toBe("甲\n乙");
	});
});

describe("缓存重建原因与写法中文说明", () => {
	it("准确映射写法与全部前缀重建原因", () => {
		expect(describeTurnMode("fast")).toBe("快速");
		expect(describeTurnMode("plan")).toBe("规划");
		expect(describeTurnMode("deep")).toBe("深度");
		expect(describePrefixRebuildReason("initial")).toBe("首轮建立");
		expect(describePrefixRebuildReason("cold_prefix_changed")).toBe(
			"冷前缀变更",
		);
		expect(describePrefixRebuildReason("chapter_archive_roll")).toBe(
			"章摘要滚动切换",
		);
		expect(describePrefixRebuildReason("chapter_archive_changed")).toBe(
			"章摘要变更",
		);
		expect(describePrefixRebuildReason("history_evicted")).toBe("历史窗口截断");
		expect(describePrefixRebuildReason("history_mutated")).toBe("历史楼层变更");
		expect(describePrefixRebuildReason("degraded_layout")).toBe("缓存布局降级");
		expect(describePrefixRebuildReason(null)).toBe("无重建");
		expect(describePrefixRebuildReason(undefined)).toBe("无重建");
	});
});
