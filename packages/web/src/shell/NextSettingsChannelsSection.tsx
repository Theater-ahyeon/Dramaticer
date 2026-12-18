import type { ChannelsView } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { ErrorNotice } from "../components/ErrorNotice";
import {
	API_FORMAT_OPTIONS,
	CHANNEL_PROVIDER_TEMPLATES,
	type ChannelApiFormat,
	sanitizeChannelId,
} from "./channels-helpers";
import { NEXT_TESTIDS } from "./testids";
import { useChannelEditor } from "./useChannelEditor";

export interface NextSettingsChannelsSectionProps {
	readonly channels: ChannelsView | null;
	readonly onChannelsChange: (next: ChannelsView) => void;
	readonly onOpenWizard?: () => void;
}

interface ChannelCardDraft {
	readonly requestsPerMinute: string;
	readonly autoContinueOnTruncation: boolean;
}

export function NextSettingsChannelsSection({
	channels,
	onChannelsChange,
	onOpenWizard,
}: NextSettingsChannelsSectionProps) {
	const ed = useChannelEditor(channels, onChannelsChange);
	const selected = ed.selected;
	const [cards, setCards] = useState<Record<string, ChannelCardDraft>>({});
	const seededKeyRef = useRef("");

	// 渠道集合变化时才重新播种，避免逐字输入被上游状态覆盖。
	const cardKey = ed.draftChannels.map((ch) => ch.id).join("|");
	useEffect(() => {
		if (cardKey === seededKeyRef.current) return;
		seededKeyRef.current = cardKey;
		const next: Record<string, ChannelCardDraft> = {};
		for (const ch of ed.draftChannels) {
			next[ch.id] = {
				requestsPerMinute: String(ch.requestsPerMinute),
				autoContinueOnTruncation: ch.autoContinueOnTruncation,
			};
		}
		setCards(next);
	}, [cardKey, ed.draftChannels]);

	const patchCard = (id: string, patch: Partial<ChannelCardDraft>): void => {
		setCards((previous) => {
			const current = previous[id];
			if (current === undefined) return previous;
			return { ...previous, [id]: { ...current, ...patch } };
		});
		ed.clearSaved();
	};

	const save = (): void => {
		void ed.saveChannelCards(
			ed.draftChannels.map((ch) => ({
				id: ch.id,
				requestsPerMinute:
					cards[ch.id]?.requestsPerMinute ?? String(ch.requestsPerMinute),
				autoContinueOnTruncation:
					cards[ch.id]?.autoContinueOnTruncation ?? ch.autoContinueOnTruncation,
			})),
		);
	};

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.channelsSection}>
			<div className="next-row" style={{ justifyContent: "space-between" }}>
				<div className="next-row">
					<select
						className="next-select"
						style={{ width: "220px" }}
						aria-label="选择服务商模板"
						value={ed.templateId}
						data-testid={NEXT_TESTIDS.channelsTemplateSelect}
						onChange={(e) => ed.setTemplateId(e.target.value)}
					>
						{CHANNEL_PROVIDER_TEMPLATES.map((tpl) => (
							<option key={tpl.id} value={tpl.id}>
								{tpl.label}
							</option>
						))}
					</select>
					<button
						type="button"
						className="next-btn"
						data-testid={NEXT_TESTIDS.channelsAddBtn}
						onClick={ed.addChannel}
					>
						+ 添加渠道
					</button>
				</div>
				{onOpenWizard ? (
					<button
						type="button"
						className="next-btn next-btn-ghost"
						data-testid={NEXT_TESTIDS.channelsOpenWizardBtn}
						onClick={onOpenWizard}
					>
						打开快速配置向导
					</button>
				) : null}
			</div>

			<ErrorNotice error={ed.localError} />

			{ed.draftChannels.length > 0 ? (
				<section aria-label="渠道" className="next-stack">
					{ed.draftChannels.map((ch) => {
						const card = cards[ch.id];
						return (
							<div
								className="channel-card"
								key={ch.id}
								data-testid={`${NEXT_TESTIDS.channelCardPrefix}${ch.id}`}
							>
								<div className="channel-card-head">
									<h3>{ch.id}</h3>
									<span className="next-muted">
										{ch.apiKeySet ? "密钥已配置" : "本地免密端点"}
									</span>
								</div>
								<div className="next-row">
									<label className="next-stack">
										<span className="next-muted">每分钟请求数</span>
										<input
											className="next-input"
											inputMode="numeric"
											value={
												card?.requestsPerMinute ?? String(ch.requestsPerMinute)
											}
											disabled={ed.busy !== null}
											data-testid={`${NEXT_TESTIDS.channelRpmPrefix}${ch.id}`}
											onChange={(e) =>
												patchCard(ch.id, { requestsPerMinute: e.target.value })
											}
										/>
									</label>
									<label className="next-row">
										<input
											type="checkbox"
											checked={card?.autoContinueOnTruncation ?? false}
											disabled={ed.busy !== null}
											data-testid={`${NEXT_TESTIDS.channelTruncationPrefix}${ch.id}`}
											onChange={(e) =>
												patchCard(ch.id, {
													autoContinueOnTruncation: e.target.checked,
												})
											}
										/>
										<span>截断自动续写</span>
									</label>
								</div>
							</div>
						);
					})}
				</section>
			) : null}

			{ed.draftChannels.length === 0 ? (
				<p className="next-muted">
					尚未配置模型渠道。点击「+
					添加渠道」或「打开快速配置向导」开始，也可先前往书架体验 0-LLM 示例。
				</p>
			) : (
				<div className="next-row">
					{ed.draftChannels.map((ch) => (
						<div key={ch.id} className="next-row">
							<button
								type="button"
								className={
									ch.id === selected?.id
										? "next-btn next-btn-primary"
										: "next-btn"
								}
								data-testid={`${NEXT_TESTIDS.channelsItemPrefix}${ch.id}`}
								onClick={() => ed.selectChannel(ch.id)}
							>
								{ch.id}
								{ch.enabled ? "" : "（已停用）"}
							</button>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								aria-label={`删除渠道 ${ch.id}`}
								data-testid={`${NEXT_TESTIDS.channelsDeleteBtnPrefix}${ch.id}`}
								onClick={() => ed.deleteChannel(ch.id)}
							>
								删
							</button>
						</div>
					))}
				</div>
			)}

			{selected ? (
				<div className="next-card next-stack">
					<div className="next-row" style={{ justifyContent: "space-between" }}>
						<strong>渠道编辑：{selected.id}</strong>
						<label className="next-row">
							<input
								type="checkbox"
								checked={selected.enabled}
								data-testid={NEXT_TESTIDS.channelsEnabledToggle}
								onChange={(e) =>
									ed.patchSelected({ enabled: e.target.checked })
								}
							/>
							<span>启用此渠道</span>
						</label>
					</div>

					<div className="next-row">
						<label style={{ flex: "1 1 180px" }}>
							<span className="next-muted">渠道名称 / 标识</span>
							<input
								className="next-input"
								value={selected.id}
								data-testid={NEXT_TESTIDS.channelsIdInput}
								onChange={(e) =>
									ed.patchSelected({ id: sanitizeChannelId(e.target.value) })
								}
							/>
						</label>
						<label style={{ flex: "1 1 220px" }}>
							<span className="next-muted">接口格式</span>
							<select
								className="next-select"
								value={selected.api}
								data-testid={NEXT_TESTIDS.channelsApiSelect}
								onChange={(e) =>
									ed.patchSelected({ api: e.target.value as ChannelApiFormat })
								}
							>
								{API_FORMAT_OPTIONS.map((opt) => (
									<option key={opt.value} value={opt.value}>
										{opt.label}
									</option>
								))}
							</select>
						</label>
					</div>

					<label>
						<span className="next-muted">接口地址（Base URL）</span>
						<input
							className="next-input"
							value={selected.baseUrl}
							placeholder="https://api.openai.com/v1"
							data-testid={NEXT_TESTIDS.channelsBaseUrlInput}
							onChange={(e) => ed.patchSelected({ baseUrl: e.target.value })}
						/>
					</label>

					<div className="next-row">
						<label style={{ flex: "1 1 200px" }}>
							<span className="next-muted">密钥环境变量名（留空免密）</span>
							<input
								className="next-input"
								value={selected.apiKeyEnv}
								placeholder="DRAMATICER_KEY_OPENAI"
								data-testid={NEXT_TESTIDS.channelsKeyEnvInput}
								onChange={(e) =>
									ed.patchSelected({
										apiKeyEnv: e.target.value.toUpperCase(),
									})
								}
							/>
						</label>
						<label style={{ flex: "1 1 220px" }}>
							<span className="next-muted">API 密钥（加密保存，永不回显）</span>
							<input
								type="password"
								autoComplete="off"
								className="next-input"
								value={ed.keyDraft}
								placeholder={
									selected.apiKeySet ? "已配置（输入新密钥可覆盖）" : "sk-..."
								}
								data-testid={NEXT_TESTIDS.channelsKeyInput}
								onChange={(e) => ed.setKeyDraft(e.target.value)}
							/>
						</label>
						<button
							type="button"
							className="next-btn"
							disabled={ed.busy !== null}
							data-testid={NEXT_TESTIDS.channelsSaveKeyBtn}
							onClick={() => void ed.saveKey()}
						>
							{ed.busy === "key" ? "保存中…" : "保存密钥"}
						</button>
					</div>

					<div
						className="next-row"
						data-testid={NEXT_TESTIDS.channelsKeyStatus}
					>
						<span
							className={
								selected.apiKeySet
									? "next-badge next-badge-accent"
									: "next-badge"
							}
						>
							{selected.apiKeySet
								? selected.apiKeyEnv
									? `密钥已加密保存（${selected.apiKeyEnv}）`
									: "本地免密端点"
								: "尚未保存密钥"}
						</span>
						<button
							type="button"
							className="next-btn"
							disabled={ed.busy !== null}
							data-testid={NEXT_TESTIDS.channelsFetchModelsBtn}
							onClick={() => void ed.fetchModels()}
						>
							{ed.busy === "models" ? "拉取模型中…" : "获取模型列表"}
						</button>
					</div>

					{ed.discoveredModels.length > 0 ? (
						<div className="next-row">
							<input
								type="search"
								className="next-input"
								style={{ flex: "1 1 180px" }}
								placeholder="筛选拉取到的模型 ID…"
								value={ed.modelSearch}
								data-testid={NEXT_TESTIDS.channelsModelSearchInput}
								onChange={(e) => ed.setModelSearch(e.target.value)}
							/>
							<select
								className="next-select"
								style={{ flex: "1 1 220px" }}
								aria-label="选择主模型"
								value={ed.primaryModelId}
								data-testid={NEXT_TESTIDS.channelsModelPicker}
								onChange={(e) => ed.setPrimaryModelId(e.target.value)}
							>
								{ed.filteredModels.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</select>
						</div>
					) : null}

					<div className="next-row">
						<label style={{ flex: "1 1 220px" }}>
							<span className="next-muted">写作主模型 ID</span>
							<input
								className="next-input"
								value={ed.primaryModelId}
								placeholder="gpt-4o / deepseek-chat"
								data-testid={NEXT_TESTIDS.channelsPrimaryModelInput}
								onChange={(e) => ed.setPrimaryModelId(e.target.value)}
							/>
						</label>
						<label style={{ flex: "1 1 220px" }}>
							<span className="next-muted">
								工具与场记模型 ID（留空同主模型）
							</span>
							<input
								className="next-input"
								value={ed.utilityModelId}
								placeholder="gpt-4o-mini / deepseek-chat"
								data-testid={NEXT_TESTIDS.channelsUtilityModelInput}
								onChange={(e) => ed.setUtilityModelId(e.target.value)}
							/>
						</label>
					</div>

					<label className="next-stack">
						<span className="next-muted">写作主模型输出上限（token）</span>
						<input
							type="number"
							min={1}
							step={1}
							className="next-input"
							value={ed.primaryMaxTokens}
							onChange={(e) => {
								ed.clearSaved();
								ed.setPrimaryMaxTokens(e.target.value);
							}}
						/>
					</label>
					<span className="next-muted">
						按模型支持的最大输出填写。每次请求还受当前故事的设置约束。
					</span>

					{ed.fallbackOrder.length > 1 ? (
						<div className="next-row">
							<span className="next-muted">渠道回落顺序：</span>
							{ed.fallbackOrder.map((chId, idx) => (
								<span key={chId} className="next-badge">
									{idx + 1}. {chId}
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={idx === 0}
										data-testid={`${NEXT_TESTIDS.channelsFallbackUpPrefix}${chId}`}
										onClick={() => ed.moveFallback(idx, -1)}
									>
										↑
									</button>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										disabled={idx === ed.fallbackOrder.length - 1}
										data-testid={`${NEXT_TESTIDS.channelsFallbackDownPrefix}${chId}`}
										onClick={() => ed.moveFallback(idx, 1)}
									>
										↓
									</button>
								</span>
							))}
						</div>
					) : null}
				</div>
			) : null}

			<div className="next-row">
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={ed.busy !== null}
					data-testid={NEXT_TESTIDS.channelsSaveBtn}
					onClick={save}
				>
					{ed.busy === "save" ? "保存中…" : "保存渠道配置"}
				</button>
				<button
					type="button"
					className="next-btn"
					disabled={ed.busy !== null}
					data-testid={NEXT_TESTIDS.channelsProbeBtn}
					onClick={() => void ed.probe()}
				>
					{ed.busy === "probe" ? "测通中…" : "测试连通"}
				</button>
				{ed.saved ? (
					<output data-testid={NEXT_TESTIDS.channelsSaved}>已保存</output>
				) : null}
			</div>

			{ed.probeDiagnostic ? (
				<output
					className={
						ed.probeDiagnostic.kind === "ok" ? "next-card" : "next-health-alert"
					}
					data-testid={NEXT_TESTIDS.channelsProbeResult}
					data-probe-kind={ed.probeDiagnostic.kind}
				>
					<div className="next-stack">
						<strong>{ed.probeDiagnostic.title}</strong>
						<span>{ed.probeDiagnostic.detail}</span>
					</div>
				</output>
			) : null}
		</div>
	);
}
