import { useEffect, useRef, useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { api } from "../api";
import type { SandboxDiagnosticItem } from "./sandbox-diagnostics";
import {
	type StorySandboxOpenMode,
	type StorySandboxViewMode,
	useSplitSandboxViewport,
	useStorySandboxHost,
} from "./story-sandbox-context";
import { isCardBootStubFloor } from "./story-sandbox-sync";

export function SandboxSettingsLink({
	storyId,
	label = "权限设置",
	onNavigate,
}: {
	readonly storyId: string;
	readonly label?: string;
	readonly onNavigate: () => void;
}) {
	const inRouter = useInRouterContext();
	const target = `/stories/${encodeURIComponent(storyId)}/lore?tab=sandbox`;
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

/** 启动引导占位楼层友好卡片：替代原始的「YINQI_BOOT / 脚本未启用」警告文本，保留随时查看原文入口（I4/I8）。 */
export function CardBootStubFloorCard({
	hasVisibleUi,
	onOpenWizard,
	onShowRaw,
}: {
	readonly hasVisibleUi: boolean;
	readonly onOpenWizard: () => void;
	readonly onShowRaw: () => void;
}) {
	return (
		<div className="sandbox-boot-card" data-testid="card-boot-stub-floor">
			<div className="sandbox-boot-meta">
				<strong>
					{hasVisibleUi ? "原卡交互启动界面已就绪" : "正在载入原卡交互界面…"}
				</strong>
				<p className="muted">
					本角色卡通过原卡面板完成开局配置与系统交互；完成引导或直接在下方输入第一句话即可开始剧情。
				</p>
			</div>
			<div className="sandbox-notice-actions">
				<button type="button" className="btn gold sm" onClick={onOpenWizard}>
					{hasVisibleUi ? "打开原卡启动界面" : "查看原卡面板"}
				</button>
				<button type="button" className="btn ghost sm" onClick={onShowRaw}>
					查看原始文本
				</button>
			</div>
		</div>
	);
}

/** 检测第 1 楼是否为原卡启动占位，并在原卡主界面首次挂载时自动弹出宽窗向导一次。 */
export function useAutoOpenCardBootWizard(
	storyId: string,
	active: boolean,
	firstFloorRaw: string,
	totalFloors: number,
	hasFirstFloorFrame = false,
): boolean {
	const sandboxHost = useStorySandboxHost();
	const autoOpenedRef = useRef<string | null>(null);
	const isBootStub = isCardBootStubFloor(
		firstFloorRaw,
		totalFloors,
		sandboxHost.enabled,
		hasFirstFloorFrame,
	);
	useEffect(() => {
		if (
			!active ||
			!isBootStub ||
			!sandboxHost.hasVisibleUi ||
			sandboxHost.openMode !== "closed" ||
			autoOpenedRef.current === storyId
		) {
			return;
		}
		autoOpenedRef.current = storyId;
		sandboxHost.openHost(undefined, "modal");
	}, [
		active,
		isBootStub,
		sandboxHost.hasVisibleUi,
		sandboxHost.openMode,
		sandboxHost.openHost,
		storyId,
	]);
	return isBootStub;
}

/** 组合组件：处理首楼原卡启动向导自动弹出 + 面板收起时的悬浮快捷球。 */
export function CardBootLauncher({
	storyId,
	active,
	firstFloorRaw,
	totalFloors,
	hasFirstFloorFrame = false,
}: {
	readonly storyId: string;
	readonly active: boolean;
	readonly firstFloorRaw: string;
	readonly totalFloors: number;
	readonly hasFirstFloorFrame?: boolean;
}) {
	const isBootStub = useAutoOpenCardBootWizard(
		storyId,
		active,
		firstFloorRaw,
		totalFloors,
		hasFirstFloorFrame,
	);
	return <FloatingCardLauncher isBootStub={isBootStub} />;
}

/** 收起原卡面板后的悬浮快捷球：仅在原卡确实挂载了可见界面或有待处理诊断时展示，避免无 UI 后台脚本出现空白入口。 */
export function FloatingCardLauncher({
	isBootStub = false,
}: {
	readonly isBootStub?: boolean;
}) {
	const sandboxHost = useStorySandboxHost();
	if (
		!sandboxHost.enabled ||
		sandboxHost.openMode !== "closed" ||
		(!sandboxHost.hasVisibleUi && sandboxHost.diagnosticCount === 0)
	) {
		return null;
	}
	const label = sandboxHost.hasVisibleUi ? "原卡界面" : "原卡面板";
	return (
		<button
			type="button"
			className="sandbox-fab"
			data-testid="sandbox-floating-launcher"
			title={`打开${label}`}
			onClick={() =>
				sandboxHost.openHost(undefined, isBootStub ? "modal" : undefined)
			}
		>
			{sandboxHost.hasVisibleUi ? (
				<span className="sandbox-live-dot" aria-hidden="true" />
			) : null}
			<span>{label}</span>
			{sandboxHost.diagnosticCount > 0 ? (
				<span className="sandbox-fab-badge">{sandboxHost.diagnosticCount}</span>
			) : null}
		</button>
	);
}

/** 原卡脚本快捷按钮栏（等价酒馆 `#qr--bar`）：将卡片注册的「存档/读档/重算变量/论坛」等按钮自然停靠在输入台上方。 */
export function SandboxScriptButtonsBar() {
	const sandboxHost = useStorySandboxHost();
	if (!sandboxHost.enabled || sandboxHost.scriptButtons.length === 0) {
		return null;
	}
	return (
		<div
			className="sandbox-script-bar"
			role="toolbar"
			aria-label="原卡脚本快捷操作"
			data-testid="sandbox-script-buttons-bar"
		>
			{sandboxHost.scriptButtons.map((btn) => (
				<button
					key={`${btn.scriptId}::${btn.name}`}
					type="button"
					className="btn ghost sm sandbox-script-pill"
					onClick={() =>
						sandboxHost.triggerScriptButton(btn.scriptId, btn.name)
					}
				>
					{btn.name}
				</button>
			))}
		</div>
	);
}
