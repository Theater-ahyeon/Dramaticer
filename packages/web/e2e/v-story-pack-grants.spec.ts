import { readFileSync } from "node:fs";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { login } from "./helpers";

const CARD_NAME = "故事包定向合成卡";
const CHECKPOINT_LABEL = "故事包定向书签";
const PRESET_NAME = "故事包定向预设";
const LOCAL_KEY = "synthetic.local";
const LOCAL_VALUE = "故事包本地存储_MIGRATE";
const SESSION_KEY = "synthetic.session";
const SESSION_VALUE = "故事包会话存储_MIGRATE";
const RENDERER_ID = "portable-status";
const HELPER_SCRIPT_ID = "helper-res-1";
const HELPER_SCRIPT_NAME = "合成脚本资源";

const PORTABLE_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: CARD_NAME,
		description: "故事包定向验证用合成卡。",
		first_mes: "雾港钟声响起，故事包定向验证开场。",
		extensions: {
			dramaticer: {
				plugins: [
					{
						format: "dramaticer.plugin",
						formatVersion: 1,
						name: "portable-status.card-ui",
						version: "1.0.0",
						kind: "floor-renderer",
						payload: {
							id: RENDERER_ID,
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
};

const PRESET_JSON = JSON.stringify({
	name: PRESET_NAME,
	prompts: [
		{
			identifier: "migrate-voice",
			name: "迁移语气",
			content: "故事包定向预设条目_MIGRATE",
			role: "system",
			enabled: true,
		},
	],
	prompt_order: [
		{
			character_id: 100001,
			order: [{ identifier: "migrate-voice", enabled: true }],
		},
	],
});

interface Snapshot {
	readonly pathRaws: readonly string[];
	readonly cardName: string | null;
	readonly checkpointLabels: readonly string[];
	readonly presetName: string | null;
	readonly entries: readonly Record<string, unknown>[];
	readonly local: Readonly<Record<string, string>>;
	readonly session: Readonly<Record<string, string>>;
	readonly rendererIds: readonly string[];
	readonly helperScript: {
		readonly id: string;
		readonly name: string;
	} | null;
	readonly grants: readonly string[];
	readonly hostGrants: readonly string[];
}

async function getJson<T>(page: Page, path: string): Promise<T> {
	const response = await page.request.get(path);
	expect(response.ok(), path).toBeTruthy();
	return (await response.json()) as T;
}

async function readSnapshot(page: Page, storyId: string): Promise<Snapshot> {
	const path = await getJson<{
		readonly nodes: readonly { readonly raw: string }[];
	}>(page, `/api/stories/${storyId}/path`);
	const card = await getJson<{
		readonly card: { readonly name?: string } | null;
	}>(page, `/api/stories/${storyId}/card`);
	const checkpoints = await getJson<{
		readonly checkpoints: Readonly<Record<string, { readonly label?: string }>>;
	}>(page, `/api/stories/${storyId}/checkpoints`);
	const writing = await getJson<{
		readonly preset?: { readonly name?: string } | null;
		readonly entries: readonly Record<string, unknown>[];
	}>(page, `/api/stories/${storyId}/writing`);
	const storage = await getJson<{
		readonly local: Readonly<Record<string, string>>;
		readonly session: Readonly<Record<string, string>>;
	}>(page, `/api/stories/${storyId}/sandbox/storage`);
	const sandbox = await getJson<{
		readonly renderers: readonly { readonly id: string }[];
		readonly grantedCapabilities: readonly string[];
	}>(page, `/api/stories/${storyId}/sandbox`);
	const host = await getJson<{
		readonly inlineScripts: readonly {
			readonly id: string;
			readonly name: string;
		}[];
		readonly storyAssets: readonly {
			readonly id: string;
			readonly name: string;
		}[];
		readonly grantedCapabilities: readonly string[];
	}>(page, `/api/stories/${storyId}/sandbox/host`);
	const inline = host.inlineScripts.find(
		(item) => item.id === HELPER_SCRIPT_ID,
	);
	const asset = host.storyAssets.find((item) => item.id === HELPER_SCRIPT_ID);
	const helper = inline ?? asset ?? null;
	return {
		pathRaws: path.nodes.map((node) => node.raw),
		cardName: card.card?.name ?? null,
		checkpointLabels: Object.values(checkpoints.checkpoints)
			.map((checkpoint) => checkpoint.label)
			.filter((label): label is string => typeof label === "string"),
		presetName: writing.preset?.name ?? null,
		entries: writing.entries.map((entry) =>
			Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "id")),
		),
		local: storage.local,
		session: storage.session,
		rendererIds: sandbox.renderers.map((renderer) => renderer.id),
		helperScript: helper === null ? null : { id: helper.id, name: helper.name },
		grants: [...sandbox.grantedCapabilities].sort(),
		hostGrants: [...host.grantedCapabilities].sort(),
	};
}

async function openPermissionsUi(
	page: Page,
	storyId: string,
): Promise<{
	readonly writeBox: Locator;
	readonly sendBox: Locator;
}> {
	await page.goto(`/stories/${storyId}/inspector`);
	const diagnostics = page.getByTestId(NEXT_TESTIDS.workbenchDiagnosticsCard);
	await expect(diagnostics).toBeVisible();
	const fullCompat = page.getByTestId(
		`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}st-full-compat`,
	);
	await expect(fullCompat).toBeVisible();
	if ((await fullCompat.getAttribute("aria-pressed")) !== "true") {
		const profileResponse = page.waitForResponse(
			(response) =>
				response
					.url()
					.endsWith(`/api/stories/${storyId}/diagnostics/profile`) &&
				response.request().method() === "PUT",
		);
		await fullCompat.click();
		expect((await profileResponse).ok()).toBeTruthy();
	}
	await expect(fullCompat).toHaveAttribute("aria-pressed", "true");
	const permissions = page.getByRole("region", { name: "原卡权限" });
	await expect(permissions).toBeVisible();
	const writeBox = permissions.getByLabel("修改角色状态与变量");
	const sendBox = permissions.getByLabel("代发对话消息");
	await expect(writeBox).toBeVisible();
	await expect(sendBox).toBeVisible();
	return { writeBox, sendBox };
}

async function grantPermission(
	page: Page,
	storyId: string,
	box: Locator,
): Promise<void> {
	const responsePromise = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/capabilities`) &&
			response.request().method() === "POST",
	);
	await box.click();
	expect((await responsePromise).ok()).toBeTruthy();
	await expect(box).toBeChecked();
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("故事包经书架导出导入保留脚本、书签与数据，新故事需重新授权，原故事重开保留授权", async ({
	page,
}, testInfo) => {
	const project = testInfo.project.name;
	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	const importCardResponsePromise = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/stories/from-card") &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: "story-pack-source.json",
		mimeType: "application/json",
		buffer: Buffer.from(JSON.stringify(PORTABLE_CARD), "utf8"),
	});
	const importCardResponse = await importCardResponsePromise;
	expect(importCardResponse.status()).toBe(201);
	const importedCard = (await importCardResponse.json()) as {
		readonly story: { readonly id: string };
	};
	const sourceId = importedCard.story.id;
	await page.waitForURL(new RegExp(`/stories/${sourceId}/play`));
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 用当前故事接口准备书签、存储与预设；授权必须走检视器 UI。
	const sourcePath = await getJson<{
		readonly nodes: readonly { readonly id: string }[];
	}>(page, `/api/stories/${sourceId}/path`);
	const headNodeId = sourcePath.nodes.at(-1)?.id;
	if (headNodeId === undefined) throw new Error("来源故事缺少头节点");
	const checkpoint = await page.request.put(
		`/api/stories/${sourceId}/checkpoints`,
		{ data: { nodeId: headNodeId, label: CHECKPOINT_LABEL } },
	);
	expect(checkpoint.ok()).toBeTruthy();
	for (const [scope, key, value] of [
		["local", LOCAL_KEY, LOCAL_VALUE],
		["session", SESSION_KEY, SESSION_VALUE],
	] as const) {
		const stored = await page.request.post(
			`/api/stories/${sourceId}/sandbox/storage`,
			{ data: { op: "set", scope, key, value } },
		);
		expect(stored.ok()).toBeTruthy();
	}
	const presetResponse = await page.request.post(
		`/api/stories/${sourceId}/writing/preset`,
		{ data: { name: PRESET_NAME, preset: PRESET_JSON } },
	);
	expect(presetResponse.ok()).toBeTruthy();

	const sourcePermissions = await openPermissionsUi(page, sourceId);
	await expect(sourcePermissions.writeBox).not.toBeChecked();
	await expect(sourcePermissions.sendBox).not.toBeChecked();
	await grantPermission(page, sourceId, sourcePermissions.writeBox);
	await grantPermission(page, sourceId, sourcePermissions.sendBox);
	await expect(sourcePermissions.writeBox).toBeChecked();
	await expect(sourcePermissions.sendBox).toBeChecked();

	// 同一故事重开（刷新页面）仍保持原授权选择。
	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const reopenedSourcePermissions = await openPermissionsUi(page, sourceId);
	await expect(reopenedSourcePermissions.writeBox).toBeChecked();
	await expect(reopenedSourcePermissions.sendBox).toBeChecked();
	const sourceSnapshot = await readSnapshot(page, sourceId);
	expect(sourceSnapshot.cardName).toBe(CARD_NAME);
	expect(sourceSnapshot.checkpointLabels).toEqual([CHECKPOINT_LABEL]);
	expect(sourceSnapshot.presetName).toBe(PRESET_NAME);
	expect(sourceSnapshot.entries.length).toBeGreaterThan(0);
	expect(sourceSnapshot.local[LOCAL_KEY]).toBe(LOCAL_VALUE);
	expect(sourceSnapshot.session[SESSION_KEY]).toBe(SESSION_VALUE);
	expect(sourceSnapshot.rendererIds).toContain(RENDERER_ID);
	expect(sourceSnapshot.helperScript).toEqual({
		id: HELPER_SCRIPT_ID,
		name: HELPER_SCRIPT_NAME,
	});
	expect(sourceSnapshot.grants).toEqual(["sendMessage", "writeState"]);
	expect(sourceSnapshot.hostGrants).toEqual(["sendMessage", "writeState"]);

	// 真实书架菜单导出故事包，再通过书架文件输入导入。
	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	const sourceCard = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryCardPrefix}${sourceId}`,
	);
	await expect(sourceCard).toBeVisible();
	await page
		.getByTestId(`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${sourceId}`)
		.click();
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.shelfStoryExportMenuPrefix}${sourceId}`),
	).toBeVisible();
	const downloadPromise = page.waitForEvent("download");
	await page
		.getByTestId(`${NEXT_TESTIDS.shelfStoryExportZipPrefix}${sourceId}`)
		.click();
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/\.dramaticer\.zip$/);
	const packPath = await download.path();
	if (packPath === null) throw new Error("故事包下载没有生成临时文件");
	const packBytes = readFileSync(packPath);

	const importPackResponsePromise = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/stories/from-pack") &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: `${project}-roundtrip.dramaticer.zip`,
		mimeType: "application/zip",
		buffer: packBytes,
	});
	const importPackResponse = await importPackResponsePromise;
	expect(importPackResponse.status()).toBe(201);
	const importedPack = (await importPackResponse.json()) as {
		readonly story: { readonly id: string };
	};
	const importedId = importedPack.story.id;
	expect(importedId).not.toBe(sourceId);
	await page.waitForURL(new RegExp(`/stories/${importedId}/play`));
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByText("已导入故事包")).toBeVisible({
		timeout: 15_000,
	});

	// 新故事保留脚本、书签与数据，但授权为空。
	const importedSnapshot = await readSnapshot(page, importedId);
	expect(importedSnapshot.pathRaws).toEqual(sourceSnapshot.pathRaws);
	expect(importedSnapshot.cardName).toBe(sourceSnapshot.cardName);
	expect(importedSnapshot.checkpointLabels).toEqual(
		sourceSnapshot.checkpointLabels,
	);
	expect(importedSnapshot.presetName).toBe(sourceSnapshot.presetName);
	expect(importedSnapshot.entries).toEqual(sourceSnapshot.entries);
	expect(importedSnapshot.local).toEqual(sourceSnapshot.local);
	expect(importedSnapshot.session).toEqual(sourceSnapshot.session);
	expect(importedSnapshot.rendererIds).toEqual(sourceSnapshot.rendererIds);
	expect(importedSnapshot.helperScript).toEqual(sourceSnapshot.helperScript);
	expect(importedSnapshot.grants).toEqual([]);
	expect(importedSnapshot.hostGrants).toEqual([]);

	// 新故事在检视器里只有玩家重新勾选后才获得权限。
	const importedPermissions = await openPermissionsUi(page, importedId);
	await expect(importedPermissions.writeBox).not.toBeChecked();
	await expect(importedPermissions.sendBox).not.toBeChecked();
	for (const label of [
		"修改或新增对话楼层",
		"修改世界书设定",
		"后台静默调用模型",
	]) {
		await expect(
			page.getByRole("region", { name: "原卡权限" }).getByLabel(label),
		).not.toBeChecked();
	}
	await grantPermission(page, importedId, importedPermissions.writeBox);
	await expect(importedPermissions.writeBox).toBeChecked();
	await expect(importedPermissions.sendBox).not.toBeChecked();
	const importedGrants = await getJson<{
		readonly grantedCapabilities: readonly string[];
	}>(page, `/api/stories/${importedId}/sandbox`);
	expect(importedGrants.grantedCapabilities).toEqual(["writeState"]);

	// 新故事重开后也保持玩家刚才的选择；来源故事授权不受导出影响。
	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const reopenedImported = await openPermissionsUi(page, importedId);
	await expect(reopenedImported.writeBox).toBeChecked();
	await expect(reopenedImported.sendBox).not.toBeChecked();
	const sourceAfterImport = await readSnapshot(page, sourceId);
	expect(sourceAfterImport.grants).toEqual(["sendMessage", "writeState"]);
	expect(sourceAfterImport.hostGrants).toEqual(["sendMessage", "writeState"]);
});
