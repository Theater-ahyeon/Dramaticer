import type { ChannelsView } from "@dramaticer/protocol";
import { useRef } from "react";
import { ErrorNotice } from "../components/ErrorNotice";
import { useModalFocusTrapRef } from "../lib/modal-focus-trap";
import { useOverlay } from "../lib/overlay-stack";
import {
	API_FORMAT_OPTIONS,
	CHANNEL_PROVIDER_TEMPLATES,
	type ChannelApiFormat,
	isOnboardingNeeded,
} from "./channels-helpers";
import { NEXT_TESTIDS } from "./testids";
import { useOnboardingWizard, useWizardFlow } from "./useChannelEditor";

export { isOnboardingNeeded, useOnboardingWizard };

export interface NextOnboardingWizardProps {
	readonly open: boolean;
	readonly active?: boolean;
	readonly channels?: ChannelsView | null;
	readonly onClose: () => void;
	readonly onComplete?: (updated: ChannelsView) => void;
	readonly onPlayDemo?: () => void;
}

export function NextOnboardingWizard({
	open,
	active = true,
	channels = null,
	onClose,
	onComplete,
	onPlayDemo,
}: NextOnboardingWizardProps) {
	const modalRef = useRef<HTMLDialogElement | null>(null);
	const w = useWizardFlow(channels, onClose, onComplete);

	useOverlay({
		id: "next-onboarding-wizard",
		open: active && open,
		onClose,
		kind: "modal",
	});
	useModalFocusTrapRef(modalRef, active && open);

	if (!open) return null;

	return (
		<div
			className="next-modal-backdrop"
			data-overlay-open="1"
			data-testid={NEXT_TESTIDS.wizardBackdrop}
			onClick={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
			onKeyDown={(e) => {
				if (e.key === "Escape") onClose();
			}}
		>
			<dialog
				ref={modalRef}
				open
				aria-modal="true"
				aria-label="首次模型连接向导"
				className="next-modal"
				data-testid={NEXT_TESTIDS.wizardDialog}
			>
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<strong>快速连接写作模型</strong>
					<span
						className="next-badge next-badge-accent"
						data-testid={NEXT_TESTIDS.wizardStepIndicator}
					>
						第 {w.step} / 3 步：
						{w.step === 1
							? "选择服务商"
							: w.step === 2
								? "填入 API Key 与模型"
								: "测试连通并开始"}
					</span>
				</div>

				<ErrorNotice error={w.error} />

				{w.step === 1 ? (
					<div className="next-stack">
						<p className="next-muted">
							选择一个模型服务商即可开始；若只想先逛逛，也可跳过并随时体验 0-LLM
							示例。
						</p>
						<div className="next-stack">
							{CHANNEL_PROVIDER_TEMPLATES.map((item) => (
								<button
									key={item.id}
									type="button"
									className="next-push-item"
									style={
										item.id === w.tpl.id
											? { borderColor: "var(--cinnabar)" }
											: undefined
									}
									data-testid={`${NEXT_TESTIDS.wizardProviderPrefix}${item.id}`}
									onClick={() => w.selectProvider(item)}
								>
									<span style={{ flex: 1 }}>
										<strong>{item.label}</strong>{" "}
										<span className="next-muted">· {item.note}</span>
									</span>
									{item.id === w.tpl.id ? (
										<span className="next-badge next-badge-accent">已选</span>
									) : null}
								</button>
							))}
						</div>
					</div>
				) : null}

				{w.step === 2 ? (
					<div className="next-stack">
						<label>
							<span className="next-muted">接口格式</span>
							<select
								className="next-select"
								value={w.apiFormat}
								data-testid={NEXT_TESTIDS.wizardApiSelect}
								onChange={(e) =>
									w.setApiFormat(e.target.value as ChannelApiFormat)
								}
							>
								{API_FORMAT_OPTIONS.map((opt) => (
									<option key={opt.value} value={opt.value}>
										{opt.label}
									</option>
								))}
							</select>
						</label>
						<label>
							<span className="next-muted">接口地址（Base URL）</span>
							<input
								className="next-input"
								value={w.baseUrl}
								data-testid={NEXT_TESTIDS.wizardBaseUrlInput}
								onChange={(e) => w.setBaseUrl(e.target.value)}
							/>
						</label>
						{w.tpl.requiresKey ? (
							<div className="next-row">
								<input
									type="password"
									autoComplete="off"
									className="next-input"
									style={{ flex: 1 }}
									placeholder={
										w.keySaved
											? "密钥已保存（输入新密钥可覆盖）"
											: "粘贴 API Key"
									}
									value={w.keyDraft}
									data-testid={NEXT_TESTIDS.wizardKeyInput}
									onChange={(e) => w.setKeyDraft(e.target.value)}
								/>
								<button
									type="button"
									className="next-btn"
									disabled={w.busy !== null}
									data-testid={NEXT_TESTIDS.wizardSaveKeyBtn}
									onClick={() => void w.saveKeyOnly()}
								>
									保存密钥
								</button>
							</div>
						) : (
							<span className="next-badge next-badge-accent">
								本地端点免密直连
							</span>
						)}
						<div className="next-row">
							<button
								type="button"
								className="next-btn"
								disabled={w.busy !== null}
								data-testid={NEXT_TESTIDS.wizardFetchModelsBtn}
								onClick={() => void w.fetchModels()}
							>
								{w.busy === "models" ? "拉取中…" : "拉取模型列表"}
							</button>
							{w.models.length > 0 ? (
								<input
									type="search"
									className="next-input"
									style={{ flex: 1 }}
									placeholder="筛选模型…"
									value={w.modelFilter}
									data-testid={NEXT_TESTIDS.wizardModelSearchInput}
									onChange={(e) => w.setModelFilter(e.target.value)}
								/>
							) : null}
						</div>
						{w.models.length > 0 ? (
							<select
								className="next-select"
								value={w.modelId}
								data-testid={NEXT_TESTIDS.wizardModelSelect}
								onChange={(e) => w.setModelId(e.target.value)}
							>
								{w.filteredModels.map((id) => (
									<option key={id} value={id}>
										{id}
									</option>
								))}
							</select>
						) : null}
						<label>
							<span className="next-muted">模型 ID</span>
							<input
								className="next-input"
								value={w.modelId}
								data-testid={NEXT_TESTIDS.wizardModelInput}
								onChange={(e) => w.setModelId(e.target.value)}
							/>
						</label>
					</div>
				) : null}

				{w.step === 3 ? (
					<div className="next-stack">
						<p className="next-muted">
							渠道：<strong>{w.tpl.label}</strong>（{w.baseUrl}） · 模型：
							<strong>{w.modelId}</strong>
						</p>
						<div className="next-row">
							<button
								type="button"
								className="next-btn"
								disabled={w.busy !== null}
								data-testid={NEXT_TESTIDS.wizardProbeBtn}
								onClick={() => void w.probe()}
							>
								{w.busy === "probe" ? "测通中…" : "测试连通"}
							</button>
						</div>
						{w.probeDiag ? (
							<output
								className={
									w.probeDiag.kind === "ok" ? "next-card" : "next-health-alert"
								}
								data-testid={NEXT_TESTIDS.wizardProbeResult}
								data-probe-kind={w.probeDiag.kind}
							>
								<strong>{w.probeDiag.title}</strong>
								<p>{w.probeDiag.detail}</p>
							</output>
						) : null}
					</div>
				) : null}

				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<div className="next-row">
						<button
							type="button"
							className="next-btn next-btn-ghost"
							data-testid={NEXT_TESTIDS.wizardDismissBtn}
							onClick={onClose}
						>
							稍后配置
						</button>
						{onPlayDemo ? (
							<button
								type="button"
								className="next-btn next-btn-ghost"
								data-testid={NEXT_TESTIDS.wizardDemoBtn}
								onClick={() => {
									onClose();
									onPlayDemo();
								}}
							>
								先体验 0-LLM 示例
							</button>
						) : null}
					</div>
					<div className="next-row">
						{w.step > 1 ? (
							<button
								type="button"
								className="next-btn"
								data-testid={NEXT_TESTIDS.wizardPrevBtn}
								onClick={() => w.setStep(w.step === 3 ? 2 : 1)}
							>
								上一步
							</button>
						) : null}
						{w.step === 1 ? (
							<button
								type="button"
								className="next-btn next-btn-primary"
								data-testid={NEXT_TESTIDS.wizardNextBtn}
								onClick={() => w.setStep(2)}
							>
								下一步
							</button>
						) : w.step === 2 ? (
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={w.busy !== null}
								data-testid={NEXT_TESTIDS.wizardNextBtn}
								onClick={() => void w.nextToProbe()}
							>
								{w.busy === "save" ? "保存中…" : "保存并测试"}
							</button>
						) : (
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={w.busy !== null}
								data-testid={NEXT_TESTIDS.wizardFinishBtn}
								onClick={() => void w.finish()}
							>
								完成并开始
							</button>
						)}
					</div>
				</div>
			</dialog>
		</div>
	);
}
