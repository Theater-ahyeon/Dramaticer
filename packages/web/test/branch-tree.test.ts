import type { StoryTree } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	buildBranchOptions,
	buildBranchTreeRows,
	collectSiblingIds,
} from "../src/v4/branch-tree";

function sampleTree(headNodeId: string | null): StoryTree {
	return {
		storyId: "s1",
		headNodeId,
		headRevision: 5,
		roots: ["r1"],
		nodes: [
			{
				id: "r1",
				parentId: null,
				role: "assistant",
				createdAt: "2026-01-01T00:00:00Z",
				preview: "开场白",
				childIds: ["u1"],
			},
			{
				id: "u1",
				parentId: "r1",
				role: "user",
				createdAt: "2026-01-01T00:00:01Z",
				preview: "推开门",
				childIds: ["a1", "a2"],
			},
			{
				id: "a1",
				parentId: "u1",
				role: "assistant",
				createdAt: "2026-01-01T00:00:02Z",
				preview: "分支一",
				childIds: ["u2"],
			},
			{
				id: "u2",
				parentId: "a1",
				role: "user",
				createdAt: "2026-01-01T00:00:03Z",
				preview: "继续走",
				childIds: ["a1b"],
			},
			{
				id: "a1b",
				parentId: "u2",
				role: "assistant",
				createdAt: "2026-01-01T00:00:04Z",
				preview: "分支一末端",
				childIds: [],
			},
			{
				id: "a2",
				parentId: "u1",
				role: "assistant",
				createdAt: "2026-01-01T00:00:05Z",
				preview: "分支二末端",
				childIds: [],
			},
		],
	};
}

describe("branch-tree 拓扑与中段节点检测", () => {
	it("识别中段非叶 head 节点、激活路径、分叉与叶子选项", () => {
		const tree = sampleTree("a1");
		const layout = buildBranchTreeRows(tree);
		expect(layout.isHeadMidBranch).toBe(true);
		expect(layout.leafCount).toBe(2);
		expect(layout.forkCount).toBe(1);
		expect([...layout.activePathIds]).toEqual(["a1", "u1", "r1"]);

		const rowA1 = layout.rows.find((row) => row.node.id === "a1");
		expect(rowA1).toMatchObject({
			floorNo: 3,
			branchDepth: 1,
			isHead: true,
			isActivePath: true,
			isLeaf: false,
			siblingCount: 2,
			siblingIndex: 1,
			isBranchStart: true,
		});

		const rowU2 = layout.rows.find((row) => row.node.id === "u2");
		expect(rowU2?.branchDepth).toBe(1);

		const options = buildBranchOptions(tree);
		expect(options.map((o) => o.id)).toEqual(["a1b", "a2"]);
		expect(collectSiblingIds(tree, "u1")).toEqual(["a1", "a2"]);
		expect(collectSiblingIds(tree, null)).toEqual(["r1"]);
	});
});
