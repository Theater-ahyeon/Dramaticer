import type { ChannelsView, RerankerUpdateInput } from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import { channelsUpdateFromView } from "../lib/channels-payload";
import {
	type RerankerDraft,
	buildRerankerDraft,
	parseRerankerDraft,
} from "../lib/reranker-form";
import { NEXT_TESTIDS } from "./testids";

const NUMBER_FIELDS = [
	["batchSize", "每批文档数"],
	["requestsPerMinute", "每分钟请求数"],
	["maxRetries", "重试次数"],
	["retryBaseDelayMs", "重试间隔（毫秒）"],
	["timeoutMs", "超时（毫秒）"],
	["maxDocumentChars", "单条文档上限（字量）"],
] as const;

/** 重排序服务配置：保存与探活都走 `/api/channels`，密钥只写环境变量名。 */
export function NextSettingsRerankerSection({
	channels,
	onChannelsChange,
}: {
	readonly channels: ChannelsView | null;
	readonly onChannelsChange: (next: ChannelsView) => void;
}) {
	const [draft, setDraft] = useState<RerankerDraft>(() =>
		buildRerankerDraft(channels?.reranker ?? null),
	);
	const [busy, setBusy] = useState(false);
	const [probing, setProbing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);

	useEffect(() => {
		if (channels === null) return;
		setDraft(buildRerankerDraft(channels.reranker));
	}, [channels]);

	const update = (patch: Partial<RerankerDraft>): void => {
		setDraft((previous) => ({ ...previous, ...patch }));
		setStatus(null);
		setError(null);
	};

	const save = async (): Promise<void> => {
		if (busy || channels === null) return;
		const parsed = parseRerankerDraft(draft);
		if (parsed.errors.length > 0) {
			setError(parsed.errors[0]?.message ?? "请检查重排序配置");
			setStatus(null);
			return;
		}
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			const next = await api.updateChannels(
				channelsUpdateFromView(channels, {
					reranker: parsed.update satisfies RerankerUpdateInput,
				}),
			);
			setDraft(buildRerankerDraft(next.reranker));
			setStatus("重排序配置已保存");
			onChannelsChange(next);
		} catch (failure) {
			setError(
				failure instanceof Error ? failure.message : "保存重排序配置失败",
			);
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
			const best = result.scores.reduce<{ readonly score: number } | null>(
				(current, score) =>
					current === null || score.score > current.score ? score : current,
				null,
			);
			setStatus(
				`${result.model} 测通成功，最高相关分 ${best?.score ?? "未知"}`,
			);
		} catch (failure) {
			setError(
				failure instanceof Error ? failure.message : "测通重排序服务失败",
			);
		} finally {
			setProbing(false);
		}
	};

	return (
		<form
			className="w0-reranker-form next-card next-stack"
			data-testid={NEXT_TESTIDS.rerankerForm}
			onSubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<h2>bge-reranker 重排序</h2>
			<p className="next-muted">
				使用 OpenAI 兼容的 /rerank 接口。密钥只填写服务端环境变量名。
			</p>
			<label className="next-row">
				<input
					type="checkbox"
					checked={draft.enabled}
					disabled={busy}
					onChange={(event) => update({ enabled: event.target.checked })}
				/>
				<span>启用重排序</span>
			</label>
			<label className="next-stack">
				<span className="next-muted">服务地址</span>
				<input
					className="next-input"
					type="url"
					value={draft.baseUrl}
					disabled={busy}
					onChange={(event) => update({ baseUrl: event.target.value })}
				/>
			</label>
			<label className="next-stack">
				<span className="next-muted">模型 id</span>
				<input
					className="next-input"
					value={draft.model}
					disabled={busy}
					data-testid={NEXT_TESTIDS.rerankerModelInput}
					onChange={(event) => update({ model: event.target.value })}
				/>
			</label>
			<label className="next-stack">
				<span className="next-muted">密钥环境变量名（留空表示不需要）</span>
				<input
					className="next-input"
					value={draft.apiKeyEnv}
					disabled={busy}
					autoCapitalize="none"
					spellCheck={false}
					onChange={(event) => update({ apiKeyEnv: event.target.value })}
				/>
			</label>
			{NUMBER_FIELDS.map(([key, label]) => (
				<label key={key} className="next-stack">
					<span className="next-muted">{label}</span>
					<input
						className="next-input"
						inputMode="numeric"
						value={draft[key]}
						disabled={busy}
						onChange={(event) => update({ [key]: event.target.value })}
					/>
				</label>
			))}
			{error === null ? null : <p role="alert">{error}</p>}
			<div className="next-row">
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={busy}
					data-testid={NEXT_TESTIDS.rerankerSaveBtn}
					onClick={() => void save()}
				>
					{busy ? "正在保存…" : "保存重排序配置"}
				</button>
				<button
					type="button"
					className="next-btn"
					disabled={busy || probing}
					data-testid={NEXT_TESTIDS.rerankerProbeBtn}
					onClick={() => void probe()}
				>
					{probing ? "正在测通…" : "测通重排序服务"}
				</button>
			</div>
			{status === null ? null : (
				<output data-testid={NEXT_TESTIDS.rerankerOutput}>{status}</output>
			)}
		</form>
	);
}
