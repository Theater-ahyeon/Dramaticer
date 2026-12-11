import type { LlmModelProbe } from "@dramaticer/core";
import type { ChannelsView } from "@dramaticer/protocol";
import type { ReactNode } from "react";
import { type ChannelFormDraft, describeProbe } from "./channels-form";

export function msToSecondsInput(msText: string): string {
	const trimmed = msText.trim();
	if (!/^\d+$/.test(trimmed)) return msText;
	const value = Number(trimmed);
	if (!Number.isFinite(value)) return msText;
	const seconds = value / 1000;
	return Number.isInteger(seconds)
		? String(seconds)
		: String(Number(seconds.toFixed(3)));
}

export function secondsInputToMs(secondsText: string): string {
	const trimmed = secondsText.trim();
	if (trimmed === "") return "";
	if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return trimmed;
	const seconds = Number(trimmed);
	return !Number.isFinite(seconds) || seconds < 0
		? trimmed
		: String(Math.round(seconds * 1000));
}

export function Field({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: label 直接包住调用方传入的输入控件
		<label className="plan-field">
			<span>{label}</span>
			{children}
		</label>
	);
}

export function KeyState({
	channel,
	view,
}: {
	readonly channel: ChannelFormDraft;
	readonly view: ChannelsView;
}) {
	const envName = channel.apiKeyEnv.trim();
	if (envName.length === 0) {
		return (
			<p className="channel-key-note">
				{channel.api === "google-vertex"
					? "使用服务账号 JSON 凭证或本机 ADC（未填 Express API Key）。"
					: "不使用密钥。"}
			</p>
		);
	}
	const known = view.channels.find((item) => item.id === channel.id);
	if (known === undefined || known.apiKeyEnv !== envName) {
		return (
			<p className="channel-key-note">
				保存时服务端会检查变量 {envName} 是否已设置。
			</p>
		);
	}
	return known.apiKeySet ? (
		<p className="channel-key-note">密钥变量 {envName} 已设置。</p>
	) : (
		<p className="channel-key-warning" role="alert">
			密钥变量 {envName}{" "}
			没有设置；保存会被拒绝，直到在服务端环境里填好这个变量。
		</p>
	);
}

export function ProbeSummary({ probe }: { readonly probe: LlmModelProbe }) {
	return (
		<div className="probe-summary">
			<p className="muted">
				最近一次体检：{probe.probedAt}，渠道 {probe.channel}，模型{" "}
				{probe.modelId}
			</p>
			<dl className="probe-grid">
				{describeProbe(probe).map((row) => (
					<div className="probe-row" key={row.label}>
						<dt>{row.label}</dt>
						<dd>{row.value}</dd>
					</div>
				))}
			</dl>
			{probe.notes.length > 0 ? (
				<ul className="probe-notes">
					{probe.notes.map((note) => (
						<li key={note}>{note}</li>
					))}
				</ul>
			) : null}
		</div>
	);
}
