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
	WritingPresetListResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	bindPreset,
	buildComplexPreset,
	createStory,
	messagesContain,
	readWriting,
	reqJson,
	runTurn,
	simplePreset,
	startRecordingServer,
} from "./preset-ds45-test-support.js";

const TARGET_DEFAULT_MARKER = "TARGET_LIBRARY_DEFAULT_MARKER_5d2f";

function openTargetStore(targetDir: string): {
	readonly dbPath: string;
	readonly store: StoryStore;
} {
	const dbPath = join(targetDir, "story.db");
	const store = StoryStore.open(dbPath);
	onTestFinished(() => store.close());
	return { dbPath, store };
}

describe("预设导出重开与库冲突（ds45）", () => {
	it("同 ID 异内容冲突导入：目标默认预设不被取代，重开下一轮真实使用 B", async () => {
		const markerA = "EXPORT_SOURCE_A_MARKER_1a2b";
		const markerB = "EXPORT_SOURCE_B_MARKER_3c4d";
		const presetA = buildComplexPreset("旧库预设甲", markerA);
		const presetB = buildComplexPreset("新库预设乙", markerB);
		const presetARaw = JSON.stringify(presetA);
		const presetBRaw = JSON.stringify(presetB);

		const source = await startRecordingServer();
		const sourceOrigin = source.running.origin;
		const createARes = await reqJson(sourceOrigin, "POST", "/api/presets", {
			name: "旧库预设甲",
			rawJson: presetARaw,
		});
		expect(createARes.status).toBe(201);
		const libraryA = (await createARes.json()) as WritingPresetDto;
		const storyId = await createStory(sourceOrigin, "导出重开故事", {
			presetLibraryId: libraryA.id,
		});
		expect(
			(await readWriting(sourceOrigin, storyId)).entries.some((entry) =>
				entry.content.includes(markerA),
			),
		).toBe(true);

		const createBRes = await reqJson(sourceOrigin, "POST", "/api/presets", {
			name: "新库预设乙",
			rawJson: presetBRaw,
		});
		expect(createBRes.status).toBe(201);
		const libraryB = (await createBRes.json()) as WritingPresetDto;
		const rebound = await bindPreset(
			sourceOrigin,
			storyId,
			presetBRaw,
			"新库预设乙",
			{ presetLibraryId: libraryB.id },
		);
		expect(
			rebound.entries.some((entry) => entry.content.includes(markerB)),
		).toBe(true);
		expect(
			rebound.entries.some((entry) => entry.content.includes(markerA)),
		).toBe(false);

		const deleteARes = await reqJson(
			sourceOrigin,
			"DELETE",
			`/api/presets/${libraryA.id}`,
		);
		expect(deleteARes.status).toBe(200);
		const afterDelete = await readWriting(sourceOrigin, storyId);
		expect(
			afterDelete.entries.some((entry) => entry.content.includes(markerB)),
		).toBe(true);

		const exportRes = await fetch(
			`${sourceOrigin}/api/stories/${storyId}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const zipBytes = new Uint8Array(await exportRes.arrayBuffer());

		const targetDir = mkdtempSync(
			join(import.meta.dirname, ".tmp-preset-export-ds45-"),
		);
		onTestFinished(() => {
			rmSync(targetDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const targetDefaultRaw = simplePreset(TARGET_DEFAULT_MARKER);
		const { dbPath, store: target } = openTargetStore(targetDir);
		target.createWritingPreset({
			id: libraryB.id,
			name: "目标库原有默认",
			rawJson: targetDefaultRaw,
			isDefault: true,
		});
		const outcome = importStoryPack(target, zipBytes, {
			imagesMediaDir: targetDir,
		});
		const importedStoryId = outcome.storyId;
		const importedEntries = readWritingEntries(target, importedStoryId);
		expect(
			importedEntries.some((entry) => entry.content.includes(markerB)),
		).toBe(true);
		expect(
			importedEntries.some((entry) => entry.content.includes(markerA)),
		).toBe(false);

		const defaultPreset = target.getDefaultWritingPreset();
		expect(defaultPreset?.id).toBe(libraryB.id);
		expect(defaultPreset?.name).toBe("目标库原有默认");
		expect(defaultPreset?.rawJson).toBe(targetDefaultRaw);
		const allPresets = target.listWritingPresets();
		expect(allPresets).toHaveLength(2);
		const importedPreset = allPresets.find(
			(preset) => preset.id !== libraryB.id,
		);
		expect(importedPreset?.isDefault).toBe(false);
		expect(importedPreset?.name).toBe("新库预设乙");
		expect(importedPreset?.rawJson).toBe(presetBRaw);
		if (importedPreset === undefined) return;
		expect(
			target.getStoryValue(importedStoryId, "writing.preset_library_id"),
		).toBe(importedPreset.id);
		expect(importedPreset.id).not.toBe(libraryB.id);

		const reopened = StoryStore.open(dbPath);
		onTestFinished(() => reopened.close());
		expect(reopened.getDefaultWritingPreset()?.name).toBe("目标库原有默认");
		expect(
			reopened.getStoryValue(importedStoryId, "writing.preset_library_id"),
		).toBe(importedPreset.id);
		expect(
			readWritingEntries(reopened, importedStoryId).some((entry) =>
				entry.content.includes(markerB),
			),
		).toBe(true);

		const targetServer = await startRecordingServer({ dbPath });
		const targetOrigin = targetServer.running.origin;
		const writingAfterReopen = await readWriting(targetOrigin, importedStoryId);
		expect(
			writingAfterReopen.entries.some((entry) =>
				entry.content.includes(markerB),
			),
		).toBe(true);
		expect(
			writingAfterReopen.entries.some((entry) =>
				entry.content.includes(markerA),
			),
		).toBe(false);
		const nextTurn = await runTurn(
			targetOrigin,
			targetServer.client,
			importedStoryId,
			"重开后的下一轮",
		);
		expect(messagesContain(nextTurn, markerB)).toBe(true);
		expect(messagesContain(nextTurn, markerA)).toBe(false);
		expect(messagesContain(nextTurn, TARGET_DEFAULT_MARKER)).toBe(false);

		const listRes = await reqJson(targetOrigin, "GET", "/api/presets");
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as WritingPresetListResponse;
		const defaultDto = list.presets.find((preset) => preset.isDefault);
		expect(defaultDto?.id).toBe(libraryB.id);
		expect(defaultDto?.name).toBe("目标库原有默认");
		expect(list.presets.filter((preset) => preset.isDefault)).toHaveLength(1);
		const detailRes = await reqJson(
			targetOrigin,
			"GET",
			`/api/presets/${libraryB.id}`,
		);
		expect(detailRes.status).toBe(200);
		const defaultDetail = (await detailRes.json()) as WritingPresetDetailDto;
		expect(defaultDetail.rawJson).toBe(targetDefaultRaw);
	});

	it("丢弃旧库 A 后本地绑定 B：导出重开下一轮真正使用 B，目标库默认保持不变", async () => {
		const markerA = "DISCARD_OLD_A_MARKER_6e7f";
		const markerB = "DISCARD_OLD_B_MARKER_8a9b";
		const presetA = buildComplexPreset("待丢弃旧库预设", markerA);
		const presetB = buildComplexPreset("本地新预设", markerB);
		const presetBRaw = JSON.stringify(presetB);

		const source = await startRecordingServer();
		const sourceOrigin = source.running.origin;
		const createARes = await reqJson(sourceOrigin, "POST", "/api/presets", {
			name: "待丢弃旧库预设",
			rawJson: JSON.stringify(presetA),
		});
		expect(createARes.status).toBe(201);
		const oldLibraryA = (await createARes.json()) as WritingPresetDto;
		const storyId = await createStory(sourceOrigin, "丢弃旧库导出故事", {
			presetLibraryId: oldLibraryA.id,
		});
		await bindPreset(sourceOrigin, storyId, presetBRaw, "本地新预设", {
			presetLibraryId: null,
		});
		const deleteARes = await reqJson(
			sourceOrigin,
			"DELETE",
			`/api/presets/${oldLibraryA.id}`,
		);
		expect(deleteARes.status).toBe(200);
		const sourceWriting = await readWriting(sourceOrigin, storyId);
		expect(
			sourceWriting.entries.some((entry) => entry.content.includes(markerB)),
		).toBe(true);
		expect(
			sourceWriting.entries.some((entry) => entry.content.includes(markerA)),
		).toBe(false);

		const exportRes = await fetch(
			`${sourceOrigin}/api/stories/${storyId}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const zipBytes = new Uint8Array(await exportRes.arrayBuffer());

		const targetDir = mkdtempSync(
			join(import.meta.dirname, ".tmp-preset-discard-ds45-"),
		);
		onTestFinished(() => {
			rmSync(targetDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const targetDefaultRaw = simplePreset(TARGET_DEFAULT_MARKER);
		const { dbPath, store: target } = openTargetStore(targetDir);
		target.createWritingPreset({
			id: "target-default-ds45",
			name: "目标库默认",
			rawJson: targetDefaultRaw,
			isDefault: true,
		});
		const outcome = importStoryPack(target, zipBytes, {
			imagesMediaDir: targetDir,
		});
		const importedStoryId = outcome.storyId;
		const targetPresets = target.listWritingPresets();
		expect(targetPresets).toHaveLength(1);
		expect(targetPresets[0]?.id).toBe("target-default-ds45");
		expect(targetPresets[0]?.name).toBe("目标库默认");
		expect(targetPresets[0]?.rawJson).toBe(targetDefaultRaw);
		expect(targetPresets[0]?.isDefault).toBe(true);
		expect(
			target.getStoryValue(importedStoryId, "writing.preset_library_id"),
		).toBeNull();

		const reopened = StoryStore.open(dbPath);
		onTestFinished(() => reopened.close());
		expect(
			readWritingEntries(reopened, importedStoryId).some((entry) =>
				entry.content.includes(markerB),
			),
		).toBe(true);
		expect(
			readWritingEntries(reopened, importedStoryId).some((entry) =>
				entry.content.includes(markerA),
			),
		).toBe(false);

		const targetServer = await startRecordingServer({ dbPath });
		const targetOrigin = targetServer.running.origin;
		const writerRequests = await runTurn(
			targetOrigin,
			targetServer.client,
			importedStoryId,
			"丢弃旧库后的下一轮",
		);
		expect(messagesContain(writerRequests, markerB)).toBe(true);
		expect(messagesContain(writerRequests, markerA)).toBe(false);
		expect(messagesContain(writerRequests, TARGET_DEFAULT_MARKER)).toBe(false);
		const listRes = await reqJson(targetOrigin, "GET", "/api/presets");
		const list = (await listRes.json()) as WritingPresetListResponse;
		expect(list.presets).toHaveLength(1);
		expect(list.presets[0]?.id).toBe("target-default-ds45");
		expect(list.presets[0]?.isDefault).toBe(true);
	});

	it("源库默认预设导入不同 ID 的目标库：目标默认预设保持不变，导入项为非默认", async () => {
		const markerB = "SOURCE_DEFAULT_IMPORT_B_MARKER_4c5d";
		const presetBRaw = simplePreset(markerB);
		const source = await startRecordingServer();
		const sourceOrigin = source.running.origin;
		const createRes = await reqJson(sourceOrigin, "POST", "/api/presets", {
			name: "源库默认乙",
			rawJson: presetBRaw,
			isDefault: true,
		});
		expect(createRes.status).toBe(201);
		const sourceDefault = (await createRes.json()) as WritingPresetDto;
		expect(sourceDefault.isDefault).toBe(true);
		const storyId = await createStory(sourceOrigin, "源默认导出故事", {
			presetLibraryId: sourceDefault.id,
		});
		const exportRes = await fetch(
			`${sourceOrigin}/api/stories/${storyId}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const zipBytes = new Uint8Array(await exportRes.arrayBuffer());

		const targetDir = mkdtempSync(
			join(import.meta.dirname, ".tmp-preset-source-default-ds45-"),
		);
		onTestFinished(() => {
			rmSync(targetDir, { recursive: true, force: true, maxRetries: 5 });
		});
		const targetDefaultRaw = simplePreset(TARGET_DEFAULT_MARKER);
		const { store: target } = openTargetStore(targetDir);
		target.createWritingPreset({
			id: "target-default-ds45",
			name: "目标库默认",
			rawJson: targetDefaultRaw,
			isDefault: true,
		});
		const outcome = importStoryPack(target, zipBytes, {
			imagesMediaDir: targetDir,
		});
		const presets = target.listWritingPresets();
		expect(presets).toHaveLength(2);
		const defaults = presets.filter((preset) => preset.isDefault);
		expect(defaults).toHaveLength(1);
		expect(defaults[0]?.id).toBe("target-default-ds45");
		expect(defaults[0]?.rawJson).toBe(targetDefaultRaw);
		const imported = presets.find((preset) => !preset.isDefault);
		expect(imported?.name).toBe("源库默认乙");
		expect(imported?.rawJson).toBe(presetBRaw);
		expect(
			readWritingEntries(target, outcome.storyId).some((entry) =>
				entry.content.includes(markerB),
			),
		).toBe(true);
	});
});
