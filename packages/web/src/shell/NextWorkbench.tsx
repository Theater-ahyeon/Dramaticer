import type {
	AssistantConversationView,
	DirectionView,
	NodeContextDetailView,
	SandboxRejectionsView,
	StoryLoreView,
	StoryMemoryView,
	StorySettings,
	StoryTree,
	WritingMode,
} from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	memo,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { AssistantApiClient, api } from "../api";
import {
	RUNTIME_COMPUTE_PROFILE_OPTIONS,
	type RuntimeComputeProfile,
	loadRuntimeComputeProfile,
	saveRuntimeComputeProfile,
} from "../lib/compute-profile";
import { useOverlay } from "../lib/overlay-stack";
import type { WorkbenchTab } from "../lib/shell-store";
import { exportStoryTemplateFile } from "../lib/story-export";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

const LazyPanelStudio = lazy(() =>
	import("../features/panel-studio/PanelStudio").then((m) => ({
		default: m.PanelStudio,
	})),
);
const LazyAudioBgmStudio = lazy(() =>
	import("../features/audio-bgm/AudioBgmStudio").then((m) => ({
		default: m.AudioBgmStudio,
	})),
);

export const WORKBENCH_TABS: readonly {
	readonly id: WorkbenchTab;
	readonly label: string;
}[] = [
	{ id: "memory", label: "记忆" },
	{ id: "director", label: "导演" },
	{ id: "timeline", label: "时空" },
	{ id: "settings", label: "设定与写作" },
	{ id: "inspector", label: "检视器" },
	{ id: "assistant", label: "助手" },
];

export interface NextWorkbenchProps {
	readonly storyId: string;
	readonly storyTitle?: string;
	readonly headNodeId: string | null;
	readonly open: boolean;
	readonly activeTab: WorkbenchTab;
	readonly isDesktop: boolean;
	readonly isStreaming: boolean;
	readonly settings: StorySettings | null;
	readonly direction: DirectionView | null;
	readonly onClose: () => void;
	readonly onSelectTab: (tab: WorkbenchTab) => void;
	readonly onSwitchHead: (nodeId: string) => void;
	readonly onChangeMode: (mode: WritingMode) => void;
	readonly onToggleStateLock: (item: {
		readonly path: readonly string[];
		readonly value: unknown;
		readonly nextLocked: boolean;
		readonly editRevision?: number;
	}) => Promise<void>;
}

/**
 * 统一工作台（U5）：
 * - 桌面端（>=1200px）为右栏面板，移动端（<1200px）为底屉，始终为同一个组件；
 * - 6 签：记忆 / 导演 / 时空 / 设定与写作 / 检视器 / 助手；
 * - 技术术语（Trace / Context / Token / Cache / Sandbox）仅允许出现在「检视器」签内。
 */
export const NextWorkbench = memo(function NextWorkbench({
	storyId,
	storyTitle,
	headNodeId,
	open,
	activeTab,
	isDesktop,
	isStreaming,
	settings,
	direction,
	onClose,
	onSelectTab,
	onSwitchHead,
	onChangeMode,
	onToggleStateLock,
}: NextWorkbenchProps) {
	const toast = useToast();
	const assistantApi = useMemo(() => new AssistantApiClient(), []);

	const [memory, setMemory] = useState<StoryMemoryView | null>(null);
	const [tree, setTree] = useState<StoryTree | null>(null);
	const [lore, setLore] = useState<StoryLoreView | null>(null);
	const [contextDetail, setContextDetail] =
		useState<NodeContextDetailView | null>(null);
	const [rejections, setRejections] = useState<SandboxRejectionsView | null>(
		null,
	);
	const [conversations, setConversations] = useState<
		readonly AssistantConversationView[]
	>([]);
	const [loadingTab, setLoadingTab] = useState(false);
	const [computeProfile, setComputeProfile] = useState<RuntimeComputeProfile>(
		() => loadRuntimeComputeProfile(storyId),
	);
	const [studioPanel, setStudioPanel] = useState<"none" | "panel" | "audio">(
		"none",
	);

	useEffect(() => {
		setComputeProfile(loadRuntimeComputeProfile(storyId));
	}, [storyId]);

	// 移动端底屉登记到 OverlayStack，Esc 优先关闭顶层抽屉。
	useOverlay({
		id: "next-workbench-drawer",
		open: open && !isDesktop,
		onClose,
		kind: "drawer",
	});

	const loadActiveTab = useCallback(async () => {
		if (!open || !storyId) return;
		setLoadingTab(true);
		try {
			if (activeTab === "memory") {
				const mem = await api.getStoryMemory(storyId);
				setMemory(mem);
			} else if (activeTab === "timeline") {
				// 仅在打开「时空」签时懒加载分支树，避免 Play 首屏与单轮期间产生 /tree 请求。
				const t = await api.getTreeLazy(storyId);
				setTree(t);
			} else if (activeTab === "settings") {
				const l = await api.getLore(storyId);
				setLore(l);
			} else if (activeTab === "inspector") {
				const [ctxRes, rejRes] = await Promise.allSettled([
					headNodeId
						? api.getNodeContextDetail(headNodeId)
						: Promise.resolve(null),
					api.getSandboxRejections(storyId),
				]);
				if (ctxRes.status === "fulfilled") setContextDetail(ctxRes.value);
				if (rejRes.status === "fulfilled") setRejections(rejRes.value);
			} else if (activeTab === "assistant") {
				const list = await assistantApi.listConversations({
					storyId,
					limit: 10,
				});
				setConversations(list.conversations);
			}
		} catch (err) {
			toast(err instanceof Error ? err.message : "加载工作台数据失败");
		} finally {
			setLoadingTab(false);
		}
	}, [open, storyId, activeTab, headNodeId, assistantApi, toast]);

	useEffect(() => {
		void loadActiveTab();
	}, [loadActiveTab]);

	if (!open) return null;

	const content = (
		<aside
			className="next-workbench"
			data-layout={isDesktop ? "panel" : "drawer"}
			aria-label="工作台"
			data-testid={NEXT_TESTIDS.workbench}
		>
			<div className="next-workbench-head">
				<strong>工作台</strong>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					data-testid={NEXT_TESTIDS.workbenchCloseBtn}
					onClick={onClose}
				>
					收起
				</button>
			</div>

			<div className="next-tabs" role="tablist" aria-label="工作台标签">
				{WORKBENCH_TABS.map((tab) => (
					<button
						key={tab.id}
						type="button"
						role="tab"
						className="next-tab"
						aria-selected={activeTab === tab.id}
						data-testid={`${NEXT_TESTIDS.workbenchTabPrefix}${tab.id}`}
						onClick={() => onSelectTab(tab.id)}
					>
						{tab.label}
					</button>
				))}
			</div>

			<div
				className="next-workbench-body"
				role="tabpanel"
				data-testid={`${NEXT_TESTIDS.workbenchPanelPrefix}${activeTab}`}
			>
				{loadingTab ? <p className="next-muted">加载中…</p> : null}

				{activeTab === "memory" ? (
					<div className="next-stack">
						{isStreaming ? (
							<div
								className="next-badge next-badge-accent"
								data-testid={NEXT_TESTIDS.workbenchLockNotice}
							>
								流式期间允许修改锁定项，本轮落定后生效
							</div>
						) : null}
						<strong>状态与事实（{memory?.state.length ?? 0}）</strong>
						{memory && memory.state.length > 0 ? (
							memory.state.slice(0, 20).map((item) => (
								<div
									key={item.target}
									className="next-card next-row"
									style={{
										justifyContent: "space-between",
										padding: "8px 10px",
									}}
								>
									<div>
										<div>
											<strong>{item.item}</strong>：{String(item.value ?? "—")}
										</div>
										<div className="next-muted">
											{item.target} · {item.locked ? "已锁定" : "自动维护"}
										</div>
									</div>
									<button
										type="button"
										className="next-btn"
										onClick={() =>
											void onToggleStateLock({
												path: item.path,
												value: item.value,
												nextLocked: !item.locked,
												editRevision: memory.editRevision,
											}).then(() => loadActiveTab())
										}
									>
										{item.locked ? "解锁" : "锁定"}
									</button>
								</div>
							))
						) : (
							<p className="next-muted">暂无状态记录</p>
						)}

						<strong>秘密（{memory?.secrets.length ?? 0}）</strong>
						{memory && memory.secrets.length > 0 ? (
							memory.secrets.slice(0, 8).map((sec) => (
								<div
									key={sec.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{sec.text}</div>
									<div className="next-muted">
										知情者：{sec.knowers.join("、") || "无人"}
									</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无秘密条目</p>
						)}
					</div>
				) : null}

				{activeTab === "director" ? (
					<div className="next-stack">
						<strong>剧情走向</strong>
						{direction && direction.wants.length > 0 ? (
							direction.wants.map((line) => (
								<div
									key={line.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{line.text}</div>
									<div className="next-muted">
										{line.label} · {line.done ? "已达成" : "进行中"}
									</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无想发生的剧情线</p>
						)}
						<strong>开放伏笔与因果线</strong>
						{direction && direction.opens.length > 0 ? (
							direction.opens.map((line) => (
								<div
									key={line.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{line.text}</div>
									<div className="next-muted">{line.label}</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无未收伏笔</p>
						)}
					</div>
				) : null}

				{activeTab === "timeline" ? (
					<div className="next-stack">
						<strong>时空分支（{tree?.nodes.length ?? 0} 楼）</strong>
						{tree && tree.nodes.length > 0 ? (
							tree.nodes.slice(-24).map((node) => (
								<button
									key={node.id}
									type="button"
									className="next-push-item"
									onClick={() => onSwitchHead(node.id)}
								>
									<span className="next-badge">
										{node.id === headNodeId
											? "当前"
											: node.role === "user"
												? "你"
												: "叙事"}
									</span>
									<span>{node.preview.slice(0, 48)}</span>
								</button>
							))
						) : (
							<p className="next-muted">尚未产生楼层分支</p>
						)}
					</div>
				) : null}

				{activeTab === "settings" ? (
					<div className="next-stack">
						<strong>本故事写法</strong>
						<div className="next-row">
							{(
								[
									["fast", "快速"],
									["plan", "规划"],
									["deep", "深度"],
								] as const
							).map(([mode, label]) => (
								<button
									key={mode}
									type="button"
									className={
										settings?.turnMode === mode
											? "next-btn next-btn-primary"
											: "next-btn"
									}
									onClick={() => onChangeMode(mode)}
								>
									{label}
								</button>
							))}
						</div>
						<strong>后台算力档位（I11 默认精简，仅手动放宽）</strong>
						<select
							className="next-select"
							aria-label="后台算力档位"
							value={computeProfile}
							data-testid={NEXT_TESTIDS.computeProfileSelect}
							onChange={(event) => {
								const next = saveRuntimeComputeProfile(
									event.target.value as RuntimeComputeProfile,
									{ manualByPlayer: true, storyId },
								);
								setComputeProfile(next);
								toast(`已手动切换后台算力档位：${next}`);
							}}
						>
							{RUNTIME_COMPUTE_PROFILE_OPTIONS.map((opt) => (
								<option key={opt.id} value={opt.id}>
									{opt.label}（{opt.badge}）
								</option>
							))}
						</select>
						<strong>工坊与模板导出</strong>
						<div className="next-row">
							<button
								type="button"
								className={
									studioPanel === "panel"
										? "next-btn next-btn-primary"
										: "next-btn"
								}
								data-testid={NEXT_TESTIDS.workbenchPanelStudioBtn}
								onClick={() =>
									setStudioPanel((v) => (v === "panel" ? "none" : "panel"))
								}
							>
								Luker 面板工坊
							</button>
							<button
								type="button"
								className={
									studioPanel === "audio"
										? "next-btn next-btn-primary"
										: "next-btn"
								}
								data-testid={NEXT_TESTIDS.workbenchAudioStudioBtn}
								onClick={() =>
									setStudioPanel((v) => (v === "audio" ? "none" : "audio"))
								}
							>
								语音与 BGM
							</button>
							<button
								type="button"
								className="next-btn"
								data-testid={NEXT_TESTIDS.exportTemplateBtn}
								onClick={() =>
									void exportStoryTemplateFile(storyId, {
										fallbackTitle: storyTitle,
									})
								}
							>
								导出 .dramaticer 模板
							</button>
						</div>
						{studioPanel === "panel" ? (
							<Suspense fallback={<p className="next-muted">加载面板工坊…</p>}>
								<LazyPanelStudio />
							</Suspense>
						) : studioPanel === "audio" ? (
							<Suspense fallback={<p className="next-muted">加载音频工坊…</p>}>
								<LazyAudioBgmStudio />
							</Suspense>
						) : null}
						<strong>本故事设定（{lore?.entries.length ?? 0}）</strong>
						{lore && lore.entries.length > 0 ? (
							lore.entries.slice(0, 12).map((entry) => (
								<div
									key={entry.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{entry.name}</div>
									<div className="next-muted">
										{entry.constant ? "常驻" : "按需触发"}
									</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无设定条目</p>
						)}
					</div>
				) : null}

				{/* U5 / U13：技术诊断术语仅在检视器内呈现 */}
				{activeTab === "inspector" ? (
					<div className="next-stack">
						<strong>Context / Token / Trace</strong>
						{contextDetail ? (
							<div className="next-card next-stack" style={{ padding: "10px" }}>
								<div className="next-muted">
									Node: {contextDetail.nodeId} · Total Tokens:{" "}
									{contextDetail.totalTokens} / {contextDetail.budgetTokens}
								</div>
								<div className="next-muted">
									Cache Hit:{" "}
									{contextDetail.cache?.cachedTokensRate != null
										? `${Math.round(contextDetail.cache.cachedTokensRate * 100)}%`
										: "N/A"}
								</div>
								{contextDetail.categories.map((cat) => (
									<div
										key={cat.id}
										className="next-row"
										style={{ justifyContent: "space-between" }}
									>
										<span>{cat.label}</span>
										<span className="next-badge">{cat.tokens} tok</span>
									</div>
								))}
							</div>
						) : (
							<p className="next-muted">暂无本楼 Trace 上下文记录</p>
						)}

						<strong>沙箱拒绝（Sandbox Rejections）</strong>
						{rejections && rejections.rejections.length > 0 ? (
							rejections.rejections.slice(0, 10).map((rej) => (
								<div
									key={rej.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>
										{rej.kind} · {rej.reason}
									</div>
									<div className="next-muted">{rej.target}</div>
								</div>
							))
						) : (
							<p className="next-muted">当前无沙箱越权或锁拦截记录</p>
						)}
					</div>
				) : null}

				{activeTab === "assistant" ? (
					<div className="next-stack">
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>故事助手会话</strong>
							<button
								type="button"
								className="next-btn"
								onClick={() =>
									void assistantApi
										.createConversation({
											storyId,
											skill: "guide",
											title: "新对话",
										})
										.then(() => loadActiveTab())
								}
							>
								新建会话
							</button>
						</div>
						{conversations.length > 0 ? (
							conversations.map((conv) => (
								<div
									key={conv.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{conv.title}</div>
									<div className="next-muted">{conv.updatedAt}</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无助手会话，可随时新建会话辅助创作</p>
						)}
					</div>
				) : null}
			</div>
		</aside>
	);

	if (isDesktop) return content;

	return (
		<div
			className="next-workbench-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") onClose();
			}}
		>
			{content}
		</div>
	);
});
