import { describe, expect, it } from "vitest";
import { TurnCoordinator } from "../src/turns.js";

describe("TurnCoordinator unified 4-state mutual exclusion", () => {
	it("treats active correct session as busy and blocks turn, replay, and duplicate correct", () => {
		const turns = new TurnCoordinator();
		const storyId = "story-correct-mutex";
		const correct = turns.beginCorrect(storyId, { meta: { nodeId: "n1" } });
		expect(correct).not.toBeNull();
		try {
			expect(turns.isStoryBusy(storyId)).toBe(true);
			expect(turns.hasAnyActive()).toBe(true);
			expect(turns.beginSession(storyId)).toBeNull();
			expect(turns.begin(storyId)).toBeNull();
			expect(
				turns.beginReplay(storyId, { meta: { startNodeId: "n1" } }),
			).toBeNull();
			expect(
				turns.beginCorrect(storyId, { meta: { nodeId: "n2" } }),
			).toBeNull();
		} finally {
			correct?.discard();
		}
		expect(turns.isStoryBusy(storyId)).toBe(false);
		expect(turns.hasAnyActive()).toBe(false);
	});

	it("blocks correct session while background replay is active and reports hasAnyActive", () => {
		const turns = new TurnCoordinator();
		const storyId = "story-replay-mutex";
		const replay = turns.beginReplay(storyId, { meta: { startNodeId: "n1" } });
		expect(replay).not.toBeNull();
		try {
			expect(turns.isStoryBusy(storyId)).toBe(true);
			expect(turns.hasAnyActive()).toBe(true);
			expect(
				turns.beginCorrect(storyId, { meta: { nodeId: "n1" } }),
			).toBeNull();
		} finally {
			replay?.discard();
		}
		expect(turns.isStoryBusy(storyId)).toBe(false);
		expect(turns.hasAnyActive()).toBe(false);
	});

	it("blocks all operations under exclusive lock while distinguishing hasActiveStoryTask", () => {
		const turns = new TurnCoordinator();
		const storyId = "story-lock-mutex";
		const release = turns.acquireExclusiveLock(storyId);
		expect(release).not.toBeNull();
		try {
			expect(turns.isStoryBusy(storyId)).toBe(true);
			expect(turns.hasActiveStoryTask(storyId)).toBe(false);
			expect(turns.hasAnyActive()).toBe(true);
			expect(turns.beginSession(storyId)).toBeNull();
			expect(
				turns.beginReplay(storyId, { meta: { startNodeId: "n1" } }),
			).toBeNull();
			expect(
				turns.beginCorrect(storyId, { meta: { nodeId: "n1" } }),
			).toBeNull();
		} finally {
			release?.();
		}
		expect(turns.isStoryBusy(storyId)).toBe(false);
		expect(turns.hasAnyActive()).toBe(false);
	});
});
