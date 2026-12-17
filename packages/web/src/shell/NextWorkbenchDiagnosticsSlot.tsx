import type {
	CompatActionHint,
	SandboxBridgeCapability,
	StoryCompatDiagnosticView,
	StoryCompatProfileId,
	StorySettings,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	memo,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import { api, storyDiagnosticsApi } from "../api";
import {
	RUNTIME_COMPUTE_PROFILE_OPTIONS,
	type RuntimeComputeProfile,
	loadRuntimeComputeProfile,
	saveRuntimeComputeProfile,
} from "../lib/compute-profile";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";
import { useToast } from "../lib/toast";
import { describeSandboxCapability } from "../sandbox/sandbox-diagnostics";
import { notifyStorySandboxRefresh } from "../sandbox/story-sandbox-context";
import {
	StoryCardPermissions,
	saveStoryCardPermission,
} from "./StoryCardPermissions";
import { NEXT_TESTIDS } from "./testids";

export interface NextWorkbenchDiagnosticsSlotProps {
	readonly storyId?: string;
	readonly settings?: StorySettings | null;
	readonly onProfileUpdated?: (view: StoryCompatDiagnosticView) => void;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onConfigureChannel?: () => void;
	readonly children?: ReactNode;
}

const PROFILE_OPTIONS: readonly {
	readonly id: StoryCompatProfileId;
	readonly label: string;
}[] = [
	{ id: "next-gen-native", label: "原生模式" },
	{ id: "native-brain-st-ui", label: "原生大脑 + 原卡界面" },
	{ id: "st-full-compat", label: "酒馆全兼容" },
];

const SEVERITY_LABELS: Readonly<
	Record<"info" | "warning" | "blocking", string>
> = {
	info: "说明",
	warning: "提示",
	blocking: "阻塞",
};

/** 不跨故事复用权限、诊断结果或请求状态。 */
export function NextWorkbenchDiagnosticsSlot(
	props: NextWorkbenchDiagnosticsSlotProps,
) {
	return <CurrentStoryDiagnosticsPanel key={props.storyId} {...props} />;
}

const CurrentStoryDiagnosticsPanel = memo(
	function CurrentStoryDiagnosticsPanel({
		storyId,
		onSettingsUpdated,
		onProfileUpdated,
		onConfigureChannel,
		children,
	}: NextWorkbenchDiagnosticsSlotProps) {
		const toast = useToast();
		const navCtx = useContext(UNSAFE_NavigationContext);
		const [view, setView] = useState<StoryCompatDiagnosticView | null>(null);
		const [loading, setLoading] = useState(false);
		const [busy, setBusy] = useState(false);
		const [errorText, setErrorText] = useState<string | null>(null);
		const [computeProfile, setComputeProfile] = useState<RuntimeComputeProfile>(
			() => loadRuntimeComputeProfile(storyId),
		);
		const active = useRef(false);
		useEffect(() => {
			active.current = true;
			return () => {
				active.current = false;
			};
		}, []);

		const refresh = useCallback(async () => {
			if (!storyId) return;
			setLoading(true);
			setErrorText(null);
			try {
				const next = await storyDiagnosticsApi.getStoryDiagnostics(storyId);
				setView(next);
			} catch (err) {
				setErrorText(err instanceof Error ? err.message : "读取导入体检卡失败");
			} finally {
				setLoading(false);
			}
		}, [storyId]);

		useEffect(() => {
			void refresh();
		}, [refresh]);

		const refreshStorySettings = useCallback(async () => {
			if (!storyId || !onSettingsUpdated) return;
			try {
				const nextSettings = await api.getSettings(storyId);
				if (active.current) onSettingsUpdated(nextSettings);
			} catch (error) {
				reportRuntimeDiagnostic({
					source: "web",
					operation: "workbench.settings-refresh",
					fallback: "保留当前设定并继续诊断卡交互",
					error,
				});
			}
		}, [storyId, onSettingsUpdated]);

		const applyChange = async (change: (id: string) => Promise<string>) => {
			if (!storyId || busy || !active.current) return;
			setBusy(true);
			setErrorText(null);
			try {
				const message = await change(storyId);
				notifyStorySandboxRefresh(storyId);
				if (active.current) toast(message);
			} catch (err) {
				if (!active.current) return;
				const message =
					err instanceof Error ? err.message : "未能保存本故事的设置";
				setErrorText(message);
				toast(message);
			} finally {
				setBusy(false);
			}
		};

		const handleSwitchProfile = (profileId: StoryCompatProfileId) =>
			applyChange(async (id) => {
				const next = await storyDiagnosticsApi.switchStoryCompatProfile(
					id,
					profileId,
				);
				if (next.storyId !== id) throw new Error("切换结果与当前故事不一致");
				onProfileUpdated?.(next);
				setView(next);
				await refreshStorySettings();
				return `已热切换运行档位（版本 r${next.scopeRevision}）`;
			});

		const savePermission = (
			capability: SandboxBridgeCapability,
			granted: boolean,
		) =>
			applyChange(async (id) => {
				const message = await saveStoryCardPermission(id, capability, granted);
				void refresh();
				return message;
			});

		const handleActionHint = (hint: CompatActionHint) => {
			if (hint.kind === "configure-channel") {
				if (onConfigureChannel) onConfigureChannel();
				else navCtx?.navigator.push("/settings");
			} else if (hint.kind === "switch-profile" && hint.targetProfileId) {
				void handleSwitchProfile(hint.targetProfileId);
			} else if (hint.kind === "authorize-sandbox" && hint.capability) {
				void savePermission(hint.capability, true);
			} else if (hint.kind === "trust-public-assets") {
				void applyChange(async (id) => {
					await api.trustSandboxPublicAssets(id, {
						...(hint.domains?.length ? { domains: [...hint.domains] } : {}),
					});
					await Promise.all([refresh(), refreshStorySettings()]);
					return "已启用原卡界面并放行公共资源域名";
				});
			}
		};

		const handleSelectComputeProfile = (next: RuntimeComputeProfile) => {
			const saved = saveRuntimeComputeProfile(next, {
				manualByPlayer: true,
				...(storyId ? { storyId } : {}),
			});
			setComputeProfile(saved);
			toast(
				`已切换后台计算档位：${RUNTIME_COMPUTE_PROFILE_OPTIONS.find((opt) => opt.id === saved)?.label ?? saved}`,
			);
		};

		if (!storyId) {
			if (!children) return null;
			return (
				<div data-testid={NEXT_TESTIDS.workbenchDiagnosticsSlot}>
					{children}
				</div>
			);
		}

		const showPermissions = view?.hasCardFrontend && view.sandboxEnabled;
		const actions =
			view?.actionHints.filter(
				(hint) => !showPermissions || hint.kind !== "authorize-sandbox",
			) ?? [];
		return (
			<div
				data-testid={NEXT_TESTIDS.workbenchDiagnosticsSlot}
				className="next-stack"
			>
				{showPermissions ? (
					<StoryCardPermissions
						storyId={storyId}
						busy={busy}
						onChange={savePermission}
					/>
				) : null}
				<section
					data-testid={NEXT_TESTIDS.workbenchDiagnosticsCard}
					className="next-card next-stack"
					style={{ padding: "10px", gap: "8px" }}
				>
					<div
						className="next-row"
						style={{ justifyContent: "space-between", alignItems: "center" }}
					>
						<strong>导入体检与模式卡</strong>
						{view ? (
							<span
								data-testid={NEXT_TESTIDS.diagnosticsTierBadge}
								data-tier={view.tier}
								className="next-badge"
							>
								{view.tierLabel} · r{view.scopeRevision}
							</span>
						) : (
							<span className="next-badge">
								{loading ? "体检中…" : "未就绪"}
							</span>
						)}
					</div>

					{errorText ? (
						<p className="next-muted" role="alert">
							{errorText}
						</p>
					) : null}

					{view ? (
						<>
							<div className="next-stack" style={{ gap: "4px" }}>
								{view.summaryLines.map((line) => (
									<div key={line} className="next-muted">
										{line}
									</div>
								))}
							</div>

							{view.unsupportedItems.length > 0 ? (
								<div className="next-stack" style={{ gap: "4px" }}>
									<strong style={{ fontSize: "12px" }}>
										待关注或暂不支持项（{view.unsupportedItems.length}）
									</strong>
									{view.unsupportedItems.map((item, idx) => (
										<div
											key={`${item.code}-${idx}`}
											className="next-row"
											style={{
												justifyContent: "space-between",
												alignItems: "flex-start",
												gap: "6px",
											}}
										>
											<span className="next-muted">
												{item.title}：{item.detail}
											</span>
											<span className="next-badge">
												{SEVERITY_LABELS[item.severity]}
											</span>
										</div>
									))}
								</div>
							) : null}

							<div className="next-stack" style={{ gap: "4px" }}>
								<strong style={{ fontSize: "12px" }}>
									运行档位热切换（无需重导）
								</strong>
								<div
									className="next-row"
									style={{ flexWrap: "wrap", gap: "6px" }}
								>
									{PROFILE_OPTIONS.map((opt) => {
										const active = view.currentProfileId === opt.id;
										const recommended = view.recommendedProfileId === opt.id;
										return (
											<button
												key={opt.id}
												type="button"
												disabled={busy}
												aria-pressed={active}
												data-testid={`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}${opt.id}`}
												className={active ? "next-btn-primary" : "next-btn"}
												onClick={() => void handleSwitchProfile(opt.id)}
											>
												{opt.label}
												{recommended && !active ? "（推荐）" : ""}
											</button>
										);
									})}
								</div>
							</div>

							{actions.length > 0 ? (
								<div className="next-stack" style={{ gap: "4px" }}>
									<strong style={{ fontSize: "12px" }}>一键处理建议</strong>
									<div
										className="next-row"
										style={{ flexWrap: "wrap", gap: "6px" }}
									>
										{actions.map((hint, idx) => (
											<button
												key={`${hint.kind}-${idx}`}
												type="button"
												disabled={busy}
												title={hint.description}
												data-testid={`${NEXT_TESTIDS.diagnosticsActionHintPrefix}${hint.kind}`}
												className="next-btn"
												onClick={() => void handleActionHint(hint)}
											>
												{hint.kind === "authorize-sandbox" && hint.capability
													? `授权${describeSandboxCapability(hint.capability)}`
													: hint.label}
											</button>
										))}
									</div>
								</div>
							) : null}
						</>
					) : null}

					<div className="next-stack" style={{ gap: "4px" }}>
						<strong style={{ fontSize: "12px" }}>
							后台算力档位（仅手动切换）
						</strong>
						<div className="next-row" style={{ flexWrap: "wrap", gap: "6px" }}>
							{RUNTIME_COMPUTE_PROFILE_OPTIONS.map((opt) => {
								const active = computeProfile === opt.id;
								return (
									<button
										key={opt.id}
										type="button"
										aria-pressed={active}
										title={opt.summary}
										data-testid={`${NEXT_TESTIDS.diagnosticsComputeProfilePrefix}${opt.id}`}
										className={active ? "next-btn-primary" : "next-btn"}
										onClick={() => handleSelectComputeProfile(opt.id)}
									>
										{opt.label}
									</button>
								);
							})}
						</div>
					</div>
				</section>
				{children}
			</div>
		);
	},
);
