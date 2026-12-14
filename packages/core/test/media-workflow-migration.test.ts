import { describe, expect, it } from "vitest";
import { CoreDb } from "../src/storage/core-db.js";

describe("V1 媒体工作流结构", () => {
	it("新库允许 OpenAI 与 MCP 工作流，并保留楼层图片外键", () => {
		const core = CoreDb.open(":memory:");
		try {
			const db = core.database;
			expect(core.getSchemaVersion()).toBe(1);
			const now = "2026-12-14T00:00:00.000Z";
			db.prepare(
				"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
			).run("s1", "媒体测试", now);
			db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'assistant', ?, ?)",
			).run("n1", "s1", "正文", now);
			for (const [id, kind] of [
				["w1", "comfyui"],
				["w2", "novelai"],
				["w3", "openai"],
				["w4", "mcp"],
			] as const) {
				db.prepare(
					"INSERT INTO image_workflows (id, name, provider, payload, slots, created_at, updated_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
				).run(id, id, "media", "{}", "null", now, now, kind);
			}
			db.prepare(
				"INSERT INTO node_images (id, story_id, node_id, ordinal, status, request, workflow_id, created_at, updated_at) VALUES (?, ?, ?, 0, 'pending', '{}', ?, ?, ?)",
			).run("i1", "s1", "n1", "w4", now, now);

			expect(
				db.prepare("SELECT kind FROM image_workflows ORDER BY id").all(),
			).toEqual([
				{ kind: "comfyui" },
				{ kind: "novelai" },
				{ kind: "openai" },
				{ kind: "mcp" },
			]);
			expect(
				db.prepare("SELECT workflow_id FROM node_images WHERE id = 'i1'").get(),
			).toEqual({ workflow_id: "w4" });
			expect(db.pragma("foreign_key_check")).toEqual([]);
			expect(() =>
				db
					.prepare(
						"INSERT INTO image_workflows (id, name, provider, payload, slots, created_at, updated_at, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
					)
					.run("w5", "w5", "media", "{}", "null", now, now, "invalid"),
			).toThrow("CHECK constraint failed");
		} finally {
			core.close();
		}
	});
});
