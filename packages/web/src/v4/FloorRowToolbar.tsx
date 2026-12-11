import type { TurnTrace } from "@dramaticer/core";
import type { StoryCheckpointView } from "@dramaticer/protocol";
import { useState } from "react";
import { api } from "../api";
import { FloorSwipeControl } from "../components/chat/FloorSwipeControl";
import type { FloorMeta, FloorRowActions, PathNode } from "./FloorRow";
import { formatTokens, useLoad } from "./ui";
import "./w0-wiring.css";

function FloorTraceModel({ nodeId }: { readonly nodeId: string }) {
	const trace = useLoad<TurnTrace>(() => api.getTrace(nodeId), [nodeId]);
	if (trace.data === null) return null;
	return <span>{trace.data.llm.model || "模型未记录"}</span>;
}

function FloorTraceMeta({
	nodeId,
	meta,
}: {
	readonly nodeId: string;
	readonly meta: FloorMeta | undefined;
}) {
	const [open, setOpen] = useState(false);
	const cost = meta?.cost;
	if (cost === null || cost === undefined) return null;
	const durationMs = cost.totalMs ?? cost.waitMs;
	const tokensPerSecond =
		cost.output !== null && durationMs !== null && durationMs > 0
			? cost.output / (durationMs / 1000)
			: null;
	const cacheRate = cost.cachedTokensRate ?? cost.cache?.cachedTokensRate;
	return (
		<details
			className="w0-inline-status w0-floor-trace-meta"
			onToggle={(event) => setOpen(event.currentTarget.open)}
		>
			<summary>生成信息</summary>
			{durationMs !== null && durationMs > 0 ? (
				<span>{(durationMs / 1000).toFixed(1)} 秒</span>
			) : null}
			{tokensPerSecond !== null ? (
				<span>{tokensPerSecond.toFixed(1)} tok/s</span>
			) : null}
			{cacheRate !== null && cacheRate !== undefined ? (
				<span
					title={`缓存命中 ${formatTokens(cost.cache?.hitTokens ?? cost.cached)} token`}
				>
					缓存 {Math.round(cacheRate * 100)}%
				</span>
			) : null}
			{open ? <FloorTraceModel nodeId={nodeId} /> : null}
		</details>
	);
}

/** 用户楼层操作栏（候选切换、存档点徽章、生成回复、编辑/复制与更多菜单）。 */
export function UserFloorToolbar({
	storyId,
	node,
	meta,
	siblingIds,
	busy,
	showGenerateReply,
	menuOpen,
	checkpoint,
	actions,
}: {
	readonly storyId: string;
	readonly node: PathNode;
	readonly meta: FloorMeta | undefined;
	readonly siblingIds: readonly string[];
	readonly busy: boolean;
	readonly showGenerateReply: boolean;
	readonly menuOpen: boolean;
	readonly checkpoint?: StoryCheckpointView;
	readonly actions: FloorRowActions;
}) {
	const candidateCount = node.candidateCount ?? 1;
	const candidateIndex = node.candidateIndex ?? 1;

	return (
		<div
			className="said-acts"
			data-node-id={node.id}
			data-candidates={candidateCount > 1 ? "" : undefined}
			aria-label="这一句的操作"
		>
			<FloorSwipeControl
				nodeId={node.id}
				storyId={storyId}
				currentRaw={node.raw}
				candidateCount={candidateCount}
				candidateIndex={candidateIndex}
				siblingIds={siblingIds}
				busy={busy}
				isUserFloor
				onSelectCandidate={actions.switchBranch}
				onCreateCandidate={actions.createSwipeCandidate}
				onEditCandidate={actions.editNodeCandidate}
				renderTriggers={({ swipeNav, openCreate, openEdit }) => (
					<>
						{swipeNav}
						{checkpoint !== undefined ? (
							<button
								type="button"
								className="pill teal"
								title={`节点标记：${checkpoint.label}`}
								onClick={() => actions.openCheckpointDialog(node.id, meta?.no)}
							>
								★ 标记 · {checkpoint.label}
							</button>
						) : null}
						{showGenerateReply ? (
							<button
								type="button"
								className="btn sm"
								title="为这条发言生成回复"
								onClick={() => actions.retryNode(node.id)}
							>
								生成回复
							</button>
						) : null}
						<span className="flr-hover-tools">
							{openEdit === undefined ? null : (
								<button
									type="button"
									className="btn ghost sm"
									aria-label="整楼编辑"
									title="修改整楼内容并保存为新版本"
									disabled={busy}
									onClick={openEdit}
								>
									整楼编辑
								</button>
							)}
							<button
								type="button"
								className="btn ghost sm"
								aria-label="复制本楼内容"
								title="复制本楼正文"
								onClick={() => void actions.copyFloorText(node.raw)}
							>
								复制
							</button>
							<span className="flr-more-wrap">
								<button
									type="button"
									className="btn ghost sm flr-more-btn"
									aria-label="更多楼层操作"
									title="更多楼层操作"
									aria-haspopup="menu"
									aria-expanded={menuOpen}
									onClick={(event) => {
										event.stopPropagation();
										actions.toggleMoreMenu(node.id);
									}}
								>
									⋯
								</button>
								{menuOpen ? (
									<div
										className="flr-more-menu"
										role="menu"
										aria-label="更多操作"
									>
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title={
												checkpoint !== undefined
													? "重命名或移除当前楼层的节点标记"
													: "标记当前楼层，便于在检索栏与分支树中快速定位"
											}
											onClick={() => {
												actions.closeMoreMenu();
												actions.openCheckpointDialog(node.id, meta?.no);
											}}
										>
											{checkpoint !== undefined ? "管理标记" : "标记节点"}
										</button>
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title="从本楼复制主线历史与状态，创建独立的新故事"
											onClick={() => {
												actions.closeMoreMenu();
												actions.openForkDialog(node.id, meta?.no);
											}}
										>
											从这里分叉为新故事
										</button>
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title="在当前位置新增一个可选版本，保留原版本"
											onClick={() => {
												actions.closeMoreMenu();
												openCreate();
											}}
										>
											新增版本
										</button>
										{node.parentId !== null ? (
											<button
												type="button"
												role="menuitem"
												disabled={busy}
												title="回退到此楼层并从这里继续分支"
												onClick={() => {
													actions.closeMoreMenu();
													actions.branchHere(node.id, meta?.no);
												}}
											>
												从这里分支
											</button>
										) : null}
									</div>
								) : null}
							</span>
						</span>
					</>
				)}
			/>
		</div>
	);
}

/** 助手楼层头部工具条与「更多楼层操作」下拉菜单。 */
export function AssistantFloorToolbar({
	storyId,
	node,
	meta,
	cleanProse,
	hasRawDiff,
	siblingIds,
	busy,
	isLastAssistant,
	visualStageEnabled,
	menuOpen,
	isBookmarked,
	checkpoint,
	isRawView,
	isOrganizing,
	whyOpen,
	actions,
}: {
	readonly storyId: string;
	readonly node: PathNode;
	readonly meta: FloorMeta | undefined;
	readonly cleanProse: string;
	readonly hasRawDiff: boolean;
	readonly siblingIds: readonly string[];
	readonly busy: boolean;
	readonly isLastAssistant: boolean;
	readonly visualStageEnabled: boolean;
	readonly menuOpen: boolean;
	readonly isBookmarked: boolean;
	readonly checkpoint?: StoryCheckpointView;
	readonly isRawView: boolean;
	readonly isOrganizing: boolean;
	readonly whyOpen: boolean;
	readonly actions: FloorRowActions;
}) {
	const candidateCount = node.candidateCount ?? 1;
	const candidateIndex = node.candidateIndex ?? 1;

	return (
		<div
			className="flr-acts flr-head-bar"
			data-node-id={node.id}
			data-candidates={candidateCount > 1 ? "" : undefined}
			aria-label={`第 ${meta?.no ?? "?"} 楼的操作`}
		>
			<FloorSwipeControl
				nodeId={node.id}
				storyId={storyId}
				currentRaw={node.raw}
				candidateCount={candidateCount}
				candidateIndex={candidateIndex}
				siblingIds={siblingIds}
				busy={busy}
				onSelectCandidate={actions.switchBranch}
				onCreateCandidate={actions.createSwipeCandidate}
				onEditCandidate={actions.editNodeCandidate}
				onRegenerateCandidate={
					node.parentId !== null
						? () => actions.reroll(null, "新一版", node.id)
						: undefined
				}
				renderTriggers={({ swipeNav, openCreate, openEdit }) => (
					<>
						<span className="flr-head-left">
							{meta !== undefined ? (
								<span className="flr-no-pill">第 {meta.no} 楼</span>
							) : null}
							<FloorTraceMeta nodeId={node.id} meta={meta} />
							{swipeNav}
							{checkpoint !== undefined ? (
								<button
									type="button"
									className="pill teal"
									aria-label={`管理节点标记 ${checkpoint.label}`}
									title={`节点标记：${checkpoint.label}`}
									onClick={() =>
										actions.openCheckpointDialog(node.id, meta?.no)
									}
								>
									★ 标记 · {checkpoint.label}
								</button>
							) : isBookmarked ? (
								<button
									type="button"
									className="flr-bookmark-pill"
									aria-label="查看节点标记"
									title="查看已标记楼层"
									onClick={actions.openBookmarks}
								>
									★ 标记
								</button>
							) : null}
							{meta?.notes.some((n) => n.hintAction !== undefined) ? (
								<button
									type="button"
									className="flr-inline-alert"
									title="打开侧边记录查看一致性提醒"
									onClick={() => actions.setNotesOn(true)}
								>
									⚠ 检出一致性提醒
								</button>
							) : null}
						</span>
						<span className="flr-hover-tools">
							{isLastAssistant ? (
								<span className="flr-reroll-split">
									<button
										type="button"
										className="btn ghost sm"
										aria-label="重写"
										title="一键立即重新生成本楼回复"
										disabled={busy}
										onClick={() => actions.reroll(null, "")}
									>
										重写
									</button>
									<button
										type="button"
										className="btn ghost sm"
										aria-label="带原因重写"
										title="选择重写原因（帮助模型记住偏好）"
										disabled={busy}
										aria-expanded={whyOpen}
										onClick={() => actions.setWhyOpen((value) => !value)}
									>
										▾
									</button>
								</span>
							) : node.parentId !== null ? (
								<button
									type="button"
									className="btn ghost sm"
									aria-label="重写此楼"
									title="直接重写这一楼并派生平行分支，原后续保留在分支树中"
									disabled={busy}
									onClick={() => actions.reroll(null, "重塑此楼", node.id)}
								>
									重写此楼
								</button>
							) : null}
							{openEdit === undefined ? null : (
								<button
									type="button"
									className="btn ghost sm"
									aria-label="整楼编辑"
									title="修改整楼内容并保存为新版本"
									disabled={busy}
									onClick={openEdit}
								>
									整楼编辑
								</button>
							)}
							<button
								type="button"
								className="btn ghost sm"
								aria-label="复制本楼正文"
								title="复制本楼正文"
								onClick={() => void actions.copyFloorText(cleanProse)}
							>
								复制
							</button>
							<span className="flr-more-wrap">
								<button
									type="button"
									className="btn ghost sm flr-more-btn"
									aria-label="更多楼层操作"
									title="更多楼层操作"
									aria-haspopup="menu"
									aria-expanded={menuOpen}
									onClick={(event) => {
										event.stopPropagation();
										actions.toggleMoreMenu(node.id);
									}}
								>
									⋯
								</button>
								{menuOpen ? (
									<div
										className="flr-more-menu"
										role="menu"
										aria-label="更多楼层操作"
									>
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title={
												checkpoint !== undefined
													? "重命名或移除当前楼层的节点标记"
													: "标记当前楼层，便于在检索栏与分支树中快速定位"
											}
											onClick={() => {
												actions.closeMoreMenu();
												actions.openCheckpointDialog(node.id, meta?.no);
											}}
										>
											{checkpoint !== undefined ? "管理标记" : "标记节点"}
										</button>
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title="从本楼复制主线历史与状态，创建独立的新故事"
											onClick={() => {
												actions.closeMoreMenu();
												actions.openForkDialog(node.id, meta?.no);
											}}
										>
											从这里分叉为新故事
										</button>
										<button
											type="button"
											role="menuitem"
											title="在只读视图中查看本楼原始文本"
											onClick={() => {
												actions.closeMoreMenu();
												actions.toggleRawView(node.id);
											}}
										>
											{isRawView ? "返回正文" : "查看原文"}
										</button>
										{hasRawDiff ? (
											<button
												type="button"
												role="menuitem"
												title="复制包含原始标签的完整原文"
												onClick={() => {
													actions.closeMoreMenu();
													void actions.copyFloorText(node.raw);
												}}
											>
												复制原文
											</button>
										) : null}
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title="在当前楼层新增一个可选版本，保留原版本"
											onClick={() => {
												actions.closeMoreMenu();
												openCreate();
											}}
										>
											新增版本
										</button>
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title="先在正文中划选文字，再按要求局部改写"
											onMouseDown={() =>
												actions.captureSelectionBeforeClick(node.id, node.raw)
											}
											onClick={() => {
												actions.closeMoreMenu();
												actions.startFix(node.id);
											}}
										>
											划选改写
										</button>
										{isLastAssistant || node.parentId === null ? null : (
											<button
												type="button"
												role="menuitem"
												disabled={busy}
												title="以该楼层父节点直接重写一版新候选，自动派生分支"
												onClick={() => {
													actions.closeMoreMenu();
													actions.reroll(null, "重塑此楼", node.id);
												}}
											>
												重写此楼（派生分支）
											</button>
										)}
										{isLastAssistant ? null : (
											<button
												type="button"
												role="menuitem"
												disabled={busy}
												title="从本楼开启新分支，原后续保留在分支树中"
												onClick={() => {
													actions.closeMoreMenu();
													actions.branchHere(node.id, meta?.no);
												}}
											>
												从这里分支
											</button>
										)}
										{visualStageEnabled ? (
											<button
												type="button"
												role="menuitem"
												disabled={busy || isOrganizing}
												title="为当前楼层生成场景插图"
												onClick={() => {
													actions.closeMoreMenu();
													actions.organizeImages(node.id);
												}}
											>
												{isOrganizing ? "整理中…" : "画这一幕"}
											</button>
										) : null}
										<button
											type="button"
											role="menuitem"
											disabled={busy}
											title="查看这一楼发送给模型的完整上下文"
											onClick={() => {
												actions.closeMoreMenu();
												actions.openContextFull(node.id);
											}}
										>
											上下文
										</button>
									</div>
								) : null}
							</span>
						</span>
					</>
				)}
			/>
		</div>
	);
}
