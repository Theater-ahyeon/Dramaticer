import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StoryStore } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			});
		}
	}
});

describe("node:sqlite 驱动下 StoryStore.close 幂等性", () => {
	it("StoryStore.close 重复调用不抛错，关闭后可以重新打开原库", () => {
		process.env.DRAMATICER_SQLITE_DRIVER = "node";
		const dir = makeTempDir("dramaticer-node-close-");
		const dbPath = path.join(dir, "story.db");
		const store = StoryStore.open(dbPath);
		store.createStory({ id: "reopen-check", title: "重开检查" });
		store.close();
		expect(() => store.close()).not.toThrow();

		const reopened = StoryStore.open(dbPath);
		try {
			expect(reopened.getStory("reopen-check")?.title).toBe("重开检查");
		} finally {
			reopened.close();
		}
	});

	it("openTempStore 中显式关闭后，测试结束清理重复关闭不抛 database is not open", () => {
		process.env.DRAMATICER_SQLITE_DRIVER = "node";
		const { store } = openTempStore();
		store.createStory({ title: "临时库显式关闭" });
		store.close();
	});
});
