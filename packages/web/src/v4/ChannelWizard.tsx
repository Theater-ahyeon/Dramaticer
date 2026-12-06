import type { LlmChannelApi } from "@dramaticer/core";
import type {
	ChannelUpdateInput,
	ChannelsUpdateRequest,
	ChannelsView,
	EmbeddingUpdateInput,
	ModelUpdateInput,
} from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { api } from "../api";
import { formatFriendlyModelError } from "./model-errors";
import { TLink, errorText } from "./ui";

interface Provider {
	readonly id: string;
	readonly label: string;
	readonly api?: LlmChannelApi;
	readonly baseUrl: string;
	readonly keyHint: string;
	readonly keyless?: boolean;
}

// 除 Anthropic 原生断点走 `anthropic-messages` 外，其余供应商均走已验证的 OpenAI 兼容路径。
const PROVIDERS: readonly Provider[] = [
	{
		id: "deepseek",
		label: "DeepSeek",
		baseUrl: "https://api.deepseek.com/v1",
		keyHint: "sk-…",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		baseUrl: "https://openrouter.ai/api/v1",
		keyHint: "sk-or-…",
	},
	{
		id: "siliconflow",
		label: "硅基流动",
		baseUrl: "https://api.siliconflow.cn/v1",
		keyHint: "sk-…",
	},
	{
		id: "gemini",
		label: "Google Gemini",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		keyHint: "AIza…",
	},
	{
		id: "claude",
		label: "Anthropic Claude",
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
		keyHint: "sk-ant-…",
	},
	{
		id: "local",
		label: "本地模型（Ollama / LM Studio）",
		baseUrl: "http://127.0.0.1:11434/v1",
		keyHint: "本地服务一般可留空",
		keyless: true,
	},
	{ id: "custom", label: "其他（OpenAI 兼容）", baseUrl: "", keyHint: "" },
];

const NON_CHAT_MODEL_RE =
	/(embed|bge-|rerank|whisper|tts|audio|dall-e|imagen|flux|moderation|omni-moderation)/i;

function pickRecommendedModel(list: readonly string[]): string {
	return list.find((id) => !NON_CHAT_MODEL_RE.test(id)) ?? list[0] ?? "";
}

function nextUniqueChannelId(
	baseId: string,
	existingIds: ReadonlySet<string>,
): string {
	if (!existingIds.has(baseId)) return baseId;
	for (let n = 2; n < 100; n += 1) {
		const candidate = `${baseId}-${n}`;
		if (!existingIds.has(candidate)) return candidate;
	}
	return `${baseId}-${Date.now()}`;
}

const DEFAULT_MODEL = {
	contextWindow: 131072,
	maxTokens: 8192,
	reasoning: false,
	enabled: true,
} as const;

function envNameFor(channelId: string): string {
	return `DRAMATICER_KEY_${channelId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

function slug(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9.-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
}

/** 现有配置原样转成更新请求，向导只在上面加东西、改岗位。 */
function currentUpdate(view: ChannelsView): {
	channels: Record<string, ChannelUpdateInput>;
	models: Record<string, ModelUpdateInput>;
	embeddings: Record<string, EmbeddingUpdateInput>;
} {
	const channels: Record<string, ChannelUpdateInput> = {};
	for (const channel of view.channels) {
		channels[channel.id] = {
			api: channel.api,
			baseUrl: channel.baseUrl,
			apiKeyEnv: channel.apiKeyEnv ?? "",
			requestsPerMinute: channel.requestsPerMinute,
			maxRetries: channel.maxRetries,
			retryBaseDelayMs: channel.retryBaseDelayMs,
			timeoutMs: channel.timeoutMs,
			cacheRetention: channel.cacheRetention,
			...(channel.autoContinueOnTruncation
				? { autoContinueOnTruncation: true }
				: {}),
		};
	}
	const models: Record<string, ModelUpdateInput> = {};
	for (const model of view.models) {
		models[model.alias] = {
			id: model.id,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			reasoning: model.reasoning,
			enabled: model.enabled,
			channels: model.channels,
		};
	}
	const embeddings: Record<string, EmbeddingUpdateInput> = {};
	for (const embedding of view.embeddings) {
		embeddings[embedding.id] = {
			api: embedding.api,
			baseUrl: embedding.baseUrl,
			apiKeyEnv: embedding.apiKeyEnv ?? "",
			model: embedding.model,
			dimensions: embedding.dimensions,
			batchSize: embedding.batchSize,
			requestsPerMinute: embedding.requestsPerMinute,
			maxRetries: embedding.maxRetries,
			retryBaseDelayMs: embedding.retryBaseDelayMs,
			timeoutMs: embedding.timeoutMs,
		};
	}
	return { channels, models, embeddings };
}

type Status =
	| { readonly kind: "idle" }
	| { readonly kind: "busy"; readonly text: string }
	| {
			readonly kind: "error";
			readonly text: string;
			readonly detail?: string | null;
	  }
	| { readonly kind: "done"; readonly text: string };

/**
 * 连接向导：选供应商 → 填密钥 → 获取模型 → 选正文与后台模型 → 保存并测试。
 * 密钥写进服务端的 env 文件，配置里只保存变量名。
 */
export function ChannelWizard({
	view,
	onSaved,
}: {
	readonly view: ChannelsView;
	readonly onSaved: (view: ChannelsView) => void;
}) {
	const [providerId, setProviderId] = useState(PROVIDERS[0]?.id ?? "custom");
	const provider =
		PROVIDERS.find((item) => item.id === providerId) ??
		(PROVIDERS[PROVIDERS.length - 1] as Provider);
	const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
	const [key, setKey] = useState("");
	const [noKey, setNoKey] = useState(provider.keyless === true);
	const [savedKeyEnv, setSavedKeyEnv] = useState<string | null>(null);
	const [models, setModels] = useState<readonly string[] | null>(null);
	const [modelFilter, setModelFilter] = useState("");
	const [writer, setWriter] = useState("");
	const [background, setBackground] = useState("");
	const alreadyConfigured = view.roles.writer !== null;
	const [applyAsDefault, setApplyAsDefault] = useState(true);
	const [savedSuccess, setSavedSuccess] = useState(false);
	const [status, setStatus] = useState<Status>({ kind: "idle" });
	const busy = status.kind === "busy";

	const existing = view.channels.find(
		(channel) =>
			channel.baseUrl.replace(/\/+$/, "") === baseUrl.replace(/\/+$/, ""),
	);
	const channelId = useMemo(() => {
		if (existing !== undefined) return existing.id;
		const ids = new Set(view.channels.map((channel) => channel.id));
		return nextUniqueChannelId(providerId, ids);
	}, [existing, providerId, view.channels]);
	const envName = existing?.apiKeyEnv ?? envNameFor(channelId);
	const keyPersisted = existing?.apiKeySet === true || savedKeyEnv === envName;
	const keyReady = noKey || key.trim().length > 0 || keyPersisted;

	const filteredModels = useMemo(() => {
		if (models === null) return [];
		const q = modelFilter.trim().toLowerCase();
		if (q === "") return models;
		return models.filter((id) => id.toLowerCase().includes(q));
	}, [models, modelFilter]);

	const choose = (id: string) => {
		const next = PROVIDERS.find((item) => item.id === id);
		setProviderId(id);
		setBaseUrl(next?.baseUrl ?? "");
		setNoKey(next?.keyless === true);
		setModels(null);
		setModelFilter("");
		setWriter("");
		setBackground("");
		setSavedSuccess(false);
		setStatus({ kind: "idle" });
	};

	const fetchModels = async () => {
		setStatus({ kind: "busy", text: "正在连接…" });
		setSavedSuccess(false);
		try {
			if (!noKey && key.trim().length > 0) {
				await api.saveChannelKey(envName, key.trim());
				setSavedKeyEnv(envName);
			}
			const list = await api.listChannelModels({
				api: provider.api ?? "openai-completions",
				baseUrl: baseUrl.trim(),
				apiKeyEnv: noKey ? "" : envName,
			});
			setModels(list);
			setModelFilter("");
			setKey("");
			if (list.length === 0) {
				setStatus({
					kind: "error",
					text: "连接成功，但没有返回模型列表，请手动填写模型 ID",
				});
			} else {
				const recommended = pickRecommendedModel(list);
				setWriter((value) => value || recommended);
				setBackground((value) => value || recommended);
				setStatus({ kind: "done", text: `连接成功，共 ${list.length} 个模型` });
			}
		} catch (error) {
			const friendly = formatFriendlyModelError(errorText(error));
			setStatus({
				kind: "error",
				text: friendly.summary,
				detail: friendly.detail,
			});
		}
	};

	const save = async () => {
		const writerId = writer.trim();
		const backgroundId = background.trim() || writerId;
		if (writerId.length === 0) {
			setStatus({ kind: "error", text: "请选择或填写正文模型 ID" });
			return;
		}
		setStatus({ kind: "busy", text: "正在保存…" });
		setSavedSuccess(false);
		try {
			if (!noKey && key.trim().length > 0) {
				await api.saveChannelKey(envName, key.trim());
				setSavedKeyEnv(envName);
			}
			const base = currentUpdate(view);
			base.channels[channelId] = {
				api: provider.api ?? "openai-completions",
				baseUrl: baseUrl.trim(),
				apiKeyEnv: noKey ? "" : envName,
				requestsPerMinute: existing?.requestsPerMinute ?? 0,
				maxRetries: existing?.maxRetries ?? 2,
				retryBaseDelayMs: existing?.retryBaseDelayMs ?? 1000,
				timeoutMs: existing?.timeoutMs ?? 120000,
				cacheRetention: existing?.cacheRetention ?? "short",
				...(existing?.autoContinueOnTruncation
					? { autoContinueOnTruncation: true }
					: {}),
			};
			const aliasFor = (id: string) => `${channelId}-${slug(id)}`;
			const writerAlias = aliasFor(writerId);
			const backgroundAlias = aliasFor(backgroundId);
			for (const [alias, id] of [
				[writerAlias, writerId],
				[backgroundAlias, backgroundId],
			] as const) {
				base.models[alias] = {
					...(base.models[alias] ?? DEFAULT_MODEL),
					id,
					channels: [channelId],
				};
			}
			const nextRoles =
				!alreadyConfigured || applyAsDefault
					? {
							writer: writerAlias,
							settler: backgroundAlias,
							planner: backgroundAlias,
							judge: backgroundAlias,
						}
					: { ...view.configuredRoles };
			const request: ChannelsUpdateRequest = {
				...base,
				roles: nextRoles,
			};
			const saved = await api.updateChannels(request);
			setStatus({ kind: "busy", text: "已保存，正在测试模型连接…" });
			try {
				await api.probeChannel({ alias: writerAlias });
				setSavedSuccess(true);
				setStatus({ kind: "done", text: "已保存，测试通过，可以开始写了" });
			} catch (error) {
				const friendly = formatFriendlyModelError(errorText(error));
				setStatus({
					kind: "error",
					text: `已保存，但测试没通过：${friendly.summary}`,
					detail: friendly.detail,
				});
			}
			setKey("");
			onSaved(saved);
		} catch (error) {
			const friendly = formatFriendlyModelError(errorText(error));
			setStatus({
				kind: "error",
				text: friendly.summary,
				detail: friendly.detail,
			});
		}
	};

	return (
		<form
			className="wizard wizard-compact"
			aria-label="连接模型"
			onSubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<div className="wizard-grid-2">
				<label>
					<span>供应商</span>
					<select
						value={providerId}
						onChange={(event) => choose(event.target.value)}
						disabled={busy}
					>
						{PROVIDERS.map((item) => (
							<option key={item.id} value={item.id}>
								{item.label}
							</option>
						))}
					</select>
				</label>
				<label>
					<span>接口地址</span>
					<input
						type="url"
						required
						value={baseUrl}
						placeholder="https://…/v1"
						onChange={(event) => setBaseUrl(event.target.value)}
						disabled={busy}
					/>
				</label>
			</div>
			<div className="wizard-key-row">
				<label className="wizard-key-field">
					<span>API Key</span>
					<input
						type="password"
						autoComplete="off"
						value={key}
						placeholder={
							noKey
								? "当前已勾选无需密钥"
								: keyPersisted
									? "已保存在本地（不改就留空）"
									: provider.keyHint
						}
						onChange={(event) => setKey(event.target.value)}
						disabled={busy || noKey}
					/>
				</label>
				<button
					type="button"
					className="btn"
					onClick={() => void fetchModels()}
					disabled={busy || baseUrl.trim() === "" || !keyReady}
				>
					获取模型列表
				</button>
			</div>
			<label className="wizard-check">
				<input
					type="checkbox"
					checked={noKey}
					onChange={(event) => setNoKey(event.target.checked)}
					disabled={busy}
				/>
				<span>本地服务无需密钥</span>
			</label>
			{models !== null && models.length > 0 ? (
				<div className="wizard-picker" aria-label="从已拉取的列表选择模型">
					{models.length > 8 ? (
						<input
							type="search"
							placeholder={`筛选模型（共 ${models.length} 个）…`}
							value={modelFilter}
							onChange={(event) => setModelFilter(event.target.value)}
							disabled={busy}
						/>
					) : null}
					<div className="wizard-model-selects">
						<label>
							<span>从列表选写作</span>
							<select
								value={models.includes(writer) ? writer : ""}
								onChange={(event) => {
									if (event.target.value !== "") setWriter(event.target.value);
								}}
								disabled={busy}
							>
								<option value="">
									从列表选择（{filteredModels.length} 项）
								</option>
								{filteredModels.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</select>
						</label>
						<label>
							<span>从列表选后台</span>
							<select
								value={models.includes(background) ? background : ""}
								onChange={(event) => setBackground(event.target.value)}
								disabled={busy}
							>
								<option value="">与写作一致</option>
								{filteredModels.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</select>
						</label>
					</div>
				</div>
			) : null}
			<div className="wizard-grid-2">
				<label>
					<span>正文模型</span>
					<input
						value={writer}
						placeholder="模型 ID（如 deepseek-chat）"
						onChange={(event) => setWriter(event.target.value)}
						disabled={busy}
					/>
				</label>
				<label>
					<span>后台模型（记忆整理与规划，可选）</span>
					<input
						value={background}
						placeholder="留空则与正文模型相同"
						onChange={(event) => setBackground(event.target.value)}
						disabled={busy}
					/>
				</label>
			</div>
			{alreadyConfigured ? (
				<label className="wizard-check">
					<input
						type="checkbox"
						checked={applyAsDefault}
						onChange={(event) => setApplyAsDefault(event.target.checked)}
						disabled={busy}
					/>
					<span>同时将此模型设为默认正文与后台岗位</span>
				</label>
			) : null}
			<div className="wizard-row wizard-sticky-foot">
				<button
					type="submit"
					className="btn gold"
					disabled={busy || !keyReady || writer.trim() === ""}
				>
					保存并测试
				</button>
				{savedSuccess ? (
					<TLink className="btn" to="/">
						去书架开始故事 →
					</TLink>
				) : null}
				{status.kind === "idle" ? null : status.kind === "error" ? (
					<div className="wizard-status" data-kind="error" role="alert">
						<span>{status.text}</span>
						{status.detail ? (
							<details style={{ marginTop: 4 }}>
								<summary className="muted">查看原始错误</summary>
								<code style={{ fontSize: 12, wordBreak: "break-all" }}>
									{status.detail}
								</code>
							</details>
						) : null}
					</div>
				) : (
					<output className="wizard-status" data-kind={status.kind}>
						{status.text}
					</output>
				)}
			</div>
		</form>
	);
}
