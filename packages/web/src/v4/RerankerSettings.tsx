import type { ChannelsView } from "@dramaticer/protocol";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "../api";
import { Field } from "./ChannelsAdvancedHelpers";
import {
	type RerankerFormDraft,
	buildRerankerDraft,
	buildRerankerUpdate,
	parseRerankerDraft,
} from "./reranker-form";
import { errorText } from "./ui";

const NUMBER_FIELDS = [
	["batchSize", "每批文档数"],
	["requestsPerMinute", "每分钟请求数"],
	["maxRetries", "重试次数"],
	["retryBaseDelayMs", "重试间隔（毫秒）"],
	["timeoutMs", "超时（毫秒）"],
	["maxDocumentChars", "单条文档上限（字量）"],
] as const;

export function RerankerSettings({
	view,
	onSaved,
}: {
	readonly view: ChannelsView;
	readonly onSaved: (next: ChannelsView) => void;
}) {
	const [draft, setDraft] = useState(() => buildRerankerDraft(view.reranker));
	const [busy, setBusy] = useState(false);
	const [probing, setProbing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);

	useEffect(() => {
		setDraft(buildRerankerDraft(view.reranker));
	}, [view.reranker]);

	const update = (patch: Partial<RerankerFormDraft>): void => {
		setDraft((previous) => ({ ...previous, ...patch }));
		setStatus(null);
		setError(null);
	};

	const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
		event.preventDefault();
		if (busy) return;
		const parsed = parseRerankerDraft(draft);
		if (parsed.errors.length > 0) {
			setError(parsed.errors[0]?.message ?? "请检查重排序配置");
			return;
		}
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			const next = await api.updateChannels(
				buildRerankerUpdate(view, parsed.update),
			);
			setDraft(buildRerankerDraft(next.reranker));
			setStatus("重排序配置已保存");
			onSaved(next);
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setBusy(false);
		}
	};

	const probe = async (): Promise<void> => {
		if (busy || probing) return;
		setProbing(true);
		setError(null);
		setStatus(null);
		try {
			const result = await api.probeReranker();
			const best = result.scores.reduce(
				(current, score) =>
					current === null || score.score > current.score ? score : current,
				null as (typeof result.scores)[number] | null,
			);
			setStatus(
				`${result.model} 测通成功，最高相关分 ${best?.score ?? "未知"}`,
			);
		} catch (failure) {
			setError(errorText(failure));
		} finally {
			setProbing(false);
		}
	};

	return (
		<form
			className="w0-reranker-form"
			method="post"
			action="/api/channels"
			aria-labelledby="reranker-settings-title"
			onSubmit={(event) => void save(event)}
		>
			<header className="director-section-head">
				<h3 id="reranker-settings-title">bge-reranker 重排序</h3>
			</header>
			<p className="muted">
				使用 OpenAI 兼容的 /rerank 接口。密钥只填写服务端环境变量名。
			</p>
			<label className="settings-check">
				<input
					type="checkbox"
					name="enabled"
					checked={draft.enabled}
					onChange={(event) => update({ enabled: event.target.checked })}
					disabled={busy}
				/>
				启用重排序
			</label>
			<Field label="服务地址">
				<input
					type="url"
					name="baseUrl"
					value={draft.baseUrl}
					onChange={(event) => update({ baseUrl: event.target.value })}
					disabled={busy}
					required
				/>
			</Field>
			<Field label="模型 id">
				<input
					type="text"
					name="model"
					value={draft.model}
					onChange={(event) => update({ model: event.target.value })}
					disabled={busy}
					required
				/>
			</Field>
			<Field label="密钥环境变量名（留空表示不需要）">
				<input
					type="text"
					name="apiKeyEnv"
					value={draft.apiKeyEnv}
					onChange={(event) => update({ apiKeyEnv: event.target.value })}
					disabled={busy}
					autoCapitalize="none"
					spellCheck={false}
				/>
			</Field>
			{NUMBER_FIELDS.map(([key, label]) => (
				<Field key={key} label={label}>
					<input
						type="text"
						inputMode="numeric"
						name={key}
						value={draft[key]}
						onChange={(event) => update({ [key]: event.target.value })}
						disabled={busy}
						required
					/>
				</Field>
			))}
			{error === null ? null : <p role="alert">{error}</p>}
			<div className="w0-settings-actions">
				<button type="submit" disabled={busy}>
					{busy ? "正在保存…" : "保存重排序配置"}
				</button>
				<button
					type="button"
					onClick={() => void probe()}
					disabled={busy || probing}
				>
					{probing ? "正在测通…" : "测通重排序服务"}
				</button>
			</div>
			{status === null ? null : <output>{status}</output>}
		</form>
	);
}
