import { join } from "node:path";
import {
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
} from "@dramaticer/core";
import type {
	ImportStoryPackResult,
	ImportStoryResult,
	SandboxStorageSnapshotView,
	StoryCardView,
	StoryCheckpointsView,
	StoryPath,
	StorySandboxHostBootstrapView,
	StorySandboxView,
	WritingView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import { startBackupTestServer } from "./backup-restore-test-helpers.js";

const SOURCE_TITLE = "原故事_授权迁移_MIGRATE";
const CARD_NAME = "合成迁移卡";
const OPENING_MARKER = "雾港钟声响起，合成剧情第一楼。";
const CHECKPOINT_LABEL = "合成书签_MIGRATE";
const PRESET_NAME = "合成迁移预设_MIGRATE";
const HELPER_SCRIPT_ID = "helper-res-1";
const HELPER_SCRIPT_NAME = "合成脚本资源";
const LOCAL_STORAGE_KEY = "synthetic.local";
const LOCAL_STORAGE_VALUE = "普通存储本地_MIGRATE";
const SESSION_STORAGE_KEY = "synthetic.session";
const SESSION_STORAGE_VALUE = "普通存储会话_MIGRATE";

const PRESET_JSON = JSON.stringify({
	name: PRESET_NAME,
	prompts: [
		{
			identifier: "migrate-voice",
			name: "迁移语气",
			content: "合成预设语气_MIGRATE",
			role: "system",
			enabled: true,
		},
		{
			identifier: "migrate-length",
			name: "迁移篇幅",
			content: "合成预设篇幅_MIGRATE",
			role: "system",
			enabled: true,
		},
	],
	prompt_order: [
		{
			character_id: 100001,
			order: [
				{ identifier: "migrate-voice", enabled: true },
				{ identifier: "migrate-length", enabled: true },
			],
		},
	],
});

function portableCard(): string {
	return JSON.stringify({
		spec: "chara_card_v2",
		spec_version: "2.0",
		data: {
			name: CARD_NAME,
			description: "原创无外部资源的合成角色卡。",
			first_mes: OPENING_MARKER,
			extensions: {
				dramaticer: {
					plugins: [
						{
							format: DECLARATIVE_PLUGIN_FORMAT,
							formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
							name: "portable-status.card-ui",
							version: "1.0.0",
							kind: "floor-renderer",
							payload: {
								id: "portable-status",
								name: "便携状态栏",
								blockTypes: ["状态栏"],
								permissions: ["sendMessage", "writeState"],
								template: '<div class="portable-status">{{content}}</div>',
								script: "window.__portable_status = true;",
							},
						},
					],
				},
				tavern_helper: {
					scripts: [
						{
							id: HELPER_SCRIPT_ID,
							name: HELPER_SCRIPT_NAME,
							enabled: true,
							type: "script",
							info: "",
							button: {},
							data: {},
							content: "window.__synthetic_portable_script = true;",
						},
					],
				},
			},
		},
	});
}

async function requestJson(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: body === undefined ? {} : { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function getJson<T>(origin: string, path: string): Promise<T> {
	const response = await fetch(`${origin}${path}`);
	expect(response.status, `${path} ${response.status}`).toBe(200);
	return (await response.json()) as T;
}

async function reopenServer(runtime: {
	readonly dir: string;
	readonly dbPath: string;
	readonly mediaDir: string;
	readonly imagesMediaDir: string;
}): Promise<RunningServer> {
	const running = await startServer({
		dbPath: runtime.dbPath,
		webRoot: join(runtime.dir, "web"),
		host: "127.0.0.1",
		port: 0,
		password: null,
		mediaDir: runtime.mediaDir,
		log: () => {},
		images: {
			path: join(runtime.dir, "images.yaml"),
			mediaDir: runtime.imagesMediaDir,
		},
	});
	onTestFinished(() => running.close());
	return running;
}

interface HelperScriptSummary {
	readonly id: string;
	readonly name: string;
}

function helperScriptSummary(
	view: StorySandboxHostBootstrapView,
): HelperScriptSummary | null {
	const inline = view.inlineScripts.find(
		(item) => item.id === HELPER_SCRIPT_ID,
	);
	if (inline !== undefined) return { id: inline.id, name: inline.name };
	const asset = view.storyAssets.find((item) => item.id === HELPER_SCRIPT_ID);
	if (asset !== undefined) return { id: asset.id, name: asset.name };
	return null;
}

function stripEntryIds(view: WritingView): WritingView {
	return {
		...view,
		entries: view.entries.map((entry) => ({ ...entry, id: "" })),
	};
}

interface StorySnapshot {
	readonly pathRaws: readonly string[];
	readonly headNodeId: string;
	readonly cardName: string | null;
	readonly cardVersion: string | null;
	readonly checkpointLabels: readonly string[];
	readonly checkpointNodeIds: readonly string[];
	readonly writing: WritingView;
	readonly storage: SandboxStorageSnapshotView;
	readonly renderers: StorySandboxView["renderers"];
	readonly helperScript: HelperScriptSummary | null;
	readonly sandbox: StorySandboxView;
	readonly host: StorySandboxHostBootstrapView;
}

async function readStorySnapshot(
	origin: string,
	storyId: string,
): Promise<StorySnapshot> {
	const path = await getJson<StoryPath>(origin, `/api/stories/${storyId}/path`);
	const head = path.nodes.at(-1);
	if (head === undefined) throw new Error("故事缺少头节点");
	const card = await getJson<StoryCardView>(
		origin,
		`/api/stories/${storyId}/card`,
	);
	const checkpoints = await getJson<StoryCheckpointsView>(
		origin,
		`/api/stories/${storyId}/checkpoints`,
	);
	const writing = await getJson<WritingView>(
		origin,
		`/api/stories/${storyId}/writing`,
	);
	const storage = await getJson<SandboxStorageSnapshotView>(
		origin,
		`/api/stories/${storyId}/sandbox/storage`,
	);
	const sandbox = await getJson<StorySandboxView>(
		origin,
		`/api/stories/${storyId}/sandbox`,
	);
	const host = await getJson<StorySandboxHostBootstrapView>(
		origin,
		`/api/stories/${storyId}/sandbox/host`,
	);
	return {
		pathRaws: path.nodes.map((node) => node.raw),
		headNodeId: head.id,
		cardName: card.card?.name ?? null,
		cardVersion: card.card?.version ?? null,
		checkpointLabels: Object.values(checkpoints.checkpoints).map(
			(checkpoint) => checkpoint.label,
		),
		checkpointNodeIds: Object.keys(checkpoints.checkpoints),
		writing,
		storage,
		renderers: sandbox.renderers,
		helperScript: helperScriptSummary(host),
		sandbox,
		host,
	};
}

async function grantCapability(
	origin: string,
	storyId: string,
	capability: "sendMessage" | "writeState",
	granted: boolean,
): Promise<StorySandboxView> {
	const response = await requestJson(
		origin,
		"POST",
		`/api/stories/${storyId}/sandbox/capabilities`,
		{ capability, granted },
	);
	expect(response.status).toBe(200);
	return (await response.json()) as StorySandboxView;
}

function sortedGrants(sandbox: {
	readonly grantedCapabilities: readonly string[];
}): readonly string[] {
	return [...sandbox.grantedCapabilities].sort();
}

function expectPreservedData(
	actual: StorySnapshot,
	expected: StorySnapshot,
): void {
	expect(actual.pathRaws).toEqual(expected.pathRaws);
	expect(actual.cardName).toBe(expected.cardName);
	expect(actual.cardVersion).toBe(expected.cardVersion);
	expect([...actual.checkpointLabels].sort()).toEqual(
		[...expected.checkpointLabels].sort(),
	);
	expect(actual.writing.preset).toEqual(expected.writing.preset);
	expect(stripEntryIds(actual.writing)).toEqual(
		stripEntryIds(expected.writing),
	);
	expect(actual.storage.local).toEqual(expected.storage.local);
	expect(actual.storage.session).toEqual(expected.storage.session);
	expect(actual.renderers).toEqual(expected.renderers);
	expect(actual.helperScript).toEqual(expected.helperScript);
}

describe("故事包迁移与故事级沙箱授权", () => {
	it("原故事关闭重开保留发送与写状态授权，新故事同库和换库都不继承，数据完整且可重新单独开启", async () => {
		const sourceRuntime = await startBackupTestServer();
		const { url: sourceUrl } = sourceRuntime;

		const importCardRes = await requestJson(
			sourceUrl,
			"POST",
			"/api/stories/from-card",
			{ title: SOURCE_TITLE, card: { format: "json", data: portableCard() } },
		);
		expect(importCardRes.status).toBe(201);
		const importedCard = (await importCardRes.json()) as ImportStoryResult;
		const sourceId = importedCard.story.id;

		const sourcePath = await getJson<StoryPath>(
			sourceUrl,
			`/api/stories/${sourceId}/path`,
		);
		const sourceNodeId = sourcePath.nodes.at(-1)?.id;
		if (sourceNodeId === undefined) throw new Error("导入卡后缺少开场楼层");
		expect(sourcePath.nodes.at(-1)?.raw).toBe(OPENING_MARKER);

		const pluginRes = await requestJson(
			sourceUrl,
			"PUT",
			`/api/stories/${sourceId}/plugins`,
			{ switches: { "compat.st-card-sandbox": true } },
		);
		expect(pluginRes.status).toBe(200);

		const checkpointRes = await requestJson(
			sourceUrl,
			"PUT",
			`/api/stories/${sourceId}/checkpoints`,
			{ nodeId: sourceNodeId, label: CHECKPOINT_LABEL },
		);
		expect(checkpointRes.status).toBe(200);

		const presetRes = await requestJson(
			sourceUrl,
			"POST",
			`/api/stories/${sourceId}/writing/preset`,
			{ name: PRESET_NAME, preset: PRESET_JSON },
		);
		expect(presetRes.status).toBe(200);

		for (const [scope, key, value] of [
			["local", LOCAL_STORAGE_KEY, LOCAL_STORAGE_VALUE],
			["session", SESSION_STORAGE_KEY, SESSION_STORAGE_VALUE],
		] as const) {
			const storageRes = await requestJson(
				sourceUrl,
				"POST",
				`/api/stories/${sourceId}/sandbox/storage`,
				{ op: "set", scope, key, value },
			);
			expect(storageRes.status).toBe(200);
		}

		await grantCapability(sourceUrl, sourceId, "sendMessage", true);
		await grantCapability(sourceUrl, sourceId, "writeState", true);

		const sourceBefore = await readStorySnapshot(sourceUrl, sourceId);
		expect(sourceBefore.cardName).toBe(CARD_NAME);
		expect(sourceBefore.cardVersion).not.toBeNull();
		expect(sourceBefore.checkpointLabels).toEqual([CHECKPOINT_LABEL]);
		expect(sourceBefore.writing.preset?.name).toBe(PRESET_NAME);
		expect(sourceBefore.writing.entries).toHaveLength(2);
		expect(sourceBefore.storage.local[LOCAL_STORAGE_KEY]).toBe(
			LOCAL_STORAGE_VALUE,
		);
		expect(sourceBefore.storage.session[SESSION_STORAGE_KEY]).toBe(
			SESSION_STORAGE_VALUE,
		);
		expect(
			sourceBefore.renderers.some(
				(renderer) => renderer.id === "portable-status",
			),
		).toBe(true);
		expect(sourceBefore.helperScript).toEqual({
			id: HELPER_SCRIPT_ID,
			name: HELPER_SCRIPT_NAME,
		});
		expect(sourceBefore.host.enabled).toBe(true);
		expect(sortedGrants(sourceBefore.sandbox)).toEqual([
			"sendMessage",
			"writeState",
		]);
		expect(sortedGrants(sourceBefore.host)).toEqual([
			"sendMessage",
			"writeState",
		]);

		// 原故事关闭重开后授权与数据都在。
		await sourceRuntime.server.close();
		const reopened = await reopenServer(sourceRuntime);
		const reopenedUrl = reopened.origin;
		const sourceAfterReopen = await readStorySnapshot(reopenedUrl, sourceId);
		expect(sourceAfterReopen.pathRaws).toEqual(sourceBefore.pathRaws);
		expectPreservedData(sourceAfterReopen, sourceBefore);
		expect(sortedGrants(sourceAfterReopen.sandbox)).toEqual([
			"sendMessage",
			"writeState",
		]);
		expect(sortedGrants(sourceAfterReopen.host)).toEqual([
			"sendMessage",
			"writeState",
		]);

		const exportRes = await fetch(
			`${reopenedUrl}/api/stories/${sourceId}/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const packBytes = new Uint8Array(await exportRes.arrayBuffer());

		// 同库导入为新故事：数据保留，新故事不应继承两项授权。
		const sameImportRes = await fetch(
			`${reopenedUrl}/api/stories/from-pack?title=${encodeURIComponent("同库新故事_MIGRATE")}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/zip" },
				body: packBytes,
			},
		);
		expect(sameImportRes.status).toBe(201);
		const sameImport = (await sameImportRes.json()) as ImportStoryPackResult;
		const sameId = sameImport.story.id;

		const sameSnapshot = await readStorySnapshot(reopenedUrl, sameId);
		expect(sameSnapshot.headNodeId).not.toBe(sourceNodeId);
		expectPreservedData(sameSnapshot, sourceBefore);
		expect(sameSnapshot.checkpointNodeIds).toEqual([sameSnapshot.headNodeId]);
		expect.soft(sameSnapshot.sandbox.grantedCapabilities).toEqual([]);
		expect.soft(sameSnapshot.host.grantedCapabilities).toEqual([]);

		// 新故事可逐项重新开启授权。
		const sameAfterSend = await grantCapability(
			reopenedUrl,
			sameId,
			"sendMessage",
			true,
		);
		expect.soft(sameAfterSend.grantedCapabilities).toEqual(["sendMessage"]);
		const sameAfterWrite = await grantCapability(
			reopenedUrl,
			sameId,
			"writeState",
			true,
		);
		expect
			.soft(sameAfterWrite.grantedCapabilities)
			.toEqual(["sendMessage", "writeState"]);

		// 原故事导出与同库导入后保持无损，授权不变。
		const sourceFinal = await readStorySnapshot(reopenedUrl, sourceId);
		expectPreservedData(sourceFinal, sourceBefore);
		expect(sortedGrants(sourceFinal.sandbox)).toEqual([
			"sendMessage",
			"writeState",
		]);

		await reopened.close();
		const reopenedAgain = await reopenServer(sourceRuntime);
		const sameReopened = await readStorySnapshot(reopenedAgain.origin, sameId);
		expectPreservedData(sameReopened, sourceBefore);
		expect
			.soft(sameReopened.sandbox.grantedCapabilities)
			.toEqual(["sendMessage", "writeState"]);
		const sourceReopenedAgain = await getJson<StorySandboxView>(
			reopenedAgain.origin,
			`/api/stories/${sourceId}/sandbox`,
		);
		expect(sortedGrants(sourceReopenedAgain)).toEqual([
			"sendMessage",
			"writeState",
		]);

		// 换库导入为新故事：数据保留，默认无授权；单独开启后重开保留。
		const freshRuntime = await startBackupTestServer();
		const freshImportRes = await fetch(
			`${freshRuntime.url}/api/stories/from-pack?title=${encodeURIComponent("换库新故事_MIGRATE")}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/zip" },
				body: packBytes,
			},
		);
		expect(freshImportRes.status).toBe(201);
		const freshImport = (await freshImportRes.json()) as ImportStoryPackResult;
		const freshId = freshImport.story.id;
		const freshSnapshot = await readStorySnapshot(freshRuntime.url, freshId);
		expectPreservedData(freshSnapshot, sourceBefore);
		expect(freshSnapshot.checkpointNodeIds).toEqual([freshSnapshot.headNodeId]);
		expect.soft(freshSnapshot.sandbox.grantedCapabilities).toEqual([]);
		expect.soft(freshSnapshot.host.grantedCapabilities).toEqual([]);

		const freshAfterWrite = await grantCapability(
			freshRuntime.url,
			freshId,
			"writeState",
			true,
		);
		expect.soft(freshAfterWrite.grantedCapabilities).toEqual(["writeState"]);
		const freshAfterSend = await grantCapability(
			freshRuntime.url,
			freshId,
			"sendMessage",
			true,
		);
		expect
			.soft([...freshAfterSend.grantedCapabilities].sort())
			.toEqual(["sendMessage", "writeState"]);

		await freshRuntime.server.close();
		const freshReopened = await reopenServer(freshRuntime);
		const freshReopenedSnapshot = await readStorySnapshot(
			freshReopened.origin,
			freshId,
		);
		expectPreservedData(freshReopenedSnapshot, sourceBefore);
		expect
			.soft([...freshReopenedSnapshot.sandbox.grantedCapabilities].sort())
			.toEqual(["sendMessage", "writeState"]);
	});
});
