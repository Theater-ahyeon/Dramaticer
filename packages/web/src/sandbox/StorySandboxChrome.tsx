import { useEffect, useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { api } from "../api";
import { workbenchPathForTab } from "../shell/workbench-navigation";
import type { SandboxDiagnosticItem } from "./sandbox-diagnostics";
import {
	type StorySandboxOpenMode,
	type StorySandboxViewMode,
	useSplitSandboxViewport,
} from "./story-sandbox-context";

export {
	CardBootLauncher,
	CardBootStubFloorCard,
	FloatingCardLauncher,
	SandboxInlineFloorSlot,
	SandboxScriptButtonsBar,
	useAutoOpenCardBootWizard,
} from "./StorySandboxLaunchers";

export function SandboxSettingsLink({
	storyId,
	label = "权限设置",
	onNavigate,
}: {
	readonly storyId: string;
	readonly label?: string;
	readonly onNavigate?: () => void;
}) {
	const inRouter = useInRouterContext();
	const target = workbenchPathForTab(storyId, "inspector");
	if (!target) return null;
	if (inRouter) {
		return (
			<Link to={target} className="btn ghost sm" onClick={onNavigate}>
				{label}
			</Link>
		);
	}
	return (
		<a href={target} className="btn ghost sm" onClick={onNavigate}>
			{label}
		</a>
	);
}

export function StorySandboxBar({
	storyId,
	panelTitle,
	hasVisibleUi,
	openMode,
	onSetViewMode,
	onReload,
	onDisable,
	onClose,
}: {
	readonly storyId: string;
	readonly panelTitle: string;
	readonly hasVisibleUi: boolean;
	readonly openMode: StorySandboxOpenMode;
	readonly onSetViewMode: (mode: StorySandboxViewMode) => void;
	readonly onReload: () => void;
	readonly onDisable: () => Promise<void>;
	readonly onClose: () => void;
}) {
	const [menuOpen, setMenuOpen] = useState(false);
	const [confirmDisable, setConfirmDisable] = useState(false);

	useEffect(() => {
		if (openMode === "closed") {
			setMenuOpen(false);
			setConfirmDisable(false);
		}
	}, [openMode]);

	useEffect(() => {
		if (!menuOpen) return;
		const onPointer = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target !== null && target.closest(".story-sandbox-more") === null) {
				setMenuOpen(false);
				setConfirmDisable(false);
			}
		};
		window.addEventListener("pointerdown", onPointer);
		return () => window.removeEventListener("pointerdown", onPointer);
	}, [menuOpen]);

	const splitWide = useSplitSandboxViewport();
	const sideMode: StorySandboxViewMode = splitWide ? "split" : "drawer";
	const isSideActive = openMode === "split" || openMode === "drawer";

	return (
		<header className="story-sandbox-bar">
			<strong className="story-sandbox-title">
				<span>{panelTitle}</span>
				{hasVisibleUi ? (
					<span className="story-sandbox-ui-badge">已就绪</span>
				) : null}
			</strong>
			<div className="story-sandbox-bar-actions">
				<fieldset className="story-sandbox-modes" aria-label="原卡面板视图">
					<button
						type="button"
						className={isSideActive ? "cmp-pill active" : "cmp-pill"}
						aria-pressed={isSideActive}
						title={
							sideMode === "split"
								? "左右分屏：边看正文边操作原卡面板"
								: "右侧抽屉视图"
						}
						onClick={() => onSetViewMode(sideMode)}
					>
						{sideMode === "split" ? "分屏" : "抽屉"}
					</button>
					<button
						type="button"
						className={openMode === "modal" ? "cmp-pill active" : "cmp-pill"}
						aria-pressed={openMode === "modal"}
						title="居中宽弹窗视图"
						onClick={() => onSetViewMode("modal")}
					>
						弹窗
					</button>
					<button
						type="button"
						className={
							openMode === "fullscreen" ? "cmp-pill active" : "cmp-pill"
						}
						aria-pressed={openMode === "fullscreen"}
						title="全屏沉浸视图"
						onClick={() => onSetViewMode("fullscreen")}
					>
						全屏
					</button>
				</fieldset>
				<button
					type="button"
					className="btn ghost sm"
					aria-label="重新加载原卡界面"
					title="重新加载原卡界面"
					onClick={onReload}
				>
					↻
				</button>
				<div className="story-sandbox-more">
					<button
						type="button"
						className="btn ghost sm"
						aria-label="更多原卡面板操作"
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						onClick={() => {
							setConfirmDisable(false);
							setMenuOpen((v) => !v);
						}}
					>
						⋯
					</button>
					{menuOpen ? (
						<div
							className="pushmenu story-sandbox-menu"
							role="menu"
							aria-label="原卡面板选项"
						>
							<SandboxSettingsLink
								storyId={storyId}
								label="原卡权限设置"
								onNavigate={() => {
									setMenuOpen(false);
									onClose();
								}}
							/>
							{confirmDisable ? (
								<div className="story-sandbox-confirm">
									<button
										type="button"
										className="btn sm danger"
										onClick={() => {
											setConfirmDisable(false);
											setMenuOpen(false);
											void onDisable();
										}}
									>
										确认停用
									</button>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmDisable(false)}
									>
										取消
									</button>
								</div>
							) : (
								<button
									type="button"
									role="menuitem"
									className="danger"
									onClick={() => setConfirmDisable(true)}
								>
									停用原卡前端
								</button>
							)}
						</div>
					) : null}
				</div>
				<button type="button" className="btn sm" onClick={onClose}>
					收起
				</button>
			</div>
		</header>
	);
}

export function StorySandboxDiagnostics({
	storyId,
	diagnostics,
	actionBusyId,
	onRunAction,
	onReload,
	onCloseHost,
	onDismiss,
}: {
	readonly storyId: string;
	readonly diagnostics: readonly SandboxDiagnosticItem[];
	readonly actionBusyId: string | null;
	readonly onRunAction: (
		busyId: string,
		fn: () => Promise<void>,
		successMessage: string,
	) => Promise<void>;
	readonly onReload: () => void;
	readonly onCloseHost: () => void;
	readonly onDismiss: (id: string) => void;
}) {
	const [confirmDynamicEval, setConfirmDynamicEval] = useState(false);

	if (diagnostics.length === 0) return null;

	return (
		<div className="story-sandbox-diag" data-testid="story-sandbox-diagnostics">
			{diagnostics.map((item) => (
				<div
					key={item.id}
					className={
						item.kind === "csp-eval" || item.kind === "runtime-error"
							? "story-sandbox-diag-card warn"
							: "story-sandbox-diag-card"
					}
				>
					<div className="story-sandbox-diag-body">
						<strong>{item.title}</strong>
						<p>{item.detail}</p>
					</div>
					<div className="story-sandbox-diag-actions">
						{item.kind === "csp-eval" ? (
							confirmDynamicEval ? (
								<span className="story-sandbox-confirm">
									<button
										type="button"
										className="btn sm danger"
										disabled={actionBusyId !== null}
										onClick={() => {
											setConfirmDynamicEval(false);
											void onRunAction(
												item.id,
												async () => {
													await api.updateSandboxDynamicEval(storyId, true);
												},
												"已对当前故事允许动态脚本，正在重新加载",
											);
										}}
									>
										确认开启（仅本故事）
									</button>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmDynamicEval(false)}
									>
										取消
									</button>
								</span>
							) : (
								<button
									type="button"
									className="btn sm gold"
									disabled={actionBusyId !== null}
									onClick={() => setConfirmDynamicEval(true)}
								>
									允许动态脚本（高风险）
								</button>
							)
						) : null}
						{item.kind === "blocked-domain" && item.suggestedGroup !== "api" ? (
							<button
								type="button"
								className="btn sm gold"
								disabled={actionBusyId !== null}
								onClick={() =>
									void onRunAction(
										item.id,
										async () => {
											await api.trustSandboxPublicAssets(storyId, {
												enableSandbox: true,
												domains: [item.domain],
											});
										},
										`已允许外部资源 ${item.domain}`,
									)
								}
							>
								允许外部资源
							</button>
						) : null}
						{item.kind === "blocked-domain" && item.suggestedGroup === "api" ? (
							<button
								type="button"
								className="btn sm gold"
								disabled={actionBusyId !== null}
								onClick={() =>
									void onRunAction(
										item.id,
										async () => {
											await api.updateSandboxDomain(
												storyId,
												item.domain,
												true,
												"media",
											);
											await api.updateSandboxDomain(
												storyId,
												item.domain,
												true,
												"cdn",
											);
											await api.updateSandboxDomain(
												storyId,
												item.domain,
												true,
												"api",
											);
										},
										`已对本故事允许联网域名 ${item.domain}`,
									)
								}
							>
								允许联网（仅本故事）
							</button>
						) : null}
						{item.kind === "missing-capability" ? (
							<button
								type="button"
								className="btn sm gold"
								disabled={actionBusyId !== null}
								onClick={() =>
									void onRunAction(
										item.id,
										async () => {
											await api.updateSandboxCapability(
												storyId,
												item.capability,
												true,
											);
										},
										`已授予权限：${item.title.replace(/^缺少权限：/, "")}`,
									)
								}
							>
								授予此项权限
							</button>
						) : null}
						{item.kind === "runtime-error" ||
						item.kind === "security-parent" ? (
							<button type="button" className="btn ghost sm" onClick={onReload}>
								重新加载
							</button>
						) : null}
						<SandboxSettingsLink storyId={storyId} onNavigate={onCloseHost} />
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => onDismiss(item.id)}
						>
							忽略
						</button>
					</div>
				</div>
			))}
		</div>
	);
}
