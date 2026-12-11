import type { ChannelsView } from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import { api } from "../api";
import {
	VERTEX_DEFAULT_BASE_URL,
	VERTEX_RECOMMENDED_MODELS,
	VertexCredentialsField,
} from "./VertexCredentialsField";
import {
	WIZARD_DEFAULT_MODEL,
	WIZARD_PROVIDERS,
	type WizardProvider,
	buildWizardBaseUpdate,
	envNameForChannel,
	nextUniqueChannelId,
	pickRecommendedModel,
	sanitizeReturnTo,
	slugModelAlias,
} from "./channel-wizard-model";
import { formatFriendlyModelError } from "./model-errors";
import { TLink, errorText } from "./ui";

export { sanitizeReturnTo };

type Status =
	| { readonly kind: "idle" }
	| { readonly kind: "busy"; readonly text: string }
	| {
			readonly kind: "error";
			readonly text: string;
			readonly detail?: string | null;
	  }
	| { readonly kind: "done"; readonly text: string };

function WizardModelField({
	label,
	ariaLabel,
	value,
	onChange,
	models,
	emptyOptionLabel,
	placeholder,
	busy,
}: {
	readonly label: string;
	readonly ariaLabel: string;
	readonly value: string;
	readonly onChange: (next: string) => void;
	readonly models: readonly string[] | null;
	readonly emptyOptionLabel: string;
	readonly placeholder: string;
	readonly busy: boolean;
}) {
	const [customMode, setCustomMode] = useState(false);
	const hasModels = models !== null && models.length > 0;
	const selected = value === "" ? "" : models?.includes(value) ? value : "";
	return (
		<div className="wizard-model-field">
			<div className="wizard-model-label">
				<span>{label}</span>
				{hasModels ? (
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() => setCustomMode((v) => !v)}
					>
						{customMode ? "从列表选择" : "手动填写"}
					</button>
				) : null}
			</div>
			{hasModels && !customMode ? (
				<select
					aria-label={ariaLabel}
					value={selected}
					onChange={(e) => onChange(e.target.value)}
					disabled={busy}
				>
					<option value="">{emptyOptionLabel}</option>
					{models.map((id) => (
						<option key={id} value={id}>
							{id}
						</option>
					))}
				</select>
			) : (
				<input
					aria-label={ariaLabel}
					value={value}
					placeholder={placeholder}
					onChange={(e) => onChange(e.target.value)}
					disabled={busy}
				/>
			)}
		</div>
	);
}

interface ChannelWizardProps {
	readonly view: ChannelsView;
	readonly onSaved: (view: ChannelsView) => void;
	readonly returnTo?: string;
}

function ChannelWizardRouterBridge(props: ChannelWizardProps) {
	return <ChannelWizardBody {...props} routerSearch={useLocation().search} />;
}

/**
 * 连接向导：选供应商 → 填密钥 → 获取模型 → 选正文与后台模型 → 保存并测试。
 * 密钥写进服务端的 env 文件，配置里只保存变量名。
 */
export function ChannelWizard(props: ChannelWizardProps) {
	return useInRouterContext() ? (
		<ChannelWizardRouterBridge {...props} />
	) : (
		<ChannelWizardBody {...props} routerSearch="" />
	);
}

function ChannelWizardBody({
	view,
	onSaved,
	returnTo: returnToProp,
	routerSearch,
}: ChannelWizardProps & { readonly routerSearch: string }) {
	const search =
		routerSearch ||
		(typeof window !== "undefined" ? window.location.search : "");
	const returnTo =
		returnToProp !== undefined
			? sanitizeReturnTo(returnToProp)
			: search
				? sanitizeReturnTo(new URLSearchParams(search).get("returnTo"))
				: null;
	const [providerId, setProviderId] = useState(
		WIZARD_PROVIDERS[0]?.id ?? "custom",
	);
	const provider =
		WIZARD_PROVIDERS.find((item) => item.id === providerId) ??
		(WIZARD_PROVIDERS[WIZARD_PROVIDERS.length - 1] as WizardProvider);
	const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
	const [key, setKey] = useState("");
	const [noKey, setNoKey] = useState(provider.keyless === true);
	const [vertexAuthMode, setVertexAuthMode] = useState<"json" | "apikey">(
		"json",
	);
	const [vertexProject, setVertexProject] = useState("");
	const [vertexLocation, setVertexLocation] = useState("global");
	const [vertexCredentialsPath, setVertexCredentialsPath] = useState("");
	const [savedKeyEnv, setSavedKeyEnv] = useState<string | null>(null);
	const [models, setModels] = useState<readonly string[] | null>(null);
	const [modelFilter, setModelFilter] = useState("");
	const [writer, setWriter] = useState("");
	const [background, setBackground] = useState("");
	const alreadyConfigured = view.roles.writer !== null;
	const [applyRoleScope, setApplyRoleScope] = useState<
		"all" | "writer-only" | "none"
	>("writer-only");
	const [savedSuccess, setSavedSuccess] = useState(false);
	const [status, setStatus] = useState<Status>({ kind: "idle" });
	const busy = status.kind === "busy";

	const isVertex = provider.api === "google-vertex";
	const existing = view.channels.find((channel) =>
		isVertex
			? channel.api === "google-vertex" &&
				channel.baseUrl.replace(/\/+$/, "") === baseUrl.replace(/\/+$/, "")
			: channel.baseUrl.replace(/\/+$/, "") === baseUrl.replace(/\/+$/, ""),
	);
	const channelId = useMemo(() => {
		if (existing !== undefined) return existing.id;
		const ids = new Set(view.channels.map((channel) => channel.id));
		return nextUniqueChannelId(providerId, ids);
	}, [existing, providerId, view.channels]);
	const envName = existing?.apiKeyEnv ?? envNameForChannel(channelId);
	const keyPersisted = existing?.apiKeySet === true || savedKeyEnv === envName;
	const vertexJsonReady =
		vertexProject.trim().length > 0 && vertexLocation.trim().length > 0;
	const effectiveNoKey = isVertex ? vertexAuthMode === "json" : noKey;
	const keyReady = isVertex
		? vertexAuthMode === "json"
			? vertexJsonReady
			: key.trim().length > 0 || keyPersisted
		: noKey || key.trim().length > 0 || keyPersisted;

	const filteredModels = useMemo(() => {
		if (models === null) return [];
		const q = modelFilter.trim().toLowerCase();
		if (q === "") return models;
		return models.filter((id) => id.toLowerCase().includes(q));
	}, [models, modelFilter]);

	const choose = (id: string) => {
		const next = WIZARD_PROVIDERS.find((item) => item.id === id);
		setProviderId(id);
		setBaseUrl(next?.baseUrl ?? "");
		setNoKey(next?.keyless === true);
		if (next?.api === "google-vertex") {
			const existingVertex = view.channels.find(
				(item) => item.api === "google-vertex",
			);
			setVertexAuthMode(
				existingVertex?.apiKeyEnv && !existingVertex.vertexCredentialsPath
					? "apikey"
					: "json",
			);
			const existingVertexModel = existingVertex
				? view.models.find(
						(item) => item.enabled && item.channels.includes(existingVertex.id),
					)?.id
				: undefined;
			setVertexProject(existingVertex?.vertexProject ?? "");
			setVertexLocation(existingVertex?.vertexLocation ?? "global");
			setVertexCredentialsPath(existingVertex?.vertexCredentialsPath ?? "");
			setModels(VERTEX_RECOMMENDED_MODELS);
			setWriter(existingVertexModel ?? "gemini-4-argon");
			setBackground(alreadyConfigured ? "" : "gemini-3-flash-preview");
		} else {
			setModels(null);
			setWriter("");
			setBackground("");
		}
		setModelFilter("");
		setSavedSuccess(false);
		setStatus({ kind: "idle" });
	};

	const setErrorFrom = (error: unknown, prefix = "") => {
		const friendly = formatFriendlyModelError(errorText(error));
		setStatus({
			kind: "error",
			text: `${prefix}${friendly.summary}`,
			detail: friendly.detail,
		});
	};

	const fetchModels = async () => {
		setStatus({ kind: "busy", text: "正在连接…" });
		setSavedSuccess(false);
		try {
			if (!effectiveNoKey && key.trim().length > 0) {
				await api.saveChannelKey(envName, key.trim());
				setSavedKeyEnv(envName);
			}
			const list = await api.listChannelModels({
				api: provider.api ?? "openai-completions",
				baseUrl: baseUrl.trim() || VERTEX_DEFAULT_BASE_URL,
				apiKeyEnv: effectiveNoKey ? "" : envName,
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
			setErrorFrom(error);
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
			if (!effectiveNoKey && key.trim().length > 0) {
				await api.saveChannelKey(envName, key.trim());
				setSavedKeyEnv(envName);
			}
			const base = buildWizardBaseUpdate(view);
			base.channels[channelId] = {
				api: provider.api ?? "openai-completions",
				baseUrl: baseUrl.trim() || (isVertex ? VERTEX_DEFAULT_BASE_URL : ""),
				apiKeyEnv: effectiveNoKey ? "" : envName,
				requestsPerMinute: existing?.requestsPerMinute ?? 0,
				maxRetries: existing?.maxRetries ?? 2,
				retryBaseDelayMs: existing?.retryBaseDelayMs ?? 1000,
				timeoutMs: existing?.timeoutMs ?? 120000,
				cacheRetention: existing?.cacheRetention ?? "short",
				...(existing?.autoContinueOnTruncation
					? { autoContinueOnTruncation: true }
					: {}),
				...(isVertex && vertexAuthMode === "json"
					? {
							...(vertexProject.trim()
								? { vertexProject: vertexProject.trim() }
								: {}),
							...(vertexLocation.trim()
								? { vertexLocation: vertexLocation.trim() }
								: {}),
							...(vertexCredentialsPath.trim()
								? { vertexCredentialsPath: vertexCredentialsPath.trim() }
								: {}),
						}
					: {}),
			};
			const aliasFor = (id: string) => `${channelId}-${slugModelAlias(id)}`;
			const writerAlias = aliasFor(writerId);
			const backgroundAlias = aliasFor(backgroundId);
			for (const [alias, id] of [
				[writerAlias, writerId],
				[backgroundAlias, backgroundId],
			] as const) {
				base.models[alias] = {
					...(base.models[alias] ?? WIZARD_DEFAULT_MODEL),
					id,
					channels: [channelId],
				};
			}
			const nextRoles =
				!alreadyConfigured || applyRoleScope === "all"
					? {
							writer: writerAlias,
							settler: backgroundAlias,
							planner: backgroundAlias,
							judge: backgroundAlias,
						}
					: applyRoleScope === "writer-only"
						? { ...view.configuredRoles, writer: writerAlias }
						: { ...view.configuredRoles };
			const saved = await api.updateChannels({ ...base, roles: nextRoles });
			setStatus({ kind: "busy", text: "已保存，正在测试模型连接…" });
			try {
				await api.probeChannel({ alias: writerAlias });
				setSavedSuccess(true);
				setStatus({ kind: "done", text: "已保存，测试通过，可以开始写了" });
			} catch (error) {
				setErrorFrom(error, "已保存，但测试没通过：");
			}
			setKey("");
			onSaved(saved);
		} catch (error) {
			setErrorFrom(error);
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
						{WIZARD_PROVIDERS.map((item) => (
							<option key={item.id} value={item.id}>
								{item.label}
							</option>
						))}
					</select>
				</label>
				<label>
					<span>
						{isVertex ? "接口地址（官方直连保持默认即可）" : "接口地址"}
					</span>
					<input
						type={isVertex ? "text" : "url"}
						required={!isVertex}
						value={baseUrl}
						placeholder={isVertex ? VERTEX_DEFAULT_BASE_URL : "https://…/v1"}
						onChange={(event) => setBaseUrl(event.target.value)}
						disabled={busy}
					/>
				</label>
			</div>
			{isVertex ? (
				<div className="vertex-auth-section">
					<fieldset className="send-kind" aria-label="Vertex AI 认证方式">
						<button
							type="button"
							className={
								vertexAuthMode === "json" ? "cmp-pill active" : "cmp-pill"
							}
							aria-pressed={vertexAuthMode === "json"}
							onClick={() => setVertexAuthMode("json")}
							disabled={busy}
						>
							服务账号 JSON 凭证 / ADC
						</button>
						<button
							type="button"
							className={
								vertexAuthMode === "apikey" ? "cmp-pill active" : "cmp-pill"
							}
							aria-pressed={vertexAuthMode === "apikey"}
							onClick={() => setVertexAuthMode("apikey")}
							disabled={busy}
						>
							Vertex Express API Key
						</button>
					</fieldset>
					{vertexAuthMode === "json" ? (
						<VertexCredentialsField
							channelId={channelId}
							project={vertexProject}
							location={vertexLocation}
							credentialsPath={vertexCredentialsPath}
							credentialsSet={existing?.vertexCredentialsSet}
							credentialsEmail={existing?.vertexCredentialsEmail}
							busy={busy}
							onChangeProject={setVertexProject}
							onChangeLocation={setVertexLocation}
							onChangeCredentialsPath={setVertexCredentialsPath}
						/>
					) : (
						<div className="wizard-key-row">
							<label className="wizard-key-field">
								<span>Vertex Express API Key</span>
								<input
									type="password"
									autoComplete="off"
									value={key}
									placeholder={
										keyPersisted
											? "已保存在本地（不改就留空）"
											: provider.keyHint
									}
									onChange={(event) => setKey(event.target.value)}
									disabled={busy}
								/>
							</label>
						</div>
					)}
				</div>
			) : (
				<>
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
				</>
			)}
			{models !== null && models.length > 0 && models.length > 8 ? (
				<input
					type="search"
					placeholder={`筛选模型（共 ${models.length} 个）…`}
					value={modelFilter}
					onChange={(event) => setModelFilter(event.target.value)}
					disabled={busy}
				/>
			) : null}
			<div className="wizard-grid-2">
				<WizardModelField
					label="正文模型"
					ariaLabel="正文模型"
					value={writer}
					onChange={setWriter}
					models={models === null ? null : filteredModels}
					emptyOptionLabel={`从列表选择（${filteredModels.length} 项）`}
					placeholder="模型 ID（如 deepseek-chat）"
					busy={busy}
				/>
				<WizardModelField
					label="后台模型（记忆整理与规划，可选）"
					ariaLabel="后台模型"
					value={background}
					onChange={setBackground}
					models={models === null ? null : filteredModels}
					emptyOptionLabel="与写作一致"
					placeholder="留空则与正文模型相同"
					busy={busy}
				/>
			</div>
			{alreadyConfigured ? (
				<label>
					<span>保存后切换默认岗位</span>
					<select
						value={applyRoleScope}
						onChange={(event) =>
							setApplyRoleScope(
								event.target.value as "all" | "writer-only" | "none",
							)
						}
						disabled={busy}
					>
						<option value="writer-only">
							仅设为默认正文模型（保留现有后台模型）
						</option>
						<option value="all">同时设为默认正文与后台模型</option>
						<option value="none">仅保存渠道，暂不切换默认岗位</option>
					</select>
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
					returnTo !== null ? (
						<>
							<TLink className="btn gold" to={returnTo}>
								回到故事继续 →
							</TLink>
							<TLink className="btn ghost" to="/">
								去书架
							</TLink>
						</>
					) : (
						<TLink className="btn" to="/">
							去书架开始故事 →
						</TLink>
					)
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
