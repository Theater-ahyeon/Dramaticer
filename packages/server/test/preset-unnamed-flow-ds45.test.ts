import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	StoryStore,
	importStoryPack,
	readWritingEntries,
} from "@dramaticer/core";
import type {
	WritingPresetDetailDto,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { ST_PRESET_RAW_KV_KEY } from "@dramaticer/st-compat";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	parsePresetJson as parseEditorPreset,
	serializePresetJson,
} from "../../web/src/features/studios/preset-codec.js";
import {
	bindPreset,
	createStory,
	readWriting,
	reqJson,
	simplePreset,
	startRecordingServer,
} from "./preset-ds45-test-support.js";

const UNNAMED_PRESET = {
	prompts: [
		{
			identifier: "main",
			name: "主体",
			role: "system",
			content: "UNNAMED_PRESET_FLOW_MARKER",
			enabled: true,
		},
	],
	prompt_order: [
		{
			character_id: 100001,
			order: [{ identifier: "main", enabled: true }],
		},
	],
	extensions: { custom_extension: { keep: ["0", 0, null, { nested: true }] } },
	任意扩展字段: { 保留: true },
};

function parseObject(text: string): Record<string, unknown> {
	const value: unknown = JSON.parse(text);
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("预期 JSON 对象");
	}
	return value as Record<string, unknown>;
}

async function createLibraryPreset(
	origin: string,
	name: string,
	rawJson: string,
): Promise<WritingPresetDto> {
	const res = await reqJson(origin, "POST", "/api/presets", { name, rawJson });
	expect(res.status).toBe(201);
	return (await res.json()) as WritingPresetDto;
}

async function getLibraryDetail(
	origin: string,
	presetId: string,
): Promise<WritingPresetDetailDto> {
	const res = await reqJson(origin, "GET", `/api/presets/${presetId}`);
	expect(res.status).toBe(200);
	return (await res.json()) as WritingPresetDetailDto;
}

async function updateLibraryPreset(
	origin: string,
	presetId: string,
	body: { readonly name: string; readonly rawJson: string },
): Promise<WritingPresetDetailDto> {
	const res = await reqJson(origin, "PUT", `/api/presets/${presetId}`, body);
	expect(res.status).toBe(200);
	return getLibraryDetail(origin, presetId);
}

describe("无名合成预设载入、保存、绑定与导出重开（ds45）", () => {
	it("原本缺 name：库显示名不混入原件，未修改保存不新增 name，绑定与导出重开保留原件", async () => {
		const source = await startRecordingServer();
		const sourceOrigin = source.running.origin;
		const library = await createLibraryPreset(
			sourceOrigin,
			"库显示名甲",
			JSON.stringify(UNNAMED_PRESET),
		);
		const detail = await getLibraryDetail(sourceOrigin, library.id);
		expect(detail.name).toBe("库显示名甲");
		const detailObject = parseObject(detail.rawJson);
		expect(Object.hasOwn(detailObject, "name")).toBe(false);
		expect(detailObject).toEqual(UNNAMED_PRESET);

		const draft = parseEditorPreset(
			detail.id,
			detail.name,
			detail.isDefault,
			detail.rawJson,
		);
		expect(draft.name).toBe("库显示名甲");
		expect(Object.hasOwn(draft.rawExtra, "name")).toBe(false);
		expect(draft.rawExtra.extensions).toEqual(UNNAMED_PRESET.extensions);
		expect(draft.rawExtra.任意扩展字段).toEqual(UNNAMED_PRESET.任意扩展字段);

		const storyId = await createStory(sourceOrigin, "无名预设直绑故事");
		await bindPreset(sourceOrigin, storyId, detail.rawJson, detail.name, {
			presetLibraryId: detail.id,
		});
		expect(
			source.running.store.getStoryValue(storyId, "writing.preset_library_id"),
		).toBe(detail.id);
		expect(
			source.running.store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY),
		).toEqual(UNNAMED_PRESET);
		expect(
			(await readWriting(sourceOrigin, storyId)).entries.some((entry) =>
				entry.content.includes("UNNAMED_PRESET_FLOW_MARKER"),
			),
		).toBe(true);
		const libraryAfterBind = await getLibraryDetail(sourceOrigin, detail.id);
		expect(parseObject(libraryAfterBind.rawJson)).toEqual(UNNAMED_PRESET);

		const exportRes = await fetch(
			`${sourceOrigin}/api/stories/${storyId}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const zipBytes = new Uint8Array(await exportRes.arrayBuffer());
		const targetDir = mkdtempSync(
			join(import.meta.dirname, ".tmp-unnamed-export-ds45-"),
		);
		onTestFinished(() => {
			rmSync(targetDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const targetDb = join(targetDir, "story.db");
		const targetDefaultRaw = simplePreset("UNNAMED_TARGET_DEFAULT_MARKER");
		const target = StoryStore.open(targetDb);
		let targetClosed = false;
		onTestFinished(() => {
			if (!targetClosed) target.close();
		});
		target.createWritingPreset({
			id: "target-default-unnamed-ds45",
			name: "目标库默认",
			rawJson: targetDefaultRaw,
			isDefault: true,
		});
		const outcome = importStoryPack(target, zipBytes, {
			imagesMediaDir: targetDir,
		});
		const importedStoryId = outcome.storyId;
		expect(target.getDefaultWritingPreset()?.id).toBe(
			"target-default-unnamed-ds45",
		);
		const importedPreset = target
			.listWritingPresets()
			.find((preset) => preset.id !== "target-default-unnamed-ds45");
		expect(importedPreset?.rawJson).toBe(JSON.stringify(UNNAMED_PRESET));
		expect(importedPreset?.isDefault).toBe(false);
		expect(
			target.getStoryValue(importedStoryId, "writing.preset_library_id"),
		).toBe(importedPreset?.id);
		expect(target.getStoryValue(importedStoryId, ST_PRESET_RAW_KV_KEY)).toEqual(
			UNNAMED_PRESET,
		);
		expect(
			readWritingEntries(target, importedStoryId).some((entry) =>
				entry.content.includes("UNNAMED_PRESET_FLOW_MARKER"),
			),
		).toBe(true);
		target.close();
		targetClosed = true;

		const reopened = StoryStore.open(targetDb);
		onTestFinished(() => reopened.close());
		expect(
			reopened.getStoryValue(importedStoryId, "writing.preset_library_id"),
		).toBe(importedPreset?.id);
		expect(
			reopened.getStoryValue(importedStoryId, ST_PRESET_RAW_KV_KEY),
		).toEqual(UNNAMED_PRESET);
		const reopenedPreset = reopened
			.listWritingPresets()
			.find((preset) => preset.id !== "target-default-unnamed-ds45");
		expect(parseObject(reopenedPreset?.rawJson ?? "{}")).toEqual(
			UNNAMED_PRESET,
		);

		const secondLibrary = await createLibraryPreset(
			sourceOrigin,
			"库显示名丙",
			JSON.stringify(UNNAMED_PRESET),
		);
		const secondDetail = await getLibraryDetail(sourceOrigin, secondLibrary.id);
		const secondDraft = parseEditorPreset(
			secondDetail.id,
			secondDetail.name,
			secondDetail.isDefault,
			secondDetail.rawJson,
		);
		const serialized = serializePresetJson(secondDraft);
		expect(parseObject(serialized)).toEqual(UNNAMED_PRESET);
		const afterSave = await updateLibraryPreset(sourceOrigin, secondDetail.id, {
			name: secondDraft.name,
			rawJson: serialized,
		});
		expect(parseObject(afterSave.rawJson)).toEqual(UNNAMED_PRESET);
		const savedStoryId = await createStory(
			sourceOrigin,
			"未修改保存后绑定故事",
		);
		await bindPreset(sourceOrigin, savedStoryId, serialized, secondDraft.name, {
			presetLibraryId: secondDetail.id,
		});
		expect(
			source.running.store.getStoryValue(
				savedStoryId,
				"writing.preset_library_id",
			),
		).toBe(secondDetail.id);
		expect(
			source.running.store.getStoryValue(savedStoryId, ST_PRESET_RAW_KV_KEY),
		).toEqual(UNNAMED_PRESET);
	});

	it("原有空串 name 与显式改名：空串未修改保存保留，显式改名才写入新名称", async () => {
		const source = await startRecordingServer();
		const sourceOrigin = source.running.origin;
		const emptyNameInput = { name: "", ...UNNAMED_PRESET };
		const library = await createLibraryPreset(
			sourceOrigin,
			"库显示名乙",
			JSON.stringify(emptyNameInput),
		);
		const detail = await getLibraryDetail(sourceOrigin, library.id);
		expect(detail.name).toBe("库显示名乙");
		const draft = parseEditorPreset(
			detail.id,
			detail.name,
			detail.isDefault,
			detail.rawJson,
		);
		expect(draft.name).toBe("库显示名乙");
		expect(draft.rawExtra.name).toBe("");
		const serialized = serializePresetJson(draft);
		expect(parseObject(serialized)).toEqual(emptyNameInput);
		expect(parseObject(serialized).name).toBe("");
		const afterSave = await updateLibraryPreset(sourceOrigin, detail.id, {
			name: draft.name,
			rawJson: serialized,
		});
		expect(parseObject(afterSave.rawJson)).toEqual(emptyNameInput);
		expect(parseObject(afterSave.rawJson).name).toBe("");
		const emptyStoryId = await createStory(sourceOrigin, "空串名绑定故事");
		await bindPreset(sourceOrigin, emptyStoryId, serialized, draft.name, {
			presetLibraryId: detail.id,
		});
		expect(
			source.running.store.getStoryValue(
				emptyStoryId,
				"writing.preset_library_id",
			),
		).toBe(detail.id);
		expect(
			source.running.store.getStoryValue(emptyStoryId, ST_PRESET_RAW_KV_KEY),
		).toEqual(emptyNameInput);

		const renameLibrary = await createLibraryPreset(
			sourceOrigin,
			"原库名",
			JSON.stringify(UNNAMED_PRESET),
		);
		const renameDetail = await getLibraryDetail(sourceOrigin, renameLibrary.id);
		const renameDraft = parseEditorPreset(
			renameDetail.id,
			renameDetail.name,
			renameDetail.isDefault,
			renameDetail.rawJson,
		);
		const renamedRaw = serializePresetJson({
			...renameDraft,
			name: "显式改名",
		});
		expect(parseObject(renamedRaw)).toEqual({
			...UNNAMED_PRESET,
			name: "显式改名",
		});
		const renamedDetail = await updateLibraryPreset(
			sourceOrigin,
			renameDetail.id,
			{ name: "显式改名", rawJson: renamedRaw },
		);
		expect(renamedDetail.name).toBe("显式改名");
		expect(parseObject(renamedDetail.rawJson).name).toBe("显式改名");
		const renamedStoryId = await createStory(
			sourceOrigin,
			"显式改名保存后绑定故事",
		);
		await bindPreset(sourceOrigin, renamedStoryId, renamedRaw, "显式改名", {
			presetLibraryId: renameDetail.id,
		});
		expect(
			source.running.store.getStoryValue(
				renamedStoryId,
				"writing.preset_library_id",
			),
		).toBe(renameDetail.id);
		expect(
			source.running.store.getStoryValue(renamedStoryId, ST_PRESET_RAW_KV_KEY),
		).toEqual({ ...UNNAMED_PRESET, name: "显式改名" });

		const unsavedRenameStory = await createStory(
			sourceOrigin,
			"显式改名未保存绑定故事",
		);
		await bindPreset(sourceOrigin, unsavedRenameStory, renamedRaw, "显式改名", {
			presetLibraryId: null,
		});
		expect(
			source.running.store.getStoryValue(
				unsavedRenameStory,
				"writing.preset_library_id",
			),
		).toBeNull();
	});

	it("原件名与库名不同且只改提示正文：保存不覆盖原件名，库名与引用保持", async () => {
		const source = await startRecordingServer();
		const sourceOrigin = source.running.origin;
		const originalInput = { name: "原件名", ...UNNAMED_PRESET };
		const library = await createLibraryPreset(
			sourceOrigin,
			"库显示名丁",
			JSON.stringify(originalInput),
		);
		const detail = await getLibraryDetail(sourceOrigin, library.id);
		const draft = parseEditorPreset(
			detail.id,
			detail.name,
			detail.isDefault,
			detail.rawJson,
		);
		expect(draft.name).toBe("库显示名丁");
		expect(draft.rawExtra.name).toBe("原件名");
		const editedPrompts = draft.prompts.map((prompt) =>
			prompt.identifier === "main"
				? { ...prompt, content: "UNNAMED_EDITED_MARKER" }
				: prompt,
		);
		const serialized = serializePresetJson({
			...draft,
			prompts: editedPrompts,
		});
		const expectedRaw = {
			...originalInput,
			prompts: [
				{
					identifier: "main",
					name: "主体",
					role: "system",
					content: "UNNAMED_EDITED_MARKER",
					enabled: true,
				},
			],
		};
		expect(parseObject(serialized)).toEqual(expectedRaw);
		const afterSave = await updateLibraryPreset(sourceOrigin, detail.id, {
			name: draft.name,
			rawJson: serialized,
		});
		expect(afterSave.name).toBe("库显示名丁");
		expect(parseObject(afterSave.rawJson)).toEqual(expectedRaw);
		expect(parseObject(afterSave.rawJson).name).toBe("原件名");
		const storyId = await createStory(sourceOrigin, "改正文后绑定故事");
		await bindPreset(sourceOrigin, storyId, serialized, draft.name, {
			presetLibraryId: detail.id,
		});
		expect(
			source.running.store.getStoryValue(storyId, "writing.preset_library_id"),
		).toBe(detail.id);
		expect(
			source.running.store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY),
		).toEqual(expectedRaw);
		expect(
			(await readWriting(sourceOrigin, storyId)).entries.some((entry) =>
				entry.content.includes("UNNAMED_EDITED_MARKER"),
			),
		).toBe(true);
	});
});
