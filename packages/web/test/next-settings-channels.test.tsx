import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ChannelsUpdateRequest, ChannelsView } from "@dramaticer/protocol";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api";
import { OverlayStackProvider } from "../src/lib/overlay-stack";
import { ToastProvider } from "../src/lib/toast";
import {
	NextOnboardingWizard,
	isOnboardingNeeded,
} from "../src/shell/NextOnboardingWizard";
import { NextSettingsChannelsSection } from "../src/shell/NextSettingsChannelsSection";
import { NextSettingsView } from "../src/shell/NextSettingsView";
import {
	CHANNEL_PROVIDER_TEMPLATES,
	classifyProbeDiagnostic,
} from "../src/shell/channels-helpers";
import { NextShellProvider } from "../src/shell/next-context";
import { NEXT_TESTIDS } from "../src/shell/testids";

const EMPTY_CHANNELS: ChannelsView = {
	channels: [],
	models: [],
	embeddings: [],
	reranker: null,
	roles: { writer: null, settler: null, planner: null, judge: null },
	configuredRoles: {},
	warnings: [],
};

const SEEDED_CHANNELS: ChannelsView = {
	channels: [
		{
			id: "deepseek",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:4101/v1",
			apiKeyEnv: "DRAMATICER_KEY_DEEPSEEK",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1000,
			timeoutMs: 300_000,
			cacheRetention: "short",
			autoContinueOnTruncation: false,
		},
	],
	models: [
		{
			alias: "main",
			id: "deepseek-chat",
			contextWindow: 131_072,
			maxTokens: 8_192,
			reasoning: false,
			enabled: true,
			channels: ["deepseek"],
			probe: null,
			fallback: null,
		},
		{
			alias: "background",
			id: "deepseek-chat",
			contextWindow: 131_072,
			maxTokens: 4_096,
			reasoning: false,
			enabled: true,
			channels: ["deepseek"],
			probe: null,
			fallback: null,
		},
	],
	embeddings: [],
	reranker: null,
	roles: {
		writer: "main",
		settler: "background",
		planner: "background",
		judge: "background",
	},
	configuredRoles: {
		writer: "main",
		settler: "background",
		planner: "background",
		judge: "background",
	},
	warnings: [],
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("W0-M1 渠道管理 CRUD、模型拉取与首次运行引导向导", () => {
	it("NextSettingsView 彻底移除 AudioBgmStudio 且挂载模型渠道管理区块", () => {
		const settingsSrc = readFileSync(
			resolve(import.meta.dirname, "../src/shell/NextSettingsView.tsx"),
			"utf8",
		);
		expect(settingsSrc).not.toContain("AudioBgmStudio");
		expect(settingsSrc).not.toContain("audio-bgm");
		expect(settingsSrc).toContain("NextSettingsChannelsSection");

		const html = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<ToastProvider>
					<NextShellProvider active={false}>
						<NextSettingsView />
					</NextShellProvider>
				</ToastProvider>
			</MemoryRouter>,
		);
		expect(html).toContain(`data-testid="${NEXT_TESTIDS.settingsGroupModels}"`);
		expect(html).not.toContain("AudioBgmStudio");
		expect(html).not.toContain("语音与 BGM 工坊");
	});

	it("支持新增渠道、保存密钥（不回显）、拉取并筛选模型、调整回落顺序、保存配置与连通测试", async () => {
		const saveKeySpy = vi
			.spyOn(api, "saveChannelKey")
			.mockResolvedValue(undefined);
		const listModelsSpy = vi
			.spyOn(api, "listChannelModels")
			.mockResolvedValue(["gpt-4o", "gpt-4o-mini", "deepseek-chat"]);
		const updateChannelsSpy = vi
			.spyOn(api, "updateChannels")
			.mockImplementation(async (req: ChannelsUpdateRequest) => ({
				channels: Object.entries(req.channels).map(([id, ch]) => ({
					id,
					api: ch.api,
					baseUrl: ch.baseUrl,
					apiKeyEnv: ch.apiKeyEnv || null,
					apiKeySet: true,
					requestsPerMinute: ch.requestsPerMinute,
					maxRetries: ch.maxRetries,
					retryBaseDelayMs: ch.retryBaseDelayMs,
					timeoutMs: ch.timeoutMs,
					cacheRetention: ch.cacheRetention ?? "short",
					autoContinueOnTruncation: ch.autoContinueOnTruncation === true,
				})),
				models: Object.entries(req.models).map(([alias, m]) => ({
					alias,
					id: m.id,
					contextWindow: m.contextWindow,
					maxTokens: m.maxTokens,
					reasoning: m.reasoning,
					enabled: m.enabled,
					channels: m.channels,
					probe: null,
					fallback: null,
				})),
				embeddings: [],
				reranker: null,
				roles: {
					writer: req.roles.writer ?? "main",
					settler: req.roles.settler ?? "background",
					planner: req.roles.planner ?? "background",
					judge: req.roles.judge ?? "background",
				},
				configuredRoles: req.roles,
				warnings: [],
			}));
		const probeSpy = vi.spyOn(api, "probeChannel").mockResolvedValue({
			alias: "main",
			channel: "openai",
			probe: {
				probedAt: "2026-12-13T00:00:00Z",
				channel: "openai",
				modelId: "gpt-4o",
				streaming: "streaming",
				functionCalling: "supported",
				thinking: "unsupported",
				prefill: "supported",
				usage: "supported",
				cacheStats: "unsupported",
				structuredOutput: "function-call",
				notes: ["正文增量 4 个"],
			},
		});
		vi.spyOn(api, "getChannels").mockResolvedValue(SEEDED_CHANNELS);

		const onChannelsChange = vi.fn();
		const { container } = render(
			<ToastProvider>
				<NextSettingsChannelsSection
					channels={SEEDED_CHANNELS}
					onChannelsChange={onChannelsChange}
				/>
			</ToastProvider>,
		);

		// 1. 添加 OpenAI 渠道
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.channelsTemplateSelect), {
			target: { value: "openai" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.channelsAddBtn));
		expect(
			(screen.getByTestId(NEXT_TESTIDS.channelsIdInput) as HTMLInputElement)
				.value,
		).toBe("openai");

		// 2. 保存密钥并清空输入，确保不回显明文
		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.channelsKeyInput), {
			target: { value: "sk-secret-openai-999" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.channelsSaveKeyBtn));
		await waitFor(() => {
			expect(saveKeySpy).toHaveBeenCalledWith(
				"DRAMATICER_KEY_OPENAI",
				"sk-secret-openai-999",
			);
			expect(
				(screen.getByTestId(NEXT_TESTIDS.channelsKeyInput) as HTMLInputElement)
					.value,
			).toBe("");
		});
		expect(container.textContent).not.toContain("sk-secret-openai-999");
		expect(
			screen.getByTestId(NEXT_TESTIDS.channelsKeyStatus).textContent,
		).toContain("密钥已加密保存");

		// 3. 拉取远端模型并筛选选择
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.channelsFetchModelsBtn));
		const openaiTpl = CHANNEL_PROVIDER_TEMPLATES.find((t) => t.id === "openai");
		await waitFor(() => {
			expect(listModelsSpy).toHaveBeenCalledWith({
				api: "openai-completions",
				baseUrl: openaiTpl?.baseUrl,
				apiKeyEnv: "DRAMATICER_KEY_OPENAI",
			});
		});
		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.channelsModelSearchInput),
			{
				target: { value: "gpt-4o" },
			},
		);
		const picker = screen.getByTestId(
			NEXT_TESTIDS.channelsModelPicker,
		) as HTMLSelectElement;
		expect([...picker.options].map((o) => o.value)).toEqual([
			"gpt-4o",
			"gpt-4o-mini",
		]);
		fireEvent.change(picker, { target: { value: "gpt-4o" } });
		fireEvent.change(
			screen.getByTestId(NEXT_TESTIDS.channelsUtilityModelInput),
			{
				target: { value: "gpt-4o-mini" },
			},
		);

		// 4. 调整回落顺序，使 openai 排在首位
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.channelsFallbackUpPrefix}openai`),
		);

		// 5. 停用再启用，并保存配置
		const enabledToggle = screen.getByTestId(
			NEXT_TESTIDS.channelsEnabledToggle,
		) as HTMLInputElement;
		fireEvent.click(enabledToggle);
		expect(enabledToggle.checked).toBe(false);
		fireEvent.click(enabledToggle);
		expect(enabledToggle.checked).toBe(true);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.channelsSaveBtn));
		await waitFor(() => {
			expect(updateChannelsSpy).toHaveBeenCalledTimes(1);
			expect(onChannelsChange).toHaveBeenCalled();
		});
		const savedReq = updateChannelsSpy.mock.calls[0]?.[0];
		expect(savedReq?.models.main?.id).toBe("gpt-4o");
		expect(savedReq?.models.background?.id).toBe("gpt-4o-mini");
		expect(savedReq?.models.main?.channels).toEqual(["openai", "deepseek"]);

		// 6. 连通测试
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.channelsProbeBtn));
		await waitFor(() => {
			expect(probeSpy).toHaveBeenCalledWith({
				alias: "main",
				channel: "openai",
			});
			const probeBox = screen.getByTestId(NEXT_TESTIDS.channelsProbeResult);
			expect(probeBox.getAttribute("data-probe-kind")).toBe("ok");
			expect(probeBox.textContent).toContain("连通正常");
		});
	});

	it("连通测试诊断明确区分网络、鉴权 401/403、额度/限流 429 与流式中断", () => {
		expect(
			classifyProbeDiagnostic({
				error: new Error("密钥被拒绝（401/403），请检查密钥是否正确"),
			}).kind,
		).toBe("auth");
		expect(
			classifyProbeDiagnostic({
				error: new Error("HTTP 429 rate limit exceeded: quota exhausted"),
			}).kind,
		).toBe("quota");
		expect(
			classifyProbeDiagnostic({
				error: new Error("fetch failed: ECONNREFUSED 127.0.0.1:11434"),
			}).kind,
		).toBe("network");
		expect(
			classifyProbeDiagnostic({
				error: new Error("stream premature close interrupted"),
			}).kind,
		).toBe("stream");
		expect(
			classifyProbeDiagnostic({
				result: {
					alias: "main",
					channel: "relay",
					probe: {
						probedAt: "2026-12-13T00:00:00Z",
						channel: "relay",
						modelId: "gpt-4o",
						streaming: "buffered",
						functionCalling: "supported",
						thinking: "unsupported",
						prefill: "unsupported",
						usage: "supported",
						cacheStats: "unsupported",
						structuredOutput: "function-call",
						notes: ["假流式"],
					},
				},
			}).kind,
		).toBe("stream");
	});

	it("isOnboardingNeeded 判断逻辑与 3 步首次引导向导（可跳过体验 Demo、可完成配置）", async () => {
		expect(isOnboardingNeeded(null)).toBe(false);
		expect(isOnboardingNeeded(EMPTY_CHANNELS)).toBe(true);
		const firstSeedChannel = SEEDED_CHANNELS.channels[0];
		if (!firstSeedChannel) throw new Error("missing seeded channel");
		expect(
			isOnboardingNeeded({
				...SEEDED_CHANNELS,
				channels: [{ ...firstSeedChannel, apiKeySet: false }],
			}),
		).toBe(true);
		expect(isOnboardingNeeded(SEEDED_CHANNELS)).toBe(false);

		const saveKeySpy = vi
			.spyOn(api, "saveChannelKey")
			.mockResolvedValue(undefined);
		const listModelsSpy = vi
			.spyOn(api, "listChannelModels")
			.mockResolvedValue(["deepseek-chat", "deepseek-reasoner"]);
		const updateChannelsSpy = vi
			.spyOn(api, "updateChannels")
			.mockResolvedValue(SEEDED_CHANNELS);
		const probeSpy = vi.spyOn(api, "probeChannel").mockResolvedValue({
			alias: "main",
			channel: "deepseek",
			probe: {
				probedAt: "2026-12-13T00:00:00Z",
				channel: "deepseek",
				modelId: "deepseek-chat",
				streaming: "streaming",
				functionCalling: "supported",
				thinking: "unsupported",
				prefill: "supported",
				usage: "supported",
				cacheStats: "unsupported",
				structuredOutput: "function-call",
				notes: [],
			},
		});

		const onClose = vi.fn();
		const onComplete = vi.fn();
		const onPlayDemo = vi.fn();

		render(
			<ToastProvider>
				<OverlayStackProvider active>
					<NextOnboardingWizard
						open
						channels={EMPTY_CHANNELS}
						onClose={onClose}
						onComplete={onComplete}
						onPlayDemo={onPlayDemo}
					/>
				</OverlayStackProvider>
			</ToastProvider>,
		);

		// 可随时跳过并触发 0-LLM Demo
		expect(
			screen.getByTestId(NEXT_TESTIDS.wizardStepIndicator).textContent,
		).toContain("选择服务商");
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wizardDemoBtn));
		expect(onClose).toHaveBeenCalledTimes(1);
		expect(onPlayDemo).toHaveBeenCalledTimes(1);

		// 走完 3 步流程：Step 1 -> Step 2 -> Step 3 -> 完成
		onClose.mockClear();
		fireEvent.click(
			screen.getByTestId(`${NEXT_TESTIDS.wizardProviderPrefix}deepseek`),
		);
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wizardNextBtn));
		expect(
			screen.getByTestId(NEXT_TESTIDS.wizardStepIndicator).textContent,
		).toContain("填入 API Key 与模型");

		fireEvent.change(screen.getByTestId(NEXT_TESTIDS.wizardKeyInput), {
			target: { value: "sk-wizard-ds-1" },
		});
		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wizardFetchModelsBtn));
		await waitFor(() => {
			expect(saveKeySpy).toHaveBeenCalledWith(
				"DRAMATICER_KEY_DEEPSEEK",
				"sk-wizard-ds-1",
			);
			expect(listModelsSpy).toHaveBeenCalled();
		});

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wizardNextBtn));
		await waitFor(() => {
			expect(updateChannelsSpy).toHaveBeenCalledTimes(1);
			expect(
				screen.getByTestId(NEXT_TESTIDS.wizardStepIndicator).textContent,
			).toContain("测试连通并开始");
		});

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wizardProbeBtn));
		await waitFor(() => {
			expect(probeSpy).toHaveBeenCalledWith({
				alias: "main",
				channel: "deepseek",
			});
			expect(
				screen
					.getByTestId(NEXT_TESTIDS.wizardProbeResult)
					.getAttribute("data-probe-kind"),
			).toBe("ok");
		});

		fireEvent.click(screen.getByTestId(NEXT_TESTIDS.wizardFinishBtn));
		expect(onComplete).toHaveBeenCalledWith(SEEDED_CHANNELS);
		expect(onClose).toHaveBeenCalled();
		expect(screen.queryByTestId(NEXT_TESTIDS.wizardDialog)).not.toBeNull();
	});
});
