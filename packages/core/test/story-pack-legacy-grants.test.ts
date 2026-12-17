import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, onTestFinished } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
	exportStoryPack,
	importStoryPack,
	readBackupArchive,
	readStorySandboxGrantedCapabilities,
	setStorySandboxCapabilityGranted,
	upsertStoryCheckpoint,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("故事包旧版权限键兼容", () => {
	it("含旧版 sandbox.grantedCapabilities 的故事包读回时丢弃故事级授权并保留正文、书签与普通存储", () => {
		const { store: source } = openTempStore();
		const { store: target } = openTempStore();
		const srcMediaDir = makeTempDir(".tmp-legacy-grant-src-");
		const dstMediaDir = makeTempDir(".tmp-legacy-grant-dst-");

		const story = source.createStory({ title: "旧版权限包_合成" });
		source.setStoryValue(story.id, "legacy.generic", "旧版通用值_MIGRATE");
		const node = source.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "旧版故事正文_MIGRATE",
		});
		upsertStoryCheckpoint(source, story.id, node.id, "旧版书签_MIGRATE");
		source.setSandboxStorageItem(
			story.id,
			"local",
			"legacy.local",
			"旧版普通存储_MIGRATE",
		);
		setStorySandboxCapabilityGranted(source, story.id, "sendMessage", true);
		setStorySandboxCapabilityGranted(source, story.id, "writeState", true);

		const exported = exportStoryPack(source, story.id, {
			imagesMediaDir: srcMediaDir,
		});
		const entries = readBackupArchive(exported.zipBytes);
		// 旧版导出把故事级授权当作普通 storyKv 写入；保留该旧行以验证读回兼容。
		const world = parseYaml(
			new TextDecoder().decode(entries["world.yaml"]),
		) as { storyKv: Record<string, unknown>[] };
		world.storyKv = world.storyKv.filter(
			(row) => row.key !== "sandbox.grantedCapabilities",
		);
		world.storyKv.push({
			story_id: story.id,
			key: "sandbox.grantedCapabilities",
			value: JSON.stringify(["sendMessage", "writeState"]),
			updated_at: "2026-01-01T00:00:00.000Z",
		});
		entries["world.yaml"] = strToU8(stringifyYaml(world));

		const imported = importStoryPack(target, zipSync(entries), {
			imagesMediaDir: dstMediaDir,
		});

		expect
			.soft(readStorySandboxGrantedCapabilities(target, imported.storyId))
			.toEqual([]);
		expect(
			readStorySandboxGrantedCapabilities(source, story.id).sort(),
		).toEqual(["sendMessage", "writeState"]);
		expect(target.getNode(imported.headNodeId ?? "")?.raw).toBe(
			"旧版故事正文_MIGRATE",
		);
		expect(target.getStoryValue(imported.storyId, "legacy.generic")).toBe(
			"旧版通用值_MIGRATE",
		);
		expect(target.listSandboxStorage(imported.storyId, "local")).toMatchObject([
			{ key: "legacy.local", value: "旧版普通存储_MIGRATE" },
		]);
		expect(
			Object.values(
				target.getStoryValue(imported.storyId, "story.checkpoints") as Record<
					string,
					{ readonly label?: unknown }
				>,
			).map((checkpoint) => checkpoint.label),
		).toEqual(["旧版书签_MIGRATE"]);
	});
});
