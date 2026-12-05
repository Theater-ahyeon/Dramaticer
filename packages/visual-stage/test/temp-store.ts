import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { StoryStore, type StoryStoreOpenOptions } from "@dramaticer/core";
import { onTestFinished } from "vitest";

/** 在测试目录下开一个临时数据库，测试结束自动关闭并删除。 */
export function openTempStore(options: StoryStoreOpenOptions = {}): {
	store: StoryStore;
	path: string;
} {
	const path = join(
		mkdtempSync(join(import.meta.dirname, ".tmp-visual-stage-")),
		"story.db",
	);
	const store = StoryStore.open(path, options);
	onTestFinished(() => {
		store.close();
		rmSync(dirname(path), { recursive: true, force: true, maxRetries: 5 });
	});
	return { store, path };
}
