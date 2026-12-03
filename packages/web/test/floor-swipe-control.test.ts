import type { FloorCandidate, NodeCandidatesView } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import { fetchCandidateFullContent } from "../src/components/chat/FloorSwipeControl";

function makeCandidates(total: number): FloorCandidate[] {
	return Array.from({ length: total }, (_, idx) => {
		const num = idx + 1;
		return {
			id: `cand-${num}`,
			parentId: "u-1",
			role: "assistant",
			createdAt: `2026-01-01T00:00:${String(idx).padStart(2, "0")}.000Z`,
			preview: `摘要-${num}`,
			content: `第 ${num} 号完整正文`,
			hasChildren: false,
			childCount: 0,
			latestLeafId: `cand-${num}`,
			isHead: num === total,
		};
	});
}

function makeView(
	all: readonly FloorCandidate[],
	nodeId: string,
	offset: number,
	limit: number,
	includeContent: boolean,
): NodeCandidatesView {
	const slice = all.slice(offset, offset + limit).map((item) => {
		if (includeContent) return item;
		const { content: _omit, ...rest } = item;
		return rest;
	});
	return {
		nodeId,
		parentId: "u-1",
		storyId: "s-1",
		total: all.length,
		offset,
		limit,
		candidates: slice,
	};
}

describe("fetchCandidateFullContent", () => {
	it("按传入 offset 拉取第 #2 与第 #22 候选的各自完整正文，不误取第 #1 项", async () => {
		const all = makeCandidates(25);
		const calls: { offset: number; limit: number; includeContent: boolean }[] =
			[];
		const fetchCandidates = async (
			nodeId: string,
			options: { offset: number; limit: number; includeContent: boolean },
		) => {
			calls.push(options);
			return makeView(
				all,
				nodeId,
				options.offset,
				options.limit,
				options.includeContent,
			);
		};

		const c2 = await fetchCandidateFullContent(fetchCandidates, "cand-2", 1);
		expect(c2).toEqual({ content: "第 2 号完整正文", shifted: false });

		const c22 = await fetchCandidateFullContent(fetchCandidates, "cand-22", 21);
		expect(c22).toEqual({ content: "第 22 号完整正文", shifted: false });
		expect(calls).toEqual([
			{ offset: 1, limit: 1, includeContent: true },
			{ offset: 21, limit: 1, includeContent: true },
		]);
	});

	it("目标位置发生并发偏移时扫描定位真实位置并返回 shifted=true，绝不回落成第 #1 项", async () => {
		const all = makeCandidates(25);
		const calls: { offset: number; limit: number; includeContent: boolean }[] =
			[];
		const fetchCandidates = async (
			nodeId: string,
			options: { offset: number; limit: number; includeContent: boolean },
		) => {
			calls.push(options);
			return makeView(
				all,
				nodeId,
				options.offset,
				options.limit,
				options.includeContent,
			);
		};

		// 传入过期偏移 0，目标实际位于 offset 14（候选 #15）
		const relocated = await fetchCandidateFullContent(
			fetchCandidates,
			"cand-15",
			0,
		);
		expect(relocated).toEqual({ content: "第 15 号完整正文", shifted: true });
		expect(calls).toEqual([
			{ offset: 0, limit: 1, includeContent: true },
			{ offset: 0, limit: 50, includeContent: false },
			{ offset: 14, limit: 1, includeContent: true },
		]);
	});

	it("候选已不存在时返回 null，不返回 candidates[0] 的第 #1 项正文", async () => {
		const all = makeCandidates(5);
		const fetchCandidates = async (
			nodeId: string,
			options: { offset: number; limit: number; includeContent: boolean },
		) =>
			makeView(
				all,
				nodeId,
				options.offset,
				options.limit,
				options.includeContent,
			);

		const missing = await fetchCandidateFullContent(
			fetchCandidates,
			"cand-missing",
			0,
		);
		expect(missing).toBeNull();
	});

	it("非有限或负 offset 归一化为 0", async () => {
		const all = makeCandidates(3);
		const seenOffsets: number[] = [];
		const fetchCandidates = async (
			nodeId: string,
			options: { offset: number; limit: number; includeContent: boolean },
		) => {
			seenOffsets.push(options.offset);
			return makeView(
				all,
				nodeId,
				options.offset,
				options.limit,
				options.includeContent,
			);
		};

		for (const badOffset of [-3, Number.NaN, Number.POSITIVE_INFINITY]) {
			const res = await fetchCandidateFullContent(
				fetchCandidates,
				"cand-1",
				badOffset,
			);
			expect(res).toEqual({ content: "第 1 号完整正文", shifted: false });
		}
		expect(seenOffsets).toEqual([0, 0, 0]);
	});
});
