import { describe, expect, it } from "vitest";
import {
	localizeDisplayValue,
	localizeFieldName,
	localizeMemoryParagraph,
	localizeSegmentName,
	localizeStatementLine,
} from "../src/v4/memory-localize";

describe("memory-localize", () => {
	it("将常见内部英文枚举与字段彻底中文化", () => {
		expect(localizeStatementLine("tier：lead")).toBe("角色层级：核心");
		expect(localizeStatementLine("tier: major")).toBe("角色层级：重要");
		expect(localizeStatementLine("角色层级：minor")).toBe("角色层级：次要");
		expect(localizeStatementLine('roleInStory: "protagonist"')).toBe(
			"故事角色定位：主角",
		);
		expect(localizeStatementLine("status: open")).toBe("状态：未解");
		expect(localizeStatementLine("status：fulfilled")).toBe("状态：已兑现");
		expect(
			localizeMemoryParagraph("tier：lead；roleInStory：protagonist"),
		).toBe("角色层级：核心；故事角色定位：主角");
		expect(localizeMemoryParagraph("protagonist，lead。")).toBe("主角，核心。");
		expect(
			localizeMemoryParagraph("角色层级：lead\n故事角色定位：supporting"),
		).toBe("角色层级：核心\n故事角色定位：配角");
		expect(localizeDisplayValue("lead")).toBe("核心");
		expect(localizeDisplayValue("major")).toBe("重要");
		expect(localizeDisplayValue("supporting")).toBe("配角");
		expect(localizeDisplayValue("background")).toBe("背景");
		expect(localizeDisplayValue(true)).toBe("是");
		expect(localizeDisplayValue(false)).toBe("否");
		expect(localizeSegmentName("character")).toBe("角色");
		expect(localizeFieldName("mood")).toBe("情绪");
	});

	it("不破坏包含时间、网址或对话冒号的自然叙述文本", () => {
		expect(localizeStatementLine("20:30 在码头见面")).toBe("20:30 在码头见面");
		expect(localizeStatementLine("参考资料: https://example.com/a:b")).toBe(
			"参考资料: https://example.com/a:b",
		);
		expect(localizeStatementLine('林雪说："我不记得了"')).toBe(
			'林雪说："我不记得了"',
		);
		expect(localizeMemoryParagraph('20:30，林雪说："别回头"。')).toBe(
			'20:30，林雪说："别回头"。',
		);
	});
});
