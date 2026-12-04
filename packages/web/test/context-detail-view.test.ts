import { describe, expect, it } from "vitest";
import { contextItemHref } from "../src/v4/ContextFullModal";

describe("contextItemHref", () => {
	const base = "/stories/s%201";

	it("按来源类型生成对应的去修改深链", () => {
		expect(
			contextItemHref(
				base,
				{ kind: "lore", id: "l1", name: "门厅" },
				"lore",
				null,
			),
		).toBe(`${base}/lore?entry=l1`);
		expect(
			contextItemHref(
				base,
				{ kind: "wiki", id: "w1", name: "老周" },
				"memory",
				"wiki",
			),
		).toBe(`${base}/memory?tab=wiki&page=w1`);
		expect(
			contextItemHref(
				base,
				{ kind: "state", target: "char.location", label: "位置" },
				"memory",
				"state",
			),
		).toBe(`${base}/memory?tab=state&focus=char.location`);
		expect(
			contextItemHref(base, { kind: "card", id: "character" }, "lore", null),
		).toBe(`${base}/prefs?tab=model`);
		expect(
			contextItemHref(
				base,
				{ kind: "segment", segmentId: "memory" },
				"memory",
				"wiki",
			),
		).toBe(`${base}/memory?tab=wiki`);
	});
});
