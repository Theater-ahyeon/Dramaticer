import { useEffect, useRef } from "react";
import { useStorySandboxHost } from "./story-sandbox-context";
import {
	type SandboxChatSlot,
	isCardBootStubFloor,
} from "./story-sandbox-sync";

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

/**
 * 受控楼层内嵌挂点：当角色卡后台脚本直接向 `#chat .mes[mesid="N"] .mes_text` 注入 UI（如《银麒赎世》），
 * 在对应楼层预留等高舞台并与常驻 `StorySandboxHost` iframe 几何停靠，零重载、零白弹窗遮挡。
 */
export function SandboxInlineFloorSlot({
	nodeId,
	slot,
	onExpand,
	onSplit,
	onShowRaw,
}: {
	readonly nodeId: string;
	readonly slot: SandboxChatSlot;
	readonly onExpand: () => void;
	readonly onSplit: () => void;
	readonly onShowRaw: () => void;
}) {
	const sandboxHost = useStorySandboxHost();
	const stageRef = useRef<HTMLDivElement | null>(null);
	const docked = sandboxHost.openMode === "closed";

	useEffect(() => {
		if (!docked) {
			sandboxHost.registerInlineSlotElement(nodeId, null);
			return;
		}
		sandboxHost.registerInlineSlotElement(nodeId, stageRef.current);
		return () => {
			sandboxHost.registerInlineSlotElement(nodeId, null);
		};
	}, [docked, nodeId, sandboxHost.registerInlineSlotElement]);

	return (
		<div
			className="sandbox-floor-slot"
			data-testid="sandbox-floor-slot"
			data-floor-message-id={slot.messageId}
		>
			<div className="sandbox-floor-slot-bar">
				<span className="sandbox-floor-slot-label">
					<span className="sandbox-live-dot" aria-hidden="true" />
					原卡楼层界面
				</span>
				<div className="sandbox-floor-slot-actions">
					<button type="button" className="btn ghost sm" onClick={onSplit}>
						分屏
					</button>
					<button type="button" className="btn ghost sm" onClick={onExpand}>
						放大
					</button>
					<button type="button" className="btn ghost sm" onClick={onShowRaw}>
						查看原文
					</button>
				</div>
			</div>
			<div
				ref={stageRef}
				className="sandbox-floor-slot-stage"
				style={{ height: `${slot.height}px` }}
			>
				{docked ? null : (
					<div className="sandbox-floor-slot-detached">
						<span>原卡楼层界面已在独立视图中打开</span>
					</div>
				)}
			</div>
		</div>
	);
}

/** 检测第 1 楼是否为原卡启动占位，并在原卡主界面首次挂载且未内嵌楼层槽位时自动弹出宽窗向导一次。 */
export function useAutoOpenCardBootWizard(
	storyId: string,
	active: boolean,
	firstFloorRaw: string,
	totalFloors: number,
	hasFirstFloorFrame = false,
): boolean {
	const sandboxHost = useStorySandboxHost();
	const autoOpenedRef = useRef<string | null>(null);
	const handedOffInlineRef = useRef<string | null>(null);
	const isBootStub = isCardBootStubFloor(
		firstFloorRaw,
		totalFloors,
		sandboxHost.enabled,
		hasFirstFloorFrame,
	);
	const hasInlineFloorSlot = sandboxHost.chatSlots.length > 0;
	// 若 6 MB 级重卡在自动弹窗之后才完成 #chat .mes[mesid="0"] 挂载，无缝交回首楼内嵌槽位停靠，消除多余白弹窗。
	useEffect(() => {
		if (
			!active ||
			!hasInlineFloorSlot ||
			autoOpenedRef.current !== storyId ||
			handedOffInlineRef.current === storyId ||
			sandboxHost.openMode !== "modal"
		) {
			return;
		}
		handedOffInlineRef.current = storyId;
		sandboxHost.closeHost();
	}, [
		active,
		hasInlineFloorSlot,
		sandboxHost.openMode,
		sandboxHost.closeHost,
		storyId,
	]);
	useEffect(() => {
		if (
			!active ||
			!isBootStub ||
			hasInlineFloorSlot ||
			!sandboxHost.hasVisibleUi ||
			sandboxHost.openMode !== "closed" ||
			autoOpenedRef.current === storyId
		) {
			return;
		}
		const timer = window.setTimeout(() => {
			if (autoOpenedRef.current === storyId) return;
			autoOpenedRef.current = storyId;
			sandboxHost.openHost(undefined, "modal");
		}, 600);
		return () => window.clearTimeout(timer);
	}, [
		active,
		isBootStub,
		hasInlineFloorSlot,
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

/** 收起原卡面板后的边缘悬浮入口：优先按卡片挂载的独立浮件展示非阻塞胶囊，避免无 UI 脚本出现空白入口。 */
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
	const widgets = sandboxHost.floatingWidgets.slice(0, 4);
	if (
		sandboxHost.chatSlots.length > 0 &&
		widgets.length === 0 &&
		sandboxHost.diagnosticCount === 0
	) {
		return null;
	}
	if (widgets.length > 0) {
		return (
			<div
				className="sandbox-widget-dock"
				role="toolbar"
				aria-label="原卡悬浮面板入口"
				data-testid="sandbox-widget-dock"
			>
				{widgets.map((widget) => (
					<button
						key={widget.id}
						type="button"
						className="sandbox-widget-pill"
						data-testid="sandbox-floating-widget"
						data-widget-id={widget.id}
						title={`打开${widget.label}`}
						onClick={() => sandboxHost.focusFloatingWidget(widget.id)}
					>
						<span className="sandbox-live-dot" aria-hidden="true" />
						<span>{widget.label}</span>
						{widget.badge ? (
							<span className="sandbox-fab-badge">{widget.badge}</span>
						) : null}
					</button>
				))}
				{sandboxHost.diagnosticCount > 0 ? (
					<button
						type="button"
						className="sandbox-fab"
						data-testid="sandbox-floating-launcher"
						title="查看原卡面板诊断"
						onClick={() =>
							sandboxHost.openHost(undefined, isBootStub ? "modal" : undefined)
						}
					>
						<span>诊断</span>
						<span className="sandbox-fab-badge">
							{sandboxHost.diagnosticCount}
						</span>
					</button>
				) : null}
			</div>
		);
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
