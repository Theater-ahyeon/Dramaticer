import type { StorySkillView } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import { canSaveStorySkill } from "../src/v4/StorySkillsSection";

function skill(patch: Partial<StorySkillView> = {}): StorySkillView {
	return {
		id: "",
		version: "1.0.0",
		name: "港口调查",
		description: "记录港口线索",
		audience: "writer",
		bannedWords: [],
		content: "# 港口调查",
		source: "manual",
		enabled: true,
		installedAt: "",
		updatedAt: "",
		...patch,
	};
}

describe("故事技能保存条件", () => {
	it("名称与说明均为必填，清除正文仍可保存", () => {
		expect(canSaveStorySkill(skill())).toBe(true);
		expect(canSaveStorySkill(skill({ name: "   " }))).toBe(false);
		expect(canSaveStorySkill(skill({ description: "   " }))).toBe(false);
		expect(canSaveStorySkill(skill({ content: "" }))).toBe(true);
	});
});
