import type {
	CharacterProfileListResponse,
	LoreLibraryListResponse,
	RestoreResult,
	TextTransformListResponse,
} from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { createAssetsApi } from "../src/api/assets";
import { HttpTransport } from "../src/api/http";
import {
	CharacterProfilesStudio,
	LoreLibrariesStudio,
	PromptPresetStudio,
	STUDIO_RESOURCE_KEYS,
	StudioDepsContext,
	TextTransformsStudio,
} from "../src/features/studios";
import { createComposerStore } from "../src/lib/composer-store";
import { createResourceStore } from "../src/lib/resource-store";
import { ToastProvider } from "../src/lib/toast";
import { NextQuickReplyBar } from "../src/shell/NextQuickReplyBar";
import { NextSettingsBackupSection } from "../src/shell/NextSettingsBackupSection";
import {
	isStScriptOrSlashCommand,
	routeQuickReplyMessage,
} from "../src/shell/quick-reply-router";
import { NEXT_TESTIDS } from "../src/shell/testids";

afterEach(() => {
	vi.restoreAllMocks();
});

const QUICK_REPLY_SCRIPTS = [
	"/setvar x=1",
	"/getvar x",
	"/echo 本地回显",
	"/popup 本地提示",
	"/input 草稿内容",
	"/let x=1",
	"/var x=1",
	"/if x=1 {/echo yes}",
	"/while x=1 {/echo yes}",
	"/getwi name",
	"/setwi name value",
	"/genraw text",
	"/run check",
	"/echo one | /echo two",
];

function quickReplyPayload(messages: readonly string[]) {
	return {
		sets: [
			{
				id: "set-1",
				name: "指令集",
				scope: "global" as const,
				scopeId: null,
				description: "",
				enabled: true,
				items: messages.map((message, index) => ({
					id: `item-${index}`,
					label: `指令 ${index}`,
					message,
					order: index,
				})),
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	};
}

function renderQuickReplies(messages: readonly string[]) {
	vi.spyOn(api, "listQuickReplies").mockResolvedValue(
		quickReplyPayload(messages),
	);
	const onSend = vi.fn();
	const onQueue = vi.fn();
	const composerStore = createComposerStore({ storage: null });
	render(
		<ToastProvider>
			<NextQuickReplyBar
				storyId="story-1"
				generating={false}
				composerStore={composerStore}
				onSend={onSend}
				onQueue={onQueue}
			/>
		</ToastProvider>,
	);
	return { onSend, onQueue, composerStore };
}

describe("Stage 3 快捷指令防误发", () => {
	it("全部 STScript 与管道快捷指令都不会进入 sendMessage 或待发队列", async () => {
		const { onSend, onQueue } = renderQuickReplies(QUICK_REPLY_SCRIPTS);
		await screen.findByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-0`);
		for (let index = 0; index < QUICK_REPLY_SCRIPTS.length; index += 1) {
			fireEvent.click(
				screen.getByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-${index}`),
			);
		}
		await waitFor(() => {
			expect(screen.getByText(/STScript 指令「\/run」/)).toBeTruthy();
		});
		expect(screen.getAllByText(/已拦截/)).toHaveLength(3);
		expect(onSend).not.toHaveBeenCalled();
		expect(onQueue).not.toHaveBeenCalled();
		expect(
			screen.getByTestId(NEXT_TESTIDS.quickReplyPopup).textContent,
		).toContain("本地提示");
	});

	it("普通文本仍真实发送，生成中普通文本进入待发队列", async () => {
		const { onSend, onQueue, composerStore } = renderQuickReplies(["继续描写"]);
		await screen.findByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-0`);
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.quickReplyChipPrefix}item-0`),
		);
		expect(onSend).toHaveBeenCalledExactlyOnceWith("继续描写");
		expect(onQueue).not.toHaveBeenCalled();
		expect(composerStore.getSnapshot().text).toBe("");
	});

	it("指令边界仅覆盖已知命令与管道，RP 斜杠正文保持可发送", async () => {
		const deps = {
			sendOrQueueText: vi.fn(),
			insertDraft: vi.fn(),
			setDraftText: vi.fn(),
			onToast: vi.fn(),
			onPopup: vi.fn(),
		};
		for (const command of [
			"/setvar",
			"/getvar",
			"/echo",
			"/popup",
			"/input",
			"/let",
			"/var",
			"/if",
			"/while",
			"/getwi",
			"/setwi",
			"/genraw",
			"/run",
		]) {
			expect(isStScriptOrSlashCommand(`${command} 测试`)).toBe(true);
		}
		expect(isStScriptOrSlashCommand("/setvar x=1 | /echo 完成")).toBe(true);
		expect(isStScriptOrSlashCommand('/echo "a | b"')).toBe(true);
		expect(isStScriptOrSlashCommand('他说 "a | b"')).toBe(false);
		for (const text of ["/me 推开门", "/say 你来了", "普通正文"]) {
			expect(isStScriptOrSlashCommand(text)).toBe(false);
			await routeQuickReplyMessage(text, deps);
		}
		expect(deps.sendOrQueueText.mock.calls).toEqual([
			["/me 推开门"],
			["/say 你来了"],
			["普通正文"],
		]);
		await routeQuickReplyMessage("/setvar x=1 | /echo 完成", deps);
		expect(deps.sendOrQueueText).toHaveBeenCalledTimes(3);
		expect(deps.onToast).toHaveBeenCalledWith(
			expect.stringContaining("未发送给模型"),
		);
	});

	it("活跃沙箱收到完整 STScript，普通文本不会转发沙箱", async () => {
		const triggerSandboxSlash = vi.fn().mockResolvedValue({
			ok: true,
			handledBySandbox: true,
			value: "变量已设置",
		});
		const deps = {
			sendOrQueueText: vi.fn(),
			insertDraft: vi.fn(),
			setDraftText: vi.fn(),
			onToast: vi.fn(),
			onPopup: vi.fn(),
			triggerSandboxSlash,
		};
		await routeQuickReplyMessage("/setvar x=1", deps);
		expect(triggerSandboxSlash).toHaveBeenCalledExactlyOnceWith("/setvar x=1");
		await routeQuickReplyMessage("继续描写", deps);
		expect(triggerSandboxSlash).toHaveBeenCalledTimes(1);
		expect(deps.sendOrQueueText).toHaveBeenCalledExactlyOnceWith("继续描写");
	});
});

const RESTORE_RESULT: RestoreResult = {
	kind: "full",
	schemaVersion: 1,
	restoredStoriesCount: 2,
	restoredMediaFiles: 3,
	ok: true,
	preRestoreSafetyPath: ".dramaticer/safety/pre-restore.zip",
};

describe("Stage 3 备份恢复", () => {
	it("选择文件不调用恢复接口，取消确认也不调用", () => {
		const restoreSpy = vi.spyOn(api, "restoreBackup");
		render(
			<ToastProvider>
				<NextSettingsBackupSection
					backup={null}
					onRestored={vi.fn()}
					onError={vi.fn()}
				/>
			</ToastProvider>,
		);
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.restoreBackupFileInput), {
			target: { files: [new File(["backup"], "backup.zip")] },
		});
		expect(
			screen.getByRole("alertdialog", { name: "确认恢复数据库备份" }),
		).toBeTruthy();
		expect(restoreSpy).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.restoreBackupCancelBtn));
		expect(restoreSpy).not.toHaveBeenCalled();
	});

	it("确认后真实调用 restoreBackup 并刷新状态，连续点击只提交一次", async () => {
		const restoreSpy = vi
			.spyOn(api, "restoreBackup")
			.mockResolvedValue(RESTORE_RESULT);
		const onRestored = vi.fn();
		render(
			<ToastProvider>
				<NextSettingsBackupSection
					backup={null}
					onRestored={onRestored}
					onError={vi.fn()}
				/>
			</ToastProvider>,
		);
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.restoreBackupFileInput), {
			target: { files: [new File(["backup"], "backup.zip")] },
		});
		const confirm = screen.getByTestId(NEXT_TESTIDS.restoreBackupConfirmBtn);
		fireEvent.click(confirm);
		fireEvent.click(confirm);
		await waitFor(() =>
			expect(onRestored).toHaveBeenCalledWith(RESTORE_RESULT),
		);
		expect(restoreSpy).toHaveBeenCalledTimes(1);
		expect(restoreSpy.mock.calls[0]?.[0]).toBeInstanceOf(Uint8Array);
		expect(
			screen.getByTestId(NEXT_TESTIDS.restoreBackupStatus).textContent,
		).toContain("共恢复 2 个故事、3 个媒体文件");
	});

	it("恢复失败保留确认面板并允许重试", async () => {
		const restoreSpy = vi
			.spyOn(api, "restoreBackup")
			.mockRejectedValueOnce(new Error("备份损坏"))
			.mockResolvedValueOnce(RESTORE_RESULT);
		const onRestored = vi.fn();
		render(
			<ToastProvider>
				<NextSettingsBackupSection
					backup={null}
					onRestored={onRestored}
					onError={vi.fn()}
				/>
			</ToastProvider>,
		);
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.restoreBackupFileInput), {
			target: { files: [new File(["backup"], "backup.zip")] },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.restoreBackupConfirmBtn));
		await waitFor(() => {
			expect(
				screen.getByTestId(NEXT_TESTIDS.restoreBackupStatus).textContent,
			).toContain("备份损坏");
		});
		expect(onRestored).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.restoreBackupConfirmBtn));
		await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
		expect(restoreSpy).toHaveBeenCalledTimes(2);
	});
});

function createStudioDeps() {
	const store = createResourceStore({ defaultStaleTimeMs: 60_000 });
	const assetsApi = createAssetsApi(new HttpTransport());
	const preset = {
		id: "preset-1",
		name: "测试预设",
		isDefault: false,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		summary: {
			sizeBytes: 1,
			promptCount: 1,
			enabledPromptCount: 1,
			regexCount: 0,
			temperature: 0.7,
			maxTokens: 1024,
		},
	};
	const rawJson = JSON.stringify({
		name: "测试预设",
		prompts: [
			{ identifier: "main", name: "主提示词", role: "system", content: "写作" },
		],
	});
	store.seed(STUDIO_RESOURCE_KEYS.presets, { presets: [preset] });
	store.seed(STUDIO_RESOURCE_KEYS.loreLibraries, {
		libraries: [
			{
				id: "lore-1",
				name: "测试设定库",
				description: "设定",
				entries: [],
				ext: {},
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	});
	store.seed(STUDIO_RESOURCE_KEYS.textTransforms, {
		transforms: [
			{
				id: "transform-1",
				name: "测试正则",
				findRegex: "x",
				replaceString: "y",
				trimStrings: [],
				placement: ["display"],
				disabled: false,
				displayOnly: true,
				promptOnly: false,
				minDepth: null,
				maxDepth: null,
				macroMode: 0,
				sortOrder: 0,
				ext: {},
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	});
	store.seed(STUDIO_RESOURCE_KEYS.profiles, {
		total: 1,
		profiles: [
			{
				id: "profile-1",
				name: "测试角色",
				avatarMediaId: null,
				sourceBlobId: null,
				format: "dramaticer",
				payloadJson: "{}",
				ext: {},
				tags: [],
				folder: null,
				favorite: false,
				creatorNotes: "",
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			},
		],
	});
	vi.spyOn(assetsApi, "listStories").mockResolvedValue([]);
	vi.spyOn(assetsApi, "listPresets").mockResolvedValue({ presets: [preset] });
	vi.spyOn(assetsApi, "listLoreLibraries").mockResolvedValue({
		libraries:
			store.getEntry<LoreLibraryListResponse>(
				STUDIO_RESOURCE_KEYS.loreLibraries,
			).data?.libraries ?? [],
	});
	vi.spyOn(assetsApi, "listTextTransforms").mockResolvedValue({
		transforms:
			store.getEntry<TextTransformListResponse>(
				STUDIO_RESOURCE_KEYS.textTransforms,
			).data?.transforms ?? [],
	});
	vi.spyOn(assetsApi, "listCharacterProfiles").mockResolvedValue({
		total: 1,
		profiles:
			store.getEntry<CharacterProfileListResponse>(
				STUDIO_RESOURCE_KEYS.profiles,
			).data?.profiles ?? [],
	});
	vi.spyOn(assetsApi, "getPreset").mockResolvedValue({ ...preset, rawJson });
	vi.spyOn(assetsApi, "deletePreset").mockResolvedValue({ deleted: true });
	vi.spyOn(assetsApi, "deleteLoreLibrary").mockResolvedValue({ deleted: true });
	vi.spyOn(assetsApi, "deleteTextTransform").mockResolvedValue({
		deleted: true,
	});
	vi.spyOn(assetsApi, "deleteCharacterProfile").mockResolvedValue({
		deleted: true,
	});
	return { api: assetsApi, store };
}

const STUDIO_CASES: readonly {
	name: string;
	Component: ComponentType;
	importId: string;
	deleteId: string;
	confirmId: string;
	cancelId: string;
	selectText: string;
	deleteSpy:
		| "deletePreset"
		| "deleteLoreLibrary"
		| "deleteTextTransform"
		| "deleteCharacterProfile";
}[] = [
	{
		name: "预设",
		Component: PromptPresetStudio,
		importId: NEXT_TESTIDS.studioPresetsImportInput,
		deleteId: NEXT_TESTIDS.studioPresetsDeleteBtn,
		confirmId: NEXT_TESTIDS.studioPresetsDeleteConfirm,
		cancelId: NEXT_TESTIDS.studioPresetsDeleteCancel,
		selectText: "测试预设",
		deleteSpy: "deletePreset",
	},
	{
		name: "世界书",
		Component: LoreLibrariesStudio,
		importId: NEXT_TESTIDS.studioLoreImportInput,
		deleteId: NEXT_TESTIDS.studioLoreDeleteBtn,
		confirmId: NEXT_TESTIDS.studioLoreDeleteConfirm,
		cancelId: NEXT_TESTIDS.studioLoreDeleteCancel,
		selectText: "测试设定库",
		deleteSpy: "deleteLoreLibrary",
	},
	{
		name: "正则",
		Component: TextTransformsStudio,
		importId: NEXT_TESTIDS.studioTransformsImportInput,
		deleteId: NEXT_TESTIDS.studioTransformsDeleteBtn,
		confirmId: NEXT_TESTIDS.studioTransformsDeleteConfirm,
		cancelId: NEXT_TESTIDS.studioTransformsDeleteCancel,
		selectText: "测试正则",
		deleteSpy: "deleteTextTransform",
	},
	{
		name: "角色卡",
		Component: CharacterProfilesStudio,
		importId: NEXT_TESTIDS.studioProfilesImportInput,
		deleteId: NEXT_TESTIDS.studioProfilesDeleteBtn,
		confirmId: NEXT_TESTIDS.studioProfilesDeleteConfirm,
		cancelId: NEXT_TESTIDS.studioProfilesDeleteCancel,
		selectText: "测试角色",
		deleteSpy: "deleteCharacterProfile",
	},
];

describe("Stage 3 四大资产工坊", () => {
	it.each(STUDIO_CASES)("$name 有导入入口且删除必须二次确认", async (entry) => {
		const deps = createStudioDeps();
		const deleteSpy = vi.spyOn(deps.api, entry.deleteSpy);
		render(
			<StudioDepsContext.Provider value={deps}>
				<MemoryRouter>
					<entry.Component />
				</MemoryRouter>
			</StudioDepsContext.Provider>,
		);
		expect(screen.getByTestId(entry.importId)).toBeTruthy();
		fireEvent.click(await screen.findByText(entry.selectText));
		const trigger = await screen.findByTestId(entry.deleteId);
		fireEvent.click(trigger);
		expect(deleteSpy).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId(entry.cancelId));
		expect(deleteSpy).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId(entry.deleteId));
		fireEvent.click(screen.getByTestId(entry.confirmId));
		await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(1));
	});
});
